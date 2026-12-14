"""
Shared MediVERSE AI assistant brand avatar & welcome-trigger helpers
for Telegram, WhatsApp, and Web UI channels.
"""

from __future__ import annotations

import hashlib
import os
import re
import urllib.parse
from pathlib import Path
from typing import Optional

DEFAULT_BACKUP_WAKE_URL = "https://rekov-1yeg.onrender.com"

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_REKOV_ROOT = Path(__file__).resolve().parents[1]

AI_AVATAR_CANDIDATES = (
    _REKOV_ROOT / "data" / "brand" / "ai_avatar.jpg",
    _PROJECT_ROOT / "rekoviu" / "public" / "ai-avatar.jpg",
    _PROJECT_ROOT / "rekoviu" / "out" / "ai-avatar.jpg",
)

_PF_HASH_MARKER = _REKOV_ROOT / "data" / "brand" / ".tg_pfp_sha256"

_PURE_GREETING_SET = {
    "hi",
    "hii",
    "hiii",
    "hiiii",
    "hello",
    "helo",
    "hlo",
    "hlw",
    "hey",
    "heyy",
    "heyyy",
    "hy",
    "yo",
    "sup",
    "namaste",
    "namaskar",
    "namaskaram",
    "pranam",
    "ram",
    "radhe",
    "salam",
    "salaam",
    "assalamualaikum",
    "adaab",
    "vanakkam",
    "sat",
    "sri",
    "akal",
    "hola",
    "bonjour",
    "greetings",
    "welcome",
    "ji",
    "sir",
    "madam",
    "bro",
    "start",
    "menu",
    "restart",
    "good",
    "morning",
    "afternoon",
    "evening",
    "night",
    "day",
}

_DEVA_GREETING_SET = {"नमस्ते", "नमस्कार", "हेलो", "हाय", "प्रणाम", "शुरू", "मेनू"}


def get_ai_avatar_path() -> Optional[Path]:
    """Return the first existing non-empty local path to the AI avatar image."""
    for candidate in AI_AVATAR_CANDIDATES:
        try:
            if candidate.is_file() and candidate.stat().st_size > 0:
                return candidate
        except OSError:
            continue
    return None


def get_ai_avatar_sha256(path: Optional[Path] = None) -> str:
    target = path or get_ai_avatar_path()
    if not target or not target.is_file():
        return ""
    return hashlib.sha256(target.read_bytes()).hexdigest()


def is_welcome_or_start_message(text: str) -> bool:
    """
    Detect `/start`, `start`, `/register`, `/menu`, `restart`, or greeting messages
    (`hi`, `hello`, `hey`, `namaste`, `good morning`, deep links like `hi REG-...`).
    """
    raw = (text or "").strip()
    if not raw:
        return True

    low = raw.lower().strip()
    if low.startswith("/"):
        cmd = low.split(None, 1)[0].split("@", 1)[0]
        if cmd in ("/start", "/register", "/menu", "/reset"):
            return True

    if re.match(r"^(?:hi|hello|hey|namaste|namaskar|start|register)\s+(?:reg[-_]?)?(?:wa[-_]?)?[a-z0-9]{4,14}$", low):
        return True

    if low in ("start", "restart", "new registration", "main menu", "menu"):
        return True

    deva_tokens = re.findall(r"[\u0900-\u097F]+", raw)
    if deva_tokens and all(tok in _DEVA_GREETING_SET for tok in deva_tokens):
        return True

    tokens = re.findall(r"[a-z]+", low)
    if 1 <= len(tokens) <= 4 and all(tok in _PURE_GREETING_SET for tok in tokens):
        # Prevent single word "good" alone without time-of-day unless combined
        if tokens == ["good"]:
            return False
        return True

    return False


def get_backup_wake_url() -> str:
    """Return validated HTTPS backup wake URL from REKOV_BACKUP_WAKE_URL or default."""
    raw = os.getenv("REKOV_BACKUP_WAKE_URL", "").strip().rstrip("/")
    if raw:
        try:
            parsed = urllib.parse.urlparse(raw)
            if parsed.scheme.lower() in ("http", "https") and parsed.netloc:
                return raw
        except Exception:
            pass
    return DEFAULT_BACKUP_WAKE_URL


def append_backup_wake_notice(
    reply_text: str,
    lang: str = "en",
    backup_url: Optional[str] = None,
) -> str:
    """Append the 2-minute backup wake link to bot welcome replies idempotently."""
    clean = (reply_text or "").strip()
    url = ""
    if backup_url:
        cand = str(backup_url).strip().rstrip("/")
        try:
            parsed = urllib.parse.urlparse(cand)
            if parsed.scheme.lower() in ("http", "https") and parsed.netloc:
                url = cand
        except Exception:
            url = ""
    if not url:
        url = get_backup_wake_url()
    if url in clean:
        return clean
    notice = (
        f"अगर मैं 2 मिनट में जवाब न दूँ, तो मुझे जगाने के लिए यहाँ क्लिक करें: {url}"
        if (lang or "").lower().startswith("hi")
        else f"If I don't reply in 2 minutes, click to awake me up: {url}"
    )
    return f"{clean}\n\n{notice}" if clean else notice


def ensure_welcome_greeting_text(reply_text: str, lang: str = "en") -> str:
    """Guarantee a warm Hello / Welcome greeting header and 2-minute backup wake link."""
    clean = (reply_text or "").strip()
    low = clean.lower()
    if "welcome" in low or "swagat" in low or "स्वागत" in clean:
        return append_backup_wake_notice(clean, lang=lang)
    hello_line = (
        "Namaste! Welcome to MediVERSE Hospital!"
        if (lang or "").lower().startswith("hi")
        else "Hello! Welcome to MediVERSE Hospital!"
    )
    with_header = f"{hello_line}\n\n{clean}" if clean else hello_line
    return append_backup_wake_notice(with_header, lang=lang)


def sync_telegram_profile_photo_if_needed(client: object, force: bool = False) -> dict:
    """Upload ai_avatar.jpg as the Telegram bot profile photo once per avatar hash."""
    avatar_path = get_ai_avatar_path()
    if not avatar_path:
        return {"ok": False, "skipped": True, "reason": "ai_avatar.jpg not found"}
    if not getattr(client, "is_configured", False):
        return {"ok": False, "skipped": True, "reason": "telegram client not configured"}

    digest = get_ai_avatar_sha256(avatar_path)
    if not force and _PF_HASH_MARKER.is_file():
        try:
            if _PF_HASH_MARKER.read_text(encoding="utf-8").strip() == digest:
                return {"ok": True, "already_synced": True, "sha256": digest}
        except OSError:
            pass

    setter = getattr(client, "set_my_profile_photo", None)
    if not callable(setter):
        return {"ok": False, "reason": "set_my_profile_photo missing"}

    res = setter(avatar_path)
    if isinstance(res, dict) and res.get("ok"):
        try:
            _PF_HASH_MARKER.parent.mkdir(parents=True, exist_ok=True)
            _PF_HASH_MARKER.write_text(digest, encoding="utf-8")
        except OSError:
            pass
    return res if isinstance(res, dict) else {"ok": False, "result": res}
