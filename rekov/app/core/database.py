import os
from sqlalchemy import create_engine, event, Column, Integer, String, Float, Boolean, DateTime
from sqlalchemy.orm import declarative_base, sessionmaker
from datetime import datetime, timedelta
import json

# Canonical database directory: always rekov/data/database
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA_DIR = os.getenv("DATA_DIR") or os.path.join(BACKEND_DIR, "data", "database")
os.makedirs(DATA_DIR, exist_ok=True)

DB_PATH = os.path.join(DATA_DIR, "local.db")
SQLALCHEMY_DATABASE_URL = f"sqlite:///{DB_PATH}"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False, "timeout": 15},
    pool_pre_ping=True,
)


@event.listens_for(engine, "connect")
def _set_sqlite_pragmas(dbapi_connection, connection_record):
    try:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=15000")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()
    except Exception:
        pass


SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()

class TicketModel(Base):
    __tablename__ = "tickets"

    id = Column(Integer, primary_key=True, index=True)
    ticket_id = Column(String, unique=True, index=True)
    token_number = Column(String, index=True)
    department_id = Column(String)
    department_name = Column(String)
    doctor_id = Column(String, nullable=True)
    doctor_name = Column(String)
    room_number = Column(String)
    patient_name = Column(String)
    patient_phone = Column(String, nullable=True)
    patient_age = Column(Integer, nullable=True)
    patient_gender = Column(String, nullable=True)
    session_id = Column(String, nullable=True)
    attached_docs = Column(String, default="[]")
    status = Column(String, default="WAITING") # WAITING, IN_CONSULTATION, COMPLETED, CANCELLED
    priority_level = Column(String, default="STANDARD")
    triage_score = Column(Integer, default=1)
    combos_selected = Column(String, default="[]") # JSON string
    total_fee = Column(Float, default=0.0)
    created_at = Column(DateTime, default=datetime.utcnow)
    expires_at = Column(DateTime, default=lambda: datetime.utcnow() + timedelta(hours=24))
    estimated_call_time = Column(String)
    synced = Column(Boolean, default=False) # For offline -> Supabase sync
    receipt_pdf_url = Column(String, nullable=True) # Public URL to Supabase PDF receipt
    call_attempts = Column(Integer, default=0)
    last_called_at = Column(DateTime, nullable=True)
    next_call_at = Column(DateTime, nullable=True)
    rss_score = Column(Float, default=0.0)
    rss_rank = Column(Integer, default=0)
    no_show_count = Column(Integer, default=0)
    promotion_note = Column(String, nullable=True)

class WhatsappSession(Base):
    __tablename__ = "whatsapp_sessions"

    id = Column(Integer, primary_key=True, index=True)
    phone_number = Column(String, index=True)
    status = Column(String, default="pending") # pending, consumed
    created_at = Column(DateTime, default=datetime.utcnow)

class BotSession(Base):
    __tablename__ = "bot_sessions"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(String, unique=True, index=True)
    platform = Column(String)  # 'telegram' or 'whatsapp'
    chat_id = Column(String, index=True)
    state = Column(String, default="{}")  # JSON encoded state dict
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

class DoctorCredentials(Base):
    __tablename__ = "doctor_credentials"

    id = Column(Integer, primary_key=True, index=True)
    doctor_id = Column(String, unique=True, index=True)
    username = Column(String)
    password_hash = Column(String)
    role = Column(String, default="doctor")
    created_at = Column(DateTime, default=datetime.utcnow)


class MobileSession(Base):
    """Pairs a kiosk session to a phone-submitted form via rotating QR code."""
    __tablename__ = "mobile_sessions"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(String, unique=True, index=True)   # UUID shown in QR
    status = Column(String, default="PENDING")              # PENDING | SUBMITTED | EXPIRED
    patient_name = Column(String, nullable=True)
    patient_phone = Column(String, nullable=True)
    patient_dob = Column(String, nullable=True)
    department_id = Column(String, nullable=True)
    chief_complaint = Column(String, nullable=True)
    documents = Column(String, default="[]")               # JSON list of {name, url, type}
    created_at = Column(DateTime, default=datetime.utcnow)
    expires_at = Column(DateTime, default=lambda: datetime.utcnow() + timedelta(minutes=5))


def _hash_password(password: str) -> str:
    import hashlib
    return hashlib.sha256(password.encode()).hexdigest()


def seed_doctors(db):
    """Seed default doctor credentials if table is empty."""
    existing = db.query(DoctorCredentials).first()
    if existing:
        return

    defaults = [
        {"doctor_id": "doc_1", "username": "dr.vance", "password": "rekov123"},
        {"doctor_id": "doc_2", "username": "dr.rostova", "password": "rekov123"},
        {"doctor_id": "doc_3", "username": "dr.thorne", "password": "rekov123"},
        {"doctor_id": "doc_4", "username": "dr.jenkins", "password": "rekov123"},
    ]

    for d in defaults:
        cred = DoctorCredentials(
            doctor_id=d["doctor_id"],
            username=d["username"],
            password_hash=_hash_password(d["password"]),
        )
        db.add(cred)
    db.commit()


def _parse_archive_dt(raw_val, fallback_mtime: float) -> datetime:
    if isinstance(raw_val, str) and raw_val.strip():
        txt = raw_val.strip()
        try:
            return datetime.fromisoformat(txt.replace("Z", "+00:00")).replace(tzinfo=None)
        except Exception:
            pass
        try:
            t_part = datetime.strptime(txt, "%H:%M:%S").time()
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


def _rehydrate_tickets_from_archives(db) -> int:
    """Restore any tickets missing from local.db using atomic disk archives (receptionist + offline backups)."""
    data_parent = _resolve_storage_root(DATA_DIR)
    archive_dirs = [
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

    for adir in archive_dirs:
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
                if not isinstance(data, dict):
                    continue
                tid = str(data.get("ticket_id") or "").strip()
                tok = str(data.get("token_number") or "").strip()
                if not tid or not tok or tid in existing_ids:
                    continue
                mtime = os.path.getmtime(fpath)
                created_dt = _parse_archive_dt(data.get("created_at"), mtime)
                last_called_dt = (
                    _parse_archive_dt(data.get("last_called_at"), mtime)
                    if data.get("last_called_at")
                    else None
                )
                pri_raw = data.get("priority_level", "STANDARD")
                pri_str = pri_map.get(pri_raw, pri_map.get(str(pri_raw).upper(), "STANDARD"))

                docs_val = data.get("attached_docs") or []
                combos_val = data.get("combos_selected") or []
                row = TicketModel(
                    ticket_id=tid,
                    token_number=tok,
                    department_id=data.get("department_id") or "dep_gen",
                    department_name=data.get("department_name") or "General Medicine",
                    doctor_id=data.get("doctor_id"),
                    doctor_name=data.get("doctor_name") or "Duty Specialist",
                    room_number=data.get("room_number") or "Desk A",
                    patient_name=data.get("patient_name") or "Patient",
                    patient_phone=data.get("patient_phone"),
                    patient_age=data.get("patient_age"),
                    patient_gender=data.get("patient_gender"),
                    session_id=data.get("session_id"),
                    attached_docs=docs_val if isinstance(docs_val, str) else json.dumps(docs_val),
                    status=data.get("status") or "WAITING",
                    priority_level=pri_str,
                    triage_score=int(data.get("triage_score") or 1),
                    combos_selected=combos_val if isinstance(combos_val, str) else json.dumps(combos_val),
                    total_fee=float(data.get("total_fee") or 0.0),
                    created_at=created_dt,
                    expires_at=created_dt + timedelta(hours=24),
                    estimated_call_time=data.get("estimated_call_time") or "~5-10 mins",
                    synced=bool(data.get("synced", False)),
                    receipt_pdf_url=data.get("receipt_pdf_url"),
                    call_attempts=int(data.get("call_attempts") or 0),
                    last_called_at=last_called_dt,
                    rss_score=float(data.get("rss_score") or 0.0),
                    rss_rank=int(data.get("rss_rank") or 0),
                    no_show_count=int(data.get("no_show_count") or 0),
                    promotion_note=data.get("promotion_note"),
                )
                db.add(row)
                existing_ids.add(tid)
                restored += 1
            except Exception as exc:
                print(f"Rehydrate warning for {fname}: {exc}")
    if restored:
        db.commit()
        print(f"[DB REHYDRATE] Restored {restored} ticket(s) from disk archives into local.db")
    return restored


def init_db():
    Base.metadata.create_all(bind=engine)
    from sqlalchemy import inspect, text
    try:
        inspector = inspect(engine)
        if "tickets" in inspector.get_table_names():
            columns = [c["name"] for c in inspector.get_columns("tickets")]
            with engine.connect() as conn:
                if "patient_phone" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN patient_phone VARCHAR"))
                if "expires_at" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN expires_at DATETIME"))
                if "receipt_pdf_url" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN receipt_pdf_url VARCHAR"))
                if "call_attempts" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN call_attempts INTEGER DEFAULT 0"))
                if "last_called_at" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN last_called_at DATETIME"))
                if "next_call_at" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN next_call_at DATETIME"))
                if "rss_score" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN rss_score FLOAT DEFAULT 0.0"))
                if "rss_rank" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN rss_rank INTEGER DEFAULT 0"))
                if "no_show_count" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN no_show_count INTEGER DEFAULT 0"))
                if "promotion_note" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN promotion_note VARCHAR"))
                if "patient_age" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN patient_age INTEGER"))
                if "patient_gender" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN patient_gender VARCHAR"))
                if "session_id" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN session_id VARCHAR"))
                if "attached_docs" not in columns:
                    conn.execute(text("ALTER TABLE tickets ADD COLUMN attached_docs VARCHAR DEFAULT '[]'"))
                conn.commit()
            
            # Clean up ONLY finished expired receipts older than 24h (never wipe active waiting/calling tickets on restart)
            now_iso = datetime.utcnow().isoformat()
            with engine.connect() as conn:
                conn.execute(
                    text(
                        "DELETE FROM tickets "
                        "WHERE status IN ('COMPLETED', 'CANCELLED', 'SKIPPED') "
                        "AND expires_at IS NOT NULL AND expires_at < :now"
                    ),
                    {"now": now_iso},
                )
                conn.commit()
    except Exception as e:
        print(f"Migration check warning: {e}")

    db = SessionLocal()
    try:
        seed_doctors(db)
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

# Auto-initialize and migrate schema on module import
try:
    init_db()
except Exception as e:
    print(f"Auto init_db warning: {e}")
