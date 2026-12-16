import os
import sys
import json
from pathlib import Path
from typing import Optional, Any


def configure_utf8_stdio() -> None:
    """Ensure Windows consoles and pipes never raise UnicodeEncodeError on UTF-8 logs."""
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def safe_print(*args: Any, **kwargs: Any) -> None:
    """Print safely even if stdout/stderr is wrapped by a non-UTF-8 encoding."""
    try:
        print(*args, **kwargs)
    except UnicodeEncodeError:
        enc = getattr(sys.stdout, "encoding", None) or "ascii"
        sep = kwargs.get("sep", " ")
        end = kwargs.get("end", "\n")
        text = sep.join(str(a) for a in args) + end
        safe_text = text.encode(enc, errors="replace").decode(enc, errors="replace")
        sys.stdout.write(safe_text)
        if kwargs.get("flush"):
            sys.stdout.flush()


configure_utf8_stdio()

try:
    from dotenv import load_dotenv
    _CFG_ROOT = Path(__file__).resolve().parents[3]
    _CFG_BACKEND = Path(__file__).resolve().parents[2]
    for _env_file in (_CFG_ROOT / ".env", _CFG_BACKEND / ".env"):
        if _env_file.is_file():
            load_dotenv(_env_file)
except ImportError:
    pass

def _get_config_candidates():
    return [
        Path(__file__).resolve().parent.parent.parent.parent / "config.json",  # workspace root
        Path(__file__).resolve().parent.parent.parent / "config.json",         # rekov/config.json
        Path(os.getcwd()) / "config.json",
    ]

def _is_placeholder(val: Optional[str]) -> bool:
    if not val or not isinstance(val, str):
        return True
    v = val.strip()
    if not v:
        return True
    upper = v.upper()
    return any(tok in upper for tok in ("YOUR_PROJECT", "YOUR_SUPABASE", "YOUR_ELEVENLABS", "YOUR_TELEGRAM", "YOUR_BOT_TOKEN", "YOUR_API_KEY", "PLACEHOLDER"))


def _load_config():
    # Search locations for config.json
    candidates = _get_config_candidates()
    data = {}
    loaded_from = None
    for c in candidates:
        if c.is_file():
            try:
                with open(c, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    loaded_from = str(c)
                    break
            except Exception:
                pass

    # Extract Supabase credentials (skip placeholder templates in config files/env)
    sb = data.get("supabase", {}) if isinstance(data.get("supabase"), dict) else {}
    sb_url = next(
        (
            cand.strip()
            for cand in (
                os.environ.get("SUPABASE_URL"),
                sb.get("url"),
                data.get("SUPABASE_URL"),
                "https://tqokmuqqxypatwhmgzgx.supabase.co",
            )
            if not _is_placeholder(cand)
        ),
        "https://tqokmuqqxypatwhmgzgx.supabase.co",
    )
    sb_key = next(
        (
            cand.strip()
            for cand in (
                os.environ.get("SUPABASE_KEY"),
                sb.get("key"),
                data.get("SUPABASE_KEY"),
                "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRxb2ttdXFxeHlwYXR3aG1nemd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxNDU2MDksImV4cCI6MjExMTcyMTYwOX0.Bzaisbwjk2SrElha9B8cD8mjedma43dPoDM5MfNBdrA",
            )
            if not _is_placeholder(cand)
        ),
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRxb2ttdXFxeHlwYXR3aG1nemd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxNDU2MDksImV4cCI6MjExMTcyMTYwOX0.Bzaisbwjk2SrElha9B8cD8mjedma43dPoDM5MfNBdrA",
    )

    # Extract Hugging Face token (from config.json with fallback)
    hf_token = (
        data.get("hf_token")
        or data.get("HF_TOKEN")
        or data.get("HF_API_TOKEN")
        or data.get("HUGGINGFACE_API_KEY")
        or os.environ.get("HF_TOKEN")
        or os.environ.get("HF_API_TOKEN")
        or os.environ.get("HUGGINGFACE_API_KEY")
        or ""
    )

    # Extract ElevenLabs API key & default voice (env overrides config.json, ignoring placeholders)
    elevenlabs_key = next(
        (
            cand.strip()
            for cand in (
                os.environ.get("ELEVENLABS_API_KEY"),
                os.environ.get("ELEVENLABS_KEY"),
                data.get("ELEVENLABS_API_KEY"),
                data.get("elevenlabs_key"),
            )
            if not _is_placeholder(cand)
        ),
        "",
    )
    elevenlabs_voice_id = (
        os.environ.get("ELEVENLABS_VOICE_ID")
        or data.get("ELEVENLABS_VOICE_ID")
        or data.get("elevenlabs_voice_id")
        or "EXAVITQu4vr4xnSDxMaL"
    )

    # Extract WAHA (WhatsApp HTTP API) configuration
    waha_cfg = data.get("waha", {}) if isinstance(data.get("waha"), dict) else {}
    waha_base_url = (
        os.environ.get("WAHA_BASE_URL")
        or waha_cfg.get("base_url")
        or data.get("WAHA_BASE_URL")
        or "http://localhost:3001"
    )
    waha_api_key = (
        os.environ.get("WAHA_API_KEY")
        or waha_cfg.get("api_key")
        or data.get("WAHA_API_KEY")
        or ""
    )
    waha_session = (
        os.environ.get("WAHA_SESSION")
        or waha_cfg.get("session")
        or data.get("WAHA_SESSION")
        or "default"
    )
    waha_country_code = (
        os.environ.get("WAHA_DEFAULT_COUNTRY_CODE")
        or waha_cfg.get("default_country_code")
        or data.get("WAHA_DEFAULT_COUNTRY_CODE")
        or "91"
    )
    waha_enabled_raw = (
        os.environ.get("WAHA_ENABLED")
        if os.environ.get("WAHA_ENABLED") is not None
        else waha_cfg.get("enabled", data.get("WAHA_ENABLED", True))
    )
    waha_enabled = (
        waha_enabled_raw
        if isinstance(waha_enabled_raw, bool)
        else str(waha_enabled_raw).strip().lower() in ("1", "true", "yes", "on")
    )

    # Extract Telegram Bot configuration
    tg_cfg = data.get("telegram", {}) if isinstance(data.get("telegram"), dict) else {}
    telegram_bot_token = next(
        (
            cand.strip()
            for cand in (
                os.environ.get("TELEGRAM_BOT_TOKEN"),
                tg_cfg.get("bot_token"),
                data.get("TELEGRAM_BOT_TOKEN"),
            )
            if not _is_placeholder(cand)
        ),
        "",
    )
    telegram_mode = str(
        os.environ.get("TELEGRAM_MODE")
        or tg_cfg.get("mode")
        or data.get("TELEGRAM_MODE")
        or "auto"
    ).strip().lower()
    if telegram_mode not in ("auto", "polling", "webhook"):
        telegram_mode = "auto"
    telegram_public_url = str(
        os.environ.get("TELEGRAM_PUBLIC_URL")
        or tg_cfg.get("public_url")
        or data.get("TELEGRAM_PUBLIC_URL")
        or ""
    ).strip().rstrip("/")
    telegram_webhook_secret = str(
        os.environ.get("TELEGRAM_WEBHOOK_SECRET")
        or tg_cfg.get("webhook_secret")
        or data.get("TELEGRAM_WEBHOOK_SECRET")
        or ""
    ).strip()
    telegram_enabled_raw = (
        os.environ.get("TELEGRAM_ENABLED")
        if os.environ.get("TELEGRAM_ENABLED") is not None
        else tg_cfg.get("enabled", data.get("TELEGRAM_ENABLED", True))
    )
    telegram_enabled = (
        telegram_enabled_raw
        if isinstance(telegram_enabled_raw, bool)
        else str(telegram_enabled_raw).strip().lower() in ("1", "true", "yes", "on")
    )
    if telegram_bot_token:
        os.environ["TELEGRAM_BOT_TOKEN"] = telegram_bot_token
    os.environ.setdefault("TELEGRAM_MODE", telegram_mode)
    if telegram_public_url:
        os.environ.setdefault("TELEGRAM_PUBLIC_URL", telegram_public_url)
    if telegram_webhook_secret:
        os.environ.setdefault("TELEGRAM_WEBHOOK_SECRET", telegram_webhook_secret)
    os.environ.setdefault("TELEGRAM_ENABLED", "true" if telegram_enabled else "false")

    # Export to environment variables for full backward compatibility
    os.environ["SUPABASE_URL"] = sb_url
    os.environ["SUPABASE_KEY"] = sb_key
    sb_service_key = (
        os.environ.get("SUPABASE_SERVICE_KEY")
        or sb.get("service_key")
        or data.get("SUPABASE_SERVICE_KEY")
        or ""
    ).strip()
    if sb_service_key and not _is_placeholder(sb_service_key):
        os.environ["SUPABASE_SERVICE_KEY"] = sb_service_key
    if hf_token:
        os.environ["HF_TOKEN"] = hf_token
        os.environ["HF_API_TOKEN"] = hf_token
        os.environ["HUGGINGFACE_API_KEY"] = hf_token
    if elevenlabs_key:
        os.environ["ELEVENLABS_API_KEY"] = elevenlabs_key
    os.environ.setdefault("ELEVENLABS_VOICE_ID", str(elevenlabs_voice_id))
    for _opt_env in (
        "OPENAI_API_KEY",
        "OPENAI_MODEL",
        "GROQ_API_KEY",
        "GROQ_MODEL",
        "OPENROUTER_API_KEY",
        "OPENROUTER_MODEL",
        "GEMINI_API_KEY",
        "GEMINI_MODEL",
        "OLLAMA_URL",
        "OLLAMA_MODEL",
        "WASENDERAPI_BASE_URL",
        "WASENDERAPI_KEY",
        "WASENDERAPI_API_KEY",
        "WASENDER_API_KEY",
        "WASENDER_API_KEY_BACKUP",
        "WHATSAPP_BOT_PHONE",
        "WHATSAPP_PUBLIC_URL",
        "WHATSAPP_TOKEN",
        "WHATSAPP_PHONE_ID",
    ):
        _val = os.environ.get(_opt_env) or data.get(_opt_env)
        if _val and not _is_placeholder(str(_val)):
            os.environ[_opt_env] = str(_val).strip()
    os.environ.setdefault("WAHA_BASE_URL", str(waha_base_url))
    if waha_api_key:
        os.environ.setdefault("WAHA_API_KEY", str(waha_api_key))
    os.environ.setdefault("WAHA_SESSION", str(waha_session))
    os.environ.setdefault("WAHA_DEFAULT_COUNTRY_CODE", str(waha_country_code))

    listen_247_raw = (
        os.environ.get("LISTEN_24_7")
        if os.environ.get("LISTEN_24_7") is not None
        else data.get("LISTEN_24_7", data.get("listen_247", False))
    )
    listen_247 = (
        listen_247_raw
        if isinstance(listen_247_raw, bool)
        else str(listen_247_raw).strip().lower() in ("1", "true", "yes", "on")
    )
    os.environ["LISTEN_24_7"] = "true" if listen_247 else "false"

    return (
        sb_url,
        sb_key,
        hf_token,
        elevenlabs_key,
        str(elevenlabs_voice_id),
        str(waha_base_url),
        str(waha_api_key),
        str(waha_session),
        str(waha_country_code),
        waha_enabled,
        data,
        loaded_from,
    )


(
    SUPABASE_URL,
    SUPABASE_KEY,
    HF_TOKEN,
    ELEVENLABS_API_KEY,
    ELEVENLABS_VOICE_ID,
    WAHA_BASE_URL,
    WAHA_API_KEY,
    WAHA_SESSION,
    WAHA_DEFAULT_COUNTRY_CODE,
    WAHA_ENABLED,
    CONFIG_DATA,
    CONFIG_PATH,
) = _load_config()


def save_config_key(key: str, value: Any) -> bool:
    """Save a key/value pair back to config.json and update runtime settings & env."""
    global settings
    candidates = _get_config_candidates()
    written = False
    for p in candidates:
        try:
            curr = {}
            if p.is_file():
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        curr = json.load(f)
                except Exception:
                    curr = {}
            curr[key] = value
            if key == "hf_token":
                curr["HF_TOKEN"] = value
            if key in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_KEY"):
                sb_block = curr.get("supabase") if isinstance(curr.get("supabase"), dict) else {}
                sb_sub = {"SUPABASE_URL": "url", "SUPABASE_KEY": "key", "SUPABASE_SERVICE_KEY": "service_key"}[key]
                sb_block[sb_sub] = str(value or "").strip()
                curr["supabase"] = sb_block
            waha_key_map = {
                "WAHA_BASE_URL": ("base_url", str(value).strip().rstrip("/")),
                "WAHA_API_KEY": ("api_key", str(value).strip()),
                "WAHA_SESSION": ("session", str(value).strip() or "default"),
                "WAHA_DEFAULT_COUNTRY_CODE": ("default_country_code", str(value).strip().lstrip("+") or "91"),
                "WAHA_ENABLED": ("enabled", bool(value) if isinstance(value, bool) else str(value).strip().lower() in ("1", "true", "yes", "on")),
            }
            if key in waha_key_map:
                sub_key, normalized_val = waha_key_map[key]
                waha_block = curr.get("waha") if isinstance(curr.get("waha"), dict) else {}
                waha_block[sub_key] = normalized_val
                curr["waha"] = waha_block
            with open(p, "w", encoding="utf-8") as f:
                json.dump(curr, f, indent=2)
            written = True
        except Exception:
            pass

    # Update runtime settings and environment variables
    settings.CONFIG[key] = value
    if key in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_KEY"):
        clean_sv = str(value or "").strip()
        if key == "SUPABASE_URL":
            settings.SUPABASE_URL = clean_sv
        elif key == "SUPABASE_KEY":
            settings.SUPABASE_KEY = clean_sv
        elif key == "SUPABASE_SERVICE_KEY":
            settings.SUPABASE_SERVICE_KEY = clean_sv
        if clean_sv:
            os.environ[key] = clean_sv
        else:
            os.environ.pop(key, None)
    elif key in ("hf_token", "HF_TOKEN", "HF_API_TOKEN"):
        settings.HF_TOKEN = value
        os.environ["HF_TOKEN"] = value
        os.environ["HF_API_TOKEN"] = value
        os.environ["HUGGINGFACE_API_KEY"] = value
    elif key in ("elevenlabs_key", "ELEVENLABS_API_KEY", "ELEVENLABS_KEY"):
        clean_ek = str(value or "").strip()
        settings.ELEVENLABS_API_KEY = clean_ek
        if clean_ek:
            os.environ["ELEVENLABS_API_KEY"] = clean_ek
        else:
            os.environ.pop("ELEVENLABS_API_KEY", None)
    elif key == "ELEVENLABS_VOICE_ID":
        clean_ev = str(value or "").strip() or "EXAVITQu4vr4xnSDxMaL"
        settings.ELEVENLABS_VOICE_ID = clean_ev
        os.environ["ELEVENLABS_VOICE_ID"] = clean_ev
    elif key in ("OPENAI_API_KEY", "OPENAI_MODEL", "GROQ_API_KEY", "GROQ_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OLLAMA_URL", "OLLAMA_MODEL"):
        clean_ov = str(value or "").strip()
        if clean_ov:
            os.environ[key] = clean_ov
        else:
            os.environ.pop(key, None)
    elif key == "WAHA_BASE_URL":
        settings.WAHA_BASE_URL = str(value).strip().rstrip("/")
        os.environ["WAHA_BASE_URL"] = settings.WAHA_BASE_URL
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["base_url"] = settings.WAHA_BASE_URL
        settings.CONFIG["waha"] = w
    elif key == "WAHA_API_KEY":
        settings.WAHA_API_KEY = str(value).strip()
        os.environ["WAHA_API_KEY"] = settings.WAHA_API_KEY
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["api_key"] = settings.WAHA_API_KEY
        settings.CONFIG["waha"] = w
    elif key == "WAHA_SESSION":
        settings.WAHA_SESSION = str(value).strip() or "default"
        os.environ["WAHA_SESSION"] = settings.WAHA_SESSION
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["session"] = settings.WAHA_SESSION
        settings.CONFIG["waha"] = w
    elif key == "WAHA_DEFAULT_COUNTRY_CODE":
        settings.WAHA_DEFAULT_COUNTRY_CODE = str(value).strip().lstrip("+") or "91"
        os.environ["WAHA_DEFAULT_COUNTRY_CODE"] = settings.WAHA_DEFAULT_COUNTRY_CODE
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["default_country_code"] = settings.WAHA_DEFAULT_COUNTRY_CODE
        settings.CONFIG["waha"] = w
    elif key == "WAHA_ENABLED":
        settings.WAHA_ENABLED = bool(value) if isinstance(value, bool) else str(value).strip().lower() in ("1", "true", "yes", "on")
        os.environ["WAHA_ENABLED"] = "true" if settings.WAHA_ENABLED else "false"
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["enabled"] = settings.WAHA_ENABLED
        settings.CONFIG["waha"] = w
    elif key == "TELEGRAM_BOT_TOKEN":
        settings.TELEGRAM_BOT_TOKEN = str(value or "").strip()
        if settings.TELEGRAM_BOT_TOKEN:
            os.environ["TELEGRAM_BOT_TOKEN"] = settings.TELEGRAM_BOT_TOKEN
        else:
            os.environ.pop("TELEGRAM_BOT_TOKEN", None)
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["bot_token"] = settings.TELEGRAM_BOT_TOKEN
        settings.CONFIG["telegram"] = tg
    elif key == "TELEGRAM_MODE":
        norm_mode = str(value or "auto").strip().lower()
        settings.TELEGRAM_MODE = norm_mode if norm_mode in ("auto", "polling", "webhook") else "auto"
        os.environ["TELEGRAM_MODE"] = settings.TELEGRAM_MODE
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["mode"] = settings.TELEGRAM_MODE
        settings.CONFIG["telegram"] = tg
    elif key == "TELEGRAM_PUBLIC_URL":
        settings.TELEGRAM_PUBLIC_URL = str(value or "").strip().rstrip("/")
        if settings.TELEGRAM_PUBLIC_URL:
            os.environ["TELEGRAM_PUBLIC_URL"] = settings.TELEGRAM_PUBLIC_URL
        else:
            os.environ.pop("TELEGRAM_PUBLIC_URL", None)
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["public_url"] = settings.TELEGRAM_PUBLIC_URL
        settings.CONFIG["telegram"] = tg
    elif key == "TELEGRAM_WEBHOOK_SECRET":
        settings.TELEGRAM_WEBHOOK_SECRET = str(value or "").strip()
        if settings.TELEGRAM_WEBHOOK_SECRET:
            os.environ["TELEGRAM_WEBHOOK_SECRET"] = settings.TELEGRAM_WEBHOOK_SECRET
        else:
            os.environ.pop("TELEGRAM_WEBHOOK_SECRET", None)
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["webhook_secret"] = settings.TELEGRAM_WEBHOOK_SECRET
        settings.CONFIG["telegram"] = tg
    elif key == "TELEGRAM_ENABLED":
        settings.TELEGRAM_ENABLED = bool(value) if isinstance(value, bool) else str(value).strip().lower() in ("1", "true", "yes", "on")
        os.environ["TELEGRAM_ENABLED"] = "true" if settings.TELEGRAM_ENABLED else "false"
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["enabled"] = settings.TELEGRAM_ENABLED
        settings.CONFIG["telegram"] = tg
    elif key == "LISTEN_24_7":
        settings.LISTEN_24_7 = bool(value) if isinstance(value, bool) else str(value).strip().lower() in ("1", "true", "yes", "on")
        os.environ["LISTEN_24_7"] = "true" if settings.LISTEN_24_7 else "false"
        settings.CONFIG["LISTEN_24_7"] = settings.LISTEN_24_7
    elif key not in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_KEY"):
        clean_misc = str(value or "").strip()
        if clean_misc:
            os.environ[key] = clean_misc
            settings.CONFIG[key] = clean_misc
        else:
            os.environ.pop(key, None)
            settings.CONFIG.pop(key, None)

    # Persist all non-Supabase API keys/config directly into Supabase `rekov_keys`
    if key not in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ACCESS_TOKEN"):
        try:
            from app.services.keys_vault import upsert_key_in_supabase

            if upsert_key_in_supabase(key, value):
                written = True
        except Exception:
            pass

    return written


class Settings:
    PROJECT_NAME: str = "rekov API"
    VERSION: str = "1.0.0"
    API_V1_STR: str = "/api/v1"
    CORS_ORIGINS: list[str] = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://rekov.onrender.com",
        "*",
    ]
    SUPABASE_URL: str = SUPABASE_URL
    SUPABASE_KEY: str = SUPABASE_KEY
    SUPABASE_SERVICE_KEY: str = (os.environ.get("SUPABASE_SERVICE_KEY") or "").strip()
    HF_TOKEN: str = HF_TOKEN
    ELEVENLABS_API_KEY: str = ELEVENLABS_API_KEY
    ELEVENLABS_VOICE_ID: str = ELEVENLABS_VOICE_ID
    WAHA_BASE_URL: str = WAHA_BASE_URL
    WAHA_API_KEY: str = WAHA_API_KEY
    WAHA_SESSION: str = WAHA_SESSION
    WAHA_DEFAULT_COUNTRY_CODE: str = WAHA_DEFAULT_COUNTRY_CODE
    WAHA_ENABLED: bool = WAHA_ENABLED
    TELEGRAM_BOT_TOKEN: str = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    TELEGRAM_MODE: str = os.environ.get("TELEGRAM_MODE", "auto")
    TELEGRAM_PUBLIC_URL: str = os.environ.get("TELEGRAM_PUBLIC_URL", "")
    TELEGRAM_WEBHOOK_SECRET: str = os.environ.get("TELEGRAM_WEBHOOK_SECRET", "")
    TELEGRAM_ENABLED: bool = os.environ.get("TELEGRAM_ENABLED", "true").lower() in ("1", "true", "yes", "on")
    LISTEN_24_7: bool = os.environ.get("LISTEN_24_7", "false").lower() in ("1", "true", "yes", "on")
    CONFIG: dict = CONFIG_DATA
    CONFIG_PATH: Optional[str] = CONFIG_PATH


settings = Settings()
