"""
rekov/app/services/ai_voice/stt_service.py
===========================================
Hybrid Real-Time Speech-to-Text Engine with Indian English (en-IN), Hindi (hi-IN),
Grammar-Boosted Wake/Cancel Detection, and Self-Learning Correction Memory.
"""

from __future__ import annotations

import asyncio
import atexit
import datetime
import difflib
import io
import json
import logging
import re
import subprocess
import sys
import threading
import time
import wave
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import requests

logger = logging.getLogger(__name__)

_ROOT_DIR = Path(__file__).resolve().parents[4]
_MODEL_CANDIDATES = [
    # Prefer Indian English Vosk acoustic model (en-IN) for Indian accents & names
    _ROOT_DIR / "data" / "vosk-model-en-in",
    Path.cwd() / "data" / "vosk-model-en-in",
    Path.cwd().parent / "data" / "vosk-model-en-in",
    # Secondary fallback (default bundled model)
    _ROOT_DIR / "data" / "vosk-model",
    Path.cwd() / "data" / "vosk-model",
    Path.cwd().parent / "data" / "vosk-model",
]

_LEARNED_PATH_CANDIDATES = [
    _ROOT_DIR / "rekov" / "data" / "stt_learned_corrections.json",
    _ROOT_DIR / "data" / "stt_learned_corrections.json",
    Path.cwd() / "data" / "stt_learned_corrections.json",
]

_vosk_model = None
_vosk_lock = threading.Lock()
_vosk_call_lock = threading.RLock()
_vosk_checked = False
_vosk_patched = False
_vosk_shutting_down = False
_learn_lock = threading.Lock()


def _mark_vosk_shutdown() -> None:
    global _vosk_shutting_down
    _vosk_shutting_down = True


atexit.register(_mark_vosk_shutdown)


def _patch_vosk_destructors() -> None:
    """Serialize Vosk C++ recognizer destruction & skip teardown frees during DLL unload on Windows."""
    global _vosk_patched
    if _vosk_patched:
        return
    try:
        import vosk
        from vosk.vosk_cffi import ffi as _v_ffi

        _orig_rec_free = vosk._c.vosk_recognizer_free

        def _safe_rec_free(rec_obj) -> None:
            if _vosk_shutting_down or sys.is_finalizing():
                return
            with _vosk_call_lock:
                if _vosk_shutting_down or sys.is_finalizing():
                    return
                h = getattr(rec_obj, "_handle", None)
                if h is not None and h != _v_ffi.NULL:
                    rec_obj._handle = _v_ffi.NULL
                    try:
                        _orig_rec_free(h)
                    except Exception:
                        pass

        def _safe_model_del(mod_obj) -> None:
            # Keep singleton Model handle alive until OS teardown to avoid libvosk.dll_unloaded access violations
            if _vosk_shutting_down or sys.is_finalizing():
                return
            mod_obj._handle = _v_ffi.NULL

        vosk.KaldiRecognizer.__del__ = _safe_rec_free
        vosk.KaldiRecognizer.close = _safe_rec_free
        vosk.Model.__del__ = _safe_model_del
        _vosk_patched = True
    except Exception:
        pass

_SEED_CORRECTIONS: Dict[str, str] = {
    # Common US-model mishearings of Indian English & Hindi commands
    "when to do yeah and the job": "cancel chat",
    "cancel that": "cancel chat",
    "cancel chart": "cancel chat",
    "cancel jack": "cancel chat",
    "cancel shot": "cancel chat",
    "pencil chat": "cancel chat",
    "cancer chat": "cancel chat",
    "chat band karo": "cancel chat",
    "band karo": "cancel chat",
    "start chart": "start chat",
    "star chat": "start chat",
    "start jack": "start chat",
    "start shot": "start chat",
    "chat shuru karo": "start chat",
    "shuru karo": "start chat",
    "hello health desk": "hello help desk",
    "helo help desk": "hello help desk",
    "hello help text": "hello help desk",
    "stop stop": "stop stop stop",
    "huh how many places": "how many departments",
}


def _resolve_learned_file() -> Path:
    for cand in _LEARNED_PATH_CANDIDATES:
        if cand.parent.is_dir():
            return cand
    p = Path.cwd() / "data" / "stt_learned_corrections.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _normalize_phrase(text: str) -> str:
    cleaned = re.sub(r"[^\w\s\u0900-\u097F]", " ", (text or "").lower())
    return re.sub(r"\s+", " ", cleaned).strip()


def _load_learned_store() -> dict:
    fp = _resolve_learned_file()
    if fp.is_file():
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                exact = dict(_SEED_CORRECTIONS)
                exact.update({
                    _normalize_phrase(k): str(v).strip()
                    for k, v in (data.get("exact") or {}).items()
                    if _normalize_phrase(k) and str(v).strip()
                })
                return {"exact": exact, "history": list(data.get("history") or [])}
        except Exception:
            pass
    return {"exact": dict(_SEED_CORRECTIONS), "history": []}


def _save_learned_store(store: dict) -> None:
    fp = _resolve_learned_file()
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(json.dumps(store, ensure_ascii=False, indent=2), encoding="utf-8")


def learn_stt_correction(heard: str, corrected: str) -> dict:
    """Persist a spoken mishearing -> intended phrase mapping so future STT auto-fixes it."""
    norm_heard = _normalize_phrase(heard)
    clean_corrected = (corrected or "").strip()
    if not norm_heard or not clean_corrected:
        return {"status": "skipped", "reason": "Both heard and corrected text are required."}

    with _learn_lock:
        store = _load_learned_store()
        store["exact"][norm_heard] = clean_corrected
        now_ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        existing = next(
            (h for h in store["history"] if _normalize_phrase(h.get("heard", "")) == norm_heard),
            None,
        )
        if existing:
            existing["corrected"] = clean_corrected
            existing["hits"] = int(existing.get("hits", 1)) + 1
            existing["updated_at"] = now_ts
        else:
            store["history"].insert(0, {
                "heard": heard.strip(),
                "normalized_heard": norm_heard,
                "corrected": clean_corrected,
                "hits": 1,
                "updated_at": now_ts,
            })
        store["history"] = store["history"][:200]
        _save_learned_store(store)
        return {
            "status": "learned",
            "heard": norm_heard,
            "corrected": clean_corrected,
            "total_rules": len(store["exact"]),
        }


def get_learned_corrections() -> dict:
    with _learn_lock:
        store = _load_learned_store()
        return {
            "total_rules": len(store["exact"]),
            "rules": store["exact"],
            "history": store["history"],
        }


def delete_learned_correction(heard: str) -> dict:
    norm = _normalize_phrase(heard)
    with _learn_lock:
        store = _load_learned_store()
        removed = store["exact"].pop(norm, None)
        store["history"] = [h for h in store["history"] if _normalize_phrase(h.get("heard", "")) != norm]
        _save_learned_store(store)
        return {"status": "deleted" if removed else "not_found", "heard": norm}


_FILLER_NOISE_WORDS = {
    "and", "if", "the", "a", "an", "in", "on", "at", "of", "to", "for", "from",
    "is", "it", "or", "but", "so", "as", "be", "by", "this", "that", "they",
    "we", "he", "she", "you", "your", "our", "uh", "um", "er", "erm", "ah", "oh",
    "eh", "hm", "hmm", "huh", "mhm", "uhh", "umm", "hah", "haha", "fart", "blah",
}

_STRIPPABLE_FILLERS = {
    "uh", "um", "uhh", "umm", "er", "erm", "ah", "oh", "eh", "hm", "hmm",
    "huh", "mhm", "hah", "haha", "fart", "blah", "arre", "arey", "like", "basically",
}

_CLINICAL_OR_INTENT_HINTS = {
    "doctor", "doc", "dr", "need", "want", "book", "appointment", "token", "ticket",
    "receipt", "bill", "invoice", "fee", "fees", "cost", "price", "room", "wait",
    "pain", "ache", "hurts", "fever", "cold", "cough", "heart", "chest", "cardiac",
    "cardio", "bone", "joint", "knee", "back", "fracture", "brain", "headache",
    "migraine", "nerve", "eye", "vision", "ear", "nose", "throat", "skin", "rash",
    "stomach", "liver", "gas", "acidity", "asthma", "lungs", "breathing", "kidney",
    "urine", "child", "baby", "kid", "emergency", "accident", "bleeding", "medicine",
    "pharmacy", "department", "departments", "schedule", "available", "help",
    "chahiye", "dard", "bukhar", "dil", "seena", "madad", "pet", "spet", "sir", "sar",
    "gala", "kharab", "hogya", "ulti", "chakkar", "kamar", "aankh", "kaan", "naak",
    "khujli", "moch", "haddi", "saans", "peshab", "dawa", "dast", "nind",
}


def is_meaningful_utterance(text: str) -> bool:
    """Return True if utterance contains at least one meaningful word beyond pure noise/filler."""
    tokens = re.findall(r"[a-z0-9\u0900-\u097f']+", (text or "").lower())
    if not tokens:
        return False
    if any(t.isdigit() for t in tokens):
        return True
    if all(t in _FILLER_NOISE_WORDS for t in tokens):
        return False
    if len(tokens) == 1 and len(tokens[0]) <= 1:
        return False
    return True


def extract_core_utterance(text: str) -> str:
    """
    Strip filler/hesitation/random noise tokens while preserving the user's real request.
    Example: 'huh what need heart doctor' -> 'need heart doctor'
             'hello umm need heart doctor' -> 'need heart doctor'
             'hello' -> 'hello'
             'what is my token' -> 'what is my token'
    """
    raw = (text or "").strip()
    if not raw:
        return ""
    words = raw.split()
    cleaned_words: List[str] = []
    lower_set = {re.sub(r"[^a-z0-9\u0900-\u097f]", "", w.lower()) for w in words}
    has_clinical_or_intent = any(tok in _CLINICAL_OR_INTENT_HINTS for tok in lower_set)

    for w in words:
        tok = re.sub(r"[^a-z0-9\u0900-\u097f]", "", w.lower())
        if not tok:
            continue
        if tok in _STRIPPABLE_FILLERS:
            continue
        # Drop bare "what" / leading greeting noise ONLY when concrete intent/clinical words exist
        if has_clinical_or_intent and tok in {"what", "hello", "hi", "hey", "hii", "helo"} and len(words) >= 3:
            continue
        cleaned_words.append(w)

    core = " ".join(cleaned_words).strip()
    return core if core else raw


def apply_learned_correction(text: str) -> Tuple[str, bool]:
    """
    Check if `text` matches a learned correction (exact or >=0.80 similarity),
    returning `(corrected_text, was_corrected)`.
    """
    raw = (text or "").strip()
    norm = _normalize_phrase(raw)
    if not norm:
        return raw, False

    store = _load_learned_store()
    exact: Dict[str, str] = store["exact"]

    if norm in exact:
        return exact[norm], True

    # Fuzzy match for slight variations of a learned mishearing
    best_ratio = 0.0
    best_target = None
    for k, target in exact.items():
        if abs(len(k) - len(norm)) > max(6, int(len(k) * 0.45)):
            continue
        ratio = difflib.SequenceMatcher(None, norm, k).ratio()
        if ratio > best_ratio:
            best_ratio = ratio
            best_target = target
    if best_ratio >= 0.80 and best_target:
        return best_target, True

    return raw, False


def get_vosk_model():
    """Thread-safe singleton loader for local Vosk acoustic model."""
    global _vosk_model, _vosk_checked
    if _vosk_shutting_down or sys.is_finalizing():
        return None
    if _vosk_checked:
        return _vosk_model

    with _vosk_lock:
        if _vosk_checked:
            return _vosk_model
        _vosk_checked = True
        try:
            import vosk
            _patch_vosk_destructors()
            vosk.SetLogLevel(-1)
            for cand in _MODEL_CANDIDATES:
                if cand.is_dir() and (cand / "am").exists():
                    with _vosk_call_lock:
                        _vosk_model = vosk.Model(str(cand))
                    logger.info("[STT] Loaded local Vosk model from %s", cand)
                    return _vosk_model
            logger.warning("[STT] Vosk model directory not found; using Google STT only.")
        except Exception as e:
            logger.warning("[STT] Could not load Vosk model: %s", e)
        return _vosk_model


def is_vosk_ready() -> bool:
    return get_vosk_model() is not None


_eleven_stt_cooldown_until = 0.0
_stt_http_session = requests.Session()


def _get_elevenlabs_key() -> str:
    try:
        from app.services.ai_voice.elevenlabs_service import get_elevenlabs_api_key
        return get_elevenlabs_api_key()
    except Exception:
        return ""


def is_elevenlabs_stt_ready() -> bool:
    return bool(_get_elevenlabs_key()) and time.monotonic() >= _eleven_stt_cooldown_until


def _pcm_to_wav_bytes(pcm_bytes: bytes) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _clean_scribe_text(raw: str) -> str:
    txt = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", raw or "")
    txt = re.sub(r"\s+", " ", txt).strip()
    if txt.endswith(".") and not re.search(r"\b[A-Za-z]\.$", txt) and not txt.lower().endswith(("dr.", "mr.", "ms.", "mrs.")):
        txt = txt[:-1].strip()
    return txt


_SCRIBE_LANG_MAP = {
    "en": "eng",
    "hi": "hin",
    "ta": "tam",
    "te": "tel",
    "bn": "ben",
    "kn": "kan",
    "mr": "mar",
    "gu": "guj",
    "ml": "mal",
    "pa": "pan",
}


def _elevenlabs_scribe_sync(pcm_bytes: bytes, lang: str = "en-IN") -> str:
    """Transcribe 16kHz mono PCM via ElevenLabs Scribe v2 (locks language script when comfort language is set)."""
    global _eleven_stt_cooldown_until
    api_key = _get_elevenlabs_key()
    if not api_key or time.monotonic() < _eleven_stt_cooldown_until:
        return ""

    wav_bytes = _pcm_to_wav_bytes(pcm_bytes)
    data = {"model_id": "scribe_v2", "tag_audio_events": "false"}
    req_l = (lang or "").strip().lower()
    if req_l and req_l != "auto":
        short = req_l.split("-")[0].split("_")[0]
        if short in _SCRIBE_LANG_MAP:
            data["language_code"] = _SCRIBE_LANG_MAP[short]

    try:
        resp = _stt_http_session.post(
            "https://api.elevenlabs.io/v1/speech-to-text",
            headers={"xi-api-key": api_key},
            files={"file": ("speech.wav", wav_bytes, "audio/wav")},
            data=data,
            timeout=7.5,
        )
        if resp.status_code == 200:
            payload = resp.json() if resp.content else {}
            return _clean_scribe_text(payload.get("text") or "")
        logger.warning("[STT] ElevenLabs Scribe error %s: %s", resp.status_code, resp.text[:200])
        if resp.status_code in (401, 402, 403):
            _eleven_stt_cooldown_until = time.monotonic() + 300.0
        elif resp.status_code == 429:
            _eleven_stt_cooldown_until = time.monotonic() + 60.0
    except Exception as e:
        logger.warning("[STT] ElevenLabs Scribe exception: %s", e)
        _eleven_stt_cooldown_until = time.monotonic() + 30.0
    return ""


def _google_recognize_sync(pcm_bytes: bytes, lang: str = "en-IN") -> str:
    """Blocking call to Python SpeechRecognition's Google endpoint (executed in threadpool)."""
    import speech_recognition as sr

    recognizer = sr.Recognizer()
    audio_data = sr.AudioData(pcm_bytes, 16000, 2)
    try:
        text = recognizer.recognize_google(audio_data, language=lang or "en-IN")
        return (text or "").strip()
    except sr.UnknownValueError:
        return ""
    except Exception:
        return ""


async def transcribe_pcm_hybrid(
    pcm_bytes: bytes,
    vosk_hint: str = "",
    lang: str = "auto",
    use_google: bool = True,
) -> Tuple[str, str]:
    """
    Transcribe buffered 16kHz 16-bit mono PCM speech into text.
    Priority for active chat speech:
      1. ElevenLabs Scribe v2 (high accuracy on Indian names, accents, Hindi & clinical terms)
      2. Google STT dual Indian English (en-IN) + Hindi (hi-IN)
      3. Local Vosk Indian English (en-IN) offline fallback
    Automatically applies learned user accent corrections.
    """
    if not pcm_bytes or len(pcm_bytes) < 3200:
        clean_hint, fixed = apply_learned_correction(vosk_hint.strip())
        return (clean_hint, "learned+vosk" if fixed else ("vosk" if clean_hint else "none"))

    resolved_vosk = vosk_hint.strip()
    if not resolved_vosk:
        model = get_vosk_model()
        if model is not None:
            try:
                import vosk
                _patch_vosk_destructors()
                rec = None
                with _vosk_call_lock:
                    if not _vosk_shutting_down and not sys.is_finalizing():
                        rec = vosk.KaldiRecognizer(model, 16000)
                        rec.AcceptWaveform(pcm_bytes)
                        resolved_vosk = (json.loads(rec.FinalResult()).get("text") or "").strip()
                        if hasattr(rec, "close"):
                            rec.close()
            except Exception:
                resolved_vosk = ""

    req_lang = (lang or "en-IN").strip()
    if req_lang.lower() in ("en-us", "en", ""):
        req_lang = "en-IN"

    samples = np.frombuffer(pcm_bytes[: (len(pcm_bytes) // 2) * 2], dtype=np.int16)
    pcm_rms = float(np.sqrt(np.mean(samples.astype(np.float32) ** 2))) if samples.size else 0.0
    has_audible_speech = pcm_rms >= 32.0 or len(resolved_vosk) > 0

    if use_google and len(pcm_bytes) >= 5200 and has_audible_speech:
        if req_lang == "auto":
            google_specs = [("google-en-IN", "en-IN"), ("google-hi-IN", "hi-IN")]
            el_lang = "auto"
        elif req_lang.startswith("hi"):
            google_specs = [("google-hi-IN", "hi-IN"), ("google-en-IN", "en-IN")]
            el_lang = "hi"
        else:
            google_specs = [(f"google-{req_lang}", req_lang)]
            el_lang = req_lang

        # 1. Primary cloud ASR: ElevenLabs Scribe v2 (never discarded if Google stalls)
        if is_elevenlabs_stt_ready():
            try:
                el_text = await asyncio.wait_for(
                    asyncio.to_thread(_elevenlabs_scribe_sync, pcm_bytes, el_lang),
                    timeout=8.0,
                )
                if el_text:
                    corr, was_fixed = apply_learned_correction(el_text)
                    if was_fixed:
                        return (corr, "learned+elevenlabs-scribe-v2")
                    return (el_text, "elevenlabs-scribe-v2")
            except asyncio.TimeoutError:
                pass
            except Exception:
                pass

        # 2. Fallback cloud ASR: Google STT
        try:
            tasks = [asyncio.to_thread(_google_recognize_sync, pcm_bytes, glang) for _, glang in google_specs]
            results = await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), timeout=4.0)
            google_candidates = [
                (eng_name, results[idx] if isinstance(results[idx], str) else "")
                for idx, (eng_name, _) in enumerate(google_specs)
            ]
            for eng_name, cand_txt in google_candidates:
                if cand_txt:
                    corr, was_fixed = apply_learned_correction(cand_txt)
                    if was_fixed:
                        return (corr, f"learned+{eng_name}")
            for eng_name, cand_txt in google_candidates:
                if cand_txt:
                    return (cand_txt, eng_name)
        except asyncio.TimeoutError:
            pass
        except Exception:
            pass

    if resolved_vosk:
        fixed_txt, was_fixed = apply_learned_correction(resolved_vosk)
        return (fixed_txt, "learned+vosk" if was_fixed else "vosk")
    return ("", "none")


def decode_audio_to_pcm16k(raw_bytes: bytes, filename: str = "audio.webm") -> bytes:
    """Convert uploaded WAV/WebM/OGG audio bytes to 16kHz 16-bit mono PCM."""
    ext = Path(filename).suffix.lower()
    if ext == ".pcm":
        return raw_bytes

    if ext == ".wav" and raw_bytes[:4] == b"RIFF":
        import io
        import wave
        try:
            with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
                if wf.getframerate() == 16000 and wf.getnchannels() == 1 and wf.getsampwidth() == 2:
                    return wf.readframes(wf.getnframes())
        except Exception:
            pass

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", "pipe:0",
        "-ar", "16000", "-ac", "1", "-f", "s16le", "pipe:1",
    ]
    proc = subprocess.run(cmd, input=raw_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=8)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg decode failed: {proc.stderr.decode('utf-8', errors='replace')}")
    return proc.stdout


_CMD_GRAMMAR = json.dumps([
    "yes yes yes", "yes yes", "ok ok ok", "ok ok",
    "stop stop stop", "stop stop", "stop",
    "start chat", "open chat", "begin chat", "start voice chat",
    "cancel chat", "stop chat", "close chat", "end chat",
    "[unk]",
])


class SpeechStreamSession:
    """
    Stateful streaming STT processor for a continuous 16kHz 16-bit mono PCM stream.
    Performs adaptive RMS VAD + Vosk command-grammar boost + Indian-English/Hindi Google STT
    + self-learning phrase correction.
    """

    def __init__(self, lang: str = "en-IN", use_google: bool = True):
        self.lang = lang or "en-IN"
        self.use_google = use_google
        self.model = get_vosk_model()
        self.rec = None
        self.cmd_rec = None
        if self.model is not None:
            import vosk
            with _vosk_call_lock:
                self.rec = vosk.KaldiRecognizer(self.model, 16000)
                self.cmd_rec = vosk.KaldiRecognizer(self.model, 16000, _CMD_GRAMMAR)

        self.noise_floor: float = 28.0
        self.speech_buffer = bytearray()
        self.pre_roll = bytearray()
        self.is_speech_active: bool = False
        self.voice_bytes: int = 0
        self.silence_ms: float = 0.0
        self.last_partial: str = ""
        self.current_vosk_text: str = ""

    def close(self) -> None:
        """Deterministically free Vosk C++ recognizers under lock."""
        with _vosk_call_lock:
            for attr in ("rec", "cmd_rec"):
                r = getattr(self, attr, None)
                setattr(self, attr, None)
                if r is not None and hasattr(r, "close"):
                    try:
                        r.close()
                    except Exception:
                        pass

    def set_lang(self, lang: str):
        if lang and lang.strip():
            self.lang = lang.strip()

    def set_mode(self, mode: str):
        """Switch between lightweight offline wake-word standby and full hybrid chat STT."""
        self.use_google = (mode != "wake")

    def _compute_rms(self, pcm_bytes: bytes) -> float:
        if len(pcm_bytes) < 2:
            return 0.0
        samples = np.frombuffer(pcm_bytes[: (len(pcm_bytes) // 2) * 2], dtype=np.int16)
        if samples.size == 0:
            return 0.0
        return float(np.sqrt(np.mean(samples.astype(np.float32) ** 2)))

    async def feed_pcm(self, pcm_bytes: bytes, on_processing=None) -> dict:
        if not pcm_bytes:
            return {}

        chunk_ms = (len(pcm_bytes) / 2.0) / 16.0
        rms = self._compute_rms(pcm_bytes)
        threshold = max(40.0, self.noise_floor * 1.75)
        speaking_now = rms > threshold

        if not speaking_now and not self.is_speech_active:
            self.noise_floor = max(15.0, min(140.0, self.noise_floor * 0.9 + rms * 0.1))

        events: dict = {
            "rms": round(min(100.0, (rms / 800.0) * 100.0), 1),
            "speaking": speaking_now,
        }

        # Grammar-boosted command spotter catches "yes yes yes" / "stop stop stop" / "start chat" cleanly even offline
        if self.cmd_rec is not None:
            try:
                with _vosk_call_lock:
                    if self.cmd_rec.AcceptWaveform(pcm_bytes):
                        cmd_txt = (json.loads(self.cmd_rec.Result()).get("text") or "").strip()
                    else:
                        cmd_txt = (json.loads(self.cmd_rec.PartialResult()).get("partial") or "").strip()
                if cmd_txt and cmd_txt != "[unk]" and any(
                    c in cmd_txt for c in (
                        "yes yes", "ok ok", "stop stop",
                        "start chat", "open chat", "begin chat",
                        "cancel chat", "stop chat", "close chat", "end chat",
                    )
                ):
                    events["partial"] = cmd_txt
            except Exception:
                pass

        vosk_utterance_finished = False
        if self.rec is not None:
            try:
                with _vosk_call_lock:
                    accepted = self.rec.AcceptWaveform(pcm_bytes)
                    if accepted:
                        res = json.loads(self.rec.Result())
                        phrase = (res.get("text") or "").strip()
                    else:
                        partial = (json.loads(self.rec.PartialResult()).get("partial") or "").strip()
                if accepted:
                    if phrase:
                        self.current_vosk_text = f"{self.current_vosk_text} {phrase}".strip()
                        vosk_utterance_finished = True
                elif partial and partial != self.last_partial:
                    self.last_partial = partial
                    combined_p = f"{self.current_vosk_text} {partial}".strip()
                    fixed_p, was_fixed_p = apply_learned_correction(combined_p)
                    if "partial" not in events or was_fixed_p:
                        events["partial"] = fixed_p
                    if not speaking_now:
                        speaking_now = True
                        events["speaking"] = True
            except Exception:
                pass

        self.pre_roll.extend(pcm_bytes)
        if len(self.pre_roll) > 7680:
            del self.pre_roll[: len(self.pre_roll) - 7680]

        if speaking_now:
            if not self.is_speech_active:
                self.is_speech_active = True
                self.speech_buffer.extend(self.pre_roll)
                self.pre_roll.clear()
            else:
                self.speech_buffer.extend(pcm_bytes)
            self.voice_bytes += len(pcm_bytes)
            self.silence_ms = 0.0
        elif self.is_speech_active:
            self.speech_buffer.extend(pcm_bytes)
            self.silence_ms += chunk_ms

        utterance_too_long = len(self.speech_buffer) >= (16000 * 2 * 14)
        silence_ended = self.is_speech_active and self.silence_ms >= 880.0

        if (vosk_utterance_finished and self.silence_ms >= 420.0) or silence_ended or utterance_too_long:
            tail_vosk = ""
            if self.rec is not None:
                try:
                    with _vosk_call_lock:
                        tail_vosk = (json.loads(self.rec.FinalResult()).get("text") or "").strip()
                except Exception:
                    tail_vosk = ""

            combined_vosk = f"{self.current_vosk_text} {tail_vosk}".strip()
            buf = bytes(self.speech_buffer)
            had_enough_voice = self.voice_bytes >= 2200 or len(combined_vosk) > 0

            self.speech_buffer.clear()
            self.is_speech_active = False
            self.voice_bytes = 0
            self.silence_ms = 0.0
            self.last_partial = ""
            self.current_vosk_text = ""

            if had_enough_voice:
                if on_processing is not None:
                    try:
                        await on_processing(combined_vosk)
                    except Exception:
                        pass
                final_text, engine = await transcribe_pcm_hybrid(
                    buf,
                    vosk_hint=combined_vosk,
                    lang=self.lang,
                    use_google=self.use_google,
                )
                if final_text and len(final_text.strip()) >= 1:
                    events["final"] = final_text.strip()
                    events["engine"] = engine

        return events
