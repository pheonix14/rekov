"""
Mobile Session Router
---------------------
Enables the Smart QR pairing flow:
  1. Kiosk calls POST /sessions/create  -> gets a session_id (valid 5 minutes / 300s)
  2. Kiosk encodes session_id into a QR code pointing to /mobile-form?session=<id>
  3. Patient opens phone form, picks language & symptoms (classified automatically), hits POST /sessions/{id}/submit
  4. Kiosk polls GET /sessions/{id} -- detects status=SUBMITTED and auto-fills
  5. Patient optionally uploads documents via POST /sessions/{id}/upload
"""

import asyncio
import uuid
import json
import mimetypes
import os
import re
from pathlib import Path
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, UploadFile, File, Form
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, field_validator

from app.core.database import SessionLocal, MobileSession
from app.services.ai_voice.medical_classifier import classify as classify_medical_issue
from app.services.queue_service import queue_service
from app.services.storage_service import get_supabase_client
from app.services.whatsapp_service import send_registration_welcome_dm_async

router = APIRouter(prefix="/sessions", tags=["Mobile Session QR"])
SESSION_TTL_MINUTES = 5
SESSION_TTL_SECONDS = SESSION_TTL_MINUTES * 60

_SYMPTOM_PHRASE_MAP: Dict[str, str] = {
    "chest_pain": "chest pain tight chest breathing trouble heart palpitations",
    "fever_cold": "high fever cold cough body ache weakness chills",
    "stomach": "stomach pain acidity vomiting diarrhea loose motion digestion",
    "bone_joint": "bone joint knee back pain swelling fracture sprain",
    "head_dizzy": "severe headache migraine dizziness fainting weakness",
    "skin_rash": "skin rash allergy itching boils red patches eczema",
    "eye_ent": "ear pain sore throat blurred eye pain hearing vision",
    "child_sick": "child baby kid fever crying cough pediatrics",
    "women_care": "pregnancy women period pain gynecology maternity checkup",
    "sugar_bp": "diabetes blood sugar high bp hypertension checkup medicine refill",
    "dental": "toothache tooth pain bleeding gums swelling",
    "emergency_cut": "severe bleeding accident injury deep cut urgent emergency",
}


# ── Schemas ──────────────────────────────────────────────────────────────────

class SessionCreateResponse(BaseModel):
    session_id: str
    expires_at: str
    expires_in_seconds: int = SESSION_TTL_SECONDS
    qr_url_path: str  # relative path for QR, e.g. /mobile-form?session=<id>


class SessionStatusResponse(BaseModel):
    session_id: str
    status: str              # PENDING | SUBMITTED | EXPIRED
    patient_name: Optional[str] = None
    patient_phone: Optional[str] = None
    patient_dob: Optional[str] = None
    patient_age: Optional[int] = None
    patient_gender: Optional[str] = None
    blood_group: Optional[str] = None
    address_area: Optional[str] = None
    emergency: bool = False
    preferred_language: str = "EN"
    selected_symptoms: List[str] = []
    classification: Optional[Dict[str, Any]] = None
    department_id: Optional[str] = None
    department_name: Optional[str] = None
    chief_complaint: Optional[str] = None
    documents: list = []
    created_at: str
    expires_at: str
    expires_in_seconds: int = SESSION_TTL_SECONDS


class ClassifySymptomRequest(BaseModel):
    text: str = ""
    symptom_keys: List[str] = []
    emergency: bool = False
    preferred_language: str = "EN"


class SessionSubmitRequest(BaseModel):
    patient_name: str
    patient_phone: str
    patient_dob: Optional[str] = None
    patient_age: Optional[int] = None
    patient_gender: Optional[str] = None
    blood_group: Optional[str] = None
    address_area: Optional[str] = None
    emergency: bool = False
    preferred_language: str = "EN"
    selected_symptoms: List[str] = []
    department_id: Optional[str] = None
    chief_complaint: Optional[str] = None

    @field_validator("patient_phone")
    @classmethod
    def validate_phone_10_digits(cls, v: str) -> str:
        clean = (v or "").strip()
        if not re.fullmatch(r"[0-9]{10}", clean):
            raise ValueError("Phone number must be exactly 10 digits")
        return clean


# ── Helpers ───────────────────────────────────────────────────────────────────

def _legacy_meta_file_path(session_id: str) -> Path:
    safe_sid = re.sub(r"[^a-zA-Z0-9._\-]", "", session_id or "") or "default"
    return Path(__file__).resolve().parents[2] / "data" / "mobile_sessions_meta" / f"{safe_sid}.json"


def _load_session_meta(session_id: str) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        s = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        if s and getattr(s, "meta_json", None):
            try:
                parsed = json.loads(s.meta_json or "{}")
                if isinstance(parsed, dict) and parsed:
                    return parsed
            except Exception:
                pass
    finally:
        db.close()

    fp = _legacy_meta_file_path(session_id)
    if fp.is_file():
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            pass
    return {}


def _save_session_meta(session_id: str, meta: Dict[str, Any]) -> None:
    curr = _load_session_meta(session_id)
    curr.update(meta)
    encoded = json.dumps(curr, ensure_ascii=False)
    db = SessionLocal()
    try:
        s = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        if not s:
            now = datetime.utcnow()
            s = MobileSession(
                session_id=session_id,
                status="PENDING",
                created_at=now,
                expires_at=now + timedelta(hours=2),
                meta_json=encoded,
            )
            db.add(s)
        else:
            s.meta_json = encoded
            db.add(s)
        db.commit()
    finally:
        db.close()


def _classify_patient_issue(
    text: str = "",
    symptom_keys: Optional[List[str]] = None,
    emergency: bool = False,
) -> Dict[str, Any]:
    parts: List[str] = []
    for k in (symptom_keys or []):
        mapped = _SYMPTOM_PHRASE_MAP.get(str(k or "").strip())
        if mapped:
            parts.append(mapped)
        elif str(k or "").strip():
            parts.append(str(k).replace("_", " "))
    if text and text.strip():
        parts.append(text.strip())
    if emergency:
        parts.append("urgent emergency critical priority")

    combined = " ".join(parts).strip()
    cls_res = classify_medical_issue(combined or "general health checkup")
    dept_id = str(cls_res.get("dept_id") or "dep_gen")
    if dept_id not in queue_service.departments:
        dept_id = "dep_gen"
    dep_obj = queue_service.departments.get(dept_id)
    dept_name = dep_obj.name if dep_obj else str(cls_res.get("department") or "General Medicine")

    matching_docs = [
        d for d in queue_service.doctors.values()
        if d.department_id == dept_id and d.is_available
    ]
    if not matching_docs:
        matching_docs = [d for d in queue_service.doctors.values() if d.department_id == dept_id]
    matching_docs.sort(key=lambda d: (not d.is_available, float(d.estimated_wait_minutes or 0)))
    rec_doc = matching_docs[0] if matching_docs else None

    is_emerg = bool(emergency or cls_res.get("is_emergency") or dept_id == "dep_emg")
    urgency = "HIGH" if is_emerg else str(cls_res.get("urgency") or "STANDARD")

    return {
        "department_id": dept_id,
        "department_name": dept_name,
        "code": cls_res.get("code") or "GEN",
        "urgency": urgency,
        "is_emergency": is_emerg,
        "confidence": float(cls_res.get("confidence") or 0.75),
        "matched_terms": list(cls_res.get("matched_terms") or []),
        "detected_lang": cls_res.get("lang") or "en",
        "source": cls_res.get("source") or "clinical_classifier",
        "recommended_doctor": (
            {
                "id": rec_doc.id,
                "name": rec_doc.name,
                "room_number": rec_doc.room_number,
                "consultation_fee": float(rec_doc.consultation_fee or 0),
                "estimated_wait_minutes": int(rec_doc.estimated_wait_minutes or 5),
                "is_available": bool(rec_doc.is_available),
            }
            if rec_doc
            else None
        ),
        "guidance": (
            f"Recommended clinic: {dept_name} (Priority: {urgency})."
            + (f" Duty doctor: {rec_doc.name} ({rec_doc.room_number})." if rec_doc else "")
        ),
    }


def _session_to_response(s: MobileSession) -> SessionStatusResponse:
    docs = []
    try:
        docs = json.loads(s.documents or "[]")
    except Exception:
        pass
    meta = _load_session_meta(s.session_id)
    dept_id = s.department_id
    dep_obj = queue_service.departments.get(dept_id) if dept_id else None
    dept_name = dep_obj.name if dep_obj else (meta.get("classification") or {}).get("department_name")
    remaining = 0
    if s.expires_at:
        remaining = max(0, int((s.expires_at - datetime.utcnow()).total_seconds()))
    return SessionStatusResponse(
        session_id=s.session_id,
        status=s.status,
        patient_name=s.patient_name,
        patient_phone=s.patient_phone,
        patient_dob=s.patient_dob,
        patient_age=meta.get("patient_age"),
        patient_gender=meta.get("patient_gender"),
        blood_group=meta.get("blood_group"),
        address_area=meta.get("address_area"),
        emergency=bool(meta.get("emergency", False)),
        preferred_language=str(meta.get("preferred_language") or "EN"),
        selected_symptoms=list(meta.get("selected_symptoms") or []),
        classification=meta.get("classification"),
        department_id=dept_id,
        department_name=dept_name,
        chief_complaint=s.chief_complaint,
        documents=docs,
        created_at=s.created_at.isoformat() if s.created_at else "",
        expires_at=s.expires_at.isoformat() if s.expires_at else "",
        expires_in_seconds=remaining or SESSION_TTL_SECONDS,
    )


# ── Routes ────────────────────────────────────────────────────────────────────

@router.post("/classify")
def classify_mobile_issue(payload: ClassifySymptomRequest):
    """Run real hospital clinical classifier on patient symptoms (zero-PII, multi-language)."""
    return _classify_patient_issue(
        text=payload.text,
        symptom_keys=payload.symptom_keys,
        emergency=payload.emergency,
    )


@router.post("/create", response_model=SessionCreateResponse)
def create_session():
    """Create a 5-minute pairing session for the Smart QR code."""
    db = SessionLocal()
    try:
        sid = str(uuid.uuid4())
        now = datetime.utcnow()
        session = MobileSession(
            session_id=sid,
            status="PENDING",
            created_at=now,
            expires_at=now + timedelta(minutes=SESSION_TTL_MINUTES),
        )
        db.add(session)
        db.commit()
        try:
            from app.services.session_sync import sync_mobile_session_async
            sync_mobile_session_async(session)
        except Exception:
            pass
        return SessionCreateResponse(
            session_id=sid,
            expires_at=session.expires_at.isoformat(),
            expires_in_seconds=SESSION_TTL_SECONDS,
            qr_url_path=f"/mobile-form?session={sid}",
        )
    finally:
        db.close()


@router.get("/{session_id}", response_model=SessionStatusResponse)
def get_session(session_id: str):
    """Poll this endpoint from the kiosk to check if the patient submitted the form."""
    db = SessionLocal()
    try:
        s = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        if not s:
            now = datetime.utcnow()
            s = MobileSession(
                session_id=session_id,
                status="PENDING",
                created_at=now,
                expires_at=now + timedelta(minutes=SESSION_TTL_MINUTES),
            )
            db.add(s)
            db.commit()
            db.refresh(s)
            try:
                from app.services.session_sync import sync_mobile_session_async
                sync_mobile_session_async(s)
            except Exception:
                pass

        if s.status == "PENDING" and s.expires_at and datetime.utcnow() > s.expires_at:
            s.status = "EXPIRED"
            db.commit()
            try:
                from app.services.session_sync import sync_mobile_session_async
                sync_mobile_session_async(s)
            except Exception:
                pass

        return _session_to_response(s)
    finally:
        db.close()


@router.post("/{session_id}/submit", response_model=SessionStatusResponse)
def submit_session(session_id: str, payload: SessionSubmitRequest):
    """Called from the phone form. Classifies complaint automatically when needed and stores patient data."""
    db = SessionLocal()
    try:
        s = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        if not s:
            now = datetime.utcnow()
            s = MobileSession(
                session_id=session_id,
                status="PENDING",
                created_at=now,
                expires_at=now + timedelta(minutes=SESSION_TTL_MINUTES),
            )
            db.add(s)
            db.commit()
            db.refresh(s)
        if s.status == "EXPIRED":
            raise HTTPException(status_code=410, detail="Session has expired. Please scan a fresh QR code.")

        classification = _classify_patient_issue(
            text=payload.chief_complaint or "",
            symptom_keys=payload.selected_symptoms,
            emergency=payload.emergency,
        )
        chosen_dept = (payload.department_id or "").strip() or classification["department_id"]
        if chosen_dept not in queue_service.departments:
            chosen_dept = classification["department_id"]

        complaint_summary = (payload.chief_complaint or "").strip()
        if not complaint_summary and payload.selected_symptoms:
            complaint_summary = ", ".join(s.replace("_", " ") for s in payload.selected_symptoms)

        s.patient_name = payload.patient_name.strip()
        s.patient_phone = payload.patient_phone
        s.patient_dob = payload.patient_dob
        s.department_id = chosen_dept
        s.chief_complaint = complaint_summary or None
        s.status = "SUBMITTED"
        # Extend expiry to 2 hours so document uploads after form submit never fail
        s.expires_at = datetime.utcnow() + timedelta(hours=2)

        db.commit()
        try:
            from app.services.session_sync import sync_mobile_session_async
            sync_mobile_session_async(s)
        except Exception:
            pass

        _save_session_meta(
            session_id,
            {
                "patient_age": payload.patient_age,
                "patient_gender": payload.patient_gender,
                "blood_group": payload.blood_group,
                "address_area": payload.address_area,
                "emergency": bool(payload.emergency or classification.get("is_emergency")),
                "preferred_language": payload.preferred_language or "EN",
                "selected_symptoms": payload.selected_symptoms or [],
                "classification": classification,
            },
        )

        dept_name = queue_service.departments[chosen_dept].name if chosen_dept in queue_service.departments else classification["department_name"]
        send_registration_welcome_dm_async(
            phone=payload.patient_phone,
            patient_name=payload.patient_name,
            department_name=dept_name,
            session_id=session_id,
        )

        return _session_to_response(s)
    finally:
        db.close()


def persist_session_document(
    session_id: str,
    file_bytes: bytes,
    filename: Optional[str] = None,
    content_type: str = "application/octet-stream",
    doc_type: str = "document",
    *,
    patient_name: Optional[str] = None,
    patient_phone: Optional[str] = None,
    department_id: Optional[str] = None,
    replace_filename: Optional[str] = None,
    replace_all: bool = False,
    scan_summary: Optional[Dict[str, Any]] = None,
) -> dict:
    """
    Persist an uploaded patient document onto local disk, upload to Supabase Storage
    when configured/reachable, and append or replace metadata onto SQLite MobileSession.
    Shared by web QR upload and Telegram bot document ingestion.
    """
    db = SessionLocal()
    try:
        s = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        now = datetime.utcnow()
        if not s:
            s = MobileSession(
                session_id=session_id,
                status="SUBMITTED" if patient_name else "PENDING",
                patient_name=patient_name,
                patient_phone=patient_phone,
                department_id=department_id,
                created_at=now,
                expires_at=now + timedelta(hours=2),
            )
            db.add(s)
            db.commit()
            db.refresh(s)
        else:
            if patient_name and not s.patient_name:
                s.patient_name = patient_name
            if patient_phone and not s.patient_phone:
                s.patient_phone = patient_phone
            if department_id and not s.department_id:
                s.department_id = department_id
            s.expires_at = now + timedelta(hours=2)

        raw_name = os.path.basename(filename or f"doc_{uuid.uuid4().hex[:8]}")
        safe_filename = re.sub(r"[^a-zA-Z0-9._\-]", "_", raw_name) or f"doc_{uuid.uuid4().hex[:8]}"
        resolved_type = content_type or "application/octet-stream"

        backend_dir = Path(__file__).resolve().parents[2]
        safe_sid = re.sub(r"[^a-zA-Z0-9._\-]", "", session_id or "") or session_id
        local_dir = backend_dir / "data" / "patient_docs" / safe_sid
        local_dir.mkdir(parents=True, exist_ok=True)
        local_path = local_dir / safe_filename
        if local_path.exists():
            stem = local_path.stem
            suffix = local_path.suffix
            safe_filename = f"{stem}_{uuid.uuid4().hex[:4]}{suffix}"
            local_path = local_dir / safe_filename
        with open(local_path, "wb") as f:
            f.write(file_bytes)

        local_api_url = f"/api/v1/sessions/{session_id}/files/{safe_filename}"
        resolved_url = local_api_url

        # Mirror to Supabase Storage asynchronously so local uploads never hang or time out
        dest_path = f"patient-docs/{session_id}/{uuid.uuid4().hex[:8]}_{safe_filename}"

        def _bg_upload_supabase(raw_bytes: bytes, mime: str, dst: str, sid_val: str, fname: str):
            try:
                sb = get_supabase_client()
                if not sb:
                    return
                sb.storage.from_("patient-documents").upload(
                    path=dst,
                    file=raw_bytes,
                    file_options={"content-type": mime, "upsert": "true"},
                )
            except Exception as exc:
                print(f"[DOC UPLOAD] Supabase storage async skip for {sid_val}/{fname}: {exc}")

        import threading
        threading.Thread(
            target=_bg_upload_supabase,
            args=(file_bytes, resolved_type, dest_path, session_id, safe_filename),
            daemon=True,
        ).start()

        docs = []
        try:
            parsed = json.loads(s.documents or "[]")
            if isinstance(parsed, list):
                docs = [d for d in parsed if isinstance(d, dict)]
        except Exception:
            docs = []

        new_doc = {
            "name": safe_filename,
            "url": resolved_url,
            "download_url": local_api_url,
            "local_path": str(local_path),
            "type": doc_type,
        }
        if scan_summary and isinstance(scan_summary, dict):
            compact_meta = {k: v for k, v in scan_summary.items() if v not in (None, "", [], {})}
            if compact_meta:
                new_doc["scan_meta"] = compact_meta
                if not s.chief_complaint:
                    note_bits: List[str] = []
                    if compact_meta.get("symptoms"):
                        note_bits.append("Symptoms: " + ", ".join(str(x) for x in compact_meta["symptoms"][:4]))
                    if compact_meta.get("clinic_name") or compact_meta.get("doctor_name"):
                        src_doc = " / ".join(
                            str(x) for x in (compact_meta.get("clinic_name"), compact_meta.get("doctor_name")) if x
                        )
                        note_bits.append(f"Uploaded doc ({src_doc})")
                    if compact_meta.get("department_name"):
                        note_bits.append(f"Dept hint: {compact_meta['department_name']}")
                    if note_bits:
                        s.chief_complaint = " | ".join(note_bits)[:300]

        names_to_unlink = []
        target_replace = os.path.basename(replace_filename) if replace_filename else None
        if replace_all:
            names_to_unlink = [d.get("name") for d in docs if d.get("name") and d.get("name") != safe_filename]
            docs = [new_doc]
        elif target_replace:
            replaced = False
            for idx, existing in enumerate(docs):
                if existing.get("name") == target_replace:
                    docs[idx] = new_doc
                    if target_replace != safe_filename:
                        names_to_unlink.append(target_replace)
                    replaced = True
                    break
            if not replaced:
                docs.append(new_doc)
        else:
            docs.append(new_doc)

        s.documents = json.dumps(docs)
        db.commit()
        try:
            from app.services.session_sync import sync_mobile_session_async
            sync_mobile_session_async(s)
        except Exception:
            pass

        base_resolved = local_dir.resolve()
        for old_name in names_to_unlink:
            try:
                old_target = (local_dir / os.path.basename(old_name)).resolve()
                old_target.relative_to(base_resolved)
                if old_target.is_file() and old_target != local_path.resolve():
                    old_target.unlink(missing_ok=True)
            except Exception:
                pass

        return {
            "success": True,
            "url": resolved_url,
            "download_url": local_api_url,
            "local_path": str(local_path),
            "name": safe_filename,
            "type": doc_type,
            "documents": docs,
        }
    finally:
        db.close()


@router.post("/{session_id}/upload")
async def upload_document(
    session_id: str,
    file: UploadFile = File(...),
    doc_type: str = Form(default="document"),
    replace_filename: Optional[str] = Form(default=None),
    replace_all: bool = Form(default=False),
):
    """Upload or replace a patient document (prescription, insurance, ID) in the session."""
    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    return await asyncio.to_thread(
        persist_session_document,
        session_id=session_id,
        file_bytes=file_bytes,
        filename=file.filename,
        content_type=file.content_type or "application/octet-stream",
        doc_type=doc_type,
        replace_filename=replace_filename,
        replace_all=replace_all,
    )


@router.get("/{session_id}/files/{filename}")
def download_session_document(session_id: str, filename: str, download: bool = False):
    """Serve an uploaded patient document inline for preview (or as attachment when ?download=true)."""
    safe_sid = re.sub(r"[^a-zA-Z0-9._\-]", "", session_id or "")
    safe_name = os.path.basename(filename or "")
    if not safe_sid or not safe_name:
        raise HTTPException(status_code=400, detail="Invalid session or filename")
    base_dir = (Path(__file__).resolve().parents[2] / "data" / "patient_docs" / safe_sid).resolve()
    target = (base_dir / safe_name).resolve()
    try:
        target.relative_to(base_dir)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid document path")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Document not found")

    media_type, _ = mimetypes.guess_type(target.name)
    if not media_type and target.suffix.lower() == ".pdf":
        media_type = "application/pdf"
    resolved_media_type = media_type or "application/octet-stream"
    disp = "attachment" if download else "inline"

    # Read smaller documents atomically before returning 200 so concurrent deletions cannot crash ASGI streaming.
    try:
        if target.stat().st_size <= 25 * 1024 * 1024:
            payload = target.read_bytes()
            return Response(
                content=payload,
                media_type=resolved_media_type,
                headers={"Content-Disposition": f'{disp}; filename="{target.name}"'},
            )
    except (FileNotFoundError, OSError):
        raise HTTPException(status_code=404, detail="Document not found")
    return FileResponse(
        str(target),
        media_type=resolved_media_type,
        filename=target.name,
        content_disposition_type=disp,
    )


@router.get("/{session_id}/documents")
def get_documents(session_id: str):
    """Get list of uploaded documents for a session."""
    db = SessionLocal()
    try:
        s = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        if not s:
            now = datetime.utcnow()
            s = MobileSession(
                session_id=session_id,
                status="PENDING",
                created_at=now,
                expires_at=now + timedelta(hours=2),
            )
            db.add(s)
            db.commit()
            db.refresh(s)
        docs = []
        try:
            docs = json.loads(s.documents or "[]")
        except Exception:
            pass
        return {"session_id": session_id, "documents": docs}
    finally:
        db.close()


@router.delete("/{session_id}/documents/{filename}")
def delete_session_document(session_id: str, filename: str):
    """Remove an uploaded document from the session metadata and local disk."""
    safe_sid = re.sub(r"[^a-zA-Z0-9._\-]", "", session_id or "")
    safe_name = os.path.basename(filename or "")
    if not safe_sid or not safe_name:
        raise HTTPException(status_code=400, detail="Invalid session or filename")

    db = SessionLocal()
    try:
        s = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        docs = []
        if s and s.documents:
            try:
                parsed = json.loads(s.documents or "[]")
                if isinstance(parsed, list):
                    docs = [d for d in parsed if isinstance(d, dict) and d.get("name") != safe_name]
            except Exception:
                docs = []
            s.documents = json.dumps(docs)
            db.commit()
            try:
                from app.services.session_sync import sync_mobile_session_async
                sync_mobile_session_async(s)
            except Exception:
                pass

        base_dir = (Path(__file__).resolve().parents[2] / "data" / "patient_docs" / safe_sid).resolve()
        target = (base_dir / safe_name).resolve()
        try:
            target.relative_to(base_dir)
            if target.is_file():
                target.unlink(missing_ok=True)
        except Exception:
            pass
        return {"status": "deleted", "session_id": session_id, "documents": docs}
    finally:
        db.close()
