"""
rekov/app/core/database.py
==========================
Pure-CSV Database Layer for MediVERSE / Rekov.
All structured runtime tables live as atomic UTF-8 `.csv` files inside DATA_DIR
(`tickets.csv`, `mobile_sessions.csv`, `bot_sessions.csv`, `whatsapp_sessions.csv`,
`doctor_credentials.csv`) alongside catalog CSVs (`doctors.csv`, `departments.csv`,
`combos.csv`, `receipts.csv`, `upgraded_receipts.csv`, `ai_sessions.csv`, `session_events.csv`).
"""

from __future__ import annotations

import csv
import json
import os
import sqlite3
from datetime import datetime, timedelta
from typing import Any, Dict, List

from app.core.csv_store import (
    CsvColumn,
    CsvEngine,
    CsvModelBase,
    CsvSession,
    _parse_dt,
    asc,
    desc,
)

# Canonical database directory: always rekov/data/database unless overridden by env DATA_DIR
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA_DIR = os.getenv("DATA_DIR") or os.path.join(BACKEND_DIR, "data", "database")
os.makedirs(DATA_DIR, exist_ok=True)

# CSV-first engine (zero SQLite .db creation at runtime)
DB_PATH = os.path.join(DATA_DIR, "tickets.csv")
engine = CsvEngine(lambda: DATA_DIR)


def SessionLocal() -> CsvSession:
    return CsvSession(engine)


Base = CsvModelBase


class TicketModel(CsvModelBase):
    __tablename__ = "tickets"

    id = CsvColumn(int, primary_key=True)
    ticket_id = CsvColumn(str, unique=True, nullable=False, default="")
    token_number = CsvColumn(str, nullable=False, default="")
    department_id = CsvColumn(str, nullable=False, default="")
    department_name = CsvColumn(str, nullable=False, default="")
    doctor_id = CsvColumn(str, nullable=True)
    doctor_name = CsvColumn(str, nullable=False, default="")
    room_number = CsvColumn(str, nullable=False, default="")
    patient_name = CsvColumn(str, nullable=False, default="")
    patient_phone = CsvColumn(str, nullable=True)
    patient_age = CsvColumn(int, nullable=True)
    patient_gender = CsvColumn(str, nullable=True)
    session_id = CsvColumn(str, nullable=True)
    attached_docs = CsvColumn(str, nullable=False, default="[]")
    extra_notes = CsvColumn(str, nullable=True, default="")
    status = CsvColumn(str, nullable=False, default="WAITING")
    priority_level = CsvColumn(str, nullable=False, default="STANDARD")
    triage_score = CsvColumn(int, nullable=False, default=1)
    combos_selected = CsvColumn(str, nullable=False, default="[]")
    total_fee = CsvColumn(float, nullable=False, default=0.0)
    created_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow)
    expires_at = CsvColumn(datetime, nullable=True, default=lambda: datetime.utcnow() + timedelta(hours=24))
    estimated_call_time = CsvColumn(str, nullable=True)
    synced = CsvColumn(bool, nullable=False, default=False)
    receipt_pdf_url = CsvColumn(str, nullable=True)
    call_attempts = CsvColumn(int, nullable=False, default=0)
    last_called_at = CsvColumn(datetime, nullable=True)
    next_call_at = CsvColumn(datetime, nullable=True)
    rss_score = CsvColumn(float, nullable=False, default=0.0)
    rss_rank = CsvColumn(int, nullable=False, default=0)
    no_show_count = CsvColumn(int, nullable=False, default=0)
    promotion_note = CsvColumn(str, nullable=True)


class WhatsappSession(CsvModelBase):
    __tablename__ = "whatsapp_sessions"

    id = CsvColumn(int, primary_key=True)
    phone_number = CsvColumn(str, nullable=False, default="")
    status = CsvColumn(str, nullable=False, default="pending")
    created_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow)


class BotSession(CsvModelBase):
    __tablename__ = "bot_sessions"

    id = CsvColumn(int, primary_key=True)
    session_id = CsvColumn(str, unique=True, nullable=False, default="")
    platform = CsvColumn(str, nullable=False, default="")
    chat_id = CsvColumn(str, nullable=False, default="")
    state = CsvColumn(str, nullable=False, default="{}")
    created_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow)
    updated_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow, onupdate=datetime.utcnow)


class DoctorCredentials(CsvModelBase):
    __tablename__ = "doctor_credentials"

    id = CsvColumn(int, primary_key=True)
    doctor_id = CsvColumn(str, unique=True, nullable=False, default="")
    username = CsvColumn(str, nullable=False, default="")
    password_hash = CsvColumn(str, nullable=False, default="")
    role = CsvColumn(str, nullable=False, default="doctor")
    created_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow)


class RmdDoctor(CsvModelBase):
    __tablename__ = "rmd_doctor"

    id = CsvColumn(int, primary_key=True)
    doctor_id = CsvColumn(str, unique=True, nullable=False, default="")
    name = CsvColumn(str, nullable=False, default="")
    department_id = CsvColumn(str, nullable=False, default="")
    specialty = CsvColumn(str, nullable=False, default="")
    room_number = CsvColumn(str, nullable=False, default="")
    username = CsvColumn(str, unique=True, nullable=False, default="")
    password_hash = CsvColumn(str, nullable=False, default="")
    role = CsvColumn(str, nullable=False, default="DOCTOR")
    is_active = CsvColumn(bool, nullable=False, default=True)
    created_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow)


class RmdReceptionist(CsvModelBase):
    __tablename__ = "rmd_receptionist"

    id = CsvColumn(int, primary_key=True)
    receptionist_id = CsvColumn(str, unique=True, nullable=False, default="")
    name = CsvColumn(str, nullable=False, default="")
    desk_label = CsvColumn(str, nullable=False, default="Front Desk")
    username = CsvColumn(str, unique=True, nullable=False, default="")
    password_hash = CsvColumn(str, nullable=False, default="")
    role = CsvColumn(str, nullable=False, default="RECEPTIONIST")
    is_active = CsvColumn(bool, nullable=False, default=True)
    created_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow)


class MobileSession(CsvModelBase):
    """Pairs a kiosk session to a phone-submitted form via rotating QR code."""
    __tablename__ = "mobile_sessions"

    id = CsvColumn(int, primary_key=True)
    session_id = CsvColumn(str, unique=True, nullable=False, default="")
    status = CsvColumn(str, nullable=False, default="PENDING")
    patient_name = CsvColumn(str, nullable=True)
    patient_phone = CsvColumn(str, nullable=True)
    patient_dob = CsvColumn(str, nullable=True)
    department_id = CsvColumn(str, nullable=True)
    chief_complaint = CsvColumn(str, nullable=True)
    documents = CsvColumn(str, nullable=False, default="[]")
    meta_json = CsvColumn(str, nullable=False, default="{}")
    created_at = CsvColumn(datetime, nullable=False, default=datetime.utcnow)
    expires_at = CsvColumn(datetime, nullable=True, default=lambda: datetime.utcnow() + timedelta(minutes=5))


def _hash_password(password: str) -> str:
    import hashlib
    return hashlib.sha256(password.encode()).hexdigest()


def hash_rmd_password(password: str, salt_hex: str | None = None, iterations: int = 600_000) -> str:
    """Hash a rekovMD staff password using PBKDF2-HMAC-SHA256 with a random 16-byte salt."""
    import hashlib
    import secrets

    if not password:
        raise ValueError("Password must not be empty")
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def verify_rmd_password(password: str, stored_hash: str) -> bool:
    """Verify a password against a stored PBKDF2-SHA256 (or legacy SHA-256) hash in constant time."""
    import hashlib
    import hmac

    if not password or not stored_hash:
        return False
    parts = str(stored_hash).strip().split("$")
    if len(parts) == 4 and parts[0] == "pbkdf2_sha256":
        try:
            iterations = int(parts[1])
            salt = bytes.fromhex(parts[2])
            expected = bytes.fromhex(parts[3])
        except (ValueError, TypeError):
            return False
        if iterations < 100_000 or not salt or not expected:
            return False
        derived = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
        return hmac.compare_digest(derived, expected)
    if len(parts) == 1 and len(parts[0]) == 64:
        legacy = hashlib.sha256(password.encode("utf-8")).hexdigest()
        return hmac.compare_digest(legacy, parts[0].lower())
    return False


_SEEDED_RMD_DOCTORS = (
    {
        "doctor_id": "doc_1",
        "name": "Dr. Amit Sharma",
        "department_id": "dep_gen",
        "specialty": "Family Medicine & Internal Care",
        "room_number": "Room 101",
        "username": "dr.amit",
        "password_hash": "pbkdf2_sha256$600000$65530e78847417fa4069cf23d8ce3abd$7b599cccf17640602f4cf22be60edd5e98c4f4d02212102546aff5beb5a79b1e",
    },
    {
        "doctor_id": "doc_2",
        "name": "Dr. Priya Patel",
        "department_id": "dep_card",
        "specialty": "Cardiologist & ECG Specialist",
        "room_number": "Room 204",
        "username": "dr.priya",
        "password_hash": "pbkdf2_sha256$600000$73af5ebe1ec5829a7abb29abf3350349$e056f45f14ea52a7a46fe89631b98a6f9183bbf116924b519069120ef42e9e25",
    },
    {
        "doctor_id": "doc_3",
        "name": "Dr. Rahul Verma",
        "department_id": "dep_ortho",
        "specialty": "Orthopedic Surgeon & Joint Specialist",
        "room_number": "Room 105",
        "username": "dr.rahul",
        "password_hash": "pbkdf2_sha256$600000$c98ae8d5288f87205abf94ef82763056$f22cf75898323dde1aca198cac61a718957e8ba88df7de2ac1ea8b93bb55fe12",
    },
    {
        "doctor_id": "doc_4",
        "name": "Dr. Neha Singh",
        "department_id": "dep_ped",
        "specialty": "Pediatrician & Child Health Specialist",
        "room_number": "Room 106",
        "username": "dr.neha",
        "password_hash": "pbkdf2_sha256$600000$e3a0705e0cebb7d498093ca7c5c30ff1$9613fd48b41cdfb0cdefe66d21467f955675cfbad1f76df8dbca97dabe337b51",
    },
    {
        "doctor_id": "doc_8",
        "name": "Dr. Ananya Roy",
        "department_id": "dep_card",
        "specialty": "Interventional Cardiologist",
        "room_number": "Room 201",
        "username": "dr.ananya",
        "password_hash": "pbkdf2_sha256$600000$596de8a6a376197de60c51409aa3e478$272badca44672ab7760e7da9c23329ec63ccc005598e6959d26838f10158c19e",
    },
    {
        "doctor_id": "doc_5",
        "name": "Dr. Rekov Tester",
        "department_id": "dep_gen",
        "specialty": "General Medicine (QA Tester)",
        "room_number": "Room 102",
        "username": "rekovd",
        "password_hash": "pbkdf2_sha256$600000$2632b0df6dc9a439049cfa7a30903338$23c999ed764271448fec53bb09bc38e7d86038a087565204fa7b924c140a2880",
    },
)

_SEEDED_RMD_RECEPTIONISTS = (
    {
        "receptionist_id": "rec_1",
        "name": "Anjali Mehta",
        "desk_label": "Main Front Desk",
        "username": "rec.anjali",
        "password_hash": "pbkdf2_sha256$600000$f3bed873e001a1adcdaa7403df63cc50$e7bebe02e9936bcb490949c80c5ee34013c291532781ee1376203becb8daa2b0",
    },
    {
        "receptionist_id": "rec_2",
        "name": "Rohan Kulkarni",
        "desk_label": "Billing & Registration Desk",
        "username": "rec.rohan",
        "password_hash": "pbkdf2_sha256$600000$5bf9a7c7c98fe0f27a85888c6960c660$289a9d25f0523ec85290feb52b54965d61f504d8e40ca31fe1ca29ce8e2fe3fa",
    },
    {
        "receptionist_id": "rec_3",
        "name": "Sneha Nair",
        "desk_label": "Emergency Intake Desk",
        "username": "rec.sneha",
        "password_hash": "pbkdf2_sha256$600000$6762e5aa2b5ac6788445fdac252e86c8$32954865f8edb7cdc0497db22f6470bdb9032b8f4ffb1464235d8560063858f0",
    },
    {
        "receptionist_id": "rec_4",
        "name": "Vikram Deshmukh",
        "desk_label": "Night Shift Control Desk",
        "username": "rec.vikram",
        "password_hash": "pbkdf2_sha256$600000$0ff3578cc147c18c16ce9cf0bb50cd6e$c9732a7b3f3a0f66b847e6bb814955afab264cfecb543480a2ebc69d4c297307",
    },
    {
        "receptionist_id": "rec_5",
        "name": "Rekov Manager Tester",
        "desk_label": "Supervisor & QA Desk",
        "username": "rekovm",
        "password_hash": "pbkdf2_sha256$600000$f1f5405ed045de5760e7f1404391ace4$245ecaf602083b534a879f3adf429372ce6edeb708ce1dd58ef042fc311a5aa4",
    },
)


def seed_rmd_staff(db: CsvSession) -> None:
    """Seed rmd_doctor and rmd_receptionist Pure-CSV tables and backfill missing seeded users."""
    changed = False
    existing_docs = db.query(RmdDoctor).all()
    existing_doc_usernames = {(r.username or "").strip().lower() for r in existing_docs}
    existing_doc_ids = {r.doctor_id for r in existing_docs}
    for item in _SEEDED_RMD_DOCTORS:
        if item["username"].lower() not in existing_doc_usernames and item["doctor_id"] not in existing_doc_ids:
            db.add(RmdDoctor(role="DOCTOR", is_active=True, **item))
            existing_doc_usernames.add(item["username"].lower())
            existing_doc_ids.add(item["doctor_id"])
            changed = True

    existing_recs = db.query(RmdReceptionist).all()
    existing_rec_usernames = {(r.username or "").strip().lower() for r in existing_recs}
    existing_rec_ids = {r.receptionist_id for r in existing_recs}
    for item in _SEEDED_RMD_RECEPTIONISTS:
        if item["username"].lower() not in existing_rec_usernames and item["receptionist_id"] not in existing_rec_ids:
            db.add(RmdReceptionist(role="RECEPTIONIST", is_active=True, **item))
            existing_rec_usernames.add(item["username"].lower())
            existing_rec_ids.add(item["receptionist_id"])
            changed = True

    if changed:
        db.commit()


def seed_doctors(db: CsvSession) -> None:
    """Seed default doctor credentials if credentials CSV is empty."""
    if db.query(DoctorCredentials).first():
        return

    defaults = [
        {"doctor_id": "doc_1", "username": "dr.vance", "password": "rekov123"},
        {"doctor_id": "doc_2", "username": "dr.rostova", "password": "rekov123"},
        {"doctor_id": "doc_3", "username": "dr.thorne", "password": "rekov123"},
        {"doctor_id": "doc_4", "username": "dr.jenkins", "password": "rekov123"},
    ]

    for d in defaults:
        db.add(
            DoctorCredentials(
                doctor_id=d["doctor_id"],
                username=d["username"],
                password_hash=_hash_password(d["password"]),
            )
        )
    db.commit()


def _parse_archive_dt(raw_val: Any, fallback_mtime: float) -> datetime:
    if isinstance(raw_val, datetime):
        return raw_val.replace(tzinfo=None) if raw_val.tzinfo else raw_val
    if isinstance(raw_val, str) and raw_val.strip():
        parsed = _parse_dt(raw_val.strip())
        if parsed:
            return parsed
        try:
            t_part = datetime.strptime(raw_val.strip(), "%H:%M:%S").time()
            base_date = datetime.utcfromtimestamp(fallback_mtime).date()
            return datetime.combine(base_date, t_part)
        except Exception:
            pass
    return datetime.utcfromtimestamp(fallback_mtime)


def _resolve_storage_root(data_dir: str) -> str:
    abs_dir = os.path.abspath(data_dir)
    if os.path.basename(abs_dir).lower() == "database":
        return os.path.dirname(abs_dir)
    return abs_dir


def _import_legacy_sqlite_if_needed(db: CsvSession) -> int:
    """One-time lossless import from legacy local.db into Pure CSV tables when CSVs are empty."""
    tickets_csv = os.path.join(DATA_DIR, "tickets.csv")
    if os.path.isfile(tickets_csv) and db.query(TicketModel).first() is not None:
        return 0

    candidates = [os.path.join(DATA_DIR, "local.db")]
    if os.path.basename(os.path.abspath(DATA_DIR)).lower() == "database":
        parent = os.path.dirname(os.path.abspath(DATA_DIR))
        candidates.append(os.path.join(parent, "local.db"))

    sqlite_path = next((p for p in candidates if os.path.isfile(p) and os.path.getsize(p) > 0), None)
    if not sqlite_path:
        return 0

    imported = 0
    try:
        conn = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        table_models = [
            ("tickets", TicketModel, "ticket_id"),
            ("mobile_sessions", MobileSession, "session_id"),
            ("bot_sessions", BotSession, "session_id"),
            ("whatsapp_sessions", WhatsappSession, "id"),
            ("doctor_credentials", DoctorCredentials, "doctor_id"),
        ]
        existing_tables = {
            r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        for tbl_name, model_cls, uniq_key in table_models:
            if tbl_name not in existing_tables:
                continue
            existing_vals = {
                getattr(obj, uniq_key) for obj in db.query(model_cls).all() if getattr(obj, uniq_key, None) is not None
            }
            for row in conn.execute(f"SELECT * FROM {tbl_name}").fetchall():
                d = dict(row)
                uval = d.get(uniq_key)
                if uniq_key != "id" and uval in existing_vals:
                    continue
                if uniq_key == "id" and uval in existing_vals:
                    continue
                clean_kwargs: Dict[str, Any] = {}
                for cname, col in model_cls._csv_columns.items():
                    if cname in d:
                        val = d[cname]
                        if col.col_type is datetime and isinstance(val, str):
                            val = _parse_dt(val)
                        elif col.col_type is bool and val is not None:
                            val = bool(int(val)) if str(val).isdigit() else bool(val)
                        clean_kwargs[cname] = val
                db.add(model_cls(**clean_kwargs))
                if uval is not None:
                    existing_vals.add(uval)
                imported += 1
        conn.close()
        if imported:
            db.commit()
            print(f"[CSV MIGRATE] Imported {imported} legacy row(s) from {os.path.basename(sqlite_path)} into Pure CSV store.")
    except Exception as exc:
        print(f"[CSV MIGRATE] SQLite import warning: {exc}")
    return imported


def _rehydrate_tickets_from_archives(db: CsvSession) -> int:
    """Restore any tickets missing from tickets.csv using CSV/legacy disk archives."""
    data_parent = _resolve_storage_root(DATA_DIR)
    csv_archives = [
        os.path.join(data_parent, "receptionist", "tickets", "tickets_archive.csv"),
        os.path.join(os.path.dirname(data_parent), "data", "backup_offline", "tickets_backup.csv"),
        os.path.join(data_parent, "backup_offline", "tickets_backup.csv"),
    ]
    json_dirs = [
        os.path.join(data_parent, "receptionist", "tickets"),
        os.path.join(data_parent, "backup_offline"),
    ]
    existing_ids = {r[0] for r in db.query(TicketModel.ticket_id).all() if r and r[0]}
    restored = 0
    pri_map = {
        3: "EMERGENCY", "3": "EMERGENCY", "EMERGENCY": "EMERGENCY",
        2: "URGENT", "2": "URGENT", "URGENT": "URGENT",
        1: "STANDARD", "1": "STANDARD", "STANDARD": "STANDARD",
    }

    def _absorb_record(data: Dict[str, Any], mtime: float) -> None:
        nonlocal restored
        tid = str(data.get("ticket_id") or "").strip()
        tok = str(data.get("token_number") or "").strip()
        if not tid or not tok or tid in existing_ids:
            return
        created_dt = _parse_archive_dt(data.get("created_at"), mtime)
        last_called_dt = _parse_archive_dt(data.get("last_called_at"), mtime) if data.get("last_called_at") else None
        pri_raw = data.get("priority_level", "STANDARD")
        pri_str = pri_map.get(pri_raw, pri_map.get(str(pri_raw).upper(), "STANDARD"))

        docs_val = data.get("attached_docs") or "[]"
        combos_val = data.get("combos_selected") or "[]"
        age_raw = data.get("patient_age")
        age_val = int(float(age_raw)) if age_raw not in (None, "") else None
        db.add(
            TicketModel(
                ticket_id=tid,
                token_number=tok,
                department_id=str(data.get("department_id") or "dep_gen"),
                department_name=str(data.get("department_name") or "General Medicine"),
                doctor_id=data.get("doctor_id") or None,
                doctor_name=str(data.get("doctor_name") or "Duty Specialist"),
                room_number=str(data.get("room_number") or "Desk A"),
                patient_name=str(data.get("patient_name") or "Patient"),
                patient_phone=data.get("patient_phone") or None,
                patient_age=age_val,
                patient_gender=data.get("patient_gender") or None,
                session_id=data.get("session_id") or None,
                attached_docs=docs_val if isinstance(docs_val, str) else json.dumps(docs_val),
                status=str(data.get("status") or "WAITING"),
                priority_level=pri_str,
                triage_score=int(float(data.get("triage_score") or 1)),
                combos_selected=combos_val if isinstance(combos_val, str) else json.dumps(combos_val),
                total_fee=float(data.get("total_fee") or 0.0),
                created_at=created_dt,
                expires_at=created_dt + timedelta(hours=24),
                estimated_call_time=data.get("estimated_call_time") or "~5-10 mins",
                synced=str(data.get("synced", "")).lower() in ("1", "true", "yes"),
                receipt_pdf_url=data.get("receipt_pdf_url") or None,
                call_attempts=int(float(data.get("call_attempts") or 0)),
                last_called_at=last_called_dt,
                rss_score=float(data.get("rss_score") or 0.0),
                rss_rank=int(float(data.get("rss_rank") or 0)),
                no_show_count=int(float(data.get("no_show_count") or 0)),
                promotion_note=data.get("promotion_note") or None,
            )
        )
        existing_ids.add(tid)
        restored += 1

    # 1. Preferred consolidated CSV archives
    for csv_fp in csv_archives:
        if not os.path.isfile(csv_fp):
            continue
        try:
            mtime = os.path.getmtime(csv_fp)
            with open(csv_fp, "r", encoding="utf-8", errors="replace", newline="") as cf:
                for row in csv.DictReader(cf):
                    _absorb_record(dict(row), mtime)
        except Exception as exc:
            print(f"CSV archive rehydrate warning for {csv_fp}: {exc}")

    # 2. Legacy per-ticket JSON archives (import only if not already in CSV)
    for adir in json_dirs:
        if not os.path.isdir(adir):
            continue
        try:
            entries = sorted(os.listdir(adir))
        except Exception:
            continue
        for fname in entries:
            if not fname.endswith(".json") or fname.endswith("_backup.json"):
                continue
            fpath = os.path.join(adir, fname)
            if not os.path.isfile(fpath):
                continue
            try:
                with open(fpath, "r", encoding="utf-8") as rf:
                    data = json.load(rf)
                if isinstance(data, dict):
                    _absorb_record(data, os.path.getmtime(fpath))
            except Exception as exc:
                print(f"Rehydrate warning for {fname}: {exc}")

    if restored:
        db.commit()
        print(f"[CSV REHYDRATE] Restored {restored} ticket(s) from archives into tickets.csv")
    return restored


def _ensure_empty_table_headers() -> None:
    from app.core.csv_store import _ensure_csv_header, _csv_path_for

    for cls in (TicketModel, WhatsappSession, BotSession, DoctorCredentials, MobileSession, RmdDoctor, RmdReceptionist):
        _ensure_csv_header(_csv_path_for(engine, cls), cls._csv_fieldnames)


def init_db() -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    _ensure_empty_table_headers()
    db = SessionLocal()
    try:
        _import_legacy_sqlite_if_needed(db)
        # Purge expired finished tickets (>24h old)
        now = datetime.utcnow()
        finished = db.query(TicketModel).filter(TicketModel.status.in_(["COMPLETED", "CANCELLED", "SKIPPED", "REJECTED"])).all()
        expired_ids = [t.ticket_id for t in finished if t.expires_at and t.expires_at < now]
        if expired_ids:
            db.query(TicketModel).filter(TicketModel.ticket_id.in_(expired_ids)).delete(synchronize_session=False)

        seed_doctors(db)
        seed_rmd_staff(db)
        _rehydrate_tickets_from_archives(db)
    finally:
        db.close()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def purge_stale_sessions(max_age_hours: int = 24):
    """Purges BotSession rows that haven't been updated in max_age_hours."""
    db = SessionLocal()
    try:
        cutoff = datetime.utcnow() - timedelta(hours=max_age_hours)
        db.query(BotSession).filter(BotSession.updated_at < cutoff).delete()
        db.commit()
    except Exception as e:
        print(f"Failed to purge stale sessions: {e}")
    finally:
        db.close()


# Auto-initialize CSV tables & migrate any legacy state on import
try:
    init_db()
except Exception as e:
    print(f"Auto init_db warning: {e}")
