"""
BackupVerifier — Bidirectional Supabase <-> Local Pure-CSV Verifier.

Logic:
  1. On startup: detect if Supabase catalog tables are empty -> seed from canonical CSVs.
  2. Every cycle: compare CSV MD5 hashes against `backupverifier_state.csv`:
     - Offline edits detected in local CSV -> push to Supabase.
     - Remote rows present in Supabase missing locally -> pull back into local CSVs.
  3. Push unsynced CSV tickets + pull remote tickets via `csv_backup_service`.
  4. Write consolidated `*_backup.csv` snapshots into `data/backup_offline/` (no `.json` backups!).
"""

import logging
import os
import shutil
import socket
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

from dotenv import load_dotenv

from app.core.config import settings
from app.services.csv_backup_service import (
    get_backup_dir,
    get_data_dir,
    get_rekov_dir,
    get_workspace_root,
    is_temp_sandbox,
    md5_file,
    pull_remote_tickets_into_csv,
    read_csv_rows,
    refresh_all_csv_backups,
    write_csv_rows,
)

logger = logging.getLogger("backupverifier")
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(
        logging.Formatter("%(asctime)s [BackupVerifier] %(levelname)s %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    )
    logger.addHandler(_handler)
logger.setLevel(logging.INFO)

ROOT_DIR = str(get_workspace_root())
REKOV_DB_DIR = str(get_rekov_dir() / "data" / "database")
ROOT_DB_DIR = str(get_workspace_root() / "data" / "database")
RDB_DIR = str(get_workspace_root() / "data" / "receptionist" / "rdbmanager")
BACKUP_DIR = str(get_backup_dir())
STATE_CSV_FILE = str(get_workspace_root() / "data" / "backupverifier_state.csv")

CSV_TABLE_MAP: Dict[str, str] = {
    "doctors.csv": "rekov_doctors",
    "departments.csv": "rekov_departments",
    "patients.csv": "rekov_patients",
    "schedules.csv": "rekov_schedules",
}

load_dotenv()
load_dotenv(os.path.join(ROOT_DIR, ".env"))
load_dotenv(os.path.join(str(get_rekov_dir()), ".env"))

SUPABASE_URL = settings.SUPABASE_URL
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_KEY")
    or getattr(settings, "SUPABASE_SERVICE_KEY", "")
    or settings.SUPABASE_KEY
)


def _resolve_catalog_csv_path(csv_file: str) -> str:
    rekov_cand = os.path.join(REKOV_DB_DIR, csv_file)
    if os.path.isfile(rekov_cand):
        return rekov_cand
    return os.path.join(ROOT_DB_DIR, csv_file)


def _mirror_catalog_csv(csv_file: str, src_path: str) -> None:
    if csv_file not in ("doctors.csv", "departments.csv") or not os.path.isfile(src_path):
        return
    for dest_dir in (REKOV_DB_DIR, ROOT_DB_DIR, RDB_DIR):
        dest = os.path.join(dest_dir, csv_file)
        if os.path.abspath(dest) == os.path.abspath(src_path):
            continue
        try:
            os.makedirs(dest_dir, exist_ok=True)
            shutil.copy2(src_path, dest)
        except Exception:
            pass


def _is_online() -> bool:
    try:
        if not SUPABASE_URL or "YOUR_PROJECT" in SUPABASE_URL.upper():
            return False
        host = SUPABASE_URL.replace("https://", "").replace("http://", "").split("/")[0].split(":")[0]
        if not host:
            return False
        with socket.create_connection((host, 443), timeout=3):
            return True
    except Exception:
        return False


def _get_supabase_client():
    try:
        from app.services.storage_service import get_supabase_client

        cli = get_supabase_client()
        if cli is not None:
            return cli
    except Exception:
        pass
    if not SUPABASE_URL or not SUPABASE_KEY:
        return None
    try:
        from supabase import create_client

        return create_client(SUPABASE_URL, SUPABASE_KEY)
    except Exception as e:
        logger.warning(f"Supabase client init failed: {e}")
        return None


def _state_csv_path() -> Path:
    if is_temp_sandbox():
        return get_data_dir() / "backupverifier_state.csv"
    return Path(STATE_CSV_FILE)


def _load_state() -> Dict[str, str]:
    state: Dict[str, str] = {}
    _, rows = read_csv_rows(_state_csv_path())
    for row in rows:
        k = (row.get("key") or "").strip()
        if k:
            state[k] = row.get("value", "")
    return state


def _save_state(state: Dict[str, str]) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    rows = [{"key": k, "value": str(v), "updated_at": now_iso} for k, v in sorted(state.items())]
    write_csv_rows(_state_csv_path(), ["key", "value", "updated_at"], rows)


class BackupVerifier:
    def __init__(self):
        self.state = _load_state()

    def _seed_if_empty(self, client, csv_file: str, table: str):
        csv_path = _resolve_catalog_csv_path(csv_file)
        if not os.path.isfile(csv_path):
            return
        headers, rows = read_csv_rows(csv_path)
        if not rows:
            return
        from app.services.storage_service import sb_table
        try:
            result = sb_table(client, table).select("id", count="exact").limit(1).execute()
            count = result.count if result.count is not None else len(result.data or [])
        except Exception as e:
            logger.warning(f"[{table}] Could not check row count: {e}")
            return

        if count == 0:
            logger.info(f"[{table}] Supabase is empty — seeding {len(rows)} rows from {csv_file}")
            try:
                for i in range(0, len(rows), 100):
                    sb_table(client, table).upsert(rows[i : i + 100], on_conflict="id").execute()
            except Exception as e:
                logger.error(f"[{table}] Seed failed: {e}")

    def _push_csv_to_supabase(self, client, csv_file: str, table: str) -> str:
        from app.services.storage_service import sb_table
        csv_path = _resolve_catalog_csv_path(csv_file)
        current_hash = md5_file(csv_path)
        if not current_hash or current_hash == self.state.get(f"hash_{csv_file}", ""):
            return "in_sync"

        _, rows = read_csv_rows(csv_path)
        if not rows:
            return "empty"

        logger.info(f"[{table}] CSV edited offline — pushing {len(rows)} rows to Supabase")
        try:
            for i in range(0, len(rows), 100):
                sb_table(client, table).upsert(rows[i : i + 100], on_conflict="id").execute()
            self.state[f"hash_{csv_file}"] = current_hash
            return f"pushed_{len(rows)}"
        except Exception as e:
            logger.error(f"[{table}] CSV -> Supabase push failed: {e}")
            return "push_error"

    def _pull_supabase_to_csv(self, client, csv_file: str, table: str) -> str:
        from app.services.storage_service import sb_table
        csv_path = _resolve_catalog_csv_path(csv_file)
        headers, local_rows = read_csv_rows(csv_path)
        local_ids = {row.get("id") for row in local_rows if row.get("id")}

        try:
            remote_rows = (sb_table(client, table).select("*").execute()).data or []
        except Exception as e:
            logger.warning(f"[{table}] Could not pull from Supabase: {e}")
            return "pull_error"

        new_remote = [r for r in remote_rows if str(r.get("id")) not in local_ids]
        if not new_remote:
            return "in_sync"

        fieldnames = headers or list(new_remote[0].keys())
        merged = local_rows + [
            {k: str(r.get(k)) if r.get(k) is not None else "" for k in fieldnames}
            for r in new_remote
        ]
        write_csv_rows(csv_path, fieldnames, merged)
        _mirror_catalog_csv(csv_file, csv_path)
        self.state[f"hash_{csv_file}"] = md5_file(csv_path)
        logger.info(f"[{table}] Pulled {len(new_remote)} new row(s) from Supabase into {csv_file}")
        return f"pulled_{len(new_remote)}"

    def _sync_csv_tickets(self, client) -> str:
        from app.core.database import SessionLocal, TicketModel
        from app.services.sync_service import _build_ticket_sync_payload, _upsert_ticket_record

        pushed = 0
        db = SessionLocal()
        try:
            unsynced = db.query(TicketModel).filter(TicketModel.synced == False).all()
            if unsynced:
                logger.info(f"[tickets] Pushing {len(unsynced)} unsynced CSV ticket(s) to Supabase")
                for record in unsynced:
                    payload = _build_ticket_sync_payload(record, SUPABASE_URL)
                    if _upsert_ticket_record(client, db, record, payload):
                        pushed += 1
                db.commit()
        except Exception as e:
            logger.error(f"[tickets] CSV sync error: {e}")
        finally:
            db.close()

        pulled = pull_remote_tickets_into_csv(client)
        return f"synced (pushed={pushed}, pulled={pulled})"

    def verify_and_sync(self):
        if is_temp_sandbox():
            refresh_all_csv_backups()
            return

        online = _is_online()
        logger.info(f"--- BackupVerifier Pure-CSV cycle --- [{'ONLINE' if online else 'OFFLINE'}] ---")

        if not online:
            for csv_file in CSV_TABLE_MAP:
                csv_path = _resolve_catalog_csv_path(csv_file)
                self.state[f"offline_hash_{csv_file}"] = md5_file(csv_path)
            refresh_all_csv_backups()
            _save_state(self.state)
            return

        client = _get_supabase_client()
        if not client:
            refresh_all_csv_backups()
            return

        sync_statuses: Dict[str, str] = {}
        for csv_file, table in CSV_TABLE_MAP.items():
            try:
                self._seed_if_empty(client, csv_file, table)
                p_st = self._push_csv_to_supabase(client, csv_file, table)
                pl_st = self._pull_supabase_to_csv(client, csv_file, table)
                sync_statuses[table] = pl_st if pl_st != "in_sync" else p_st
            except Exception as e:
                logger.error(f"[{table}] Unexpected error: {e}")

        sync_statuses["tickets"] = self._sync_csv_tickets(client)
        refresh_all_csv_backups(sync_results=sync_statuses)
        _save_state(self.state)
        logger.info("--- BackupVerifier Pure-CSV cycle complete ---")
