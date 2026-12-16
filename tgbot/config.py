"""
tgbot/config.py
===============
Unified path setup, configuration loader/saver, and environment bridge for the
REKOV Telegram Bot (`tgbot`) package.

Works both inside the REKOV FastAPI backend (`connection/server.py` or
`rekov/main.py`) and when launched standalone via `python -m tgbot`.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
REKOV_DIR = ROOT_DIR / "rekov"

# Ensure both project root and backend package root are importable regardless of entrypoint
for _p in (str(ROOT_DIR), str(REKOV_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

try:
    from dotenv import load_dotenv

    for _env_file in (ROOT_DIR / ".env", REKOV_DIR / ".env"):
        if _env_file.is_file():
            load_dotenv(_env_file, override=False)
except ImportError:
    pass

_env_tgbot_dir = os.getenv("TGBOT_DATA_DIR")
_env_data_dir = os.getenv("DATA_DIR")
if _env_tgbot_dir:
    DATA_DIR = Path(_env_tgbot_dir).resolve()
elif _env_data_dir:
    _abs_env_dd = Path(_env_data_dir).resolve()
    _base_dd = _abs_env_dd.parent if _abs_env_dd.name.lower() == "database" else _abs_env_dd
    DATA_DIR = _base_dd / "tgbot"
else:
    DATA_DIR = ROOT_DIR / "data" / "tgbot"
    if not DATA_DIR.parent.exists():
        DATA_DIR = REKOV_DIR / "data" / "tgbot"
DATA_DIR.mkdir(parents=True, exist_ok=True)

TG_CONFIG_FILE = Path(__file__).resolve().parent / "tg_config.json"


def _is_placeholder(val: Optional[str]) -> bool:
    if not val or not isinstance(val, str):
        return True
    cleaned = val.strip()
    if not cleaned:
        return True
    upper = cleaned.upper()
    return any(
        marker in upper
        for marker in (
            "YOUR_TELEGRAM",
            "YOUR_BOT_TOKEN",
            "YOUR_PROJECT",
            "YOUR_API_KEY",
            "PLACEHOLDER",
            "<TOKEN>",
        )
    )


def _as_bool(value: Any, default: bool = True) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def _read_json_file(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def mask_bot_token(token: str) -> str:
    cleaned = (token or "").strip()
    if not cleaned:
        return ""
    if ":" in cleaned:
        bot_id, secret = cleaned.split(":", 1)
        tail = secret[-4:] if len(secret) >= 4 else "****"
        return f"{bot_id}:***{tail}"
    return f"***{cleaned[-4:]}" if len(cleaned) >= 4 else "****"


def get_telegram_config() -> Dict[str, Any]:
    """
    Resolve active Telegram configuration across env vars, `tg_config.json`,
    and `config.json`.
    """
    tg_local = _read_json_file(TG_CONFIG_FILE)
    root_cfg = _read_json_file(ROOT_DIR / "config.json")
    rekov_cfg = _read_json_file(REKOV_DIR / "config.json")

    merged_cfg: Dict[str, Any] = {}
    merged_cfg.update(rekov_cfg)
    merged_cfg.update(root_cfg)

    tg_block = merged_cfg.get("telegram", {})
    if not isinstance(tg_block, dict):
        tg_block = {}

    if not os.environ.get("TELEGRAM_BOT_TOKEN"):
        try:
            from app.services.keys_vault import load_keys_from_supabase
            load_keys_from_supabase(force=False)
        except Exception:
            pass

    token = next(
        (
            cand.strip()
            for cand in (
                os.environ.get("TELEGRAM_BOT_TOKEN"),
                tg_local.get("bot_token"),
                tg_local.get("TELEGRAM_BOT_TOKEN"),
                tg_block.get("bot_token"),
                merged_cfg.get("TELEGRAM_BOT_TOKEN"),
            )
            if not _is_placeholder(cand)
        ),
        "",
    )

    mode_raw = (
        os.environ.get("TELEGRAM_MODE")
        or tg_local.get("mode")
        or tg_block.get("mode")
        or merged_cfg.get("TELEGRAM_MODE")
        or "auto"
    )
    mode = str(mode_raw).strip().lower()
    if mode not in {"auto", "polling", "webhook"}:
        mode = "auto"

    public_url = (
        os.environ.get("TELEGRAM_PUBLIC_URL")
        or tg_local.get("public_url")
        or tg_block.get("public_url")
        or merged_cfg.get("TELEGRAM_PUBLIC_URL")
        or ""
    ).strip().rstrip("/")

    webhook_secret = (
        os.environ.get("TELEGRAM_WEBHOOK_SECRET")
        or tg_local.get("webhook_secret")
        or tg_block.get("webhook_secret")
        or merged_cfg.get("TELEGRAM_WEBHOOK_SECRET")
        or ""
    ).strip()

    country_code = (
        os.environ.get("TELEGRAM_DEFAULT_COUNTRY_CODE")
        or tg_local.get("default_country_code")
        or tg_block.get("default_country_code")
        or merged_cfg.get("TELEGRAM_DEFAULT_COUNTRY_CODE")
        or "91"
    )
    country_code = str(country_code).strip().lstrip("+") or "91"

    enabled_raw = os.environ.get("TELEGRAM_ENABLED")
    if enabled_raw is None:
        enabled_raw = tg_local.get("enabled", tg_block.get("enabled", merged_cfg.get("TELEGRAM_ENABLED", True)))
    enabled = _as_bool(enabled_raw, default=True)

    poll_timeout_raw = (
        os.environ.get("TELEGRAM_POLL_TIMEOUT")
        or tg_local.get("poll_timeout")
        or tg_block.get("poll_timeout")
        or 25
    )
    try:
        poll_timeout = max(5, min(50, int(poll_timeout_raw)))
    except Exception:
        poll_timeout = 25

    effective_mode = mode
    if effective_mode == "auto":
        effective_mode = "webhook" if public_url.startswith("https://") else "polling"

    return {
        "bot_token": token,
        "token_configured": bool(token),
        "token_preview": mask_bot_token(token),
        "enabled": enabled,
        "mode": mode,
        "effective_mode": effective_mode,
        "public_url": public_url,
        "webhook_secret": webhook_secret,
        "default_country_code": country_code,
        "poll_timeout": poll_timeout,
        "data_dir": str(DATA_DIR),
    }


def save_telegram_config(
    *,
    bot_token: Optional[str] = None,
    enabled: Optional[bool] = None,
    mode: Optional[str] = None,
    public_url: Optional[str] = None,
    webhook_secret: Optional[str] = None,
    default_country_code: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Persist Telegram configuration into `tgbot/tg_config.json`, `config.json`,
    and runtime environment variables without disturbing unrelated settings.
    """
    current = _read_json_file(TG_CONFIG_FILE)

    if bot_token is not None:
        cleaned_token = bot_token.strip()
        if cleaned_token and not _is_placeholder(cleaned_token):
            current["bot_token"] = cleaned_token
            os.environ["TELEGRAM_BOT_TOKEN"] = cleaned_token
        elif cleaned_token == "":
            current["bot_token"] = ""
            os.environ.pop("TELEGRAM_BOT_TOKEN", None)

    if enabled is not None:
        current["enabled"] = bool(enabled)
        os.environ["TELEGRAM_ENABLED"] = "true" if enabled else "false"

    if mode is not None:
        norm_mode = mode.strip().lower()
        if norm_mode in {"auto", "polling", "webhook"}:
            current["mode"] = norm_mode
            os.environ["TELEGRAM_MODE"] = norm_mode

    if public_url is not None:
        clean_url = public_url.strip().rstrip("/")
        current["public_url"] = clean_url
        if clean_url:
            os.environ["TELEGRAM_PUBLIC_URL"] = clean_url
        else:
            os.environ.pop("TELEGRAM_PUBLIC_URL", None)

    if webhook_secret is not None:
        clean_sec = webhook_secret.strip()
        current["webhook_secret"] = clean_sec
        if clean_sec:
            os.environ["TELEGRAM_WEBHOOK_SECRET"] = clean_sec
        else:
            os.environ.pop("TELEGRAM_WEBHOOK_SECRET", None)

    if default_country_code is not None:
        clean_cc = default_country_code.strip().lstrip("+") or "91"
        current["default_country_code"] = clean_cc
        os.environ["TELEGRAM_DEFAULT_COUNTRY_CODE"] = clean_cc

    TG_CONFIG_FILE.write_text(json.dumps(current, indent=2), encoding="utf-8")

    # Sync cleanly with backend settings when available
    try:
        from app.core.config import save_config_key

        if bot_token is not None and not _is_placeholder(bot_token):
            save_config_key("TELEGRAM_BOT_TOKEN", bot_token.strip())
        if enabled is not None:
            save_config_key("TELEGRAM_ENABLED", bool(enabled))
        if mode is not None and mode.strip().lower() in {"auto", "polling", "webhook"}:
            save_config_key("TELEGRAM_MODE", mode.strip().lower())
        if public_url is not None:
            save_config_key("TELEGRAM_PUBLIC_URL", public_url.strip().rstrip("/"))
        if webhook_secret is not None:
            save_config_key("TELEGRAM_WEBHOOK_SECRET", webhook_secret.strip())
    except Exception:
        pass

    return get_telegram_config()
