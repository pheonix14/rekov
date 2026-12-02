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

import re
from typing import Any, Dict, Optional

from app.services.ai_voice.voice_service import (
    generate_voice_response,
    get_session_history,
    start_guided_greeting,
)


def _extract_wa_digits(phone_or_chat_id: str) -> str:
    digits = re.sub(r"\D", "", str(phone_or_chat_id or ""))
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def format_reply_for_whatsapp(text: str) -> str:
    """Convert web markdown (**bold**) into clean WhatsApp formatting (*bold*)."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    return re.sub(r"\*\*(.+?)\*\*", r"*\1*", cleaned)


def build_whatsapp_session_id(phone_or_chat_id: str) -> str:
    digits = re.sub(r"\D", "", str(phone_or_chat_id or ""))
    slug = digits if digits else re.sub(r"[^a-zA-Z0-9_-]", "", str(phone_or_chat_id or "guest"))
    return f"wa_{slug or 'guest'}"


def reset_whatsapp_bot_session(phone_or_chat_id: str, lang: str = "en") -> Dict[str, Any]:
    """Reset a WhatsApp user's registration conversation and return a fresh greeting."""
    sid = build_whatsapp_session_id(phone_or_chat_id)
    res = start_guided_greeting(session_id=sid, lang=lang, reset=True)
    return {
        **res,
        "reply": format_reply_for_whatsapp(res.get("reply", "")),
        "channel": "whatsapp",
    }


def handle_whatsapp_bot_message(
    phone_or_chat_id: str,
    incoming_text: str,
    sender_name: str = "",
    lang: str = "auto",
) -> Dict[str, Any]:
    """
    Process an incoming WhatsApp text message through the shared MediVERSE chatbot engine.
    Ready to be wired directly to a WAHA incoming-message webhook later.
    """
    sid = build_whatsapp_session_id(phone_or_chat_id)
    phone10 = _extract_wa_digits(phone_or_chat_id)
    msg = (incoming_text or "").strip()

    if not msg:
        return reset_whatsapp_bot_session(phone_or_chat_id, lang="hi" if lang.startswith("hi") else "en")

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
    return {
        **result,
        "reply": format_reply_for_whatsapp(result.get("reply", "")),
        "raw_reply": result.get("reply", ""),
        "channel": "whatsapp",
        "history_len": len(get_session_history(sid)),
    }
