import os
import time
import json
import socket
import threading
import urllib.parse
from dotenv import load_dotenv
from supabase import Client
from app.core.database import (
    BotSession,
    MobileSession,
    SessionLocal,
    TicketModel,
    WhatsappSession,
)
from app.services.session_sync import sync_all_sessions_to_supabase
from app.services.storage_service import (
    get_supabase_client,
    is_supabase_reachable,
    resolve_supabase_credentials,
)

# Go up from rekov/app/services to find root
ROOT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
BACKUP_DIR = os.path.join(ROOT_DIR, "data", "backup_offline")
os.makedirs(BACKUP_DIR, exist_ok=True)

load_dotenv()
load_dotenv(os.path.join(ROOT_DIR, ".env"))
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), ".env"))

from app.core.config import settings, _is_placeholder

_REACHABILITY_CACHE = {"url": "", "ok": False, "ts": 0.0}


def _is_supabase_reachable(url: str | None, timeout: float = 2.0, force: bool = False) -> bool:
    """Verify actual DNS + TCP:443 reachability for SUPABASE_URL (with 10s cache)."""
    return is_supabase_reachable(url, timeout=timeout, force=force)

SUPABASE_URL = settings.SUPABASE_URL
SUPABASE_KEY = settings.SUPABASE_KEY

supabase: Client | None = None
if SUPABASE_URL and SUPABASE_KEY and not _is_placeholder(SUPABASE_URL) and not _is_placeholder(SUPABASE_KEY):
    supabase = get_supabase_client()


def reload_cloud_client() -> bool:
    """Refresh Cloud DB URL/Key and re-initialize shared client without requiring server restart."""
    global SUPABASE_URL, SUPABASE_KEY, supabase
    SUPABASE_URL, SUPABASE_KEY = resolve_supabase_credentials()
    _REACHABILITY_CACHE.update({"url": "", "ok": False, "ts": 0.0})
    if SUPABASE_URL and SUPABASE_KEY:
        supabase = get_supabase_client(force_new=True)
        return supabase is not None
    supabase = None
    return False

def _backup_locally(ticket: dict):
    """Save an offline backup JSON atomically."""
    os.makedirs(BACKUP_DIR, exist_ok=True)
    backup_file = os.path.join(BACKUP_DIR, f"{ticket['ticket_id']}.json")
    tmp_file = f"{backup_file}.tmp.{os.getpid()}.{threading.get_ident()}"
    with open(tmp_file, "w", encoding="utf-8") as f:
        json.dump(ticket, f, indent=2, ensure_ascii=False)
        f.flush()
    os.replace(tmp_file, backup_file)

def _map_priority_level(val) -> int:
    if isinstance(val, int):
        return val
    s = str(val).upper()
    if s == "EMERGENCY" or s == "3":
        return 3
    elif s == "URGENT" or s == "2":
        return 2
    return 1

def _get_supabase_config():
    url = os.environ.get("SUPABASE_URL") or settings.SUPABASE_URL
    key = (
        os.environ.get("SUPABASE_SERVICE_KEY")
        or getattr(settings, "SUPABASE_SERVICE_KEY", "")
        or os.environ.get("SUPABASE_KEY")
        or settings.SUPABASE_KEY
    )
    if _is_placeholder(url):
        url = ""
    if _is_placeholder(key):
        key = ""
    if not (url and key):
        for cfg_path in [os.path.join(ROOT_DIR, "config.json"), os.path.join(ROOT_DIR, "rekov", "config.json")]:
            if os.path.isfile(cfg_path):
                try:
                    with open(cfg_path, "r", encoding="utf-8") as f:
                        cfg_data = json.load(f)
                        sb = cfg_data.get("supabase", {}) if isinstance(cfg_data.get("supabase"), dict) else {}
                        cand_url = sb.get("url") or cfg_data.get("SUPABASE_URL")
                        cand_key = (
                            sb.get("service_key")
                            or cfg_data.get("SUPABASE_SERVICE_KEY")
                            or sb.get("key")
                            or cfg_data.get("SUPABASE_KEY")
                        )
                        if not url and not _is_placeholder(cand_url):
                            url = str(cand_url).strip()
                        if not key and not _is_placeholder(cand_key):
                            key = str(cand_key).strip()
                        if url and key:
                            os.environ["SUPABASE_URL"] = url
                            os.environ["SUPABASE_KEY"] = str(sb.get("key") or cfg_data.get("SUPABASE_KEY") or key).strip()
                            break
                except Exception:
                    pass
    if not url or not key:
        url = url or (settings.SUPABASE_URL if not _is_placeholder(settings.SUPABASE_URL) else "")
        key = key or (settings.SUPABASE_KEY if not _is_placeholder(settings.SUPABASE_KEY) else "")
    return url, key

def _build_ticket_sync_payload(record: TicketModel, url: str) -> dict:
    pdf_url = record.receipt_pdf_url
    if not pdf_url and url:
        pdf_url = f"{url}/storage/v1/object/public/receipts/user/{record.ticket_id}_user.pdf"

    try:
        docs_json = json.loads(getattr(record, "attached_docs", None) or "[]")
        if not isinstance(docs_json, list):
            docs_json = []
    except Exception:
        docs_json = []

    created_iso = record.created_at.isoformat() if record.created_at else ""
    if created_iso and "Z" not in created_iso and "+" not in created_iso:
        created_iso += "Z"

    return {
        "ticket_id": record.ticket_id,
        "token_number": record.token_number,
        "department_id": record.department_id,
        "doctor_id": record.doctor_id,
        "patient_name": record.patient_name,
        "patient_phone": record.patient_phone,
        "patient_age": getattr(record, "patient_age", None),
        "patient_gender": getattr(record, "patient_gender", None),
        "session_id": getattr(record, "session_id", None),
        "attached_docs": docs_json,
        "status": record.status,
        "priority_level": _map_priority_level(record.priority_level),
        "triage_score": record.triage_score or 1,
        "total_fee": float(record.total_fee or 0.0),
        "receipt_pdf_url": pdf_url or "",
        "created_at": created_iso,
    }


def _upsert_ticket_record(client, db, record: TicketModel, payload: dict) -> bool:
    try:
        client.table("tickets").upsert(payload, on_conflict="ticket_id").execute()
        record.synced = True
        db.add(record)
        print(f"[SUPABASE] PUSH OK     {record.token_number} | {record.patient_name}")
        return True
    except Exception as e:
        err_str = str(e)
        try:
            safe_payload = dict(payload)
            for opt_col in ("receipt_pdf_url", "session_id", "patient_age", "patient_gender", "attached_docs"):
                safe_payload.pop(opt_col, None)
            if "foreign key constraint" in err_str or "23503" in err_str:
                safe_payload["department_id"] = None
                safe_payload["doctor_id"] = None
            client.table("tickets").upsert(safe_payload, on_conflict="ticket_id").execute()
            record.synced = True
            db.add(record)
            print(f"[SUPABASE] PUSH OK(FB) {record.token_number} | {record.patient_name}")
            return True
        except Exception as err2:
            print(f"[SUPABASE] PUSH FAIL   {record.ticket_id}: {err2}")
            return False


def sync_worker():
    """Background thread that runs every 30s to sync unsynced records & sessions to Supabase when reachable."""
    first_cycle = True
    while True:
        try:
            url, key = _get_supabase_config()
            reachable = bool(url and key and _is_supabase_reachable(url, force=True))
            client = get_supabase_client() if reachable else None

            db = SessionLocal()
            try:
                unsynced = db.query(TicketModel).filter(TicketModel.synced == False).all()

                if unsynced and client:
                    print(f"[SUPABASE] SYNC START  {len(unsynced)} unsynced ticket(s)")
                elif unsynced:
                    print(f"[SUPABASE] OFFLINE     {len(unsynced)} ticket(s) backed up locally — cloud unreachable")

                for record in unsynced:
                    payload = _build_ticket_sync_payload(record, url)
                    _backup_locally(payload)
                    if client:
                        _upsert_ticket_record(client, db, record, payload)

                db.commit()
            finally:
                db.close()

            if client:
                sess_res = sync_all_sessions_to_supabase(include_csv_events=first_cycle)
                if first_cycle:
                    print(f"[SUPABASE] SESSION SYNC INIT -> {sess_res}")
                first_cycle = False
        except Exception as ex:
            print(f"[SUPABASE] SYNC ERROR  {ex}")
            
        time.sleep(30)

def run_sync_cycle() -> dict:
    """Forces an immediate sync cycle and offline JSON backup."""
    url, key = _get_supabase_config()

    client = get_supabase_client() if (url and key and _is_supabase_reachable(url, force=True)) else None

    db = SessionLocal()
    try:
        unsynced = db.query(TicketModel).filter(TicketModel.synced == False).all()
        all_tickets = db.query(TicketModel).all()
        
        for record in all_tickets:
            _backup_locally(_build_ticket_sync_payload(record, url))

        synced_in_this_run = 0
        for record in unsynced:
            if client:
                payload = _build_ticket_sync_payload(record, url)
                if _upsert_ticket_record(client, db, record, payload):
                    synced_in_this_run += 1

        db.commit()
    finally:
        db.close()

    session_summary = sync_all_sessions_to_supabase(include_csv_events=True) if client else {"connected": False}
    backup_count = len([f for f in os.listdir(BACKUP_DIR) if f.endswith(".json")]) if os.path.exists(BACKUP_DIR) else 0

    return {
        "status": "success",
        "synced_in_run": synced_in_this_run,
        "supabase_connected": bool(client),
        "total_offline_backups": backup_count,
        "session_sync": session_summary,
    }

def get_sync_status() -> dict:
    url, key = _get_supabase_config()
    supabase_configured = bool(url and key)
    supabase_connected = bool(supabase_configured and _is_supabase_reachable(url))

    backup_count = len([f for f in os.listdir(BACKUP_DIR) if f.endswith(".json")]) if os.path.exists(BACKUP_DIR) else 0
    
    db = SessionLocal()
    try:
        total_local = db.query(TicketModel).count()
        unsynced_count = db.query(TicketModel).filter(TicketModel.synced == False).count()
        synced_count = db.query(TicketModel).filter(TicketModel.synced == True).count()
        local_bot_sessions = db.query(BotSession).count()
        local_mobile_sessions = db.query(MobileSession).count()
        local_whatsapp_sessions = db.query(WhatsappSession).count()
        
        # Also fetch recent 20 tickets for reception dashboard display
        recent_records = db.query(TicketModel).order_by(TicketModel.id.desc()).limit(20).all()
        recent_list = []
        for r in recent_records:
            try:
                docs_val = json.loads(getattr(r, "attached_docs", None) or "[]")
                if not isinstance(docs_val, list):
                    docs_val = []
            except Exception:
                docs_val = []
            recent_list.append({
                "ticket_id": r.ticket_id,
                "token_number": r.token_number,
                "patient_name": r.patient_name,
                "patient_phone": r.patient_phone,
                "patient_age": getattr(r, "patient_age", None),
                "patient_gender": getattr(r, "patient_gender", None),
                "session_id": getattr(r, "session_id", None),
                "attached_docs": docs_val,
                "department_id": r.department_id,
                "doctor_id": r.doctor_id,
                "status": r.status,
                "priority_level": r.priority_level,
                "synced": r.synced,
                "created_at": r.created_at.isoformat() if r.created_at else "",
            })
    finally:
        db.close()

    return {
        "supabase_configured": supabase_configured,
        "supabase_connected": supabase_connected,
        "total_tickets": total_local,
        "synced_count": synced_count,
        "unsynced_count": unsynced_count,
        "offline_backups_count": backup_count,
        "backup_directory": BACKUP_DIR,
        "local_sessions": {
            "bot_sessions": local_bot_sessions,
            "mobile_sessions": local_mobile_sessions,
            "whatsapp_sessions": local_whatsapp_sessions,
        },
        "recent_tickets": recent_list
    }

def start_sync_service():
    """Start the background sync thread."""
    t = threading.Thread(target=sync_worker, daemon=True)
    t.start()
