"""
tgbot/storage.py
================
Persistent user registry, SQLite BotSession synchronization, document ingestion,
ticket lookup, and Telegram receipt QR / PDF package delivery with durable outbox.
"""

from __future__ import annotations

import datetime
import json
import mimetypes
import os
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from tgbot.client import TelegramBotClient
from tgbot.config import DATA_DIR, REKOV_DIR

USERS_FILE = DATA_DIR / "users.json"
DISPATCH_LOG = DATA_DIR / "dispatches.jsonl"
_USERS_LOCK = threading.Lock()
_OUTBOX_LOCK = threading.Lock()


def _normalize_tg_reg_id(raw: Optional[str] = None) -> str:
    if raw:
        cleaned = re.sub(r"[^A-Za-z0-9]", "", raw.upper())
        for prefix in ("REGTG", "REG", "TG"):
            if cleaned.startswith(prefix) and len(cleaned) > len(prefix):
                cleaned = cleaned[len(prefix):]
                break
        if cleaned:
            return f"TG-{cleaned[:8]}"
    return f"TG-{uuid.uuid4().hex[:6].upper()}"


def build_telegram_session_id(chat_id: str | int, reg_id: Optional[str] = None) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]", "", str(chat_id or "guest"))
    if reg_id:
        r_slug = re.sub(r"[^a-zA-Z0-9_-]", "", str(reg_id).lower().replace("-", ""))
        return f"tg_{slug or 'guest'}_{r_slug}"
    return f"tg_{slug or 'guest'}"


def get_or_create_active_telegram_session(
    chat_id: str | int,
    *,
    force_new: bool = False,
    start_param: Optional[str] = None,
    username: Optional[str] = None,
    telegram_name: Optional[str] = None,
) -> tuple[str, str, Dict[str, Any]]:
    """
    Return `(session_id, reg_id, profile)` for a Telegram user, minting a unique
    manageable Registration ID (`TG-XXXXXX`) on new registrations or `/start <param>`.
    """
    key = str(chat_id)
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with _USERS_LOCK:
        users = _read_users()
        curr = dict(users.get(key) or {"chat_id": key, "lang": "en"})
        existing_sid = str(curr.get("active_session_id") or curr.get("session_id") or "").strip()
        existing_reg = str(curr.get("reg_id") or "").strip()

        if force_new or not existing_sid or not existing_reg or start_param:
            reg_id = _normalize_tg_reg_id(start_param)
            sid = build_telegram_session_id(key, reg_id)
            curr["reg_id"] = reg_id
            curr["active_session_id"] = sid
            curr["session_id"] = sid
            curr["intake_stage"] = "ASK_NAME"
            regs = list(curr.get("registrations") or [])
            regs = [r for r in regs if isinstance(r, dict) and r.get("session_id") != sid]
            regs.append({
                "reg_id": reg_id,
                "session_id": sid,
                "started_at": now_str,
                "stage": "ASK_NAME",
            })
            curr["registrations"] = regs[-25:]
        else:
            reg_id = existing_reg
            sid = existing_sid

        if username is not None:
            curr["username"] = username
        if telegram_name is not None:
            curr["telegram_name"] = telegram_name
        curr["updated_at"] = now_str
        users[key] = curr
        _write_users(users)
        return sid, reg_id, dict(curr)


def _write_users(users: Dict[str, Dict[str, Any]]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(users, indent=2, ensure_ascii=False)
    tmp_path = USERS_FILE.with_name(f".{USERS_FILE.name}.tmp.{os.getpid()}.{threading.get_ident()}")
    tmp_path.write_text(payload, encoding="utf-8")
    os.replace(tmp_path, USERS_FILE)


def _read_users() -> Dict[str, Dict[str, Any]]:
    if not USERS_FILE.is_file():
        return {}
    try:
        data = json.loads(USERS_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def get_user_profile(chat_id: str | int) -> Dict[str, Any]:
    key = str(chat_id)
    with _USERS_LOCK:
        users = _read_users()
        return dict(users.get(key) or {"chat_id": key, "session_id": build_telegram_session_id(key), "lang": "en"})


def list_user_profiles() -> List[Dict[str, Any]]:
    with _USERS_LOCK:
        users = _read_users()
        items = list(users.values())
    items.sort(key=lambda u: str(u.get("updated_at") or ""), reverse=True)
    return items


def clear_ticket_from_telegram_user(chat_id: str | int, ticket_id: str = "") -> None:
    """Erase any cancelled ticket metadata from Telegram users.json so no stale reference remains."""
    key = str(chat_id)
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with _USERS_LOCK:
        users = _read_users()
        curr = users.get(key)
        if isinstance(curr, dict):
            for f in ("last_ticket_id", "last_token", "last_reg_number", "pdf_sent"):
                curr.pop(f, None)
            if isinstance(curr.get("registrations"), list) and ticket_id:
                curr["registrations"] = [
                    r for r in curr["registrations"]
                    if not (isinstance(r, dict) and r.get("ticket_id") == ticket_id)
                ]
            curr["intake_stage"] = "MAIN_MENU"
            curr["updated_at"] = now_str
            users[key] = curr
            _write_users(users)


def upsert_user_profile(chat_id: str | int, **fields: Any) -> Dict[str, Any]:
    key = str(chat_id)
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with _USERS_LOCK:
        users = _read_users()
        curr = dict(users.get(key) or {"chat_id": key, "session_id": build_telegram_session_id(key), "lang": "en"})
        for k, v in fields.items():
            if v is not None:
                curr[k] = v
        curr["updated_at"] = now_str
        users[key] = curr
        _write_users(users)
        return dict(curr)


def sync_bot_session_db(
    chat_id: str | int,
    *,
    session_id: Optional[str] = None,
    reg_id: Optional[str] = None,
    step: Optional[str] = None,
    name: Optional[str] = None,
    phone: Optional[str] = None,
    symptoms: Optional[str] = None,
    ticket_id: Optional[str] = None,
    token_number: Optional[str] = None,
    reg_number: Optional[str] = None,
    pdf_sent: Optional[bool] = None,
    extra: Optional[Dict[str, Any]] = None,
) -> None:
    """Keep SQLite `BotSession(platform='telegram')` in sync for kiosk & receptionist management."""
    try:
        from app.core.database import BotSession, SessionLocal
    except Exception:
        return

    db = SessionLocal()
    try:
        cid = str(chat_id)
        prof = get_user_profile(cid)
        target_sid = str(session_id or prof.get("active_session_id") or prof.get("session_id") or build_telegram_session_id(cid))
        resolved_reg_id = str(reg_id or prof.get("reg_id") or _normalize_tg_reg_id())

        rec = (
            db.query(BotSession)
            .filter(BotSession.platform == "telegram", BotSession.session_id == target_sid)
            .first()
        )
        if not rec and not session_id:
            rec = (
                db.query(BotSession)
                .filter(BotSession.platform == "telegram", BotSession.chat_id == cid)
                .order_by(BotSession.updated_at.desc())
                .first()
            )
        now = datetime.datetime.utcnow()
        if not rec:
            state: Dict[str, Any] = {
                "step": step or "start",
                "reg_id": resolved_reg_id,
                "session_id": target_sid,
            }
            rec = BotSession(
                session_id=target_sid,
                platform="telegram",
                chat_id=cid,
                state=json.dumps(state, ensure_ascii=False),
                created_at=now,
                updated_at=now,
            )
            db.add(rec)
        else:
            try:
                state = json.loads(rec.state or "{}")
            except Exception:
                state = {}

        state["reg_id"] = resolved_reg_id
        state["session_id"] = rec.session_id
        if step is not None:
            state["step"] = step
        if name:
            state["name"] = name
        if phone:
            state["phone"] = phone
        if symptoms:
            state["symptoms"] = symptoms
        if ticket_id:
            state["ticket_id"] = ticket_id
        if token_number:
            state["token_number"] = token_number
        if reg_number:
            state["reg_number"] = reg_number
        if pdf_sent is not None:
            state["pdf_sent"] = bool(pdf_sent)
        if extra:
            state.update(extra)

        rec.state = json.dumps(state, ensure_ascii=False)
        rec.updated_at = now
        db.commit()
        try:
            from app.services.session_sync import sync_bot_session_async
            sync_bot_session_async(
                session_id=rec.session_id,
                platform="telegram",
                chat_id=cid,
                state=state,
                created_at=rec.created_at,
                updated_at=now,
            )
        except Exception:
            pass
    except Exception:
        pass
    finally:
        try:
            db.close()
        except Exception:
            pass


def ingest_telegram_document(
    *,
    session_id: str,
    file_bytes: bytes,
    filename: str,
    mime_type: str = "",
    patient_name: Optional[str] = None,
    patient_phone: Optional[str] = None,
    department_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Run MediVERSE document scanner metadata extraction and persist the document into
    `rekov/data/patient_docs/{session_id}/`, SQLite `MobileSession`, and Supabase Storage.
    """
    from app.routers.mobile_session import persist_session_document

    scan_info: Dict[str, Any] = {}
    scan_summary: Optional[Dict[str, Any]] = None
    doc_type = "document"
    detected_type_label = "Document"
    resolved_mime = mime_type or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    try:
        from app.services.document_scanner import scan_document_bytes, build_compact_scan_summary

        scan_info = scan_document_bytes(
            file_bytes=file_bytes,
            filename=filename,
            content_type=resolved_mime,
        ) or {}
        if scan_info.get("category"):
            doc_type = str(scan_info["category"]).lower()
        if scan_info.get("document_type"):
            detected_type_label = str(scan_info["document_type"])
        scan_summary = build_compact_scan_summary(scan_info)
    except Exception:
        pass

    saved = persist_session_document(
        session_id=session_id,
        file_bytes=file_bytes,
        filename=filename,
        content_type=resolved_mime,
        doc_type=doc_type,
        patient_name=patient_name,
        patient_phone=patient_phone,
        department_id=department_id,
        scan_summary=scan_summary,
    )
    return {
        **saved,
        "document_type": detected_type_label,
        "scan": scan_info,
    }


def lookup_ticket_for_telegram(chat_id: str | int, query_text: str = "") -> Optional[Any]:
    """Resolve ticket by explicit token, 4-digit reg number, phone, or user's last ticket."""
    from app.core.database import SessionLocal, TicketModel
    from app.services.queue_service import queue_service

    lookup = (query_text or "").strip()
    if not lookup:
        prof = get_user_profile(chat_id)
        lookup = str(prof.get("last_ticket_id") or prof.get("last_token") or prof.get("phone") or "").strip()
    if not lookup:
        return None

    ticket = queue_service.get_ticket(lookup)
    if ticket:
        return ticket

    db = SessionLocal()
    try:
        row = (
            db.query(TicketModel)
            .filter(
                (TicketModel.promotion_note == f"REG#{lookup}")
                | (TicketModel.promotion_note.contains(lookup))
                | (TicketModel.patient_phone.endswith(lookup[-10:]) if len(lookup) >= 10 else False)
            )
            .order_by(TicketModel.created_at.desc())
            .first()
        )
        if row:
            return row
    except Exception:
        pass
    finally:
        try:
            db.close()
        except Exception:
            pass
    return None


def _read_outbox_entries() -> List[Dict[str, Any]]:
    if not DISPATCH_LOG.is_file():
        return []
    out: List[Dict[str, Any]] = []
    with _OUTBOX_LOCK:
        for line in DISPATCH_LOG.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except Exception:
                continue
    return out


def _append_outbox_entry(entry: Dict[str, Any]) -> None:
    with _OUTBOX_LOCK:
        with DISPATCH_LOG.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")


def _write_outbox_entries(entries: List[Dict[str, Any]]) -> None:
    with _OUTBOX_LOCK:
        DISPATCH_LOG.write_text(
            "\n".join(json.dumps(e, ensure_ascii=False) for e in entries) + ("\n" if entries else ""),
            encoding="utf-8",
        )


def _ensure_receipt_artifacts(ticket: Dict[str, Any]) -> Dict[str, str]:
    """Ensure real User PDF receipt + QR PNG exist on disk before Telegram dispatch."""
    tid = str(ticket.get("ticket_id") or "").strip()
    if not tid:
        return {"qr_path": "", "pdf_path": ""}

    qr_path = REKOV_DIR / "data" / "qr_codes" / f"{tid}_qr.png"
    pdf_path = REKOV_DIR / "data" / "receipts_user" / f"{tid}_user.pdf"
    card_path = REKOV_DIR / "data" / "receipts_user" / f"{tid}_card.png"

    try:
        from app.services.pdf_service import ensure_receipt_card_png, ensure_user_receipt_pdf
        ensured_pdf, _ = ensure_user_receipt_pdf(ticket)
        if ensured_pdf:
            pdf_path = Path(ensured_pdf)
        ensured_card, _ = ensure_receipt_card_png(ticket)
        if ensured_card:
            card_path = Path(ensured_card)
    except Exception:
        pass

    for _ in range(15):
        if card_path.is_file() and pdf_path.is_file() and pdf_path.stat().st_size > 0:
            break
        time.sleep(0.1)

    if not qr_path.is_file():
        try:
            import qrcode

            qr_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                from app.services.tunnel_service import get_public_origin
                pub_base = get_public_origin(fallback="http://localhost:3000")
            except Exception:
                pub_base = "http://localhost:3000"
            qr_target = ticket.get("receipt_pdf_url") or ticket.get("receipt_url") or f"{pub_base}/receipt/?id={tid}"
            if str(qr_target).startswith(("http://localhost", "http://127.0.0.1")) and pub_base.startswith("https://"):
                qr_target = f"{pub_base}/receipt/?id={tid}"
            qrcode.make(str(qr_target)).save(qr_path)
        except Exception:
            pass

    return {
        "qr_path": str(qr_path) if qr_path.is_file() else "",
        "card_path": str(card_path) if (card_path.is_file() and card_path.stat().st_size > 0) else "",
        "pdf_path": str(pdf_path) if (pdf_path.is_file() and pdf_path.stat().st_size > 0) else "",
    }


def _deliver_telegram_package(record: Dict[str, Any], client: Optional[TelegramBotClient] = None) -> Dict[str, Any]:
    tg = client or TelegramBotClient()
    chat_id = str(record.get("chat_id") or "").strip()
    if not chat_id:
        record["status"] = "NO_CHAT_ID"
        return record
    if not tg.is_configured:
        record["status"] = "BOT_OFFLINE_QUEUED"
        record["delivery_result"] = {"ok": False, "reason": "TELEGRAM_BOT_TOKEN not configured"}
        record["last_attempt_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        return record

    sent_results: List[Dict[str, Any]] = []
    card_path = str(record.get("card_path") or "")
    qr_path = str(record.get("qr_path") or "")
    pdf_path = str(record.get("pdf_path") or "")
    token = str(record.get("token_number") or record.get("ticket_id") or "")
    reg_no = str(record.get("reg_number") or "")

    photo_path = card_path if (card_path and Path(card_path).is_file()) else qr_path
    if photo_path and Path(photo_path).is_file():
        qr_caption = f"MediVERSE Check-In Receipt — Token **{token}**" + (f" | Reg **#{reg_no}**" if reg_no else "")
        sent_results.append({"type": "receipt_card", **tg.send_photo(chat_id, photo_path, caption=qr_caption)})

    if pdf_path and Path(pdf_path).is_file():
        sent_results.append({
            "type": "receipt_pdf",
            **tg.send_document(
                chat_id,
                pdf_path,
                filename=f"MediVERSE_Receipt_{token or 'visit'}.pdf",
                caption=f"Digital Consultation Receipt PDF ({token})",
            ),
        })

    if not sent_results:
        fallback_txt = str(record.get("summary_text") or f"MediVERSE Registration Confirmed: Token {token} (Ref #{reg_no})")
        sent_results.append({"type": "text", **tg.send_message(chat_id, fallback_txt)})

    ok_count = sum(1 for r in sent_results if r.get("ok"))
    if ok_count == len(sent_results) and ok_count > 0:
        record["status"] = "SENT"
    elif ok_count > 0:
        record["status"] = "PARTIAL_SENT"
    else:
        record["status"] = "BOT_OFFLINE_QUEUED"

    record["attachment_results"] = sent_results
    record["last_attempt_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    return record


def send_telegram_registration_package(
    *,
    chat_id: str | int,
    ticket: Dict[str, Any],
    session_id: Optional[str] = None,
    reg_number: str = "",
    client: Optional[TelegramBotClient] = None,
) -> Dict[str, Any]:
    """
    Collect generated QR PNG + User PDF receipt and dispatch them directly to Telegram,
    recording the delivery outcome in `data/tgbot/dispatches.jsonl`.
    """
    artifacts = _ensure_receipt_artifacts(ticket)
    record: Dict[str, Any] = {
        "timestamp": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "chat_id": str(chat_id),
        "session_id": session_id or build_telegram_session_id(chat_id),
        "ticket_id": str(ticket.get("ticket_id") or ""),
        "token_number": str(ticket.get("token_number") or ""),
        "reg_number": str(reg_number or ticket.get("reg_number") or ""),
        "patient_name": str(ticket.get("patient_name") or ""),
        "patient_phone": str(ticket.get("patient_phone") or ""),
        "qr_path": artifacts["qr_path"],
        "card_path": artifacts.get("card_path", ""),
        "pdf_path": artifacts["pdf_path"],
        "summary_text": (
            f"Registration #{reg_number or ticket.get('reg_number', '')} | "
            f"Token {ticket.get('token_number', '')} | Bill Rs. {ticket.get('total_fee', '')}"
        ),
        "status": "QUEUED",
    }
    done = _deliver_telegram_package(record, client=client)
    _append_outbox_entry(done)
    return done


def get_telegram_outbox(limit: int = 50) -> Dict[str, Any]:
    entries = _read_outbox_entries()
    pending = sum(1 for e in entries if e.get("status") in ("QUEUED", "BOT_OFFLINE_QUEUED", "PARTIAL_SENT"))
    sent = sum(1 for e in entries if e.get("status") == "SENT")
    return {
        "total": len(entries),
        "sent": sent,
        "pending_retry": pending,
        "dispatches": list(reversed(entries[-limit:])),
    }


def flush_telegram_outbox(client: Optional[TelegramBotClient] = None) -> Dict[str, Any]:
    entries = _read_outbox_entries()
    retried = 0
    sent_now = 0
    still_queued = 0
    updated: List[Dict[str, Any]] = []
    tg = client or TelegramBotClient()

    for entry in entries:
        if entry.get("status") in ("QUEUED", "BOT_OFFLINE_QUEUED", "PARTIAL_SENT"):
            retried += 1
            entry = _deliver_telegram_package(entry, client=tg)
            if entry.get("status") == "SENT":
                sent_now += 1
            else:
                still_queued += 1
        updated.append(entry)

    if retried > 0:
        _write_outbox_entries(updated)
    return {"retried": retried, "sent_now": sent_now, "still_queued": still_queued}


def resolve_telegram_chat_ids_for_ticket(ticket: Any) -> List[str]:
    """Find any Telegram chat_id(s) linked to this ticket by session_id (`tg_*`), last_ticket_id, or 10-digit phone."""
    sid = str(getattr(ticket, "session_id", None) or (ticket.get("session_id") if isinstance(ticket, dict) else "") or "").strip()
    tid = str(getattr(ticket, "ticket_id", None) or (ticket.get("ticket_id") if isinstance(ticket, dict) else "") or "").strip()
    raw_phone = str(getattr(ticket, "patient_phone", None) or (ticket.get("patient_phone") if isinstance(ticket, dict) else "") or "").strip()
    phone10 = re.sub(r"\D", "", raw_phone)[-10:]

    chat_ids: List[str] = []
    if sid.startswith("tg_") and len(sid) > 3:
        chat_ids.append(sid[3:].split("_", 1)[0])

    for prof in list_user_profiles():
        cid = str(prof.get("chat_id") or "").strip()
        if not cid or cid in chat_ids:
            continue
        prof_tid = str(prof.get("last_ticket_id") or "").strip()
        prof_ph = re.sub(r"\D", "", str(prof.get("phone") or ""))[-10:]
        if (tid and prof_tid == tid) or (len(phone10) == 10 and prof_ph == phone10):
            chat_ids.append(cid)
    return chat_ids


def send_telegram_turn_notification(
    ticket: Any,
    *,
    event_type: str = "now_calling",
    stepped_back_promoted_token: Optional[str] = None,
    client: Optional[TelegramBotClient] = None,
) -> Dict[str, Any]:
    """Send live turn alerts ('Your turn has arrived!' / 'Upcoming turn') to Telegram user(s)."""
    chat_ids = resolve_telegram_chat_ids_for_ticket(ticket)
    if not chat_ids:
        return {"ok": False, "skipped": True, "reason": "No linked Telegram chat_id"}

    tg = client or TelegramBotClient()
    if not tg.is_configured:
        return {"ok": False, "skipped": True, "reason": "TELEGRAM_BOT_TOKEN not configured"}

    getter = (lambda k, d="": ticket.get(k, d)) if isinstance(ticket, dict) else (lambda k, d="": getattr(ticket, k, d))
    name = str(getter("patient_name", "Patient") or "Patient")
    token = str(getter("token_number", "N/A") or "N/A")
    doc = str(getter("doctor_name", "Duty Specialist") or "Duty Specialist")
    room = str(getter("room_number", "Consultation Room") or "Consultation Room")

    if event_type == "upcoming":
        msg = (
            f"**Upcoming Turn Alert (~5 mins)**\n"
            f"Hello **{name}**, token **{token}** will be called soon!\n"
            f"Doctor: **{doc}** | Room: **{room}**\n"
            f"Please stay ready near the consultation room."
        )
    elif event_type == "rejected":
        msg = (
            f"**Appointment Auto-Rejected**\n"
            f"Hello **{name}**, token **{token}** was automatically rejected after 50 calls with no reply.\n"
            f"Send `/start` if you would like to book a new appointment."
        )
    elif stepped_back_promoted_token:
        msg = (
            f"**Queue Update — Stepped Back to #2**\n"
            f"Hello **{name}**, we missed 5 calls for **{token}**.\n"
            f"Token **{stepped_back_promoted_token}** is now #1, and yours moved to **#2**.\n"
            f"Please reach **{room}** immediately."
        )
    else:
        msg = (
            f"**IT'S YOUR TURN! (NOW CALLING)**\n"
            f"Hello **{name}**, token **{token}** is being called now!\n"
            f"**{doc}** is ready to see you in **{room}**.\n"
            f"Please proceed inside right away."
        )

    results = []
    for cid in chat_ids:
        results.append({"chat_id": cid, **tg.send_message(cid, msg)})
    return {"ok": any(r.get("ok") for r in results), "results": results}
