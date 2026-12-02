"""
Mobile Session Router
---------------------
Enables the Smart QR pairing flow:
  1. Kiosk calls POST /sessions/create  → gets a session_id (valid 30s)
  2. Kiosk encodes session_id into a QR code pointing to /mobile-form?session=<id>
  3. Patient scans on phone, fills form, hits POST /sessions/{id}/submit
  4. Kiosk polls GET /sessions/{id} — detects status=SUBMITTED and auto-fills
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
from typing import Optional

from fastapi import APIRouter, HTTPException, UploadFile, File, Form
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, field_validator

from app.core.database import SessionLocal, MobileSession
from app.services.queue_service import queue_service
from app.services.storage_service import get_supabase_client
from app.services.whatsapp_service import send_registration_welcome_dm_async

router = APIRouter(prefix="/sessions", tags=["Mobile Session QR"])


# ── Schemas ──────────────────────────────────────────────────────────────────

class SessionCreateResponse(BaseModel):
    session_id: str
    expires_at: str
    qr_url_path: str  # relative path for QR, e.g. /mobile-form?session=<id>


class SessionStatusResponse(BaseModel):
    session_id: str
    status: str              # PENDING | SUBMITTED | EXPIRED
    patient_name: Optional[str] = None
    patient_phone: Optional[str] = None
    patient_dob: Optional[str] = None
    department_id: Optional[str] = None
    chief_complaint: Optional[str] = None
    documents: list = []
    created_at: str
    expires_at: str


class SessionSubmitRequest(BaseModel):
    patient_name: str
    patient_phone: str
    patient_dob: Optional[str] = None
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

def _session_to_response(s: MobileSession) -> SessionStatusResponse:
    docs = []
    try:
        docs = json.loads(s.documents or "[]")
    except Exception:
        pass
    return SessionStatusResponse(
        session_id=s.session_id,
        status=s.status,
        patient_name=s.patient_name,
        patient_phone=s.patient_phone,
        patient_dob=s.patient_dob,
        department_id=s.department_id,
        chief_complaint=s.chief_complaint,
        documents=docs,
        created_at=s.created_at.isoformat() if s.created_at else "",
        expires_at=s.expires_at.isoformat() if s.expires_at else "",
    )


# ── Routes ────────────────────────────────────────────────────────────────────

@router.post("/create", response_model=SessionCreateResponse)
def create_session():
    """Create a new short-lived pairing session for the QR code."""
    db = SessionLocal()
    try:
        sid = str(uuid.uuid4())
        now = datetime.utcnow()
        session = MobileSession(
            session_id=sid,
            status="PENDING",
            created_at=now,
            expires_at=now + timedelta(seconds=30),
        )
        db.add(session)
        db.commit()
        return SessionCreateResponse(
            session_id=sid,
            expires_at=session.expires_at.isoformat(),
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
                expires_at=now + timedelta(hours=2),
            )
            db.add(s)
            db.commit()
            db.refresh(s)
        
        # Auto-expire if past time and still PENDING
        if s.status == "PENDING" and datetime.utcnow() > s.expires_at:
            s.status = "EXPIRED"
            db.commit()
        
        return _session_to_response(s)
    finally:
        db.close()


@router.post("/{session_id}/submit", response_model=SessionStatusResponse)
def submit_session(session_id: str, payload: SessionSubmitRequest):
    """Called from the phone form. Stores patient data and marks session SUBMITTED."""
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
        if s.status == "EXPIRED":
            raise HTTPException(status_code=410, detail="Session has expired. Please scan a fresh QR code.")
        
        s.patient_name = payload.patient_name
        s.patient_phone = payload.patient_phone
        s.patient_dob = payload.patient_dob
        s.department_id = payload.department_id
        s.chief_complaint = payload.chief_complaint
        s.status = "SUBMITTED"
        # Extend expiry so documents can still be uploaded after form submit
        s.expires_at = datetime.utcnow() + timedelta(hours=2)
        
        db.commit()

        dept_name = None
        if payload.department_id and payload.department_id in queue_service.departments:
            dept_name = queue_service.departments[payload.department_id].name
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
def download_session_document(session_id: str, filename: str):
    """Serve an uploaded patient document from local disk with path-traversal protection."""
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
    # Read smaller documents atomically before returning 200 so concurrent deletions cannot crash ASGI streaming.
    try:
        if target.stat().st_size <= 25 * 1024 * 1024:
            payload = target.read_bytes()
            media_type, _ = mimetypes.guess_type(target.name)
            return Response(
                content=payload,
                media_type=media_type or "application/octet-stream",
                headers={"Content-Disposition": f'attachment; filename="{target.name}"'},
            )
    except (FileNotFoundError, OSError):
        raise HTTPException(status_code=404, detail="Document not found")
    return FileResponse(str(target), filename=target.name)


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
