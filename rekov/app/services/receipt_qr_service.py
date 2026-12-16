"""
rekov/app/services/receipt_qr_service.py
=========================================
Receipt QR code decoder (supports both PDF receipts via PyMuPDF and PNG/JPG screenshots
via OpenCV QRCodeDetector) + Live Ticket/Queue lookup + Qwen status & doctors helpers.
"""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

from app.schemas.kiosk_schemas import QueueTicket
from app.services.ai_voice.llm_brain import clean_doctor_name, clean_room_label, generate_llm_reply


def _decode_qr_from_bgr(img_bgr: Any) -> Optional[str]:
    """Run OpenCV QRCodeDetector across raw, grayscale, upscaled, and thresholded variants."""
    if img_bgr is None:
        return None
    try:
        import cv2
    except Exception:
        return None

    detector = cv2.QRCodeDetector()

    def _try_mat(mat: Any) -> Optional[str]:
        try:
            data, _, _ = detector.detectAndDecode(mat)
            if data and str(data).strip():
                return str(data).strip()
        except Exception:
            pass
        return None

    res = _try_mat(img_bgr)
    if res:
        return res

    try:
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY) if len(img_bgr.shape) == 3 else img_bgr
    except Exception:
        gray = img_bgr

    for scale in (1.0, 2.0):
        mat = gray if scale == 1.0 else cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        res = _try_mat(mat)
        if res:
            return res
        try:
            _, bw = cv2.threshold(mat, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
            res = _try_mat(bw)
            if res:
                return res
        except Exception:
            pass
    return None


def _decode_qr_from_image_bytes(image_bytes: bytes) -> Optional[str]:
    try:
        import cv2
        import numpy as np

        arr = np.frombuffer(image_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        return _decode_qr_from_bgr(img)
    except Exception:
        return None


def decode_qr_payload_from_bytes(
    file_bytes: bytes,
    filename: str = "",
    content_type: str = "",
) -> Tuple[Optional[str], str]:
    """
    Decode QR payload or fallback ticket/token string from uploaded PDF or image receipt.
    Returns `(decoded_lookup_key, method_used)`.
    """
    if not file_bytes:
        return None, "empty"

    fname_l = (filename or "").lower()
    ctype_l = (content_type or "").lower()
    is_pdf = fname_l.endswith(".pdf") or "pdf" in ctype_l or file_bytes[:5] == b"%PDF-"

    if is_pdf:
        try:
            import pymupdf  # PyMuPDF

            doc = pymupdf.open(stream=file_bytes, filetype="pdf")
            extracted_texts: List[str] = []
            for page_idx in range(min(3, len(doc))):
                page = doc[page_idx]
                for zoom in (2.5, 3.5):
                    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
                    png_bytes = pix.tobytes("png")
                    qr_raw = _decode_qr_from_image_bytes(png_bytes)
                    if qr_raw:
                        return qr_raw, "pdf_qr"
                try:
                    extracted_texts.append(page.get_text("text") or "")
                except Exception:
                    pass
            joined = "\n".join(extracted_texts)
            if joined.strip():
                key = extract_lookup_key_from_text(joined)
                if key:
                    return key, "pdf_text_fallback"
        except Exception as exc:
            print(f"[ReceiptQR] PDF decode error: {exc}")
        return None, "pdf_no_qr"

    qr_raw = _decode_qr_from_image_bytes(file_bytes)
    if qr_raw:
        return qr_raw, "image_qr"
    return None, "image_no_qr"


def extract_lookup_key_from_text(raw: str) -> Optional[str]:
    """Extract ticket_id, token_number, REG#, or receipt query param from QR payload or text."""
    txt = (raw or "").strip()
    if not txt:
        return None

    # URL like http://localhost:3000/receipt?id=tck-abcd1234
    if "://" in txt or "id=" in txt:
        try:
            parsed = urlparse(txt if "://" in txt else f"http://local/{txt.lstrip('/')}")
            qs = parse_qs(parsed.query)
            for k in ("id", "ticket_id", "token", "ticket"):
                vals = qs.get(k)
                if vals and vals[0].strip():
                    return vals[0].strip()
        except Exception:
            pass

    # JSON QR payload
    if txt.startswith("{") and txt.endswith("}"):
        try:
            obj = json.loads(txt)
            if isinstance(obj, dict):
                for k in ("ticket_id", "id", "token_number", "token", "phone"):
                    if obj.get(k):
                        return str(obj[k]).strip()
        except Exception:
            pass

    m_tid = re.search(r"\b(tck-[A-Za-z0-9-]{4,16})(?=[^A-Za-z0-9-]|$)", txt, re.IGNORECASE)
    if m_tid:
        return m_tid.group(1)

    m_tok = re.search(r"\b([A-Z]{2,6}-\d{2,5})\b", txt)
    if m_tok:
        return m_tok.group(1)

    m_reg = re.search(r"\bREG#([A-Za-z0-9]{4,10})\b", txt, re.IGNORECASE)
    if m_reg:
        return m_reg.group(1)

    m_ph = re.search(r"(?<!\d)(\d{10})(?!\d)", txt)
    if m_ph:
        return m_ph.group(1)

    if len(txt) <= 48 and "\n" not in txt:
        return txt
    return None


def lookup_ticket_and_queue_info(
    raw_query: str = "",
    *,
    session_last_ticket_id: Optional[str] = None,
    fallback_phone: Optional[str] = None,
) -> Tuple[Optional[QueueTicket], Dict[str, Any]]:
    """
    Resolve a live QueueTicket (from QR payload, Ticket ID, Token, Reg#, or Phone)
    and inspect live queue position relative to `now_calling` and `waiting_queue`.
    """
    from app.services.queue_service import queue_service

    candidate = extract_lookup_key_from_text(raw_query) or (raw_query or "").strip()
    ticket: Optional[QueueTicket] = None

    for key in [candidate, session_last_ticket_id, fallback_phone]:
        clean_k = str(key or "").strip()
        if clean_k:
            ticket = queue_service.get_ticket(clean_k)
            if ticket:
                break

    if not ticket:
        return None, {}

    board = queue_service.get_queue_board()
    waiting_pos: Optional[int] = None
    ahead_count = 0
    for idx, wt in enumerate(board.waiting_queue, start=1):
        if wt.ticket_id == ticket.ticket_id:
            waiting_pos = idx
            ahead_count = idx - 1 + (1 if board.now_calling else 0)
            break

    now_call_tok = board.now_calling.token_number if board.now_calling else None
    return ticket, {
        "waiting_position": waiting_pos,
        "ahead_count": ahead_count,
        "waiting_total": len(board.waiting_queue),
        "now_calling_token": now_call_tok,
        "completed_today": board.completed_today,
    }


def _format_fee(val: Any) -> str:
    try:
        num = float(val or 0.0)
        return str(int(num)) if num.is_integer() else f"{num:.2f}"
    except Exception:
        return str(val or "0")


def answer_status_with_qwen(
    *,
    ticket: QueueTicket,
    queue_info: Dict[str, Any],
    user_query: str = "",
    history: Optional[List[dict]] = None,
    lang: str = "en",
    hf_api_token: str = "",
    use_qwen: bool = True,
) -> Tuple[str, str]:
    """Use Qwen (with deterministic grounded summary header) to explain live ticket status."""
    doc_clean = clean_doctor_name(ticket.doctor_name)
    room_clean = clean_room_label(ticket.room_number)
    fee_disp = _format_fee(ticket.total_fee)
    status = str(ticket.status or "WAITING").upper()
    pos = queue_info.get("waiting_position")
    ahead = queue_info.get("ahead_count")
    now_tok = queue_info.get("now_calling_token")

    if status == "NOW_CALLING":
        pos_line = f"Status: **NOW CALLING** (Call {ticket.call_attempts or 1}/{ticket.max_calls}) — Please proceed to **{room_clean}** right away!"
    elif status == "IN_CONSULTATION":
        pos_line = f"Status: **IN CONSULTATION** inside **{room_clean}**."
    elif status == "COMPLETED":
        pos_line = "Status: **COMPLETED** — Consultation finished."
    elif status == "SKIPPED":
        pos_line = "Status: **SKIPPED (No-Show)** — Please speak with the desk if you have arrived."
    elif status == "REJECTED":
        pos_line = "Status: **REJECTED (No Reply)** — Auto-rejected after 50 unanswered calls. Please book a new token."
    else:
        pos_detail = f" | Queue Pos: **#{pos}** ({ahead} ahead)" if pos else ""
        now_note = f" | Now Calling: **{now_tok}**" if now_tok else ""
        pos_line = f"Status: **WAITING**{pos_detail}{now_note} | Est. Wait: **{ticket.estimated_call_time}**"

    header = (
        f"**Ticket Status Found**\n"
        f"• Token: **{ticket.token_number}** (`{ticket.ticket_id}`)\n"
        f"• Patient: **{ticket.patient_name}**\n"
        f"• Doctor: **{doc_clean}** ({ticket.department_name})\n"
        f"• Room: **{room_clean}** | Bill: **Rs. {fee_disp}**\n"
        f"• {pos_line}"
    )

    safe_facts = (
        f"LIVE TICKET STATUS:\n"
        f"- Token: {ticket.token_number}\n"
        f"- Department: {ticket.department_name}\n"
        f"- Doctor: {doc_clean}\n"
        f"- Room: {room_clean}\n"
        f"- Current Status: {status}\n"
        f"- Queue Position: {pos if pos else 'N/A'} (Patients ahead: {ahead if ahead is not None else 0})\n"
        f"- Currently Calling Token: {now_tok or 'None'}\n"
        f"- Estimated Wait: {ticket.estimated_call_time}\n"
        f"- Bill Total: Rs. {fee_disp}\n"
    )
    lang_rule = "Reply warmly in concise Hindi/Hinglish (2 sentences)." if lang in ("hi", "hinglish") else "Reply warmly in concise English (2 sentences)."
    sys_prompt = (
        f"You are REKOV Hospital Status Assistant powered by Qwen.\n"
        f"Help the patient understand ONLY their verified live ticket facts below and tell them what to do next.\n"
        f"Never invent numbers or medical prescriptions.\n{lang_rule}\n\n{safe_facts}"
    )
    clean_uq = re.sub(r"\b(?:status|check|track|my|ticket|token|reg#?|[A-Z]{2,5}-\d{2,5}|tck-[a-f0-9]+|\d{4,10})\b", "", user_query or "", flags=re.IGNORECASE).strip(" :#-?.")
    qwen_txt, backend = (None, "status:deterministic")
    if use_qwen and len(clean_uq) >= 6:
        qwen_txt, backend = generate_llm_reply(
            system_prompt=sys_prompt,
            history=history or [],
            user_message=user_query or f"Explain status and next steps for token {ticket.token_number}",
            hf_token=hf_api_token or "",
            max_new_tokens=56,
            max_history=4,
            force_qwen=True,
            extra_pii_names=[ticket.patient_name],
        )
    if qwen_txt and len(qwen_txt.strip()) >= 8:
        return f"{header}\n\n{qwen_txt.strip()}", f"qwen-status:{backend}"

    if status == "NOW_CALLING":
        fallback = f"Your turn has arrived! Please head straight to {room_clean} for {doc_clean}."
    elif status == "WAITING":
        fallback = f"Please stay near {room_clean}. We will send you a message as soon as your token {ticket.token_number} is called."
    else:
        fallback = f"Your ticket {ticket.token_number} for {doc_clean} is currently {status}."
    return f"{header}\n\n{fallback}", "status:deterministic"


def answer_doctors_with_qwen(
    *,
    user_query: str,
    depts: List[dict],
    docs: List[dict],
    history: Optional[List[dict]] = None,
    lang: str = "en",
    hf_api_token: str = "",
    use_qwen: bool = True,
) -> Tuple[str, Dict[str, Any], str]:
    """Use Qwen + live SQLite/CSV catalog to help patients inspect doctors, fees, wait times, and specialties."""
    from app.services.ai_voice.intake_flow import _format_roster_reply, build_doctor_roster
    from app.services.ai_voice.medical_classifier import classify as medical_classify

    cls = medical_classify(user_query or "")
    focus_dept_id = None
    lower_q = (user_query or "").lower()
    for d in depts:
        dname = str(d.get("name") or "").lower()
        dcode = str(d.get("code") or "").lower()
        if dname and dname in lower_q or (dcode and re.search(rf"\b{re.escape(dcode)}\b", lower_q)):
            focus_dept_id = d.get("id")
            break
    if not focus_dept_id and cls.get("matched_terms") and cls.get("dept_id"):
        focus_dept_id = cls["dept_id"]

    show_all = focus_dept_id is None
    roster = build_doctor_roster(depts, docs, focus_dept_id=focus_dept_id, show_all=show_all)

    selectable = (roster.get("available") or []) + (roster.get("busy") or [])
    off_duty = roster.get("unavailable") or []
    doc_lines: List[str] = []
    for d in selectable[:18]:
        st_lbl = "Available now" if d.get("availability_status") == "AVAILABLE" else f"Busy ({d.get('active_queue', 0)} waiting)"
        doc_lines.append(
            f"- {d.get('name')} | Dept: {d.get('department_name')} | Specialty: {d.get('specialty')} | "
            f"Room: {d.get('room_number')} | Fee: Rs. {d.get('fee_display')} | Wait: ~{d.get('wait_minutes')} min | Status: {st_lbl}"
        )
    if off_duty:
        for d in off_duty[:6]:
            doc_lines.append(
                f"- {d.get('name')} | Dept: {d.get('department_name')} | Off-Duty ({d.get('shift') or 'Unavailable'})"
            )

    from app.services.ai_voice.db_qa_engine import answer_public_db_question, compute_catalog_aggregates
    from app.services.queue_service import queue_service

    live_combos = [c.model_dump() if hasattr(c, "model_dump") else vars(c) for c in getattr(queue_service, "health_combos", {}).values()]
    live_tickets = queue_service.get_all_tickets() if hasattr(queue_service, "get_all_tickets") else []
    det_fact = answer_public_db_question(
        user_query, depts, docs, live_combos, queue_tickets=live_tickets, lang=lang
    )
    agg_hint = compute_catalog_aggregates(depts, docs, live_combos, matched_dept_id=focus_dept_id)

    lang_rule = "Respond concisely in warm Hindi/Hinglish (2-4 sentences)." if lang in ("hi", "hinglish") else "Respond concisely in warm English (2-4 sentences)."
    sys_prompt = (
        f"You are REKOV Hospital Doctor Directory Assistant powered by Qwen.\n"
        f"Answer the user's question accurately using ONLY the live hospital doctor & catalog facts below.\n"
        f"Recommend matching available doctors with their room, fee, and wait time. Never invent doctors.\n"
        f"Verified Summary: {agg_hint}\n"
        + (f"Direct DB Fact: {det_fact}\n" if det_fact else "")
        + f"{lang_rule}\n\nLIVE DOCTORS:\n" + "\n".join(doc_lines)
    )
    bare_doctor_queries = {
        "", "3", "option 3", "doctor", "doctors", "check doctor", "check doctors",
        "show doctors", "show all doctors", "available doctors", "list doctors",
        "list our available hospital doctors, specialties, rooms, fees, and wait times.",
    }
    qwen_txt, backend = (None, "doctors:deterministic")
    if use_qwen and lower_q.strip() not in bare_doctor_queries:
        qwen_txt, backend = generate_llm_reply(
            system_prompt=sys_prompt,
            history=history or [],
            user_message=user_query or "Show available doctors and help me pick the right specialist.",
            hf_token=hf_api_token or "",
            max_new_tokens=150,
            max_history=4,
            force_qwen=True,
        )

    if qwen_txt and len(qwen_txt.strip()) >= 10:
        list_header = qwen_txt.strip()
        backend = f"qwen-doctors:{backend}"
    elif det_fact:
        list_header = det_fact
        backend = "db-rag:deterministic"
    else:
        list_header = (
            "यहाँ हमारे लाइव डॉक्टर और परामर्श विवरण हैं:"
            if lang in ("hi", "hinglish")
            else "Here are our live doctors and consultation details:"
        )
        backend = "doctors:deterministic"
    full_reply = _format_roster_reply(roster, list_header)
    return full_reply, roster, backend
