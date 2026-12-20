"""
rekov/app/services/csv_backup_service.py
========================================
Unified Pure-CSV Backup, Archive, and Bidirectional Supabase Sync Engine.
Consolidates all operational and catalog data into clean `.csv` tables inside
`data/backup_offline/` and keeps `tickets` bidirectionally synced with Supabase.
"""

from __future__ import annotations

import csv
import hashlib
import json
import os
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


_CSV_IO_LOCKS: Dict[str, threading.RLock] = {}
_CSV_IO_GUARD = threading.Lock()


def _lock_for(path: str) -> threading.RLock:
    norm = os.path.abspath(path)
    with _CSV_IO_GUARD:
        lk = _CSV_IO_LOCKS.get(norm)
        if lk is None:
            lk = threading.RLock()
            _CSV_IO_LOCKS[norm] = lk
        return lk


def get_workspace_root() -> Path:
    return Path(__file__).resolve().parents[3]


def get_rekov_dir() -> Path:
    return Path(__file__).resolve().parents[2]


def get_data_dir() -> Path:
    from app.core import database as db_mod
    return Path(db_mod.DATA_DIR).resolve()


def is_temp_sandbox() -> bool:
    if os.getenv("FORCE_SUPABASE_SESSION_SYNC") == "1":
        return False
    try:
        resolved = str(get_data_dir()).lower()
        tmp_root = str(Path(tempfile.gettempdir()).resolve()).lower()
        return resolved.startswith(tmp_root)
    except Exception:
        return False


def get_backup_dir() -> Path:
    if is_temp_sandbox():
        d = get_data_dir() / "backup_offline"
    else:
        d = get_workspace_root() / "data" / "backup_offline"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_tickets_archive_csv() -> Path:
    if is_temp_sandbox():
        d = get_data_dir() / "receptionist" / "tickets"
    else:
        d = get_rekov_dir() / "data" / "receptionist" / "tickets"
    d.mkdir(parents=True, exist_ok=True)
    return d / "tickets_archive.csv"


def md5_file(csv_path: str | Path) -> str:
    p = Path(csv_path)
    if not p.is_file():
        return ""
    try:
        return hashlib.md5(p.read_bytes()).hexdigest()
    except Exception:
        return ""


def read_csv_rows(csv_path: str | Path) -> Tuple[List[str], List[Dict[str, str]]]:
    p = Path(csv_path)
    if not p.is_file():
        return [], []
    with _lock_for(str(p)):
        try:
            with open(p, "r", encoding="utf-8", errors="replace", newline="") as f:
                reader = csv.DictReader(f)
                fieldnames = list(reader.fieldnames or [])
                rows = [{k: (v if v is not None else "") for k, v in row.items() if k} for row in reader]
                return fieldnames, rows
        except Exception:
            return [], []


def write_csv_rows(csv_path: str | Path, fieldnames: List[str], rows: List[Dict[str, Any]]) -> None:
    p = Path(csv_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with _lock_for(str(p)):
        tmp = p.with_name(f"{p.name}.tmp.{os.getpid()}.{threading.get_ident()}")
        try:
            with open(tmp, "w", encoding="utf-8", newline="") as f:
                writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
                writer.writeheader()
                for row in rows:
                    writer.writerow({k: ("" if row.get(k) is None else row.get(k)) for k in fieldnames})
                f.flush()
            for attempt in range(5):
                try:
                    os.replace(tmp, p)
                    return
                except PermissionError:
                    if attempt == 4:
                        raise
                    time.sleep(0.015 * (attempt + 1))
        finally:
            if tmp.exists():
                try:
                    tmp.unlink()
                except OSError:
                    pass


def upsert_csv_row(
    csv_path: str | Path,
    fieldnames: List[str],
    key_field: str,
    row_data: Dict[str, Any],
) -> None:
    p = Path(csv_path)
    with _lock_for(str(p)):
        existing_headers, rows = read_csv_rows(p)
        headers = list(fieldnames)
        for h in existing_headers:
            if h not in headers:
                headers.append(h)

        target_key = str(row_data.get(key_field) or "").strip()
        serialized = {k: ("" if row_data.get(k) is None else str(row_data.get(k))) for k in headers}

        updated = False
        if target_key:
            for idx, existing in enumerate(rows):
                if str(existing.get(key_field) or "").strip() == target_key:
                    rows[idx] = {**existing, **serialized}
                    updated = True
                    break
        if not updated:
            rows.append(serialized)
        write_csv_rows(p, headers, rows)


def load_ticket_archive_row(ticket_id: str) -> Dict[str, Any]:
    tid = str(ticket_id or "").strip()
    if not tid:
        return {}
    _, rows = read_csv_rows(get_tickets_archive_csv())
    for row in rows:
        if row.get("ticket_id") == tid or row.get("token_number") == tid:
            out = dict(row)
            for jfield in ("attached_docs", "combos_selected", "extra_items"):
                raw = out.get(jfield)
                if isinstance(raw, str) and raw.strip():
                    try:
                        out[jfield] = json.loads(raw)
                    except Exception:
                        pass
            return out
    return {}


def upsert_ticket_archive_row(payload: Dict[str, Any]) -> None:
    if not isinstance(payload, dict):
        return
    tid = str(payload.get("ticket_id") or "").strip()
    if not tid:
        return
    clean_row = {}
    for k, v in payload.items():
        if isinstance(v, (list, dict)):
            clean_row[k] = json.dumps(v, ensure_ascii=False)
        elif hasattr(v, "isoformat"):
            clean_row[k] = v.isoformat()
        elif v is None:
            clean_row[k] = ""
        else:
            clean_row[k] = str(v)

    headers = [
        "ticket_id", "token_number", "department_id", "department_name",
        "doctor_id", "doctor_name", "room_number", "patient_name", "patient_phone",
        "patient_age", "patient_gender", "session_id", "status", "priority_level",
        "triage_score", "combos_selected", "attached_docs", "extra_notes", "total_fee", "base_fee",
        "created_at", "estimated_call_time", "receipt_pdf_url", "call_attempts",
        "no_show_count", "promotion_note", "visit_verified", "verified_at",
        "verified_by", "verified_doctor_id", "receipt_version", "diagnosis",
        "prescription", "doctor_notes", "extra_items", "upgraded_at",
    ]
    upsert_csv_row(get_tickets_archive_csv(), headers, "ticket_id", clean_row)


def _discover_backup_sources() -> List[Tuple[str, Path, Optional[str]]]:
    """Return `(table_key, source_csv_path, supabase_table)` for all CSV stores."""
    data_dir = get_data_dir()
    rekov_db = get_rekov_dir() / "data" / "database"
    root_db = get_workspace_root() / "data" / "database"

    def _pick(name: str, alt: Optional[Path] = None) -> Path:
        p1 = data_dir / name
        if p1.is_file():
            return p1
        p2 = rekov_db / name
        if p2.is_file():
            return p2
        if alt and alt.is_file():
            return alt
        return p1

    sources: List[Tuple[str, Path, Optional[str]]] = [
        ("tickets", _pick("tickets.csv"), "rekov_tickets"),
        ("mobile_sessions", _pick("mobile_sessions.csv"), "rekov_mobile_sessions"),
        ("bot_sessions", _pick("bot_sessions.csv"), "rekov_bot_sessions"),
        ("whatsapp_sessions", _pick("whatsapp_sessions.csv"), "rekov_whatsapp_sessions"),
        ("ai_sessions", _pick("ai_sessions.csv", get_rekov_dir() / "data" / "ai_sessions" / "ai_sessions.csv"), "rekov_ai_sessions"),
        ("upgraded_receipts", _pick("upgraded_receipts.csv"), "rekov_upgraded_receipts"),
        ("receipts", _pick("receipts.csv"), "rekov_receipts"),
        ("session_events", _pick("session_events.csv"), "rekov_session_events"),
        ("doctors", _pick("doctors.csv", root_db / "doctors.csv"), "rekov_doctors"),
        ("departments", _pick("departments.csv", root_db / "departments.csv"), "rekov_departments"),
        ("combos", _pick("combos.csv", root_db / "combos.csv"), "rekov_combos"),
        ("patients", root_db / "patients.csv" if not is_temp_sandbox() else data_dir / "patients.csv", "rekov_patients"),
        ("schedules", root_db / "schedules.csv" if not is_temp_sandbox() else data_dir / "schedules.csv", "rekov_schedules"),
        ("receptionists", _pick("receptionists.csv", root_db / "receptionists.csv"), "rekov_receptionists"),
        ("rmd_doctor", _pick("rmd_doctor.csv", root_db / "rmd_doctor.csv"), "rmd_doctor"),
        ("rmd_receptionist", _pick("rmd_receptionist.csv", root_db / "rmd_receptionist.csv"), "rmd_receptionist"),
    ]
    return sources


def refresh_all_csv_backups(sync_results: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    """Write consolidated `.csv` backup tables + `backup_manifest.csv` into `data/backup_offline/`."""
    backup_dir = get_backup_dir()
    now_iso = datetime.now(timezone.utc).isoformat()
    manifest_rows: List[Dict[str, str]] = []
    synced_map = sync_results or {}
    total_rows = 0
    written_files = 0

    for table_key, src_path, sb_table in _discover_backup_sources():
        backup_name = f"{table_key}_backup.csv"
        backup_path = backup_dir / backup_name
        headers, rows = read_csv_rows(src_path)
        if not headers and backup_path.is_file():
            # Preserve existing backup if source has not yet materialized
            headers, rows = read_csv_rows(backup_path)
        if headers:
            write_csv_rows(backup_path, headers, rows)
            written_files += 1
        row_count = len(rows)
        total_rows += row_count
        manifest_rows.append({
            "table": table_key,
            "backup_file": backup_name,
            "source_csv": str(src_path),
            "rows": str(row_count),
            "md5": md5_file(backup_path),
            "backed_up_at": now_iso,
            "supabase_table": sb_table or "",
            "sync_status": synced_map.get(table_key, "local_csv_backed_up"),
        })

    # Keep consolidated ticket archive synchronized alongside backup tables
    t_headers, t_rows = read_csv_rows(get_data_dir() / "tickets.csv")
    if t_headers and t_rows:
        write_csv_rows(get_tickets_archive_csv(), t_headers, t_rows)

    manifest_headers = [
        "table", "backup_file", "source_csv", "rows",
        "md5", "backed_up_at", "supabase_table", "sync_status",
    ]
    write_csv_rows(backup_dir / "backup_manifest.csv", manifest_headers, manifest_rows)

    return {
        "backup_directory": str(backup_dir),
        "backup_files_count": written_files,
        "total_rows_backed_up": total_rows,
        "manifest_path": str(backup_dir / "backup_manifest.csv"),
    }


def list_csv_backup_files() -> List[Dict[str, Any]]:
    backup_dir = get_backup_dir()
    if not backup_dir.is_dir():
        return []
    out: List[Dict[str, Any]] = []
    for p in sorted(backup_dir.glob("*.csv")):
        if not p.is_file():
            continue
        _, rows = read_csv_rows(p)
        st = p.stat()
        out.append({
            "name": p.name,
            "rows": len(rows),
            "size_bytes": st.st_size,
            "modified_at": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        })
    return out


def pull_remote_tickets_into_csv(client) -> int:
    """Pull any tickets from Supabase missing in local `tickets.csv` (bidirectional recovery)."""
    if client is None or is_temp_sandbox():
        return 0
    from app.core.csv_store import _parse_dt
    from app.core.database import SessionLocal, TicketModel
    from app.services.storage_service import sb_table

    db = SessionLocal()
    try:
        local_ids = {r[0] for r in db.query(TicketModel.ticket_id).all() if r and r[0]}
        try:
            id_res = sb_table(client, "tickets").select("ticket_id").order("created_at", desc=True).limit(500).execute()
            remote_ids = [str(r.get("ticket_id") or "").strip() for r in (id_res.data or []) if r.get("ticket_id")]
        except Exception as exc:
            print(f"[SUPABASE] Ticket pull skipped: {exc}")
            return 0

        missing_ids = [tid for tid in remote_ids if tid not in local_ids]
        if not missing_ids:
            return 0

        remote_rows: List[Dict[str, Any]] = []
        for i in range(0, len(missing_ids), 50):
            batch_ids = missing_ids[i : i + 50]
            res = sb_table(client, "tickets").select("*").in_("ticket_id", batch_ids).execute()
            remote_rows.extend(res.data or [])
    except Exception as exc:
        print(f"[SUPABASE] Ticket pull skipped: {exc}")
        db.close()
        return 0

    pri_inv = {3: "EMERGENCY", "3": "EMERGENCY", 2: "URGENT", "2": "URGENT", 1: "STANDARD", "1": "STANDARD"}
    pulled = 0
    try:
        for rr in remote_rows:
            tid = str(rr.get("ticket_id") or "").strip()
            tok = str(rr.get("token_number") or "").strip()
            if not tid or not tok or tid in local_ids:
                continue
            raw_pri = rr.get("priority_level")
            pri_str = pri_inv.get(raw_pri, str(raw_pri or "STANDARD").upper())
            if pri_str not in ("EMERGENCY", "URGENT", "STANDARD"):
                pri_str = "STANDARD"
            docs = rr.get("attached_docs") or []
            db.add(
                TicketModel(
                    ticket_id=tid,
                    token_number=tok,
                    department_id=str(rr.get("department_id") or "dep_gen"),
                    department_name=str(rr.get("department_name") or "General Medicine"),
                    doctor_id=rr.get("doctor_id") or None,
                    doctor_name=str(rr.get("doctor_name") or "Duty Specialist"),
                    room_number=str(rr.get("room_number") or "Desk A"),
                    patient_name=str(rr.get("patient_name") or "Patient"),
                    patient_phone=rr.get("patient_phone") or None,
                    patient_age=int(rr["patient_age"]) if rr.get("patient_age") is not None else None,
                    patient_gender=rr.get("patient_gender") or None,
                    session_id=rr.get("session_id") or None,
                    attached_docs=docs if isinstance(docs, str) else json.dumps(docs),
                    extra_notes=str(rr.get("extra_notes") or "").strip() or None,
                    status=str(rr.get("status") or "WAITING"),
                    priority_level=pri_str,
                    triage_score=int(rr.get("triage_score") or 1),
                    total_fee=float(rr.get("total_fee") or 0.0),
                    receipt_pdf_url=rr.get("receipt_pdf_url") or None,
                    created_at=_parse_dt(rr.get("created_at")) or datetime.utcnow(),
                    expires_at=_parse_dt(rr.get("expires_at")),
                    synced=True,
                )
            )
            local_ids.add(tid)
            pulled += 1
        if pulled:
            db.commit()
            print(f"[SUPABASE] PULL OK     Pulled {pulled} ticket(s) from Supabase into tickets.csv")
    except Exception as exc:
        print(f"[SUPABASE] Ticket pull merge error: {exc}")
    finally:
        db.close()
    return pulled
