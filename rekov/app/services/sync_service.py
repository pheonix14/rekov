import os
import time
import json
import socket
import threading
import urllib.parse
from dotenv import load_dotenv
from supabase import create_client, Client
from app.core.database import SessionLocal, TicketModel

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
    if not url or _is_placeholder(url):
        return False
    now = time.monotonic()
    if not force and _REACHABILITY_CACHE["url"] == url and (now - _REACHABILITY_CACHE["ts"]) < 10.0:
        return bool(_REACHABILITY_CACHE["ok"])
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname
    port = parsed.port or (80 if parsed.scheme == "http" else 443)
    ok = False
    if host:
        try:
            with socket.create_connection((host, port), timeout=timeout):
                ok = True
        except Exception:
            ok = False
    _REACHABILITY_CACHE.update({"url": url, "ok": ok, "ts": now})
    return ok

SUPABASE_URL = settings.SUPABASE_URL
SUPABASE_KEY = settings.SUPABASE_KEY

supabase: Client | None = None
if SUPABASE_URL and SUPABASE_KEY:
    try:
        supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
    except Exception as e:
        print(f"Failed to initialize Supabase client: {e}")


def reload_cloud_client() -> bool:
    """Refresh Cloud DB URL/Key and re-initialize client without requiring server restart."""
    global SUPABASE_URL, SUPABASE_KEY, supabase
    SUPABASE_URL = settings.SUPABASE_URL
    SUPABASE_KEY = settings.SUPABASE_KEY
    _REACHABILITY_CACHE.update({"url": "", "ok": False, "ts": 0.0})
    if SUPABASE_URL and SUPABASE_KEY and not _is_placeholder(SUPABASE_URL) and not _is_placeholder(SUPABASE_KEY):
        try:
            supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
            return True
        except Exception as e:
            print(f"Failed to reload cloud client: {e}")
    supabase = None
    return False

def _backup_locally(ticket: dict):
    """Save an offline backup JSON."""
    backup_file = os.path.join(BACKUP_DIR, f"{ticket['ticket_id']}.json")
    with open(backup_file, "w") as f:
        json.dump(ticket, f)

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
    key = os.environ.get("SUPABASE_KEY") or settings.SUPABASE_KEY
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
                        cand_key = sb.get("key") or cfg_data.get("SUPABASE_KEY")
                        if not url and not _is_placeholder(cand_url):
                            url = str(cand_url).strip()
                        if not key and not _is_placeholder(cand_key):
                            key = str(cand_key).strip()
                        if url and key:
                            os.environ["SUPABASE_URL"] = url
                            os.environ["SUPABASE_KEY"] = key
                            break
                except Exception:
                    pass
    if not url or not key:
        url = url or (settings.SUPABASE_URL if not _is_placeholder(settings.SUPABASE_URL) else "")
        key = key or (settings.SUPABASE_KEY if not _is_placeholder(settings.SUPABASE_KEY) else "")
    return url, key

def sync_worker():
    """Background thread that runs every 30s to sync unsynced records to Supabase when reachable."""
    while True:
        try:
            url, key = _get_supabase_config()
            reachable = bool(url and key and _is_supabase_reachable(url, force=True))
            client = None
            if reachable:
                try:
                    client = create_client(url, key)
                except Exception:
                    client = None

            db = SessionLocal()
            try:
                unsynced = db.query(TicketModel).filter(TicketModel.synced == False).all()

                if unsynced and client:
                    print(f"[SUPABASE] SYNC START  {len(unsynced)} unsynced ticket(s)")
                elif unsynced:
                    print(f"[SUPABASE] OFFLINE     {len(unsynced)} ticket(s) backed up locally — cloud unreachable")

                for record in unsynced:
                    # Use environment config url instead of hardcoded
                    pdf_url = record.receipt_pdf_url
                    if not pdf_url and url:
                        pdf_url = f"{url}/storage/v1/object/public/receipts/user/{record.ticket_id}_user.pdf"
                    
                    payload = {
                        "ticket_id": record.ticket_id,
                        "token_number": record.token_number,
                        "department_id": record.department_id,
                        "doctor_id": record.doctor_id,
                        "patient_name": record.patient_name,
                        "patient_phone": record.patient_phone,
                        "status": record.status,
                        "priority_level": _map_priority_level(record.priority_level),
                        "triage_score": record.triage_score or 1,
                        "total_fee": float(record.total_fee or 0.0),
                        "receipt_pdf_url": pdf_url or "",
                        "created_at": record.created_at.isoformat() if record.created_at else ""
                    }
                    
                    # Always create local offline backup
                    _backup_locally(payload)
                    
                    # Attempt Supabase sync only when reachable
                    if client:
                        try:
                            client.table('tickets').upsert(payload, on_conflict='ticket_id').execute()
                            record.synced = True
                            db.add(record)
                            print(f"[SUPABASE] PUSH OK     {record.token_number} | {record.patient_name}")
                        except Exception as e:
                            err_str = str(e)
                            # Fallback: remove unknown columns (like receipt_pdf_url or FKs) and retry
                            try:
                                safe_payload = dict(payload)
                                safe_payload.pop("receipt_pdf_url", None)
                                if "foreign key constraint" in err_str or "23503" in err_str:
                                    safe_payload["department_id"] = None
                                    safe_payload["doctor_id"] = None
                                client.table('tickets').upsert(safe_payload, on_conflict='ticket_id').execute()
                                record.synced = True
                                db.add(record)
                                print(f"[SUPABASE] PUSH OK(FB) {record.token_number} | {record.patient_name}")
                            except Exception as err2:
                                print(f"[SUPABASE] PUSH FAIL   {record.ticket_id}: {err2}")
                        
                db.commit()
            finally:
                db.close()
        except Exception as ex:
            print(f"[SUPABASE] SYNC ERROR  {ex}")
            
        time.sleep(30)

def run_sync_cycle() -> dict:
    """Forces an immediate sync cycle and offline JSON backup."""
    url, key = _get_supabase_config()

    client = None
    if url and key and _is_supabase_reachable(url, force=True):
        try:
            client = create_client(url, key)
        except Exception:
            client = None

    db = SessionLocal()
    try:
        unsynced = db.query(TicketModel).filter(TicketModel.synced == False).all()
        all_tickets = db.query(TicketModel).all()
        
        # Ensure all existing tickets have local offline backup JSON
        for record in all_tickets:
            _backup_locally({
                "ticket_id": record.ticket_id,
                "token_number": record.token_number,
                "department_id": record.department_id,
                "doctor_id": record.doctor_id,
                "patient_name": record.patient_name,
                "patient_phone": record.patient_phone,
                "status": record.status,
                "priority_level": _map_priority_level(record.priority_level),
                "triage_score": record.triage_score or 1,
                "total_fee": float(record.total_fee or 0.0),
                "created_at": record.created_at.isoformat() if record.created_at else ""
            })

        synced_in_this_run = 0
        for record in unsynced:
            pdf_url = record.receipt_pdf_url
            if not pdf_url and url:
                pdf_url = f"{url}/storage/v1/object/public/receipts/user/{record.ticket_id}_user.pdf"
                
            payload = {
                "ticket_id": record.ticket_id,
                "token_number": record.token_number,
                "department_id": record.department_id,
                "doctor_id": record.doctor_id,
                "patient_name": record.patient_name,
                "patient_phone": record.patient_phone,
                "status": record.status,
                "priority_level": _map_priority_level(record.priority_level),
                "triage_score": record.triage_score or 1,
                "total_fee": float(record.total_fee or 0.0),
                "receipt_pdf_url": pdf_url or "",
                "created_at": record.created_at.isoformat() if record.created_at else ""
            }
            
            if client:
                try:
                    client.table('tickets').upsert(payload, on_conflict='ticket_id').execute()
                    record.synced = True
                    db.add(record)
                    synced_in_this_run += 1
                except Exception as e:
                    err_str = str(e)
                    try:
                        safe_payload = dict(payload)
                        safe_payload.pop("receipt_pdf_url", None)
                        if "foreign key constraint" in err_str or "23503" in err_str:
                            safe_payload["department_id"] = None
                            safe_payload["doctor_id"] = None
                        client.table('tickets').upsert(safe_payload, on_conflict='ticket_id').execute()
                        record.synced = True
                        db.add(record)
                        synced_in_this_run += 1
                    except Exception:
                        pass
            else:
                # Keep unsynced if we couldn't connect
                pass

        db.commit()
    finally:
        db.close()

    backup_count = len([f for f in os.listdir(BACKUP_DIR) if f.endswith(".json")]) if os.path.exists(BACKUP_DIR) else 0

    return {
        "status": "success",
        "synced_in_run": synced_in_this_run,
        "supabase_connected": bool(client),
        "total_offline_backups": backup_count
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
        "recent_tickets": recent_list
    }

def start_sync_service():
    """Start the background sync thread."""
    t = threading.Thread(target=sync_worker, daemon=True)
    t.start()
