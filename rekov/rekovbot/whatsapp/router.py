import os
from typing import Optional

from dotenv import load_dotenv
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from app.core.database import SessionLocal, WhatsappSession
from app.services.queue_service import queue_service
from app.services.whatsapp_service import (
    build_ticket_confirmation_message,
    check_waha_health,
    format_phone_number,
    send_whatsapp_dm,
)
from rekovbot.session_manager import get_or_create_session, update_session

load_dotenv()

router = APIRouter(prefix="/whatsapp", tags=["WhatsApp Bot Integration"])

WHATSAPP_TOKEN = os.getenv("WHATSAPP_TOKEN")
WHATSAPP_VERIFY_TOKEN = os.getenv("WHATSAPP_VERIFY_TOKEN", "rekov_verify_123")


class SendWhatsAppDMRequest(BaseModel):
    phone_number: str
    message: str
    session: Optional[str] = None


def _extract_sender_digits(chat_id: str) -> str:
    local = str(chat_id).split("@", 1)[0]
    return "".join(ch for ch in local if ch.isdigit())


def _lookup_ticket_status_reply(chat_id: str, query_text: str) -> str:
    parts = query_text.strip().split(maxsplit=1)
    lookup = parts[1].strip() if len(parts) > 1 else _extract_sender_digits(chat_id)
    if not lookup:
        return "Please send your token number (e.g. 'status GEN-101') to check your queue status."

    ticket = queue_service.get_ticket(lookup)
    if not ticket and len(lookup) > 10:
        ticket = queue_service.get_ticket(lookup[-10:])

    if not ticket:
        return (
            f"No active MediVERSE ticket found for '{lookup}'.\n"
            "Send 'hi' to start a new registration or check with your token number (e.g. 'status GEN-101')."
        )

    return (
        f"MediVERSE Ticket Status\n"
        f"Token: {ticket.token_number}\n"
        f"Patient: {ticket.patient_name}\n"
        f"Status: {ticket.status}\n"
        f"Department: {ticket.department_name}\n"
        f"Doctor: {ticket.doctor_name}\n"
        f"Room: {ticket.room_number}\n"
        f"Est. Call Time: {ticket.estimated_call_time}"
    )


def _save_whatsapp_kiosk_session(phone: str) -> None:
    normalized = format_phone_number(phone) or _extract_sender_digits(phone)
    if not normalized:
        return
    db = SessionLocal()
    try:
        db.add(WhatsappSession(phone_number=normalized, status="pending"))
        db.commit()
    except Exception as exc:
        print(f"[WAHA] Failed saving WhatsappSession: {exc}")
    finally:
        db.close()


def process_whatsapp_message(chat_id: str, text: str, session: Optional[str] = None) -> str:
    """Process an incoming WhatsApp message and reply via WAHA."""
    raw_text = (text or "").strip()
    lower_text = raw_text.lower()

    if lower_text == "status" or lower_text.startswith("status "):
        reply = _lookup_ticket_status_reply(chat_id, raw_text)
        send_whatsapp_dm(chat_id, reply, session=session)
        return reply

    state = get_or_create_session("whatsapp", chat_id)

    if lower_text in ["/start", "hi", "hello", "hey", "register", "restart"]:
        state["step"] = "ask_name"
        reply = (
            "Hello! Welcome to Rekov MediVERSE Hospital Registration.\n"
            "Please reply with your full name:"
        )
    elif state.get("step") == "ask_name":
        state["name"] = raw_text.title()
        state["step"] = "ask_phone"
        sender_phone = _extract_sender_digits(chat_id)
        hint = f" (or reply 'same' to use {sender_phone})" if sender_phone else ""
        reply = f"Nice to meet you, {state['name']}. Please enter your phone number{hint}:"
    elif state.get("step") == "ask_phone":
        if lower_text == "same":
            state["phone"] = _extract_sender_digits(chat_id) or raw_text
        else:
            state["phone"] = raw_text
        state["step"] = "ask_symptom"
        reply = "Great. Could you briefly describe your symptoms or reason for visit?"
    elif state.get("step") == "ask_symptom":
        state["symptoms"] = raw_text
        state["step"] = "done"
        phone_val = state.get("phone") or _extract_sender_digits(chat_id)
        _save_whatsapp_kiosk_session(phone_val)
        reply = (
            f"Thank you, {state.get('name', 'Patient')}! Your MediVERSE registration is complete.\n"
            "You can now walk up to the Kiosk and it will recognize your registration.\n"
            "Reply 'status' anytime to check your ticket, or 'hi' to register again."
        )
    else:
        reply = (
            "You are already registered with Rekov MediVERSE!\n"
            "Reply 'status' to check your ticket or 'hi' to start a new registration."
        )

    update_session("whatsapp", chat_id, state)

    result = send_whatsapp_dm(chat_id, reply, session=session)
    if not result.get("ok"):
        print(f"[WhatsApp] Reply to {chat_id} ({result.get('error') or result.get('reason')}): {reply}")
    return reply


@router.get("/status")
def whatsapp_status():
    """Check WAHA service connectivity and active session status."""
    return check_waha_health()


@router.post("/send")
def send_whatsapp_message(req: SendWhatsAppDMRequest):
    """Send a WhatsApp DM via WAHA (`POST /api/sendText`)."""
    result = send_whatsapp_dm(req.phone_number, req.message, session=req.session)
    if not result.get("ok"):
        status_code = 400 if result.get("skipped") else 502
        raise HTTPException(
            status_code=status_code,
            detail=result.get("error") or result.get("reason") or "Failed to send WhatsApp DM",
        )
    return result


@router.post("/send-ticket/{ticket_id}")
def send_ticket_whatsapp(ticket_id: str, phone_number: Optional[str] = None):
    """Send (or resend) a ticket confirmation & receipt link via WhatsApp WAHA."""
    ticket = queue_service.get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    target_phone = phone_number or ticket.patient_phone
    if not target_phone:
        raise HTTPException(status_code=400, detail="No patient phone number available for this ticket")

    msg = build_ticket_confirmation_message(ticket)
    result = send_whatsapp_dm(target_phone, msg)
    if not result.get("ok"):
        status_code = 400 if result.get("skipped") else 502
        raise HTTPException(
            status_code=status_code,
            detail=result.get("error") or result.get("reason") or "Failed to send ticket WhatsApp DM",
        )
    return result


@router.get("/webhook")
async def verify_whatsapp_webhook(request: Request):
    """Verify webhook challenge if configured with Meta WhatsApp Cloud API."""
    mode = request.query_params.get("hub.mode")
    token = request.query_params.get("hub.verify_token")
    challenge = request.query_params.get("hub.challenge")
    if mode == "subscribe" and token == WHATSAPP_VERIFY_TOKEN and challenge is not None:
        return PlainTextResponse(content=challenge, status_code=200)
    raise HTTPException(status_code=403, detail="Verification failed")


@router.post("/webhook")
async def whatsapp_webhook(request: Request, background_tasks: BackgroundTasks):
    """
    Unified webhook endpoint supporting WAHA (`devlikeapro/waha`) events
    as well as Meta WhatsApp Cloud API payloads.
    """
    try:
        data = await request.json()

        # 1. WAHA webhook payload: {"event": "message", "session": "default", "payload": {...}}
        if isinstance(data, dict) and "payload" in data and isinstance(data["payload"], dict):
            event_name = str(data.get("event", "")).lower()
            payload = data["payload"]
            if event_name not in ("message", "message.any"):
                return {"status": "ignored", "event": event_name}

            if payload.get("fromMe"):
                return {"status": "ignored", "reason": "fromMe"}

            chat_id = str(payload.get("from") or "")
            body = str(payload.get("body") or "").strip()
            waha_session = data.get("session") or "default"

            if not chat_id or not body or chat_id == "status@broadcast" or chat_id.endswith("@g.us"):
                return {"status": "ignored", "reason": "non-dm-or-empty"}

            background_tasks.add_task(process_whatsapp_message, chat_id, body, waha_session)
            return {"status": "queued", "provider": "waha", "chat_id": chat_id}

        # 2. Meta WhatsApp Cloud API fallback payload
        if isinstance(data, dict) and "entry" in data:
            entry = (data.get("entry") or [{}])[0]
            changes = (entry.get("changes") or [{}])[0]
            value = changes.get("value", {})
            messages = value.get("messages", [])
            if messages:
                msg = messages[0]
                sender = str(msg.get("from") or "")
                body = str((msg.get("text") or {}).get("body") or "").strip()
                if sender and body:
                    background_tasks.add_task(process_whatsapp_message, sender, body)
                    return {"status": "queued", "provider": "meta", "chat_id": sender}

        return {"status": "ignored"}
    except Exception as exc:
        print(f"[WAHA] Webhook error: {exc}")
        return {"status": "error", "detail": str(exc)}
