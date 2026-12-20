"""
rekov/app/services/keys_vault.py
================================
Centralized Supabase Cloud Secrets Vault (`public.rekov_keys`).

Architecture:
  - Only Supabase credentials (`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_KEY`, etc.)
    live in Render Secrets / environment variables.
  - All other runtime API keys & bot configuration (`HF_TOKEN`, `OPENAI_API_KEY`,
    `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `ELEVENLABS_API_KEY`,
    `TELEGRAM_BOT_TOKEN`, `WASENDERAPI_KEY`, `WASENDER_API_KEY_BACKUP`, `WAHA_API_KEY`,
    etc.) are loaded from and saved to Supabase table `rekov_keys`.
"""

from __future__ import annotations

import datetime
import os
import threading
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.core.config import _is_placeholder, settings

REKOV_KEYS_TABLE = "rekov_keys"

# Keys that MUST remain in Render Secrets / .env rather than inside `rekov_keys`
SUPABASE_SECRET_NAMES: frozenset[str] = frozenset({
    "SUPABASE_URL",
    "SUPABASE_KEY",
    "SUPABASE_SERVICE_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_ACCESS_TOKEN",
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_KEY",
})

# Canonical metadata for non-Supabase API keys & config stored in `rekov_keys`
# Format: key_name -> (category, is_secret, description, aliases)
MANAGED_KEY_META: Dict[str, Tuple[str, bool, str, Tuple[str, ...]]] = {
    "HF_TOKEN": ("ai", True, "Hugging Face Inference API Token", ("hf_token", "HF_API_TOKEN", "HUGGINGFACE_API_KEY")),
    "REKOV_AI_MODE": ("ai", False, "Active AI mode (local / huggingface / simple)", ("ai_mode",)),
    "REKOV_NONBLOCKING_COLD_LLM": ("ai", False, "Defer cold local neural warmup behind async thread", ()),
    "REMOTE_LLM_URL": ("ai", False, "Remote OpenAI/Ollama Qwen Server URL (e.g. Free 16GB HF Space)", ("REKOV_REMOTE_LLM_URL", "remote_llm_url")),
    "REMOTE_LLM_MODEL": ("ai", False, "Remote OpenAI-Compatible Model Name", ("remote_llm_model",)),
    "REMOTE_LLM_API_KEY": ("ai", True, "Remote LLM Optional Bearer Key", ("remote_llm_api_key",)),
    "OPENAI_API_KEY": ("ai", True, "OpenAI API Key", ("openai_api_key",)),
    "OPENAI_MODEL": ("ai", False, "OpenAI Model Identifier", ()),
    "GROQ_API_KEY": ("ai", True, "Groq Cloud API Key", ("groq_api_key",)),
    "GROQ_MODEL": ("ai", False, "Groq Model Identifier", ()),
    "NVIDIA_API_KEY": ("ai", True, "NVIDIA NIM Free Developer API Key", ("nvidia_api_key",)),
    "NVIDIA_MODEL": ("ai", False, "NVIDIA NIM Model Identifier", ("nvidia_model",)),
    "SAMBANOVA_API_KEY": ("ai", True, "SambaNova Cloud Free API Key", ("sambanova_api_key",)),
    "SAMBANOVA_MODEL": ("ai", False, "SambaNova Model Identifier", ("sambanova_model",)),
    "CLOUDFLARE_API_TOKEN": ("ai", True, "Cloudflare Workers AI Free Token", ("cloudflare_api_token",)),
    "CLOUDFLARE_ACCOUNT_ID": ("ai", False, "Cloudflare Account ID for Workers AI", ("cloudflare_account_id",)),
    "CLOUDFLARE_MODEL": ("ai", False, "Cloudflare Workers AI Model Slug", ("cloudflare_model",)),
    "COHERE_API_KEY": ("ai", True, "Cohere Free Trial API Key", ("cohere_api_key",)),
    "COHERE_MODEL": ("ai", False, "Cohere Model Identifier", ("cohere_model",)),
    "OPENROUTER_API_KEY": ("ai", True, "OpenRouter API Key", ("openrouter_api_key",)),
    "OPENROUTER_MODEL": ("ai", False, "OpenRouter Model Identifier", ()),
    "GEMINI_API_KEY": ("ai", True, "Google Gemini API Key", ("gemini_api_key",)),
    "GEMINI_MODEL": ("ai", False, "Google Gemini Model Identifier", ()),
    "OLLAMA_URL": ("ai", False, "Local Ollama Daemon URL", ()),
    "OLLAMA_MODEL": ("ai", False, "Local Ollama Model Tag", ()),
    "ELEVENLABS_API_KEY": ("voice", True, "ElevenLabs Neural TTS API Key", ("elevenlabs_key",)),
    "ELEVENLABS_VOICE_ID": ("voice", False, "ElevenLabs Voice Profile ID", ()),
    "TELEGRAM_BOT_TOKEN": ("messaging", True, "Telegram BotFather Token", ()),
    "TELEGRAM_ENABLED": ("messaging", False, "Enable Telegram Bot", ()),
    "TELEGRAM_MODE": ("messaging", False, "Telegram Delivery Mode (auto / polling / webhook)", ()),
    "TELEGRAM_DEFAULT_COUNTRY_CODE": ("messaging", False, "Telegram Phone Normalization Country Code", ()),
    "TELEGRAM_PUBLIC_URL": ("messaging", False, "Telegram Public Webhook URL", ()),
    "TELEGRAM_WEBHOOK_SECRET": ("messaging", True, "Telegram Webhook Secret Token", ()),
    "WASENDERAPI_BASE_URL": ("messaging", False, "WaSender API Base URL", ()),
    "WASENDERAPI_KEY": ("messaging", True, "WaSender API Key", ("WASENDERAPI_API_KEY", "WASENDER_API_KEY", "wasender_api_key")),
    "WASENDER_API_KEY_BACKUP": ("messaging", True, "WaSender Backup API Key", ("wasender_api_key_backup",)),
    "WHATSAPP_BOT_PHONE": ("messaging", False, "WhatsApp Business Bot Phone Number", ()),
    "WHATSAPP_PUBLIC_URL": ("messaging", False, "WhatsApp Webhook / Connect Base URL", ()),
    "WAHA_ENABLED": ("messaging", False, "Enable WAHA Messaging Gateway", ()),
    "WAHA_BASE_URL": ("messaging", False, "WAHA HTTP Gateway URL", ()),
    "WAHA_API_KEY": ("messaging", True, "WAHA HTTP Gateway API Key", ()),
    "WAHA_SESSION": ("messaging", False, "WAHA Session Name", ()),
    "WAHA_DEFAULT_COUNTRY_CODE": ("messaging", False, "WAHA Default Country Code", ()),
    "WHATSAPP_TOKEN": ("messaging", True, "Meta WhatsApp Cloud API Token", ()),
    "WHATSAPP_PHONE_ID": ("messaging", False, "Meta WhatsApp Phone Number ID", ()),
    "LISTEN_24_7": ("voice", False, "Enable Always-On Voice Listener", ()),
    "ADVANCE_GESTURE": ("kiosk", False, "Enable Advance Gesture Proximity Filter", ()),
    "ADVANCE_GESTURE_DISTANCE": ("kiosk", False, "Advance Gesture Activation Distance Score", ()),
    "GESTURE_POINTER_SPEED": ("kiosk", False, "Hand Gesture Pointer Speed Multiplier", ()),
    "GESTURE_SENSITIVITY": ("kiosk", False, "Hand Gesture Pinch Sensitivity", ()),
}

ALIAS_TO_CANONICAL: Dict[str, str] = {}
for _canon, (_cat, _sec, _desc, _aliases) in MANAGED_KEY_META.items():
    ALIAS_TO_CANONICAL[_canon] = _canon
    ALIAS_TO_CANONICAL[_canon.lower()] = _canon
    for _al in _aliases:
        ALIAS_TO_CANONICAL[_al] = _canon
        ALIAS_TO_CANONICAL[_al.lower()] = _canon

_vault_lock = threading.Lock()
_cached_vault_values: Dict[str, str] = {}
_last_loaded_ts: float = 0.0
_DEFAULT_TTL_SECS: float = 60.0


def canonical_key_name(key_name: str) -> str:
    clean = str(key_name or "").strip()
    if not clean:
        return ""
    return ALIAS_TO_CANONICAL.get(clean) or ALIAS_TO_CANONICAL.get(clean.lower()) or clean


def is_supabase_secret_name(key_name: str) -> bool:
    return str(key_name or "").strip().upper() in SUPABASE_SECRET_NAMES


def _is_test_sandbox() -> bool:
    from app.services.session_sync import _is_test_sandbox as _sess_sandbox
    return _sess_sandbox()


def _apply_key_to_runtime(canon: str, val_str: str) -> None:
    """Apply a key retrieved from Supabase `rekov_keys` (or updated via UI) cleanly in memory."""
    if not canon or is_supabase_secret_name(canon):
        return
    clean = str(val_str if val_str is not None else "").strip()

    if canon == "HF_TOKEN":
        settings.HF_TOKEN = clean
        settings.CONFIG["hf_token"] = clean
        settings.CONFIG["HF_TOKEN"] = clean
        for env_k in ("HF_TOKEN", "HF_API_TOKEN", "HUGGINGFACE_API_KEY"):
            if clean:
                os.environ[env_k] = clean
            else:
                os.environ.pop(env_k, None)
    elif canon == "REKOV_AI_MODE":
        norm = clean.lower() if clean.lower() in ("local", "huggingface", "simple") else "local"
        settings.CONFIG["ai_mode"] = norm
        settings.CONFIG["REKOV_AI_MODE"] = norm
        os.environ["REKOV_AI_MODE"] = norm
    elif canon == "ELEVENLABS_API_KEY":
        settings.ELEVENLABS_API_KEY = clean
        settings.CONFIG["ELEVENLABS_API_KEY"] = clean
        if clean:
            os.environ["ELEVENLABS_API_KEY"] = clean
        else:
            os.environ.pop("ELEVENLABS_API_KEY", None)
    elif canon == "ELEVENLABS_VOICE_ID":
        ev = clean or "EXAVITQu4vr4xnSDxMaL"
        settings.ELEVENLABS_VOICE_ID = ev
        settings.CONFIG["ELEVENLABS_VOICE_ID"] = ev
        os.environ["ELEVENLABS_VOICE_ID"] = ev
    elif canon == "TELEGRAM_BOT_TOKEN":
        settings.TELEGRAM_BOT_TOKEN = clean
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["bot_token"] = clean
        settings.CONFIG["telegram"] = tg
        settings.CONFIG["TELEGRAM_BOT_TOKEN"] = clean
        if clean:
            os.environ["TELEGRAM_BOT_TOKEN"] = clean
        else:
            os.environ.pop("TELEGRAM_BOT_TOKEN", None)
    elif canon == "TELEGRAM_ENABLED":
        en = clean.lower() in ("1", "true", "yes", "on")
        settings.TELEGRAM_ENABLED = en
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["enabled"] = en
        settings.CONFIG["telegram"] = tg
        os.environ["TELEGRAM_ENABLED"] = "true" if en else "false"
    elif canon == "TELEGRAM_MODE":
        mode = clean.lower() if clean.lower() in ("auto", "polling", "webhook") else "auto"
        settings.TELEGRAM_MODE = mode
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["mode"] = mode
        settings.CONFIG["telegram"] = tg
        os.environ["TELEGRAM_MODE"] = mode
    elif canon == "TELEGRAM_PUBLIC_URL":
        pub = clean.rstrip("/")
        settings.TELEGRAM_PUBLIC_URL = pub
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["public_url"] = pub
        settings.CONFIG["telegram"] = tg
        if pub:
            os.environ["TELEGRAM_PUBLIC_URL"] = pub
        else:
            os.environ.pop("TELEGRAM_PUBLIC_URL", None)
    elif canon == "TELEGRAM_WEBHOOK_SECRET":
        settings.TELEGRAM_WEBHOOK_SECRET = clean
        tg = settings.CONFIG.get("telegram") if isinstance(settings.CONFIG.get("telegram"), dict) else {}
        tg["webhook_secret"] = clean
        settings.CONFIG["telegram"] = tg
        if clean:
            os.environ["TELEGRAM_WEBHOOK_SECRET"] = clean
        else:
            os.environ.pop("TELEGRAM_WEBHOOK_SECRET", None)
    elif canon == "WASENDERAPI_KEY":
        settings.CONFIG["WASENDERAPI_KEY"] = clean
        settings.CONFIG["wasender_api_key"] = clean
        for env_k in ("WASENDERAPI_KEY", "WASENDERAPI_API_KEY", "WASENDER_API_KEY"):
            if clean:
                os.environ[env_k] = clean
            else:
                os.environ.pop(env_k, None)
    elif canon == "WASENDER_API_KEY_BACKUP":
        settings.CONFIG["wasender_api_key_backup"] = clean
        settings.CONFIG["WASENDER_API_KEY_BACKUP"] = clean
        if clean:
            os.environ["WASENDER_API_KEY_BACKUP"] = clean
        else:
            os.environ.pop("WASENDER_API_KEY_BACKUP", None)
    elif canon == "WAHA_ENABLED":
        en = clean.lower() in ("1", "true", "yes", "on")
        settings.WAHA_ENABLED = en
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["enabled"] = en
        settings.CONFIG["waha"] = w
        os.environ["WAHA_ENABLED"] = "true" if en else "false"
    elif canon == "WAHA_BASE_URL":
        u = clean.rstrip("/") or "http://localhost:3001"
        settings.WAHA_BASE_URL = u
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["base_url"] = u
        settings.CONFIG["waha"] = w
        os.environ["WAHA_BASE_URL"] = u
    elif canon == "WAHA_API_KEY":
        settings.WAHA_API_KEY = clean
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["api_key"] = clean
        settings.CONFIG["waha"] = w
        if clean:
            os.environ["WAHA_API_KEY"] = clean
        else:
            os.environ.pop("WAHA_API_KEY", None)
    elif canon == "WAHA_SESSION":
        sn = clean or "default"
        settings.WAHA_SESSION = sn
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["session"] = sn
        settings.CONFIG["waha"] = w
        os.environ["WAHA_SESSION"] = sn
    elif canon == "WAHA_DEFAULT_COUNTRY_CODE":
        cc = clean.lstrip("+") or "91"
        settings.WAHA_DEFAULT_COUNTRY_CODE = cc
        w = settings.CONFIG.get("waha") if isinstance(settings.CONFIG.get("waha"), dict) else {}
        w["default_country_code"] = cc
        settings.CONFIG["waha"] = w
        os.environ["WAHA_DEFAULT_COUNTRY_CODE"] = cc
    elif canon == "LISTEN_24_7":
        en = clean.lower() in ("1", "true", "yes", "on")
        settings.LISTEN_24_7 = en
        settings.CONFIG["LISTEN_24_7"] = en
        os.environ["LISTEN_24_7"] = "true" if en else "false"
    else:
        settings.CONFIG[canon] = clean
        if clean:
            os.environ[canon] = clean
        else:
            os.environ.pop(canon, None)


def get_cached_vault_value(key_name: str) -> str:
    canon = canonical_key_name(key_name)
    with _vault_lock:
        return _cached_vault_values.get(canon, "")


def load_keys_from_supabase(
    *,
    force: bool = False,
    apply_to_runtime: bool = True,
    client: Any = None,
) -> Dict[str, str]:
    """
    Fetch non-Supabase API keys from Supabase `rekov_keys` and hydrate runtime settings/env.
    Uses cached TTL unless `force=True`. Never stores or overwrites SUPABASE_* credentials.
    """
    global _last_loaded_ts
    now = time.monotonic()
    with _vault_lock:
        if not force and _cached_vault_values and (now - _last_loaded_ts) < _DEFAULT_TTL_SECS:
            return dict(_cached_vault_values)

    if client is None:
        if _is_test_sandbox():
            return {}
        from app.services.storage_service import get_supabase_client, is_supabase_reachable, resolve_supabase_credentials
        url, key = resolve_supabase_credentials()
        if not (url and key and is_supabase_reachable(url)):
            return {}
        client = get_supabase_client()
    if client is None:
        return {}

    try:
        from app.services.storage_service import resolve_supabase_table
        tbl = resolve_supabase_table(REKOV_KEYS_TABLE)
        res = client.table(tbl).select("key_name,key_value,category,is_secret").execute()
        rows = res.data or []
    except Exception as exc:
        print(f"[REKOV KEYS VAULT] Load note: {exc}")
        return {}

    loaded: Dict[str, str] = {}
    for r in rows:
        raw_name = str(r.get("key_name") or "").strip()
        if not raw_name or is_supabase_secret_name(raw_name):
            continue
        canon = canonical_key_name(raw_name)
        val = str(r.get("key_value") if r.get("key_value") is not None else "").strip()
        if _is_placeholder(val):
            val = ""
        loaded[canon] = val
        if apply_to_runtime and val:
            _apply_key_to_runtime(canon, val)

    with _vault_lock:
        _cached_vault_values.clear()
        _cached_vault_values.update(loaded)
        _last_loaded_ts = now

    return dict(loaded)


def upsert_key_in_supabase(
    key_name: str,
    key_value: Any,
    *,
    category: Optional[str] = None,
    is_secret: Optional[bool] = None,
    description: Optional[str] = None,
    client: Any = None,
) -> bool:
    """Persist a single non-Supabase API key/setting into `public.rekov_keys`."""
    canon = canonical_key_name(key_name)
    if not canon or is_supabase_secret_name(canon):
        return False

    val_str = str(key_value if key_value is not None else "").strip()
    meta = MANAGED_KEY_META.get(canon)
    cat = category or (meta[0] if meta else "general")
    sec = bool(is_secret if is_secret is not None else (meta[1] if meta else True))
    desc = description if description is not None else (meta[2] if meta else canon)

    _apply_key_to_runtime(canon, val_str)
    with _vault_lock:
        _cached_vault_values[canon] = val_str

    if client is None:
        if _is_test_sandbox():
            return False
        from app.services.storage_service import get_supabase_client, is_supabase_reachable, resolve_supabase_credentials
        url, key = resolve_supabase_credentials()
        if not (url and key and is_supabase_reachable(url)):
            return False
        client = get_supabase_client()
    if client is None:
        return False

    try:
        from app.services.storage_service import resolve_supabase_table
        tbl = resolve_supabase_table(REKOV_KEYS_TABLE)
        payload = {
            "key_name": canon,
            "key_value": val_str,
            "category": cat,
            "is_secret": sec,
            "description": desc,
            "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
        client.table(tbl).upsert(payload, on_conflict="key_name").execute()
        return True
    except Exception as exc:
        print(f"[REKOV KEYS VAULT] Upsert failed ({canon}): {exc}")
        return False


def bulk_upsert_keys_to_supabase(
    key_values: Dict[str, Any],
    *,
    skip_empty: bool = True,
    client: Any = None,
) -> int:
    """Batch upsert non-Supabase API keys into `public.rekov_keys`."""
    if not isinstance(key_values, dict):
        return 0
    if client is None:
        if _is_test_sandbox():
            return 0
        from app.services.storage_service import get_supabase_client, is_supabase_reachable, resolve_supabase_credentials
        url, key = resolve_supabase_credentials()
        if not (url and key and is_supabase_reachable(url)):
            return 0
        client = get_supabase_client()
    if client is None:
        return 0

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    dedup: Dict[str, dict] = {}
    for raw_k, raw_v in key_values.items():
        canon = canonical_key_name(raw_k)
        if not canon or is_supabase_secret_name(canon):
            continue
        if raw_v is None:
            continue
        val_str = str(raw_v).strip()
        if skip_empty and (not val_str or _is_placeholder(val_str)):
            continue
        meta = MANAGED_KEY_META.get(canon)
        dedup[canon] = {
            "key_name": canon,
            "key_value": val_str,
            "category": meta[0] if meta else "general",
            "is_secret": meta[1] if meta else True,
            "description": meta[2] if meta else canon,
            "updated_at": now_iso,
        }

    rows = list(dedup.values())
    if not rows:
        return 0

    try:
        from app.services.storage_service import resolve_supabase_table
        tbl = resolve_supabase_table(REKOV_KEYS_TABLE)
        for i in range(0, len(rows), 50):
            client.table(tbl).upsert(rows[i : i + 50], on_conflict="key_name").execute()
        with _vault_lock:
            for r in rows:
                _cached_vault_values[r["key_name"]] = r["key_value"]
                _apply_key_to_runtime(r["key_name"], r["key_value"])
        return len(rows)
    except Exception as exc:
        print(f"[REKOV KEYS VAULT] Bulk upsert failed: {exc}")
        return 0


def parse_env_secrets_file(path: Path) -> Dict[str, str]:
    """Parse key=value lines from a local `.env` or `secret.txt` file safely."""
    out: Dict[str, str] = {}
    if not path.is_file():
        return out
    for raw_line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        val = v.strip()
        if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
            val = val[1:-1]
        out[k.strip()] = val
    return out
