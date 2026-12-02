import os
from fpdf import FPDF
from app.schemas.kiosk_schemas import QueueTicket, validate_patient_identity

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "data")
USER_DIR = os.path.join(DATA_DIR, "receipts_user")
OUR_DIR = os.path.join(DATA_DIR, "receiptsour")
QR_DIR = os.path.join(DATA_DIR, "qr_codes")

os.makedirs(USER_DIR, exist_ok=True)
os.makedirs(OUR_DIR, exist_ok=True)
os.makedirs(QR_DIR, exist_ok=True)


def _latin_safe(val: object) -> str:
    """Sanitize strings cleanly for standard FPDF built-in Helvetica font."""
    txt = str(val if val is not None else "")
    txt = txt.replace("\u20b9", "Rs. ").replace("\u2014", "-").replace("\u2013", "-").replace("\u2022", "*")
    return txt.encode("latin-1", "replace").decode("latin-1")


def ensure_ticket_qr_png(ticket: QueueTicket) -> str:
    """Create (or reuse) a high-contrast QR PNG encoding the digital receipt URL for ticket lookup."""
    tid = str(getattr(ticket, "ticket_id", "") or "").strip()
    if not tid:
        return ""
    qr_path = os.path.join(QR_DIR, f"{tid}_qr.png")
    if os.path.isfile(qr_path) and os.path.getsize(qr_path) > 0:
        return qr_path
    try:
        import qrcode

        qr_target = getattr(ticket, "receipt_pdf_url", None) or f"http://localhost:3000/receipt?id={tid}"
        if "receipt" not in str(qr_target) or tid not in str(qr_target):
            qr_target = f"http://localhost:3000/receipt?id={tid}"
        img = qrcode.make(str(qr_target))
        img.save(qr_path)
        return qr_path
    except Exception:
        return ""


def _generate_pdf(ticket: QueueTicket, title: str, filepath: str):
    pdf = FPDF()
    pdf.add_page()

    # Header
    pdf.set_font("helvetica", "B", 16)
    heading = title if int(getattr(ticket, "receipt_version", 1) or 1) <= 1 else f"{title} (UPGRADED v{ticket.receipt_version})"
    pdf.cell(0, 10, _latin_safe(heading), align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("helvetica", "B", 12)
    pdf.cell(0, 8, "MediVERSE Hospital Desk & Kiosk", align="C", new_x="LMARGIN", new_y="NEXT")

    if getattr(ticket, "visit_verified", False):
        pdf.ln(3)
        pdf.set_fill_color(220, 252, 231)
        pdf.set_text_color(22, 101, 52)
        pdf.set_font("helvetica", "B", 11)
        ver_by = getattr(ticket, "verified_by", None) or getattr(ticket, "doctor_name", "Doctor")
        ver_at = getattr(ticket, "verified_at", None) or ""
        pdf.cell(0, 9, _latin_safe(f"DOCTOR VISIT VERIFIED - {ver_by} ({ver_at})"), align="C", fill=True, new_x="LMARGIN", new_y="NEXT")
        pdf.set_text_color(0, 0, 0)

    pdf.ln(6)

    qr_path = ensure_ticket_qr_png(ticket)
    start_y = pdf.get_y()
    if qr_path and os.path.isfile(qr_path):
        pdf.image(qr_path, x=150, y=start_y, w=45)
        pdf.set_xy(150, start_y + 46)
        pdf.set_font("helvetica", size=7)
        pdf.cell(45, 5, _latin_safe(f"QR: {ticket.ticket_id}"), align="C")
        pdf.set_xy(10, start_y)

    # Core Ticket Details
    pdf.set_font("helvetica", size=11)
    detail_lines = [
        f"Ticket ID: {ticket.ticket_id}",
        f"Token Number: {ticket.token_number}",
        f"Patient Name: {ticket.patient_name}",
    ]
    if getattr(ticket, "patient_phone", None):
        detail_lines.append(f"Phone: {ticket.patient_phone}")
    if getattr(ticket, "patient_age", None) is not None or getattr(ticket, "patient_gender", None):
        age_s = f"{ticket.patient_age} yrs" if getattr(ticket, "patient_age", None) is not None else "-"
        gen_s = str(getattr(ticket, "patient_gender", None) or "-")
        detail_lines.append(f"Age / Gender: {age_s} / {gen_s}")
    detail_lines.extend([
        f"Department: {ticket.department_name}",
        f"Doctor: {ticket.doctor_name}",
        f"Room: {ticket.room_number}",
        f"Visit Status: {ticket.status}",
    ])
    for line in detail_lines:
        pdf.cell(135, 8, _latin_safe(line), new_x="LMARGIN", new_y="NEXT")

    if pdf.get_y() < start_y + 52 and qr_path:
        pdf.set_y(start_y + 52)
    pdf.set_x(pdf.l_margin)

    if ticket.combos_selected:
        pdf.cell(0, 8, _latin_safe(f"Packages: {', '.join(ticket.combos_selected)}"), new_x="LMARGIN", new_y="NEXT")

    # Itemized Billing Summary (when upgraded or base fee recorded)
    extra_items = getattr(ticket, "extra_items", None) or []
    base_fee = getattr(ticket, "base_fee", None)
    if extra_items or (base_fee is not None and abs(float(base_fee) - float(ticket.total_fee)) > 0.01):
        pdf.ln(4)
        pdf.set_x(pdf.l_margin)
        pdf.set_font("helvetica", "B", 11)
        pdf.cell(0, 8, "ITEMIZED CHARGES", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("helvetica", size=10)
        if base_fee is not None:
            pdf.cell(0, 7, _latin_safe(f"  - Base Consultation & Registration: Rs. {float(base_fee):.2f}"), new_x="LMARGIN", new_y="NEXT")
        for item in extra_items:
            if isinstance(item, dict):
                lbl = item.get("label") or item.get("name") or "Doctor Charge"
                amt = float(item.get("amount") or 0.0)
                pdf.cell(0, 7, _latin_safe(f"  - {lbl}: Rs. {amt:.2f}"), new_x="LMARGIN", new_y="NEXT")

    pdf.set_x(pdf.l_margin)
    pdf.set_font("helvetica", "B", 12)
    pdf.cell(0, 10, _latin_safe(f"Total Bill Amount: Rs. {float(ticket.total_fee):.2f}"), new_x="LMARGIN", new_y="NEXT")

    # Clinical Upgrade Details
    diag = getattr(ticket, "diagnosis", None) or ""
    rx = getattr(ticket, "prescription", None) or ""
    notes = getattr(ticket, "doctor_notes", None) or ""
    if diag or rx or notes:
        pdf.ln(4)
        pdf.set_x(pdf.l_margin)
        pdf.set_font("helvetica", "B", 11)
        pdf.cell(0, 8, "DOCTOR CLINICAL NOTES & PRESCRIPTION", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("helvetica", size=10)
        for line_txt in (
            f"Diagnosis: {diag}" if diag else "",
            f"Prescription / Rx: {rx}" if rx else "",
            f"Advice & Follow-Up: {notes}" if notes else "",
        ):
            if line_txt:
                pdf.set_x(pdf.l_margin)
                pdf.multi_cell(pdf.epw, 6, _latin_safe(line_txt), new_x="LMARGIN", new_y="NEXT")

    pdf.ln(6)
    pdf.set_font("helvetica", "I", 9)
    pdf.cell(0, 7, _latin_safe(f"Created at: {ticket.created_at}"), new_x="LMARGIN", new_y="NEXT")
    if getattr(ticket, "upgraded_at", None):
        pdf.cell(0, 7, _latin_safe(f"Upgraded at: {ticket.upgraded_at}"), new_x="LMARGIN", new_y="NEXT")

    pdf.output(filepath)


def generate_receipts(ticket: QueueTicket) -> tuple[str, str]:
    """Generates two receipts and returns their filepaths: (user_path, our_path)"""
    validate_patient_identity(ticket.patient_name, ticket.patient_phone or "")
    user_path = os.path.join(USER_DIR, f"{ticket.ticket_id}_user.pdf")
    our_path = os.path.join(OUR_DIR, f"{ticket.ticket_id}_our.pdf")

    _generate_pdf(ticket, "Patient Receipt", user_path)
    _generate_pdf(ticket, "Hospital Payment Copy", our_path)

    return user_path, our_path


def ensure_user_receipt_pdf(ticket: object) -> tuple[str, str]:
    """
    Ensure `data/receipts_user/{ticket_id}_user.pdf` exists and is non-empty.
    Accepts QueueTicket, SQLAlchemy TicketModel, or dict.
    Returns `(pdf_path, suggested_filename)` or `("", "")` on failure.
    """
    from app.core.database import SessionLocal, TicketModel

    if isinstance(ticket, dict):
        tid = str(ticket.get("ticket_id") or "").strip()
        token = str(ticket.get("token_number") or "").strip()
    else:
        tid = str(getattr(ticket, "ticket_id", "") or "").strip()
        token = str(getattr(ticket, "token_number", "") or "").strip()

    if not tid:
        return "", ""

    user_path = os.path.join(USER_DIR, f"{tid}_user.pdf")
    safe_token = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in (token or tid))
    filename = f"MediVERSE_Receipt_{safe_token}.pdf"

    if os.path.isfile(user_path) and os.path.getsize(user_path) > 0:
        return user_path, filename

    t_schema: QueueTicket | None = None
    if isinstance(ticket, QueueTicket):
        t_schema = ticket
    else:
        try:
            from app.services.queue_service import queue_service
            t_schema = queue_service.get_ticket(tid)
        except Exception:
            t_schema = None

        if t_schema is None and isinstance(ticket, dict):
            try:
                t_schema = QueueTicket(**{
                    "ticket_id": tid,
                    "token_number": token or tid,
                    "department_id": str(ticket.get("department_id") or "dep_gen"),
                    "department_name": str(ticket.get("department_name") or "General Medicine"),
                    "doctor_id": ticket.get("doctor_id"),
                    "doctor_name": str(ticket.get("doctor_name") or "Duty Specialist"),
                    "room_number": str(ticket.get("room_number") or "Desk A"),
                    "patient_name": str(ticket.get("patient_name") or "Patient"),
                    "patient_phone": ticket.get("patient_phone"),
                    "patient_age": ticket.get("patient_age"),
                    "patient_gender": ticket.get("patient_gender"),
                    "session_id": ticket.get("session_id"),
                    "attached_docs": ticket.get("attached_docs") or [],
                    "status": str(ticket.get("status") or "WAITING"),
                    "priority_level": str(ticket.get("priority_level") or "STANDARD"),
                    "triage_score": int(ticket.get("triage_score") or 1),
                    "combos_selected": ticket.get("combos_selected") or [],
                    "total_fee": float(ticket.get("total_fee") or 0.0),
                    "created_at": str(ticket.get("created_at") or ""),
                    "estimated_call_time": str(ticket.get("estimated_call_time") or "~5-10 mins"),
                    "receipt_pdf_url": ticket.get("receipt_pdf_url"),
                })
            except Exception:
                t_schema = None

    if t_schema is None:
        return "", ""

    try:
        generated_path, _ = generate_receipts(t_schema)
        if generated_path and os.path.isfile(generated_path) and os.path.getsize(generated_path) > 0:
            return generated_path, filename
    except Exception:
        pass
    return "", ""
