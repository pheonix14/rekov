"""
WAHA (WhatsApp HTTP API) Integration Service for Rekov MediVERSE
================================================================
Uses `devlikeapro/waha` (`POST /api/sendText`) to send patient registration
confirmations, queue tokens, digital receipt links, and doctor turn alerts.
"""

from __future__ import annotations

import base64
import json
import mimetypes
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


def _clean_secret(value: Any) -> str:
    text = str(value or "").strip()
    upper = text.upper()
    if not text or upper.startswith("YOUR_") or text in {"your-waha-api-key", "your-secret-api-key", "http://your-server-ip:3000"}:
        return ""
    return text


def get_wp_config_path() -> Path:
    override = os.getenv("WP_CONFIG_FILE", "").strip()
    if override:
        return Path(override)
    for cand in (_ROOT_DIR / "wp.json", _BACKEND_DIR / "wp.json"):
        if cand.is_file():
            return cand
    return _ROOT_DIR / "wp.json"


def load_wp_config() -> dict[str, Any]:
    """Load dynamic WhatsApp settings from wp.json when present."""
    path = get_wp_config_path()
    if not path.is_file():
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def get_active_whatsapp_provider(wp: Optional[dict[str, Any]] = None) -> str:
    """Resolve active WhatsApp delivery backend: 'meta_cloud', 'twilio', or 'waha'."""
    wp_data = wp if wp is not None else load_wp_config()
    explicit = str(wp_data.get("provider") or "").strip().lower()
    if explicit in {"meta_cloud", "twilio", "waha"}:
        return explicit

    meta = wp_data.get("meta_cloud", {}) if isinstance(wp_data.get("meta_cloud"), dict) else {}
    if _as_bool(meta.get("enabled"), default=False) and _clean_secret(meta.get("phone_number_id")) and _clean_secret(meta.get("access_token")):
        return "meta_cloud"

    twilio = wp_data.get("twilio", {}) if isinstance(wp_data.get("twilio"), dict) else {}
    if _as_bool(twilio.get("enabled"), default=False) and _clean_secret(twilio.get("account_sid")) and _clean_secret(twilio.get("auth_token")):
        return "twilio"

    return "waha"


def get_waha_config() -> dict[str, Any]:
    """Resolve WAHA configuration dynamically from wp.json, env vars, and config.json."""
    cfg = settings.CONFIG if isinstance(settings.CONFIG, dict) else {}
    waha_cfg = cfg.get("waha", {}) if isinstance(cfg.get("waha"), dict) else {}
    wp = load_wp_config()
    wp_waha = wp.get("waha", {}) if isinstance(wp.get("waha"), dict) else {}

    base_url = (
        _clean_secret(wp_waha.get("base_url"))
        or _clean_secret(wp.get("waha_base_url"))
        or os.getenv("WAHA_BASE_URL")
        or getattr(settings, "WAHA_BASE_URL", "")
        or waha_cfg.get("base_url")
        or cfg.get("WAHA_BASE_URL")
        or "http://localhost:3001"
    ).strip().rstrip("/")

    api_key = (
        _clean_secret(wp_waha.get("api_key"))
        or _clean_secret(wp.get("waha_api_key"))
        or os.getenv("WAHA_API_KEY")
        or getattr(settings, "WAHA_API_KEY", "")
        or waha_cfg.get("api_key")
        or cfg.get("WAHA_API_KEY")
        or ""
    ).strip()

    session = (
        _clean_secret(wp_waha.get("session"))
        or _clean_secret(wp.get("waha_session"))
        or os.getenv("WAHA_SESSION")
        or getattr(settings, "WAHA_SESSION", "")
        or waha_cfg.get("session")
        or cfg.get("WAHA_SESSION")
        or "default"
    ).strip() or "default"

    country_code = (
        _clean_secret(wp_waha.get("default_country_code"))
        or _clean_secret(wp.get("default_country_code"))
        or os.getenv("WAHA_DEFAULT_COUNTRY_CODE")
        or getattr(settings, "WAHA_DEFAULT_COUNTRY_CODE", "")
        or waha_cfg.get("default_country_code")
        or cfg.get("WAHA_DEFAULT_COUNTRY_CODE")
        or "91"
    ).strip().lstrip("+") or "91"

    enabled_raw = (
        wp_waha.get("enabled")
        if "enabled" in wp_waha
        else (
            os.getenv("WAHA_ENABLED")
            if os.getenv("WAHA_ENABLED") is not None
            else waha_cfg.get("enabled", cfg.get("WAHA_ENABLED", getattr(settings, "WAHA_ENABLED", True)))
        )
    )
    enabled = _as_bool(enabled_raw, default=True)

    return {
        "enabled": enabled,
        "base_url": base_url,
        "api_key": api_key,
        "session": session,
        "default_country_code": country_code,
        "provider": get_active_whatsapp_provider(wp),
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


def _send_meta_cloud_dm(digits: str, text: str, wp: dict[str, Any], timeout: float = 10.0) -> dict[str, Any]:
    meta = wp.get("meta_cloud", {}) if isinstance(wp.get("meta_cloud"), dict) else {}
    phone_id = _clean_secret(meta.get("phone_number_id"))
    token = _clean_secret(meta.get("access_token"))
    version = str(meta.get("api_version") or "v21.0").strip() or "v21.0"
    if not phone_id or not token:
        return {"ok": False, "skipped": True, "reason": "meta_cloud phone_number_id/access_token not set in wp.json"}

    url = f"https://graph.facebook.com/{version}/{phone_id}/messages"
    payload = {
        "messaging_product": "whatsapp",
        "to": digits,
        "type": "text",
        "text": {"body": text},
    }
    try:
        resp = requests.post(
            url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json=payload,
            timeout=timeout,
        )
        body = resp.json() if "application/json" in resp.headers.get("content-type", "") else resp.text[:300]
        if resp.ok:
            print(f"[WHATSAPP] META SENT {digits} -> HTTP {resp.status_code}")
            return {"ok": True, "provider": "meta_cloud", "status_code": resp.status_code, "chat_id": digits, "response": body}
        return {"ok": False, "provider": "meta_cloud", "status_code": resp.status_code, "chat_id": digits, "error": f"Meta HTTP {resp.status_code}", "response": body}
    except requests.RequestException as exc:
        return {"ok": False, "provider": "meta_cloud", "chat_id": digits, "error": str(exc)}


def _send_twilio_dm(digits: str, text: str, wp: dict[str, Any], timeout: float = 10.0) -> dict[str, Any]:
    tw = wp.get("twilio", {}) if isinstance(wp.get("twilio"), dict) else {}
    sid = _clean_secret(tw.get("account_sid"))
    token = _clean_secret(tw.get("auth_token"))
    from_num = _clean_secret(tw.get("from_whatsapp"))
    if not sid or not token or not from_num:
        return {"ok": False, "skipped": True, "reason": "twilio account_sid/auth_token/from_whatsapp not set in wp.json"}

    from_addr = from_num if from_num.startswith("whatsapp:") else f"whatsapp:{from_num}"
    to_addr = f"whatsapp:+{digits.lstrip('+')}"
    url = f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json"
    try:
        resp = requests.post(
            url,
            auth=(sid, token),
            data={"From": from_addr, "To": to_addr, "Body": text},
            timeout=timeout,
        )
        body = resp.json() if "application/json" in resp.headers.get("content-type", "") else resp.text[:300]
        if resp.ok:
            print(f"[WHATSAPP] TWILIO SENT {to_addr} -> HTTP {resp.status_code}")
            return {"ok": True, "provider": "twilio", "status_code": resp.status_code, "chat_id": to_addr, "response": body}
        return {"ok": False, "provider": "twilio", "status_code": resp.status_code, "chat_id": to_addr, "error": f"Twilio HTTP {resp.status_code}", "response": body}
    except requests.RequestException as exc:
        return {"ok": False, "provider": "twilio", "chat_id": to_addr, "error": str(exc)}


def send_whatsapp_dm(
    user_phone_number: str,
    message_text: str,
    *,
    session: Optional[str] = None,
    timeout: float = 5.0,
) -> dict[str, Any]:
    """
    Send a WhatsApp text DM via active provider in wp.json (`meta_cloud`, `twilio`, or `waha`).
    Safe to call synchronously or from background threads; never raises.
    """
    wp = load_wp_config()
    cfg = get_waha_config()
    text = (message_text or "").strip()
    if not text:
        return {
            "ok": False,
            "skipped": True,
            "reason": "Empty message text",
        }

    provider = get_active_whatsapp_provider(wp)
    if provider in {"meta_cloud", "twilio"}:
        digits = format_phone_number(user_phone_number, default_country_code=cfg["default_country_code"])
        if not digits:
            return {"ok": False, "skipped": True, "reason": "Invalid or placeholder phone number"}
        digits_only = digits.split("@", 1)[0]
        if provider == "meta_cloud":
            return _send_meta_cloud_dm(digits_only, text, wp, timeout=max(timeout, 10.0))
        return _send_twilio_dm(digits_only, text, wp, timeout=max(timeout, 10.0))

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


def send_whatsapp_file(
    user_phone_number: str,
    file_path: str,
    caption: str = "",
    *,
    filename: Optional[str] = None,
    session: Optional[str] = None,
    timeout: float = 10.0,
) -> dict[str, Any]:
    """
    Send a real PDF/image/document attachment through WAHA `POST /api/sendFile`.
    Encodes local disk bytes as base64 so WAHA can deliver even on private LANs.
    """
    cfg = get_waha_config()
    if not cfg["enabled"]:
        return {"ok": False, "skipped": True, "reason": "WAHA integration is disabled"}

    chat_id = to_waha_chat_id(user_phone_number, default_country_code=cfg["default_country_code"])
    if not chat_id:
        return {"ok": False, "skipped": True, "reason": "Invalid or placeholder phone number"}

    fp = Path(file_path)
    if not fp.is_file():
        return {"ok": False, "skipped": True, "reason": f"File not found: {file_path}"}

    try:
        raw_bytes = fp.read_bytes()
        resolved_name = filename or fp.name
        mime, _ = mimetypes.guess_type(resolved_name)
        mime = mime or "application/octet-stream"
        b64_data = base64.b64encode(raw_bytes).decode("ascii")
        url = f"{cfg['base_url']}/api/sendFile"
        payload = {
            "session": session or cfg["session"],
            "chatId": chat_id,
            "file": {
                "mimetype": mime,
                "filename": resolved_name,
                "data": b64_data,
            },
            "caption": caption or "",
        }
        resp = requests.post(
            url,
            headers=_waha_headers(cfg["api_key"]),
            json=payload,
            timeout=timeout,
        )
        if resp.ok:
            print(f"[WAHA] FILE SENT {chat_id} -> {resolved_name} ({mime})")
            return {"ok": True, "status_code": resp.status_code, "chat_id": chat_id, "filename": resolved_name}
        print(f"[WAHA] FILE FAIL {chat_id} -> HTTP {resp.status_code} ({resolved_name})")
        return {"ok": False, "status_code": resp.status_code, "chat_id": chat_id, "filename": resolved_name, "error": resp.text[:200]}
    except Exception as exc:
        print(f"[WAHA] FILE ERR  {chat_id} -> {exc}")
        return {"ok": False, "chat_id": chat_id, "filename": filename or fp.name, "error": str(exc)}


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


def start_waha_session(session: Optional[str] = None, timeout: float = 10.0) -> dict[str, Any]:
    """Start (or ensure started) a WAHA session via `POST /api/sessions/start`."""
    cfg = get_waha_config()
    if not cfg["enabled"]:
        return {"ok": False, "skipped": True, "reason": "WAHA integration is disabled"}

    target_session = session or cfg["session"]
    try:
        resp = requests.post(
            f"{cfg['base_url']}/api/sessions/start",
            headers=_waha_headers(cfg["api_key"]),
            json={"name": target_session},
            timeout=timeout,
        )
        body = resp.json() if "application/json" in resp.headers.get("content-type", "") else {"raw": resp.text[:300]}
        return {"ok": resp.ok, "status_code": resp.status_code, "session": target_session, "response": body}
    except Exception as exc:
        return {"ok": False, "session": target_session, "error": str(exc)}


def get_waha_qr_png(session: Optional[str] = None, timeout: float = 10.0) -> tuple[bool, Any, int]:
    """Fetch the live QR PNG bytes for `session` from WAHA `/api/{session}/auth/qr`."""
    cfg = get_waha_config()
    if not cfg["enabled"]:
        return False, {"error": "WAHA integration is disabled"}, 503

    target_session = session or cfg["session"]
    headers = {}
    if cfg["api_key"]:
        headers["X-Api-Key"] = cfg["api_key"]
    headers["Accept"] = "image/png"

    try:
        resp = requests.get(
            f"{cfg['base_url']}/api/{target_session}/auth/qr?format=image",
            headers=headers,
            timeout=timeout,
        )
        if resp.ok and "image" in resp.headers.get("content-type", ""):
            return True, resp.content, resp.status_code
        detail = resp.json() if "application/json" in resp.headers.get("content-type", "") else {"detail": resp.text[:300]}
        return False, detail, resp.status_code
    except Exception as exc:
        return False, {"error": str(exc)}, 502


def request_waha_pairing_code(phone_number: Optional[str] = None, session: Optional[str] = None, timeout: float = 10.0) -> dict[str, Any]:
    """Request an 8-digit WhatsApp pairing code for `pairing_phone` via WAHA."""
    wp = load_wp_config()
    cfg = get_waha_config()
    wp_waha = wp.get("waha", {}) if isinstance(wp.get("waha"), dict) else {}
    target_phone = format_phone_number(
        phone_number or wp_waha.get("pairing_phone"),
        default_country_code=cfg["default_country_code"],
    )
    if not target_phone:
        return {"ok": False, "skipped": True, "reason": "No valid pairing phone number configured in wp.json"}

    digits = target_phone.split("@", 1)[0]
    target_session = session or cfg["session"]
    try:
        resp = requests.post(
            f"{cfg['base_url']}/api/{target_session}/auth/request-code",
            headers=_waha_headers(cfg["api_key"]),
            json={"phoneNumber": digits},
            timeout=timeout,
        )
        body = resp.json() if "application/json" in resp.headers.get("content-type", "") else {"raw": resp.text[:300]}
        return {"ok": resp.ok, "status_code": resp.status_code, "phone_number": digits, "response": body}
    except Exception as exc:
        return {"ok": False, "phone_number": digits, "error": str(exc)}


def send_wp_json_test() -> dict[str, Any]:
    """Send the test message configured inside wp.json."""
    wp = load_wp_config()
    test_cfg = wp.get("test", {}) if isinstance(wp.get("test"), dict) else {}
    phone = str(test_cfg.get("phone_number") or "").strip()
    message = str(test_cfg.get("message") or "Hello from Rekov MediVERSE!").strip()
    if not phone:
        return {"ok": False, "skipped": True, "reason": "test.phone_number is empty in wp.json"}
    return send_whatsapp_dm(phone, message)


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


def build_stepped_back_message(ticket: Any, promoted_token: str) -> str:
    patient_name = getattr(ticket, "patient_name", None) or "Patient"
    token_number = getattr(ticket, "token_number", None) or "N/A"
    room_number = getattr(ticket, "room_number", None) or "Consultation Room"
    return (
        f"Rekov MediVERSE Update: Hello {patient_name}, we missed you after 5 calls for {token_number}.\n"
        f"{promoted_token} is now being called at #1, and your token ({token_number}) moved to #2.\n"
        f"Please reach {room_number} immediately to be called right after."
    )


def send_stepped_back_dm_async(ticket: Any, promoted_token: str) -> None:
    phone = getattr(ticket, "patient_phone", None)
    if not phone:
        return
    msg = build_stepped_back_message(ticket, promoted_token)
    send_whatsapp_dm_async(phone, msg)
