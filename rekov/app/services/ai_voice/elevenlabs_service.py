import os
import asyncio
import concurrent.futures
import threading
from collections import OrderedDict
from pathlib import Path
import requests
import edge_tts
from dotenv import load_dotenv

for _env_cand in (
    Path(__file__).resolve().parents[4] / ".env",
    Path(__file__).resolve().parents[3] / ".env",
):
    if _env_cand.is_file():
        load_dotenv(_env_cand)

import time

# Free-tier compatible built-in voice (Sarah - warm, calm hospital concierge, multilingual flash_v2_5)
DEFAULT_ELEVEN_VOICE_ID = os.getenv("ELEVENLABS_VOICE_ID") or "EXAVITQu4vr4xnSDxMaL"
_edge_tts_cooldown_until = 0.0
_elevenlabs_cooldown_until = 0.0
_tts_cache: "OrderedDict[tuple[str, str, str], bytes]" = OrderedDict()
_tts_cache_lock = threading.Lock()
_MAX_TTS_CACHE = 128
_http_session = requests.Session()


def get_elevenlabs_api_key() -> str:
    """Resolve active ElevenLabs API key dynamically from env or app settings."""
    key = (os.getenv("ELEVENLABS_API_KEY") or os.getenv("ELEVENLABS_KEY") or "").strip()
    if not key:
        try:
            from app.core.config import settings
            key = (
                getattr(settings, "ELEVENLABS_API_KEY", "")
                or settings.CONFIG.get("ELEVENLABS_API_KEY", "")
                or settings.CONFIG.get("elevenlabs_key", "")
                or ""
            ).strip()
        except Exception:
            key = ""
    if not key or len(key) < 12 or key.upper().startswith(("YOUR_", "PLACEHOLDER")):
        return ""
    return key


def get_elevenlabs_voice_id() -> str:
    """Return configured built-in ElevenLabs voice ID."""
    v = (os.getenv("ELEVENLABS_VOICE_ID") or DEFAULT_ELEVEN_VOICE_ID or "").strip()
    return v if v else "EXAVITQu4vr4xnSDxMaL"

def _detect_language(text: str) -> str:
    """Detect if text contains Devanagari or regional Indian scripts, or Hinglish patterns."""
    for ch in text:
        cp = ord(ch)
        if 0x0900 <= cp <= 0x097F: return "hi"
        if 0x0980 <= cp <= 0x09FF: return "bn"
        if 0x0B80 <= cp <= 0x0BFF: return "ta"
        if 0x0C00 <= cp <= 0x0C7F: return "te"
        if 0x0A80 <= cp <= 0x0AFF: return "gu"
        if 0x0C80 <= cp <= 0x0CFF: return "kn"
        if 0x0D00 <= cp <= 0x0D7F: return "ml"

    # Common Roman Hindi / Hinglish cues
    lower = text.lower()
    hinglish_cues = ["aapke", "aapko", "bukhar", "dard", "karein", "kahein", "karna", "hoga", "uplabdh", "kripya", "namaste", "dhanyawad", "theek"]
    if any(cue in lower for cue in hinglish_cues):
        return "hi"
        
    return "en"

def _clean_tts_text(text: str) -> str:
    """Strip system action tags, markdown stars, brackets, and extra formatting."""
    clean = text
    for tag in ["[BOOK_TICKET]", "[CHECK_QUEUE]", "[LIST_DOCTORS]", "[UPLOAD_ABHA_DOCUMENTS]"]:
        if tag in clean:
            clean = clean.split(tag)[0]
    # Remove markdown bold/italics
    clean = clean.replace("*", "").replace("#", "").replace("_", " ").strip()
    return clean

async def _stream_edge_tts(text: str, voice: str) -> bytes:
    communicate = edge_tts.Communicate(text, voice)
    chunks = []
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            chunks.append(chunk["data"])
    return b"".join(chunks)

def generate_edge_tts_audio(text: str, voice: str | None = None) -> bytes | None:
    """Generate high-definition neural Indian English / Hindi voice audio using Edge-TTS."""
    global _edge_tts_cooldown_until
    if time.monotonic() < _edge_tts_cooldown_until:
        return None

    clean = _clean_tts_text(text)
    if not clean:
        return None

    if not voice:
        lang = _detect_language(clean)
        if lang == "hi":
            voice = "hi-IN-SwaraNeural"  # Smooth natural Hindi
        elif lang == "ta":
            voice = "ta-IN-PallaviNeural"
        elif lang == "te":
            voice = "te-IN-ShrutiNeural"
        elif lang == "bn":
            voice = "bn-IN-TanishaaNeural"
        else:
            voice = "en-IN-NeerjaNeural"  # Smooth natural Indian English

    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(asyncio.run, _stream_edge_tts(clean, voice)).result(timeout=2)
    except Exception as e:
        print(f"[TTS] Edge-TTS generation error (cooling down 120s): {e}")
        _edge_tts_cooldown_until = time.monotonic() + 120.0
        return None

def _request_elevenlabs_tts(api_key: str, target_voice: str, clean_text: str) -> requests.Response:
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{target_voice}"
    headers = {
        "Accept": "audio/mpeg",
        "Content-Type": "application/json",
        "xi-api-key": api_key,
    }
    data = {
        "text": clean_text,
        "model_id": "eleven_flash_v2_5",
        "voice_settings": {
            "stability": 0.55,
            "similarity_boost": 0.78,
        },
    }
    return _http_session.post(url, json=data, headers=headers, timeout=15)


def synthesize_tts_with_meta(text: str, voice_id: str | None = None) -> tuple[bytes | None, str, bool]:
    """
    Generate TTS audio and return `(audio_bytes, provider_used, elevenlabs_configured)`.
    When an ElevenLabs API key is configured, strictly uses ElevenLabs only (never mixes Edge-TTS).
    """
    global _elevenlabs_cooldown_until
    api_key = get_elevenlabs_api_key()
    elevenlabs_configured = bool(api_key)

    clean = _clean_tts_text(text)
    if not clean:
        return None, "none", elevenlabs_configured

    if elevenlabs_configured:
        if time.monotonic() < _elevenlabs_cooldown_until:
            return None, "elevenlabs_cooldown", True

        default_voice = get_elevenlabs_voice_id()
        target_voice = (voice_id or "").strip() or default_voice
        cache_key = (target_voice, "eleven_flash_v2_5", clean)

        with _tts_cache_lock:
            cached = _tts_cache.get(cache_key)
            if cached:
                _tts_cache.move_to_end(cache_key)
                return cached, "elevenlabs", True

        try:
            response = _request_elevenlabs_tts(api_key, target_voice, clean)
            if response.status_code == 402 and target_voice != default_voice:
                response = _request_elevenlabs_tts(api_key, default_voice, clean)
                cache_key = (default_voice, "eleven_flash_v2_5", clean)

            if response.status_code == 200 and response.content:
                if len(clean) <= 260:
                    with _tts_cache_lock:
                        _tts_cache[cache_key] = response.content
                        if len(_tts_cache) > _MAX_TTS_CACHE:
                            _tts_cache.popitem(last=False)
                return response.content, "elevenlabs", True

            print(f"[TTS] ElevenLabs Error: {response.status_code} - {response.text[:250]}")
            if response.status_code in (401, 403):
                _elevenlabs_cooldown_until = time.monotonic() + 300.0
            elif response.status_code == 429:
                _elevenlabs_cooldown_until = time.monotonic() + 30.0
        except Exception as e:
            print(f"[TTS] ElevenLabs Connection Error: {e}")

        # Strictly ElevenLabs only when key is provided — never inject a secondary Edge-TTS voice
        return None, "elevenlabs_error", True

    # Only use Edge-TTS when no ElevenLabs API key is provided
    edge_audio = generate_edge_tts_audio(clean, voice=voice_id)
    return edge_audio, ("edge_tts" if edge_audio else "none"), False


def generate_tts_audio(text: str, voice_id: str | None = None) -> bytes | None:
    """Return synthesized TTS audio bytes, strictly honoring ElevenLabs-only when key is configured."""
    audio_bytes, _, _ = synthesize_tts_with_meta(text, voice_id=voice_id)
    return audio_bytes
