"""
rekov/app/services/whatsapp_manager/bot.py
==========================================
Reusable Omnichannel / WhatsApp Chatbot Bridge.

Preserves and wraps the exact core MediVERSE chatbot state machine
(`voice_service.generate_voice_response` + `intake_flow.handle_guided_intake`)
so incoming WAHA / WhatsApp webhook messages can reuse the full registration,
multi-word name & surname extraction, phone collection, symptom triage, doctor
selection, ticket booking, Qwen solution engine, and receipt QR delivery pipeline.
"""

from __future__ import annotations

import datetime
import json
import re
import uuid
from typing import Any, Dict, Optional

from app.core.database import BotSession, SessionLocal
from app.services.ai_voice.voice_service import (
    generate_voice_response,
    get_session_data,
    get_session_history,
    start_guided_greeting,
)
from rekovbot.brand_assets import (
    ensure_welcome_greeting_text,
    get_ai_avatar_path,
    is_welcome_or_start_message,
)


def _extract_wa_digits(phone_or_chat_id: str) -> str:
    local = str(phone_or_chat_id or "").split("@", 1)[0].split(":", 1)[0]
    digits = re.sub(r"\D", "", local)
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def format_reply_for_whatsapp(
    text: str,
    quick_replies: Optional[list[dict[str, Any]]] = None,
    intake_stage: Optional[str] = None,
) -> str:
    """Convert web markdown (**bold**) into WhatsApp (*bold*) and append numbered/tap hints cleanly."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    wa_text = re.sub(r"\*\*(.+?)\*\*", r"*\1*", cleaned)

    stage = (intake_stage or "").upper()
    if isinstance(quick_replies, list) and quick_replies:
        visible = [
            qr for qr in quick_replies
            if isinstance(qr, dict) and not str(qr.get("value") or "").startswith("__UPLOAD_")
        ]
        # Only append options footer when not already explicitly listed inside body
        if visible and stage not in ("MAIN_MENU", "CHANGE_FIELD_PICK"):
            if stage in ("CONFIRM_NAME", "CONFIRM_AGE", "CONFIRM_PHONE", "CONFIRM_GENDER", "WA_PHONE_CHOICE", "ASK_UPLOAD_DOCS", "REVIEW_DETAILS", "CONFIRM_REGISTRATION", "CANCEL_CONFIRM", "QWEN_SYMPTOM_REVIEW", "STATUS_ACTIVE"):
                opts = "  |  ".join(f"*{qr.get('label', qr.get('value'))}*" for qr in visible)
                wa_text += f"\n\nReply: {opts}"
            elif stage == "ASK_GENDER":
                wa_text += "\n\nReply: *1* (Male)  |  *2* (Female)  |  *3* (Other)"
            elif len(visible) <= 4:
                lines = [f"*{qr.get('label', qr.get('value'))}*" for qr in visible]
                wa_text += "\n\nOptions:\n" + "\n".join(f"• {l}" for l in lines)
    return wa_text


def _normalize_wa_code(raw_code: Optional[str] = None) -> str:
    if raw_code:
        cleaned = re.sub(r"[^A-Za-z0-9]", "", raw_code.upper())
        if cleaned.startswith("REGWA"):
            cleaned = cleaned[5:]
        elif cleaned.startswith("WA"):
            cleaned = cleaned[2:]
        if cleaned:
            return f"WA-{cleaned[:8]}"
    return f"WA-{uuid.uuid4().hex[:6].upper()}"


def build_whatsapp_session_id(phone_or_chat_id: str, code: Optional[str] = None) -> str:
    digits = _extract_wa_digits(phone_or_chat_id)
    slug = digits if digits else re.sub(r"[^a-zA-Z0-9_-]", "", str(phone_or_chat_id or "guest"))
    if code:
        clean_code = re.sub(r"[^a-zA-Z0-9_-]", "", code.lower())
        return f"wa_{slug or 'guest'}_{clean_code}"
    return f"wa_{slug or 'guest'}"


def _load_wa_bot_session(chat_key: str) -> Optional[BotSession]:
    db = SessionLocal()
    try:
        return (
            db.query(BotSession)
            .filter(BotSession.platform == "whatsapp", BotSession.chat_id == chat_key)
            .order_by(BotSession.updated_at.desc())
            .first()
        )
    except Exception:
        return None
    finally:
        db.close()


def _upsert_wa_bot_session(
    chat_key: str,
    *,
    session_id: str,
    reg_id: str,
    step: Optional[str] = None,
    name: Optional[str] = None,
    phone: Optional[str] = None,
    symptoms: Optional[str] = None,
    ticket_id: Optional[str] = None,
    token_number: Optional[str] = None,
    reg_number: Optional[str] = None,
    pdf_sent: Optional[bool] = None,
) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        now = datetime.datetime.utcnow()
        rec = (
            db.query(BotSession)
            .filter(BotSession.platform == "whatsapp", BotSession.session_id == session_id)
            .first()
        )
        if not rec:
            state: Dict[str, Any] = {
                "reg_id": reg_id,
                "session_id": session_id,
                "step": step or "ask_name",
                "phone": phone or chat_key,
            }
            rec = BotSession(
                session_id=session_id,
                platform="whatsapp",
                chat_id=chat_key,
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

        state["reg_id"] = reg_id or state.get("reg_id") or _normalize_wa_code()
        state["session_id"] = session_id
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

        rec.state = json.dumps(state, ensure_ascii=False)
        rec.updated_at = now
        db.commit()
        try:
            from app.services.session_sync import sync_bot_session_async
            sync_bot_session_async(
                session_id=session_id,
                platform="whatsapp",
                chat_id=chat_key,
                state=state,
                created_at=rec.created_at,
                updated_at=now,
            )
        except Exception:
            pass
        return state
    except Exception:
        return {"reg_id": reg_id, "session_id": session_id, "step": step or "ask_name"}
    finally:
        db.close()


def _resolve_active_wa_session(phone_or_chat_id: str, force_new: bool = False, requested_code: Optional[str] = None) -> tuple[str, str]:
    chat_key = _extract_wa_digits(phone_or_chat_id) or re.sub(r"[^a-zA-Z0-9_-]", "", str(phone_or_chat_id or "guest"))
    if not force_new:
        existing = _load_wa_bot_session(chat_key)
        if existing:
            try:
                st = json.loads(existing.state or "{}")
            except Exception:
                st = {}
            return existing.session_id, str(st.get("reg_id") or _normalize_wa_code())

    reg_id = _normalize_wa_code(requested_code)
    sid = build_whatsapp_session_id(chat_key, reg_id if force_new or requested_code else None)
    _upsert_wa_bot_session(chat_key, session_id=sid, reg_id=reg_id, phone=chat_key, step="ask_name")
    return sid, reg_id


def reset_whatsapp_bot_session(phone_or_chat_id: str, lang: str = "en", requested_code: Optional[str] = None) -> Dict[str, Any]:
    """Start or reset a WhatsApp user's registration with a managed WA registration ID."""
    chat_key = _extract_wa_digits(phone_or_chat_id) or re.sub(r"[^a-zA-Z0-9_-]", "", str(phone_or_chat_id or "guest"))
    sid, reg_id = _resolve_active_wa_session(chat_key, force_new=True, requested_code=requested_code)
    res = start_guided_greeting(session_id=sid, lang=lang, reset=True)
    base_reply = format_reply_for_whatsapp(
        res.get("reply", ""),
        quick_replies=res.get("quick_replies") if isinstance(res.get("quick_replies"), list) else None,
        intake_stage=str(res.get("intake_stage") or "MAIN_MENU"),
    )
    greeting = f"Chat Reg ID: *{reg_id}*\n\n{base_reply}" if base_reply else f"Chat Reg ID: *{reg_id}*\nHello! Welcome to MediVERSE Hospital!"
    greeting = ensure_welcome_greeting_text(greeting, lang=lang)
    avatar_path = get_ai_avatar_path()
    return {
        **res,
        "session_id": sid,
        "reg_id": reg_id,
        "reply": greeting,
        "channel": "whatsapp",
        "send_welcome_photo": bool(avatar_path),
        "welcome_photo_path": str(avatar_path) if avatar_path else None,
    }


def _sync_wa_session_from_result(chat_key: str, sid: str, reg_id: str, res: Dict[str, Any]) -> None:
    try:
        from app.services.ai_voice.voice_service import get_session_data

        sdata = get_session_data(sid)
        intake = sdata.get("intake") or {}
        last_t = sdata.get("last_ticket") or (res.get("action_data") if res.get("action") == "BOOK_TICKET" else {}) or {}
        stage = str(res.get("intake_stage") or intake.get("stage") or "START")
        step = "done" if stage == "COMPLETED" else stage.lower()
        _upsert_wa_bot_session(
            chat_key,
            session_id=sid,
            reg_id=reg_id,
            step=step,
            name=intake.get("patient_name") or last_t.get("patient_name"),
            phone=intake.get("patient_phone") or chat_key,
            symptoms=intake.get("problem_text"),
            ticket_id=last_t.get("ticket_id"),
            token_number=last_t.get("token_number"),
            reg_number=last_t.get("reg_number") or intake.get("reg_number"),
        )
    except Exception:
        pass


def _resolve_wa_lang(lang: str = "auto", text: str = "", intake: Optional[Dict[str, Any]] = None) -> str:
    """Resolve WhatsApp reply language from explicit hint, session state, or Devanagari script."""
    hint = (lang or "").strip().lower()
    if hint.startswith("hi"):
        return "hi"
    if hint in ("", "auto"):
        if isinstance(intake, dict) and str(intake.get("lang") or "").strip().lower().startswith("hi"):
            return "hi"
        if re.search(r"[\u0900-\u097F]", text or ""):
            return "hi"
    return "en"


def handle_whatsapp_bot_message(
    phone_or_chat_id: str,
    incoming_text: str,
    sender_name: str = "",
    lang: str = "auto",
) -> Dict[str, Any]:
    """
    Process an incoming WhatsApp text message through the shared MediVERSE chatbot engine,
    generating and tracking a managed WhatsApp Registration ID per registration session.
    """
    chat_key = _extract_wa_digits(phone_or_chat_id) or re.sub(r"[^a-zA-Z0-9_-]", "", str(phone_or_chat_id or "guest"))
    phone10 = _extract_wa_digits(phone_or_chat_id)
    msg = (incoming_text or "").strip()

    # Detect deep-link QR payload like "hi REG-WA-A1B2C3" or "/start reg_A1B2C3"
    m_code = re.match(r"^(?:hi|hello|start|/start|register|/register)\s+((?:REG[-_]?)?(?:WA[-_]?)?[A-Za-z0-9]{4,12})$", msg, re.IGNORECASE)
    if m_code:
        return reset_whatsapp_bot_session(
            phone_or_chat_id,
            lang=_resolve_wa_lang(lang, msg),
            requested_code=m_code.group(1),
        )

    if not msg:
        return reset_whatsapp_bot_session(phone_or_chat_id, lang=_resolve_wa_lang(lang, msg))

    sid, reg_id = _resolve_active_wa_session(chat_key, force_new=False)
    before_intake = get_session_data(sid).get("intake") or {}
    before_stage = str(before_intake.get("stage") or "START")
    is_greet_or_start = is_welcome_or_start_message(msg)
    resolved_lang = _resolve_wa_lang(lang, msg, before_intake)

    if is_greet_or_start and (
        before_stage in ("START", "MAIN_MENU", "COMPLETED", "ASK_LANGUAGE")
        or (before_stage == "ASK_NAME" and not before_intake.get("patient_name"))
    ):
        result = start_guided_greeting(session_id=sid, lang=resolved_lang, reset=True)
        _sync_wa_session_from_result(chat_key, sid, reg_id, result)
        formatted_reply = format_reply_for_whatsapp(
            result.get("reply", ""),
            quick_replies=result.get("quick_replies") if isinstance(result.get("quick_replies"), list) else None,
            intake_stage=str(result.get("intake_stage") or "MAIN_MENU"),
        )
        formatted_reply = ensure_welcome_greeting_text(formatted_reply, lang=resolved_lang)
        avatar_path = get_ai_avatar_path()
        return {
            **result,
            "session_id": sid,
            "reg_id": reg_id,
            "reply": formatted_reply,
            "raw_reply": result.get("reply", ""),
            "channel": "whatsapp",
            "send_welcome_photo": bool(avatar_path),
            "welcome_photo_path": str(avatar_path) if avatar_path else None,
            "history_len": len(get_session_history(sid)),
        }

    screen_ctx = {
        "page": "whatsapp_bot",
        "channel": "whatsapp",
        "patient_phone": phone10,
        "patient_name": (sender_name or "").strip(),
    }

    result = generate_voice_response(
        session_id=sid,
        user_message=msg,
        screen_context=screen_ctx,
    )
    _sync_wa_session_from_result(chat_key, sid, reg_id, result)
    if result.get("action") == "TICKET_CANCELLED":
        try:
            db_clean = SessionLocal()
            try:
                for bs in db_clean.query(BotSession).filter(BotSession.platform == "whatsapp", BotSession.chat_id == chat_key).all():
                    st_c = json.loads(bs.state or "{}") if bs.state else {}
                    for k_rm in ("ticket_id", "token_number", "reg_number", "pdf_sent"):
                        st_c.pop(k_rm, None)
                    st_c["step"] = "main_menu"
                    bs.state = json.dumps(st_c, ensure_ascii=False)
                    db_clean.add(bs)
                db_clean.commit()
            finally:
                db_clean.close()
        except Exception:
            pass
    formatted_reply = format_reply_for_whatsapp(
        result.get("reply", ""),
        quick_replies=result.get("quick_replies") if isinstance(result.get("quick_replies"), list) else None,
        intake_stage=str(result.get("intake_stage") or ""),
    )

    send_welcome_photo = bool(
        is_greet_or_start
        and result.get("backend") != "scripted:session-preserved"
        and str(result.get("intake_stage") or "") in ("MAIN_MENU", "START", "ASK_NAME", "ASK_LANGUAGE")
    )
    post_intake = get_session_data(sid).get("intake") or {}
    resolved_lang = _resolve_wa_lang(lang, msg, post_intake)
    avatar_path = get_ai_avatar_path() if send_welcome_photo else None
    if send_welcome_photo:
        formatted_reply = ensure_welcome_greeting_text(formatted_reply, lang=resolved_lang)

    return {
        **result,
        "session_id": sid,
        "reg_id": reg_id,
        "reply": formatted_reply,
        "raw_reply": result.get("reply", ""),
        "channel": "whatsapp",
        "send_welcome_photo": bool(send_welcome_photo and avatar_path is not None),
        "welcome_photo_path": str(avatar_path) if (send_welcome_photo and avatar_path is not None) else None,
        "history_len": len(get_session_history(sid)),
    }


def handle_whatsapp_media_message(
    phone_or_chat_id: str,
    file_bytes: bytes,
    filename: str,
    mime_type: str = "",
    *,
    caption: str = "",
    sender_name: str = "",
) -> Dict[str, Any]:
    """
    Process an incoming PDF/photo sent on WhatsApp (either Receipt QR check via Qwen
    OR patient medical PDF/image stored safely onto the server during booking).
    """
    from app.services.ai_voice.voice_service import get_session_data, handle_chat_file_upload

    chat_key = _extract_wa_digits(phone_or_chat_id) or re.sub(r"[^a-zA-Z0-9_-]", "", str(phone_or_chat_id or "guest"))
    phone10 = _extract_wa_digits(phone_or_chat_id)
    sid, reg_id = _resolve_active_wa_session(chat_key, force_new=False)
    sdata = get_session_data(sid)
    curr_stage = str((sdata.get("intake") or {}).get("stage") or "START")

    cap_low = (caption or "").strip().lower()
    purpose = (
        "status_receipt"
        if (curr_stage in ("STATUS_WAIT_RECEIPT", "STATUS_ACTIVE") or any(k in cap_low for k in ("status", "check", "receipt", "qr")))
        else "auto"
    )
    res = handle_chat_file_upload(
        session_id=sid,
        file_bytes=file_bytes,
        filename=filename or "whatsapp_doc.pdf",
        content_type=mime_type,
        purpose=purpose,
        screen_context={
            "page": "whatsapp_bot",
            "channel": "whatsapp",
            "patient_phone": phone10,
            "patient_name": (sender_name or "").strip(),
        },
    )
    _sync_wa_session_from_result(chat_key, sid, reg_id, res)
    formatted_reply = format_reply_for_whatsapp(
        res.get("reply", ""),
        quick_replies=res.get("quick_replies") if isinstance(res.get("quick_replies"), list) else None,
        intake_stage=str(res.get("intake_stage") or ""),
    )
    return {
        **res,
        "session_id": sid,
        "reg_id": reg_id,
        "reply": formatted_reply,
        "raw_reply": res.get("reply", ""),
        "channel": "whatsapp",
    }
