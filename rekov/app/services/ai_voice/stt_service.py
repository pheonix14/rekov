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

try:
    import numpy as np
except ImportError:
    np = None  # Optional in minimal headless deployments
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
            # Keep singleton/native model handles from running C++ destructors during DLL unload
            try:
                if hasattr(mod_obj, "_handle"):
                    mod_obj._handle = _v_ffi.NULL
            except Exception:
                pass

        vosk.KaldiRecognizer.__del__ = _safe_rec_free
        vosk.KaldiRecognizer.close = _safe_rec_free
        vosk.Model.__del__ = _safe_model_del
        for cls_name in ("SpkModel", "BatchModel", "BatchRecognizer"):
            cls_obj = getattr(vosk, cls_name, None)
            if cls_obj is not None and hasattr(cls_obj, "__del__"):
                cls_obj.__del__ = _safe_model_del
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
    "we", "he", "she", "you", "your", "our", "will", "win", "though", "although",
    "there", "here", "then", "now", "well", "just", "uh", "um", "er", "erm", "ah",
    "oh", "eh", "hm", "hmm", "huh", "mhm", "uhh", "umm", "hah", "haha", "fart", "blah",
}

_COMMON_ASR_GARBAGE_PHRASES = {
    "they will win", "it will win", "the will win", "though", "although",
    "thank you", "you know", "what is", "there is",
}

_DEVANAGARI_EXACT_NAMES: Dict[str, str] = {
    "दलविंदर": "Dalwinder",
    "दलविन्दर": "Dalwinder",
    "दिलविंदर": "Dalwinder",
    "बलविंदर": "Balwinder",
    "कुलविंदर": "Kulwinder",
    "राजिंदर": "Rajinder",
    "सुरिंदर": "Surinder",
    "देविंदर": "Devinder",
    "रविंदर": "Ravinder",
    "सतिंदर": "Satinder",
    "परमिंदर": "Parminder",
    "महिंदर": "Mahender",
    "नरिंदर": "Narender",
    "जोगिंदर": "Joginder",
    "मोहिंदर": "Mohinder",
    "लखविंदर": "Lakhwinder",
    "हरजिंदर": "Harjinder",
    "अमरिंदर": "Amrinder",
    "हरप्रीत": "Harpreet",
    "गुरप्रीत": "Gurpreet",
    "जसप्रीत": "Jaspreet",
    "मनप्रीत": "Manpreet",
    "तरनप्रीत": "Taranpreet",
    "सिमरनजीत": "Simranjeet",
    "रणजीत": "Ranjit",
    "चरनजीत": "Charanjit",
    "अमरजीत": "Amarjit",
    "इंदरजीत": "Inderjit",
    "परमजीत": "Paramjit",
    "सुखदेव": "Sukhdev",
    "हरदीप": "Hardeep",
    "मनदीप": "Mandeep",
    "संदीप": "Sandeep",
    "कुलदीप": "Kuldeep",
    "प्रदीप": "Pradeep",
    "जयदीप": "Jaideep",
    "गगनदीप": "Gagandeep",
    "सिंह": "Singh",
    "सिंघ": "Singh",
    "कौर": "Kaur",
    "गिल": "Gill",
    "संधू": "Sandhu",
    "सिद्धू": "Sidhu",
    "ढिल्लों": "Dhillon",
    "शर्मा": "Sharma",
    "वर्मा": "Verma",
    "गुप्ता": "Gupta",
    "पटेल": "Patel",
    "खान": "Khan",
    "कुमार": "Kumar",
    "यादव": "Yadav",
    "जोशी": "Joshi",
    "मिश्रा": "Mishra",
    "तिवारी": "Tiwari",
    "पांडे": "Pandey",
    "जैन": "Jain",
    "अग्रवाल": "Agarwal",
    "कपूर": "Kapoor",
    "मल्होत्रा": "Malhotra",
    "चोपड़ा": "Chopra",
    "भाटिया": "Bhatia",
    "नायर": "Nair",
    "अय्यर": "Iyer",
    "मेनन": "Menon",
    "रेड्डी": "Reddy",
    "राव": "Rao",
    "सेन": "Sen",
    "दास": "Das",
    "रॉय": "Roy",
    "राजू": "Raju",
    "काजू": "Kaju",
    "अमित": "Amit",
    "राहुल": "Rahul",
    "रोहन": "Rohan",
    "राजेश": "Rajesh",
    "सुरेश": "Suresh",
    "महेश": "Mahesh",
    "रमेश": "Ramesh",
    "दिनेश": "Dinesh",
    "आरव": "Aarav",
    "करण": "Karan",
    "वकार": "Waqar",
    "रदर": "Rader",
    "चौधरी": "Choudhary",
    "ठाकुर": "Thakur",
    "चौहान": "Chauhan",
    "राठौड़": "Rathore",
    "देशमुख": "Deshmukh",
    "कुलकर्णी": "Kulkarni",
}

_DEV_INDEP_VOWELS = {
    "\u0905": "a", "\u0906": "aa", "\u0907": "i", "\u0908": "ee",
    "\u0909": "u", "\u090a": "oo", "\u090b": "ri", "\u090f": "e",
    "\u0910": "ai", "\u0913": "o", "\u0914": "au", "\u0911": "o",
}

_DEV_CONSONANTS = {
    "\u0915": "k", "\u0916": "kh", "\u0917": "g", "\u0918": "gh", "\u0919": "ng",
    "\u091a": "ch", "\u091b": "chh", "\u091c": "j", "\u091d": "jh", "\u091e": "ny",
    "\u091f": "t", "\u0920": "th", "\u0921": "d", "\u0922": "dh", "\u0923": "n",
    "\u0924": "t", "\u0925": "th", "\u0926": "d", "\u0927": "dh", "\u0928": "n",
    "\u092a": "p", "\u092b": "ph", "\u092c": "b", "\u092d": "bh", "\u092e": "m",
    "\u092f": "y", "\u0930": "r", "\u0932": "l", "\u0935": "v",
    "\u0936": "sh", "\u0937": "sh", "\u0938": "s", "\u0939": "h",
    "\u0958": "q", "\u0959": "kh", "\u095a": "gh", "\u095b": "z",
    "\u095c": "d", "\u095d": "dh", "\u095e": "f", "\u095f": "y",
}

_DEV_MATRAS = {
    "\u093e": "a", "\u093f": "i", "\u0940": "i", "\u0941": "u", "\u0942": "u",
    "\u0943": "ri", "\u0947": "e", "\u0948": "ai", "\u094b": "o", "\u094c": "au",
    "\u0945": "e", "\u0949": "o",
}


def _transliterate_devanagari_word(word: str) -> str:
    clean = re.sub(r"[^\u0900-\u097F]", "", word or "")
    if not clean:
        return word
    if clean in _DEVANAGARI_EXACT_NAMES:
        return _DEVANAGARI_EXACT_NAMES[clean]

    out: List[str] = []
    n = len(clean)
    i = 0
    while i < n:
        ch = clean[i]
        nxt = clean[i + 1] if i + 1 < n else ""
        if ch in _DEV_INDEP_VOWELS:
            out.append(_DEV_INDEP_VOWELS[ch])
            i += 1
            continue
        if ch in _DEV_CONSONANTS:
            base = _DEV_CONSONANTS[ch]
            if nxt == "\u093c":  # nukta
                nukta_map = {"k": "q", "kh": "kh", "g": "gh", "j": "z", "ph": "f", "d": "d", "dh": "dh"}
                base = nukta_map.get(base, base)
                i += 1
                nxt = clean[i + 1] if i + 1 < n else ""
            out.append(base)
            if nxt == "\u094d":  # virama/halant
                i += 2
            elif nxt in _DEV_MATRAS:
                out.append(_DEV_MATRAS[nxt])
                i += 2
            else:
                # Apply inherent 'a' unless final consonant of word
                if i < n - 1 and nxt not in ("\u0902", "\u0901", "\u0903"):
                    out.append("a")
                elif nxt in ("\u0902", "\u0901"):
                    out.append("a")
                i += 1
            continue
        if ch in ("\u0902", "\u0901"):  # anusvara / chandrabindu
            out.append("n")
        elif ch == "\u0903":  # visarga
            out.append("h")
        i += 1

    joined = "".join(out).strip()
    if not joined:
        return word
    return joined[:1].upper() + joined[1:]


def transliterate_devanagari_to_roman(text: str) -> str:
    """Convert Devanagari Indian names cleanly into Roman script while leaving Latin words intact."""
    raw = (text or "").strip()
    if not raw or not any("\u0900" <= c <= "\u097F" for c in raw):
        return raw
    parts = re.split(r"(\s+)", raw)
    converted: List[str] = []
    for p in parts:
        if not p or p.isspace():
            converted.append(p)
        elif any("\u0900" <= c <= "\u097F" for c in p):
            converted.append(_transliterate_devanagari_word(p))
        else:
            converted.append(p)
    return "".join(converted).strip()


def _is_noise_or_filler_phrase(txt: str) -> bool:
    low = _normalize_phrase(txt)
    if not low:
        return True
    if low in _COMMON_ASR_GARBAGE_PHRASES:
        return True
    toks = low.split()
    return all(t in _FILLER_NOISE_WORDS for t in toks)


def _looks_like_spelled_letters(txt: str) -> bool:
    raw = (txt or "").strip()
    if not raw:
        return False
    toks = re.findall(r"[A-Za-z]+", raw)
    if not toks:
        return False
    single_alpha = sum(1 for t in toks if len(t) == 1)
    if single_alpha >= 2:
        return True
    if re.search(r"\b[A-Za-z]\s+(?:for|as\s+in|like)\s+", raw, re.IGNORECASE):
        return True
    if toks[-1].lower() in {"for", "double"} or (len(toks) == 1 and len(toks[0]) == 1):
        return True
    return False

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


def is_meaningful_utterance(text: str, intake_stage: str = "") -> bool:
    """Return True if utterance contains meaningful content (allowing single spelled letters in ASK_NAME)."""
    tokens = re.findall(r"[a-z0-9\u0900-\u097f']+", (text or "").lower())
    if not tokens:
        return False
    if any(t.isdigit() for t in tokens):
        return True
    st_up = str(intake_stage or "").upper()
    if st_up in ("ASK_NAME", "CONFIRM_NAME"):
        if any(len(t) == 1 and t.isalpha() for t in tokens):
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

    with _vosk_lock:
        if _vosk_shutting_down or sys.is_finalizing():
            return None
        if _vosk_checked:
            return _vosk_model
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
        finally:
            _vosk_checked = True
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


def _score_name_stt_candidate(
    text: str,
    engine: str,
    *,
    prefer_roman: bool = True,
) -> tuple[float, str]:
    """Rank ASR hypotheses during ASK_NAME to resist filler glitches on Indian accents & names."""
    clean = (text or "").strip()
    if not clean:
        return -100.0, ""
    if _is_noise_or_filler_phrase(clean):
        return -10.0, clean
    has_dev = any("\u0900" <= c <= "\u097F" for c in clean)
    display = transliterate_devanagari_to_roman(clean) if (has_dev and prefer_roman) else clean
    score = 10.0
    toks = [t for t in re.split(r"\s+", display) if t]
    if _looks_like_spelled_letters(display):
        score += 18.0
    if len(toks) >= 2:
        score += 8.0
    # Slight priority boost when Scribe / Google en-IN produce multi-letter non-filler names
    if engine.startswith("elevenlabs"):
        score += 3.0
    elif "en-IN" in engine:
        score += 2.5
    elif has_dev:
        score += 2.0
    # Penalize isolated ultra-short 2-3 char common words unless spelled
    if len(toks) == 1 and len(toks[0]) <= 3 and not _looks_like_spelled_letters(display):
        score -= 4.0
    return score, display


async def _run_cloud_asr_candidates(
    pcm_bytes: bytes,
    google_specs: List[Tuple[str, str]],
    el_lang: str,
    *,
    el_timeout: float = 4.2,
    google_timeout: float = 4.0,
) -> List[Tuple[str, str]]:
    """Run available cloud ASR backends in parallel for a single 16kHz mono PCM buffer."""
    coros = []
    eng_names: List[str] = []
    if is_elevenlabs_stt_ready():
        coros.append(asyncio.wait_for(asyncio.to_thread(_elevenlabs_scribe_sync, pcm_bytes, el_lang), timeout=el_timeout))
        eng_names.append("elevenlabs-scribe-v2")
    for g_eng, glang in google_specs:
        coros.append(asyncio.wait_for(asyncio.to_thread(_google_recognize_sync, pcm_bytes, glang), timeout=google_timeout))
        eng_names.append(g_eng)

    out: List[Tuple[str, str]] = []
    if coros:
        try:
            results = await asyncio.gather(*coros, return_exceptions=True)
            for idx, eng_name in enumerate(eng_names):
                res = results[idx]
                if isinstance(res, str) and res.strip():
                    out.append((eng_name, res.strip()))
        except Exception:
            pass
    return out


def _vosk_recognize_pcm_sync(pcm_bytes: bytes) -> str:
    """Run offline Vosk recognition over a full 16kHz 16-bit mono PCM buffer."""
    model = get_vosk_model()
    if model is None or not pcm_bytes or _vosk_shutting_down or sys.is_finalizing():
        return ""
    try:
        import vosk
        _patch_vosk_destructors()
        rec = None
        with _vosk_call_lock:
            if not _vosk_shutting_down and not sys.is_finalizing():
                rec = vosk.KaldiRecognizer(model, 16000)
                rec.AcceptWaveform(pcm_bytes)
                txt = (json.loads(rec.FinalResult()).get("text") or "").strip()
                if hasattr(rec, "close"):
                    rec.close()
                return txt
    except Exception:
        pass
    return ""


async def transcribe_pcm_hybrid(
    pcm_bytes: bytes,
    vosk_hint: str = "",
    lang: str = "auto",
    use_google: bool = True,
    intake_stage: str = "START",
) -> Tuple[str, str]:
    """
    Transcribe buffered 16kHz 16-bit mono PCM speech into text.
    During active chat, runs ElevenLabs Scribe v2 + Google en-IN/hi-IN in parallel (<4.2s max),
    prefers Indian accents / spelled names over stray filler words in ASK_NAME, and automatically
    transliterates Devanagari names to Roman script when the UI session is in English/Auto.
    """
    if not pcm_bytes or len(pcm_bytes) < 3200:
        clean_hint, fixed = apply_learned_correction(vosk_hint.strip())
        return (clean_hint, "learned+vosk" if fixed else ("vosk" if clean_hint else "none"))

    resolved_vosk = vosk_hint.strip()
    if not resolved_vosk:
        resolved_vosk = _vosk_recognize_pcm_sync(pcm_bytes)

    req_lang = (lang or "en-IN").strip()
    if req_lang.lower() in ("en-us", "en", ""):
        req_lang = "en-IN"

    stage_up = str(intake_stage or "START").upper()
    is_name_stage = stage_up in ("ASK_NAME", "CONFIRM_NAME")
    is_digit_or_form_stage = is_name_stage or stage_up in ("ASK_PHONE", "CONFIRM_PHONE", "ASK_AGE", "CONFIRM_AGE")

    if np is not None:
        samples = np.frombuffer(pcm_bytes[: (len(pcm_bytes) // 2) * 2], dtype=np.int16)
        pcm_rms = float(np.sqrt(np.mean(samples.astype(np.float32) ** 2))) if samples.size else 0.0
        has_audible_speech = pcm_rms >= 26.0 or len(resolved_vosk) > 0
    else:
        has_audible_speech = len(pcm_bytes) >= 4800 or len(resolved_vosk) > 0

    candidates: List[Tuple[str, str]] = []
    if use_google and len(pcm_bytes) >= 4800 and has_audible_speech:
        if req_lang == "auto" or is_name_stage:
            # Query BOTH Indian English and Hindi endpoints in parallel during Indian name capture
            google_specs = [("google-en-IN", "en-IN"), ("google-hi-IN", "hi-IN")]
            el_lang = "auto" if req_lang == "auto" else req_lang
        elif req_lang.startswith("hi"):
            google_specs = [("google-hi-IN", "hi-IN"), ("google-en-IN", "en-IN")]
            el_lang = "hi"
        else:
            google_specs = [(f"google-{req_lang}", req_lang)]
            el_lang = req_lang

        candidates.extend(
            await _run_cloud_asr_candidates(pcm_bytes, google_specs, el_lang, el_timeout=4.2, google_timeout=4.0)
        )

    if resolved_vosk:
        candidates.append(("vosk", resolved_vosk))

    if not candidates:
        return ("", "none")

    # Prioritize explicitly learned user overrides across any engine
    for eng_name, raw_txt in candidates:
        corr, was_fixed = apply_learned_correction(raw_txt)
        if was_fixed and corr:
            return (corr, f"learned+{eng_name}")

    # Name / Indian-accent ranking: avoid returning filler garbage when another engine decoded the name
    if is_name_stage or req_lang == "auto" or is_digit_or_form_stage:
        prefer_roman = not req_lang.lower().startswith("hi")
        best_score = -999.0
        best_val = ""
        best_eng = "none"
        for eng_name, raw_txt in candidates:
            sc, normalized = _score_name_stt_candidate(raw_txt, eng_name, prefer_roman=prefer_roman)
            if sc > best_score and normalized:
                best_score = sc
                best_val = normalized
                best_eng = (
                    f"{eng_name}+translit"
                    if any("\u0900" <= c <= "\u097F" for c in raw_txt) and normalized != raw_txt
                    else eng_name
                )
        if best_val:
            return (best_val, best_eng)

    first_eng, first_txt = candidates[0]
    return (first_txt, first_eng)


def _prepare_note_pcm(pcm_bytes: bytes) -> Tuple[bytes, float, bool]:
    """
    Trim dead leading/trailing silence and gently normalize soft microphone gain
    for higher accuracy batch decoding of recorded Voice Notes.
    Returns `(prepared_pcm, duration_sec, has_audible_speech)`.
    """
    even_len = (len(pcm_bytes) // 2) * 2
    if even_len < 1600:
        return (b"", 0.0, False)

    duration_sec = round(even_len / 32000.0, 1)
    if np is None:
        return (pcm_bytes[:even_len], duration_sec, True)
    samples = np.frombuffer(pcm_bytes[:even_len], dtype=np.int16).astype(np.float32)
    win = 800  # 50ms window at 16kHz
    n_wins = max(1, len(samples) // win)
    reshaped = samples[: n_wins * win].reshape(n_wins, win) if len(samples) >= win else samples.reshape(1, -1)
    win_rms = np.sqrt(np.mean(reshaped ** 2, axis=1))
    max_win_rms = float(win_rms.max()) if win_rms.size else 0.0
    peak = float(np.max(np.abs(samples))) if samples.size else 0.0

    if max_win_rms < 16.0 and peak < 160.0:
        return (pcm_bytes[:even_len], duration_sec, False)

    active_idx = np.where(win_rms >= 18.0)[0]
    if active_idx.size > 0:
        start_sample = max(0, int(active_idx[0]) * win - 4000)
        end_sample = min(len(samples), (int(active_idx[-1]) + 1) * win + 4000)
        trimmed = samples[start_sample:end_sample]
    else:
        trimmed = samples

    if trimmed.size < 800:
        trimmed = samples

    trimmed_peak = float(np.max(np.abs(trimmed))) if trimmed.size else 0.0
    if 120.0 <= trimmed_peak < 14000.0:
        gain = min(8.0, 22000.0 / trimmed_peak)
        trimmed = np.clip(trimmed * gain, -32767.0, 32767.0)

    return (trimmed.astype(np.int16).tobytes(), duration_sec, True)


def _split_pcm_for_google(pcm_bytes: bytes, max_chunk_sec: float = 18.0) -> List[bytes]:
    """Split long recorded audio notes cleanly at quiet energy valleys so web STT never truncates."""
    bytes_per_sec = 32000
    max_bytes = int(max_chunk_sec * bytes_per_sec)
    if len(pcm_bytes) <= max_bytes or np is None:
        return [pcm_bytes[:max_bytes]] if (np is None and len(pcm_bytes) > max_bytes) else [pcm_bytes]

    chunks: List[bytes] = []
    pos = 0
    total = len(pcm_bytes)
    step = 6400  # 200ms at 16kHz 16-bit mono
    while pos < total:
        if total - pos <= max_bytes:
            chunks.append(pcm_bytes[pos:])
            break
        search_start = min(total, pos + 12 * bytes_per_sec)
        search_end = min(total, pos + max_bytes)
        best_split = search_end
        best_rms = float("inf")
        cursor = search_start
        while cursor + step <= search_end:
            seg = np.frombuffer(pcm_bytes[cursor : cursor + step], dtype=np.int16).astype(np.float32)
            seg_rms = float(np.sqrt(np.mean(seg ** 2))) if seg.size else float("inf")
            if seg_rms < best_rms:
                best_rms = seg_rms
                best_split = cursor + step // 2
            cursor += step
        best_split = max(pos + bytes_per_sec, (best_split // 2) * 2)
        chunks.append(pcm_bytes[pos:best_split])
        pos = best_split
    return [c for c in chunks if len(c) >= 1600]


def _score_note_candidate(
    text: str,
    engine: str,
    *,
    req_lang: str,
    stage_up: str,
) -> Tuple[float, str]:
    """Score batch voice-note candidates across Indian English, Hindi, and Vosk."""
    if stage_up in ("ASK_NAME", "CONFIRM_NAME"):
        prefer_roman = not req_lang.lower().startswith("hi")
        return _score_name_stt_candidate(text, engine, prefer_roman=prefer_roman)

    clean = (text or "").strip()
    if not clean:
        return (-100.0, "")
    if _is_noise_or_filler_phrase(clean):
        return (-10.0, clean)

    has_dev = any("\u0900" <= c <= "\u097F" for c in clean)
    prefer_roman = req_lang.lower().startswith("en")
    display = transliterate_devanagari_to_roman(clean) if (has_dev and prefer_roman) else clean

    toks = [t for t in re.split(r"\s+", display) if t]
    low_toks = {re.sub(r"[^a-z0-9\u0900-\u097f]", "", t.lower()) for t in toks}
    clinical_hits = sum(1 for t in low_toks if t in _CLINICAL_OR_INTENT_HINTS)

    score = 12.0 + min(22.0, len(toks) * 2.5) + min(4, clinical_hits) * 3.0
    if engine.startswith("elevenlabs"):
        score += 5.5
    elif req_lang.lower().startswith("hi"):
        score += 6.0 if "hi-IN" in engine else (2.0 if engine.startswith("google-") else 0.0)
    elif req_lang.lower().startswith("en"):
        if "en-IN" in engine:
            score += 5.0
        elif "hi-IN" in engine:
            score += 1.0 if not has_dev else -1.5
        elif engine.startswith("google-"):
            score += 3.5
    else:
        score += 4.5 if engine.startswith("google-") else 0.0
    return (score, display)


async def transcribe_recorded_note(
    pcm_bytes: bytes,
    lang: str = "en-IN",
    intake_stage: str = "START",
) -> Tuple[str, str, float]:
    """
    High-accuracy batch decoder for recorded Voice Notes:
    trims silence, boosts soft mic gain, splits >18s clips cleanly, queries en-IN & hi-IN
    in parallel with extended timeouts, and picks the richest non-filler transcript.
    """
    prep_pcm, duration_sec, audible = _prepare_note_pcm(pcm_bytes)
    if not prep_pcm:
        return ("", "none", duration_sec)

    req_lang = (lang or "en-IN").strip()
    if req_lang.lower() in ("en-us", "en", ""):
        req_lang = "en-IN"
    stage_up = str(intake_stage or "START").upper()

    if req_lang == "auto":
        google_specs = [("google-en-IN", "en-IN"), ("google-hi-IN", "hi-IN")]
        el_lang = "auto"
    elif req_lang.startswith("hi"):
        google_specs = [("google-hi-IN", "hi-IN"), ("google-en-IN", "en-IN")]
        el_lang = "hi"
    elif req_lang.startswith("en"):
        google_specs = [("google-en-IN", "en-IN"), ("google-hi-IN", "hi-IN")]
        el_lang = "en"
    else:
        google_specs = [(f"google-{req_lang}", req_lang), ("google-en-IN", "en-IN")]
        el_lang = req_lang

    chunks = _split_pcm_for_google(prep_pcm)
    decoded_parts: List[str] = []
    engines_used: List[str] = []

    for chunk in chunks:
        vosk_txt = await asyncio.to_thread(_vosk_recognize_pcm_sync, chunk)
        cands: List[Tuple[str, str]] = []
        if audible or len(vosk_txt) > 0:
            cands.extend(
                await _run_cloud_asr_candidates(
                    chunk,
                    google_specs,
                    el_lang,
                    el_timeout=16.0,
                    google_timeout=14.0,
                )
            )
        if vosk_txt:
            cands.append(("vosk", vosk_txt))

        if not cands:
            continue

        learned_hit: Optional[Tuple[str, str]] = None
        for eng_name, raw_txt in cands:
            corr, was_fixed = apply_learned_correction(raw_txt)
            if was_fixed and corr:
                learned_hit = (corr, f"learned+{eng_name}")
                break
        if learned_hit is not None:
            decoded_parts.append(learned_hit[0])
            engines_used.append(learned_hit[1])
            continue

        best_score = -999.0
        best_val = ""
        best_eng = "none"
        for eng_name, raw_txt in cands:
            sc, normalized = _score_note_candidate(
                raw_txt, eng_name, req_lang=req_lang, stage_up=stage_up
            )
            if sc > best_score and normalized:
                best_score = sc
                best_val = normalized
                best_eng = (
                    f"{eng_name}+translit"
                    if any("\u0900" <= c <= "\u097F" for c in raw_txt) and normalized != raw_txt
                    else eng_name
                )
        if best_val:
            decoded_parts.append(best_val)
            engines_used.append(best_eng)

    final_txt = " ".join(p.strip() for p in decoded_parts if p and p.strip()).strip()
    final_eng = engines_used[0] if len(set(engines_used)) == 1 else ("+".join(dict.fromkeys(engines_used)) or "none")
    return (final_txt, final_eng if final_txt else "none", duration_sec)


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
    Performs adaptive RMS VAD + stage-aware silence patience (slow/spelled Indian names) +
    Vosk command-grammar boost + parallel Indian-English/Hindi STT + correction memory.
    """

    def __init__(self, lang: str = "en-IN", use_google: bool = True, intake_stage: str = "START"):
        self.lang = lang or "en-IN"
        self.use_google = use_google
        self.intake_stage = str(intake_stage or "START").upper()
        self._closed = False
        self.model = None if (_vosk_shutting_down or sys.is_finalizing()) else get_vosk_model()
        self.rec = None
        self.cmd_rec = None
        if self.model is not None and not _vosk_shutting_down and not sys.is_finalizing():
            import vosk
            with _vosk_call_lock:
                if not _vosk_shutting_down and not sys.is_finalizing():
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
        self._closed = True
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

    def set_intake_stage(self, stage: str):
        if stage and str(stage).strip():
            self.intake_stage = str(stage).strip().upper()

    def _compute_rms(self, pcm_bytes: bytes) -> float:
        if len(pcm_bytes) < 2 or np is None:
            return 0.0
        samples = np.frombuffer(pcm_bytes[: (len(pcm_bytes) // 2) * 2], dtype=np.int16)
        if samples.size == 0:
            return 0.0
        return float(np.sqrt(np.mean(samples.astype(np.float32) ** 2)))

    async def flush_utterance(self, on_processing=None) -> dict:
        """Force-flush accumulated buffered speech immediately (e.g., user tapped Done Speaking)."""
        if self._closed or _vosk_shutting_down or sys.is_finalizing():
            return {}
        if not self.speech_buffer and not self.current_vosk_text:
            return {}

        tail_vosk = ""
        try:
            with _vosk_call_lock:
                rec = self.rec
                if rec is not None and not self._closed and not _vosk_shutting_down and not sys.is_finalizing():
                    tail_vosk = (json.loads(rec.FinalResult()).get("text") or "").strip()
        except Exception:
            tail_vosk = ""

        combined_vosk = f"{self.current_vosk_text} {tail_vosk}".strip()
        buf = bytes(self.speech_buffer)
        had_enough_voice = self.voice_bytes >= 1800 or len(combined_vosk) > 0

        self.speech_buffer.clear()
        self.is_speech_active = False
        self.voice_bytes = 0
        self.silence_ms = 0.0
        self.last_partial = ""
        self.current_vosk_text = ""

        events: dict = {}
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
                intake_stage=self.intake_stage,
            )
            events["utterance_done"] = True
            events["engine"] = engine
            if final_text and len(final_text.strip()) >= 1:
                events["final"] = final_text.strip()
        return events

    async def feed_pcm(self, pcm_bytes: bytes, on_processing=None) -> dict:
        if not pcm_bytes or self._closed or _vosk_shutting_down or sys.is_finalizing():
            return {}

        chunk_ms = (len(pcm_bytes) / 2.0) / 16.0
        rms = self._compute_rms(pcm_bytes)
        threshold = max(36.0, self.noise_floor * 1.65)
        speaking_now = rms > threshold

        if not speaking_now and not self.is_speech_active:
            self.noise_floor = max(15.0, min(140.0, self.noise_floor * 0.9 + rms * 0.1))

        events: dict = {
            "rms": round(min(100.0, (rms / 800.0) * 100.0), 1),
            "speaking": speaking_now,
        }

        # Grammar-boosted command spotter catches "yes yes yes" / "stop stop stop" / "start chat" cleanly even offline
        try:
            cmd_txt = ""
            with _vosk_call_lock:
                cmd_rec = self.cmd_rec
                if cmd_rec is not None and not self._closed and not _vosk_shutting_down and not sys.is_finalizing():
                    if cmd_rec.AcceptWaveform(pcm_bytes):
                        cmd_txt = (json.loads(cmd_rec.Result()).get("text") or "").strip()
                    else:
                        cmd_txt = (json.loads(cmd_rec.PartialResult()).get("partial") or "").strip()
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
        try:
            accepted = False
            phrase = ""
            partial = ""
            with _vosk_call_lock:
                rec = self.rec
                if rec is not None and not self._closed and not _vosk_shutting_down and not sys.is_finalizing():
                    accepted = rec.AcceptWaveform(pcm_bytes)
                    if accepted:
                        res = json.loads(rec.Result())
                        phrase = (res.get("text") or "").strip()
                    else:
                        partial = (json.loads(rec.PartialResult()).get("partial") or "").strip()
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
        if len(self.pre_roll) > 9600:
            del self.pre_roll[: len(self.pre_roll) - 9600]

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

        live_text_hint = f"{self.current_vosk_text} {self.last_partial}".strip()
        is_name_patience = self.use_google and (
            self.intake_stage in ("ASK_NAME", "CONFIRM_NAME")
            or _looks_like_spelled_letters(live_text_hint)
        )
        is_form_patience = self.use_google and self.intake_stage in (
            "ASK_PHONE", "CONFIRM_PHONE", "ASK_AGE", "CONFIRM_AGE",
        )

        if is_name_patience:
            silence_limit_ms = 3100.0 if _looks_like_spelled_letters(live_text_hint) else 2500.0
            max_buffer_bytes = 16000 * 2 * 28
            allow_fast_vosk_cut = False
        elif is_form_patience:
            silence_limit_ms = 2100.0
            max_buffer_bytes = 16000 * 2 * 20
            allow_fast_vosk_cut = False
        else:
            silence_limit_ms = 1150.0
            max_buffer_bytes = 16000 * 2 * 16
            allow_fast_vosk_cut = vosk_utterance_finished and self.silence_ms >= 680.0

        utterance_too_long = len(self.speech_buffer) >= max_buffer_bytes
        silence_ended = self.is_speech_active and self.silence_ms >= silence_limit_ms

        if allow_fast_vosk_cut or silence_ended or utterance_too_long:
            flushed = await self.flush_utterance(on_processing=on_processing)
            events.update(flushed)

        return events
