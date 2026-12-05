"""
tgbot/formatter.py
==================
Converters, message chunking, and interactive Telegram Inline/Reply Keyboards
matched directly to MediVERSE's guided intake states.
"""

from __future__ import annotations

import html
import re
from typing import Any, Dict, List, Optional


def markdown_to_telegram_html(text: str) -> str:
    """
    Safely escape HTML entities and convert `**bold**` / `` `code` `` markdown
    used by MediVERSE scripts into valid Telegram Bot API HTML.
    """
    raw = (text or "").strip()
    if not raw:
        return ""

    # Replace inline links [label](https://...) safely before escaping
    links: List[str] = []

    def _hold_link(match: re.Match) -> str:
        label = html.escape(match.group(1))
        url = match.group(2).strip()
        if url.startswith(("https://", "http://")):
            links.append(f'<a href="{html.escape(url, quote=True)}">{label}</a>')
            return f"@@TGLINK{len(links) - 1}@@"
        return label

    staged = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", _hold_link, raw)
    escaped = html.escape(staged)

    # Convert **bold** -> <b>bold</b> and `code` -> <code>code</code>
    escaped = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped, flags=re.DOTALL)
    escaped = re.sub(r"`([^`]+)`", r"<code>\1</code>", escaped)

    for idx, anchor in enumerate(links):
        escaped = escaped.replace(f"@@TGLINK{idx}@@", anchor)

    return escaped


def split_telegram_text(text: str, limit: int = 3800) -> List[str]:
    """Split long replies neatly along paragraph/line boundaries under Telegram's 4096-char limit."""
    cleaned = (text or "").strip()
    if not cleaned:
        return [""]
    if len(cleaned) <= limit:
        return [cleaned]

    chunks: List[str] = []
    remaining = cleaned
    while len(remaining) > limit:
        cut = remaining.rfind("\n\n", 0, limit)
        if cut < limit // 2:
            cut = remaining.rfind("\n", 0, limit)
        if cut < limit // 2:
            cut = remaining.rfind(" ", 0, limit)
        if cut <= 0:
            cut = limit
        chunks.append(remaining[:cut].strip())
        remaining = remaining[cut:].strip()
    if remaining:
        chunks.append(remaining)
    return chunks


def _format_fee(fee: Any) -> str:
    try:
        val = float(str(fee).replace(",", "").strip())
        return str(int(val)) if val.is_integer() else f"{val:.2f}"
    except Exception:
        return str(fee or "0").strip()


def build_reply_markup(
    *,
    intake_stage: Optional[str] = None,
    action: Optional[str] = None,
    action_data: Optional[Dict[str, Any]] = None,
    quick_replies: Optional[List[Dict[str, Any]]] = None,
    public_url: str = "",
    lang: str = "en",
) -> Optional[Dict[str, Any]]:
    """
    Build Telegram Inline/Reply keyboards matching the active MediVERSE intake step & `quick_replies`.
    Note: Telegram rejects non-HTTPS URLs inside InlineKeyboardButton.url, so URL buttons
    are attached only when `public_url` starts with `https://`.
    """
    stage = (intake_stage or "").upper()
    act = (action or "").upper()
    base_https = (public_url or "").strip().rstrip("/")
    has_https_origin = base_https.startswith("https://")

    hi = str(lang or "").lower().startswith("hi")
    if stage == "ASK_PHONE":
        nav_row: List[Dict[str, str]] = []
        if isinstance(quick_replies, list):
            for qr in quick_replies:
                if isinstance(qr, dict):
                    lbl = str(qr.get("label") or qr.get("value") or "").strip()
                    if lbl:
                        nav_row.append({"text": lbl[:32]})
        if not nav_row:
            nav_row = [{"text": "मुख्य मेनू" if hi else "Main Menu"}]
        return {
            "keyboard": [
                [{"text": "मेरा फ़ोन नंबर साझा करें" if hi else "Share My Phone Number", "request_contact": True}],
                nav_row[:2],
            ],
            "resize_keyboard": True,
            "one_time_keyboard": True,
        }

    if stage == "CHOOSE_DOCTOR" or act == "SHOW_DOCTORS_LIST":
        roster = action_data if isinstance(action_data, dict) else {}
        selectable = list((roster.get("available") or [])[:8]) + list((roster.get("busy") or [])[:8])
        rows: List[List[Dict[str, str]]] = []
        for pos, doc in enumerate(selectable, start=1):
            idx = doc.get("option_index") or pos
            room_short = str(doc.get("room_number") or "").strip()
            room_bit = f"{room_short} · " if room_short else ""
            label = f"{idx}. {doc.get('name', 'Doctor')} ({room_bit}Rs.{_format_fee(doc.get('fee'))})"
            rows.append([{"text": label[:52], "callback_data": f"intake:pick:{idx}"}])
        if stage == "CHECK_DOCTORS_AI":
            rows.append([
                {"text": "अपॉइंटमेंट बुक करें" if hi else "Book Appointment", "callback_data": "intake:val:1"},
                {"text": "मौजूदा स्टेटस देखें" if hi else "See Existing Status", "callback_data": "intake:val:2"},
            ])
        nav_btns: List[Dict[str, str]] = []
        if isinstance(quick_replies, list):
            for qr in quick_replies:
                if isinstance(qr, dict):
                    val = str(qr.get("value") or "").strip()
                    lbl = str(qr.get("label") or val).strip()
                    if val and lbl and not val.startswith("__UPLOAD_"):
                        nav_btns.append({"text": lbl[:36], "callback_data": f"intake:val:{val}"[:64]})
        if not nav_btns:
            nav_btns = [{"text": "Main Menu", "callback_data": "cmd:menu"}]
        rows.append(nav_btns[:2])
        return {"inline_keyboard": rows}

    if stage == "COMPLETED" or act == "BOOK_TICKET":
        tid = str((action_data or {}).get("ticket_id") or "").strip() if isinstance(action_data, dict) else ""
        rows = [
            [
                {"text": "Send PDF Receipt", "callback_data": "cmd:pdf"},
                {"text": "Check Queue Status", "callback_data": "cmd:status"},
            ],
            *(
                [[{"text": "Cancel Appointment", "callback_data": f"cmd:cancel:{tid}"[:64]}]]
                if tid
                else []
            ),
            [
                {"text": "Main Menu", "callback_data": "cmd:menu"},
                {"text": "New Registration", "callback_data": "intake:restart"},
            ],
        ]
        if has_https_origin and tid:
            rows.insert(0, [{"text": "Open Digital Receipt", "url": f"{base_https}/receipt?id={tid}"}])
        return {"inline_keyboard": rows}

    if isinstance(quick_replies, list) and quick_replies:
        visible_buttons: List[Dict[str, str]] = []
        for qr in quick_replies:
            if not isinstance(qr, dict):
                continue
            val = str(qr.get("value") or "").strip()
            lbl = str(qr.get("label") or val).strip()
            if not val or not lbl or val.startswith("__UPLOAD_"):
                continue
            visible_buttons.append({"text": lbl[:48], "callback_data": f"intake:val:{val}"[:64]})

        if visible_buttons:
            if stage == "ASK_GENDER":
                gender_btns = [b for b in visible_buttons if b["callback_data"] in ("intake:val:Male", "intake:val:Female", "intake:val:Other")]
                other_btns = [b for b in visible_buttons if b not in gender_btns]
                rows = []
                if gender_btns:
                    rows.append(gender_btns)
                if other_btns:
                    rows.append(other_btns[:2])
                return {"inline_keyboard": rows}

            rows = []
            buf: List[Dict[str, str]] = []
            for btn in visible_buttons:
                lbl_len = len(btn["text"])
                # Wide CTAs get their own full-width row so labels never truncate on mobile
                if stage in ("MAIN_MENU", "REVIEW_DETAILS", "CONFIRM_REGISTRATION", "CANCEL_CONFIRM", "QWEN_SYMPTOM_REVIEW", "STATUS_ACTIVE") or lbl_len > 18:
                    if buf:
                        rows.append(buf)
                        buf = []
                    rows.append([btn])
                    continue
                if buf and len(buf[0]["text"]) + lbl_len > 28:
                    rows.append(buf)
                    buf = [btn]
                else:
                    buf.append(btn)
                    if len(buf) >= 2:
                        rows.append(buf)
                        buf = []
            if buf:
                rows.append(buf)
            return {"inline_keyboard": rows}

    if stage == "ASK_GENDER":
        return {
            "inline_keyboard": [
                [
                    {"text": "Male", "callback_data": "intake:gender:Male"},
                    {"text": "Female", "callback_data": "intake:gender:Female"},
                    {"text": "Other", "callback_data": "intake:gender:Other"},
                ],
                [{"text": "Main Menu", "callback_data": "cmd:menu"}],
            ]
        }

    return None


def format_departments_message(departments: List[dict]) -> str:
    if not departments:
        return "No hospital departments are currently listed."
    lines = ["**MediVERSE Hospital Departments**", ""]
    for idx, d in enumerate(departments, start=1):
        name = d.get("name") or d.get("id") or "Department"
        code = d.get("code") or ""
        desc = (d.get("description") or "").strip()
        head = f"{idx}. **{name}**" + (f" (`{code}`)" if code else "")
        lines.append(f"{head}\n   {desc}" if desc else head)
    lines.append("\nSend /register or tell me your symptoms to check in.")
    return "\n".join(lines)


def format_ticket_status_message(ticket: Any, reg_number: str = "") -> str:
    if ticket is None:
        return "No ticket matched that number. Send `/status <TOKEN>` (for example `/status CARD-101`) or `/register` to book a new visit."

    getter = (lambda k, d="": ticket.get(k, d)) if isinstance(ticket, dict) else (lambda k, d="": getattr(ticket, k, d))
    promo = str(getter("promotion_note", "") or "")
    resolved_reg = reg_number or (promo.split("REG#", 1)[1].strip()[:4] if "REG#" in promo else "")
    lines = [
        "**MediVERSE Queue Ticket Status**",
        f"Token: **{getter('token_number', 'N/A')}**",
        f"Patient: **{getter('patient_name', 'Patient')}**",
        f"Status: **{getter('status', 'WAITING')}**",
        f"Department: {getter('department_name', 'General Medicine')}",
        f"Doctor: {getter('doctor_name', 'Assigned Doctor')}",
        f"Room: {getter('room_number', 'TBA')}",
        f"Total Bill: **Rs. {_format_fee(getter('total_fee', 0))}**",
        f"Est. Call Time: {getter('estimated_call_time', 'Soon')}",
    ]
    if resolved_reg:
        lines.insert(2, f"Registration Ref: **#{resolved_reg}**")
    return "\n".join(lines)
