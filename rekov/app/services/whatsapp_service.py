"""
WAHA (WhatsApp HTTP API) Integration Service for Rekov MediVERSE
================================================================
Uses `devlikeapro/waha` (`POST /api/sendText`) to send patient registration
confirmations, queue tokens, digital receipt links, and doctor turn alerts.
"""

from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path
from typing import Any, Optional

import requests
from dotenv import load_dotenv

from app.core.config import settings

# Load .env from project root and backend directory if present
_ROOT_DIR = Path(__file__).resolve().parents[3]
_BACKEND_DIR = Path(__file__).resolve().parents[2]
for _env_path in (_ROOT_DIR / ".env", _BACKEND_DIR / ".env"):
    if _env_path.is_file():
        load_dotenv(_env_path)


def _as_bool(value: Any, default: bool = True) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def get_waha_config() -> dict[str, Any]:
    """Resolve WAHA configuration from runtime settings, config.json, and env vars."""
    cfg = settings.CONFIG if isinstance(settings.CONFIG, dict) else {}
    waha_cfg = cfg.get("waha", {}) if isinstance(cfg.get("waha"), dict) else {}

    base_url = (
        os.getenv("WAHA_BASE_URL")
        or getattr(settings, "WAHA_BASE_URL", "")
        or waha_cfg.get("base_url")
        or cfg.get("WAHA_BASE_URL")
        or "http://localhost:3001"
    ).strip().rstrip("/")

    api_key = (
        os.getenv("WAHA_API_KEY")
        or getattr(settings, "WAHA_API_KEY", "")
        or waha_cfg.get("api_key")
        or cfg.get("WAHA_API_KEY")
        or ""
    ).strip()

    session = (
        os.getenv("WAHA_SESSION")
        or getattr(settings, "WAHA_SESSION", "")
        or waha_cfg.get("session")
        or cfg.get("WAHA_SESSION")
        or "default"
    ).strip() or "default"

    country_code = (
        os.getenv("WAHA_DEFAULT_COUNTRY_CODE")
        or getattr(settings, "WAHA_DEFAULT_COUNTRY_CODE", "")
        or waha_cfg.get("default_country_code")
        or cfg.get("WAHA_DEFAULT_COUNTRY_CODE")
        or "91"
    ).strip().lstrip("+") or "91"

    enabled_raw = (
        os.getenv("WAHA_ENABLED")
        if os.getenv("WAHA_ENABLED") is not None
        else waha_cfg.get("enabled", cfg.get("WAHA_ENABLED", getattr(settings, "WAHA_ENABLED", True)))
    )
    enabled = _as_bool(enabled_raw, default=True)

    return {
        "enabled": enabled,
        "base_url": base_url,
        "api_key": api_key,
        "session": session,
        "default_country_code": country_code,
    }


def format_phone_number(phone: Optional[str], default_country_code: Optional[str] = None) -> Optional[str]:
    """
    Normalize a patient phone number for WAHA (`<country><number>` with no '+' or spaces).
    Returns None for empty or obvious placeholder numbers (e.g. '0000000000', '9999999999').
    """
    if not phone:
        return None

    raw = str(phone).strip()
    if not raw:
        return None

    # Allow already formatted WAHA chat IDs (e.g. 919876543210@c.us)
    if "@" in raw:
        local_part, _, domain = raw.partition("@")
        digits = re.sub(r"\D", "", local_part)
        if len(digits) < 10 or len(digits) > 15 or len(set(digits)) == 1:
            return None
        return f"{digits}@{domain}"

    digits = re.sub(r"\D", "", raw)
    if not digits:
        return None

    # Strip leading trunk zero on 11-digit numbers (e.g. 09876543210 -> 9876543210)
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]

    cc = (default_country_code or get_waha_config()["default_country_code"] or "91").lstrip("+")
    if len(digits) == 10 and cc:
        digits = f"{cc}{digits}"

    if len(digits) < 10 or len(digits) > 15:
        return None

    # Guard against dummy kiosk placeholder values like 0000000000 or 9999999999
    tail_10 = digits[-10:]
    if len(set(digits)) == 1 or len(set(tail_10)) == 1:
        return None

    return digits


def to_waha_chat_id(phone: Optional[str], default_country_code: Optional[str] = None) -> Optional[str]:
    """Convert a phone number into a WAHA chatId (`919876543210@c.us`)."""
    normalized = format_phone_number(phone, default_country_code=default_country_code)
    if not normalized:
        return None
    if "@" in normalized:
        return normalized
    return f"{normalized}@c.us"


def _waha_headers(api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["X-Api-Key"] = api_key
    return headers


def send_whatsapp_dm(
    user_phone_number: str,
    message_text: str,
    *,
    session: Optional[str] = None,
    timeout: float = 5.0,
) -> dict[str, Any]:
    """
    Send a WhatsApp text DM through WAHA `POST /api/sendText`.
    Safe to call synchronously or from background threads; never raises.
    """
    cfg = get_waha_config()
    if not cfg["enabled"]:
        return {
            "ok": False,
            "skipped": True,
            "reason": "WAHA integration is disabled",
        }

    chat_id = to_waha_chat_id(user_phone_number, default_country_code=cfg["default_country_code"])
    if not chat_id:
        return {
            "ok": False,
            "skipped": True,
            "reason": "Invalid or placeholder phone number",
        }

    text = (message_text or "").strip()
    if not text:
        return {
            "ok": False,
            "skipped": True,
            "reason": "Empty message text",
        }

    url = f"{cfg['base_url']}/api/sendText"
    payload = {
        "session": session or cfg["session"],
        "chatId": chat_id,
        "text": text,
    }

    try:
        resp = requests.post(
            url,
            headers=_waha_headers(cfg["api_key"]),
            json=payload,
            timeout=timeout,
        )
        content_type = resp.headers.get("content-type", "")
        if "application/json" in content_type:
            try:
                body: Any = resp.json()
            except ValueError:
                body = resp.text
        else:
            body = resp.text[:300]

        if resp.ok:
            print(f"[WAHA] SENT    {chat_id} -> HTTP {resp.status_code}")
            return {
                "ok": True,
                "status_code": resp.status_code,
                "chat_id": chat_id,
                "session": payload["session"],
                "response": body,
            }

        error_detail = f"WAHA HTTP {resp.status_code}"
        if resp.status_code == 404 and cfg["base_url"].endswith(":3000"):
            error_detail += " (Note: port 3000 is often used by MediVERSE Web UI; run WAHA on :3001 or a remote host)"

        print(f"[WAHA] FAILED  {chat_id} -> {error_detail}")
        return {
            "ok": False,
            "status_code": resp.status_code,
            "chat_id": chat_id,
            "error": error_detail,
            "response": body,
        }
    except requests.RequestException as exc:
        print(f"[WAHA] OFFLINE {chat_id} -> {exc}")
        return {
            "ok": False,
            "chat_id": chat_id,
            "error": str(exc),
        }


def send_whatsapp_dm_async(
    user_phone_number: str,
    message_text: str,
    *,
    session: Optional[str] = None,
) -> None:
    """Fire-and-forget WhatsApp DM on a daemon thread so API routes stay non-blocking."""
    threading.Thread(
        target=send_whatsapp_dm,
        args=(user_phone_number, message_text),
        kwargs={"session": session},
        daemon=True,
    ).start()


def check_waha_health(timeout: float = 2.5) -> dict[str, Any]:
    """Query WAHA `/api/sessions` to inspect connectivity and active WhatsApp session status."""
    cfg = get_waha_config()
    masked_key = f"***{cfg['api_key'][-4:]}" if len(cfg["api_key"]) >= 4 else ("***" if cfg["api_key"] else "")

    if not cfg["enabled"]:
        return {
            "enabled": False,
            "reachable": False,
            "base_url": cfg["base_url"],
            "session": cfg["session"],
            "api_key_configured": bool(cfg["api_key"]),
            "api_key_preview": masked_key,
            "sessions": [],
            "detail": "WAHA integration is disabled",
        }

    try:
        resp = requests.get(
            f"{cfg['base_url']}/api/sessions",
            headers=_waha_headers(cfg["api_key"]),
            timeout=timeout,
        )
        data = resp.json() if "application/json" in resp.headers.get("content-type", "") else []
        sessions = data if isinstance(data, list) else [data]
        return {
            "enabled": True,
            "reachable": resp.ok,
            "status_code": resp.status_code,
            "base_url": cfg["base_url"],
            "session": cfg["session"],
            "api_key_configured": bool(cfg["api_key"]),
            "api_key_preview": masked_key,
            "sessions": sessions,
            "detail": "Connected to WAHA" if resp.ok else f"WAHA returned HTTP {resp.status_code}",
        }
    except Exception as exc:
        return {
            "enabled": True,
            "reachable": False,
            "base_url": cfg["base_url"],
            "session": cfg["session"],
            "api_key_configured": bool(cfg["api_key"]),
            "api_key_preview": masked_key,
            "sessions": [],
            "detail": str(exc),
        }


# ── Rekov MediVERSE Message Templates ─────────────────────────────────────────

def build_registration_welcome_message(
    patient_name: str,
    department_name: Optional[str] = None,
    session_id: Optional[str] = None,
) -> str:
    name = (patient_name or "Patient").strip()
    lines = [
        f"Welcome to Rekov MediVERSE, {name}!",
        "Your registration details have been received by the hospital kiosk.",
    ]
    if department_name:
        lines.append(f"Selected Department: {department_name}")
    if session_id:
        lines.append(f"Session Ref: {session_id[:8].upper()}")
    lines.append("Please complete your check-in at the kiosk or wait for your token notification here.")
    return "\n".join(lines)


def build_ticket_confirmation_message(ticket: Any) -> str:
    """Format a QueueTicket check-in confirmation & digital receipt message."""
    patient_name = getattr(ticket, "patient_name", None) or "Patient"
    token_number = getattr(ticket, "token_number", None) or "N/A"
    department_name = getattr(ticket, "department_name", None) or "General Clinic"
    doctor_name = getattr(ticket, "doctor_name", None) or "Duty Specialist"
    room_number = getattr(ticket, "room_number", None) or "Desk A"
    priority = getattr(ticket, "priority_level", None) or "STANDARD"
    est_call = getattr(ticket, "estimated_call_time", None) or "~5-10 mins"
    total_fee = getattr(ticket, "total_fee", 0.0) or 0.0
    ticket_id = getattr(ticket, "ticket_id", None) or ""
    receipt_url = getattr(ticket, "receipt_pdf_url", None) or ""

    lines = [
        f"Rekov MediVERSE Check-In Confirmed!",
        f"Hello {patient_name}, your queue ticket is ready.",
        "",
        f"Token: {token_number}",
        f"Department: {department_name}",
        f"Doctor: {doctor_name}",
        f"Room: {room_number}",
        f"Priority: {priority}",
        f"Est. Call Time: {est_call}",
        f"Total Fee: Rs. {float(total_fee):.2f}",
    ]
    if ticket_id:
        lines.append(f"Ticket ID: {ticket_id}")
    if receipt_url and "YOUR_PROJECT" not in receipt_url:
        lines.append(f"Digital Receipt PDF: {receipt_url}")
    lines.append("")
    lines.append("We will notify you here on WhatsApp when your turn approaches.")
    return "\n".join(lines)


def build_upcoming_turn_message(ticket: Any) -> str:
    patient_name = getattr(ticket, "patient_name", None) or "Patient"
    token_number = getattr(ticket, "token_number", None) or "N/A"
    doctor_name = getattr(ticket, "doctor_name", None) or "Duty Specialist"
    room_number = getattr(ticket, "room_number", None) or "Consultation Room"
    return (
        f"Rekov MediVERSE Alert: Hello {patient_name}, your turn is upcoming in ~5 minutes!\n"
        f"Token: {token_number}\n"
        f"Doctor: {doctor_name}\n"
        f"Room: {room_number}\n"
        f"Please be ready near the consultation area."
    )


def build_now_calling_message(ticket: Any) -> str:
    patient_name = getattr(ticket, "patient_name", None) or "Patient"
    token_number = getattr(ticket, "token_number", None) or "N/A"
    doctor_name = getattr(ticket, "doctor_name", None) or "Duty Specialist"
    room_number = getattr(ticket, "room_number", None) or "Consultation Room"
    return (
        f"NOW CALLING - Token {token_number}\n"
        f"Hello {patient_name}, {doctor_name} is ready to see you now.\n"
        f"Please proceed to {room_number}."
    )


def send_registration_welcome_dm_async(
    phone: Optional[str],
    patient_name: str,
    department_name: Optional[str] = None,
    session_id: Optional[str] = None,
) -> None:
    if not phone:
        return
    msg = build_registration_welcome_message(
        patient_name=patient_name,
        department_name=department_name,
        session_id=session_id,
    )
    send_whatsapp_dm_async(phone, msg)


def send_ticket_confirmation_dm(ticket: Any) -> dict[str, Any]:
    phone = getattr(ticket, "patient_phone", None)
    if not phone:
        return {"ok": False, "skipped": True, "reason": "No patient phone on ticket"}
    msg = build_ticket_confirmation_message(ticket)
    return send_whatsapp_dm(phone, msg)


def send_ticket_confirmation_dm_async(ticket: Any) -> None:
    phone = getattr(ticket, "patient_phone", None)
    if not phone:
        return
    msg = build_ticket_confirmation_message(ticket)
    send_whatsapp_dm_async(phone, msg)


def send_upcoming_turn_dm(ticket: Any) -> dict[str, Any]:
    phone = getattr(ticket, "patient_phone", None)
    if not phone:
        return {"ok": False, "skipped": True, "reason": "No patient phone on ticket"}
    msg = build_upcoming_turn_message(ticket)
    return send_whatsapp_dm(phone, msg)


def send_now_calling_dm_async(ticket: Any) -> None:
    phone = getattr(ticket, "patient_phone", None)
    if not phone:
        return
    msg = build_now_calling_message(ticket)
    send_whatsapp_dm_async(phone, msg)
