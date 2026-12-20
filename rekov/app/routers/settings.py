from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from typing import Optional
import urllib.request
import urllib.error
import json
import os
from app.core.config import settings, save_config_key
from app.routers.auth import is_receptionist_request
from app.services.whatsapp_service import check_waha_health, get_waha_config, send_whatsapp_dm

router = APIRouter()


def _require_receptionist(request: Request) -> None:
    if not is_receptionist_request(request):
        raise HTTPException(status_code=403, detail="Receptionist access required")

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

class AiModeUpdate(BaseModel):
    mode: str  # "local" | "huggingface" | "simple"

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
            "User-Agent": "REKOV-System/1.0"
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
def set_hf_token(body: HfTokenUpdate, request: Request):
    _require_receptionist(request)
    token = body.token.strip()
    save_config_key("hf_token", token)
    # Also return the live verification status
    verify_res = _verify_hf_token_direct(token)
    return {"status": "ok", "verification": verify_res}

@router.get("/hf_token")
def get_hf_token(request: Request):
    _require_receptionist(request)
    return {"token": _get_active_hf_token()}


class Listen247Update(BaseModel):
    enabled: bool


class AdvanceGestureUpdate(BaseModel):
    enabled: bool
    min_proximity_score: Optional[float] = None


class GestureTuningUpdate(BaseModel):
    pointer_speed: Optional[float] = None
    gesture_sensitivity: Optional[float] = None


def _clamp_proximity_score(val: object, default: float = 0.22) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    return round(max(0.08, min(0.55, num)), 2)


def _clamp_float_range(val: object, lo: float, hi: float, default: float) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    return round(max(lo, min(hi, num)), 2)


@router.get("/gesture_tuning")
def get_gesture_tuning():
    raw_speed = os.environ.get("GESTURE_POINTER_SPEED")
    if raw_speed is None:
        raw_speed = settings.CONFIG.get("GESTURE_POINTER_SPEED", 1.0)
    raw_sens = os.environ.get("GESTURE_SENSITIVITY")
    if raw_sens is None:
        raw_sens = settings.CONFIG.get("GESTURE_SENSITIVITY", 1.0)
    return {
        "pointer_speed": _clamp_float_range(raw_speed, 0.4, 2.5, 1.0),
        "gesture_sensitivity": _clamp_float_range(raw_sens, 0.3, 2.0, 1.0),
    }


@router.put("/gesture_tuning")
def set_gesture_tuning(body: GestureTuningUpdate):
    current = get_gesture_tuning()
    speed = current["pointer_speed"]
    sens = current["gesture_sensitivity"]
    if body.pointer_speed is not None:
        speed = _clamp_float_range(body.pointer_speed, 0.4, 2.5, 1.0)
        save_config_key("GESTURE_POINTER_SPEED", str(speed))
    if body.gesture_sensitivity is not None:
        sens = _clamp_float_range(body.gesture_sensitivity, 0.3, 2.0, 1.0)
        save_config_key("GESTURE_SENSITIVITY", str(sens))
    return {
        "status": "ok",
        "pointer_speed": speed,
        "gesture_sensitivity": sens,
    }


@router.get("/advance_gesture")
def get_advance_gesture():
    raw_enabled = os.environ.get("ADVANCE_GESTURE")
    if raw_enabled is None:
        raw_enabled = settings.CONFIG.get("ADVANCE_GESTURE", False)
    enabled = raw_enabled if isinstance(raw_enabled, bool) else str(raw_enabled).strip().lower() in ("1", "true", "yes", "on")

    raw_dist = os.environ.get("ADVANCE_GESTURE_DISTANCE")
    if raw_dist is None:
        raw_dist = settings.CONFIG.get("ADVANCE_GESTURE_DISTANCE", 0.22)
    score = _clamp_proximity_score(raw_dist, 0.22)
    return {
        "enabled": enabled,
        "min_proximity_score": score,
        "estimated_max_cm": round(16.0 / score),
    }


@router.put("/advance_gesture")
def set_advance_gesture(body: AdvanceGestureUpdate):
    save_config_key("ADVANCE_GESTURE", bool(body.enabled))
    if body.min_proximity_score is not None:
        score = _clamp_proximity_score(body.min_proximity_score, 0.22)
        save_config_key("ADVANCE_GESTURE_DISTANCE", str(score))
    else:
        raw_dist = os.environ.get("ADVANCE_GESTURE_DISTANCE") or settings.CONFIG.get("ADVANCE_GESTURE_DISTANCE", 0.22)
        score = _clamp_proximity_score(raw_dist, 0.22)
    return {
        "status": "ok",
        "enabled": bool(body.enabled),
        "min_proximity_score": score,
        "estimated_max_cm": round(16.0 / score),
    }


@router.get("/listen_247")
def get_listen_247():
    raw = os.environ.get("LISTEN_24_7")
    if raw is None:
        raw = settings.CONFIG.get("LISTEN_24_7", getattr(settings, "LISTEN_24_7", False))
    enabled = raw if isinstance(raw, bool) else str(raw).strip().lower() in ("1", "true", "yes", "on")
    return {"enabled": enabled}


@router.put("/listen_247")
def set_listen_247(body: Listen247Update):
    save_config_key("LISTEN_24_7", bool(body.enabled))
    return {"status": "ok", "enabled": bool(body.enabled)}


@router.get("/ai_mode")
def get_ai_mode():
    mode = str(settings.CONFIG.get("ai_mode") or os.environ.get("REKOV_AI_MODE") or "").strip().lower()
    if mode not in ("local", "huggingface", "simple"):
        tok = _get_active_hf_token()
        mode = "huggingface" if (tok and not tok.startswith("YOUR_")) else "local"
    return {
        "mode": mode,
        "available_modes": ["local", "huggingface", "simple"],
        "simple_mode_coming_soon": False,
        "simple_mode_active": True,
        "hf_configured": bool(_get_active_hf_token() and not _get_active_hf_token().startswith("YOUR_")),
    }


@router.put("/ai_mode")
def set_ai_mode(body: AiModeUpdate):
    mode = (body.mode or "local").strip().lower()
    if mode not in ("local", "huggingface", "simple"):
        mode = "local"
    save_config_key("ai_mode", mode)
    os.environ["REKOV_AI_MODE"] = mode
    return {
        "status": "ok",
        "mode": mode,
        "simple_mode_coming_soon": False,
        "simple_mode_active": True,
    }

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
    message: str = "Hello from REKOV! WAHA WhatsApp integration is working."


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


# ── Unified Cloud & API Keys Vault (Supabase creds live in Render Secrets; all other keys live in Supabase `rekov_keys`) ──
_VAULT_KEY_DEFS = [
    # Cloud Database Project Endpoints & Keys (Render Secrets ONLY)
    ("cloud_url", "SUPABASE_URL", "Cloud Project URL (Render Secret)", "cloud_db", False),
    ("cloud_anon_key", "SUPABASE_KEY", "Publishable / Client Key (Render Secret)", "cloud_db", True),
    ("cloud_service_key", "SUPABASE_SERVICE_KEY", "Service Role Secret Key (Render Secret)", "cloud_db", True),
    # AI / LLM Providers (Stored in Supabase `rekov_keys`; 0 MB extra Render RAM)
    ("ai_mode", "ai_mode", "Active AI Mode", "ai", False),
    ("remote_llm_url", "REMOTE_LLM_URL", "Remote Qwen Server / Free HF Space URL", "ai", False),
    ("remote_llm_model", "REMOTE_LLM_MODEL", "Remote Qwen Model Name", "ai", False),
    ("remote_llm_api_key", "REMOTE_LLM_API_KEY", "Remote Qwen Optional Bearer Key", "ai", True),
    ("groq_api_key", "GROQ_API_KEY", "Groq Cloud API Key (Cardless Free LPU)", "ai", True),
    ("groq_model", "GROQ_MODEL", "Groq Model", "ai", False),
    ("gemini_api_key", "GEMINI_API_KEY", "Google Gemini API Key (Cardless Free)", "ai", True),
    ("gemini_model", "GEMINI_MODEL", "Google Gemini Model", "ai", False),
    ("nvidia_api_key", "NVIDIA_API_KEY", "NVIDIA NIM API Key (Cardless Free)", "ai", True),
    ("nvidia_model", "NVIDIA_MODEL", "NVIDIA NIM Model", "ai", False),
    ("sambanova_api_key", "SAMBANOVA_API_KEY", "SambaNova Cloud API Key (Cardless Free)", "ai", True),
    ("sambanova_model", "SAMBANOVA_MODEL", "SambaNova Cloud Model", "ai", False),
    ("cloudflare_api_token", "CLOUDFLARE_API_TOKEN", "Cloudflare Workers AI Token (10K Neurons/d Free)", "ai", True),
    ("cloudflare_account_id", "CLOUDFLARE_ACCOUNT_ID", "Cloudflare Account ID", "ai", False),
    ("cloudflare_model", "CLOUDFLARE_MODEL", "Cloudflare Workers AI Model", "ai", False),
    ("cohere_api_key", "COHERE_API_KEY", "Cohere Free Trial API Key", "ai", True),
    ("cohere_model", "COHERE_MODEL", "Cohere Model", "ai", False),
    ("openrouter_api_key", "OPENROUTER_API_KEY", "OpenRouter API Key (:free Qwen/Llama)", "ai", True),
    ("openrouter_model", "OPENROUTER_MODEL", "OpenRouter Model", "ai", False),
    ("hf_token", "hf_token", "Hugging Face Inference Token", "ai", True),
    ("openai_api_key", "OPENAI_API_KEY", "OpenAI API Key", "ai", True),
    ("openai_model", "OPENAI_MODEL", "OpenAI Model", "ai", False),
    ("ollama_url", "OLLAMA_URL", "Local Ollama URL", "ai", False),
    ("ollama_model", "OLLAMA_MODEL", "Local Ollama Model", "ai", False),
    # Voice & Messaging (Stored in Supabase `rekov_keys`)
    ("elevenlabs_api_key", "ELEVENLABS_API_KEY", "ElevenLabs Voice Key", "voice", True),
    ("elevenlabs_voice_id", "ELEVENLABS_VOICE_ID", "ElevenLabs Voice ID", "voice", False),
    ("telegram_bot_token", "TELEGRAM_BOT_TOKEN", "Telegram Bot Token", "messaging", True),
    ("wasender_api_key", "WASENDERAPI_KEY", "WaSender API Key (Primary / Comma-Separated Backups)", "messaging", True),
    ("wasender_api_key_backup", "WASENDER_API_KEY_BACKUP", "WaSender API Key (Backup)", "messaging", True),
    ("whatsapp_bot_phone", "WHATSAPP_BOT_PHONE", "WhatsApp Bot Phone", "messaging", False),
    ("waha_enabled", "WAHA_ENABLED", "WhatsApp Gateway Enabled", "messaging", False),
    ("waha_base_url", "WAHA_BASE_URL", "WhatsApp Gateway URL", "messaging", False),
    ("waha_api_key", "WAHA_API_KEY", "WhatsApp Gateway Key", "messaging", True),
    ("waha_session", "WAHA_SESSION", "WhatsApp Session Name", "messaging", False),
    ("waha_country_code", "WAHA_DEFAULT_COUNTRY_CODE", "Default Country Code", "messaging", False),
]


def _read_vault_value(cfg_key: str) -> str:
    if cfg_key == "SUPABASE_URL":
        return (getattr(settings, "SUPABASE_URL", "") or os.environ.get("SUPABASE_URL") or "").strip()
    if cfg_key == "SUPABASE_KEY":
        return (getattr(settings, "SUPABASE_KEY", "") or os.environ.get("SUPABASE_KEY") or "").strip()
    if cfg_key == "SUPABASE_SERVICE_KEY":
        return (getattr(settings, "SUPABASE_SERVICE_KEY", "") or os.environ.get("SUPABASE_SERVICE_KEY") or "").strip()
    if cfg_key == "hf_token":
        return _get_active_hf_token().strip()
    if cfg_key == "ai_mode":
        return get_ai_mode()["mode"]
    if cfg_key == "ELEVENLABS_API_KEY":
        return (os.environ.get("ELEVENLABS_API_KEY") or getattr(settings, "ELEVENLABS_API_KEY", "") or "").strip()
    if cfg_key == "ELEVENLABS_VOICE_ID":
        return (os.environ.get("ELEVENLABS_VOICE_ID") or getattr(settings, "ELEVENLABS_VOICE_ID", "EXAVITQu4vr4xnSDxMaL")).strip()
    if cfg_key == "WAHA_ENABLED":
        return "true" if get_waha_config()["enabled"] else "false"
    if cfg_key == "WAHA_BASE_URL":
        return str(get_waha_config()["base_url"])
    if cfg_key == "WAHA_API_KEY":
        return str(get_waha_config()["api_key"])
    if cfg_key == "WAHA_SESSION":
        return str(get_waha_config()["session"])
    if cfg_key == "WAHA_DEFAULT_COUNTRY_CODE":
        return str(get_waha_config()["default_country_code"])
    defaults = {
        "REMOTE_LLM_MODEL": "qwen2.5-3b-instruct",
        "OPENAI_MODEL": "gpt-4o-mini",
        "GROQ_MODEL": "llama-3.1-8b-instant",
        "GEMINI_MODEL": "gemini-2.5-flash",
        "NVIDIA_MODEL": "qwen/qwen2.5-7b-instruct",
        "SAMBANOVA_MODEL": "Meta-Llama-3.3-70B-Instruct",
        "CLOUDFLARE_MODEL": "@cf/qwen/qwen2.5-7b-instruct-fp8",
        "COHERE_MODEL": "command-r-08-2024",
        "OPENROUTER_MODEL": "openrouter/free",
        "OLLAMA_URL": "http://127.0.0.1:11434",
        "OLLAMA_MODEL": "qwen2.5:3b",
    }
    raw = os.environ.get(cfg_key) or settings.CONFIG.get(cfg_key) or defaults.get(cfg_key, "")
    return str(raw or "").strip()


def _is_real_configured(val: str) -> bool:
    if not val:
        return False
    u = val.upper()
    return not any(p in u for p in ("YOUR_PROJECT", "YOUR_API", "YOUR_KEY", "YOUR_ELEVENLABS", "PLACEHOLDER"))


@router.get("/api-vault")
def get_api_vault(request: Request):
    """Return Cloud/AI configuration for Receptionist Settings UI (non-Supabase keys backed by `rekov_keys`)."""
    _require_receptionist(request)
    from app.services.keys_vault import is_supabase_secret_name, load_keys_from_supabase
    from app.services.sync_service import is_supabase_reachable as _is_supabase_reachable

    # Pull latest keys from Supabase `rekov_keys` if connected
    vault_loaded = load_keys_from_supabase(force=False)

    entries = {}
    for ui_id, cfg_key, label, group, is_secret in _VAULT_KEY_DEFS:
        val = _read_vault_value(cfg_key)
        can_reveal = (not is_secret) or (ui_id == "hf_token")
        entries[ui_id] = {
            "id": ui_id,
            "env_name": "CLOUD_PROJECT_URL" if cfg_key == "SUPABASE_URL" else ("CLOUD_CLIENT_KEY" if cfg_key == "SUPABASE_KEY" else ("CLOUD_SERVICE_KEY" if cfg_key == "SUPABASE_SERVICE_KEY" else cfg_key)),
            "label": label,
            "group": group,
            "is_secret": is_secret,
            "can_reveal": ui_id == "hf_token",
            "value": val if can_reveal else "",
            "configured": _is_real_configured(val),
            "storage": "render_secrets" if is_supabase_secret_name(cfg_key) else "supabase:rekov_keys",
        }

    cloud_url = entries["cloud_url"]["value"]
    return {
        "project_ref": cloud_url.split("//")[-1].split(".")[0] if cloud_url else "local-node",
        "config_path": getattr(settings, "CONFIG_PATH", None) or "config.json",
        "vault_table": "rekov_keys",
        "secrets_mode": "supabase_only_in_env",
        "rekov_keys_loaded": len(vault_loaded),
        "cloud_reachable": _is_supabase_reachable(cloud_url),
        "entries": entries,
    }


class ApiVaultUpdateRequest(BaseModel):
    updates: dict


@router.put("/api-vault")
def update_api_vault(body: ApiVaultUpdateRequest, request: Request):
    """Save multiple API / Cloud / AI / Voice keys atomically and refresh runtime services."""
    _require_receptionist(request)
    id_to_meta = {ui_id: (cfg_key, is_secret) for ui_id, cfg_key, _, _, is_secret in _VAULT_KEY_DEFS}
    cloud_changed = False
    ai_changed = False
    tts_changed = False

    for ui_id, raw_val in (body.updates or {}).items():
        meta = id_to_meta.get(ui_id)
        if not meta:
            continue
        cfg_key, is_secret = meta
        val_str = str(raw_val if raw_val is not None else "").strip()
        if is_secret and ui_id != "hf_token" and not val_str:
            # Never overwrite hidden configured secrets with an empty draft
            continue
        if cfg_key == "WAHA_ENABLED":
            save_config_key(cfg_key, val_str.lower() in ("true", "1", "yes", "on"))
        else:
            save_config_key(cfg_key, val_str)
        if cfg_key in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_KEY"):
            cloud_changed = True
        if cfg_key in (
            "hf_token", "ai_mode", "REMOTE_LLM_URL", "REMOTE_LLM_MODEL", "REMOTE_LLM_API_KEY",
            "OPENAI_API_KEY", "OPENAI_MODEL", "GROQ_API_KEY", "GROQ_MODEL",
            "GEMINI_API_KEY", "GEMINI_MODEL", "NVIDIA_API_KEY", "NVIDIA_MODEL",
            "SAMBANOVA_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID",
            "COHERE_API_KEY", "OPENROUTER_API_KEY", "OPENROUTER_MODEL",
            "OLLAMA_URL", "OLLAMA_MODEL",
        ):
            ai_changed = True
        if cfg_key in ("ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID"):
            tts_changed = True
        if cfg_key == "TELEGRAM_BOT_TOKEN" and val_str:
            try:
                from tgbot import start_telegram_bot_if_configured
                start_telegram_bot_if_configured()
            except Exception:
                pass

    if cloud_changed:
        try:
            from app.services.sync_service import reload_cloud_client
            reload_cloud_client()
        except Exception:
            pass

    if ai_changed:
        try:
            from app.services.ai_voice import llm_brain
            llm_brain._provider_cooldowns.clear()
        except Exception:
            pass

    if tts_changed:
        try:
            from app.services.ai_voice import elevenlabs_service
            elevenlabs_service._elevenlabs_cooldown_until = 0.0
        except Exception:
            pass

    return {"status": "ok", "vault": get_api_vault(request)}


class ApiVaultTestRequest(BaseModel):
    provider: str
    value: Optional[str] = None
    url: Optional[str] = None


@router.post("/api-vault/test")
def test_api_vault_provider(body: ApiVaultTestRequest, request: Request):
    """Test real live connectivity for a Cloud DB / AI / Voice / WhatsApp credential."""
    _require_receptionist(request)
    prov = (body.provider or "").strip().lower()
    token = (body.value or "").strip()

    if prov == "cloud_db":
        target_url = (body.url or _read_vault_value("SUPABASE_URL")).strip().rstrip("/")
        target_key = token or _read_vault_value("SUPABASE_SERVICE_KEY") or _read_vault_value("SUPABASE_KEY")
        if not _is_real_configured(target_url) or not _is_real_configured(target_key):
            return {"ok": False, "status": "empty", "detail": "Cloud URL or Client Key missing"}
        try:
            req = urllib.request.Request(
                f"{target_url}/rest/v1/",
                headers={"apikey": target_key, "Authorization": f"Bearer {target_key}"},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                return {"ok": 200 <= resp.status < 300, "status": "valid", "detail": f"Cloud REST gateway active (HTTP {resp.status}, prefix rekov_*)"}
        except urllib.error.HTTPError as he:
            if he.code == 401:
                try:
                    probe = urllib.request.Request(
                        f"{target_url}/rest/v1/rekov_departments?select=id&limit=1",
                        headers={"apikey": target_key, "Authorization": f"Bearer {target_key}"},
                    )
                    with urllib.request.urlopen(probe, timeout=5) as pr:
                        return {"ok": 200 <= pr.status < 300, "status": "valid", "detail": f"Cloud REST active (rekov_departments HTTP {pr.status})"}
                except Exception:
                    pass
            return {"ok": False, "status": "invalid" if he.code in (401, 403) else "error", "detail": f"HTTP {he.code} from cloud gateway"}
        except Exception as exc:
            return {"ok": False, "status": "error", "detail": f"Unreachable: {exc}"}

    if prov == "huggingface":
        t = token or _get_active_hf_token()
        res = _verify_hf_token_direct(t)
        return {"ok": bool(res.get("connected")), **res}

    if prov == "remote_llm":
        base = (body.url or _read_vault_value("REMOTE_LLM_URL")).strip().rstrip("/")
        if not base:
            return {"ok": False, "status": "empty", "detail": "No Remote LLM / HF Space URL configured"}
        health_url = f"{base}/health" if not base.endswith("/health") else base
        models_url = f"{base}/v1/models" if not base.endswith("/v1") else f"{base}/models"
        key_val = token or _read_vault_value("REMOTE_LLM_API_KEY")
        headers = {"User-Agent": "REKOV/1.0"}
        if key_val:
            headers["Authorization"] = f"Bearer {key_val}"
        for probe in (models_url, health_url):
            try:
                req = urllib.request.Request(probe, headers=headers)
                with urllib.request.urlopen(req, timeout=6) as resp:
                    return {"ok": resp.status == 200, "status": "valid", "detail": f"Remote Qwen active ({probe} HTTP {resp.status})"}
            except Exception:
                continue
        return {"ok": False, "status": "error", "detail": f"Remote LLM unreachable at {base}"}

    if prov in ("openai", "groq", "openrouter", "nvidia", "sambanova", "cohere"):
        env_map = {
            "openai": ("OPENAI_API_KEY", "https://api.openai.com/v1/models"),
            "groq": ("GROQ_API_KEY", "https://api.groq.com/openai/v1/models"),
            "openrouter": ("OPENROUTER_API_KEY", "https://openrouter.ai/api/v1/models"),
            "nvidia": ("NVIDIA_API_KEY", "https://integrate.api.nvidia.com/v1/models"),
            "sambanova": ("SAMBANOVA_API_KEY", "https://api.sambanova.ai/v1/models"),
            "cohere": ("COHERE_API_KEY", "https://api.cohere.ai/compatibility/v1/models"),
        }
        cfg_k, models_url = env_map[prov]
        key_val = token or _read_vault_value(cfg_k)
        if not key_val:
            return {"ok": False, "status": "empty", "detail": f"No {prov.upper()} key configured"}
        try:
            req = urllib.request.Request(models_url, headers={"Authorization": f"Bearer {key_val}", "User-Agent": "REKOV/1.0"})
            with urllib.request.urlopen(req, timeout=6) as resp:
                return {"ok": resp.status == 200, "status": "valid", "detail": f"Verified active ({prov.upper()} HTTP {resp.status})"}
        except urllib.error.HTTPError as he:
            return {"ok": False, "status": "invalid" if he.code in (401, 403) else "error", "detail": f"{prov.upper()} returned HTTP {he.code}"}
        except Exception as exc:
            return {"ok": False, "status": "error", "detail": str(exc)}

    if prov == "gemini":
        key_val = token or _read_vault_value("GEMINI_API_KEY")
        if not key_val:
            return {"ok": False, "status": "empty", "detail": "No GEMINI_API_KEY configured"}
        try:
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models?key={urllib.parse.quote(key_val)}",
                headers={"User-Agent": "REKOV/1.0"},
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                return {"ok": resp.status == 200, "status": "valid", "detail": f"Verified active (GEMINI HTTP {resp.status})"}
        except urllib.error.HTTPError as he:
            return {"ok": False, "status": "invalid" if he.code in (400, 401, 403) else "error", "detail": f"GEMINI HTTP {he.code}"}
        except Exception as exc:
            return {"ok": False, "status": "error", "detail": str(exc)}

    if prov == "cloudflare":
        acc = (body.url or _read_vault_value("CLOUDFLARE_ACCOUNT_ID")).strip()
        cf_tok = token or _read_vault_value("CLOUDFLARE_API_TOKEN")
        if not (acc and cf_tok):
            return {"ok": False, "status": "empty", "detail": "Need both CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN"}
        try:
            req = urllib.request.Request(
                f"https://api.cloudflare.com/client/v4/accounts/{acc}/ai/models/search?per_page=1",
                headers={"Authorization": f"Bearer {cf_tok}", "User-Agent": "REKOV/1.0"},
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                return {"ok": resp.status == 200, "status": "valid", "detail": f"Cloudflare Workers AI active (HTTP {resp.status})"}
        except urllib.error.HTTPError as he:
            return {"ok": False, "status": "invalid" if he.code in (401, 403) else "error", "detail": f"Cloudflare HTTP {he.code}"}
        except Exception as exc:
            return {"ok": False, "status": "error", "detail": str(exc)}

    if prov == "ollama":
        base = (body.url or _read_vault_value("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")
        try:
            with urllib.request.urlopen(f"{base}/api/tags", timeout=3) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                cnt = len(data.get("models") or [])
                return {"ok": True, "status": "valid", "detail": f"Ollama local daemon reachable ({cnt} models)"}
        except Exception as exc:
            return {"ok": False, "status": "error", "detail": f"Ollama not running at {base} ({exc})"}

    if prov == "elevenlabs":
        key_val = token or _read_vault_value("ELEVENLABS_API_KEY")
        if not _is_real_configured(key_val):
            return {"ok": False, "status": "empty", "detail": "No ElevenLabs API key configured"}
        try:
            req = urllib.request.Request("https://api.elevenlabs.io/v1/user", headers={"xi-api-key": key_val})
            with urllib.request.urlopen(req, timeout=5) as resp:
                return {"ok": resp.status == 200, "status": "valid", "detail": "ElevenLabs Voice API connected"}
        except urllib.error.HTTPError as he:
            return {"ok": False, "status": "invalid" if he.code in (401, 403) else "error", "detail": f"ElevenLabs HTTP {he.code}"}
        except Exception as exc:
            return {"ok": False, "status": "error", "detail": str(exc)}

    if prov == "waha":
        res = check_waha_health()
        return {"ok": bool(res.get("connected") or res.get("ok")), "status": "valid" if res.get("connected") else "error", "detail": res.get("detail") or res.get("status") or "Checked WhatsApp gateway"}

    return {"ok": False, "status": "error", "detail": f"Unknown provider: {prov}"}


