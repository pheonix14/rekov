import os
import json
from pathlib import Path
from typing import Optional, Any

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

    # Extract Supabase credentials (from config.json with hardcoded fallback)
    sb = data.get("supabase", {}) if isinstance(data.get("supabase"), dict) else {}
    sb_url = (
        sb.get("url")
        or data.get("SUPABASE_URL")
        or "https://ylzpjtzeetnvypvikiqa.supabase.co"
    )
    sb_key = (
        sb.get("key")
        or data.get("SUPABASE_KEY")
        or "sb_publishable_mvS1x5C11_f5uIC9mpGukA_7vsP1jDQ"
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

    # Export to environment variables for full backward compatibility
    os.environ["SUPABASE_URL"] = sb_url
    os.environ["SUPABASE_KEY"] = sb_key
    if hf_token:
        os.environ["HF_TOKEN"] = hf_token
        os.environ["HF_API_TOKEN"] = hf_token
        os.environ["HUGGINGFACE_API_KEY"] = hf_token
    os.environ.setdefault("WAHA_BASE_URL", str(waha_base_url))
    if waha_api_key:
        os.environ.setdefault("WAHA_API_KEY", str(waha_api_key))
    os.environ.setdefault("WAHA_SESSION", str(waha_session))
    os.environ.setdefault("WAHA_DEFAULT_COUNTRY_CODE", str(waha_country_code))

    return (
        sb_url,
        sb_key,
        hf_token,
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
            with open(p, "w", encoding="utf-8") as f:
                json.dump(curr, f, indent=2)
            written = True
        except Exception:
            pass

    # Update runtime settings and environment variables
    settings.CONFIG[key] = value
    if key in ("hf_token", "HF_TOKEN", "HF_API_TOKEN"):
        settings.HF_TOKEN = value
        os.environ["HF_TOKEN"] = value
        os.environ["HF_API_TOKEN"] = value
        os.environ["HUGGINGFACE_API_KEY"] = value
    elif key == "WAHA_BASE_URL":
        settings.WAHA_BASE_URL = str(value).strip().rstrip("/")
        os.environ["WAHA_BASE_URL"] = settings.WAHA_BASE_URL
    elif key == "WAHA_API_KEY":
        settings.WAHA_API_KEY = str(value).strip()
        os.environ["WAHA_API_KEY"] = settings.WAHA_API_KEY
    elif key == "WAHA_SESSION":
        settings.WAHA_SESSION = str(value).strip() or "default"
        os.environ["WAHA_SESSION"] = settings.WAHA_SESSION
    elif key == "WAHA_DEFAULT_COUNTRY_CODE":
        settings.WAHA_DEFAULT_COUNTRY_CODE = str(value).strip().lstrip("+") or "91"
        os.environ["WAHA_DEFAULT_COUNTRY_CODE"] = settings.WAHA_DEFAULT_COUNTRY_CODE
    elif key == "WAHA_ENABLED":
        settings.WAHA_ENABLED = bool(value) if isinstance(value, bool) else str(value).strip().lower() in ("1", "true", "yes", "on")
        os.environ["WAHA_ENABLED"] = "true" if settings.WAHA_ENABLED else "false"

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
    HF_TOKEN: str = HF_TOKEN
    WAHA_BASE_URL: str = WAHA_BASE_URL
    WAHA_API_KEY: str = WAHA_API_KEY
    WAHA_SESSION: str = WAHA_SESSION
    WAHA_DEFAULT_COUNTRY_CODE: str = WAHA_DEFAULT_COUNTRY_CODE
    WAHA_ENABLED: bool = WAHA_ENABLED
    CONFIG: dict = CONFIG_DATA
    CONFIG_PATH: Optional[str] = CONFIG_PATH


settings = Settings()
