from fastapi import APIRouter, HTTPException, Query, UploadFile, File, Form
from fastapi.responses import FileResponse, PlainTextResponse, JSONResponse
from typing import List, Dict, Optional, Any
from pydantic import BaseModel, field_validator
import uuid
import os
import sys
import io
import json
import csv
import datetime
import shutil

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
_REKOV_DIR = os.path.join(ROOT_DIR, "rekov")
if ROOT_DIR not in sys.path:
    sys.path.append(ROOT_DIR)
if _REKOV_DIR not in sys.path:
    sys.path.insert(0, _REKOV_DIR)

from app.services.queue_service import queue_service, DATA_DIR
from app.schemas.kiosk_schemas import Doctor, Department, HealthComboPackage, QueueTicket
from app.core.database import SessionLocal, TicketModel, MobileSession

router = APIRouter()

# --- Receptionist File Management System & RDB Manager Setup ---
RECEPTIONIST_DIR = os.path.join(ROOT_DIR, "data", "receptionist")
TICKETS_DIR = os.path.join(RECEPTIONIST_DIR, "tickets")
REPORTS_DIR = os.path.join(RECEPTIONIST_DIR, "reports")
RECEIPTS_DIR = os.path.join(RECEPTIONIST_DIR, "receipts")
LOGS_DIR = os.path.join(RECEPTIONIST_DIR, "logs")
RDB_MANAGER_DIR = os.path.join(RECEPTIONIST_DIR, "rdbmanager")

for _d in (RECEPTIONIST_DIR, TICKETS_DIR, REPORTS_DIR, RECEIPTS_DIR, LOGS_DIR, RDB_MANAGER_DIR):
    os.makedirs(_d, exist_ok=True)

# Ensure RDB Manager folder always starts synchronized with active CSV tables
try:
    queue_service.save_data()
except Exception:
    pass

AUDIT_CSV_FILE = os.path.join(LOGS_DIR, "audit_history.csv")
AUDIT_JSONL_FILE = os.path.join(LOGS_DIR, "audit_history.jsonl")
MENU_CONFIG_FILE = os.path.join(RECEPTIONIST_DIR, "menu_config.json")

DEFAULT_RECEPTIONIST_MENU = [
    {"id": "queue", "label": "Live Queue & Sync", "group": "OPERATIONS", "pinned": True, "visible": True, "editable": False},
    {"id": "history", "label": "History & Audit Log", "group": "OPERATIONS", "pinned": True, "visible": True, "editable": False},
    {"id": "rdbmanager", "label": "RDB Manager & Analyzer", "group": "DATA & CSV", "pinned": True, "visible": True, "editable": False},
    {"id": "files", "label": "File Manager", "group": "DATA & CSV", "pinned": False, "visible": True, "editable": False},
    {"id": "scan", "label": "Scan Patient QR", "group": "OPERATIONS", "pinned": False, "visible": True, "editable": False},
    {"id": "timetable", "label": "Doctor Timetables", "group": "STAFF", "pinned": False, "visible": True, "editable": False},
    {"id": "departments", "label": "Dept Staff & Logins", "group": "STAFF", "pinned": False, "visible": True, "editable": False},
    {"id": "backup", "label": "Offline Backup", "group": "DATA & CSV", "pinned": False, "visible": True, "editable": False},
]


def _log_receptionist_action(
    action: str,
    details: str = "",
    actor: str = "RECEPTIONIST",
    entity: str = "",
    before: str = "",
    after: str = "",
):
    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    try:
        log_file = os.path.join(LOGS_DIR, "receptionist_activity.log")
        with open(log_file, "a", encoding="utf-8") as f:
            f.write(f"[{ts}] [{actor}] {action} {f'({entity}) ' if entity else ''}- {details}\n")
    except Exception:
        pass
    try:
        file_exists = os.path.isfile(AUDIT_CSV_FILE)
        with open(AUDIT_CSV_FILE, "a", encoding="utf-8", newline="") as cf:
            writer = csv.DictWriter(
                cf,
                fieldnames=["id", "timestamp", "actor", "action", "entity", "before", "after", "details"],
            )
            if not file_exists:
                writer.writeheader()
            writer.writerow({
                "id": f"aud_{uuid.uuid4().hex[:8]}",
                "timestamp": ts,
                "actor": actor or "RECEPTIONIST",
                "action": action,
                "entity": entity or "",
                "before": before or "",
                "after": after or "",
                "details": details or "",
            })
    except Exception:
        pass


def _archive_ticket_to_receptionist(ticket_data: dict):
    try:
        from app.services.csv_backup_service import upsert_ticket_archive_row

        if isinstance(ticket_data, dict) and ticket_data.get("ticket_id"):
            upsert_ticket_archive_row(ticket_data)
    except Exception:
        pass

def _format_size(size_bytes: int) -> str:
    if size_bytes < 1024:
        return f"{size_bytes} B"
    elif size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.1f} KB"
    else:
        return f"{size_bytes / (1024 * 1024):.2f} MB"

# Initial log write
if not os.path.exists(os.path.join(LOGS_DIR, "receptionist_activity.log")):
    _log_receptionist_action("SYSTEM_INIT", "Receptionist file management system initialized.")

class PricingUpdateRequest(BaseModel):
    doctor_id: str
    new_fee: float

class DoctorCreateRequest(BaseModel):
    name: str
    department_id: str
    specialty: str
    room_number: str
    consultation_fee: float
    experience_years: int
    arrival_time: Optional[str] = None

class DepartmentCreateRequest(BaseModel):
    name: str
    code: str
    description: str

class TicketStatusUpdate(BaseModel):
    status: str

class PatientUpdateRequest(BaseModel):
    patient_name: Optional[str] = None
    patient_phone: Optional[str] = None
    patient_age: Optional[int] = None
    patient_gender: Optional[str] = None
    extra_notes: Optional[str] = None
    doctor_id: Optional[str] = None
    session_id: Optional[str] = None
    attached_docs: Optional[List[dict]] = None

    @field_validator("patient_phone")
    @classmethod
    def validate_phone_10_digits(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        clean = v.strip()
        if len(clean) != 10 or not all("0" <= c <= "9" for c in clean):
            raise ValueError("Phone number must be exactly 10 digits")
        return clean

    @field_validator("patient_age")
    @classmethod
    def validate_age_range(cls, v: Optional[int]) -> Optional[int]:
        if v is None:
            return v
        if not (1 <= int(v) <= 120):
            raise ValueError("Age must be between 1 and 120")
        return int(v)

class AuditEventRequest(BaseModel):
    action: str
    details: str = ""
    actor: str = "RECEPTIONIST"
    entity: str = ""
    before: str = ""
    after: str = ""

class MenuItemConfig(BaseModel):
    id: str
    label: str
    group: str = "OPERATIONS"
    pinned: bool = False
    visible: bool = True
    editable: bool = False
    target_tab: Optional[str] = None
    note: Optional[str] = None

class MenuConfigPayload(BaseModel):
    items: List[MenuItemConfig]
    autosave_enabled: bool = True

class ReceptionistAiQueryRequest(BaseModel):
    query: str
    history: Optional[List[Dict[str, str]]] = None
    use_qwen: Optional[bool] = True
    model: Optional[str] = None

@router.get("/doctors", response_model=List[Doctor])
def get_doctors():
    return list(queue_service.doctors.values())

@router.post("/doctors", response_model=Doctor)
def add_doctor(req: DoctorCreateRequest):
    if req.department_id not in queue_service.departments:
        raise HTTPException(status_code=400, detail="Department not found")
        
    doc_id = f"doc_{uuid.uuid4().hex[:6]}"
    new_doc = Doctor(
        id=doc_id,
        name=req.name,
        department_id=req.department_id,
        specialty=req.specialty,
        room_number=req.room_number,
        is_available=True,
        estimated_wait_minutes=5,
        consultation_fee=req.consultation_fee,
        rating=5.0,
        experience_years=req.experience_years,
        arrival_time=req.arrival_time
    )
    queue_service.doctors[doc_id] = new_doc
    queue_service.save_data()
    return new_doc

@router.put("/doctors/{doctor_id}/arrival")
def update_doctor_arrival(doctor_id: str, arrival_time: str):
    if doctor_id not in queue_service.doctors:
        raise HTTPException(status_code=404, detail="Doctor not found")
    queue_service.doctors[doctor_id].arrival_time = arrival_time
    queue_service.save_data()
    return queue_service.doctors[doctor_id]

@router.post("/departments", response_model=Department)
def add_department(req: DepartmentCreateRequest):
    dep_id = f"dep_{req.code.lower()}"
    new_dep = Department(
        id=dep_id,
        name=req.name,
        code=req.code.upper(),
        description=req.description,
        active_doctors_count=0,
        wait_time_minutes=0
    )
    queue_service.departments[dep_id] = new_dep
    queue_service.save_data()
    return new_dep

@router.put("/pricing", response_model=Doctor)
def update_pricing(req: PricingUpdateRequest):
    if req.doctor_id not in queue_service.doctors:
        raise HTTPException(status_code=404, detail="Doctor not found")
        
    queue_service.doctors[req.doctor_id].consultation_fee = req.new_fee
    queue_service.save_data()
    return queue_service.doctors[req.doctor_id]


# --- New Receptionist Ticket Management Endpoints ---

@router.get("/tickets/live", response_model=List[QueueTicket])
def get_live_tickets():
    db = SessionLocal()
    try:
        # Fetch tickets that are recently generated or waiting
        tickets = db.query(TicketModel).filter(TicketModel.status.in_(["WAITING", "NOW_CALLING", "IN_CONSULTATION"])).order_by(TicketModel.id.desc()).all()
        return [queue_service._model_to_schema(t) for t in tickets]
    finally:
        db.close()

def _load_all_tickets_resilient() -> tuple[List[dict], str]:
    """Collect tickets from primary CSV store, consolidated CSV archives/backups, and receipts.csv."""
    from app.services.csv_backup_service import get_backup_dir, get_tickets_archive_csv, read_csv_rows

    by_key: Dict[str, dict] = {}
    source_used = "csv"

    db = SessionLocal()
    try:
        rows = db.query(TicketModel).order_by(TicketModel.id.desc()).all()
        for r in rows:
            schema = queue_service._model_to_schema(r)
            item = schema.dict() if hasattr(schema, "dict") else dict(schema.__dict__)
            key = item.get("ticket_id") or item.get("token_number")
            if key:
                by_key[key] = item
    except Exception:
        source_used = "csv_archive_fallback"
    finally:
        try:
            db.close()
        except Exception:
            pass

    for csv_fp, tag in (
        (str(get_tickets_archive_csv()), "tickets_archive_csv"),
        (str(get_backup_dir() / "tickets_backup.csv"), "tickets_backup_csv"),
    ):
        if os.path.isfile(csv_fp):
            _, csv_rows = read_csv_rows(csv_fp)
            for row in csv_rows:
                key = row.get("ticket_id") or row.get("token_number")
                if key and key not in by_key:
                    by_key[key] = dict(row)
                    if source_used != "csv":
                        source_used = tag

    receipts_csv = os.path.join(DATA_DIR, "receipts.csv")
    if os.path.isfile(receipts_csv):
        try:
            with open(receipts_csv, mode="r", encoding="utf-8", errors="replace") as f:
                for row in csv.DictReader(f):
                    key = row.get("ticket_id") or row.get("token_number")
                    if key and key not in by_key:
                        by_key[key] = {
                            "ticket_id": row.get("ticket_id", key),
                            "token_number": row.get("token_number", key),
                            "patient_name": row.get("patient_name", "Walk-in"),
                            "patient_phone": row.get("patient_phone", ""),
                            "department_id": row.get("department_id", ""),
                            "department_name": row.get("department_name", row.get("department_id", "")),
                            "doctor_name": row.get("doctor_name", ""),
                            "status": row.get("status", "ARCHIVED"),
                            "total_fee": float(row.get("total_fee", 0) or 0),
                            "created_at": row.get("created_at", ""),
                            "synced": str(row.get("synced", "")).lower() in ("1", "true", "yes"),
                        }
            if source_used != "csv" and not by_key:
                source_used = "receipts_csv_fallback"
        except Exception:
            pass

    tickets = list(by_key.values())
    tickets.sort(key=lambda t: str(t.get("created_at") or ""), reverse=True)
    return tickets, source_used


class RecordEditRequest(BaseModel):
    ticket_id: Optional[str] = None
    session_id: Optional[str] = None
    channel: Optional[str] = None
    chat_id: Optional[str] = None
    patient_name: Optional[str] = None
    patient_phone: Optional[str] = None
    patient_age: Optional[int] = None
    patient_gender: Optional[str] = None
    extra_notes: Optional[str] = None
    doctor_id: Optional[str] = None

    @field_validator("patient_phone")
    @classmethod
    def validate_record_phone(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v.strip() == "":
            return v
        digits = "".join(ch for ch in v if ch.isdigit())
        if len(digits) < 10 or len(digits) > 12:
            raise ValueError("Phone number must be 10-12 digits")
        return digits[-10:] if len(digits) >= 10 else digits

    @field_validator("patient_age")
    @classmethod
    def validate_record_age(cls, v: Optional[int]) -> Optional[int]:
        if v is None:
            return v
        if not (1 <= int(v) <= 120):
            raise ValueError("Age must be between 1 and 120")
        return int(v)


def classify_record_channel(
    session_id: Optional[str],
    platform: Optional[str] = None,
    meta: Optional[Dict[str, Any]] = None,
) -> str:
    """Classify a clinic record consistently into 'whatsapp', 'telegram', 'phone', or 'kiosk'."""
    plat = str(platform or "").strip().lower()
    if plat in ("whatsapp", "telegram", "phone", "kiosk"):
        return plat
    if isinstance(meta, dict):
        mch = str(meta.get("channel") or meta.get("source_channel") or "").strip().lower()
        if mch in ("whatsapp", "telegram", "phone", "kiosk"):
            return mch
    sid = str(session_id or "").strip().lower()
    if sid.startswith(("wa_", "wa-")):
        return "whatsapp"
    if sid.startswith(("tg_", "tg-")):
        return "telegram"
    if sid.startswith(("call-session", "phone", "voice-", "ivr")):
        return "phone"
    return "kiosk"


def _load_unified_channel_records(
    channel: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 300,
) -> Dict[str, Any]:
    """Aggregate WhatsApp, Telegram, Kiosk, and Phone intake records without double-counting."""
    from pathlib import Path
    from app.services.pdf_service import USER_DIR as RECEIPTS_USER_DIR

    tickets, source_used = _load_all_tickets_resilient()
    tickets_by_id: Dict[str, dict] = {}
    for t in tickets:
        tid = str(t.get("ticket_id") or "").strip()
        if tid:
            tickets_by_id[tid] = t

    records: List[Dict[str, Any]] = []
    consumed_ticket_ids: set[str] = set()

    try:
        from rekovbot.hub_router import list_bot_registrations

        bot_data = list_bot_registrations(limit=300)
        for item in bot_data.get("items") or []:
            tid = str(item.get("ticket_id") or "").strip()
            linked = tickets_by_id.get(tid) if tid else None
            if tid and linked:
                consumed_ticket_ids.add(tid)
            ch = classify_record_channel(item.get("session_id"), item.get("platform"))
            stage = str((linked or {}).get("status") or item.get("stage") or "START").upper()
            records.append({
                "record_id": f"{ch}:{item.get('reg_id') or item.get('session_id') or item.get('chat_id')}",
                "channel": ch,
                "managed_id": str(item.get("reg_id") or item.get("session_id") or ""),
                "session_id": str(item.get("session_id") or ""),
                "chat_id": str(item.get("chat_id") or ""),
                "username": str(item.get("username") or ""),
                "patient_name": str((linked or {}).get("patient_name") or item.get("patient_name") or ""),
                "patient_phone": str((linked or {}).get("patient_phone") or item.get("patient_phone") or ""),
                "patient_age": (linked or {}).get("patient_age"),
                "patient_gender": str((linked or {}).get("patient_gender") or ""),
                "extra_notes": str((linked or {}).get("extra_notes") or item.get("symptoms") or ""),
                "doctor_id": str((linked or {}).get("doctor_id") or ""),
                "department_name": str((linked or {}).get("department_name") or ""),
                "doctor_name": str((linked or {}).get("doctor_name") or ""),
                "total_fee": float((linked or {}).get("total_fee") or 0),
                "stage": stage,
                "status": stage,
                "ticket_id": tid,
                "token_number": str((linked or {}).get("token_number") or item.get("token_number") or ""),
                "reg_number": str(item.get("reg_number") or ""),
                "pdf_sent": bool(item.get("pdf_sent")),
                "pdf_exists": bool(item.get("pdf_exists")),
                "pdf_url": str(item.get("pdf_url") or (f"/api/v1/queue/ticket/{tid}/pdf" if tid else "")),
                "updated_at": str(item.get("updated_at") or (linked or {}).get("created_at") or ""),
                "source": "bot_session",
                "can_reset_bot": True,
            })
    except Exception:
        pass

    for t in tickets:
        tid = str(t.get("ticket_id") or "").strip()
        if tid and tid in consumed_ticket_ids:
            continue
        sid = str(t.get("session_id") or "").strip()
        ch = classify_record_channel(sid)
        pdf_file = Path(RECEIPTS_USER_DIR) / f"{tid}_user.pdf" if tid else None
        pdf_exists = bool(pdf_file and pdf_file.is_file() and pdf_file.stat().st_size > 0)
        status_str = str(t.get("status") or "WAITING").upper()
        records.append({
            "record_id": f"{ch}:{tid or t.get('token_number')}",
            "channel": ch,
            "managed_id": sid or str(t.get("token_number") or tid),
            "session_id": sid,
            "chat_id": str(t.get("patient_phone") or ""),
            "username": "",
            "patient_name": str(t.get("patient_name") or "Walk-in"),
            "patient_phone": str(t.get("patient_phone") or ""),
            "patient_age": t.get("patient_age"),
            "patient_gender": str(t.get("patient_gender") or ""),
            "extra_notes": str(t.get("extra_notes") or ""),
            "doctor_id": str(t.get("doctor_id") or ""),
            "department_name": str(t.get("department_name") or t.get("department_id") or ""),
            "doctor_name": str(t.get("doctor_name") or ""),
            "total_fee": float(t.get("total_fee") or 0),
            "stage": status_str,
            "status": status_str,
            "ticket_id": tid,
            "token_number": str(t.get("token_number") or ""),
            "reg_number": "",
            "pdf_sent": False,
            "pdf_exists": pdf_exists,
            "pdf_url": f"/api/v1/queue/ticket/{tid}/pdf" if tid else "",
            "updated_at": str(t.get("created_at") or ""),
            "source": source_used,
            "can_reset_bot": False,
        })

    records.sort(key=lambda r: str(r.get("updated_at") or ""), reverse=True)
    counts = {
        "all": len(records),
        "whatsapp": sum(1 for r in records if r["channel"] == "whatsapp"),
        "telegram": sum(1 for r in records if r["channel"] == "telegram"),
        "kiosk": sum(1 for r in records if r["channel"] == "kiosk"),
        "phone": sum(1 for r in records if r["channel"] == "phone"),
        "completed": sum(1 for r in records if r["stage"] in ("DONE", "COMPLETED", "SUCCESS", "CONSUMED", "ARCHIVED")),
    }

    filtered = records
    ch_filter = (channel or "").strip().lower()
    if ch_filter and ch_filter != "all":
        filtered = [r for r in filtered if r["channel"] == ch_filter]
    if search and search.strip():
        q = search.strip().lower()
        filtered = [
            r for r in filtered
            if q in f"{r['managed_id']} {r['patient_name']} {r['patient_phone']} {r['token_number']} {r['doctor_name']} {r['department_name']} {r['ticket_id']}".lower()
        ]

    return {
        "total": counts["all"],
        "filtered_count": len(filtered),
        "counts": counts,
        "source": source_used,
        "items": filtered[: max(1, min(limit, 500))],
    }


@router.get("/records")
def get_all_channel_records(
    channel: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    limit: int = Query(300, ge=1, le=500),
):
    """Return unified intake & consultation records across WhatsApp, Telegram, Kiosk, and Phone."""
    return _load_unified_channel_records(channel=channel, search=search, limit=limit)


@router.put("/records/edit")
def edit_channel_record(req: RecordEditRequest):
    """Update patient name and details across All Records (TicketModel & BotSession)."""
    updated_ticket = None
    updated_bot = False

    if req.ticket_id:
        db = SessionLocal()
        try:
            t = db.query(TicketModel).filter(TicketModel.ticket_id == req.ticket_id).first()
            if not t:
                t = db.query(TicketModel).filter(TicketModel.token_number == req.ticket_id).first()
            if t:
                before_snap = f"{t.patient_name} | {t.patient_phone} | age={t.patient_age} | gender={t.patient_gender}"
                if req.patient_name is not None and req.patient_name.strip():
                    t.patient_name = req.patient_name.strip()
                if req.patient_phone is not None and req.patient_phone.strip():
                    t.patient_phone = req.patient_phone.strip()
                if req.patient_age is not None:
                    t.patient_age = req.patient_age
                if req.patient_gender is not None:
                    t.patient_gender = req.patient_gender.strip() or None
                if req.extra_notes is not None:
                    t.extra_notes = req.extra_notes.strip() or None
                if req.doctor_id is not None and req.doctor_id.strip():
                    doc_obj = queue_service.doctors.get(req.doctor_id.strip())
                    if doc_obj:
                        t.doctor_id = doc_obj.id
                        t.doctor_name = doc_obj.name
                        t.room_number = doc_obj.room_number
                        if doc_obj.department_id:
                            t.department_id = doc_obj.department_id
                            dep_obj = queue_service.departments.get(doc_obj.department_id)
                            if dep_obj:
                                t.department_name = dep_obj.name
                db.commit()
                db.refresh(t)
                schema_t = queue_service._model_to_schema(t)
                t_dict = schema_t.model_dump() if hasattr(schema_t, "model_dump") else (schema_t.dict() if hasattr(schema_t, "dict") else dict(schema_t.__dict__))
                _archive_ticket_to_receptionist(t_dict)
                try:
                    queue_service._sync_archive_snapshot(schema_t)
                except Exception:
                    pass
                after_snap = f"{t.patient_name} | {t.patient_phone} | age={t.patient_age} | gender={t.patient_gender}"
                _log_receptionist_action(
                    "ALL_RECORDS_EDIT",
                    f"Edited record {t.token_number or t.ticket_id}",
                    entity=t.token_number or t.ticket_id,
                    before=before_snap,
                    after=after_snap,
                )
                updated_ticket = t_dict
        finally:
            db.close()

    if req.session_id or (req.channel in ("whatsapp", "telegram") and req.chat_id):
        from app.core.database import BotSession

        db_b = SessionLocal()
        try:
            q_bot = db_b.query(BotSession)
            if req.session_id:
                rec = q_bot.filter(BotSession.session_id == req.session_id).first()
            else:
                rec = (
                    q_bot.filter(BotSession.platform == req.channel, BotSession.chat_id == str(req.chat_id))
                    .order_by(BotSession.updated_at.desc())
                    .first()
                )
            if rec:
                try:
                    st = json.loads(rec.state or "{}")
                except Exception:
                    st = {}
                before_b = f"{st.get('name') or st.get('patient_name') or ''} | {st.get('phone') or ''}"
                if req.patient_name is not None and req.patient_name.strip():
                    st["name"] = req.patient_name.strip()
                    st["patient_name"] = req.patient_name.strip()
                if req.patient_phone is not None and req.patient_phone.strip():
                    st["phone"] = req.patient_phone.strip()
                if req.extra_notes is not None:
                    st["symptoms"] = req.extra_notes.strip()
                rec.state = json.dumps(st)
                db_b.commit()
                updated_bot = True
                _log_receptionist_action(
                    "ALL_RECORDS_BOT_EDIT",
                    f"Updated {rec.platform} record {rec.session_id}",
                    entity=rec.session_id,
                    before=before_b,
                    after=f"{st.get('name', '')} | {st.get('phone', '')}",
                )
        finally:
            db_b.close()

    if not updated_ticket and not updated_bot:
        raise HTTPException(status_code=404, detail="Record not found to update")

    return {"ok": True, "ticket": updated_ticket, "bot_updated": updated_bot}


@router.get("/tickets/all")
def get_all_tickets_resilient():
    """Return merged tickets across Pure-CSV stores and CSV backup/archive files."""
    tickets, source = _load_all_tickets_resilient()
    return {"source": source, "count": len(tickets), "tickets": tickets}


@router.post("/ai-helper")
def receptionist_ai_helper(req: ReceptionistAiQueryRequest):
    """Natural-language AI Helper & Qwen Whole-Database Q&A endpoint for Ask Agent / Receptionist."""
    from rekovMD.receptionist.receptionist_ai import handle_receptionist_ai_query
    res = handle_receptionist_ai_query(
        req.query,
        history=req.history,
        prefer_qwen=True if req.use_qwen is None else bool(req.use_qwen),
        model_override=req.model,
    )
    _log_receptionist_action("AI_HELPER_QUERY", f"query='{req.query[:80]}' intent={res.get('intent')} source={res.get('source')}")
    return res

@router.get("/tickets/history", response_model=List[QueueTicket])
def get_ticket_history(limit: int = 50):
    db = SessionLocal()
    try:
        # Fetch resolved tickets
        tickets = db.query(TicketModel).filter(TicketModel.status.in_(["SUCCESS", "FAILED", "COMPLETED"])).order_by(TicketModel.id.desc()).limit(limit).all()
        return [queue_service._model_to_schema(t) for t in tickets]
    finally:
        db.close()

@router.get("/tickets/search", response_model=List[QueueTicket])
def search_tickets(query: str = Query(..., min_length=1)):
    db = SessionLocal()
    try:
        q = query.strip()
        # Search by ticket ID, token number, patient name, or registration ref
        tickets = db.query(TicketModel).filter(
            (TicketModel.ticket_id.ilike(f"%{q}%")) |
            (TicketModel.token_number.ilike(f"%{q}%")) |
            (TicketModel.patient_name.ilike(f"%{q}%")) |
            (TicketModel.promotion_note.ilike(f"%{q}%"))
        ).all()
        
        # Search by phone number (strip spaces or special chars)
        clean_phone = "".join(filter(str.isdigit, q))
        if clean_phone and len(clean_phone) >= 4:
            phone_tickets = db.query(TicketModel).filter(TicketModel.patient_phone.like(f"%{clean_phone}%")).all()
            # Merge results and distinct by ID
            merged = {t.id: t for t in tickets + phone_tickets}
            tickets = list(merged.values())
            
        tickets.sort(key=lambda t: t.id, reverse=True)
        return [queue_service._model_to_schema(t) for t in tickets]
    finally:
        db.close()

@router.put("/tickets/{ticket_id}/status", response_model=QueueTicket)
def resolve_ticket(ticket_id: str, req: TicketStatusUpdate):
    if req.status not in [
        "SUCCESS", "FAILED", "WAITING", "COMPLETED",
        "NOW_CALLING", "IN_CONSULTATION", "SKIPPED", "REJECTED", "CANCELLED",
    ]:
        raise HTTPException(status_code=400, detail="Invalid status")

    prev_status = ""
    db = SessionLocal()
    try:
        prev_row = db.query(TicketModel).filter(TicketModel.ticket_id == ticket_id).first()
        if prev_row:
            prev_status = prev_row.status or ""
    except Exception:
        pass
    finally:
        db.close()

    t = queue_service.update_status(ticket_id, req.status)
    if not t:
        raise HTTPException(status_code=404, detail="Ticket not found")
    _archive_ticket_to_receptionist(t.dict() if hasattr(t, "dict") else t.__dict__)
    _log_receptionist_action(
        "TICKET_STATUS_CHANGE",
        f"{t.token_number} ({t.patient_name}) status updated to {req.status}",
        entity=t.token_number,
        before=prev_status,
        after=req.status,
    )
    return t

@router.put("/patients/{ticket_id}", response_model=QueueTicket)
def update_patient_details(ticket_id: str, req: PatientUpdateRequest):
    db = SessionLocal()
    try:
        t = db.query(TicketModel).filter(TicketModel.ticket_id == ticket_id).first()
        if not t:
            t = db.query(TicketModel).filter(TicketModel.token_number == ticket_id).first()
            
        if not t:
            raise HTTPException(status_code=404, detail="Ticket/Patient not found")

        before_snapshot = f"{t.patient_name} | {t.patient_phone} | age={getattr(t, 'patient_age', None)} | gender={getattr(t, 'patient_gender', None)}"
        if req.patient_name is not None and req.patient_name.strip():
            t.patient_name = req.patient_name.strip()
        if req.patient_phone is not None:
            t.patient_phone = req.patient_phone.strip()
        if req.patient_age is not None:
            t.patient_age = req.patient_age
        if req.patient_gender is not None and req.patient_gender.strip():
            t.patient_gender = req.patient_gender.strip()
        if req.extra_notes is not None:
            t.extra_notes = req.extra_notes.strip() or None
        if req.doctor_id is not None:
            new_doc_id = req.doctor_id.strip()
            if not new_doc_id:
                t.doctor_id = None
                t.doctor_name = "Duty Specialist"
                t.room_number = "Desk A"
            else:
                doc_obj = queue_service.doctors.get(new_doc_id)
                if doc_obj:
                    t.doctor_id = doc_obj.id
                    t.doctor_name = doc_obj.name
                    t.room_number = doc_obj.room_number
                    if doc_obj.department_id:
                        t.department_id = doc_obj.department_id
                        dep_obj = queue_service.departments.get(doc_obj.department_id)
                        if dep_obj:
                            t.department_name = dep_obj.name
        if req.session_id is not None and req.session_id.strip():
            t.session_id = req.session_id.strip()
        if req.attached_docs is not None:
            t.attached_docs = json.dumps(req.attached_docs)
            
        t.synced = False
        db.add(t)
        db.commit()
        db.refresh(t)
        schema_t = queue_service._model_to_schema(t)
        after_snapshot = f"{t.patient_name} | {t.patient_phone} | age={t.patient_age} | gender={t.patient_gender}"
        _archive_ticket_to_receptionist(schema_t.dict() if hasattr(schema_t, 'dict') else schema_t.__dict__)
        _log_receptionist_action(
            "PATIENT_AUTOSAVE",
            f"Saved patient record for {t.token_number}",
            entity=t.token_number,
            before=before_snapshot,
            after=after_snapshot,
        )
        return schema_t
    finally:
        db.close()


def _merge_ticket_and_session_docs(db, ticket_row: TicketModel) -> tuple[str, List[dict]]:
    """Ensure ticket has a session_id for QR/file uploads and merge all attached docs."""
    sid = getattr(ticket_row, "session_id", None) or ""
    if not sid:
        sid = f"rec-{ticket_row.ticket_id}"
        ticket_row.session_id = sid

    now = datetime.datetime.utcnow()
    ms = db.query(MobileSession).filter(MobileSession.session_id == sid).first()
    if not ms:
        ms = MobileSession(
            session_id=sid,
            patient_name=ticket_row.patient_name,
            patient_phone=ticket_row.patient_phone,
            department_id=ticket_row.department_id,
            status="SUBMITTED",
            created_at=now,
            expires_at=now + datetime.timedelta(hours=12),
            documents="[]",
        )
        db.add(ms)
    elif ms.expires_at and now > ms.expires_at:
        ms.expires_at = now + datetime.timedelta(hours=12)

    try:
        t_docs = json.loads(getattr(ticket_row, "attached_docs", None) or "[]")
        if not isinstance(t_docs, list):
            t_docs = []
    except Exception:
        t_docs = []

    try:
        ms_docs = json.loads(ms.documents or "[]")
        if not isinstance(ms_docs, list):
            ms_docs = []
    except Exception:
        ms_docs = []

    merged: List[dict] = []
    seen: set[str] = set()
    for item in t_docs + ms_docs:
        if not isinstance(item, dict):
            continue
        key = str(item.get("download_url") or item.get("url") or item.get("name") or "")
        if key and key not in seen:
            seen.add(key)
            merged.append(item)

    if json.dumps(merged) != (getattr(ticket_row, "attached_docs", None) or "[]"):
        ticket_row.attached_docs = json.dumps(merged)
    db.commit()
    return sid, merged


@router.get("/tickets/{ticket_id}/documents")
def get_receptionist_ticket_documents(ticket_id: str):
    """Return attached docs + active phone QR upload session for a ticket."""
    db = SessionLocal()
    try:
        t = db.query(TicketModel).filter(TicketModel.ticket_id == ticket_id).first()
        if not t:
            t = db.query(TicketModel).filter(TicketModel.token_number == ticket_id).first()
        if not t:
            raise HTTPException(status_code=404, detail="Ticket not found")
        sid, merged = _merge_ticket_and_session_docs(db, t)
        return {
            "ticket_id": t.ticket_id,
            "token_number": t.token_number,
            "session_id": sid,
            "documents": merged,
        }
    finally:
        db.close()


@router.post("/tickets/{ticket_id}/documents/upload")
async def upload_receptionist_ticket_document(
    ticket_id: str,
    file: UploadFile = File(...),
    doc_type: str = Form(default="document"),
):
    """Upload a document directly onto a ticket and sync with its QR upload session."""
    from app.routers.mobile_session import persist_session_document
    import asyncio

    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    db = SessionLocal()
    try:
        t = db.query(TicketModel).filter(TicketModel.ticket_id == ticket_id).first()
        if not t:
            t = db.query(TicketModel).filter(TicketModel.token_number == ticket_id).first()
        if not t:
            raise HTTPException(status_code=404, detail="Ticket not found")
        sid, _ = _merge_ticket_and_session_docs(db, t)
        pname, pphone, dep_id, real_tid, token_num = t.patient_name, t.patient_phone, t.department_id, t.ticket_id, t.token_number
    finally:
        db.close()

    saved_doc = await asyncio.to_thread(
        persist_session_document,
        session_id=sid,
        file_bytes=file_bytes,
        filename=file.filename,
        content_type=file.content_type or "application/octet-stream",
        doc_type=doc_type,
        patient_name=pname,
        patient_phone=pphone,
        department_id=dep_id,
    )

    db2 = SessionLocal()
    try:
        t2 = db2.query(TicketModel).filter(TicketModel.ticket_id == real_tid).first()
        _, merged = _merge_ticket_and_session_docs(db2, t2)
        schema_t = queue_service._model_to_schema(t2)
        _archive_ticket_to_receptionist(schema_t.dict() if hasattr(schema_t, "dict") else schema_t.__dict__)
    finally:
        db2.close()

    _log_receptionist_action(
        "TICKET_DOC_UPLOAD",
        f"Uploaded {saved_doc.get('name', 'document')} for {token_num}",
        entity=token_num,
    )
    return {
        "document": saved_doc,
        "session_id": sid,
        "documents": merged,
    }


# =============================================================================
#  RECEPTIONIST BURGER MENU CONFIG & STRUCTURED AUDIT LOGGER
# =============================================================================

@router.get("/menu-config")
def get_receptionist_menu_config():
    """Return editable receptionist burger menu items with fallback to defaults."""
    if os.path.isfile(MENU_CONFIG_FILE):
        try:
            with open(MENU_CONFIG_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("items"), list) and data["items"]:
                data["items"] = [
                    it for it in data["items"]
                    if it.get("id") != "ai" and it.get("target_tab") != "ai"
                ]
                return data
        except Exception:
            pass
    return {"items": DEFAULT_RECEPTIONIST_MENU, "autosave_enabled": True, "updated_at": None}


@router.put("/menu-config")
def save_receptionist_menu_config(payload: MenuConfigPayload):
    """Persist receptionist burger menu customization (labels, order, pinned tabs)."""
    now_ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    data = {
        "items": [item.dict() for item in payload.items],
        "autosave_enabled": payload.autosave_enabled,
        "updated_at": now_ts,
    }
    with open(MENU_CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    _log_receptionist_action(
        "MENU_CONFIG_AUTOSAVE",
        f"Saved receptionist burger menu configuration ({len(data['items'])} items)",
        entity="menu_config.json",
    )
    return data


@router.get("/audit-logs")
def get_receptionist_audit_logs(
    limit: int = Query(150, ge=1, le=500),
    action: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
):
    """Return chronological structured audit log records (newest first)."""
    entries: List[dict] = []
    if os.path.isfile(AUDIT_CSV_FILE):
        try:
            with open(AUDIT_CSV_FILE, "r", encoding="utf-8", errors="replace", newline="") as f:
                for row in csv.DictReader(f):
                    entries.append(dict(row))
        except Exception:
            pass

    if not entries and os.path.isfile(AUDIT_JSONL_FILE):
        try:
            with open(AUDIT_JSONL_FILE, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        entries.append(json.loads(line))
                    except Exception:
                        pass
        except Exception:
            pass

    # Fallback: parse plain activity log if audit JSONL is empty
    if not entries:
        legacy_log = os.path.join(LOGS_DIR, "receptionist_activity.log")
        if os.path.isfile(legacy_log):
            try:
                with open(legacy_log, "r", encoding="utf-8", errors="replace") as f:
                    for idx, line in enumerate(f):
                        line = line.strip()
                        if not line:
                            continue
                        entries.append({
                            "id": f"leg_{idx}",
                            "timestamp": line[1:20] if line.startswith("[") else "",
                            "actor": "RECEPTIONIST",
                            "action": "LEGACY_LOG",
                            "entity": "",
                            "before": "",
                            "after": "",
                            "details": line,
                        })
            except Exception:
                pass

    entries.reverse()
    if action and action != "ALL":
        act_u = action.upper()
        entries = [e for e in entries if act_u in str(e.get("action", "")).upper()]
    if search and search.strip():
        q = search.strip().lower()
        entries = [
            e for e in entries
            if q in f"{e.get('action', '')} {e.get('entity', '')} {e.get('details', '')} {e.get('before', '')} {e.get('after', '')}".lower()
        ]

    return {"total": len(entries), "logs": entries[:limit]}


@router.post("/audit-logs")
def create_receptionist_audit_log(req: AuditEventRequest):
    """Record a custom structured audit log event from the Receptionist Control Desk."""
    _log_receptionist_action(
        req.action,
        req.details,
        actor=req.actor,
        entity=req.entity,
        before=req.before,
        after=req.after,
    )
    return {"status": "ok"}


# =============================================================================
#  RECEPTIONIST FILE MANAGEMENT SYSTEM ENDPOINTS
# =============================================================================

@router.get("/files")
def list_receptionist_files():
    """List all files categorized in the receptionist folder system."""
    # Ensure all SQLite tickets are archived in receptionist/tickets/
    db = SessionLocal()
    try:
        all_tickets = db.query(TicketModel).order_by(TicketModel.id.desc()).all()
        for t in all_tickets:
            schema = queue_service._model_to_schema(t)
            data = schema.dict() if hasattr(schema, 'dict') else schema.__dict__
            _archive_ticket_to_receptionist(data)
    except Exception:
        pass
    finally:
        db.close()

    # Mirror receipts from data/receipts_user to data/receptionist/receipts if any exist
    user_receipts_dir = os.path.join(ROOT_DIR, "data", "receipts_user")
    if os.path.isdir(user_receipts_dir):
        try:
            for fname in os.listdir(user_receipts_dir):
                if fname.endswith(".pdf"):
                    src = os.path.join(user_receipts_dir, fname)
                    dst = os.path.join(RECEIPTS_DIR, fname)
                    if not os.path.exists(dst):
                        shutil.copy2(src, dst)
        except Exception:
            pass

    categories = ["tickets", "reports", "receipts", "logs", "rdbmanager"]
    categorized_counts = {c: 0 for c in categories}
    files_list = []
    total_bytes = 0

    for cat in categories:
        cat_dir = os.path.join(RECEPTIONIST_DIR, cat)
        if not os.path.isdir(cat_dir):
            continue
        for root, _, files in os.walk(cat_dir):
            for f in files:
                full_p = os.path.join(root, f)
                try:
                    st = os.stat(full_p)
                    size = st.st_size
                    total_bytes += size
                    categorized_counts[cat] += 1
                    mod_time = datetime.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
                    rel_p = os.path.relpath(full_p, RECEPTIONIST_DIR).replace("\\", "/")
                    files_list.append({
                        "name": f,
                        "category": cat,
                        "rel_path": rel_p,
                        "size_bytes": size,
                        "size_formatted": _format_size(size),
                        "modified_at": mod_time
                    })
                except Exception:
                    pass

    # Sort files by modified_at desc
    files_list.sort(key=lambda x: x["modified_at"], reverse=True)

    return {
        "status": "ok",
        "directory": "data/receptionist",
        "total_files": len(files_list),
        "total_size_bytes": total_bytes,
        "total_size_formatted": _format_size(total_bytes),
        "counts": categorized_counts,
        "files": files_list
    }

@router.post("/files/export")
def export_shift_report():
    """Generates a comprehensive Shift & Queue Audit Report saved into data/receptionist/reports/."""
    db = SessionLocal()
    try:
        tickets = db.query(TicketModel).order_by(TicketModel.id.desc()).all()
        now_str = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        date_readable = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        
        csv_filename = f"receptionist_shift_report_{now_str}.csv"
        csv_path = os.path.join(REPORTS_DIR, csv_filename)

        with open(csv_path, mode="w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow([
                "Ticket ID", "Token Number", "Patient Name", "Phone",
                "Department", "Doctor", "Room", "Status",
                "Priority Level", "Triage Score", "Total Fee", "Created At"
            ])
            for t in tickets:
                writer.writerow([
                    t.ticket_id, t.token_number, t.patient_name, t.patient_phone,
                    t.department_name, t.doctor_name, t.room_number, t.status,
                    t.priority_level, t.triage_score, t.total_fee, t.created_at
                ])

        _log_receptionist_action("REPORT_EXPORTED", f"Generated CSV shift report {csv_filename}")

        return {
            "status": "success",
            "message": "Shift CSV report generated and stored in data/receptionist/reports/",
            "csv_file": f"reports/{csv_filename}",
            "total_records": len(tickets),
            "generated_at": date_readable,
        }
    finally:
        db.close()

@router.get("/files/content")
def get_file_content(path: str = Query(..., description="Relative path under data/receptionist/")):
    """Read text/json/csv content for quick in-browser preview."""
    clean_path = path.lstrip("/\\").replace("..", "")
    full_path = os.path.join(RECEPTIONIST_DIR, clean_path)
    
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="File not found")
        
    try:
        with open(full_path, "r", encoding="utf-8", errors="replace") as f:
            content = f.read(50000) # up to 50KB for fast preview
        return {
            "path": clean_path,
            "content": content,
            "size": os.path.getsize(full_path)
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/files/download")
def download_receptionist_file(path: str = Query(..., description="Relative path under data/receptionist/")):
    """Download any file from the receptionist repository."""
    clean_path = path.lstrip("/\\").replace("..", "")
    full_path = os.path.join(RECEPTIONIST_DIR, clean_path)
    
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="File not found")
        
    filename = os.path.basename(full_path)
    return FileResponse(full_path, filename=filename)


# =============================================================================
#  RECEPTIONIST RDB MANAGER (CSV TABLES, DOCTORS, CATEGORIES, PRICE TAGS, UPLOAD & ANALYZER)
# =============================================================================

class RdbDoctorRequest(BaseModel):
    name: str
    department_id: str
    specialty: str
    room_number: str
    consultation_fee: float
    experience_years: int = 5
    estimated_wait_minutes: int = 10
    is_available: bool = True
    rating: float = 4.9
    arrival_time: Optional[str] = "09:00"
    shift_schedule: Optional[str] = "09:00 AM - 05:00 PM"

class RdbDepartmentRequest(BaseModel):
    name: str
    code: str
    description: str
    wait_time_minutes: int = 10

class RdbPricingRequest(BaseModel):
    title: str
    category: str
    description: str = ""
    included_tests: str = ""
    price: float
    priority_bump: int = 0

class RdbTableSaveRequest(BaseModel):
    filename: str
    headers: List[str]
    rows: List[List[str]]

def _safe_csv_filename(name: str) -> str:
    base = os.path.basename(name.strip())
    if not base.lower().endswith(".csv"):
        base += ".csv"
    return "".join(c for c in base if c.isalnum() or c in ("_", "-", "."))

def _compute_rdb_analyzer():
    docs = list(queue_service.doctors.values())
    deps = list(queue_service.departments.values())
    combos = list(queue_service.health_combos.values())

    doc_fees = [float(d.consultation_fee or 0) for d in docs]
    combo_fees = [float(c.price or 0) for c in combos]
    all_fees = doc_fees + combo_fees

    avg_doc_fee = round(sum(doc_fees) / len(doc_fees), 2) if doc_fees else 0.0
    min_fee = min(all_fees) if all_fees else 0.0
    max_fee = max(all_fees) if all_fees else 0.0
    total_catalog_val = round(sum(all_fees), 2)

    dept_breakdown = []
    for dep in deps:
        dep_docs = [d for d in docs if d.department_id == dep.id]
        fees = [float(d.consultation_fee or 0) for d in dep_docs]
        dept_breakdown.append({
            "id": dep.id,
            "name": dep.name,
            "code": dep.code,
            "doctors_count": len(dep_docs),
            "available_count": sum(1 for d in dep_docs if d.is_available),
            "avg_fee": round(sum(fees) / len(fees), 2) if fees else 0.0,
            "min_fee": min(fees) if fees else 0.0,
            "max_fee": max(fees) if fees else 0.0,
            "wait_time_minutes": dep.wait_time_minutes,
        })

    health_checks = []
    empty_depts = [d.name for d in deps if not any(doc.department_id == d.id for doc in docs)]
    if empty_depts:
        health_checks.append({
            "level": "warn",
            "message": f"{len(empty_depts)} category/categories have 0 assigned doctors: {', '.join(empty_depts[:4])}"
        })
    else:
        health_checks.append({"level": "ok", "message": "Every active category has assigned doctors."})

    missing_rooms = [d.name for d in docs if not d.room_number or not d.room_number.strip()]
    if missing_rooms:
        health_checks.append({"level": "warn", "message": f"{len(missing_rooms)} doctor(s) missing room assignment."})
    else:
        health_checks.append({"level": "ok", "message": "All doctor room numbers and price tags are valid."})

    health_checks.append({
        "level": "ok",
        "message": f"CSV synchronization active across {len(docs)} doctors, {len(deps)} categories, and {len(combos)} service packages."
    })

    return {
        "summary": {
            "total_doctors": len(docs),
            "available_doctors": sum(1 for d in docs if d.is_available),
            "unavailable_doctors": sum(1 for d in docs if not d.is_available),
            "total_categories": len(deps),
            "total_price_packages": len(combos),
            "avg_consultation_fee": avg_doc_fee,
            "min_fee": min_fee,
            "max_fee": max_fee,
            "total_catalog_value": total_catalog_val,
        },
        "department_breakdown": dept_breakdown,
        "health_checks": health_checks,
    }

@router.get("/rdb/overview")
def get_rdb_overview():
    """Return RDB Manager CSV table inventory, live entities, and comprehensive analyzer metrics."""
    queue_service.save_data()
    tables = []
    if os.path.isdir(RDB_MANAGER_DIR):
        for fname in sorted(os.listdir(RDB_MANAGER_DIR)):
            if not fname.lower().endswith(".csv"):
                continue
            fpath = os.path.join(RDB_MANAGER_DIR, fname)
            try:
                st = os.stat(fpath)
                with open(fpath, mode="r", encoding="utf-8", errors="replace") as f:
                    reader = list(csv.reader(f))
                headers = reader[0] if reader else []
                row_count = max(0, len(reader) - 1)
                tables.append({
                    "filename": fname,
                    "columns": headers,
                    "column_count": len(headers),
                    "row_count": row_count,
                    "size_bytes": st.st_size,
                    "size_formatted": _format_size(st.st_size),
                    "modified_at": datetime.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
                    "is_core": fname in ("doctors.csv", "departments.csv", "combos.csv", "pricing_tags.csv"),
                })
            except Exception:
                pass

    return {
        "status": "ok",
        "directory": "data/receptionist/rdbmanager",
        "tables": tables,
        "analyzer": _compute_rdb_analyzer(),
        "doctors": [d.dict() if hasattr(d, "dict") else d.__dict__ for d in queue_service.doctors.values()],
        "departments": [d.dict() if hasattr(d, "dict") else d.__dict__ for d in queue_service.departments.values()],
        "combos": [c.dict() if hasattr(c, "dict") else c.__dict__ for c in queue_service.health_combos.values()],
    }

@router.get("/rdb/table")
def get_rdb_csv_table(filename: str = Query(..., description="CSV filename inside data/receptionist/rdbmanager/")):
    """Parse any CSV file from rdbmanager/ into table headers, rows, and column summary."""
    clean_name = _safe_csv_filename(filename)
    fpath = os.path.join(RDB_MANAGER_DIR, clean_name)
    if not os.path.isfile(fpath):
        raise HTTPException(status_code=404, detail=f"CSV table '{clean_name}' not found")

    with open(fpath, mode="r", encoding="utf-8", errors="replace") as f:
        reader = list(csv.reader(f))

    headers = reader[0] if reader else []
    rows = reader[1:] if len(reader) > 1 else []

    # Per-column quick analysis
    col_stats = []
    for idx, col in enumerate(headers):
        vals = [r[idx].strip() if idx < len(r) else "" for r in rows]
        non_empty = [v for v in vals if v != ""]
        nums = []
        for v in non_empty:
            try:
                nums.append(float(v))
            except ValueError:
                pass
        col_stats.append({
            "column": col,
            "non_empty": len(non_empty),
            "unique": len(set(non_empty)),
            "numeric_avg": round(sum(nums) / len(nums), 2) if nums and len(nums) == len(non_empty) else None,
            "numeric_min": min(nums) if nums and len(nums) == len(non_empty) else None,
            "numeric_max": max(nums) if nums and len(nums) == len(non_empty) else None,
        })

    return {
        "filename": clean_name,
        "headers": headers,
        "rows": rows,
        "total_rows": len(rows),
        "column_stats": col_stats,
    }

@router.post("/rdb/table/save")
def save_rdb_csv_table(req: RdbTableSaveRequest):
    """Save edited CSV table rows into rdbmanager/ and reload live system if core table."""
    clean_name = _safe_csv_filename(req.filename)
    fpath = os.path.join(RDB_MANAGER_DIR, clean_name)

    with open(fpath, mode="w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(req.headers)
        for row in req.rows:
            writer.writerow(row)

    if clean_name in ("doctors.csv", "departments.csv", "combos.csv"):
        shutil.copy2(fpath, os.path.join(DATA_DIR, clean_name))
        queue_service.reload_data()
        queue_service.save_data()

    _log_receptionist_action("RDB_TABLE_SAVED", f"Saved {len(req.rows)} rows to rdbmanager/{clean_name}")
    return {"status": "ok", "filename": clean_name, "rows_saved": len(req.rows)}

def _recalculate_dept_doctor_counts():
    """Keep active_doctors_count on every Department synchronized with live doctors."""
    for dep in queue_service.departments.values():
        dep.active_doctors_count = sum(
            1 for d in queue_service.doctors.values() if d.department_id == dep.id and d.is_available
        )


@router.post("/rdb/doctors", response_model=Doctor)
def rdb_create_doctor(req: RdbDoctorRequest):
    """Add a new customizable doctor and persist to CSV & RDB Manager."""
    if req.department_id not in queue_service.departments:
        raise HTTPException(status_code=400, detail="Department/Category not found")

    doc_id = f"doc_{uuid.uuid4().hex[:6]}"
    new_doc = Doctor(
        id=doc_id,
        name=req.name.strip(),
        department_id=req.department_id,
        specialty=req.specialty.strip(),
        room_number=req.room_number.strip(),
        is_available=req.is_available,
        estimated_wait_minutes=req.estimated_wait_minutes,
        consultation_fee=float(req.consultation_fee),
        rating=float(req.rating),
        experience_years=int(req.experience_years),
        arrival_time=req.arrival_time,
        pin="1234",
        shift_schedule=req.shift_schedule,
    )
    queue_service.doctors[doc_id] = new_doc
    _recalculate_dept_doctor_counts()
    queue_service.save_data()
    _log_receptionist_action("RDB_DOCTOR_ADDED", f"Added {new_doc.name} ({doc_id}) Fee={new_doc.consultation_fee}")
    return new_doc

@router.put("/rdb/doctors/{doc_id}", response_model=Doctor)
def rdb_update_doctor(doc_id: str, req: RdbDoctorRequest):
    """Customize an existing doctor's profile, category, room, availability, or price tag."""
    if doc_id not in queue_service.doctors:
        raise HTTPException(status_code=404, detail="Doctor not found")
    if req.department_id not in queue_service.departments:
        raise HTTPException(status_code=400, detail="Department/Category not found")

    existing = queue_service.doctors[doc_id]
    existing.name = req.name.strip()
    existing.department_id = req.department_id
    existing.specialty = req.specialty.strip()
    existing.room_number = req.room_number.strip()
    existing.consultation_fee = float(req.consultation_fee)
    existing.experience_years = int(req.experience_years)
    existing.estimated_wait_minutes = int(req.estimated_wait_minutes)
    existing.is_available = req.is_available
    existing.rating = float(req.rating)
    existing.arrival_time = req.arrival_time
    existing.shift_schedule = req.shift_schedule

    _recalculate_dept_doctor_counts()
    queue_service.save_data()
    _log_receptionist_action("RDB_DOCTOR_UPDATED", f"Updated {existing.name} ({doc_id}) Fee={existing.consultation_fee}")
    return existing

@router.delete("/rdb/doctors/{doc_id}")
def rdb_delete_doctor(doc_id: str):
    """Delete a doctor from CSV and live system."""
    if doc_id not in queue_service.doctors:
        raise HTTPException(status_code=404, detail="Doctor not found")
    removed = queue_service.doctors.pop(doc_id)
    _recalculate_dept_doctor_counts()
    queue_service.save_data()
    _log_receptionist_action("RDB_DOCTOR_DELETED", f"Deleted doctor {removed.name} ({doc_id})")
    return {"status": "ok", "deleted_id": doc_id}

@router.post("/rdb/departments", response_model=Department)
def rdb_create_department(req: RdbDepartmentRequest):
    """Add a new medical category/department with custom wait time."""
    clean_code = "".join(c for c in req.code.strip().upper() if c.isalnum())
    if not clean_code:
        raise HTTPException(status_code=400, detail="Valid alphanumeric code is required")
    dep_id = f"dep_{clean_code.lower()}"
    if dep_id in queue_service.departments:
        dep_id = f"dep_{clean_code.lower()}_{uuid.uuid4().hex[:4]}"

    new_dep = Department(
        id=dep_id,
        name=req.name.strip(),
        code=clean_code,
        description=req.description.strip(),
        active_doctors_count=0,
        wait_time_minutes=int(req.wait_time_minutes),
    )
    queue_service.departments[dep_id] = new_dep
    if clean_code not in queue_service.counters:
        queue_service.counters[clean_code] = 100
    queue_service.save_data()
    _log_receptionist_action("RDB_CATEGORY_ADDED", f"Added category {new_dep.name} [{new_dep.code}]")
    return new_dep

@router.put("/rdb/departments/{dep_id}", response_model=Department)
def rdb_update_department(dep_id: str, req: RdbDepartmentRequest):
    """Customize a medical category/department."""
    if dep_id not in queue_service.departments:
        raise HTTPException(status_code=404, detail="Category not found")
    dep = queue_service.departments[dep_id]
    dep.name = req.name.strip()
    dep.code = req.code.strip().upper()
    dep.description = req.description.strip()
    dep.wait_time_minutes = int(req.wait_time_minutes)
    if dep.code not in queue_service.counters:
        queue_service.counters[dep.code] = 100
    queue_service.save_data()
    _log_receptionist_action("RDB_CATEGORY_UPDATED", f"Updated category {dep.name} ({dep_id})")
    return dep

@router.delete("/rdb/departments/{dep_id}")
def rdb_delete_department(dep_id: str):
    """Remove a medical category/department."""
    if dep_id not in queue_service.departments:
        raise HTTPException(status_code=404, detail="Category not found")
    removed = queue_service.departments.pop(dep_id)
    queue_service.save_data()
    _log_receptionist_action("RDB_CATEGORY_DELETED", f"Deleted category {removed.name} ({dep_id})")
    return {"status": "ok", "deleted_id": dep_id}

@router.post("/rdb/pricing", response_model=HealthComboPackage)
def rdb_create_price_package(req: RdbPricingRequest):
    """Add a new customizable price tag / health service package."""
    cmb_id = f"cmb_{uuid.uuid4().hex[:6]}"
    tests = [t.strip() for t in req.included_tests.replace(",", ";").split(";") if t.strip()]
    pkg = HealthComboPackage(
        id=cmb_id,
        title=req.title.strip(),
        category=req.category.strip(),
        description=req.description.strip(),
        included_tests=tests,
        price=float(req.price),
        priority_bump=int(req.priority_bump),
    )
    queue_service.health_combos[cmb_id] = pkg
    queue_service.save_data()
    _log_receptionist_action("RDB_PRICE_TAG_ADDED", f"Added price package {pkg.title} Price={pkg.price}")
    return pkg

@router.put("/rdb/pricing/{item_id}")
def rdb_update_price_package(item_id: str, req: RdbPricingRequest):
    """Update an existing price package / service tag."""
    if item_id not in queue_service.health_combos:
        raise HTTPException(status_code=404, detail="Price package not found")
    pkg = queue_service.health_combos[item_id]
    pkg.title = req.title.strip()
    pkg.category = req.category.strip()
    pkg.description = req.description.strip()
    pkg.included_tests = [t.strip() for t in req.included_tests.replace(",", ";").split(";") if t.strip()]
    pkg.price = float(req.price)
    pkg.priority_bump = int(req.priority_bump)
    queue_service.save_data()
    _log_receptionist_action("RDB_PRICE_TAG_UPDATED", f"Updated price package {pkg.title} Price={pkg.price}")
    return pkg

@router.delete("/rdb/pricing/{item_id}")
def rdb_delete_price_package(item_id: str):
    """Remove a price tag / service package."""
    if item_id not in queue_service.health_combos:
        raise HTTPException(status_code=404, detail="Price package not found")
    removed = queue_service.health_combos.pop(item_id)
    queue_service.save_data()
    _log_receptionist_action("RDB_PRICE_TAG_DELETED", f"Deleted price package {removed.title} ({item_id})")
    return {"status": "ok", "deleted_id": item_id}

@router.post("/rdb/upload")
async def upload_rdb_csv(
    file: UploadFile = File(...),
    target_table: str = Form("auto"),
    merge_mode: str = Form("replace")
):
    """
    Upload any existing CSV file into data/receptionist/rdbmanager/.
    Automatically parses columns/rows, analyzes data, and syncs with live system if core table.
    """
    raw_bytes = await file.read()
    try:
        text_content = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        text_content = raw_bytes.decode("latin-1", errors="replace")

    reader = list(csv.reader(io.StringIO(text_content)))
    if not reader or not reader[0]:
        raise HTTPException(status_code=400, detail="Uploaded file is empty or missing CSV header row")

    headers = [h.strip() for h in reader[0]]
    rows = [r for r in reader[1:] if any(cell.strip() for cell in r)]
    lower_headers = {h.lower() for h in headers}

    resolved_target = target_table.strip().lower()
    if resolved_target == "auto":
        if "consultation_fee" in lower_headers and "department_id" in lower_headers:
            resolved_target = "doctors.csv"
        elif "code" in lower_headers and ("wait_time_minutes" in lower_headers or "description" in lower_headers):
            resolved_target = "departments.csv"
        elif "title" in lower_headers and "price" in lower_headers:
            resolved_target = "combos.csv"
        else:
            resolved_target = _safe_csv_filename(file.filename or f"uploaded_{uuid.uuid4().hex[:6]}.csv")
    elif resolved_target == "custom":
        resolved_target = _safe_csv_filename(file.filename or f"uploaded_{uuid.uuid4().hex[:6]}.csv")
    else:
        resolved_target = _safe_csv_filename(resolved_target)

    dest_path = os.path.join(RDB_MANAGER_DIR, resolved_target)

    if merge_mode == "append" and os.path.isfile(dest_path) and resolved_target in ("doctors.csv", "departments.csv", "combos.csv"):
        with open(dest_path, mode="r", encoding="utf-8", errors="replace") as f:
            existing_reader = list(csv.reader(f))
        existing_headers = existing_reader[0] if existing_reader else headers
        existing_rows = existing_reader[1:] if len(existing_reader) > 1 else []
        existing_ids = {r[0] for r in existing_rows if r}
        merged_rows = list(existing_rows)
        for r in rows:
            if not r or r[0] not in existing_ids:
                merged_rows.append(r)
        with open(dest_path, mode="w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(existing_headers)
            for r in merged_rows:
                writer.writerow(r)
    else:
        with open(dest_path, mode="w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(headers)
            for r in rows:
                writer.writerow(r)

    # Also store raw copy under original name if mapped to a core file
    orig_safe = _safe_csv_filename(file.filename or resolved_target)
    if orig_safe != resolved_target:
        with open(os.path.join(RDB_MANAGER_DIR, f"import_{orig_safe}"), mode="w", encoding="utf-8", newline="") as f:
            f.write(text_content)

    applied_to_live = False
    if resolved_target in ("doctors.csv", "departments.csv", "combos.csv"):
        shutil.copy2(dest_path, os.path.join(DATA_DIR, resolved_target))
        queue_service.reload_data()
        queue_service.save_data()
        applied_to_live = True

    _log_receptionist_action("RDB_CSV_UPLOADED", f"Uploaded '{orig_safe}' -> rdbmanager/{resolved_target} ({len(rows)} rows, mode={merge_mode})")

    return {
        "status": "ok",
        "filename": resolved_target,
        "original_filename": file.filename,
        "rows_imported": len(rows),
        "headers": headers,
        "applied_to_live_kiosk": applied_to_live,
        "analyzer": _compute_rdb_analyzer(),
    }

@router.get("/rdb/download")
def download_rdb_csv(filename: str = Query(..., description="CSV filename in rdbmanager/")):
    """Download any CSV file from data/receptionist/rdbmanager/."""
    clean_name = _safe_csv_filename(filename)
    fpath = os.path.join(RDB_MANAGER_DIR, clean_name)
    if not os.path.isfile(fpath):
        raise HTTPException(status_code=404, detail="CSV file not found")
    return FileResponse(fpath, media_type="text/csv", filename=clean_name)


# --- Calendar-Based Timetable & Opening/Closing Overrides ---
CALENDAR_OVERRIDES_FILE = os.path.join(RDB_MANAGER_DIR, "calendar_overrides.json")


def _validate_iso_date(date_str: str) -> str:
    clean = (date_str or "").strip()
    try:
        datetime.datetime.strptime(clean, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format; expected YYYY-MM-DD")
    return clean


def _validate_hhmm(val: Optional[str]) -> Optional[str]:
    if val is None or str(val).strip() == "":
        return None
    clean = str(val).strip()
    try:
        datetime.datetime.strptime(clean, "%H:%M")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid time format; expected HH:MM (24-hour)")
    return clean


def _load_calendar_overrides() -> dict:
    default_store = {"days": {}, "doctors": {}}
    if not os.path.isfile(CALENDAR_OVERRIDES_FILE):
        return default_store
    try:
        with open(CALENDAR_OVERRIDES_FILE, mode="r", encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return default_store
        return {
            "days": raw.get("days") if isinstance(raw.get("days"), dict) else {},
            "doctors": raw.get("doctors") if isinstance(raw.get("doctors"), dict) else {},
        }
    except Exception:
        return default_store


def _save_calendar_overrides(store: dict) -> None:
    os.makedirs(RDB_MANAGER_DIR, exist_ok=True)
    tmp_path = f"{CALENDAR_OVERRIDES_FILE}.tmp"
    with open(tmp_path, mode="w", encoding="utf-8") as f:
        json.dump(store, f, indent=2)
    os.replace(tmp_path, CALENDAR_OVERRIDES_FILE)


class CalendarDayOverrideRequest(BaseModel):
    date: str
    is_closed: bool = False
    open_time: Optional[str] = None
    close_time: Optional[str] = None
    note: Optional[str] = None


class CalendarDoctorOverrideRequest(BaseModel):
    date: str
    doctor_id: str
    is_off: bool = False
    open_time: Optional[str] = None
    close_time: Optional[str] = None
    note: Optional[str] = None


@router.get("/calendar/overrides")
def get_calendar_overrides():
    """Return persisted clinic day overrides and per-date doctor opening/closing overrides."""
    store = _load_calendar_overrides()
    return {"status": "ok", "days": store["days"], "doctors": store["doctors"]}


@router.post("/calendar/overrides/day")
def save_calendar_day_override(req: CalendarDayOverrideRequest):
    """Save opening/closing hours or holiday closed status for a specific calendar date."""
    date_key = _validate_iso_date(req.date)
    open_t = _validate_hhmm(req.open_time)
    close_t = _validate_hhmm(req.close_time)
    note_clean = (req.note or "").strip()[:240]
    store = _load_calendar_overrides()
    store["days"][date_key] = {
        "is_closed": bool(req.is_closed),
        "open_time": None if req.is_closed else open_t,
        "close_time": None if req.is_closed else close_t,
        "note": note_clean,
        "updated_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    _save_calendar_overrides(store)
    status_desc = "CLOSED" if req.is_closed else f"OPEN {open_t or 'default'}-{close_t or 'default'}"
    _log_receptionist_action(
        "CALENDAR_DAY_OVERRIDE",
        f"{date_key}: {status_desc} {note_clean}".strip(),
        entity=date_key,
    )
    return {"status": "ok", "date": date_key, "override": store["days"][date_key], **store}


@router.delete("/calendar/overrides/day/{date_str}")
def delete_calendar_day_override(date_str: str):
    """Clear day-level calendar override and restore default clinic schedule."""
    date_key = _validate_iso_date(date_str)
    store = _load_calendar_overrides()
    store["days"].pop(date_key, None)
    _save_calendar_overrides(store)
    _log_receptionist_action("CALENDAR_DAY_RESET", f"Cleared clinic day override for {date_key}", entity=date_key)
    return {"status": "ok", "date": date_key, **store}


@router.post("/calendar/overrides/doctor")
def save_calendar_doctor_override(req: CalendarDoctorOverrideRequest):
    """Save a date-specific opening/closing shift or day-off override for a single doctor."""
    date_key = _validate_iso_date(req.date)
    doc_id = (req.doctor_id or "").strip()
    if not doc_id:
        raise HTTPException(status_code=400, detail="doctor_id is required")
    open_t = _validate_hhmm(req.open_time)
    close_t = _validate_hhmm(req.close_time)
    note_clean = (req.note or "").strip()[:240]
    store = _load_calendar_overrides()
    day_docs = store["doctors"].setdefault(date_key, {})
    day_docs[doc_id] = {
        "is_off": bool(req.is_off),
        "open_time": None if req.is_off else open_t,
        "close_time": None if req.is_off else close_t,
        "note": note_clean,
        "updated_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    _save_calendar_overrides(store)
    shift_desc = "OFF" if req.is_off else f"{open_t or 'default'}-{close_t or 'default'}"
    _log_receptionist_action(
        "CALENDAR_DOCTOR_OVERRIDE",
        f"{doc_id} on {date_key}: {shift_desc} {note_clean}".strip(),
        entity=doc_id,
    )
    return {"status": "ok", "date": date_key, "doctor_id": doc_id, "override": day_docs[doc_id], **store}


@router.delete("/calendar/overrides/doctor/{date_str}/{doctor_id}")
def delete_calendar_doctor_override(date_str: str, doctor_id: str):
    """Clear a single doctor's override on a given date."""
    date_key = _validate_iso_date(date_str)
    doc_id = (doctor_id or "").strip()
    store = _load_calendar_overrides()
    day_docs = store["doctors"].get(date_key)
    if isinstance(day_docs, dict):
        day_docs.pop(doc_id, None)
        if not day_docs:
            store["doctors"].pop(date_key, None)
    _save_calendar_overrides(store)
    _log_receptionist_action("CALENDAR_DOCTOR_RESET", f"Cleared override for {doc_id} on {date_key}", entity=doc_id)
    return {"status": "ok", "date": date_key, "doctor_id": doc_id, **store}
