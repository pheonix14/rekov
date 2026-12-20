"""
rekov/app/services/sync_service.py
==================================
Pure-CSV Offline Backup & Bidirectional Supabase Sync Service.
Maintains consolidated `.csv` backups in `data/backup_offline/` and pushes/pulls
ticket & session state cleanly between local `.csv` tables and Supabase Postgres.
"""

import json
import os
import threading
import time

from dotenv import load_dotenv
from supabase import Client

from app.core.config import _is_placeholder, settings
from app.core.database import (
    BotSession,
    MobileSession,
    SessionLocal,
    TicketModel,
    WhatsappSession,
)
from app.services.csv_backup_service import (
    get_backup_dir,
    is_temp_sandbox,
    list_csv_backup_files,
    pull_remote_tickets_into_csv,
    refresh_all_csv_backups,
)
from app.services.session_sync import sync_all_sessions_to_supabase
from app.services.storage_service import (
    get_supabase_client,
    is_supabase_reachable,
    rekov_table_name,
    resolve_supabase_credentials,
    resolve_supabase_table,
    sb_table,
)

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
BACKUP_DIR = os.path.join(ROOT_DIR, "data", "backup_offline")

load_dotenv()
load_dotenv(os.path.join(ROOT_DIR, ".env"))
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), ".env"))

supabase: Client | None = get_supabase_client()


def reload_cloud_client() -> bool:
    """Refresh Cloud DB URL/Key and re-initialize shared client without requiring server restart."""
    global supabase
    url, key = resolve_supabase_credentials()
    if url and key:
        supabase = get_supabase_client(force_new=True)
        return supabase is not None
    supabase = None
    return False


def _map_priority_level(val) -> int:
    if isinstance(val, int):
        return val
    s = str(val).upper()
    if s in ("EMERGENCY", "3"):
        return 3
    if s in ("URGENT", "2"):
        return 2
    return 1


def _get_supabase_config():
    return resolve_supabase_credentials()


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

    try:
        combos_json = json.loads(getattr(record, "combos_selected", None) or "[]")
        if not isinstance(combos_json, list):
            combos_json = []
    except Exception:
        combos_json = []

    created_iso = record.created_at.isoformat() if record.created_at else ""
    if created_iso and "Z" not in created_iso and "+" not in created_iso:
        created_iso += "Z"

    return {
        "ticket_id": record.ticket_id,
        "token_number": record.token_number,
        "department_id": record.department_id,
        "department_name": getattr(record, "department_name", None) or "",
        "doctor_id": record.doctor_id,
        "doctor_name": getattr(record, "doctor_name", None) or "",
        "room_number": getattr(record, "room_number", None) or "",
        "patient_name": record.patient_name,
        "patient_phone": record.patient_phone,
        "patient_age": getattr(record, "patient_age", None),
        "patient_gender": getattr(record, "patient_gender", None),
        "session_id": getattr(record, "session_id", None),
        "attached_docs": docs_json,
        "extra_notes": getattr(record, "extra_notes", None) or "",
        "combos_selected": combos_json,
        "diagnosis": getattr(record, "diagnosis", None),
        "prescription": getattr(record, "prescription", None),
        "doctor_notes": getattr(record, "doctor_notes", None),
        "status": record.status,
        "priority_level": _map_priority_level(record.priority_level),
        "triage_score": record.triage_score or 1,
        "total_fee": float(record.total_fee or 0.0),
        "no_show_count": int(getattr(record, "no_show_count", 0) or 0),
        "call_attempts": int(getattr(record, "call_attempts", 0) or 0),
        "promotion_note": getattr(record, "promotion_note", None),
        "receipt_version": int(getattr(record, "receipt_version", 1) or 1),
        "visit_verified": bool(getattr(record, "visit_verified", False)),
        "receipt_pdf_url": pdf_url or "",
        "synced": True,
        "created_at": created_iso,
    }


def _upsert_ticket_record(client, db, record: TicketModel, payload: dict) -> bool:
    try:
        sb_table(client, "tickets").upsert(payload, on_conflict="ticket_id").execute()
        record.synced = True
        db.add(record)
        print(f"[SUPABASE] PUSH OK     {record.token_number} | {record.patient_name}")
        return True
    except Exception as e:
        err_str = str(e)
        try:
            safe_payload = dict(payload)
            for opt_col in ("receipt_pdf_url", "session_id", "patient_age", "patient_gender", "attached_docs", "extra_notes"):
                safe_payload.pop(opt_col, None)
            if "foreign key constraint" in err_str or "23503" in err_str:
                safe_payload["department_id"] = None
                safe_payload["doctor_id"] = None
            sb_table(client, "tickets").upsert(safe_payload, on_conflict="ticket_id").execute()
            record.synced = True
            db.add(record)
            print(f"[SUPABASE] PUSH OK(FB) {record.token_number} | {record.patient_name}")
            return True
        except Exception as err2:
            print(f"[SUPABASE] PUSH FAIL   {record.ticket_id}: {err2}")
            return False


def sync_all_offline_tables_to_supabase(client) -> dict:
    """Push all local CSV catalog/operational tables (departments, doctors, combos, receipts, receptionists, schedules, patients, upgraded_receipts, document_scans) to Supabase."""
    if client is None:
        return {}
    from app.services.csv_backup_service import get_backup_dir, read_csv_rows

    db_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "data", "database")
    bak_dir = str(get_backup_dir())
    results: dict[str, str] = {}

    table_specs = [
        ("departments", "departments.csv", "id"),
        ("doctors", "doctors.csv", "id"),
        ("combos", "combos.csv", "id"),
        ("receipts", "receipts.csv", "ticket_id"),
        ("receptionists", "receptionists.csv", "id"),
        ("upgraded_receipts", "upgraded_receipts.csv", "ticket_id"),
        ("document_scans", "document_scans.csv", "cache_key"),
        ("patients", "patients_backup.csv", "id"),
        ("schedules", "schedules_backup.csv", "id"),
    ]

    for tbl, fname, pk in table_specs:
        cand = os.path.join(db_dir, fname)
        if not os.path.isfile(cand):
            cand = os.path.join(bak_dir, fname)
        if not os.path.isfile(cand):
            cand = os.path.join(bak_dir, fname.replace(".csv", "_backup.csv"))
        if not os.path.isfile(cand):
            continue
        try:
            resolved_tbl = resolve_supabase_table(tbl)
            _, rows = read_csv_rows(cand)
            if not rows:
                results[resolved_tbl] = "synced (0 rows)"
                continue
            cleaned_rows = []
            for r in rows:
                row = {}
                for k, v in r.items():
                    if not k:
                        continue
                    if isinstance(v, str) and (v.startswith("[") or v.startswith("{")) and k in ("tests", "extra_items", "extra_items_json", "scan_meta", "scan_meta_json"):
                        try:
                            row[k] = json.loads(v)
                            continue
                        except Exception:
                            pass
                    if v == "":
                        if k in ("price", "original_price", "discount_percent", "consultation_fee", "total_fee", "base_fee", "rating", "age", "experience_years", "wait_time_minutes", "estimated_wait_minutes", "active_doctors_count", "max_daily_patients", "receipt_version", "triage_score", "priority_bump"):
                            continue
                        row[k] = None
                    elif str(v).lower() in ("true", "false") and k in ("is_active", "is_available", "active", "synced", "visit_verified"):
                        row[k] = str(v).lower() == "true"
                    else:
                        row[k] = v
                if not row.get(pk):
                    continue
                if tbl in ("schedules", "rekov_schedules") and not row.get("created_at"):
                    row.pop("created_at", None)
                cleaned_rows.append(row)
            if cleaned_rows:
                # Deduplicate on PK inside the same CSV so Postgres ON CONFLICT DO UPDATE never hits duplicate keys in one batch
                deduped = {str(r[pk]): r for r in cleaned_rows}
                batch_rows = list(deduped.values())
                for i in range(0, len(batch_rows), 50):
                    client.table(resolved_tbl).upsert(batch_rows[i:i + 50], on_conflict=pk).execute()
                results[resolved_tbl] = f"synced ({len(batch_rows)} rows)"
            else:
                results[resolved_tbl] = "synced (0 rows)"
        except Exception as exc:
            print(f"[SUPABASE] Table '{rekov_table_name(tbl)}' sync note: {exc}")
            results[rekov_table_name(tbl)] = f"error: {exc}"
    return results


def sync_worker():
    """Background thread (every 30s) refreshing consolidated CSV backups & syncing bidirectionally with Supabase."""
    first_cycle = True
    while True:
        try:
            url, key = _get_supabase_config()
            reachable = bool(url and key and is_supabase_reachable(url, force=True) and not is_temp_sandbox())
            client = get_supabase_client() if reachable else None

            db = SessionLocal()
            pushed = 0
            try:
                unsynced = db.query(TicketModel).all() if first_cycle else db.query(TicketModel).filter(TicketModel.synced == False).all()
                if unsynced and client:
                    print(f"[SUPABASE] SYNC START  {len(unsynced)} ticket(s)")
                elif unsynced:
                    print(f"[SUPABASE] OFFLINE     {len(unsynced)} ticket(s) backed up to CSV — cloud unreachable")

                for record in unsynced:
                    if client:
                        payload = _build_ticket_sync_payload(record, url)
                        if _upsert_ticket_record(client, db, record, payload):
                            pushed += 1
                db.commit()
            finally:
                db.close()

            pulled = pull_remote_tickets_into_csv(client) if client else 0
            sync_map = {}
            if client:
                try:
                    from app.services.keys_vault import load_keys_from_supabase
                    load_keys_from_supabase(force=first_cycle, client=client)
                except Exception:
                    pass
                sync_map[resolve_supabase_table("tickets")] = f"synced (pushed={pushed}, pulled={pulled})"
                table_res = sync_all_offline_tables_to_supabase(client) if first_cycle else {}
                sync_map.update(table_res)
                sess_res = sync_all_sessions_to_supabase(force=first_cycle, include_csv_events=first_cycle)
                if first_cycle:
                    print(f"[SUPABASE] FULL SYNC INIT -> tickets={pushed}, tables={table_res}, sessions={sess_res}")
                first_cycle = False
            refresh_all_csv_backups(sync_results=sync_map)
        except Exception as ex:
            print(f"[SUPABASE] SYNC ERROR  {ex}")

        time.sleep(30)


def run_sync_cycle() -> dict:
    """Force immediate consolidated CSV backup + full bidirectional Supabase Push/Pull cycle across all tables."""
    url, key = _get_supabase_config()
    reachable = bool(url and key and is_supabase_reachable(url, force=True) and not is_temp_sandbox())
    client = get_supabase_client() if reachable else None

    db = SessionLocal()
    synced_in_this_run = 0
    try:
        all_tickets = db.query(TicketModel).all()
        for record in all_tickets:
            if client:
                payload = _build_ticket_sync_payload(record, url)
                if _upsert_ticket_record(client, db, record, payload):
                    synced_in_this_run += 1
        db.commit()
    finally:
        db.close()

    pulled_tickets = pull_remote_tickets_into_csv(client) if client else 0
    table_summary = sync_all_offline_tables_to_supabase(client) if client else {}
    session_summary = sync_all_sessions_to_supabase(force=True, include_csv_events=True) if client else {"connected": False}

    sync_map = {}
    if client:
        sync_map[resolve_supabase_table("tickets")] = f"synced (pushed={synced_in_this_run}, pulled={pulled_tickets})"
        sync_map.update(table_summary)
        sync_map[resolve_supabase_table("mobile_sessions")] = f"synced ({session_summary.get('mobile_sessions', 0)})"
        sync_map[resolve_supabase_table("bot_sessions")] = f"synced ({session_summary.get('bot_sessions', 0)})"
        sync_map[resolve_supabase_table("ai_sessions")] = f"synced ({session_summary.get('ai_sessions', 0)})"
        sync_map[resolve_supabase_table("whatsapp_sessions")] = f"synced ({session_summary.get('whatsapp_sessions', 0)})"
        sync_map[resolve_supabase_table("session_events")] = f"synced ({session_summary.get('session_events', 0)})"

    backup_info = refresh_all_csv_backups(sync_results=sync_map)

    return {
        "status": "success",
        "storage_mode": "csv_only",
        "synced_in_run": synced_in_this_run,
        "pulled_from_supabase": pulled_tickets,
        "supabase_connected": bool(client),
        "total_offline_backups": backup_info["backup_files_count"],
        "backup_directory": backup_info["backup_directory"],
        "table_sync": table_summary,
        "session_sync": session_summary,
    }


def get_sync_status() -> dict:
    url, key = _get_supabase_config()
    supabase_configured = bool(url and key)
    supabase_connected = bool(supabase_configured and is_supabase_reachable(url))

    backup_dir = str(get_backup_dir())
    backup_files = list_csv_backup_files()
    backup_count = len(backup_files)

    db = SessionLocal()
    try:
        total_local = db.query(TicketModel).count()
        unsynced_count = db.query(TicketModel).filter(TicketModel.synced == False).count()
        synced_count = db.query(TicketModel).filter(TicketModel.synced == True).count()
        local_bot_sessions = db.query(BotSession).count()
        local_mobile_sessions = db.query(MobileSession).count()
        local_whatsapp_sessions = db.query(WhatsappSession).count()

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
        "storage_mode": "csv_only",
        "supabase_table_prefix": "rekov_",
        "supabase_configured": supabase_configured,
        "supabase_connected": supabase_connected,
        "total_tickets": total_local,
        "synced_count": synced_count,
        "unsynced_count": unsynced_count,
        "offline_backups_count": backup_count,
        "backup_directory": backup_dir,
        "backup_tables": backup_files,
        "local_sessions": {
            "bot_sessions": local_bot_sessions,
            "mobile_sessions": local_mobile_sessions,
            "whatsapp_sessions": local_whatsapp_sessions,
        },
        "recent_tickets": recent_list,
    }


def start_sync_service():
    """Start the background CSV backup & Supabase sync thread."""
    t = threading.Thread(target=sync_worker, daemon=True)
    t.start()
