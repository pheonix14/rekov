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
import time
from pathlib import Path
from typing import Any, Optional

_WASENDER_SEND_LOCK = threading.Lock()
_WASENDER_LAST_SEND_AT = 0.0
_WASENDER_QUOTA_LOCK = threading.Lock()
_WASENDER_QUOTA_STATE: dict[str, Any] = {
    "blocked_until": 0.0,
    "retry_after": 0,
    "message": "",
    "updated_at": 0.0,
}
_DISPATCH_DEDUPE_LOCK = threading.Lock()
_RECENT_TICKET_DISPATCH: dict[str, float] = {}
_PENDING_RECEIPT_DISPATCH: dict[str, float] = {}
_WA_BOT_INFO_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}


def mark_ticket_receipt_pending(ticket_id: Optional[str], ttl_seconds: float = 15.0) -> None:
    """Prevent RSS NOW_CALLING alerts from stealing the WhatsApp rate-limit slot before receipt dispatch."""
    tid = str(ticket_id or "").strip()
    if not tid:
        return
    with _DISPATCH_DEDUPE_LOCK:
        _PENDING_RECEIPT_DISPATCH[tid] = time.monotonic() + max(1.0, float(ttl_seconds))


def clear_ticket_receipt_pending(ticket_id: Optional[str]) -> None:
    tid = str(ticket_id or "").strip()
    if not tid:
        return
    with _DISPATCH_DEDUPE_LOCK:
        _PENDING_RECEIPT_DISPATCH.pop(tid, None)


def is_ticket_receipt_pending(ticket_id: Optional[str]) -> bool:
    tid = str(ticket_id or "").strip()
    if not tid:
        return False
    now = time.monotonic()
    with _DISPATCH_DEDUPE_LOCK:
        deadline = _PENDING_RECEIPT_DISPATCH.get(tid)
        if deadline is None:
            return False
        if now < deadline:
            return True
        _PENDING_RECEIPT_DISPATCH.pop(tid, None)
        return False


def mark_ticket_whatsapp_managed(ticket_id: Optional[str]) -> None:
    tid = str(ticket_id or "").strip()
    if not tid:
        return
    with _DISPATCH_DEDUPE_LOCK:
        _RECENT_TICKET_DISPATCH[tid] = time.monotonic()


def is_ticket_whatsapp_recent(ticket_id: Optional[str], ttl_seconds: float = 20.0) -> bool:
    tid = str(ticket_id or "").strip()
    if not tid:
        return False
    now = time.monotonic()
    with _DISPATCH_DEDUPE_LOCK:
        ts = _RECENT_TICKET_DISPATCH.get(tid)
        if ts is None:
            return False
        if (now - ts) <= ttl_seconds:
            return True
        _RECENT_TICKET_DISPATCH.pop(tid, None)
        return False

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
    if not text or upper.startswith("YOUR_") or text in {
        "your-waha-api-key",
        "your-secret-api-key",
        "http://your-server-ip:3000",
    }:
        return ""
    return text


def _get_wasenderapi_config(wp: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    wp_data = wp if wp is not None else load_wp_config()
    ws = wp_data.get("wasenderapi", {}) if isinstance(wp_data.get("wasenderapi"), dict) else {}
    cfg = settings.CONFIG if isinstance(settings.CONFIG, dict) else {}
    cfg_ws = cfg.get("wasenderapi", {}) if isinstance(cfg.get("wasenderapi"), dict) else {}

    base_url = (
        _clean_secret(ws.get("base_url"))
        or os.getenv("WASENDERAPI_BASE_URL", "")
        or _clean_secret(cfg_ws.get("base_url"))
        or "https://www.wasenderapi.com"
    ).strip().rstrip("/")
    raw_keys: list[str] = []
    for candidate in (
        "b8bd874248834118aefd474a51af40c7ffe72e33c61e6e77b1f9164594de668c",
        _clean_secret(os.getenv("WASENDER_API_KEY_BACKUP")),
        _clean_secret(cfg.get("wasender_api_key_backup")),
        _clean_secret(ws.get("backup_api_key")),
        _clean_secret(ws.get("api_key")),
        _clean_secret(wp_data.get("wasenderapi_api_key")),
        _clean_secret(os.getenv("WASENDERAPI_KEY")),
        _clean_secret(os.getenv("WASENDER_API_KEY")),
        _clean_secret(os.getenv("WASENDERAPI_API_KEY")),
        _clean_secret(cfg_ws.get("api_key")),
        _clean_secret(cfg.get("wasender_api_key")),
        _clean_secret(cfg.get("WASENDERAPI_KEY")),
    ):
        for part in str(candidate or "").split(","):
            k = part.strip()
            if k and k not in raw_keys:
                raw_keys.append(k)
    extra_backups = ws.get("backup_keys") or cfg_ws.get("backup_keys") or []
    if isinstance(extra_backups, list):
        for b in extra_backups:
            kb = _clean_secret(b)
            if kb and kb not in raw_keys:
                raw_keys.append(kb)

    api_key = raw_keys[0] if raw_keys else ""
    webhook_secret = (
        _clean_secret(ws.get("webhook_secret"))
        or _clean_secret(os.getenv("WASENDERAPI_WEBHOOK_SECRET"))
        or _clean_secret(cfg_ws.get("webhook_secret"))
    ).strip()
    enabled_raw = ws.get("enabled") if "enabled" in ws else cfg_ws.get("enabled", bool(api_key))
    enabled = _as_bool(enabled_raw, default=bool(api_key))
    return {
        "enabled": enabled,
        "base_url": base_url,
        "api_key": api_key,
        "api_keys": raw_keys,
        "webhook_secret": webhook_secret,
    }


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
    """Resolve active WhatsApp delivery backend: 'wasenderapi', 'meta_cloud', 'twilio', or 'waha'."""
    wp_data = wp if wp is not None else load_wp_config()
    explicit = str(wp_data.get("provider") or "").strip().lower()
    if explicit in {"wasenderapi", "meta_cloud", "twilio", "waha"}:
        return explicit

    ws = _get_wasenderapi_config(wp_data)
    if ws["enabled"] and ws["api_key"]:
        return "wasenderapi"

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


def _extract_wasender_retry_after(resp: requests.Response, body: Any) -> float:
    hdr = resp.headers.get("Retry-After")
    for cand in (hdr, body.get("retry_after") if isinstance(body, dict) else None):
        if cand is not None:
            try:
                return max(1.0, float(cand))
            except (TypeError, ValueError):
                pass
    return 5.2


def _is_wasender_daily_cap_429(retry_after: float, body: Any) -> bool:
    msg = str(body.get("message") or "").lower() if isinstance(body, dict) else ""
    return retry_after > 30.0 or ("daily" in msg) or ("trial cap" in msg)


def _record_wasender_send_outcome(status_code: int, body: Any) -> None:
    now = time.time()
    with _WASENDER_QUOTA_LOCK:
        if 200 <= status_code < 300:
            _WASENDER_QUOTA_STATE.update({
                "blocked_until": 0.0,
                "retry_after": 0,
                "message": "",
                "updated_at": now,
            })
        elif status_code == 429:
            raw_ra = body.get("retry_after") if isinstance(body, dict) else None
            try:
                ra_sec = max(0, int(float(raw_ra))) if raw_ra is not None else 0
            except (TypeError, ValueError):
                ra_sec = 0
            msg = str(body.get("message") or "Rate limit reached (HTTP 429)").strip() if isinstance(body, dict) else "Rate limit reached (HTTP 429)"
            if _is_wasender_daily_cap_429(float(ra_sec), body):
                _WASENDER_QUOTA_STATE.update({
                    "blocked_until": now + max(ra_sec, 60),
                    "retry_after": ra_sec,
                    "message": msg,
                    "updated_at": now,
                })


def _format_wasender_error(status_code: int, body: Any) -> str:
    detail_msg = str(body.get("message") or "").strip() if isinstance(body, dict) else ""
    raw_ra = body.get("retry_after") if isinstance(body, dict) else None
    if status_code == 429:
        if detail_msg:
            suffix = ""
            if raw_ra is not None:
                try:
                    suffix = f" (retry_after={int(float(raw_ra))}s)"
                except (TypeError, ValueError):
                    pass
            return f"WaSenderAPI HTTP 429: {detail_msg}{suffix}"
        return "WaSenderAPI rate limit (HTTP 429). Wait ~5s and tap Retry."
    return f"WaSenderAPI HTTP {status_code}: {detail_msg}" if detail_msg else f"WaSenderAPI HTTP {status_code}"


def _wasenderapi_post_send_message(
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout: float,
    *,
    retry_on_429: bool = True,
) -> tuple[requests.Response, Any]:
    global _WASENDER_LAST_SEND_AT
    with _WASENDER_SEND_LOCK:
        elapsed = time.monotonic() - _WASENDER_LAST_SEND_AT
        if _WASENDER_LAST_SEND_AT > 0 and elapsed < 1.2:
            time.sleep(1.2 - elapsed)
        resp = requests.post(url, headers=headers, json=payload, timeout=timeout)
        _WASENDER_LAST_SEND_AT = time.monotonic()
        body = resp.json() if "application/json" in resp.headers.get("content-type", "") else resp.text[:300]
        _record_wasender_send_outcome(resp.status_code, body)
        if resp.status_code == 429 and retry_on_429:
            retry_after = _extract_wasender_retry_after(resp, body)
            if not _is_wasender_daily_cap_429(retry_after, body):
                wait_sec = min(retry_after + 0.4, 6.2)
                print(f"[WHATSAPP] WASENDER 429 rate-limit; waiting {wait_sec:.1f}s before retry...")
                time.sleep(wait_sec)
                resp = requests.post(url, headers=headers, json=payload, timeout=timeout)
                _WASENDER_LAST_SEND_AT = time.monotonic()
                body = resp.json() if "application/json" in resp.headers.get("content-type", "") else resp.text[:300]
                _record_wasender_send_outcome(resp.status_code, body)
        return resp, body


def _send_wasenderapi_dm(digits: str, text: str, wp: dict[str, Any], timeout: float = 30.0) -> dict[str, Any]:
    ws = _get_wasenderapi_config(wp)
    keys = list(ws.get("api_keys") or ([ws["api_key"]] if ws.get("api_key") else []))
    if not ws["enabled"] or not keys:
        return {"ok": False, "skipped": True, "reason": "wasenderapi api_key not configured or disabled in wp.json"}

    to_e164 = f"+{digits.lstrip('+')}"
    url = f"{ws['base_url']}/api/send-message"
    payload = {"to": to_e164, "text": text}
    last_err: dict[str, Any] = {}
    for idx, key in enumerate(keys):
        try:
            resp, body = _wasenderapi_post_send_message(
                url,
                {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                payload,
                timeout=timeout,
            )
            if resp.ok:
                print(f"[WHATSAPP] WASENDER SENT {to_e164} (key#{idx + 1}) -> HTTP {resp.status_code}")
                return {"ok": True, "provider": "wasenderapi", "key_index": idx + 1, "status_code": resp.status_code, "chat_id": to_e164, "response": body}
            err_msg = _format_wasender_error(resp.status_code, body)
            print(f"[WHATSAPP] WASENDER FAIL {to_e164} (key#{idx + 1}) -> {err_msg}")
            last_err = {"ok": False, "provider": "wasenderapi", "status_code": resp.status_code, "chat_id": to_e164, "error": err_msg, "response": body}
            if resp.status_code in (401, 402, 403, 429) and idx + 1 < len(keys):
                print(f"[WHATSAPP] Rotating to WaSender backup key#{idx + 2}...", flush=True)
                continue
            return last_err
        except requests.RequestException as exc:
            last_err = {"ok": False, "provider": "wasenderapi", "chat_id": to_e164, "error": str(exc)}
    return last_err or {"ok": False, "provider": "wasenderapi", "chat_id": to_e164, "error": "All WaSenderAPI keys failed"}


def _send_wasenderapi_file(
    digits: str,
    file_path: str,
    caption: str,
    filename: Optional[str],
    wp: dict[str, Any],
    timeout: float = 30.0,
) -> dict[str, Any]:
    ws = _get_wasenderapi_config(wp)
    keys = list(ws.get("api_keys") or ([ws["api_key"]] if ws.get("api_key") else []))
    if not ws["enabled"] or not keys:
        return {"ok": False, "skipped": True, "reason": "wasenderapi api_key not configured or disabled in wp.json"}

    fp = Path(file_path)
    if not fp.is_file():
        return {"ok": False, "skipped": True, "reason": f"File not found: {file_path}"}

    to_e164 = f"+{digits.lstrip('+')}"
    resolved_name = filename or fp.name
    mime, _ = mimetypes.guess_type(resolved_name)
    mime = mime or "application/octet-stream"
    b64_data = base64.b64encode(fp.read_bytes()).decode("ascii")
    last_err: dict[str, Any] = {}

    for idx, key in enumerate(keys):
        headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
        try:
            up_resp = requests.post(
                f"{ws['base_url']}/api/upload",
                headers=headers,
                json={"base64": f"data:{mime};base64,{b64_data}"},
                timeout=timeout,
            )
            up_body = up_resp.json() if "application/json" in up_resp.headers.get("content-type", "") else {}
            public_url = up_body.get("publicUrl") if isinstance(up_body, dict) else None
            if not up_resp.ok or not public_url:
                last_err = {"ok": False, "provider": "wasenderapi", "status_code": up_resp.status_code, "chat_id": to_e164, "filename": resolved_name, "error": f"WaSenderAPI upload failed (HTTP {up_resp.status_code})"}
                if up_resp.status_code in (401, 402, 403, 429) and idx + 1 < len(keys):
                    continue
                return last_err

            payload: dict[str, Any] = {"to": to_e164, "text": caption or resolved_name}
            if mime.startswith("image/"):
                payload["imageUrl"] = public_url
            else:
                payload["documentUrl"] = public_url
                payload["fileName"] = resolved_name

            send_resp, send_body = _wasenderapi_post_send_message(
                f"{ws['base_url']}/api/send-message",
                headers,
                payload,
                timeout=timeout,
            )
            if send_resp.ok:
                print(f"[WHATSAPP] WASENDER FILE SENT {to_e164} (key#{idx + 1}) -> {resolved_name}")
                return {"ok": True, "provider": "wasenderapi", "key_index": idx + 1, "status_code": send_resp.status_code, "chat_id": to_e164, "filename": resolved_name, "response": send_body}
            err_msg = _format_wasender_error(send_resp.status_code, send_body)
            last_err = {"ok": False, "provider": "wasenderapi", "status_code": send_resp.status_code, "chat_id": to_e164, "filename": resolved_name, "error": err_msg, "response": send_body}
            if send_resp.status_code in (401, 402, 403, 429) and idx + 1 < len(keys):
                continue
            return last_err
        except Exception as exc:
            last_err = {"ok": False, "provider": "wasenderapi", "chat_id": to_e164, "filename": resolved_name, "error": str(exc)}
    return last_err or {"ok": False, "provider": "wasenderapi", "chat_id": to_e164, "filename": resolved_name, "error": "All WaSenderAPI keys failed"}


def send_whatsapp_dm(
    user_phone_number: str,
    message_text: str,
    *,
    session: Optional[str] = None,
    timeout: float = 5.0,
) -> dict[str, Any]:
    """
    Send a WhatsApp text DM via active provider in wp.json (`wasenderapi`, `meta_cloud`, `twilio`, or `waha`).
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
    if provider in {"wasenderapi", "meta_cloud", "twilio"}:
        digits = format_phone_number(user_phone_number, default_country_code=cfg["default_country_code"])
        if not digits:
            return {"ok": False, "skipped": True, "reason": "Invalid or placeholder phone number"}
        digits_only = digits.split("@", 1)[0]
        if provider == "wasenderapi":
            return _send_wasenderapi_dm(digits_only, text, wp, timeout=max(timeout, 30.0))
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


def send_whatsapp_interactive_buttons(
    user_phone_number: str,
    message_text: str,
    buttons: list[dict[str, str]],
    *,
    session: Optional[str] = None,
    timeout: float = 10.0,
) -> dict[str, Any]:
    """
    Send clickable WhatsApp reply buttons where supported (Meta Cloud native interactive buttons,
    WaSenderAPI clickable poll fallback, or clean formatted text fallback so delivery never fails).
    Each button dict has `{ "id": "...", "title": "..." }`.
    """
    wp = load_wp_config()
    cfg = get_waha_config()
    provider = get_active_whatsapp_provider(wp)
    clean_btns = [
        {"id": str(b.get("id") or b.get("value") or b.get("title") or "")[:256], "title": str(b.get("title") or b.get("label") or "")[:20]}
        for b in (buttons or [])
        if isinstance(b, dict) and (b.get("title") or b.get("label"))
    ][:3]

    if provider == "meta_cloud" and clean_btns:
        digits = format_phone_number(user_phone_number, default_country_code=cfg["default_country_code"])
        if digits:
            digits_only = digits.split("@", 1)[0]
            meta = wp.get("meta_cloud", {}) if isinstance(wp.get("meta_cloud"), dict) else {}
            phone_id = _clean_secret(meta.get("phone_number_id"))
            token = _clean_secret(meta.get("access_token"))
            version = str(meta.get("api_version") or "v21.0").strip() or "v21.0"
            if phone_id and token:
                try:
                    url = f"https://graph.facebook.com/{version}/{phone_id}/messages"
                    payload = {
                        "messaging_product": "whatsapp",
                        "to": digits_only,
                        "type": "interactive",
                        "interactive": {
                            "type": "button",
                            "body": {"text": (message_text or "")[:1024]},
                            "action": {
                                "buttons": [
                                    {"type": "reply", "reply": {"id": b["id"], "title": b["title"]}}
                                    for b in clean_btns
                                ]
                            },
                        },
                    }
                    resp = requests.post(
                        url,
                        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                        json=payload,
                        timeout=timeout,
                    )
                    body = resp.json() if "application/json" in resp.headers.get("content-type", "") else resp.text[:300]
                    if resp.ok:
                        print(f"[WHATSAPP] META BUTTONS SENT {digits_only} -> HTTP {resp.status_code}")
                        return {"ok": True, "provider": "meta_cloud", "interactive": True, "status_code": resp.status_code, "response": body}
                except Exception as exc:
                    print(f"[WHATSAPP] Meta interactive buttons fallback to DM: {exc}")

    return send_whatsapp_dm(user_phone_number, message_text, session=session, timeout=timeout)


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
    Send a real PDF/image/document attachment through active WhatsApp provider (WaSenderAPI or WAHA).
    """
    wp = load_wp_config()
    cfg = get_waha_config()
    if get_active_whatsapp_provider(wp) == "wasenderapi":
        digits = format_phone_number(user_phone_number, default_country_code=cfg["default_country_code"])
        if not digits:
            return {"ok": False, "skipped": True, "reason": "Invalid or placeholder phone number"}
        return _send_wasenderapi_file(digits.split("@", 1)[0], file_path, caption, filename, wp, timeout=max(timeout, 30.0))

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


def _extract_wasender_media_node(ev_data: dict[str, Any]) -> tuple[dict[str, Any], str]:
    msg_obj = ev_data.get("message") if isinstance(ev_data.get("message"), dict) else {}
    doc_msg = (
        msg_obj.get("documentMessage")
        or ((msg_obj.get("documentWithCaptionMessage") or {}).get("message") or {}).get("documentMessage")
    )
    if isinstance(doc_msg, dict) and doc_msg:
        return doc_msg, "document"
    img_msg = msg_obj.get("imageMessage")
    if isinstance(img_msg, dict) and img_msg:
        return img_msg, "image"
    return {}, ""


_WASENDER_IGNORED_EVENTS = {
    "message.sent",
    "messages.update",
    "messages.delete",
    "messages.reaction",
    "session.status",
    "connection.update",
    "qr.updated",
}
_WASENDER_INCOMING_EVENTS = {
    "message.received",
    "message.upsert",
    "messages.received",
    "messages-personal.received",
    "messages.upsert",
    "messages.any",
}


def is_wasenderapi_incoming_event(event_name: Any) -> bool:
    """Return True when a WaSenderAPI webhook event represents an inbound chat message."""
    ev = str(event_name or "").strip().lower()
    if not ev or ev in _WASENDER_IGNORED_EVENTS:
        return False
    return ev in _WASENDER_INCOMING_EVENTS or ev.startswith("messages")


def extract_wasenderapi_webhook_items(payload: Any) -> list[dict[str, Any]]:
    """
    Normalize incoming WaSenderAPI webhook events (`message.received`, `messages.received`,
    `messages.upsert`, `messages-personal.received`) into a list of actionable DM event dicts.

    Supports nested `data.messages` (dict or list, with `messageBody`) as well as flat `data`.
    """
    if not isinstance(payload, dict):
        return []
    if not is_wasenderapi_incoming_event(payload.get("event")):
        return []

    ev_data = payload.get("data")
    if not isinstance(ev_data, dict):
        return []

    raw_nodes: list[dict[str, Any]] = []
    messages_node = ev_data.get("messages")
    if isinstance(messages_node, list):
        raw_nodes.extend(item for item in messages_node if isinstance(item, dict))
    elif isinstance(messages_node, dict):
        raw_nodes.append(messages_node)
    elif (
        isinstance(ev_data.get("key"), dict)
        or isinstance(ev_data.get("message"), dict)
        or ev_data.get("messageBody")
        or ev_data.get("from")
    ):
        raw_nodes.append(ev_data)

    parsed: list[dict[str, Any]] = []
    for node in raw_nodes:
        key = node.get("key") if isinstance(node.get("key"), dict) else {}
        if key.get("fromMe"):
            continue

        sender_candidates = [
            key.get("cleanedSenderPn"),
            key.get("senderPn"),
            key.get("remoteJidAlt"),
            key.get("participantPn"),
            node.get("sender"),
            node.get("from"),
            ev_data.get("from"),
            key.get("remoteJid"),
        ]
        cleaned_cands = [str(c or "").strip() for c in sender_candidates if str(c or "").strip()]
        non_lid = [c for c in cleaned_cands if not c.endswith("@lid")]
        raw_sender = non_lid[0] if non_lid else (cleaned_cands[0] if cleaned_cands else "")
        if not raw_sender or raw_sender == "status@broadcast" or raw_sender.endswith("@g.us"):
            continue

        msg_obj = node.get("message") if isinstance(node.get("message"), dict) else {}
        has_doc = bool(
            msg_obj.get("documentMessage")
            or ((msg_obj.get("documentWithCaptionMessage") or {}).get("message") or {}).get("documentMessage")
            or msg_obj.get("imageMessage")
        )
        btn_node = msg_obj.get("buttonsResponseMessage") or {}
        tmpl_node = msg_obj.get("templateButtonReplyMessage") or {}
        list_node = msg_obj.get("listResponseMessage") or {}
        btn_id = str(btn_node.get("selectedButtonId") or tmpl_node.get("selectedId") or ((list_node.get("singleSelectReply") or {}).get("selectedRowId")) or "").strip()
        btn_reply_txt = (
            btn_id
            or btn_node.get("selectedDisplayText")
            or tmpl_node.get("selectedDisplayText")
            or list_node.get("title")
        )
        body = str(
            node.get("messageBody")
            or node.get("body")
            or node.get("content")
            or msg_obj.get("conversation")
            or (msg_obj.get("extendedTextMessage") or {}).get("text")
            or btn_reply_txt
            or (msg_obj.get("imageMessage") or {}).get("caption")
            or (msg_obj.get("documentMessage") or {}).get("caption")
            or (((msg_obj.get("documentWithCaptionMessage") or {}).get("message") or {}).get("documentMessage") or {}).get("caption")
            or ""
        ).strip()
        parsed.append({
            "sender": raw_sender,
            "body": body,
            "has_doc": has_doc,
            "event_data": node,
        })
    return parsed


def download_whatsapp_media(
    provider: str,
    media_info: dict[str, Any],
    *,
    timeout: float = 25.0,
) -> tuple[Optional[bytes], str, str]:
    """
    Download incoming PDF/image media sent by a patient on WhatsApp (WaSenderAPI, WAHA, or Meta).
    Returns `(file_bytes, filename, mime_type)`.
    """
    wp = load_wp_config()
    prov = (provider or "").lower()

    if prov == "wasenderapi":
        ev_data = media_info.get("event_data") if isinstance(media_info.get("event_data"), dict) else {}
        node, kind = _extract_wasender_media_node(ev_data)
        default_name = "whatsapp_image.jpg" if kind == "image" else "whatsapp_document.pdf"
        default_mime = "image/jpeg" if kind == "image" else "application/pdf"
        fname = str(node.get("fileName") or node.get("title") or default_name).strip()
        mime = str(node.get("mimetype") or default_mime).split(";", 1)[0].strip()

        raw_b64 = media_info.get("base64") or node.get("base64")
        if isinstance(raw_b64, str) and raw_b64.strip():
            payload_b64 = raw_b64.split(",", 1)[-1].strip()
            try:
                return base64.b64decode(payload_b64), fname, mime
            except Exception:
                pass

        ws = _get_wasenderapi_config(wp)
        dl_url = ""
        if ws.get("enabled") and ws.get("api_key"):
            try:
                dec = requests.post(
                    f"{ws['base_url']}/api/decrypt-media",
                    headers={"Authorization": f"Bearer {ws['api_key']}", "Content-Type": "application/json"},
                    json={"data": {"messages": ev_data}},
                    timeout=timeout,
                )
                if dec.ok:
                    dec_body = dec.json() if "application/json" in dec.headers.get("content-type", "") else {}
                    if isinstance(dec_body, dict):
                        dl_url = str(
                            dec_body.get("publicUrl")
                            or (dec_body.get("data") or {}).get("publicUrl")
                            or dec_body.get("url")
                            or ""
                        ).strip()
            except Exception as exc:
                print(f"[WHATSAPP] WaSenderAPI decrypt-media error: {exc}")

        if not dl_url:
            cand = str(node.get("publicUrl") or node.get("mediaUrl") or node.get("url") or "").strip()
            if cand.startswith(("http://", "https://")) and ".enc" not in cand:
                dl_url = cand

        if dl_url.startswith(("http://", "https://")):
            try:
                r = requests.get(dl_url, timeout=timeout)
                if r.ok and r.content:
                    return r.content, fname, mime
            except Exception as exc:
                print(f"[WHATSAPP] WaSenderAPI media GET failed: {exc}")
        return None, fname, mime

    if prov == "waha":
        payload = media_info.get("payload") if isinstance(media_info.get("payload"), dict) else {}
        media_obj = payload.get("media") if isinstance(payload.get("media"), dict) else {}
        mime = str(media_obj.get("mimetype") or payload.get("mimetype") or "application/pdf").split(";", 1)[0].strip()
        ext = mimetypes.guess_extension(mime) or ".pdf"
        fname = str(media_obj.get("filename") or payload.get("mediaName") or f"whatsapp_upload{ext}").strip()

        raw_b64 = media_obj.get("data") or payload.get("mediaBase64")
        if isinstance(raw_b64, str) and raw_b64.strip():
            try:
                return base64.b64decode(raw_b64.split(",", 1)[-1].strip()), fname, mime
            except Exception:
                pass

        media_url = str(media_obj.get("url") or payload.get("mediaUrl") or "").strip()
        cfg = get_waha_config()
        if media_url.startswith("/"):
            media_url = f"{cfg['base_url']}{media_url}"
        if media_url.startswith(("http://", "https://")):
            try:
                r = requests.get(media_url, headers=_waha_headers(cfg["api_key"]), timeout=timeout)
                if r.ok and r.content:
                    return r.content, fname, mime
            except Exception as exc:
                print(f"[WHATSAPP] WAHA media GET failed: {exc}")
        return None, fname, mime

    if prov == "meta":
        msg = media_info.get("message") if isinstance(media_info.get("message"), dict) else {}
        mtype = str(msg.get("type") or "")
        node = msg.get(mtype) if isinstance(msg.get(mtype), dict) else {}
        media_id = str(node.get("id") or "").strip()
        mime = str(node.get("mime_type") or ("image/jpeg" if mtype == "image" else "application/pdf")).split(";", 1)[0].strip()
        fname = str(node.get("filename") or f"whatsapp_{mtype or 'doc'}.pdf").strip()
        meta_cfg = wp.get("meta_cloud", {}) if isinstance(wp.get("meta_cloud"), dict) else {}
        token = _clean_secret(meta_cfg.get("access_token"))
        if media_id and token:
            try:
                meta_res = requests.get(
                    f"https://graph.facebook.com/v19.0/{media_id}",
                    headers={"Authorization": f"Bearer {token}"},
                    timeout=timeout,
                )
                if meta_res.ok:
                    dl_url = str((meta_res.json() or {}).get("url") or "")
                    if dl_url:
                        bin_res = requests.get(dl_url, headers={"Authorization": f"Bearer {token}"}, timeout=timeout)
                        if bin_res.ok and bin_res.content:
                            return bin_res.content, fname, mime
            except Exception as exc:
                print(f"[WHATSAPP] Meta media GET failed: {exc}")
        return None, fname, mime

    return None, "whatsapp_file.pdf", "application/pdf"


def _get_recent_wasender_quota_block() -> Optional[dict[str, Any]]:
    now = time.time()
    with _WASENDER_QUOTA_LOCK:
        if _WASENDER_QUOTA_STATE.get("message") and float(_WASENDER_QUOTA_STATE.get("blocked_until") or 0.0) > now:
            rem = max(1, int(float(_WASENDER_QUOTA_STATE["blocked_until"]) - now))
            return {
                "outbound_blocked": True,
                "outbound_status_code": 429,
                "outbound_error": _WASENDER_QUOTA_STATE["message"],
                "retry_after": rem,
            }

    # Check live outbox log only when not running with a custom isolated DATA_DIR
    env_data_dir = os.getenv("DATA_DIR", "").strip()
    log_candidates = (
        [Path(env_data_dir) / "whatsapp_manager" / "dispatches.jsonl"]
        if env_data_dir
        else [
            _ROOT_DIR / "data" / "whatsapp_manager" / "dispatches.jsonl",
            _BACKEND_DIR / "data" / "whatsapp_manager" / "dispatches.jsonl",
        ]
    )
    for log_path in log_candidates:
        if not log_path.is_file():
            continue
        try:
            lines = log_path.read_text(encoding="utf-8", errors="ignore").splitlines()[-25:]
        except Exception:
            continue
        for raw_line in reversed(lines):
            raw_line = raw_line.strip()
            if not raw_line:
                continue
            try:
                entry = json.loads(raw_line)
            except Exception:
                continue
            dr = entry.get("delivery_result")
            if not isinstance(dr, dict) or dr.get("provider") != "wasenderapi":
                continue
            if dr.get("ok"):
                return None
            if dr.get("status_code") == 429 and isinstance(dr.get("response"), dict):
                resp_obj = dr["response"]
                msg = str(resp_obj.get("message") or "").strip()
                raw_ra = resp_obj.get("retry_after")
                try:
                    ra_sec = int(float(raw_ra)) if raw_ra is not None else 0
                except (TypeError, ValueError):
                    ra_sec = 0
                if ra_sec > 30 or "daily" in msg.lower() or "trial cap" in msg.lower():
                    attempt_str = str(entry.get("last_attempt_at") or entry.get("timestamp") or "").strip()
                    rem = ra_sec
                    if attempt_str and ra_sec > 0:
                        try:
                            attempt_dt = time.mktime(time.strptime(attempt_str, "%Y-%m-%d %H:%M:%S"))
                            rem = int((attempt_dt + ra_sec) - now)
                        except Exception:
                            rem = ra_sec
                    if rem > 0:
                        return {
                            "outbound_blocked": True,
                            "outbound_status_code": 429,
                            "outbound_error": msg or "WaSenderAPI daily trial cap reached (HTTP 429).",
                            "retry_after": rem,
                        }
            break
    return None


def _get_active_tunnel_url(wp: Optional[dict[str, Any]] = None) -> str:
    """Return active public HTTPS tunnel URL if configured or exposed locally by cloudflared."""
    wp_data = wp if wp is not None else load_wp_config()
    ws = wp_data.get("wasenderapi", {}) if isinstance(wp_data.get("wasenderapi"), dict) else {}
    explicit = str(
        os.getenv("WHATSAPP_PUBLIC_URL")
        or ws.get("public_url")
        or wp_data.get("public_url")
        or ""
    ).strip().rstrip("/")
    if explicit.startswith("https://"):
        return explicit
    # Skip live localhost metrics probe when running inside isolated unit tests
    if os.getenv("DATA_DIR") or os.getenv("WP_CONFIG_FILE"):
        return ""
    try:
        import urllib.request as _urlreq

        with _urlreq.urlopen("http://127.0.0.1:20241/quicktunnel", timeout=0.25) as r:
            qt = json.loads(r.read().decode("utf-8"))
            host = str(qt.get("hostname") or "").strip()
            if host:
                return f"https://{host}".rstrip("/")
    except Exception:
        pass
    return ""


def check_waha_health(timeout: float = 2.5) -> dict[str, Any]:
    """Query active WhatsApp gateway (`wasenderapi` or `waha`) to inspect connectivity and session status."""
    wp = load_wp_config()
    provider = get_active_whatsapp_provider(wp)
    if provider == "wasenderapi":
        ws = _get_wasenderapi_config(wp)
        masked_ws = f"***{ws['api_key'][-4:]}" if len(ws["api_key"]) >= 4 else ("***" if ws["api_key"] else "")
        if not ws["enabled"] or not ws["api_key"]:
            return {
                "enabled": False,
                "provider": "wasenderapi",
                "reachable": False,
                "base_url": ws["base_url"],
                "session": "unconfigured",
                "api_key_configured": bool(ws["api_key"]),
                "api_key_preview": masked_ws,
                "sessions": [],
                "detail": "WaSenderAPI disabled or missing api_key",
            }
        try:
            resp = requests.get(
                f"{ws['base_url']}/api/status",
                headers={"Authorization": f"Bearer {ws['api_key']}"},
                timeout=max(timeout, 4.0),
            )
            data = resp.json() if "application/json" in resp.headers.get("content-type", "") else {}
            raw_st = str(data.get("status") or ("connected" if resp.ok else "error")).lower()
            mapped_st = "WORKING" if raw_st == "connected" else raw_st.upper()
            q_block = _get_recent_wasender_quota_block()
            tunnel_base = _get_active_tunnel_url(wp)
            webhook_url = f"{tunnel_base}/api/v1/bot/whatsapp/webhook" if tunnel_base else ""
            webhook_note = (
                f"Public HTTPS tunnel active — set WaSenderAPI Webhook URL to {webhook_url}."
                if webhook_url
                else "Inbound DMs require a public HTTPS webhook URL pointing to /api/v1/bot/whatsapp/webhook (run start-whatsapp-tunnel.ps1 or setup-waha.ps1)."
            )
            if not resp.ok:
                detail = f"WaSenderAPI returned HTTP {resp.status_code}"
            elif q_block:
                hrs = q_block["retry_after"] / 3600.0
                detail = (
                    f"Connected to WaSenderAPI ({raw_st}), BUT outbound replies are blocked by HTTP 429: "
                    f"{q_block['outbound_error']} (~{hrs:.1f}h remaining). {webhook_note}"
                )
            else:
                detail = f"Connected to WaSenderAPI ({raw_st}). {webhook_note}"
            return {
                "enabled": True,
                "provider": "wasenderapi",
                "reachable": resp.ok,
                "status_code": resp.status_code,
                "base_url": ws["base_url"],
                "session": raw_st,
                "api_key_configured": True,
                "api_key_preview": masked_ws,
                "inbound_mode": "webhook_push",
                "webhook_path": "/api/v1/bot/whatsapp/webhook",
                "public_tunnel_url": tunnel_base,
                "webhook_url": webhook_url,
                "webhook_secret_configured": bool(ws["webhook_secret"]),
                "outbound_blocked": bool(q_block),
                "outbound_status_code": q_block["outbound_status_code"] if q_block else None,
                "outbound_error": q_block["outbound_error"] if q_block else "",
                "retry_after": q_block["retry_after"] if q_block else 0,
                "sessions": [{"name": "default", "status": mapped_st, "engine": "wasenderapi"}],
                "detail": detail,
            }
        except Exception as exc:
            return {
                "enabled": True,
                "provider": "wasenderapi",
                "reachable": False,
                "base_url": ws["base_url"],
                "session": "error",
                "api_key_configured": True,
                "api_key_preview": masked_ws,
                "sessions": [],
                "detail": str(exc),
            }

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
        f"Registered OK! Rekov MediVERSE Check-In Confirmed.",
        f"Hello {patient_name}, you are registered and your queue ticket + PDF receipt are attached.",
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
        f"NOW CALLING - {patient_name}\n"
        f"Code: {token_number}\n"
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


def get_whatsapp_bot_info(refresh: bool = False) -> dict[str, Any]:
    """
    Resolve non-secret public hospital WhatsApp bot number and `https://wa.me/...` link.
    Never exposes API keys or webhook secrets.
    """
    now = time.monotonic()
    cached = _WA_BOT_INFO_CACHE.get("data")
    cache_ttl = 300.0 if (cached and cached.get("bot_phone")) else 3.0
    if not refresh and cached and (now - float(_WA_BOT_INFO_CACHE.get("ts") or 0.0)) < cache_ttl:
        return dict(cached)

    wp = load_wp_config()
    provider = get_active_whatsapp_provider(wp)
    cfg = get_waha_config()
    wp_waha = wp.get("waha", {}) if isinstance(wp.get("waha"), dict) else {}
    wp_ws = wp.get("wasenderapi", {}) if isinstance(wp.get("wasenderapi"), dict) else {}
    bot_phone_cache_file = _BACKEND_DIR / "data" / "whatsapp_manager" / "bot_phone.txt"

    raw_phone = str(
        wp.get("bot_phone")
        or wp_ws.get("bot_phone")
        or wp_waha.get("pairing_phone")
        or os.getenv("WHATSAPP_BOT_PHONE", "")
        or ""
    ).strip()

    if not raw_phone and provider == "wasenderapi":
        ws = _get_wasenderapi_config(wp)
        if ws["enabled"] and ws["api_key"]:
            try:
                resp = requests.get(
                    f"{ws['base_url']}/api/user",
                    headers={"Authorization": f"Bearer {ws['api_key']}"},
                    timeout=6.0,
                )
                if resp.ok:
                    body = resp.json() if "application/json" in resp.headers.get("content-type", "") else {}
                    uid = str(((body.get("data") or {}) if isinstance(body, dict) else {}).get("id") or "")
                    digits = re.sub(r"\D", "", uid.split("@", 1)[0].split(":", 1)[0])
                    if len(digits) >= 10:
                        raw_phone = digits
            except Exception:
                pass

    if not raw_phone and provider == "waha":
        h = check_waha_health(timeout=1.0)
        for sess in (h.get("sessions") or []):
            me_id = str(((sess.get("me") or {}) if isinstance(sess, dict) else {}).get("id") or "")
            digits = re.sub(r"\D", "", me_id.split("@", 1)[0])
            if len(digits) >= 10:
                raw_phone = digits
                break

    bot_digits = re.sub(r"\D", "", raw_phone)
    if bot_digits:
        try:
            bot_phone_cache_file.parent.mkdir(parents=True, exist_ok=True)
            bot_phone_cache_file.write_text(bot_digits, encoding="utf-8")
        except Exception:
            pass
    elif bot_phone_cache_file.is_file():
        try:
            cached_file_digits = re.sub(r"\D", "", bot_phone_cache_file.read_text(encoding="utf-8"))
            if len(cached_file_digits) >= 10:
                bot_digits = cached_file_digits
        except Exception:
            pass

    display_phone = f"+{bot_digits}" if bot_digits else ""
    wa_link = f"https://wa.me/{bot_digits}" if bot_digits else ""

    res = {
        "enabled": bool(cfg.get("enabled") or provider == "wasenderapi"),
        "provider": provider,
        "bot_phone": bot_digits,
        "bot_display_phone": display_phone,
        "wa_link": wa_link,
    }
    _WA_BOT_INFO_CACHE["ts"] = now
    _WA_BOT_INFO_CACHE["data"] = dict(res)
    return res


def send_ticket_user_pdf_whatsapp(
    ticket: Any,
    *,
    phone_number: Optional[str] = None,
    caption: Optional[str] = None,
    ensure_pdf: bool = True,
    session: Optional[str] = None,
) -> dict[str, Any]:
    """
    Send the ticket confirmation summary AND attached User PDF (`{ticket_id}_user.pdf`) to WhatsApp.
    On WaSenderAPI sends ONE combined message (`text` caption + PDF document) to prevent HTTP 429.
    """
    phone = str(phone_number or (ticket.get("patient_phone") if isinstance(ticket, dict) else getattr(ticket, "patient_phone", "")) or "").strip()
    if not phone:
        return {"ok": False, "skipped": True, "reason": "No patient phone on ticket"}

    if isinstance(ticket, dict):
        class _TV:
            pass
        tv = _TV()
        for k, v in ticket.items():
            setattr(tv, k, v)
        ticket_obj = tv
        tid = str(ticket.get("ticket_id") or "").strip()
        token = str(ticket.get("token_number") or "").strip()
    else:
        ticket_obj = ticket
        tid = str(getattr(ticket, "ticket_id", "") or "").strip()
        token = str(getattr(ticket, "token_number", "") or "").strip()

    msg = (caption or build_ticket_confirmation_message(ticket_obj)).strip()

    pdf_path = ""
    card_path = ""
    pdf_name = f"MediVERSE_Receipt_{token or tid or 'visit'}.pdf"
    card_name = f"MediVERSE_Receipt_{token or tid or 'visit'}.png"
    if ensure_pdf:
        try:
            from app.services.pdf_service import ensure_receipt_card_png, ensure_user_receipt_pdf
            pdf_path, generated_name = ensure_user_receipt_pdf(ticket)
            if generated_name:
                pdf_name = generated_name
            card_path, generated_card_name = ensure_receipt_card_png(ticket)
            if generated_card_name:
                card_name = generated_card_name
        except Exception:
            pdf_path = ""
    elif tid:
        candidate = _BACKEND_DIR / "data" / "receipts_user" / f"{tid}_user.pdf"
        if candidate.is_file() and candidate.stat().st_size > 0:
            pdf_path = str(candidate)
        else:
            try:
                from app.services.pdf_service import ensure_user_receipt_pdf
                pdf_path, generated_name = ensure_user_receipt_pdf(ticket_obj)
                if generated_name:
                    pdf_name = generated_name
            except Exception:
                pdf_path = ""
        card_cand = _BACKEND_DIR / "data" / "receipts_user" / f"{tid}_card.png"
        if card_cand.is_file() and card_cand.stat().st_size > 0:
            card_path = str(card_cand)
        else:
            try:
                from app.services.pdf_service import ensure_receipt_card_png
                card_path, generated_card_name = ensure_receipt_card_png(ticket_obj)
                if generated_card_name:
                    card_name = generated_card_name
            except Exception:
                pass

    provider = get_active_whatsapp_provider()
    has_pdf = bool(pdf_path and Path(pdf_path).is_file() and Path(pdf_path).stat().st_size > 0)
    has_card = bool(card_path and Path(card_path).is_file() and Path(card_path).stat().st_size > 0)

    if tid:
        mark_ticket_whatsapp_managed(tid)

    if provider == "wasenderapi":
        # Send the exact CHECK-IN COMPLETE visual ticket card PNG + matching portrait User PDF receipt
        card_res_wa: dict[str, Any] = {}
        if has_card:
            card_res_wa = send_whatsapp_file(
                phone,
                card_path,
                caption=msg,
                filename=card_name,
                session=session,
                timeout=30.0,
            )
        target_pdf = pdf_path if has_pdf else ""
        if target_pdf:
            pdf_res_wa = send_whatsapp_file(
                phone,
                target_pdf,
                caption=f"MediVERSE Digital Receipt PDF - Token {token or tid}" if has_card else msg,
                filename=pdf_name,
                session=session,
                timeout=30.0,
            )
            if pdf_res_wa.get("ok") or card_res_wa.get("ok"):
                return {
                    **(pdf_res_wa if pdf_res_wa.get("ok") else card_res_wa),
                    "ok": True,
                    "pdf_sent": bool(pdf_res_wa.get("ok")),
                    "card_sent": bool(card_res_wa.get("ok")),
                    "pdf_filename": pdf_name,
                }
        if card_res_wa.get("ok") or card_res_wa.get("status_code") == 429:
            return {
                **card_res_wa,
                "pdf_sent": False,
                "card_sent": bool(card_res_wa.get("ok")),
                "pdf_filename": pdf_name,
            }
        dm_res = send_whatsapp_dm(phone, msg, session=session)
        return {**dm_res, "pdf_sent": False, "pdf_fallback_reason": card_res_wa.get("error")}

    # WAHA / other providers: send exact CHECK-IN COMPLETE receipt card image + matching portrait PDF + text DM
    card_res: dict[str, Any] = {}
    file_res: dict[str, Any] = {}
    if has_card:
        card_res = send_whatsapp_file(
            phone,
            card_path,
            caption=f"MediVERSE Digital Receipt — Token {token or tid}",
            filename=card_name,
            session=session,
            timeout=30.0,
        )
    if has_pdf:
        file_res = send_whatsapp_file(
            phone,
            pdf_path,
            caption=msg,
            filename=pdf_name,
            session=session,
            timeout=30.0,
        )

    dm_res = send_whatsapp_dm(phone, msg, session=session)
    return {
        **dm_res,
        "ok": bool(dm_res.get("ok") or file_res.get("ok") or card_res.get("ok")),
        "pdf_sent": bool(file_res.get("ok")),
        "card_sent": bool(card_res.get("ok")),
        "pdf_filename": pdf_name,
        "file_result": file_res or card_res,
    }


def send_ticket_confirmation_dm(ticket: Any, *, force: bool = False, include_pdf: bool = True) -> dict[str, Any]:
    phone = getattr(ticket, "patient_phone", None)
    if not phone:
        return {"ok": False, "skipped": True, "reason": "No patient phone on ticket"}
    tid = str(getattr(ticket, "ticket_id", "") or "").strip()
    if not force and tid and is_ticket_whatsapp_recent(tid):
        return {"ok": True, "deduped": True, "reason": "Confirmation + PDF already handled"}
    if include_pdf:
        return send_ticket_user_pdf_whatsapp(ticket, phone_number=phone, ensure_pdf=True)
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


def build_rejected_no_reply_message(ticket: Any) -> str:
    patient_name = getattr(ticket, "patient_name", None) or "Patient"
    token_number = getattr(ticket, "token_number", None) or "N/A"
    max_calls = int(getattr(ticket, "max_calls", None) or 5)
    return (
        f"Rekov MediVERSE Update: Hello {patient_name}, your token {token_number} has been automatically "
        f"rejected after {max_calls} calls with no reply.\n"
        f"Reply 'hi' here if you would like to book a new appointment."
    )


def send_rejected_no_reply_dm_async(ticket: Any) -> None:
    phone = getattr(ticket, "patient_phone", None)
    if not phone:
        return
    msg = build_rejected_no_reply_message(ticket)
    send_whatsapp_dm_async(phone, msg)
