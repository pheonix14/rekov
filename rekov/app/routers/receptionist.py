from fastapi import APIRouter, HTTPException, Query, UploadFile, File, Form
from fastapi.responses import FileResponse, PlainTextResponse, JSONResponse
from typing import List, Dict, Optional, Any
from pydantic import BaseModel, field_validator
from app.services.queue_service import queue_service, DATA_DIR
from app.schemas.kiosk_schemas import Doctor, Department, HealthComboPackage, QueueTicket
from app.core.database import SessionLocal, TicketModel, MobileSession
import uuid
import os
import io
import json
import csv
import datetime
import shutil

router = APIRouter()

# --- Receptionist File Management System & RDB Manager Setup ---
ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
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
        entry = {
            "id": f"aud_{uuid.uuid4().hex[:8]}",
            "timestamp": ts,
            "actor": actor or "RECEPTIONIST",
            "action": action,
            "entity": entity or "",
            "before": before or "",
            "after": after or "",
            "details": details or "",
        }
        with open(AUDIT_JSONL_FILE, "a", encoding="utf-8") as jf:
            jf.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except Exception:
        pass

def _archive_ticket_to_receptionist(ticket_data: dict):
    try:
        t_id = ticket_data.get("ticket_id")
        if t_id:
            fp = os.path.join(TICKETS_DIR, f"{t_id}.json")
            existing: dict = {}
            if os.path.isfile(fp):
                try:
                    with open(fp, "r", encoding="utf-8") as rf:
                        loaded = json.load(rf)
                        if isinstance(loaded, dict):
                            existing = loaded
                except Exception:
                    existing = {}
            merged = {**existing, **ticket_data}
            with open(fp, "w", encoding="utf-8") as f:
                json.dump(merged, f, indent=2)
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
    """Collect tickets from SQLite first, then fallback across offline JSON & receipts.csv."""
    by_key: Dict[str, dict] = {}
    source_used = "sqlite"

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
        source_used = "json_archive_fallback"
    finally:
        try:
            db.close()
        except Exception:
            pass

    backup_offline_dir = os.path.join(ROOT_DIR, "data", "backup_offline")
    for folder, tag in ((TICKETS_DIR, "receptionist_json"), (backup_offline_dir, "offline_backup_json")):
        if not os.path.isdir(folder):
            continue
        for fname in os.listdir(folder):
            if not fname.endswith(".json"):
                continue
            fp = os.path.join(folder, fname)
            try:
                data = json.loads(open(fp, encoding="utf-8").read())
                if isinstance(data, dict) and (data.get("ticket_id") or data.get("token_number")):
                    key = data.get("ticket_id") or data.get("token_number")
                    if key not in by_key:
                        by_key[key] = data
                        if source_used == "sqlite" and not by_key:
                            source_used = tag
                elif isinstance(data, list):
                    for row in data:
                        if isinstance(row, dict) and (row.get("ticket_id") or row.get("token_number")):
                            key = row.get("ticket_id") or row.get("token_number")
                            by_key.setdefault(key, row)
            except Exception:
                continue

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
                            "synced": str(row.get("synced", "")).lower() == "true",
                        }
            if source_used != "sqlite" and not by_key:
                source_used = "receipts_csv_fallback"
        except Exception:
            pass

    tickets = list(by_key.values())
    tickets.sort(key=lambda t: str(t.get("created_at") or ""), reverse=True)
    return tickets, source_used


@router.get("/tickets/all")
def get_all_tickets_resilient():
    """Return merged tickets across SQLite and offline JSON/CSV fallback stores."""
    tickets, source = _load_all_tickets_resilient()
    return {"source": source, "count": len(tickets), "tickets": tickets}


@router.post("/ai-helper")
def receptionist_ai_helper(req: ReceptionistAiQueryRequest):
    """Natural-language AI Helper & Qwen Whole-Database Q&A endpoint for ReceptionistMiniQwenChat."""
    from app.services.receptionist_ai import handle_receptionist_ai_query
    res = handle_receptionist_ai_query(
        req.query,
        history=req.history,
        prefer_qwen=True if req.use_qwen is None else bool(req.use_qwen),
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
    if req.status not in ["SUCCESS", "FAILED", "WAITING", "COMPLETED"]:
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
    if os.path.isfile(AUDIT_JSONL_FILE):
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

        # Also save JSON summary
        json_filename = f"receptionist_shift_report_{now_str}.json"
        json_path = os.path.join(REPORTS_DIR, json_filename)
        summary_data = {
            "report_generated_at": date_readable,
            "generated_by": "Head Receptionist",
            "total_tickets": len(tickets),
            "waiting_count": sum(1 for t in tickets if t.status == "WAITING"),
            "completed_count": sum(1 for t in tickets if t.status in ("COMPLETED", "SUCCESS")),
            "calling_count": sum(1 for t in tickets if t.status == "NOW_CALLING"),
            "total_revenue": sum(float(t.total_fee or 0) for t in tickets),
            "tickets": [
                {
                    "ticket_id": t.ticket_id,
                    "token_number": t.token_number,
                    "patient_name": t.patient_name,
                    "phone": t.patient_phone,
                    "department": t.department_name,
                    "doctor": t.doctor_name,
                    "status": t.status,
                    "priority": t.priority_level,
                    "fee": t.total_fee
                } for t in tickets
            ]
        }
        with open(json_path, mode="w", encoding="utf-8") as f:
            json.dump(summary_data, f, indent=2)

        _log_receptionist_action("REPORT_EXPORTED", f"Generated shift reports {csv_filename} and {json_filename}")

        return {
            "status": "success",
            "message": "Shift report generated and stored in data/receptionist/reports/",
            "csv_file": f"reports/{csv_filename}",
            "json_file": f"reports/{json_filename}",
            "total_records": len(tickets),
            "generated_at": date_readable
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
