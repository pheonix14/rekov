"""
rekov/rekovbot/hub_router.py
============================
Public non-secret deep-link channels endpoint (`/api/v1/bot/channels`) for Home QR access
plus unified WhatsApp & Telegram chat registration management (`/api/v1/bot/registrations`).
"""

from __future__ import annotations

import json
import sys
import urllib.parse
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Request

_ROOT_DIR = Path(__file__).resolve().parents[2]
if str(_ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(_ROOT_DIR))

from app.core.database import BotSession, SessionLocal
from app.services.pdf_service import USER_DIR as RECEIPTS_USER_DIR, ensure_user_receipt_pdf
from app.services.queue_service import queue_service
from app.services.whatsapp_manager import reset_whatsapp_bot_session
from app.services.whatsapp_service import get_whatsapp_bot_info, send_ticket_user_pdf_whatsapp

router = APIRouter(tags=["Chat Bot Channels & Registrations"])


@router.get("/channels")
def get_public_chat_channels(request: Request):
    """
    Return ONLY non-secret public deep-link URLs + freshly minted invite IDs for
    the Home screen WhatsApp & Telegram QR codes. Never exposes tokens or API keys.
    """
    origin = str(request.base_url).rstrip("/")
    wa_invite = f"WA-{uuid.uuid4().hex[:6].upper()}"
    tg_invite = f"TG-{uuid.uuid4().hex[:6].upper()}"

    wa_info = get_whatsapp_bot_info()
    wa_phone = str(wa_info.get("bot_phone") or "").strip()
    wa_qr_url = (
        f"https://wa.me/{wa_phone}?text={urllib.parse.quote(f'hi REG-{wa_invite}')}"
        if wa_phone
        else f"{origin}/api/v1/bot/whatsapp/connect"
    )

    tg_username = ""
    tg_enabled = False
    try:
        from tgbot import TelegramBotClient, get_telegram_config, get_telegram_status

        tg_cfg = get_telegram_config()
        tg_enabled = bool(tg_cfg.get("enabled") and tg_cfg.get("token_configured"))
        st = get_telegram_status(verify_remote=False)
        tg_username = str(st.get("bot_username") or "").strip()
        if not tg_username and tg_cfg.get("bot_token"):
            me = TelegramBotClient(token=tg_cfg["bot_token"]).get_me()
            if me.get("ok"):
                tg_username = str(((me.get("result") or {}).get("username")) or "").strip()
    except Exception:
        tg_username = ""

    start_param = f"reg_{tg_invite}"
    tg_base_link = f"https://t.me/{tg_username}" if tg_username else f"{origin}/api/v1/bot/telegram/connect"
    tg_qr_url = f"https://t.me/{tg_username}?start={start_param}" if tg_username else tg_base_link

    return {
        "whatsapp": {
            "enabled": bool(wa_info.get("enabled")),
            "provider": wa_info.get("provider") or "wasenderapi",
            "bot_phone": wa_phone,
            "bot_display_phone": wa_info.get("bot_display_phone") or "",
            "invite_id": wa_invite,
            "wa_link": wa_info.get("wa_link") or "",
            "qr_url": wa_qr_url,
        },
        "telegram": {
            "enabled": tg_enabled,
            "bot_username": tg_username,
            "invite_id": tg_invite,
            "start_param": start_param,
            "bot_link": tg_base_link,
            "qr_url": tg_qr_url,
        },
    }


@router.get("/registrations")
def list_bot_registrations(platform: Optional[str] = None, limit: int = 100):
    """
    List all WhatsApp & Telegram chat registration sessions and generated IDs
    for Receptionist management. Contains zero secret tokens.
    """
    db = SessionLocal()
    items: List[Dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()
    try:
        q = db.query(BotSession)
        if platform and platform.lower() in ("whatsapp", "telegram"):
            q = q.filter(BotSession.platform == platform.lower())
        rows = q.order_by(BotSession.updated_at.desc()).limit(max(1, min(limit, 300))).all()
        for r in rows:
            try:
                st = json.loads(r.state or "{}")
            except Exception:
                st = {}
            tid = str(st.get("ticket_id") or "").strip()
            pdf_file = Path(RECEIPTS_USER_DIR) / f"{tid}_user.pdf" if tid else None
            pdf_exists = bool(pdf_file and pdf_file.is_file() and pdf_file.stat().st_size > 0)
            plat = str(r.platform or "").lower()
            sid = str(r.session_id or "")
            seen_keys.add((plat, sid))
            items.append({
                "platform": plat,
                "reg_id": str(st.get("reg_id") or sid),
                "session_id": sid,
                "chat_id": str(r.chat_id or ""),
                "patient_name": str(st.get("name") or st.get("patient_name") or ""),
                "patient_phone": str(st.get("phone") or ""),
                "symptoms": str(st.get("symptoms") or ""),
                "stage": str(st.get("step") or "start").upper(),
                "ticket_id": tid,
                "token_number": str(st.get("token_number") or ""),
                "reg_number": str(st.get("reg_number") or ""),
                "pdf_sent": bool(st.get("pdf_sent")),
                "pdf_exists": pdf_exists,
                "pdf_url": f"/api/v1/doctors/receipt/{tid}/pdf" if tid else "",
                "updated_at": r.updated_at.isoformat() if r.updated_at else "",
            })
    finally:
        db.close()

    # Merge any Telegram file profiles not yet mirrored in BotSession
    if not platform or platform.lower() == "telegram":
        try:
            from tgbot import list_user_profiles

            for u in list_user_profiles():
                sid = str(u.get("active_session_id") or u.get("session_id") or "")
                cid = str(u.get("chat_id") or "")
                if ("telegram", sid) in seen_keys:
                    continue
                tid = str(u.get("last_ticket_id") or "").strip()
                pdf_file = Path(RECEIPTS_USER_DIR) / f"{tid}_user.pdf" if tid else None
                pdf_exists = bool(pdf_file and pdf_file.is_file() and pdf_file.stat().st_size > 0)
                items.append({
                    "platform": "telegram",
                    "reg_id": str(u.get("reg_id") or sid),
                    "session_id": sid,
                    "chat_id": cid,
                    "username": str(u.get("username") or ""),
                    "patient_name": str(u.get("patient_name") or u.get("telegram_name") or ""),
                    "patient_phone": str(u.get("phone") or ""),
                    "symptoms": "",
                    "stage": str(u.get("intake_stage") or "START").upper(),
                    "ticket_id": tid,
                    "token_number": str(u.get("last_token") or ""),
                    "reg_number": str(u.get("last_reg_number") or ""),
                    "pdf_sent": bool(u.get("pdf_sent")),
                    "pdf_exists": pdf_exists,
                    "pdf_url": f"/api/v1/doctors/receipt/{tid}/pdf" if tid else "",
                    "updated_at": str(u.get("updated_at") or ""),
                })
        except Exception:
            pass

    items.sort(key=lambda x: str(x.get("updated_at") or ""), reverse=True)
    return {
        "total": len(items),
        "whatsapp_count": sum(1 for i in items if i["platform"] == "whatsapp"),
        "telegram_count": sum(1 for i in items if i["platform"] == "telegram"),
        "completed_count": sum(1 for i in items if i["stage"] in ("DONE", "COMPLETED", "CONSUMED")),
        "items": items[:limit],
    }


@router.post("/registrations/{platform}/{chat_id}/resend-pdf")
def resend_bot_registration_pdf(platform: str, chat_id: str, ticket_id: Optional[str] = None):
    """Generate and resend the official User PDF receipt to a WhatsApp or Telegram chat session."""
    plat = (platform or "").strip().lower()
    if plat not in ("whatsapp", "telegram"):
        raise HTTPException(status_code=400, detail="Platform must be 'whatsapp' or 'telegram'")

    resolved_tid = (ticket_id or "").strip()
    session_id = ""
    reg_no = ""
    patient_phone = ""

    db = SessionLocal()
    try:
        rec = (
            db.query(BotSession)
            .filter(BotSession.platform == plat, BotSession.chat_id == str(chat_id))
            .order_by(BotSession.updated_at.desc())
            .first()
        )
        if rec:
            session_id = rec.session_id
            try:
                st = json.loads(rec.state or "{}")
            except Exception:
                st = {}
            resolved_tid = resolved_tid or str(st.get("ticket_id") or "")
            reg_no = str(st.get("reg_number") or "")
            patient_phone = str(st.get("phone") or "")
    finally:
        db.close()

    ticket = None
    if resolved_tid:
        ticket = queue_service.get_ticket(resolved_tid)
    if not ticket and plat == "whatsapp":
        digits = "".join(ch for ch in str(chat_id) if ch.isdigit())
        lookup = patient_phone or (digits[-10:] if len(digits) >= 10 else digits)
        if lookup:
            ticket = queue_service.get_ticket(lookup)
    if not ticket and plat == "telegram":
        try:
            from tgbot.storage import lookup_ticket_for_telegram
            ticket = lookup_ticket_for_telegram(chat_id)
        except Exception:
            ticket = None

    if not ticket:
        raise HTTPException(status_code=404, detail="No completed ticket found for this chat session")

    ensure_user_receipt_pdf(ticket)
    t_dict = ticket.model_dump() if hasattr(ticket, "model_dump") else dict(ticket.__dict__)

    if plat == "whatsapp":
        target = t_dict.get("patient_phone") or patient_phone or chat_id
        res = send_ticket_user_pdf_whatsapp(t_dict, phone_number=target, ensure_pdf=True)
        if not res.get("ok"):
            code = int(res.get("status_code") or 0)
            raise HTTPException(
                status_code=429 if code == 429 else 502,
                detail=res.get("error") or res.get("reason") or "Failed to send WhatsApp User PDF",
            )
        return {"ok": True, "platform": "whatsapp", "ticket_id": t_dict.get("ticket_id"), "dispatch": res}

    from tgbot import send_telegram_registration_package

    tg_res = send_telegram_registration_package(
        chat_id=chat_id,
        ticket=t_dict,
        session_id=session_id or None,
        reg_number=reg_no,
    )
    return {"ok": True, "platform": "telegram", "ticket_id": t_dict.get("ticket_id"), "dispatch": tg_res}


@router.post("/registrations/{platform}/{chat_id}/reset")
def reset_bot_registration(platform: str, chat_id: str):
    """Mint a fresh managed registration ID (`WA-...` or `TG-...`) for a chat user."""
    plat = (platform or "").strip().lower()
    if plat == "whatsapp":
        res = reset_whatsapp_bot_session(chat_id)
        return {
            "ok": True,
            "platform": "whatsapp",
            "chat_id": chat_id,
            "reg_id": res.get("reg_id"),
            "session_id": res.get("session_id"),
        }
    if plat == "telegram":
        from tgbot.storage import get_or_create_active_telegram_session, sync_bot_session_db

        sid, reg_id, _ = get_or_create_active_telegram_session(chat_id, force_new=True)
        sync_bot_session_db(chat_id, session_id=sid, reg_id=reg_id, step="ask_name")
        return {
            "ok": True,
            "platform": "telegram",
            "chat_id": chat_id,
            "reg_id": reg_id,
            "session_id": sid,
        }
    raise HTTPException(status_code=400, detail="Platform must be 'whatsapp' or 'telegram'")
