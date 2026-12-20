import asyncio
import datetime
import io
import json
import secrets
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

_REPO_ROOT = Path(__file__).resolve().parents[2]
_REKOV_DIR = _REPO_ROOT / "rekov"
if str(_REPO_ROOT) not in sys.path:
    sys.path.append(str(_REPO_ROOT))
if str(_REKOV_DIR) not in sys.path:
    sys.path.insert(0, str(_REKOV_DIR))

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.core.database import RmdDoctor, SessionLocal, TicketModel, verify_rmd_password
from app.schemas.kiosk_schemas import AuthLoginResponse, Doctor, QueueTicket
from app.services.pdf_service import generate_receipts
from app.services.queue_service import queue_service
from app.services.storage_service import upload_receipt
from rekovMD.doctor.receipt_upgrade_service import (
    build_default_doctor_signature_svg,
    ensure_assumed_page2_payload,
    load_upgraded_receipt,
    now_timestamp_str,
    parse_receipt_qr_payload,
    save_upgraded_receipt,
)

try:
    from rss import rss_scheduler
except Exception:
    rss_scheduler = None

DEFAULT_DOCTOR_CREDENTIALS = ("doctor", "doctor")

ROOT_DIR = _REPO_ROOT
REKOV_DIR = _REKOV_DIR
DATA_DIR = REKOV_DIR / "data"
USER_RECEIPTS_DIR = DATA_DIR / "receipts_user"
RECEPTIONIST_TICKETS_DIR = DATA_DIR / "receptionist" / "tickets"

router = APIRouter(prefix="/doctors", tags=["Doctors"])


def authenticate_doctor_portal(username: str, pin: str) -> Optional[AuthLoginResponse]:
    """Authenticate Doctor Desk credentials strictly against rmd_doctor PBKDF2 hashes."""
    u = (username or "").strip().lower()
    p = (pin or "").strip()
    if not u or not p:
        return None
    db = SessionLocal()
    try:
        for doc_row in db.query(RmdDoctor).all():
            if (doc_row.username or "").strip().lower() == u and getattr(doc_row, "is_active", True):
                if verify_rmd_password(p, doc_row.password_hash):
                    display = f"{doc_row.name} ({doc_row.specialty})" if doc_row.specialty else doc_row.name
                    return AuthLoginResponse(
                        token=secrets.token_hex(32),
                        role="DOCTOR",
                        user_id=doc_row.doctor_id,
                        name=display,
                    )
                return None
    finally:
        db.close()
    return None


@router.get("", response_model=List[Doctor])
def list_all_doctors():
    """Return all doctors registered in queue_service."""
    return list(queue_service.doctors.values())


@router.post("/{doctor_id}/toggle-availability", response_model=Doctor)
def toggle_doctor_availability(doctor_id: str):
    """Flip availability flag for a doctor."""
    if doctor_id in queue_service.doctors:
        doc = queue_service.doctors[doctor_id]
        doc.is_available = not doc.is_available
        queue_service.save_data()
        return doc
    raise HTTPException(status_code=404, detail="Doctor not found")


class ScheduleUpdateRequest(BaseModel):
    shift_schedule: str


@router.post("/{doctor_id}/schedule", response_model=Doctor)
def update_doctor_schedule(doctor_id: str, req: ScheduleUpdateRequest):
    """Update doctor shift schedule string and persist."""
    if doctor_id in queue_service.doctors:
        doc = queue_service.doctors[doctor_id]
        doc.shift_schedule = req.shift_schedule
        queue_service.save_data()
        return doc
    raise HTTPException(status_code=404, detail="Doctor not found")


class PresenceUpdateRequest(BaseModel):
    is_present: bool


@router.post("/{doctor_id}/presence", response_model=Doctor)
def update_doctor_presence(doctor_id: str, req: PresenceUpdateRequest):
    """Mark a doctor PRESENT or ABSENT and record arrival time."""
    if doctor_id in queue_service.doctors:
        doc = queue_service.doctors[doctor_id]
        doc.is_available = req.is_present
        doc.arrival_time = datetime.datetime.now().strftime("%I:%M %p") if req.is_present else None
        queue_service.save_data()
        return doc
    raise HTTPException(status_code=404, detail="Doctor not found")


# ---------------------------------------------------------------------------
# Receipt QR Scan -> Visit Verification -> Real-Time Upgraded Receipt Engine
# ---------------------------------------------------------------------------

class ExtraFeeItem(BaseModel):
    label: str
    amount: float = 0.0


class ScanReceiptRequest(BaseModel):
    qr_data: str
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = None
    mark_status: Optional[str] = None


class UpgradeReceiptRequest(BaseModel):
    ticket_id: str
    diagnosis: Optional[str] = None
    prescription: Optional[str] = None
    doctor_notes: Optional[str] = None
    digital_signature: Optional[str] = None
    follow_up_advice: Optional[str] = None
    extra_items: Optional[List[ExtraFeeItem]] = None
    base_fee: Optional[float] = None
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = None
    mark_status: Optional[str] = None
    send_whatsapp: bool = False
    telegram_chat_id: Optional[str] = None


def _resolve_verifier(
    doctor_id: Optional[str],
    doctor_name: Optional[str],
    ticket: QueueTicket,
) -> tuple[str, Optional[str]]:
    doc_id = (doctor_id or ticket.doctor_id or "").strip() or None
    if doctor_name and doctor_name.strip():
        return doctor_name.strip(), doc_id
    if doc_id and doc_id in queue_service.doctors:
        return queue_service.doctors[doc_id].name, doc_id
    if ticket.doctor_name and ticket.doctor_name.strip():
        return ticket.doctor_name.strip(), doc_id
    return "Attending Doctor", doc_id


def _resolve_ticket_from_candidates(candidates: List[str]) -> Optional[QueueTicket]:
    seen = set()
    for raw_cand in candidates:
        cand = str(raw_cand or "").strip()
        if not cand or cand in seen:
            continue
        seen.add(cand)
        ticket = queue_service.get_ticket(cand)
        if ticket:
            return ticket
        cleaned = cand.strip("/ ")
        if cleaned and cleaned != cand and cleaned not in seen:
            seen.add(cleaned)
            ticket = queue_service.get_ticket(cleaned)
            if ticket:
                return ticket
    return None


def _sync_ticket_archive_and_pdfs(ticket_id: str) -> tuple[QueueTicket, Optional[str]]:
    ticket = queue_service.get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    user_path: Optional[str] = None
    our_path: Optional[str] = None
    try:
        user_path, our_path = generate_receipts(ticket)
    except Exception as exc:
        print(f"[DOCTOR DESK] PDF regeneration failed for {ticket_id}: {exc}")

    # Keep consolidated CSV archive synchronized with live upgraded fields
    try:
        queue_service._sync_archive_snapshot(ticket)
    except Exception:
        pass

    # Mirror updated PDFs to Supabase Storage asynchronously so Doctor Desk UI stays instant (<50ms)
    if user_path or our_path:
        tid_val = ticket.ticket_id
        def _bg_upload_pdfs(u_path: Optional[str], o_path: Optional[str], tid_str: str) -> None:
            try:
                pub_url = upload_receipt(u_path, "receipts", f"user/{tid_str}_user.pdf") if u_path else None
                if o_path:
                    upload_receipt(o_path, "receipts", f"our/{tid_str}_our.pdf")
                if pub_url:
                    db = SessionLocal()
                    try:
                        row = db.query(TicketModel).filter(TicketModel.ticket_id == tid_str).first()
                        if row:
                            row.receipt_pdf_url = pub_url
                            row.synced = False
                            db.commit()
                    finally:
                        db.close()
            except Exception:
                pass

        threading.Thread(target=_bg_upload_pdfs, args=(user_path, our_path, tid_val), daemon=True).start()

    return ticket, ticket.receipt_pdf_url


def _notify_rss(event_name: str) -> None:
    if rss_scheduler is not None:
        try:
            rss_scheduler.notify_change(event_name, evaluate=False)
        except Exception:
            pass


def _scan_and_verify_ticket(
    qr_data: str,
    *,
    doctor_id: Optional[str] = None,
    doctor_name: Optional[str] = None,
    mark_status: Optional[str] = None,
) -> Dict[str, Any]:
    parsed = parse_receipt_qr_payload(qr_data)
    candidates = parsed.get("candidates") or [qr_data]
    ticket = _resolve_ticket_from_candidates(candidates)
    if not ticket:
        raise HTTPException(
            status_code=404,
            detail=f"Ticket not found for scanned receipt ({parsed.get('lookup') or qr_data})",
        )

    verified_by, verified_doc_id = _resolve_verifier(doctor_id, doctor_name, ticket)
    verified_at = now_timestamp_str()
    curr = load_upgraded_receipt(ticket.ticket_id)

    curr_extras = curr.get("extra_items") if isinstance(curr.get("extra_items"), list) else []
    extra_sum = sum(float(i.get("amount") or 0.0) for i in curr_extras if isinstance(i, dict))
    if curr.get("base_fee") is not None:
        base_fee = round(float(curr["base_fee"]), 2)
    else:
        base_fee = round(max(0.0, float(ticket.total_fee or 0.0) - extra_sum), 2)

    receipt_version = int(curr.get("receipt_version") or ticket.receipt_version or 1)
    total_fee = round(
        float(curr["total_fee"]) if curr.get("total_fee") is not None else float(ticket.total_fee or 0.0),
        2,
    )

    db = SessionLocal()
    try:
        row = db.query(TicketModel).filter(TicketModel.ticket_id == ticket.ticket_id).first()
        if row:
            if mark_status and mark_status.strip():
                row.status = mark_status.strip().upper()
            elif row.status in ("WAITING", "NOW_CALLING"):
                row.status = "IN_CONSULTATION"
            note = str(row.promotion_note or "").strip()
            if "VISIT VERIFIED" not in note.upper():
                verify_tag = f"VISIT VERIFIED by {verified_by} @ {verified_at}"
                row.promotion_note = f"{note} | {verify_tag}" if note else verify_tag
            row.synced = False
            db.commit()
    finally:
        db.close()

    save_upgraded_receipt(
        ticket.ticket_id,
        {
            "visit_verified": True,
            "verified_at": verified_at,
            "verified_by": verified_by,
            "verified_doctor_id": verified_doc_id,
            "receipt_version": receipt_version,
            "base_fee": base_fee,
            "total_fee": total_fee,
        },
    )

    updated_ticket, _ = _sync_ticket_archive_and_pdfs(ticket.ticket_id)
    _notify_rss("doctor_visit_verified")

    return {
        "ok": True,
        "verified": True,
        "message": f"Visit verified for {updated_ticket.patient_name} ({updated_ticket.token_number}) by {verified_by}",
        "ticket": updated_ticket,
        "scanned_payload": parsed,
    }


def _decode_qr_from_image_bytes(raw_bytes: bytes) -> str:
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded QR image file is empty")

    import cv2
    import numpy as np

    arr = np.frombuffer(raw_bytes, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        try:
            from PIL import Image
            pil_img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid image file: {exc}") from exc

    detector = cv2.QRCodeDetector()
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    for frame in (gray, img):
        try:
            data, _, _ = detector.detectAndDecode(frame)
            if data and data.strip():
                return data.strip()
        except Exception:
            pass

    padded = cv2.copyMakeBorder(gray, 40, 40, 40, 40, cv2.BORDER_CONSTANT, value=255)
    up2 = cv2.resize(padded, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
    _, otsu = cv2.threshold(up2, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    for frame in (padded, up2, otsu):
        try:
            data, _, _ = detector.detectAndDecode(frame)
            if data and data.strip():
                return data.strip()
        except Exception:
            pass
        try:
            ok, decoded_list, _, _ = detector.detectAndDecodeMulti(frame)
            if ok and decoded_list:
                for item in decoded_list:
                    if item and item.strip():
                        return item.strip()
        except Exception:
            pass

    raise HTTPException(
        status_code=422,
        detail="Could not detect a valid Receipt QR code in the uploaded image",
    )


@router.post("/scan-receipt")
def scan_doctor_receipt(req: ScanReceiptRequest):
    """Scan a patient's receipt QR payload, verify doctor visit, and return the hydrated ticket."""
    if not (req.qr_data or "").strip():
        raise HTTPException(status_code=400, detail="qr_data is required")
    return _scan_and_verify_ticket(
        req.qr_data.strip(),
        doctor_id=req.doctor_id,
        doctor_name=req.doctor_name,
        mark_status=req.mark_status,
    )


def _scan_image_and_verify_sync(
    raw_bytes: bytes,
    doctor_id: Optional[str],
    doctor_name: Optional[str],
    mark_status: Optional[str],
) -> Dict[str, Any]:
    qr_text = _decode_qr_from_image_bytes(raw_bytes)
    return _scan_and_verify_ticket(
        qr_text,
        doctor_id=doctor_id,
        doctor_name=doctor_name,
        mark_status=mark_status,
    )


@router.post("/scan-receipt-image")
async def scan_doctor_receipt_image(
    file: UploadFile = File(...),
    doctor_id: Optional[str] = Form(default=None),
    doctor_name: Optional[str] = Form(default=None),
    mark_status: Optional[str] = Form(default=None),
):
    """Decode an uploaded receipt QR image (PNG/JPG/WebP) and immediately verify the doctor visit."""
    raw_bytes = await file.read()
    return await asyncio.to_thread(
        _scan_image_and_verify_sync,
        raw_bytes,
        doctor_id,
        doctor_name,
        mark_status,
    )


@router.post("/receipt/upgrade")
def upgrade_doctor_receipt(req: UpgradeReceiptRequest):
    """Edit clinical notes/prescription and itemized billing to generate an upgraded patient receipt."""
    ticket = queue_service.get_ticket(req.ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    curr = load_upgraded_receipt(ticket.ticket_id)
    resolved_name, resolved_doc_id = _resolve_verifier(req.doctor_id, req.doctor_name, ticket)
    ts_now = now_timestamp_str()

    verified_at = curr.get("verified_at") or ticket.verified_at or ts_now
    verified_by = (
        req.doctor_name.strip()
        if (req.doctor_name and req.doctor_name.strip())
        else (curr.get("verified_by") or ticket.verified_by or resolved_name)
    )
    verified_doctor_id = resolved_doc_id or curr.get("verified_doctor_id") or ticket.verified_doctor_id

    if req.extra_items is not None:
        sanitized_items = [
            {"label": str(item.label).strip(), "amount": round(float(item.amount or 0.0), 2)}
            for item in req.extra_items
            if str(item.label).strip() or float(item.amount or 0.0) != 0.0
        ]
    elif isinstance(curr.get("extra_items"), list):
        sanitized_items = curr["extra_items"]
    else:
        sanitized_items = []

    if req.base_fee is not None:
        base_fee = round(max(0.0, float(req.base_fee)), 2)
    elif curr.get("base_fee") is not None:
        base_fee = round(float(curr["base_fee"]), 2)
    elif ticket.base_fee is not None:
        base_fee = round(float(ticket.base_fee), 2)
    else:
        old_extra_sum = sum(
            float(i.get("amount") or 0.0)
            for i in (curr.get("extra_items") or [])
            if isinstance(i, dict)
        )
        base_fee = round(max(0.0, float(ticket.total_fee or 0.0) - old_extra_sum), 2)

    extra_total = round(sum(float(i["amount"]) for i in sanitized_items), 2)
    new_total = round(base_fee + extra_total, 2)
    prev_version = int(curr.get("receipt_version") or ticket.receipt_version or 1)
    receipt_version = max(2, prev_version + 1)

    diagnosis = req.diagnosis.strip() if req.diagnosis is not None else curr.get("diagnosis")
    prescription = req.prescription.strip() if req.prescription is not None else curr.get("prescription")
    doctor_notes = req.doctor_notes.strip() if req.doctor_notes is not None else curr.get("doctor_notes")
    follow_up_advice = req.follow_up_advice.strip() if req.follow_up_advice is not None else curr.get("follow_up_advice")
    digital_signature = (
        req.digital_signature.strip()
        if (req.digital_signature is not None and req.digital_signature.strip())
        else (curr.get("digital_signature") or build_default_doctor_signature_svg(verified_by, ts_now))
    )

    save_upgraded_receipt(
        ticket.ticket_id,
        {
            "visit_verified": True,
            "verified_at": verified_at,
            "verified_by": verified_by,
            "verified_doctor_id": verified_doctor_id,
            "receipt_version": receipt_version,
            "diagnosis": diagnosis,
            "prescription": prescription,
            "doctor_notes": doctor_notes,
            "digital_signature": digital_signature,
            "follow_up_advice": follow_up_advice,
            "extra_items": sanitized_items,
            "base_fee": base_fee,
            "total_fee": new_total,
            "upgraded_at": ts_now,
        },
    )

    db = SessionLocal()
    try:
        row = db.query(TicketModel).filter(TicketModel.ticket_id == ticket.ticket_id).first()
        if row:
            row.total_fee = new_total
            if req.mark_status and req.mark_status.strip():
                row.status = req.mark_status.strip().upper()
            note = str(row.promotion_note or "").strip()
            if "VISIT VERIFIED" not in note.upper():
                verify_tag = f"VISIT VERIFIED by {verified_by} @ {verified_at}"
                row.promotion_note = f"{note} | {verify_tag}" if note else verify_tag
            row.synced = False
            db.commit()
    finally:
        db.close()

    updated_ticket, pub_url = _sync_ticket_archive_and_pdfs(ticket.ticket_id)

    wa_res: Optional[Dict[str, Any]] = None
    if req.send_whatsapp:
        try:
            from app.services.whatsapp_manager import send_registration_package_whatsapp

            from app.services.csv_backup_service import load_ticket_archive_row

            arch_session_id = str(getattr(updated_ticket, "session_id", "") or "").strip()
            if not arch_session_id:
                arch_obj = load_ticket_archive_row(updated_ticket.ticket_id)
                arch_session_id = str(arch_obj.get("session_id") or "")

            promo = str(updated_ticket.promotion_note or "")
            reg_no = promo.split("REG#", 1)[1].strip()[:4] if "REG#" in promo else ""
            t_dict = (
                updated_ticket.model_dump()
                if hasattr(updated_ticket, "model_dump")
                else dict(updated_ticket.__dict__)
            )
            wa_res = send_registration_package_whatsapp(
                t_dict,
                session_id=arch_session_id or None,
                receipt_url=pub_url or updated_ticket.receipt_pdf_url,
                reg_number=reg_no or None,
                async_send=True,
            )
        except Exception as exc:
            wa_res = {"ok": False, "error": str(exc)}

    tg_res: Optional[Dict[str, Any]] = None
    if req.telegram_chat_id and req.telegram_chat_id.strip():
        try:
            from rekovbot.telegram import send_telegram_registration_package

            promo = str(updated_ticket.promotion_note or "")
            reg_no = promo.split("REG#", 1)[1].strip()[:4] if "REG#" in promo else ""
            t_dict = (
                updated_ticket.model_dump()
                if hasattr(updated_ticket, "model_dump")
                else dict(updated_ticket.__dict__)
            )
            tg_res = send_telegram_registration_package(
                chat_id=req.telegram_chat_id.strip(),
                ticket=t_dict,
                reg_number=reg_no,
            )
        except Exception as exc:
            tg_res = {"ok": False, "error": str(exc)}

    _notify_rss("receipt_upgraded")

    return {
        "ok": True,
        "message": f"Upgraded receipt v{receipt_version} generated for {updated_ticket.token_number}",
        "ticket": updated_ticket,
        "pdf_url": f"/api/v1/doctors/receipt/{updated_ticket.ticket_id}/pdf",
        "whatsapp_dispatch": wa_res,
        "telegram_dispatch": tg_res,
    }


@router.get("/receipt/{ticket_id}/pdf")
def download_upgraded_receipt_pdf(ticket_id: str, refresh: bool = False):
    """Serve the latest user receipt PDF (regenerating on demand if missing or refresh=True)."""
    ticket = queue_service.get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    USER_RECEIPTS_DIR.mkdir(parents=True, exist_ok=True)
    pdf_path = USER_RECEIPTS_DIR / f"{ticket.ticket_id}_user.pdf"
    if refresh or not pdf_path.is_file() or pdf_path.stat().st_size == 0:
        user_path, _ = generate_receipts(ticket)
        pdf_path = Path(user_path)

    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="Receipt PDF could not be generated")

    return FileResponse(
        str(pdf_path),
        media_type="application/pdf",
        filename=f"MediVERSE_Receipt_{ticket.token_number}.pdf",
    )


@router.get("/page2/{ticket_id}")
def get_doctor_page2(ticket_id: str):
    """Return Page 1 ticket + Page 2 Doctor Clinical Notes & Digital Signature payload."""
    ticket = queue_service.get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    page2 = ensure_assumed_page2_payload(ticket)
    return {
        "ok": True,
        "ticket": ticket,
        "page2": page2,
    }


@router.post("/complete-page2")
def complete_doctor_page2(req: UpgradeReceiptRequest):
    """Complete consultation in rekovMD and save Doctor Notes + Digital Signature onto Page 2."""
    if not (req.mark_status and req.mark_status.strip()):
        req.mark_status = "COMPLETED"
    res = upgrade_doctor_receipt(req)
    t = res.get("ticket")
    if t is not None:
        res["page2"] = ensure_assumed_page2_payload(t)
    return res
