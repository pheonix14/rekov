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

    if stage == "CHOOSE_DOCTOR" or act == "SHOW_DOCTORS_LIST":
        roster = action_data if isinstance(action_data, dict) else {}
        selectable = (roster.get("available") or []) + (roster.get("busy") or [])
        rows: List[List[Dict[str, str]]] = []
        row_buf: List[Dict[str, str]] = []
        for doc in selectable[:12]:
            idx = doc.get("option_index") or (len(rows) * 2 + len(row_buf) + 1)
            label = f"{idx}. {doc.get('name', 'Doctor')} (Rs.{_format_fee(doc.get('fee'))})"
            row_buf.append({"text": label[:36], "callback_data": f"intake:pick:{idx}"})
            if len(row_buf) == 2:
                rows.append(row_buf)
                row_buf = []
        if row_buf:
            rows.append(row_buf)
        if stage == "CHECK_DOCTORS_AI":
            rows.append([
                {"text": "Book Appointment", "callback_data": "intake:val:1"},
                {"text": "See Existing Status", "callback_data": "intake:val:2"},
            ])
        rows.append([{"text": "Main Menu", "callback_data": "cmd:menu"}])
        return {"inline_keyboard": rows}

    if stage == "COMPLETED" or act == "BOOK_TICKET":
        rows = [
            [
                {"text": "Send PDF Receipt", "callback_data": "cmd:pdf"},
                {"text": "Check Queue Status", "callback_data": "cmd:status"},
            ],
            [
                {"text": "Main Menu", "callback_data": "cmd:menu"},
                {"text": "New Registration", "callback_data": "intake:restart"},
            ],
        ]
        if has_https_origin and isinstance(action_data, dict) and action_data.get("ticket_id"):
            rows.insert(0, [{"text": "Open Digital Receipt", "url": f"{base_https}/receipt?id={action_data['ticket_id']}"}])
        return {"inline_keyboard": rows}

    if isinstance(quick_replies, list) and quick_replies:
        rows = []
        buf: List[Dict[str, str]] = []
        for qr in quick_replies:
            if not isinstance(qr, dict):
                continue
            val = str(qr.get("value") or "").strip()
            lbl = str(qr.get("label") or val).strip()
            if not val or not lbl or val.startswith("__UPLOAD_"):
                continue
            cb = f"intake:val:{val}"[:64]
            buf.append({"text": lbl[:40], "callback_data": cb})
            max_per_row = 3 if stage in ("ASK_GENDER", "MAIN_MENU") else 2
            if len(buf) >= max_per_row:
                rows.append(buf)
                buf = []
        if buf:
            rows.append(buf)
        if rows:
            return {"inline_keyboard": rows}

    if stage == "ASK_GENDER":
        return {
            "inline_keyboard": [
                [
                    {"text": "Male", "callback_data": "intake:gender:Male"},
                    {"text": "Female", "callback_data": "intake:gender:Female"},
                    {"text": "Other", "callback_data": "intake:gender:Other"},
                ]
            ]
        }

    if stage == "ASK_PHONE":
        return {
            "keyboard": [
                [{"text": "Share My Phone Number", "request_contact": True}],
            ],
            "resize_keyboard": True,
            "one_time_keyboard": True,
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
