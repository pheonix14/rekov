from fastapi import APIRouter, Request
from pydantic import BaseModel
from typing import Optional
import urllib.request
import urllib.error
import json
import os
from app.core.config import settings, save_config_key
from app.services.whatsapp_service import check_waha_health, get_waha_config, send_whatsapp_dm

router = APIRouter()

def _get_active_hf_token() -> str:
    return (
        settings.CONFIG.get("hf_token")
        or settings.CONFIG.get("HF_TOKEN")
        or getattr(settings, "HF_TOKEN", "")
        or os.environ.get("HF_TOKEN")
        or os.environ.get("HF_API_TOKEN")
        or os.environ.get("HUGGINGFACE_API_KEY")
        or ""
    )

# Module-level storage for user-overridden currency
_user_currency_override: str | None = None

class CurrencyResponse(BaseModel):
    currency: str
    country: str
    ip: str

class CurrencyUpdate(BaseModel):
    currency: str

class HfTokenUpdate(BaseModel):
    token: str

class HfTokenStatusResponse(BaseModel):
    status: str  # "valid", "invalid", "empty", "error"
    connected: bool
    username: str = ""
    detail: str = ""

def _verify_hf_token_direct(token: str) -> dict:
    """Verifies a Hugging Face token with the official API."""
    token = token.strip() if token else ""
    if not token:
        return {"status": "empty", "connected": False, "username": "", "detail": "No token provided"}

    url = "https://huggingface.co/api/whoami-v2"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "User-Agent": "MediVERSE-System/1.0"
        }
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            name = data.get("name", "") or data.get("fullname", "") or "Authorized User"
            return {"status": "valid", "connected": True, "username": name, "detail": "Connected to Hugging Face"}
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return {"status": "invalid", "connected": False, "username": "", "detail": "Invalid or unauthorized token (HTTP 401/403)"}
        return {"status": "error", "connected": False, "username": "", "detail": f"Hugging Face HTTP {e.code}"}
    except Exception as ex:
        return {"status": "error", "connected": False, "username": "", "detail": f"Connection check failed: {str(ex)}"}

@router.put("/currency")
def set_currency(body: CurrencyUpdate):
    global _user_currency_override
    _user_currency_override = body.currency
    return {"status": "ok", "currency": body.currency}

@router.put("/hf_token")
def set_hf_token(body: HfTokenUpdate):
    token = body.token.strip()
    save_config_key("hf_token", token)
    # Also return the live verification status
    verify_res = _verify_hf_token_direct(token)
    return {"status": "ok", "verification": verify_res}

@router.get("/hf_token")
def get_hf_token():
    return {"token": _get_active_hf_token()}

@router.post("/hf_token/verify", response_model=HfTokenStatusResponse)
def verify_hf_token(body: HfTokenUpdate):
    """Verify any passed token against Hugging Face API."""
    res = _verify_hf_token_direct(body.token)
    return HfTokenStatusResponse(**res)

@router.get("/hf_token/status", response_model=HfTokenStatusResponse)
def get_current_hf_token_status():
    """Verify currently configured token from config."""
    cur_token = _get_active_hf_token()
    res = _verify_hf_token_direct(cur_token)
    return HfTokenStatusResponse(**res)

@router.get("/currency", response_model=CurrencyResponse)
def get_currency(request: Request):
    global _user_currency_override
    client_ip = request.client.host if request.client else "127.0.0.1"

    # If user has manually set a currency, return that
    if _user_currency_override:
        return CurrencyResponse(
            currency=_user_currency_override,
            country="User Override",
            ip=client_ip
        )

    try:
        test_ip = "" if client_ip in ["127.0.0.1", "::1", "localhost"] else client_ip
        url = f"https://ipapi.co/{test_ip}/json/" if test_ip else "https://ipapi.co/json/"
        
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=3) as response:
            data = json.loads(response.read().decode())
            # Default to INR if currency from IP is undefined or empty
            return CurrencyResponse(
                currency=data.get("currency", "INR") or "INR",
                country=data.get("country_name", "India"),
                ip=data.get("ip", client_ip)
            )
    except Exception:
        # Default is ALWAYS INR (Rupees)
        return CurrencyResponse(
            currency="INR",
            country="India (Default)",
            ip=client_ip
        )


class WahaConfigUpdate(BaseModel):
    enabled: Optional[bool] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    session: Optional[str] = None
    default_country_code: Optional[str] = None


class WahaTestRequest(BaseModel):
    phone_number: str
    message: str = "Hello from Rekov MediVERSE! WAHA WhatsApp integration is working."


@router.get("/waha")
def get_waha_settings():
    """Get WAHA WhatsApp configuration and live container/session connectivity."""
    return check_waha_health()


@router.put("/waha")
def update_waha_settings(body: WahaConfigUpdate):
    """Persist WAHA configuration to config.json and active runtime settings."""
    if body.enabled is not None:
        save_config_key("WAHA_ENABLED", body.enabled)
    if body.base_url is not None:
        save_config_key("WAHA_BASE_URL", body.base_url.strip().rstrip("/"))
    if body.api_key is not None:
        save_config_key("WAHA_API_KEY", body.api_key.strip())
    if body.session is not None:
        save_config_key("WAHA_SESSION", body.session.strip() or "default")
    if body.default_country_code is not None:
        save_config_key("WAHA_DEFAULT_COUNTRY_CODE", body.default_country_code.strip().lstrip("+") or "91")

    cfg = get_waha_config()
    return {
        "status": "ok",
        "config": {
            "enabled": cfg["enabled"],
            "base_url": cfg["base_url"],
            "session": cfg["session"],
            "default_country_code": cfg["default_country_code"],
            "api_key_configured": bool(cfg["api_key"]),
        },
        "health": check_waha_health(),
    }


@router.post("/waha/test")
def test_waha_dm(body: WahaTestRequest):
    """Send a test WhatsApp DM through WAHA."""
    return send_whatsapp_dm(body.phone_number, body.message)


