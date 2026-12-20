import os
import csv
import json
import uuid
import re
import threading
import requests
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional
from dotenv import load_dotenv

# Try loading from multiple likely .env locations
load_dotenv()
_backend_env = Path(__file__).resolve().parents[3] / ".env"
_root_env = Path(__file__).resolve().parents[4] / ".env"
if _backend_env.exists():
    load_dotenv(_backend_env)
if _root_env.exists():
    load_dotenv(_root_env)

from app.core.config import settings, safe_print
from app.services.ai_voice.medical_classifier import (
    DEPT_META,
    classify as medical_classify,
    normalize_bilingual_text,
    _detect_lang as detect_bilingual_lang,
)
from app.services.ai_voice.llm_brain import (
    warm_llm_async,
    build_rag_system_prompt,
    generate_llm_reply,
    clean_reply_text,
    clean_room_label,
    clean_doctor_name,
    clean_fee_value,
)

# Lazy-load Qwen ONLY when a clinical Q&A or "ask qwen" step requests it (fast zero-lag startup)
# qwen lazy loaded on demand

# ---- Load database context from CSV files ----
DATA_DIR = Path(__file__).resolve().parent.parent.parent.parent / "data" / "database"
if not DATA_DIR.exists():
    DATA_DIR = Path.cwd() / "data" / "database"

def _load_csv(filename: str) -> list:
    filepath = DATA_DIR / filename
    if not filepath.exists():
        return []
    with open(filepath, encoding="utf-8") as f:
        return list(csv.DictReader(f))

def _get_live_catalog() -> tuple[list, list, list]:
    """Read live departments, doctors, and health packages from queue_service (or CSV fallback)."""
    try:
        from app.services.queue_service import queue_service
        depts = [d.model_dump() if hasattr(d, "model_dump") else vars(d) for d in queue_service.departments.values()]
        docs = [d.model_dump() if hasattr(d, "model_dump") else vars(d) for d in queue_service.doctors.values()]
        combos = [c.model_dump() if hasattr(c, "model_dump") else vars(c) for c in queue_service.health_combos.values()]
        if depts and docs:
            return depts, docs, combos
    except Exception:
        pass
    return _load_csv("departments.csv"), _load_csv("doctors.csv"), _load_csv("combos.csv")

def _build_db_context() -> str:
    """Build a compact text representation of the hospital database for the AI."""
    departments = _load_csv("departments.csv")
    doctors = _load_csv("doctors.csv")
    combos = _load_csv("combos.csv")

    lines = ["=== HOSPITAL DATABASE (LIVE DATA) ==="]

    lines.append("\n-- DEPARTMENTS --")
    for d in departments:
        lines.append(f"  {d.get('code','?')}: {d.get('name','?')} | Wait: {d.get('wait_time_minutes','?')} min | ID: {d.get('id','?')}")

    lines.append("\n-- DOCTORS (CURRENTLY REGISTERED) --")
    for doc in doctors:
        avail = "AVAILABLE" if doc.get("is_available", "").lower() == "true" else "UNAVAILABLE"
        lines.append(
            f"  {doc.get('name','?')} | Dept: {doc.get('department_id','?')} | "
            f"Specialty: {doc.get('specialty','?')} | Room: {doc.get('room_number','?')} | "
            f"Fee: {doc.get('consultation_fee','?')} | Wait: {doc.get('estimated_wait_minutes','?')} min | "
            f"Rating: {doc.get('rating','?')} | Exp: {doc.get('experience_years','?')} yrs | "
            f"Shift: {doc.get('shift_schedule','?')} | Status: {avail} | ID: {doc.get('id','?')}"
        )

    if combos:
        lines.append("\n-- HEALTH COMBO PACKAGES --")
        for c in combos:
            lines.append(f"  {c.get('title','?')}: {c.get('description','?')} | Price: {c.get('price','?')} | ID: {c.get('id','?')}")

    return "\n".join(lines)

def _get_dynamic_system_prompt() -> str:
    base_db = _build_db_context()
    
    # Try fetching recent anonymized token queue counts without personal identifiers
    recent_tickets_context = ""
    try:
        from app.services.queue_service import queue_service
        all_tickets = queue_service.get_all_tickets()
        if all_tickets:
            recent_tickets_context = "\n\n-- ACTIVE QUEUE OVERVIEW (ANONYMIZED) --\n"
            for t in sorted(all_tickets, key=lambda x: x.created_at, reverse=True)[:8]:
                recent_tickets_context += f"  TOKEN: {t.token_number} | Dept: {t.department_name} | Doctor: {t.doctor_name} | Room: {t.room_number} | Status: {t.status}\n"
    except Exception:
        pass

    return f"""You are RITMO, the hospital's voice assistant. You speak naturally, helpfully, and concisely.

CRITICAL RULES:
1. AUTO-DETECT LANGUAGE & MATCH EXACTLY:
   - If user speaks English, reply in English.
   - If user speaks Hindi (Devanagari script), reply in Hindi.
   - If user speaks Roman Hindi / Hinglish ("mujhe bukhar hai", "pet me dard", "doctor se milna hai"), reply in natural Hinglish.
2. MANDATORY YES/NO RULE:
   - EVERY SINGLE RESPONSE MUST END WITH A CLEAR, BINARY QUESTION ENDING IN 'Say Yes or No' (or 'हाँ या ना कहें' / 'Haan ya Naa kahein').
   - Example 1: "Based on your symptoms, I recommend Dr. Marcus in General Medicine. Shall I book your appointment token now? Say Yes or No."
   - Example 2: "Aapke bukhar ke liye General Medicine mein Dr. Amit Sharma uplabdh hain. Kya main aapka ticket book kar doon? Haan ya Naa kahein."
   - Example 3: "Dr. Elena is in Cardiology in Room 204. Would you like to consult her? Say Yes or No."
3. BOOKING FLOW & CONFIRMATION:
   - When proposing a doctor, ALWAYS end with: "Shall I book your appointment token now? Say Yes or No."
   - When the user confirms with "yes", "haan", "sure", "proceed", or "ok", output EXACTLY:
     [BOOK_TICKET] dept_id=<ID> doctor_id=<ID> priority=<STANDARD|URGENT|EMERGENCY> patient_name=<name>
4. RECEIPT GENERATION:
   - If the user asks for a receipt, bill, or invoice for their ticket, output EXACTLY:
     [GENERATE_RECEIPT] ticket_id=<ID>
5. EMERGENCY TRIAGE:
   - For chest pain, heavy bleeding, breathing difficulty, or unconsciousness, route immediately to Emergency with EMERGENCY priority.
6. SHORT & DIRECT:
   - Maximum 30 words per turn. Be fast, direct, and conversational.
7. HOSPITAL DATABASE ONLY:
   - Only use the real doctors, departments, and fees from the database below:

{base_db}{recent_tickets_context}
"""

# ---- Disk-Backed Persistent CSV Session Storage (survives restarts & page navigation) ----
AI_SESSIONS_DIR = Path(__file__).resolve().parent.parent.parent.parent / "data" / "ai_sessions"
if not AI_SESSIONS_DIR.parent.exists():
    AI_SESSIONS_DIR = Path.cwd() / "data" / "ai_sessions"
AI_SESSIONS_DIR.mkdir(parents=True, exist_ok=True)

_AI_SESSIONS_CSV_HEADERS = ["session_id", "updated_at", "state_json"]
_sessions: Dict[str, dict] = {}
_sessions_lock = threading.RLock()


def _safe_sid(session_id: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_\-]", "_", session_id)[:80] or "default"


def _ai_sessions_csv_path() -> Path:
    data_env = os.getenv("DATA_DIR", "").strip()
    target_dir = (Path(data_env) / "ai_sessions") if data_env else AI_SESSIONS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    return target_dir / "ai_sessions.csv"


def _load_session_disk(session_id: str) -> Optional[dict]:
    from app.services.csv_backup_service import read_csv_rows

    sid_key = str(session_id or "").strip()
    csv_fp = _ai_sessions_csv_path()
    _, rows = read_csv_rows(csv_fp)
    for row in rows:
        if row.get("session_id") in (sid_key, _safe_sid(sid_key)):
            try:
                data = json.loads(row.get("state_json") or "{}")
                if isinstance(data, dict):
                    data.setdefault("history", [])
                    data.setdefault("pending_action", None)
                    data.setdefault("last_suggestion", None)
                    return data
            except Exception:
                pass

    # One-time fallback for legacy JSON session files if present
    fp = AI_SESSIONS_DIR / f"{_safe_sid(session_id)}.json"
    if fp.is_file():
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                data.setdefault("history", [])
                data.setdefault("pending_action", None)
                data.setdefault("last_suggestion", None)
                return data
        except Exception:
            pass
    return None


def _save_session_disk(session_id: str) -> None:
    from app.services.csv_backup_service import upsert_csv_row

    with _sessions_lock:
        sess = _sessions.get(session_id)
        if not isinstance(sess, dict):
            return
        try:
            snapshot = {
                "history": list(sess.get("history") or [])[-40:],
                "pending_action": sess.get("pending_action"),
                "last_suggestion": sess.get("last_suggestion"),
                "last_clinical_context": sess.get("last_clinical_context"),
                "post_booking": sess.get("post_booking"),
                "last_ticket_id": sess.get("last_ticket_id"),
                "last_ticket": sess.get("last_ticket"),
                "offline_step": sess.get("offline_step"),
                "step": sess.get("step"),
                "lang": sess.get("lang"),
                "dept_id": sess.get("dept_id"),
                "doctor": sess.get("doctor"),
                "patient_name": sess.get("patient_name"),
                "patient_phone": sess.get("patient_phone"),
                "preferred_lang": sess.get("preferred_lang"),
                "manual_mode": bool(sess.get("manual_mode", False)),
                "intake": sess.get("intake"),
                "booked_tickets": list(sess.get("booked_tickets") or [])[-10:],
            }
            payload = json.dumps(snapshot, ensure_ascii=False)
            upsert_csv_row(
                _ai_sessions_csv_path(),
                _AI_SESSIONS_CSV_HEADERS,
                "session_id",
                {
                    "session_id": str(session_id),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                    "state_json": payload,
                },
            )
            try:
                from app.services.session_sync import sync_ai_session_async
                sync_ai_session_async(session_id, snapshot)
            except Exception:
                pass
        except Exception:
            pass


def get_or_create_session(session_id: str | None) -> tuple:
    """Return (session_id, history_list), restoring from disk if needed."""
    if not session_id:
        session_id = str(uuid.uuid4())
    with _sessions_lock:
        if session_id not in _sessions:
            loaded = _load_session_disk(session_id)
            _sessions[session_id] = loaded or {
                "history": [],
                "pending_action": None,
                "last_suggestion": None,
                "post_booking": None,
                "last_ticket_id": None,
                "last_ticket": None,
                "offline_step": "greeting",
            }
        return session_id, _sessions[session_id]["history"]


def get_session_data(session_id: str) -> dict:
    with _sessions_lock:
        get_or_create_session(session_id)
        return _sessions[session_id]


def get_session_history(session_id: str) -> List[dict]:
    with _sessions_lock:
        get_or_create_session(session_id)
        sess = _sessions.get(session_id)
        if isinstance(sess, dict):
            return sess.get("history", [])
        return []

def _detect_language(text: str) -> str:
    """Detect script/language from text, including Romanized Hinglish."""
    for ch in text:
        cp = ord(ch)
        if 0x0900 <= cp <= 0x097F: return "hi"
        if 0x0980 <= cp <= 0x09FF: return "bn"
        if 0x0B80 <= cp <= 0x0BFF: return "ta"
        if 0x0C00 <= cp <= 0x0C7F: return "te"
        if 0x0A80 <= cp <= 0x0AFF: return "gu"
        if 0x0C80 <= cp <= 0x0CFF: return "kn"
        if 0x0D00 <= cp <= 0x0D7F: return "ml"
        if 0x0A00 <= cp <= 0x0A7F: return "pa"
        if 0x0600 <= cp <= 0x06FF: return "ur"
    return detect_bilingual_lang(text)


# Keyword-to-department mapping covering English + Hindi + common Hinglish + regional dialects
_DEPT_KEYWORDS = {
    "dep_emg": {
        "en": ["emergency", "accident", "bleeding", "unconscious", "breathless", "heart attack", "stroke",
                "seizure", "faint", "collapse", "critical", "ambulance", "dying"],
        "hi": ["emergency", "hadsa", "khoon", "behosh", "saans nahi", "heart attack", "gir gaya",
                "bahut kharab", "jaldi", "turant", "trauma"],
    },
    "dep_card": {
        "en": ["heart", "chest", "cardiac", "cardio", "palpitation", "bp", "blood pressure"],
        "hi": ["dil", "seena", "dhadkan", "dharkan", "saans", "blood pressure", "hart", "chhati", "chhati me dard", "dil me dard"],
        "bn": ["hridoy", "buk", "chhati"],
        "ta": ["idhayam", "nenju"],
        "te": ["gunde", "chhathi"],
    },
    "dep_ortho": {
        "en": ["bone", "joint", "back", "knee", "fracture", "spine", "shoulder", "leg", "arm", "hip", "ankle"],
        "hi": ["haddi", "jodon", "pair", "kamar", "ghutna", "toot", "haath", "ped", "back pain", "haath toot gya", "tang me dard", "moch", "toot gaya"],
        "bn": ["har", "gora", "hatu"],
        "ta": ["elumbu", "moottu"],
        "te": ["emuka", "mokalu"],
    },
    "dep_neuro": {
        "en": ["brain", "nerve", "headache", "paralysis", "migraine", "fits", "numbness", "seizure"],
        "hi": ["dimaag", "sar dard", "sir dard", "chakkar", "lakwa", "nass", "migraine", "dora", "chakar aa raha", "suuna parna"],
    },
    "dep_ophta": {
        "en": ["eye", "vision", "cataract", "optical", "sight", "blind", "glaucoma"],
        "hi": ["aankh", "ankhon", "aakh", "dhundhla", "chashma", "ankhon me chhubhan", "eye pain"],
    },
    "dep_ent": {
        "en": ["ear", "nose", "throat", "sore throat", "sinus", "snoring", "deaf", "hearing", "tonsil"],
        "hi": ["kaan", "naak", "gala", "kan me dard", "naak band", "gala kharab", "tonsil", "khichkhich"],
    },
    "dep_derm": {
        "en": ["skin", "rash", "allergy", "itch", "pimple", "hair", "dermatology", "fungal"],
        "hi": ["chamdi", "khujli", "daane", "rashes", "bal jhar", "chehre pe daane", "skin allergy"],
    },
    "dep_gyn": {
        "en": ["pregnancy", "period", "women", "maternity", "pcos", "ovary"],
        "hi": ["mahila", "period", "mc problem", "pregnancy", "garbh", "pet me dard lady"],
    },
    "dep_gastro": {
        "en": ["stomach", "upset stomach", "stomach upset", "food poisoning", "indigestion", "liver", "digestion", "acidity", "gas", "constipation", "diarrhea", "loose motion", "ulcer"],
        "hi": ["pet", "pet kharab", "badhazmi", "hazma", "gas", "acidity", "kabz", "khana nahi pach raha", "pet dard", "kabaj", "dast", "marod", "apach"],
    },
    "dep_pulm": {
        "en": ["asthma", "lungs", "breathing", "wheezing", "chest tightness", "respiratory"],
        "hi": ["dama", "asthma", "saans lene me dikkat", "phapra", "saans phulna"],
    },
    "dep_psych": {
        "en": ["stress", "anxiety", "depression", "sleep", "mental", "behavior", "insomnia"],
        "hi": ["tension", "stress", "depression", "nind nahi aana", "dimag me pareshani"],
    },
    "dep_uro": {
        "en": ["kidney", "urine", "bladder", "stone", "prostate", "dialysis"],
        "hi": ["kidney", "pathri", "peshab", "peshab me jalan", "kidney stone"],
    },
    "dep_ped": {
        "en": ["child", "kid", "baby", "infant", "pediatric", "toddler", "newborn", "son", "daughter"],
        "hi": ["bacha", "bachcha", "bache", "bacchi", "beta", "beti", "chhota", "nanhi", "shishu", "bache ko bukhar"],
        "bn": ["bachcha", "chhele", "meye"],
        "ta": ["kuzhanthai", "pillai"],
        "te": ["pillalu", "bidda"],
    },
    "dep_gen": {
        "en": ["fever", "cold", "cough", "headache", "stomach", "vomit", "pain", "sick", "ill", "doctor",
                "not well", "unwell", "body", "weakness", "tired", "nausea", "diarrhea", "infection",
                "throat", "flu", "allergy", "rash", "skin", "ache", "hurts"],
        "hi": ["bukhar", "sardi", "khansi", "khasi", "sir dard", "pet", "ulti", "dard", "bimar",
                "tabiyat", "kamzori", "thakan", "gala", "jukham", "bimari", "dawai", "ilaj",
                "pet dard", "sar dard", "chakkar", "pasina", "tang me dard"],
        "bn": ["jor", "thanda", "kashi", "matha", "pet", "bomi"],
        "ta": ["kaichal", "jalam", "iruma", "thalai", "vayiru"],
        "te": ["jwaram", "daggu", "tala", "kallu"],
    },
}

# Replies in detected language (ZERO EMOJIS)
_GREETINGS = {
    "en": "Hi! What health issue can I help you with today?",
    "hinglish": "Namaste! Aaj main aapki sehat se judi kya madad kar sakta hoon?",
    "hi": "नमस्ते! आज मैं आपकी क्या मदद कर सकता हूँ?",
    "bn": "নমস্কার! আমি RITMO সহায়ক। আজ আপনার কী সমস্যা?",
    "ta": "வணக்கம்! நான் RITMO உதவியாளர். இன்று என்ன உதவி வேண்டும்?",
    "te": "నమస్కారం! నేను RITMO సహాయకుడిని. ఈరోజు ఏమి సహాయం కావాలి?",
    "mr": "नमस्कार! मी RITMO सहाय्यक आहे. आज काय मदत करू?",
    "gu": "નમસ્તે! હું RITMO સહાયક છું. આજે શું મદદ કરું?",
    "kn": "ನಮಸ್ಕಾರ! ನಾನು RITMO ಸಹಾಯಕ. ಇವತ್ತು ಏನು ಸಹಾಯ ಬೇಕು?",
    "ml": "നമസ്കാരം! ഞാൻ RITMO സഹായിയാണ്. ഇന്ന് എന്ത് സഹായം വേണം?",
    "pa": "ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਮੈਂ RITMO ਸਹਾਇਕ ਹਾਂ। ਅੱਜ ਕੀ ਮਦਦ ਕਰਾਂ?",
    "ur": "السلام علیکم! میں RITMO اسسٹنٹ ہوں۔ آج کیا مدد کر سکتا ہوں؟",
}


def _match_department(text: str, lang: str) -> str | None:
    """Match user text (including Hindi/Hinglish typos) to a department ID using clinical rules."""
    lower = normalize_bilingual_text(text)
    # Check all departments in prioritized clinical order
    dept_order = ["dep_emg", "dep_card", "dep_ortho", "dep_neuro", "dep_pulm", "dep_gastro",
                  "dep_ophta", "dep_ent", "dep_derm", "dep_gyn", "dep_psych", "dep_uro",
                  "dep_ped", "dep_gen"]
    for dept_id in dept_order:
        keywords = _DEPT_KEYWORDS.get(dept_id, {})
        for kw_lang in [lang, "en", "hi", "bn", "ta", "te"]:
            for kw in keywords.get(kw_lang, []):
                if len(kw) <= 4:
                    if re.search(r'\b' + re.escape(kw) + r'\b', lower):
                        return dept_id
                elif kw in lower:
                    return dept_id
    return None


def _get_dept_name(dept_id: str) -> str:
    departments, _, _ = _get_live_catalog()
    for d in departments:
        if d.get("id") == dept_id:
            return d.get("name", dept_id)
    return dept_id


def _get_best_doctor(dept_id: str) -> dict | None:
    _, doctors, _ = _get_live_catalog()
    available = [d for d in doctors if d.get("department_id") == dept_id and str(d.get("is_available", "")).lower() == "true"]
    if not available:
        return None
    available.sort(key=lambda d: float(d.get("rating", 0)), reverse=True)
    return available[0]


def _offline_reply(lang: str, key: str, **kwargs) -> str:
    """Generate clean localized replies for fallback flow with ZERO emojis or raw markdown."""
    templates = {
        "suggest_dept": {
            "en": "Based on your symptoms, I recommend the {dept} department. {doctor_info} Would you like me to book an appointment?",
            "hi": "आपके लक्षणों के अनुसार, मैं {dept} विभाग सुझाता हूँ। {doctor_info} क्या मैं अपॉइंटमेंट बुक करूँ?",
        },
        "doctor_info": {
            "en": "Dr. {name} is available ({room}, Fee: Rs {fee}, Wait: ~{wait} min).",
            "hi": "डॉ. {name} उपलब्ध हैं ({room}, शुल्क: Rs {fee}, प्रतीक्षा: ~{wait} मिनट)।",
        },
        "confirm_book": {
            "en": "Sure! What name should I put on your appointment ticket?",
            "hi": "बढ़िया! कृपया अपना नाम बताएं, मैं तुरंत आपका टिकट बुक कर देता हूँ।",
        },
        "booking_done": {
            "en": "Booking your appointment now with Dr. {doctor} in {dept}...",
            "hi": "डॉ. {doctor} के साथ {dept} में आपकी अपॉइंटमेंट बुक हो रही है...",
        },
        "ask_symptom": {
            "en": "How can I help you today? You can tell me your symptoms, ask about doctors or fees, or ask to book a token.",
            "hi": "आज मैं आपकी क्या मदद कर सकता हूँ? आप अपनी समस्या, डॉक्टर या शुल्क के बारे में पूछ सकते हैं।",
        },
        "emergency": {
            "en": "This sounds urgent. I recommend heading immediately to Emergency Triage for priority care. Tell me your name if you want an emergency token right away.",
            "hi": "यह गंभीर लग रहा है। कृपया तुरंत इमरजेंसी विभाग में जाएं। इमरजेंसी टोकन के लिए अपना नाम बताएं।",
        },
        "not_understood": {
            "en": "I'm here to help with symptoms, doctor schedules, fees, or booking an appointment. What would you like to check?",
            "hi": "मैं आपकी स्वास्थ्य समस्या, डॉक्टर की जानकारी या अपॉइंटमेंट बुकिंग में मदद कर सकता हूँ। कृपया बताएं क्या मदद चाहिए?",
        },
    }
    t = templates.get(key, {})
    text = t.get(lang, t.get("en", t.get("hi", "")))
    return clean_reply_text(text.format(**kwargs) if kwargs else text)


def classify_speech_intent(user_message: str, hf_api_token: str | None) -> dict:
    """
    Classify patient utterance using the dedicated medical_classifier module.
    Handles English, Hindi, Hinglish, slang (e.g. 'naali me girgya madadad chahiye').
    Returns: {intent, is_nonsense, lang, department, urgency, is_emergency}
    """
    try:
        from app.services.ai_voice.medical_classifier import classify
        result = classify(user_message, hf_token=hf_api_token)
        # Map to the format expected by voice_service
        intent = result.get("intent", "MEDICAL")
        lang = result.get("lang", _detect_language(user_message))
        is_emergency = result.get("is_emergency", False)

        # Profanity filter (override intent for abusive input)
        abusive_words = ["fuck", "shit", "bitch", "asshole", "chutiya", "madarchod", "bhosdike", "gandu",
                         "idiot", "bakwaas", "faltu", "stupid", "lodu", "kutta", "harami"]
        lower = user_message.lower()
        is_nonsense = any(aw in lower for aw in abusive_words)
        if is_nonsense:
            intent = "OFF_TOPIC"

        return {
            "intent": intent,
            "is_nonsense": is_nonsense,
            "lang": lang,
            "department": result.get("department", "General Medicine"),
            "dept_id": result.get("dept_id"),
            "code": result.get("code", "GEN"),
            "urgency": result.get("urgency", "LOW"),
            "is_emergency": is_emergency,
            "matched_terms": result.get("matched_terms", []),
            "normalized_text": result.get("normalized_text", user_message),
            "clinical_meaning": result.get("clinical_meaning", ""),
        }
    except Exception as e:
        safe_print(f"[CLASSIFIER] Error: {e} - using basic heuristic")
        lang = _detect_language(user_message)
        lower = normalize_bilingual_text(user_message)
        words = lower.split()
        confirm_words = ["yes", "haan", "ha", "sure", "ok", "okay", "theek", "bilkul", "proceed", "confirm"]
        deny_words = ["no", "nahi", "nahin", "naa", "cancel", "mat", "ruko"]
        emg_words = ["emergency", "accident", "unconscious", "behosh", "girgya", "naali", "bachao", "bleeding"]
        if any(w in words for w in confirm_words) and len(words) <= 4:
            return {"intent": "CONFIRM", "is_nonsense": False, "lang": lang, "department": "General Medicine", "dept_id": "dep_gen", "code": "GEN", "urgency": "LOW", "is_emergency": False, "matched_terms": [], "normalized_text": lower, "clinical_meaning": ""}
        if any(w in words for w in deny_words) and len(words) <= 3:
            return {"intent": "DENY", "is_nonsense": False, "lang": lang, "department": "General Medicine", "dept_id": "dep_gen", "code": "GEN", "urgency": "LOW", "is_emergency": False, "matched_terms": [], "normalized_text": lower, "clinical_meaning": ""}
        is_emg = any(kw in lower for kw in emg_words)
        return {"intent": "MEDICAL", "is_nonsense": False, "lang": lang,
                "department": "Emergency" if is_emg else "General Medicine",
                "dept_id": "dep_emg" if is_emg else "dep_gen",
                "code": "EMG" if is_emg else "GEN",
                "urgency": "HIGH" if is_emg else "LOW", "is_emergency": is_emg,
                "matched_terms": [],
                "normalized_text": lower, "clinical_meaning": ""}


def _extract_name_from_text(text: str, is_explicit_name_turn: bool = False) -> str:
    """Extract patient name from user utterance with hospital context awareness."""
    cleaned = text.strip()
    patterns = [
        r"(?:mera\s+naam|my\s+name\s+is|i\s+am|myself|naam\s+mera)\s+([a-zA-Z\u0900-\u097F]+(?:\s+[a-zA-Z\u0900-\u097F]+)?)(?:\s+(?:hai|h|ko|aur|mujhe|and|i|my|ji|\.|\,)|$)",
        r"(?:ticket\s+for|appointment\s+for|token\s+for|book\s+for|ke\s+liye)\s+([a-zA-Z\u0900-\u097F]+(?:\s+[a-zA-Z\u0900-\u097F]+)?)(?:\s+(?:in|with|doctor|dep|mein|ke|ko|\.|\,)|$)",
        r"for\s+([a-zA-Z\u0900-\u097F]+(?:\s+[a-zA-Z\u0900-\u097F]+)?)\s+(?:in|with|doctor|dep)",
        r"([a-zA-Z\u0900-\u097F]+(?:\s+[a-zA-Z\u0900-\u097F]+)?)\s+(?:mera\s+naam|naam\s+hai)"
    ]
    for pat in patterns:
        m = re.search(pat, cleaned, re.IGNORECASE)
        if m:
            extracted = m.group(1).strip()
            extracted = re.sub(r"\b(hai|ji|h|sir|madam|ko|in|with|department|doctor|general|medicine|mujhe|bukhar|dard)\b", "", extracted, flags=re.IGNORECASE).strip()
            parts = [w for w in extracted.split() if len(w) >= 2 or w.endswith(".")]
            if len(parts) >= 2 and extracted.lower() not in ["guest", "patient", "user"]:
                return extracted.title()

    if not is_explicit_name_turn:
        # If user was describing symptoms and didn't use an explicit name pattern, don't guess names from symptom words!
        return ""

    stop_words = [
        "hai", "mera", "naam", "my", "name", "is", "ji", "h", "bhi", "book", "ticket",
        "appointment", "token", "doctor", "dr", "dr.", "karo", "kar", "do", "please",
        "for", "in", "general", "medicine", "yes", "haan", "sure", "proceed", "a", "an", "the",
        "cardiology", "orthopedics", "pediatrics", "emergency", "neurology", "patient",
        "i", "have", "am", "feel", "feeling", "got", "suffering", "fever", "cough", "cold",
        "pain", "problem", "issue", "help", "need", "want", "mujhe", "dard", "bukhar",
        "though", "although", "because", "then", "moved", "can", "you", "your", "huh", "and"
    ]
    words = [w for w in cleaned.split() if w.lower() not in stop_words and len(re.sub(r"[^a-zA-Z\u0900-\u097F]", "", w)) >= 2]
    if len(words) >= 2:
        candidate = " ".join(words[:3]).title()
        if len(candidate) >= 4 and candidate.lower() not in ["guest", "patient", "user"]:
            return candidate
    return ""



def _extract_phone_from_text(text: str) -> str:
    """Extract an exact 10-digit mobile number from digits or spoken number words, or '' if invalid."""
    digits = re.sub(r"\D", "", text or "")
    if len(digits) == 10:
        return digits
    if len(digits) > 10:
        return ""
    num_map = {
        "zero": "0", "shunya": "0", "sunya": "0", "one": "1", "ek": "1", "two": "2", "do": "2",
        "three": "3", "teen": "3", "four": "4", "char": "4", "chaar": "4",
        "five": "5", "paanch": "5", "panch": "5", "six": "6", "chhah": "6", "che": "6",
        "seven": "7", "saat": "7", "sat": "7", "eight": "8", "aath": "8", "ath": "8",
        "nine": "9", "nau": "9", "no": "9"
    }
    extracted_digits = []
    for w in (text or "").lower().replace("-", " ").replace(",", " ").split():
        if w in num_map:
            extracted_digits.append(num_map[w])
        elif w.isdigit():
            extracted_digits.append(w)
    combined = "".join(extracted_digits)
    if len(combined) == 10:
        return combined
    return ""


def _extract_age_from_text(text: str) -> int:
    """Extract age in years from user text."""
    m = re.search(r"\b(\d{1,2})\b", text)
    if m:
        val = int(m.group(1))
        if 1 <= val <= 110:
            return val
    age_words = {
        "bees": 20, "pachees": 25, "tees": 30, "paintees": 35, "chalis": 40,
        "paintalis": 45, "pachas": 50, "saath": 60, "sattar": 70, "assi": 80
    }
    for w in text.lower().split():
        if w in age_words:
            return age_words[w]
    return 30


def _booking_reply(t_dict: dict, lang: str) -> str:
    """Build the post-booking confirmation reply cleanly without forced IVR prompts."""
    name = t_dict["patient_name"]
    token = t_dict["token_number"]
    doc = clean_doctor_name(t_dict.get("doctor_name"))
    dept = t_dict["department_name"]
    room_lbl = clean_room_label(t_dict["room_number"])
    if lang in ["hi", "hinglish"]:
        return (
            f"Badhai ho {name} ji! Aapka token {token} confirm ho gaya hai — "
            f"{doc} ({dept}), {room_lbl}. "
            f"Aapki digital receipt screen par taiyar hai. Kya aur koi madad chahiye?"
        )
    return (
        f"Your appointment token {token} is confirmed for {name} "
        f"with {doc} in {dept} ({room_lbl}). Your digital receipt is ready on screen. "
        f"Let me know if you need anything else."
    )


def _execute_ticket_booking(
    dept_id: str = "dep_gen",
    doctor_id: str | None = None,
    patient_name: str = "",
    patient_phone: str = "",
    patient_age: int = 30,
    patient_gender: str = "O",
    priority: str = "STANDARD",
    reg_number: str | None = None,
    session_id: str | None = None,
    attached_docs: list | None = None,
    extra_notes: str | None = None,
    skip_auto_whatsapp: bool = False,
) -> dict:
    """
    Directly creates the ticket in SQLite via queue_service.
    Strictly requires real patient name + 10-digit phone number (no guest/dummy fallbacks).
    """
    from app.services.queue_service import queue_service
    from app.schemas.kiosk_schemas import (
        TicketCreateRequest, PatientRegistration, VitalsInput, validate_patient_identity
    )

    clean_name, phone_val = validate_patient_identity(patient_name, patient_phone)

    try:

        if not dept_id or dept_id not in queue_service.departments:
            dept_id = "dep_gen"

        if not doctor_id or doctor_id not in queue_service.doctors:
            best_doc = _get_best_doctor(dept_id)
            if best_doc and "id" in best_doc:
                doctor_id = best_doc["id"]

        vitals = None
        if priority == "EMERGENCY" or dept_id == "dep_emg":
            priority = "EMERGENCY"
            vitals = VitalsInput(heart_rate=120, temperature_c=39.0, pain_score=9, symptoms=["Voice Emergency Triage"])

        req = TicketCreateRequest(
            department_id=dept_id,
            doctor_id=doctor_id if doctor_id else None,
            combo_package_ids=[],
            vitals=vitals,
            patient=PatientRegistration(
                national_id=f"VOICE-{uuid.uuid4().hex[:6].upper()}",
                full_name=clean_name,
                phone=phone_val,
                age=patient_age or 30,
                gender=(patient_gender or "O"),
            ),
            payment_method="EXPRESS_CARD",
            session_id=session_id,
            attached_docs=attached_docs or [],
            extra_notes=(extra_notes or "").strip() or None,
            skip_auto_whatsapp=skip_auto_whatsapp,
        )

        ticket = queue_service.create_ticket(req)
        if reg_number:
            try:
                from app.core.database import SessionLocal, TicketModel
                db_upd = SessionLocal()
                try:
                    row = db_upd.query(TicketModel).filter(TicketModel.ticket_id == ticket.ticket_id).first()
                    if row:
                        row.promotion_note = f"REG#{reg_number}"
                        db_upd.commit()
                finally:
                    db_upd.close()
                rec_json = Path(__file__).resolve().parents[4] / "data" / "receptionist" / "tickets" / f"{ticket.ticket_id}.json"
                if not rec_json.is_file():
                    rec_json = Path(__file__).resolve().parents[3] / "data" / "receptionist" / "tickets" / f"{ticket.ticket_id}.json"
                if rec_json.is_file():
                    tjson = json.loads(rec_json.read_text(encoding="utf-8"))
                    tjson["reg_number"] = str(reg_number)
                    tjson["promotion_note"] = f"REG#{reg_number}"
                    rec_json.write_text(json.dumps(tjson, indent=2), encoding="utf-8")
            except Exception:
                pass

        clean_doc = ticket.doctor_name
        if clean_doc.startswith("Dr. "): clean_doc = clean_doc[4:]
        elif clean_doc.startswith("Dr "): clean_doc = clean_doc[3:]

        clean_rm = ticket.room_number
        if clean_rm.lower().startswith("room "): clean_rm = clean_rm[5:]
        elif clean_rm.lower().startswith("room"): clean_rm = clean_rm[4:]

        return {
            "ticket_id": ticket.ticket_id,
            "reg_number": reg_number or "",
            "session_id": session_id or ticket.session_id or "",
            "token_number": ticket.token_number,
            "department_id": ticket.department_id,
            "department_name": ticket.department_name,
            "doctor_id": ticket.doctor_id,
            "doctor_name": clean_doc,
            "room_number": clean_rm,
            "patient_name": ticket.patient_name,
            "patient_phone": ticket.patient_phone,
            "status": ticket.status,
            "priority_level": ticket.priority_level,
            "triage_score": ticket.triage_score,
            "total_fee": ticket.total_fee,
            "created_at": ticket.created_at,
            "estimated_call_time": ticket.estimated_call_time
        }
    except ValueError:
        raise
    except Exception as err:
        print(f"[AI Voice] Error executing ticket booking in queue_service: {err}")
        return {
            "ticket_id": f"tck-{uuid.uuid4().hex[:8]}",
            "token_number": f"{dept_id.replace('dep_', '').upper()}-1",
            "department_id": dept_id,
            "department_name": _get_dept_name(dept_id),
            "doctor_id": doctor_id or "",
            "doctor_name": "Duty Specialist",
            "room_number": "Room 101",
            "patient_name": clean_name,
            "patient_phone": phone_val,
            "status": "WAITING",
            "priority_level": priority,
            "triage_score": 1,
            "total_fee": 35.0,
            "created_at": "Now",
            "estimated_call_time": "~5-10 mins"
        }


def _hydrate_session_from_client(
    sid: str,
    sess_data: dict,
    history: List[dict],
    client_history: Optional[List[dict]],
    client_last_ticket: Optional[dict],
) -> None:
    """Recover session history and last ticket from client payload if backend restarted or fell behind."""
    if isinstance(client_last_ticket, dict) and client_last_ticket.get("ticket_id") and not sess_data.get("last_ticket"):
        sess_data["last_ticket"] = client_last_ticket
        sess_data["last_ticket_id"] = client_last_ticket.get("ticket_id")
        if sess_data.get("offline_step") in (None, "greeting"):
            sess_data["offline_step"] = "done"

    if client_history and isinstance(client_history, list) and len(history) == 0:
        for m in client_history[-16:]:
            if isinstance(m, dict) and m.get("role") in ("user", "assistant") and (m.get("content") or "").strip():
                history.append({"role": m["role"], "content": str(m["content"]).strip()})
        if len(history) > 1 and sess_data.get("offline_step") in (None, "greeting"):
            sess_data["offline_step"] = "done" if sess_data.get("last_ticket") else "ask_symptom"

    # Reconstruct clinical context from client history if server reloaded mid-conversation
    if history and not sess_data.get("last_clinical_context") and not sess_data.get("last_ticket"):
        for m in reversed(history):
            if m.get("role") != "user":
                continue
            txt = (m.get("content") or "").strip()
            if not txt:
                continue
            h_cls = medical_classify(txt)
            if h_cls.get("intent") == "MEDICAL" and h_cls.get("matched_terms"):
                d_id = h_cls.get("dept_id") or "dep_gen"
                doc = _get_best_doctor(d_id)
                sess_data["last_clinical_context"] = {
                    "dept_id": d_id,
                    "department": h_cls.get("department") or _get_dept_name(d_id),
                    "dept_code": h_cls.get("code") or DEPT_META.get(d_id, ("General Medicine", "GEN"))[1],
                    "problem_text": txt,
                    "normalized_text": h_cls.get("normalized_text", txt),
                    "urgency": h_cls.get("urgency", "MEDIUM"),
                    "matched_terms": h_cls.get("matched_terms", []),
                    "doctor_id": doc.get("id", "") if doc else "",
                    "doctor_name": doc.get("name", "Duty Specialist") if doc else "Duty Specialist",
                    "lang": h_cls.get("lang", "en"),
                }
                if not sess_data.get("pending_action"):
                    sess_data["pending_action"] = {
                        "action": "BOOK_TICKET",
                        "stage": "AWAITING_CONFIRM",
                        "dept_id": d_id,
                        "doctor_id": doc.get("id", "") if doc else "",
                        "doctor_name": doc.get("name", "Duty Specialist") if doc else "Duty Specialist",
                        "patient_name": "",
                        "priority": "EMERGENCY" if d_id == "dep_emg" else "STANDARD",
                    }
                break


def _reply_and_save(sid: str, history: List[dict], reply: str, **extra) -> dict:
    """Append assistant turn if needed, sanitize formatting, persist session to disk, and return response dict."""
    cleaned = clean_reply_text(reply or "")
    if not history or history[-1].get("role") != "assistant" or history[-1].get("content") != cleaned:
        history.append({"role": "assistant", "content": cleaned})
    _save_session_disk(sid)
    out = {
        "session_id": sid,
        "reply": cleaned,
        "action": extra.get("action"),
        "action_data": extra.get("action_data"),
        "is_ivr_mode": extra.get("is_ivr_mode", False),
    }
    if "backend" in extra:
        out["backend"] = extra["backend"]
    if "intake_stage" in extra:
        out["intake_stage"] = extra["intake_stage"]
    if "quick_replies" in extra and extra["quick_replies"] is not None:
        out["quick_replies"] = extra["quick_replies"]
    return out


_LANGUAGE_CHOICES: Dict[str, tuple[str, str, str]] = {
    "english": ("en-IN", "en", "English"),
    "eng": ("en-IN", "en", "English"),
    "angrezi": ("en-IN", "en", "English"),
    "hindi": ("hi-IN", "hi", "Hindi"),
    "हिन्दी": ("hi-IN", "hi", "Hindi"),
    "हिंदी": ("hi-IN", "hi", "Hindi"),
    "hinglish": ("hi-IN", "hinglish", "Hindi"),
    "tamil": ("ta-IN", "ta", "Tamil"),
    "தமிழ்": ("ta-IN", "ta", "Tamil"),
    "telugu": ("te-IN", "te", "Telugu"),
    "bengali": ("bn-IN", "bn", "Bengali"),
    "bangla": ("bn-IN", "bn", "Bengali"),
    "kannada": ("kn-IN", "kn", "Kannada"),
    "marathi": ("mr-IN", "mr", "Marathi"),
    "gujarati": ("gu-IN", "gu", "Gujarati"),
    "punjabi": ("pa-IN", "pa", "Punjabi"),
    "malayalam": ("ml-IN", "ml", "Malayalam"),
}


def _extract_requested_language(text: str) -> Optional[tuple[str, str, str]]:
    raw = (text or "").strip().lower()
    if not raw:
        return None
    for kw, info in _LANGUAGE_CHOICES.items():
        if any(ord(c) > 127 for c in kw):
            if kw in raw:
                return info
        elif re.search(rf"\b{re.escape(kw)}\b", raw):
            return info
    return None


def _build_language_set_response(
    sid: str,
    sess_data: dict,
    history: List[dict],
    sp_lang: str,
    short_l: str,
    label: str,
) -> dict:
    from app.services.ai_voice.intake_flow import get_random_greeting

    sess_data["preferred_lang"] = sp_lang
    intake = sess_data.setdefault("intake", {})
    intake["lang"] = short_l if short_l in ("hi", "hinglish") else "en"
    prev_stage = intake.get("stage") or "START"
    next_stage = "ASK_NAME" if prev_stage in ("CHOOSE_LANGUAGE", "START", "") else prev_stage
    intake["stage"] = next_stage
    if short_l in ("hi", "hinglish"):
        reply = (
            f"Theek hai, bhasha {label} par set kar di gayi hai. {get_random_greeting('hi')}"
        )
    else:
        reply = (
            f"Okay, language set to {label}. First, please tell me your full name (first and last name) so we can begin your registration."
        )
    return _reply_and_save(
        sid,
        history,
        reply,
        action="SET_LANGUAGE",
        action_data={"speech_lang": sp_lang, "lang": short_l, "label": label},
        backend="fast:language-lock",
        intake_stage=next_stage,
    )


def start_guided_greeting(
    session_id: Optional[str] = None,
    lang: str = "en-IN",
    reset: bool = False,
    manual_mode: bool = False,
) -> dict:
    """Start at Question 0 (Language: English / Hindi) with clickable options."""
    from app.services.ai_voice.intake_flow import LANGUAGE_QUICK_REPLIES, _language_prompt_text

    sid, history = get_or_create_session(session_id)
    sess_data = get_session_data(sid)
    norm_lang = "hi" if (lang or "").lower().startswith("hi") else "en"
    if manual_mode:
        sess_data["manual_mode"] = True
    elif reset:
        sess_data["manual_mode"] = False
    is_manual = bool(manual_mode or sess_data.get("manual_mode"))
    if reset or not (sess_data.get("intake") or {}).get("stage"):
        sess_data["intake"] = {"stage": "ASK_LANGUAGE", "lang": norm_lang}
        sess_data["preferred_lang"] = lang or "en-IN"
    cur_stage = (sess_data.get("intake") or {}).get("stage") or "ASK_LANGUAGE"
    greet_msg = _language_prompt_text()
    return _reply_and_save(
        sid,
        history,
        greet_msg,
        quick_replies=LANGUAGE_QUICK_REPLIES,
        backend="manual:ask-language" if is_manual else "scripted:ask-language",
        intake_stage=cur_stage,
    )


def handle_chat_file_upload(
    *,
    session_id: Optional[str],
    file_bytes: bytes,
    filename: str,
    content_type: str = "",
    purpose: str = "auto",
    screen_context: Optional[dict] = None,
) -> dict:
    """
    Unified file handler for Web UI / Telegram / WhatsApp chat uploads:
      - In status mode (or when purpose='status_receipt'): decodes QR code from PDF/image receipt,
        looks up live ticket & queue position, and answers via Qwen.
      - In booking document upload (or general document mode): persists PDF/image onto server
        under `rekov/data/patient_docs/{session_id}/` + MobileSession DB and prompts Done/Skip.
    """
    sid, history = get_or_create_session(session_id)
    sess_data = get_session_data(sid)
    intake = sess_data.setdefault("intake", {})
    stage = str(intake.get("stage") or "START")
    lang = intake.get("lang") or "en"
    hf_api_token = (
        settings.CONFIG.get("hf_token")
        or settings.CONFIG.get("HF_TOKEN")
        or getattr(settings, "HF_TOKEN", "")
        or os.getenv("HUGGINGFACE_API_KEY")
        or os.getenv("HF_TOKEN")
        or os.getenv("HF_API_TOKEN")
        or ""
    )

    is_status_upload = (
        purpose == "status_receipt"
        or stage in ("STATUS_WAIT_RECEIPT", "STATUS_ACTIVE")
    )

    # Also auto-detect receipt QR uploads when outside document upload stages
    if not is_status_upload and stage not in ("ASK_UPLOAD_DOCS", "UPLOAD_DOCS_QR"):
        from app.services.receipt_qr_service import decode_qr_payload_from_bytes, lookup_ticket_and_queue_info
        decoded_raw, _ = decode_qr_payload_from_bytes(file_bytes, filename, content_type)
        if decoded_raw:
            cand_tck, _ = lookup_ticket_and_queue_info(decoded_raw)
            if cand_tck:
                is_status_upload = True

    if is_status_upload:
        from app.services.receipt_qr_service import (
            answer_status_with_qwen,
            decode_qr_payload_from_bytes,
            lookup_ticket_and_queue_info,
        )

        decoded_raw, method = decode_qr_payload_from_bytes(file_bytes, filename, content_type)
        if not decoded_raw:
            intake["stage"] = "STATUS_WAIT_RECEIPT"
            return _reply_and_save(
                sid,
                history,
                f"I checked **{filename or 'that file'}** (`{method}`), but couldn't read a receipt QR code or Ticket ID from it.\n"
                f"Please upload a clearer receipt PDF/QR photo or type your Token Number (e.g. `GEN-106`).",
                action="PROMPT_RECEIPT_UPLOAD",
                action_data={"session_id": sid, "purpose": "status_receipt"},
                quick_replies=[
                    {"label": "Upload Another Receipt", "value": "__UPLOAD_RECEIPT__", "variant": "primary"},
                    {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
                ],
                backend="status:qr-unreadable",
                intake_stage="STATUS_WAIT_RECEIPT",
            )

        tck, qinfo = lookup_ticket_and_queue_info(decoded_raw)
        if not tck:
            intake["stage"] = "STATUS_WAIT_RECEIPT"
            return _reply_and_save(
                sid,
                history,
                f"Decoded QR payload (`{decoded_raw}`), but no active ticket was found in today's queue.\n"
                f"Please check the receipt or type another Token Number / 10-digit Phone.",
                quick_replies=[
                    {"label": "Upload Another Receipt", "value": "__UPLOAD_RECEIPT__", "variant": "primary"},
                    {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
                ],
                backend="status:ticket-not-found",
                intake_stage="STATUS_WAIT_RECEIPT",
            )

        intake["stage"] = "STATUS_ACTIVE"
        intake["status_ticket_id"] = tck.ticket_id
        is_manual_sess = bool(sess_data.get("manual_mode"))
        ans, btag = answer_status_with_qwen(
            ticket=tck,
            queue_info=qinfo,
            user_query=f"Check ticket status decoded from uploaded receipt QR ({filename})",
            history=history,
            lang=lang,
            hf_api_token="" if is_manual_sess else hf_api_token,
            use_qwen=not is_manual_sess,
        )
        return _reply_and_save(
            sid,
            history,
            ans,
            action="TICKET_STATUS",
            action_data={"ticket": tck.model_dump() if hasattr(tck, "model_dump") else {}, "queue_info": qinfo, "qr_method": method},
            quick_replies=[
                {"label": "Refresh Status", "value": tck.token_number, "variant": "accent"},
                {"label": "Upload Another Receipt", "value": "__UPLOAD_RECEIPT__", "variant": "secondary"},
                {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
            ],
            backend=btag,
            intake_stage="STATUS_ACTIVE",
        )

    # Otherwise persist PDF/image document onto server for booking/visit attachment
    from app.routers.mobile_session import persist_session_document
    from app.services.whatsapp_manager import get_session_uploaded_documents

    resolved_mime = content_type or "application/pdf"
    doc_type = "document"
    detected_lbl = "Document"
    scan_summary: Optional[dict] = None
    try:
        from app.services.document_scanner import scan_document_bytes, build_compact_scan_summary

        scan = scan_document_bytes(file_bytes=file_bytes, filename=filename, content_type=resolved_mime) or {}
        if scan.get("category"):
            doc_type = str(scan["category"]).lower()
        if scan.get("document_type"):
            detected_lbl = str(scan["document_type"])
        scan_summary = build_compact_scan_summary(scan)
    except Exception:
        pass

    saved = persist_session_document(
        session_id=sid,
        file_bytes=file_bytes,
        filename=filename or "document.pdf",
        content_type=resolved_mime,
        doc_type=doc_type,
        patient_name=intake.get("patient_name") or (screen_context or {}).get("patient_name"),
        patient_phone=intake.get("patient_phone") or (screen_context or {}).get("patient_phone"),
        department_id=intake.get("dept_id"),
        scan_summary=scan_summary,
    )
    all_docs = get_session_uploaded_documents(sid)
    if stage in ("ASK_UPLOAD_DOCS", "UPLOAD_DOCS_QR"):
        intake["stage"] = "UPLOAD_DOCS_QR"
    out_stage = str(intake.get("stage") or stage)
    return {
        **_reply_and_save(
            sid,
            history,
            f"Saved **{saved.get('name')}** ({detected_lbl}) on server! Total attached: **{len(all_docs)}**.\n"
            f"Send/upload more PDFs/images if needed, or click **Done Uploading** to review your booking.",
            action="SHOW_DOCUMENT_UPLOAD",
            action_data={
                "session_id": sid,
                "upload_path": f"/mobile-form/upload?session={sid}",
                "docs": all_docs,
            },
            quick_replies=[
                {"label": f"Done Uploading ({len(all_docs)})", "value": "Done", "variant": "primary"},
                {"label": "Upload Another File", "value": "__UPLOAD_DOC__", "variant": "secondary"},
            ],
            backend="scripted:doc-saved",
            intake_stage=out_stage,
        ),
        "uploaded_document": {**saved, "document_type": detected_lbl},
    }


def _find_doctor_in_text(text: str, doctors: List[dict]) -> Optional[dict]:
    """Match a specifically mentioned doctor in text (full name or surname >=4 chars)."""
    lower = (text or "").lower()
    if not lower or not doctors:
        return None
    for doc in doctors:
        raw_name = re.sub(r"^(?:dr\.?|doctor)\s+", "", str(doc.get("name") or "").lower()).strip()
        if raw_name and raw_name in lower:
            return doc
        parts = [p for p in raw_name.split() if len(p) >= 4]
        if any(re.search(r"\b" + re.escape(p) + r"\b", lower) for p in parts):
            return doc
    return None


def _wants_scripted_booking(
    core_message: str,
    raw_lower: str,
    classification: dict,
    pending: Optional[dict],
    last_clinical: Optional[dict],
    matched_dept: Optional[str],
    mentioned_doctor: Optional[dict],
) -> bool:
    """Detect when the user knows what they want to do and wants scripted registration."""
    lower = (core_message or "").lower().strip()
    combined = f"{raw_lower} {lower}"

    explicit_action = bool(
        re.search(
            r"\b(?:help\s+me\s+book|book\s+it|book\s+me|book\s+now|please\s+book|want\s+to\s+book|need\s+to\s+book|"
            r"wanna\s+book|can\s+you\s+book|start\s+booking|start\s+registration|register\s+me|"
            r"book\s+kar(?:o|na)?|book\s+kr|karwa\s+do|chalo\s+book|token\s+chahiye|appointment\s+chahiye|ticket\s+banao)\b",
            combined,
        )
    )
    if explicit_action:
        return True

    has_book_noun = bool(re.search(r"\b(?:book|booking|register|registration|appointment|token|ticket|schedule)\b", combined))
    info_question = bool(
        re.search(
            r"\b(?:who\s+is|which\s+doctor|how\s+much|what\s+is\s+the\s+(?:fee|cost|price|wait|timing)|"
            r"available|kaun|kitna|kitne|kya\s+karu|what\s+should\s+i\s+do|advice|remedy)\b",
            combined,
        )
    )
    if has_book_noun and not info_question:
        return True

    has_known_context = bool(
        (pending and pending.get("stage") == "AWAITING_CONFIRM")
        or (last_clinical and last_clinical.get("dept_id"))
        or mentioned_doctor
        or (matched_dept and matched_dept != "dep_gen" and has_book_noun)
    )
    if classification.get("intent") == "CONFIRM" and has_known_context:
        return True

    return False


def _begin_scripted_intake_from_context(
    *,
    sid: str,
    sess_data: dict,
    history: List[dict],
    core_message: str,
    lang: str,
    sc_name: str,
    classification: dict,
    matched_dept: Optional[str],
    mentioned_doctor: Optional[dict],
) -> dict:
    """Initialize and launch scripted multi-step registration without running Qwen."""
    from app.services.ai_voice.intake_flow import _clean_candidate_name

    intake = sess_data.setdefault("intake", {})
    prior_ctx = dict(sess_data.get("last_clinical_context") or {})

    dept_id = (
        (mentioned_doctor.get("department_id") if mentioned_doctor else None)
        or (matched_dept if matched_dept and matched_dept != "dep_gen" else None)
        or prior_ctx.get("dept_id")
        or matched_dept
    )
    if not dept_id and classification.get("matched_terms"):
        dept_id = classification.get("dept_id")

    dept_name = (
        (_get_dept_name(dept_id) if dept_id else "")
        or prior_ctx.get("department")
        or ""
    )
    dept_code = DEPT_META.get(dept_id or "", ("", ""))[1] or prior_ctx.get("dept_code", "")

    problem_text = prior_ctx.get("problem_text") or (
        core_message if (classification.get("matched_terms") or dept_id) else ""
    )

    ctx_lang = lang if lang in ("hi", "hinglish") else (prior_ctx.get("lang") or "en")
    intake["lang"] = ctx_lang
    intake["showing_all_doctors"] = False
    if problem_text:
        intake["prefill_problem"] = problem_text
    if dept_id:
        intake["prefill_dept_id"] = dept_id
        intake["prefill_department"] = dept_name
        intake["prefill_dept_code"] = dept_code
        intake["prefill_urgency"] = (
            prior_ctx.get("urgency")
            or (classification.get("urgency") if classification.get("matched_terms") else None)
            or "MEDIUM"
        )
        intake["prefill_terms"] = (
            prior_ctx.get("matched_terms")
            or classification.get("matched_terms")
            or []
        )
    if mentioned_doctor:
        intake["preferred_doctor"] = mentioned_doctor.get("name")

    sess_data["pending_action"] = None

    dept_note = f" for {dept_name}" if dept_name else ""
    dept_note_hi = f" ({dept_name})" if dept_name else ""
    valid_sc_name = _clean_candidate_name(sc_name) if sc_name else ""

    if valid_sc_name:
        intake["patient_name"] = valid_sc_name
        intake["stage"] = "CONFIRM_NAME"
        prompt = (
            f"Theek hai, main aapka registration{dept_note_hi} step by step shuru kar raha hoon. Screen par aapka naam {valid_sc_name} dikh raha hai — kya yeh sahi hai? Haan ya Nahi bolein."
            if ctx_lang in ("hi", "hinglish")
            else f"Sure, I will walk you through the quick booking steps{dept_note}. I see your name on screen as {valid_sc_name} — is that correct? Please say Yes or No."
        )
        return _reply_and_save(
            sid,
            history,
            prompt,
            is_ivr_mode=True,
            backend="scripted:start-intake",
            intake_stage="CONFIRM_NAME",
        )

    intake["stage"] = "ASK_NAME"
    prompt = (
        f"Theek hai! Main aapka registration{dept_note_hi} kuch aasan sawalon se poora karwa dunga. Sabse pehle, kripya apna poora naam (pehla aur aakhri naam) batayein?"
        if ctx_lang in ("hi", "hinglish")
        else f"Sure! I will walk you through quick scripted booking questions{dept_note}. First, what is your full name (first and last name)?"
    )
    return _reply_and_save(
        sid,
        history,
        prompt,
        is_ivr_mode=True,
        backend="scripted:start-intake",
        intake_stage="ASK_NAME",
    )


def generate_voice_response(
    session_id: str | None,
    user_message: str,
    screen_context: dict | None = None,
    client_history: Optional[List[dict]] = None,
    client_last_ticket: Optional[dict] = None,
) -> dict:
    """
    Main entry point. Takes a session_id, user message, live screen_context, and optional
    client history backup so context & bookings are never forgotten.
    """
    sid, history = get_or_create_session(session_id)
    sess_data = get_session_data(sid)
    _hydrate_session_from_client(sid, sess_data, history, client_history, client_last_ticket)

    screen_context = screen_context or {}
    sc_page = screen_context.get("page", "/kiosk")
    sc_step = screen_context.get("step", "Step 1: Patient Identity")
    sc_field = screen_context.get("active_field", "name")
    sc_typing = screen_context.get("typing_value", "")
    sc_name = screen_context.get("patient_name", "") or (sc_typing if sc_field == "name" else "")
    raw_sc_phone = str(screen_context.get("patient_phone", "") or (sc_typing if sc_field == "phone" else "")).strip()
    sc_phone_digits = re.sub(r"\D", "", raw_sc_phone)
    sc_phone = sc_phone_digits if len(sc_phone_digits) == 10 else ""

    # Guard against immediate voice cancellation ("stop stop stop" / "cancel chat")
    raw_stop_low = (user_message or "").lower().strip()
    req_speech_lang = str(screen_context.get("speech_lang") or "").strip()
    if req_speech_lang and req_speech_lang != "auto" and not sess_data.get("preferred_lang"):
        sess_data["preferred_lang"] = req_speech_lang

    # Explicit switch into Telegram-equivalent Manual Mode (zero Qwen dependencies)
    if raw_stop_low.strip(".!?") in ("__manual_mode__", "try manual mode", "manual mode", "start manual mode"):
        return start_guided_greeting(
            session_id=sid,
            lang=req_speech_lang or sess_data.get("preferred_lang") or "en-IN",
            reset=True,
            manual_mode=True,
        )

    manual_active = bool(screen_context.get("manual_mode") or sess_data.get("manual_mode"))
    if manual_active:
        sess_data["manual_mode"] = True

    if (
        re.search(r"\bstop[\s,.!]+stop[\s,.!]+stop\b", raw_stop_low)
        or raw_stop_low.count("stop") >= 3
        or re.fullmatch(r"(?:stop\s+chat|cancel\s+chat|close\s+chat|end\s+chat|band\s+karo)", raw_stop_low)
    ):
        sess_data["pending_action"] = None
        return _reply_and_save(
            sid,
            history,
            "Cancelled and closing voice assistant now.",
            action="CANCEL_CHAT",
            backend="fast:cancel",
        )

    # Keep session's comfort language synced from client if explicitly provided and not already chosen
    if req_speech_lang and req_speech_lang != "auto" and not sess_data.get("preferred_lang"):
        sess_data["preferred_lang"] = req_speech_lang

    # Guard against stray noise / filler words like 'and', 'if', 'the', 'uh', 'hmm', 'huh'
    pending_stage = (sess_data.get("pending_action") or {}).get("stage")
    intake_stage = (sess_data.get("intake") or {}).get("stage")
    _guided_set = {
        "ASK_LANGUAGE", "MAIN_MENU", "ASK_NAME", "CONFIRM_NAME", "ASK_AGE", "CONFIRM_AGE",
        "ASK_PHONE", "WA_PHONE_CHOICE", "CONFIRM_PHONE", "ASK_GENDER", "CONFIRM_GENDER",
        "CHOOSE_DOCTOR", "ASK_UPLOAD_DOCS", "UPLOAD_DOCS_QR", "ASK_EXTRA_NOTES", "REVIEW_DETAILS",
        "CHANGE_FIELD_PICK", "CONFIRM_REGISTRATION", "STATUS_WAIT_RECEIPT",
        "STATUS_ACTIVE", "CHECK_DOCTORS_AI", "CHOOSE_LANGUAGE",
        "ASK_QWEN_SYMPTOMS", "QWEN_SYMPTOM_REVIEW", "QWEN_ADD_DETAILS",
        "CANCEL_WAIT_TOKEN", "CANCEL_CONFIRM", "COMPLETED",
    }
    if not manual_active and pending_stage not in ("COLLECT_NAME", "COLLECT_PHONE") and intake_stage not in _guided_set:
        from app.services.ai_voice.stt_service import is_meaningful_utterance, extract_core_utterance
        if not is_meaningful_utterance(user_message):
            lang_guess = _detect_language(user_message)
            msg_reply = (
                "Maaf kijiye, main clearly nahi sun paaya. Kripya apni takleef ya kaunse doctor chahiye woh bataein (jaise 'heart doctor chahiye')."
                if lang_guess in ("hi", "hinglish")
                else "I didn't quite catch that — please tell me your symptoms or which doctor you need."
            )
            return {
                "session_id": sid,
                "reply": msg_reply,
                "action": None,
                "action_data": None,
                "is_ivr_mode": False,
                "backend": "fast:noise-filter",
            }
        core_message = extract_core_utterance(user_message)
    else:
        core_message = user_message.strip()

    # Add user message to history
    history.append({"role": "user", "content": user_message})
    _save_session_disk(sid)

    hf_api_token = (
        settings.CONFIG.get("hf_token")
        or settings.CONFIG.get("HF_TOKEN")
        or getattr(settings, "HF_TOKEN", "")
        or os.getenv("HUGGINGFACE_API_KEY")
        or os.getenv("HF_TOKEN")
        or os.getenv("HF_API_TOKEN")
    )
    
    # 0. Self-Learning Speech Correction Detector ("i meant X", "i said X", "learn X -> Y")
    user_lower = core_message.lower().strip()
    raw_user_lower = user_message.lower().strip()
    learn_match = re.match(
        r"^(?:i\s+meant|i\s+said|not\s+that[,\s]+i\s+said|maine\s+kaha|matlab)\s+(.+)$",
        raw_user_lower,
    )
    if learn_match:
        intended = user_message[learn_match.start(1) :].strip(" .\"'")
        prev_user = next(
            (m["content"] for m in reversed(history[:-1]) if m.get("role") == "user" and m.get("content") != user_message),
            None,
        )
        if prev_user and intended and intended.lower() != prev_user.lower():
            try:
                from app.services.ai_voice.stt_service import learn_stt_correction
                learn_stt_correction(prev_user, intended)
            except Exception:
                pass
            if any(w in intended.lower() for w in ("cancel chat", "stop chat", "close chat", "band karo")):
                return _reply_and_save(
                    sid,
                    history,
                    f"Learned '{prev_user}' -> '{intended}'. Stopping and minimizing chat now.",
                    action="CANCEL_CHAT",
                    action_data={"heard": prev_user, "corrected": intended},
                )
            # Re-run the intended message seamlessly through the AI!
            return generate_voice_response(sid, intended, screen_context=screen_context)

    # Language Selection Stage (at start of chat: "skip" stays in English, or named language transfers comfort language)
    if intake_stage == "CHOOSE_LANGUAGE":
        req_lang_info = _extract_requested_language(user_message)
        if req_lang_info is not None:
            return _build_language_set_response(sid, sess_data, history, *req_lang_info)
        if re.search(r"\b(skip|no|nope|nahi|stay|continue|same|default|ok|okay|done|pass|next)\b", raw_user_lower):
            return _build_language_set_response(sid, sess_data, history, "en-IN", "en", "English")
        # User went straight to symptoms/booking ("book me", "Dalwinder Singh", "need heart doctor") -> lock default EN-IN & continue
        sess_data["preferred_lang"] = req_speech_lang or "en-IN"
        sess_data.setdefault("intake", {})["stage"] = "START"
        intake_stage = "START"

    # Explicit mid-chat language switch request ("change language to hindi", "switch to english")
    if re.search(r"\b(?:change|switch|transfer|set)\b.*\b(?:language|bhasha)\b|\b(?:speak|talk)\s+in\s+(?:hindi|english|tamil|telugu|bengali|kannada|marathi|gujarati|punjabi|malayalam)\b", raw_user_lower):
        req_lang_info = _extract_requested_language(user_message)
        if req_lang_info is not None:
            return _build_language_set_response(sid, sess_data, history, *req_lang_info)

    # Meta memory recall ("what did i say" / "last message") without breaking active intake
    if any(k in raw_user_lower for k in ("last message", "what did i say", "repeat that", "say again")):
        prior_msgs = [m for m in history[:-1] if m.get("role") in ("user", "assistant")]
        last_u = next((m["content"] for m in reversed(prior_msgs) if m["role"] == "user"), None)
        last_a = next((m["content"] for m in reversed(prior_msgs) if m["role"] == "assistant"), None)
        if last_u or last_a:
            return _reply_and_save(
                sid,
                history,
                f"Last you said '{last_u or ''}' and I replied: {last_a or ''}",
                backend="scripted:memory-recall",
            )

    # Run guided omnichannel state machine when active or triggered from menu/booking/status/doctors
    active_guided_stages = {
        "ASK_LANGUAGE", "MAIN_MENU", "ASK_NAME", "CONFIRM_NAME", "ASK_AGE", "CONFIRM_AGE",
        "ASK_PHONE", "WA_PHONE_CHOICE", "CONFIRM_PHONE", "ASK_GENDER", "CONFIRM_GENDER",
        "CHOOSE_DOCTOR", "ASK_UPLOAD_DOCS", "UPLOAD_DOCS_QR", "ASK_EXTRA_NOTES", "REVIEW_DETAILS",
        "CHANGE_FIELD_PICK", "CONFIRM_REGISTRATION", "STATUS_WAIT_RECEIPT",
        "STATUS_ACTIVE", "CHECK_DOCTORS_AI",
        "ASK_QWEN_SYMPTOMS", "QWEN_SYMPTOM_REVIEW", "QWEN_ADD_DETAILS",
        "CANCEL_WAIT_TOKEN", "CANCEL_CONFIRM",
    }
    if (
        manual_active
        or intake_stage in active_guided_stages
        or core_message.strip() in ("__ADD_MORE_DETAILS__", "__ADD_AS_DOCTOR_NOTE__")
        or raw_user_lower in ("add more details", "add as note to doctor", "add note to doctor", "add this as note to doctor", "4", "cancel", "cancel booking", "cancel appointment", "qwen review")
        or raw_user_lower.startswith(("ask qwen", "ask to qwen", "cancel ", "confirm_cancel "))
        or any(
            p in raw_user_lower for p in (
                "guided registration", "step by step register", "register step by step",
                "main menu", "see existing status", "check doctors", "change language", "language",
            )
        )
        or "भाषा" in core_message
    ):
        try:
            from app.services.ai_voice.intake_flow import handle_guided_intake
            depts_live, docs_live, _ = _get_live_catalog()
            intake_result = handle_guided_intake(
                sid=sid,
                sess_data=sess_data,
                history=history,
                user_message=core_message,
                depts=depts_live,
                docs=docs_live,
                screen_context=screen_context,
                hf_api_token="" if manual_active else hf_api_token,
                book_ticket_cb=_execute_ticket_booking,
                reply_and_save_cb=_reply_and_save,
            )
            if intake_result is not None:
                return intake_result
        except Exception as intake_err:
            print(f"[VOICE INTAKE] Fallback to conversational AI flow due to error: {intake_err}")

    if manual_active:
        return start_guided_greeting(
            session_id=sid,
            lang=sess_data.get("preferred_lang") or req_speech_lang or "en-IN",
            reset=False,
            manual_mode=True,
        )

    # 1. Run automatic speech intent & moderation classification on the focused core message
    classification = classify_speech_intent(core_message, hf_api_token)
    intent = classification.get("intent", "MEDICAL")
    is_nonsense = classification.get("is_nonsense", False)
    comfort_pref = (sess_data.get("preferred_lang") or req_speech_lang or "en-IN").strip().lower()
    has_devanagari_text = any(0x0900 <= ord(c) <= 0x097F for c in core_message)
    cls_lang = classification.get("lang", _detect_language(core_message))
    if has_devanagari_text or cls_lang in ("hi", "hinglish"):
        lang = cls_lang
    elif comfort_pref.startswith("hi"):
        lang = "hi"
    elif comfort_pref.startswith("en"):
        # Honor user's English comfort language for English utterances
        lang = "en"
    else:
        lang = cls_lang

    # Fast-path clean greetings ("hi", "hello", "namaste") OR bare menu picks ("1", "2", "3"): launch Main Menu / selected flow
    greet_tokens = re.findall(r"[a-zA-Z\u0900-\u097F]+", user_lower)
    pure_greet_words = {
        "hi", "hello", "hey", "hii", "hiii", "hiiii", "helo", "hlo", "hlw", "heyy", "heyyy",
        "hy", "yo", "sup", "namaste", "namaskar", "namaskaram", "pranam", "salam", "salaam",
        "assalamualaikum", "adaab", "vanakkam", "hola", "bonjour", "greetings", "welcome",
        "good", "morning", "afternoon", "evening", "night", "day", "there", "assistant",
        "ritmo", "rekov", "ji", "sir", "madam", "bro",
        "नमस्ते", "नमस्कार", "हेलो", "हाय", "प्रणाम",
    }
    if pending_stage != "COLLECT_NAME" and (
        user_lower in ("1", "2", "3", "4")
        or (greet_tokens and all(t in pure_greet_words for t in greet_tokens) and not _match_department(core_message, lang))
    ):
        from app.services.ai_voice.intake_flow import handle_guided_intake
        hi_greet = lang in ("hi", "hinglish") or any(w in greet_tokens for w in ("namaste", "namaskar", "pranam", "नमस्ते", "नमस्कार", "प्रणाम"))
        if user_lower in ("1", "2", "3", "4"):
            sess_data.setdefault("intake", {})["stage"] = "MAIN_MENU"
        else:
            sess_data.setdefault("intake", {})["stage"] = "ASK_LANGUAGE"
        sess_data["intake"]["lang"] = "hi" if hi_greet else "en"
        depts_live, docs_live, _ = _get_live_catalog()
        return handle_guided_intake(
            sid=sid,
            sess_data=sess_data,
            history=history,
            user_message=core_message,
            depts=depts_live,
            docs=docs_live,
            screen_context=screen_context,
            hf_api_token=hf_api_token,
            book_ticket_cb=_execute_ticket_booking,
            reply_and_save_cb=_reply_and_save,
        )

    # Real-Time Screen & Typing Vision Response Handler
    user_lower = core_message.lower()
    screen_inquiry_phrases = [
        "see what i", "what i type", "what am i typing", "what i am typing",
        "what am i doing", "what i'm doing", "can you see", "do you see",
        "what did i write", "what did i type", "check my name", "check my screen",
        "kya dekh rahe ho", "kya likha", "kya type kiya", "mera screen", "see me",
        "who am i", "my name"
    ]
    if any(p in user_lower for p in screen_inquiry_phrases):
        if sc_name or sc_typing:
            active_info = f"'{sc_name}' in the Name field" if sc_name else f"'{sc_typing}'"
            if sc_phone:
                active_info += f" and phone number '{sc_phone}'"
            if lang in ["hi", "hinglish"]:
                reply = f"Ji haan, main aapka kiosk screen dekh raha hoon. Aap {sc_step} par hain aur {active_info} type hai. Kya main ismein madad karoon?"
            else:
                reply = f"Yes, I can see your kiosk screen live — you are on {sc_step} with {active_info} entered. Would you like me to guide you to the next step?"
        else:
            if lang in ["hi", "hinglish"]:
                reply = f"Ji haan, main aapka kiosk screen dekh raha hoon. Abhi aap {sc_step} par hain — aap apna naam ya number type kar sakte hain ya mujhe bol sakte hain."
            else:
                reply = f"Yes, I can see your kiosk screen live — you are currently on {sc_step}. You can type your details there or just tell me what you need."
        return _reply_and_save(sid, history, reply, backend="fast:screen-context")

    # 2. Handle Off-Topic / Abusive Guardrail
    if is_nonsense and any(aw in user_lower for aw in ["fuck", "chutiya", "madarchod", "bhosdike", "gandu"]):
        reply = "Main RITMO hospital assistant hoon. Kripya apni sehat ya doctor ke bare mein poochein." if lang in ["hi", "hinglish"] else "I am the RITMO hospital assistant. Please let me know how I can help with your visit or symptoms."
        return _reply_and_save(sid, history, reply, backend="fast:guardrail")

    # 2.5 Handle Post-Booking & Direct Memory Recall (so token/booking/last message is never forgotten!)
    last_ticket = sess_data.get("last_ticket")
    if isinstance(last_ticket, dict) and any(
        k in user_lower
        for k in ["my token", "token number", "which room", "room number", "which doctor", "my appointment", "did i book", "what was booked", "last booking"]
    ):
        t_num = last_ticket.get("token_number", "?")
        doc_n = clean_doctor_name(last_ticket.get("doctor_name", "your doctor"))
        rm_n = clean_room_label(last_ticket.get("room_number", "?"))
        p_n = last_ticket.get("patient_name", "you")
        reply = f"Your appointment token {t_num} for {p_n} is with {doc_n} in {rm_n}. Would you like your receipt or anything else?"
        return _reply_and_save(sid, history, reply)

    if any(k in user_lower for k in ["last message", "what did i say", "forget", "remember me", "repeat that", "say again"]):
        prior_msgs = [m for m in history[:-1] if m.get("role") in ("user", "assistant")]
        last_u = next((m["content"] for m in reversed(prior_msgs) if m["role"] == "user"), None)
        last_a = next((m["content"] for m in reversed(prior_msgs) if m["role"] == "assistant"), None)
        if last_ticket:
            reply = f"Earlier you asked '{last_u or 'to book'}' and I confirmed token {last_ticket.get('token_number', '?')} with {clean_doctor_name(last_ticket.get('doctor_name'))} ({clean_room_label(last_ticket.get('room_number', '?'))})."
        elif last_u or last_a:
            reply = f"Last you said '{last_u or ''}' and I replied: {last_a or ''}"
        else:
            reply = "This is the start of our chat. How can I help you today?"
        return _reply_and_save(sid, history, reply)

    if sess_data.get("post_booking"):
        no_words = ["no", "nahi", "naa", "nahin", "thanks", "thank you", "shukriya", "bas", "done", "bye", "nope"]
        yes_words = ["yes", "haan", "ha", "sure", "ok", "okay", "yup", "yeah", "please", "ji"]
        confused_words = ["huh", "what", "kya", "pardon", "sorry", "hmm", "um"]
        words_tok = re.findall(r"[a-zA-Z]+", user_lower)

        if any(w in words_tok for w in no_words) or intent == "DENY":
            sess_data["post_booking"] = None
            if lang in ["hi", "hinglish"]:
                reply = "Bahut dhanyawaad! Token number display par aane par doctor ke kamre mein pahuchein. Aapka din shubh ho!"
            else:
                reply = "Thank you! Please proceed to your consultation room when your token is called. Wishing you good health!"
            return _reply_and_save(sid, history, reply)

        if (any(w in words_tok for w in yes_words) or intent == "CONFIRM") and len(words_tok) <= 4:
            sess_data["post_booking"] = None
            sess_data["offline_step"] = "ask_symptom"
            t_num = (last_ticket or {}).get("token_number", "")
            reply = (
                f"Sure! Your token {t_num} is ready. Would you like to view your receipt, ask about wait times, or book another department?"
                if t_num else "Certainly! What else can I help you with today?"
            )
            return _reply_and_save(sid, history, reply)

        if any(w in words_tok for w in confused_words) and len(words_tok) <= 3:
            # Keep post_booking context intact instead of resetting!
            t_num = (last_ticket or {}).get("token_number", "?")
            doc_n = clean_doctor_name((last_ticket or {}).get("doctor_name"))
            rm_n = clean_room_label((last_ticket or {}).get("room_number", "?"))
            reply = f"Your appointment token {t_num} with {doc_n} ({rm_n}) is already confirmed. Say 'receipt' to download it, ask a question, or say 'no' if you're all set."
            return _reply_and_save(sid, history, reply)

        sess_data["post_booking"] = None

    # 3. Handle Active Multi-Turn Patient Registration State Machine
    pending = sess_data.get("pending_action")

    def _finalize_or_prompt_identity(
        *,
        dept_id_arg: str,
        doctor_id_arg: Optional[str],
        cand_name: str,
        cand_phone: str,
        priority_arg: str,
        custom_prefix: str = "",
    ) -> dict:
        from app.schemas.kiosk_schemas import validate_patient_identity
        clean_nm = (cand_name or "").strip()
        clean_ph = (cand_phone or "").strip()

        if not clean_nm or len(clean_nm.split()) < 2:
            sess_data["pending_action"] = {
                "action": "BOOK_TICKET",
                "stage": "COLLECT_NAME",
                "dept_id": dept_id_arg,
                "doctor_id": doctor_id_arg or "",
                "patient_phone": clean_ph,
                "priority": priority_arg,
            }
            _save_session_disk(sid)
            ask_nm = (
                "No receipt can be generated without your full name and 10-digit number. Kripya apna poora naam (pehla aur aakhri naam) batayein."
                if lang in ["hi", "hinglish"]
                else "No receipt can be generated without your full name and 10-digit phone number. Please provide your full name (first and last name) first."
            )
            return _reply_and_save(sid, history, ask_nm, backend="fast:need-fullname")

        try:
            valid_nm, valid_ph = validate_patient_identity(clean_nm, clean_ph)
        except ValueError:
            sess_data["pending_action"] = {
                "action": "BOOK_TICKET",
                "stage": "COLLECT_PHONE",
                "dept_id": dept_id_arg,
                "doctor_id": doctor_id_arg or "",
                "patient_name": clean_nm,
                "priority": priority_arg,
            }
            _save_session_disk(sid)
            ask_ph = (
                f"Dhanyawaad, {clean_nm}! Ticket aur receipt banane ke liye apna 10-digit mobile number (sirf 10 ank) batayein."
                if lang in ["hi", "hinglish"]
                else f"Thanks, {clean_nm}! Before generating your ticket and receipt, please say or enter your 10-digit phone number (10 digits only)."
            )
            return _reply_and_save(sid, history, ask_ph, backend="fast:need-phone10")

        t_dict = _execute_ticket_booking(
            dept_id=dept_id_arg,
            doctor_id=doctor_id_arg,
            patient_name=valid_nm,
            patient_phone=valid_ph,
            patient_age=30,
            priority=priority_arg,
        )
        sess_data["pending_action"] = None
        sess_data["post_booking"] = True
        sess_data["offline_step"] = "done"
        sess_data["last_ticket_id"] = t_dict["ticket_id"]
        sess_data["last_ticket"] = t_dict

        reply_txt = custom_prefix if len(custom_prefix) >= 10 else _booking_reply(t_dict, lang)
        return _reply_and_save(
            sid,
            history,
            reply_txt,
            action="BOOK_TICKET",
            action_data={
                "ticket": t_dict,
                "token_number": t_dict["token_number"],
                "ticket_id": t_dict["ticket_id"],
                "doctor_name": t_dict["doctor_name"],
                "room_number": t_dict["room_number"],
                "department_name": t_dict["department_name"],
                "total_fee": t_dict["total_fee"],
            },
        )

    # Rejection ("NO", "NAHI", "CANCEL") during pending booking
    if intent == "DENY" and pending:
        sess_data["pending_action"] = None
        if lang in ["hi", "hinglish"]:
            reply = "Theek hai, maine booking cancel kar di hai. Kya main kisi aur doctor ya department ke bare mein madad karoon?"
        else:
            reply = "No problem, I cancelled that booking. Let me know if you'd like to check another doctor or ask anything else."
        return _reply_and_save(sid, history, reply, backend="fast:cancel")

    # Step A: User provides name during COLLECT_NAME stage -> Reject single words & require 10-digit phone next!
    if pending and pending.get("stage") == "COLLECT_NAME":
        patient_name = _extract_name_from_text(user_message, is_explicit_name_turn=True)
        if not patient_name or len(patient_name.split()) < 2:
            retry_msg = (
                "Kripya apna poora naam (pehla aur aakhri naam dono, jaise 'Raju Verma') batayein — ek shabd ka naam maanya nahi hai."
                if lang in ["hi", "hinglish"]
                else "Please provide your full name (both first and last name, e.g. 'Dalwinder Singh') — single words aren't accepted as a name."
            )
            return _reply_and_save(sid, history, retry_msg, backend="fast:name-retry")
        return _finalize_or_prompt_identity(
            dept_id_arg=pending.get("dept_id", "dep_gen"),
            doctor_id_arg=pending.get("doctor_id"),
            cand_name=patient_name,
            cand_phone=sc_phone or str(pending.get("patient_phone") or ""),
            priority_arg=pending.get("priority", "STANDARD"),
        )

    # Step A2: User provides 10-digit phone number during COLLECT_PHONE stage -> 10 digits only!
    if pending and pending.get("stage") == "COLLECT_PHONE":
        from app.services.ai_voice.intake_flow import _extract_phone_number
        digits, cnt = _extract_phone_number(user_message)
        if cnt != 10 or len(set(digits)) <= 1:
            retry_ph = (
                "Mobile number theek 10 ankon ka hona chahiye (10 digits only). Bina sahi 10-digit number ke receipt nahi ban sakti."
                if lang in ["hi", "hinglish"]
                else f"Phone number must be exactly 10 digits (10 digits only; caught {cnt}). No receipt can be generated without a valid 10-digit phone number."
            )
            return _reply_and_save(sid, history, retry_ph, backend="fast:phone10-retry")
        return _finalize_or_prompt_identity(
            dept_id_arg=pending.get("dept_id", "dep_gen"),
            doctor_id_arg=pending.get("doctor_id"),
            cand_name=str(pending.get("patient_name") or sc_name or ""),
            cand_phone=digits,
            priority_arg=pending.get("priority", "STANDARD"),
        )

    # Step B: User Confirms ("YES", "HAAN") only for immediate urgent emergency triage
    if intent == "CONFIRM" and pending and pending.get("stage") == "AWAITING_CONFIRM" and (
        pending.get("priority") == "EMERGENCY" or pending.get("dept_id") == "dep_emg"
    ):
        p_name = pending.get("patient_name") or sc_name
        return _finalize_or_prompt_identity(
            dept_id_arg=pending.get("dept_id", "dep_gen"),
            doctor_id_arg=pending.get("doctor_id"),
            cand_name=p_name,
            cand_phone=sc_phone or str(pending.get("patient_phone") or ""),
            priority_arg=pending.get("priority", "STANDARD"),
        )

    # Step C: Direct receipt / ABHA / emergency fast-track triggers (requires valid ticket with name + 10-digit phone)
    if any(w in user_lower for w in ["receipt", "invoice", "bill", "download pdf"]):
        lt = sess_data.get("last_ticket")
        if isinstance(lt, dict) and lt.get("ticket_id"):
            try:
                from app.schemas.kiosk_schemas import validate_patient_identity
                validate_patient_identity(lt.get("patient_name", ""), lt.get("patient_phone", ""))
                reply = "I am pulling up your digital receipt right now."
                return _reply_and_save(
                    sid,
                    history,
                    reply,
                    action="GENERATE_RECEIPT",
                    action_data={"ticket_id": lt["ticket_id"]},
                    backend="fast:receipt",
                )
            except ValueError:
                pass
        return _reply_and_save(
            sid,
            history,
            "No receipt can be generated without a confirmed booking with your full name and 10-digit phone number. Say 'book me' to register.",
            backend="fast:receipt-blocked",
        )

    if any(w in user_lower for w in ["abha", "upload document", "medical report", "abha card"]):
        reply = "Please scan the ABHA QR code on screen to securely upload your health card or medical records."
        return _reply_and_save(
            sid,
            history,
            reply,
            action="UPLOAD_ABHA_DOCUMENTS",
            action_data={"ref_id": sid},
            backend="fast:abha-qr",
        )

    # 4. REAL HYBRID NEURAL LLM (Ollama / Cloud API / Local Qwen2.5 + Live Hospital RAG)
    departments, doctors, combos = _get_live_catalog()
    recent_tickets = []
    try:
        from app.services.queue_service import queue_service
        recent_tickets = sorted(queue_service.get_all_tickets(), key=lambda x: x.created_at, reverse=True)[:5]
    except Exception:
        pass

    normalized_core = classification.get("normalized_text") or normalize_bilingual_text(core_message)
    mentioned_doctor = _find_doctor_in_text(core_message, doctors)
    matched_dept = _match_department(normalized_core, lang)
    if not matched_dept and mentioned_doctor:
        matched_dept = mentioned_doctor.get("department_id")
    if not matched_dept and classification.get("intent") == "MEDICAL":
        matched_dept = classification.get("dept_id")
    if not matched_dept and classification.get("intent") == "MEDICAL":
        name_to_id = {
            "Emergency": "dep_emg", "Emergency Triage": "dep_emg",
            "Cardiology": "dep_card", "Orthopedics": "dep_ortho",
            "Pediatrics": "dep_ped", "Neurology": "dep_neuro",
            "Ophthalmology": "dep_ophta", "Dermatology": "dep_derm",
            "ENT": "dep_ent", "ENT Care": "dep_ent",
            "Gynecology": "dep_gyn", "Gastroenterology": "dep_gastro",
            "Oncology": "dep_onc", "Pulmonology": "dep_pulm",
            "Psychiatry": "dep_psych", "Urology": "dep_uro",
            "General Medicine": "dep_gen", "Pharmacy": "dep_pharm",
        }
        matched_dept = name_to_id.get(classification.get("department", ""))

    # Urgent emergency override notice prepended safely when life-threatening symptoms are detected
    if classification.get("is_emergency"):
        matched_dept = "dep_emg"
        doc = _get_best_doctor("dep_emg")
        doc_name = doc.get("name", "Emergency Duty Doctor") if doc else "Emergency Duty Doctor"
        room_lbl = clean_room_label(doc.get("room_number", "ER Bay 1") if doc else "ER Bay 1")
        sess_data["pending_action"] = {
            "action": "BOOK_TICKET",
            "stage": "AWAITING_CONFIRM",
            "dept_id": "dep_emg",
            "doctor_id": doc.get("id", "") if doc else "",
            "doctor_name": doc_name,
            "patient_name": sc_name or _extract_name_from_text(core_message, is_explicit_name_turn=False),
            "priority": "EMERGENCY",
        }
        if lang in ["hi", "hinglish"]:
            reply = f"Yeh emergency lag rahi hai — kripya turant Emergency Triage ({room_lbl}) mein {doc_name} ke paas pahuchein. Kya main aapka emergency token abhi book kar doon?"
        else:
            reply = f"This sounds urgent — please head immediately to Emergency Triage ({room_lbl}) where {doc_name} is on duty. Shall I generate an emergency priority token right now?"
        return _reply_and_save(sid, history, reply, backend="fast:emergency-triage")

    # Transition to scripted registration questions once the user knows what they're dealing with & wants to book (Zero AI)
    if _wants_scripted_booking(
        core_message=core_message,
        raw_lower=raw_user_lower,
        classification=classification,
        pending=pending,
        last_clinical=sess_data.get("last_clinical_context"),
        matched_dept=matched_dept,
        mentioned_doctor=mentioned_doctor,
    ):
        return _begin_scripted_intake_from_context(
            sid=sid,
            sess_data=sess_data,
            history=history,
            core_message=core_message,
            lang=lang,
            sc_name=sc_name,
            classification=classification,
            matched_dept=matched_dept,
            mentioned_doctor=mentioned_doctor,
        )

    from app.services.ai_voice.llm_brain import get_active_ai_mode

    explicit_qwen = "qwen" in core_message.lower()
    active_mode = get_active_ai_mode()
    if active_mode == "simple" and not explicit_qwen:
        if any(k in raw_user_lower for k in ("department", "departments", "clinic", "specialty")):
            dept_names = ", ".join(d.get("name", "?") for d in departments[:12])
            return _reply_and_save(
                sid,
                history,
                f"REKOV Hospital has {len(departments)} departments: {dept_names}. Click Ask to Qwen anytime if you need AI help comparing options.",
                backend="simple:catalog-departments",
            )
        if matched_dept or any(k in raw_user_lower for k in ("doctor", "doctors", "fee", "fees", "cost", "wait")):
            scope_docs = [d for d in doctors if (not matched_dept or d.get("department_id") == matched_dept) and str(d.get("is_available", "")).lower() in ("true", "1", "yes")]
            if not scope_docs:
                scope_docs = doctors[:4]
            doc_str = "; ".join(
                f"{clean_doctor_name(d.get('name'))} ({clean_room_label(d.get('room_number'))}, Rs. {clean_fee_value(d.get('consultation_fee'))})"
                for d in scope_docs[:4]
            )
            return _reply_and_save(
                sid,
                history,
                f"Available specialists right now: {doc_str}. Click Ask to Qwen for clinical guidance or say yes/book to check in.",
                backend="simple:catalog-doctors",
            )
        return _offline_flow(sid, history, core_message, screen_context)

    public_screen_ctx = {
        k: v
        for k, v in (screen_context or {}).items()
        if k not in ("patient_name", "patient_phone", "typing_value")
    }
    pii_names = [
        name for name in (
            sc_name,
            (sess_data.get("intake") or {}).get("patient_name"),
            (last_ticket or {}).get("patient_name") if isinstance(last_ticket, dict) else None,
        )
        if name
    ]

    system_prompt = build_rag_system_prompt(
        user_message=normalized_core,
        lang=lang,
        departments=departments,
        doctors=doctors,
        combos=combos,
        recent_tickets=recent_tickets,
        screen_context=public_screen_ctx,
        matched_dept_id=matched_dept,
        pending_action=pending,
        last_ticket=sess_data.get("last_ticket"),
        clinical_hint=classification.get("clinical_meaning") or None,
        include_pii=False,
    )

    clinical_meaning = classification.get("clinical_meaning") or ""
    if lang in ("hi", "hinglish") and clinical_meaning:
        dept_label = _get_dept_name(matched_dept) if matched_dept else "General Medicine"
        llm_user_message = f"I have {clinical_meaning} ({dept_label}). Which on-duty doctor, room, wait time, and consultation fee?"
    else:
        llm_user_message = core_message

    has_catalog_kw = any(
        k in raw_user_lower
        for k in (
            "doctor", "doctors", "fee", "fees", "cost", "wait", "waiting", "department",
            "departments", "clinic", "room", "package", "packages", "combo", "combos",
            "schedule", "time", "symptom", "pain", "medicine", "help", "queue", "patients",
            "lowest", "cheapest", "fastest", "how many", "which",
        )
    ) or any(w in core_message for w in ("डॉक्टर", "फीस", "पैकेज", "कतार", "मरीज", "कम"))
    if (
        not explicit_qwen
        and not matched_dept
        and not clinical_meaning
        and not mentioned_doctor
        and not has_catalog_kw
        and len(core_message.split()) <= 5
    ):
        guide_reply = (
            "Maaf kijiye, main samjha nahi. Apni takleef (jaise 'bukhar' ya 'chest pain'), doctor/fee pooch sakte hain, ya 'book me' bolkar registration shuru karein."
            if lang in ("hi", "hinglish")
            else "I didn't quite catch what you need. You can describe your symptoms (like 'fever' or 'chest pain'), ask about doctors or fees, or say 'book me' to register."
        )
        return _reply_and_save(
            sid,
            history,
            guide_reply,
            quick_replies=[{"label": "Try Manual Mode", "value": "__MANUAL_MODE__", "variant": "accent"}],
            backend="fast:clarify-intent",
        )

    llm_history = [
        m for m in history
        if not (
            (lang == "en" and bool(re.search(r"[\u0900-\u097F\u4e00-\u9fff]", str(m.get("content") or ""))))
            or (
                m.get("role") == "assistant"
                and any(
                    p in (m.get("content") or "").lower()
                    for p in ("change language", "bhasha badalna", "language set to", "bhasha hindi par set")
                )
            )
        )
    ]

    llm_reply, backend_used = generate_llm_reply(
        system_prompt=system_prompt,
        history=llm_history,
        user_message=llm_user_message,
        hf_token=hf_api_token or "",
        force_qwen=explicit_qwen,
        extra_pii_names=pii_names,
    )

    if not llm_reply:
        from app.services.ai_voice.db_qa_engine import answer_public_db_question
        db_fallback = answer_public_db_question(
            core_message,
            departments,
            doctors,
            combos,
            queue_tickets=recent_tickets,
            lang=lang,
        )
        if db_fallback:
            return _reply_and_save(
                sid,
                history,
                db_fallback,
                quick_replies=[{"label": "Book Appointment" if lang != "hi" else "अपॉइंटमेंट बुक करें", "value": "1", "variant": "primary"}],
                backend="db-rag:deterministic",
            )
        print("[AI Voice] Neural LLM still warming/unavailable, using smart offline fallback")
        return _offline_flow(sid, history, core_message, screen_context)

    reply = llm_reply

    # Strip/execute any structured action tag if emitted by LLM
    action = None
    action_data = None
    clean_reply = clean_reply_text(reply, finish_sentence=True)

    # Guard against tiny 0.5B wrong-script hallucinations, repetitive loops, refusals, or stubs
    low_clean = clean_reply.lower()
    has_wrong_script = (lang == "en" and bool(re.search(r"[\u0900-\u097F\u4e00-\u9fff\u0400-\u04ff]", clean_reply)))
    words_out = [w for w in re.findall(r"[A-Za-z0-9\u0900-\u097F]+", low_clean)]
    is_gibberish = has_wrong_script or (len(words_out) >= 6 and len(set(words_out)) <= max(2, len(words_out) // 3))
    has_doc_ref = bool(re.search(r"\bdr\.?\s+[a-z]", low_clean))
    has_room_or_fee = bool(re.search(r"\b(?:rs\.?\s*\d+|room\s+\d+|er bay)\b", low_clean))
    is_refusal_or_stub = (
        is_gibberish
        or any(p in low_clean for p in ("can't assist", "cannot assist", "sorry, but i can't", "cannot help with", "unable to assist", "which language"))
        or (matched_dept and classification.get("intent") == "MEDICAL" and (len(clean_reply) < 28 or not (has_doc_ref and has_room_or_fee)))
    )
    if is_refusal_or_stub:
        if matched_dept:
            doc = mentioned_doctor or _get_best_doctor(matched_dept)
            d_name = _get_dept_name(matched_dept)
            cls_lang = classification.get("lang") or lang
            if doc:
                doc_n = clean_doctor_name(doc.get("name"))
                rm_l = clean_room_label(doc.get("room_number"))
                fee_v = clean_fee_value(doc.get("consultation_fee"))
                wait_v = doc.get("estimated_wait_minutes", 10)
                if lang in ("hi", "hinglish") or (not lang.startswith("en") and cls_lang in ("hi", "hinglish")):
                    clean_reply = (
                        f"{d_name} ke liye {doc_n} {rm_l} mein available hain (Wait ~{wait_v} min, Fee Rs {fee_v}). "
                        "Booking shuru karne ke liye 'book' ya 'haan' bolein."
                    )
                else:
                    clean_reply = (
                        f"For {d_name} ({clinical_meaning or d_name}), {doc_n} is available in {rm_l} "
                        f"(Consultation Fee: Rs {fee_v}, Wait: ~{wait_v} mins). Would you like to book an appointment?"
                    )
        else:
            clean_reply = (
                "Maaf kijiye, main clearly samajh nahi paaya. Apni takleef ya kaunse doctor chahiye woh bataein, ya booking ke liye 'book me' bolein."
                if lang in ("hi", "hinglish")
                else "I can help you check symptoms, find available doctors & fees, or book an appointment (say 'book me'). How would you like to proceed?"
            )

    if "[BOOK_TICKET]" in clean_reply:
        action = "BOOK_TICKET"
        parts_str = clean_reply.split("[BOOK_TICKET]")[1].strip().split("\n")[0]
        parsed_args = {}
        for part in parts_str.split():
            if "=" in part:
                k, v = part.split("=", 1)
                parsed_args[k] = v

        dept_id = parsed_args.get("dept_id") or matched_dept or "dep_gen"
        doctor_id = parsed_args.get("doctor_id")
        llm_cand = parsed_args.get("patient_name", "").strip()
        if llm_cand.lower() in ("", "guest", "patient", "user", "unknown", "none", "<name>", "name") or len(llm_cand.split()) < 2:
            llm_cand = ""
        raw_name = llm_cand or sc_name or _extract_name_from_text(user_message, is_explicit_name_turn=True)
        priority = parsed_args.get("priority", "STANDARD")
        intake_state = sess_data.get("intake") or {}
        has_valid_phone = bool(re.fullmatch(r"\d{10}", sc_phone or "")) and len(set(sc_phone or "")) > 1
        is_emg_ticket = priority == "EMERGENCY" or dept_id == "dep_emg"

        # Never skip multi-step registration (Full Name -> 10-digit Phone -> Symptoms -> Upload Docs -> Doctor -> Confirm) on non-emergency turns
        if not is_emg_ticket and (
            intake_state.get("stage") != "COMPLETED"
            or len((raw_name or "").split()) < 2
            or not has_valid_phone
        ):
            doc_obj = next((d for d in doctors if d.get("id") == doctor_id), None) or mentioned_doctor
            return _begin_scripted_intake_from_context(
                sid=sid,
                sess_data=sess_data,
                history=history,
                core_message=core_message,
                lang=lang,
                sc_name=raw_name or sc_name,
                classification=classification,
                matched_dept=dept_id,
                mentioned_doctor=doc_obj,
            )

        prefix = clean_reply.split("[BOOK_TICKET]")[0].strip()
        return _finalize_or_prompt_identity(
            dept_id_arg=dept_id,
            doctor_id_arg=doctor_id,
            cand_name=raw_name,
            cand_phone=sc_phone or "",
            priority_arg=priority,
            custom_prefix=prefix,
        )

    elif "[GENERATE_RECEIPT]" in clean_reply:
        parts_str = clean_reply.split("[GENERATE_RECEIPT]")[1].strip().split("\n")[0]
        parsed_args = {k: v for part in parts_str.split() if "=" in part for k, v in [part.split("=", 1)]}
        target_tid = parsed_args.get("ticket_id") or sess_data.get("last_ticket_id")
        lt = sess_data.get("last_ticket")
        has_verified_identity = False
        if isinstance(lt, dict) and lt.get("ticket_id") and (not target_tid or lt.get("ticket_id") == target_tid):
            try:
                from app.schemas.kiosk_schemas import validate_patient_identity
                validate_patient_identity(lt.get("patient_name", ""), lt.get("patient_phone", ""))
                has_verified_identity = True
                target_tid = lt["ticket_id"]
            except ValueError:
                has_verified_identity = False
        if has_verified_identity and target_tid:
            action = "GENERATE_RECEIPT"
            action_data = {"ticket_id": target_tid}
            clean_reply = clean_reply.split("[GENERATE_RECEIPT]")[0].strip() or "I am generating your digital receipt now."
        else:
            clean_reply = "No receipt can be generated without a confirmed booking with your full name and 10-digit phone number. Say 'book me' to register."

    # Remember proposed doctor/department silently ONLY if clinical/booking context applies (not casual greetings!)
    is_pure_greeting = intent == "GREETING" or (
        any(g in re.findall(r"[a-zA-Z]+", user_lower) for g in ["hi", "hello", "hey", "namaste", "namaskar"])
        and len(user_lower.split()) <= 4
        and not matched_dept
    )
    if not action and not is_pure_greeting:
        dept_from_reply = matched_dept or _match_department(clean_reply, lang)
        if dept_from_reply or any(w in clean_reply.lower() for w in ["dr.", "book", "appointment", "token"]):
            final_dept = dept_from_reply or "dep_gen"
            doc = mentioned_doctor or _get_best_doctor(final_dept)
            sess_data["last_clinical_context"] = {
                "dept_id": final_dept,
                "department": _get_dept_name(final_dept),
                "dept_code": DEPT_META.get(final_dept, ("General Medicine", "GEN"))[1],
                "problem_text": core_message,
                "normalized_text": normalized_core,
                "urgency": classification.get("urgency", "MEDIUM"),
                "matched_terms": classification.get("matched_terms", []),
                "doctor_id": doc.get("id", "") if doc else "",
                "doctor_name": doc.get("name", "Duty Specialist") if doc else "Duty Specialist",
                "lang": lang,
            }
            sess_data["pending_action"] = {
                "action": "BOOK_TICKET",
                "stage": "AWAITING_CONFIRM",
                "dept_id": final_dept,
                "doctor_id": doc.get("id", "") if doc else "",
                "doctor_name": doc.get("name", "Duty Specialist") if doc else "Duty Specialist",
                "patient_name": sc_name or _extract_name_from_text(user_message, is_explicit_name_turn=False),
                "priority": "EMERGENCY" if final_dept == "dep_emg" else "STANDARD",
            }

    return _reply_and_save(
        sid,
        history,
        clean_reply,
        action=action,
        action_data=action_data,
        quick_replies=(
            [{"label": "Try Manual Mode", "value": "__MANUAL_MODE__", "variant": "accent"}]
            if (is_refusal_or_stub and not action)
            else None
        ),
        is_ivr_mode=False,
        backend=backend_used,
    )


def _offline_flow(sid: str, history: List[dict], user_message: str, screen_context: dict | None = None) -> dict:
    """
    Rule-based offline fallback unified with `sess_data` and `history` so it NEVER
    resets back to a cold greeting mid-conversation or forgets confirmed bookings.
    """
    lang = _detect_language(user_message)
    lower = user_message.lower().strip()
    screen_context = screen_context or {}

    state = get_session_data(sid)
    if "step" not in state:
        state["step"] = state.get("offline_step") or ("done" if state.get("last_ticket") else "greeting")
    state["lang"] = lang
    if screen_context.get("patient_name"):
        state["patient_name"] = screen_context.get("patient_name")

    action = None
    action_data = None

    # Handle Back / Main Menu Intent
    back_words = ["back", "peeche", "wapas", "cancel", "main menu", "home", "start over"]
    if any(bw in lower for bw in back_words):
        state["step"] = "greeting"
        state["offline_step"] = "greeting"
        state["dept_id"] = None
        state["doctor"] = None
        state["lang"] = lang
        return _reply_and_save(
            sid,
            history,
            "Returned to main menu. How can I help you today?",
            action="GO_BACK",
            backend="offline:rule-fallback",
        )

    # Handle ABHA & Medical Document Upload Intent
    abha_words = ["abha", "document", "upload", "record", "report", "abha card", "card"]
    if any(aw in lower for aw in abha_words):
        return _reply_and_save(
            sid,
            history,
            "Please scan the QR code to upload your ABHA card or medical documents. It will auto-fill your details instantly.",
            action="UPLOAD_ABHA_DOCUMENTS",
            action_data={"ref_id": sid},
            backend="offline:rule-fallback",
        )

    # Run medical classifier on every input for smart routing
    classification = medical_classify(user_message)
    intent = classification.get("intent", "QUERY")
    class_dept_name = classification.get("department", "General Medicine")
    
    # Map department string to ID (e.g. "Emergency" -> "dep_emg")
    dept_id = None
    if intent == "MEDICAL" or intent == "CONFIRM":
        dept_id = classification.get("dept_id") or _match_department(user_message, lang)

    # Handle greetings / generic hellos
    greet_words = ["hi", "hello", "hey", "hii", "hiii", "namaste", "namaskar", "helo",
                   "namaskaram", "vanakkam", "sat sri akal", "assalam", "salam"]
    is_greeting = (
        state["step"] not in ["confirm_dept", "confirm_name", "done"]
        and (
            intent == "GREETING"
            or (any(g in re.findall(r"[a-zA-Z]+", lower) for g in greet_words) and len(lower.split()) <= 4)
        )
    )

    if is_greeting:
        last_t = state.get("last_ticket")
        if last_t:
            reply = f"Hi! Your token {last_t.get('token_number', '?')} with {clean_doctor_name(last_t.get('doctor_name'))} is confirmed. How else can I assist?"
            state["step"] = "done"
        else:
            reply = _GREETINGS.get(lang, _GREETINGS["en"])
            state["step"] = "ask_symptom"
    elif state["step"] == "greeting" or state["step"] == "ask_symptom":
        if intent == "MEDICAL" and dept_id:
            state["dept_id"] = dept_id
            doctor = _get_best_doctor(dept_id)
            state["doctor"] = doctor
            dept_name = _get_dept_name(dept_id)

            if dept_id == "dep_emg":
                reply = _offline_reply(lang, "emergency")
                state["step"] = "confirm_name"
            else:
                doc_info = ""
                if doctor:
                    doc_name = doctor.get("name", "?").replace("Dr. ", "").replace("Dr ", "").replace("Dr.", "")
                    doc_info = _offline_reply(
                        lang,
                        "doctor_info",
                        name=doc_name,
                        room=clean_room_label(doctor.get("room_number", "?")),
                        fee=clean_fee_value(doctor.get("consultation_fee", "?")),
                        wait=doctor.get("estimated_wait_minutes", "?"),
                    )
                reply = _offline_reply(lang, "suggest_dept", dept=dept_name, doctor_info=doc_info)
                state["step"] = "confirm_dept"
        else:
            reply = _offline_reply(lang, "ask_symptom")
            state["step"] = "ask_symptom"

    elif state["step"] == "confirm_dept":
        # User says yes/no to department suggestion
        yes_words = ["yes", "haan", "ha", "ok", "sure", "book", "theek", "thik", "acha", "accha",
                     "chalo", "kar do", "karo", "please", "ji", "haa", "sahi", "done", "okay"]
        no_words = ["no", "nahi", "naa", "nahin", "change", "dusra", "aur", "other"]

        if any(w in lower for w in yes_words):
            p_name = state.get("patient_name")
            p_phone_digits = re.sub(r"\D", "", str(screen_context.get("patient_phone") or state.get("patient_phone") or ""))
            if p_name and len(p_name.strip().split()) >= 2 and len(p_phone_digits) == 10 and len(set(p_phone_digits)) > 1:
                dept_id = state.get("dept_id") or "dep_gen"
                doctor = state.get("doctor")
                doc_id = doctor.get("id", "") if doctor else ""
                priority = "EMERGENCY" if dept_id == "dep_emg" else "STANDARD"

                t_dict = _execute_ticket_booking(
                    dept_id=dept_id,
                    doctor_id=doc_id,
                    patient_name=p_name,
                    patient_phone=p_phone_digits,
                    patient_age=30,
                    priority=priority
                )
                action = "BOOK_TICKET"
                action_data = {
                    "ticket": t_dict,
                    "token_number": t_dict["token_number"],
                    "ticket_id": t_dict["ticket_id"],
                    "doctor_name": t_dict["doctor_name"],
                    "room_number": t_dict["room_number"],
                    "department_name": t_dict["department_name"],
                    "total_fee": t_dict["total_fee"]
                }
                reply = _booking_reply(t_dict, lang)
                state["last_ticket"] = t_dict
                state["last_ticket_id"] = t_dict["ticket_id"]
                state["post_booking"] = True
                state["step"] = "done"
            elif p_name and len(p_name.strip().split()) >= 2:
                reply = f"Got it, {p_name}. Please share your 10-digit phone number (10 digits only) to book and generate your receipt."
                state["step"] = "confirm_phone"
            else:
                reply = _offline_reply(lang, "confirm_book")
                state["step"] = "confirm_name"
        elif any(w in lower for w in no_words):
            reply = _offline_reply(lang, "ask_symptom")
            state["step"] = "ask_symptom"
            state["dept_id"] = None
            state["doctor"] = None
        else:
            # Treat as symptom re-entry
            dept_id = _match_department(user_message, lang)
            if dept_id:
                state["dept_id"] = dept_id
                state["doctor"] = _get_best_doctor(dept_id)
                dept_name = _get_dept_name(dept_id)
                doc = state["doctor"]
                doc_info = ""
                if doc:
                    doc_name = doc.get("name", "?").replace("Dr. ", "").replace("Dr ", "").replace("Dr.", "")
                    doc_info = _offline_reply(
                        lang,
                        "doctor_info",
                        name=doc_name,
                        room=clean_room_label(doc.get("room_number", "?")),
                        fee=clean_fee_value(doc.get("consultation_fee", "?")),
                        wait=doc.get("estimated_wait_minutes", "?"),
                    )
                reply = _offline_reply(lang, "suggest_dept", dept=dept_name, doctor_info=doc_info)
            else:
                reply = _offline_reply(lang, "confirm_book")
                state["step"] = "confirm_name"

    elif state["step"] == "confirm_name":
        patient_name = _extract_name_from_text(user_message, is_explicit_name_turn=True)
        if not patient_name or len(patient_name.split()) < 2:
            reply = (
                "Kripya apna poora naam (pehla aur aakhri naam dono, jaise 'Raju Verma') batayein — ek shabd ka naam maanya nahi hai."
                if lang in ["hi", "hinglish"]
                else "Please provide your full name (both first and last name, e.g. 'Raju Verma') — single words aren't accepted as a name."
            )
            state["step"] = "confirm_name"
        else:
            state["patient_name"] = patient_name
            p_phone_digits = re.sub(r"\D", "", str(screen_context.get("patient_phone") or state.get("patient_phone") or ""))
            if len(p_phone_digits) == 10 and len(set(p_phone_digits)) > 1:
                dept_id = state.get("dept_id") or "dep_gen"
                doctor = state.get("doctor")
                doc_id = doctor.get("id", "") if doctor else ""
                priority = "EMERGENCY" if dept_id == "dep_emg" else "STANDARD"

                t_dict = _execute_ticket_booking(
                    dept_id=dept_id,
                    doctor_id=doc_id,
                    patient_name=patient_name,
                    patient_phone=p_phone_digits,
                    patient_age=30,
                    priority=priority
                )
                action = "BOOK_TICKET"
                action_data = {
                    "ticket": t_dict,
                    "token_number": t_dict["token_number"],
                    "ticket_id": t_dict["ticket_id"],
                    "doctor_name": t_dict["doctor_name"],
                    "room_number": t_dict["room_number"],
                    "department_name": t_dict["department_name"],
                    "total_fee": t_dict["total_fee"]
                }
                reply = _booking_reply(t_dict, lang)
                state["last_ticket"] = t_dict
                state["last_ticket_id"] = t_dict["ticket_id"]
                state["post_booking"] = True
                state["step"] = "done"
            else:
                reply = f"Thanks, {patient_name}! Please provide your 10-digit mobile number (10 digits only) to book and generate your receipt."
                state["step"] = "confirm_phone"

    elif state["step"] == "confirm_phone":
        from app.services.ai_voice.intake_flow import _extract_phone_number
        digits, cnt = _extract_phone_number(user_message)
        if cnt != 10 or len(set(digits)) <= 1:
            reply = f"Phone number must be exactly 10 digits (10 digits only; caught {cnt}). No receipt can be generated without a valid 10-digit number."
            state["step"] = "confirm_phone"
        else:
            state["patient_phone"] = digits
            patient_name = state.get("patient_name") or ""
            if len(patient_name.strip().split()) < 2:
                reply = _offline_reply(lang, "confirm_book")
                state["step"] = "confirm_name"
            else:
                dept_id = state.get("dept_id") or "dep_gen"
                doctor = state.get("doctor")
                doc_id = doctor.get("id", "") if doctor else ""
                priority = "EMERGENCY" if dept_id == "dep_emg" else "STANDARD"

                t_dict = _execute_ticket_booking(
                    dept_id=dept_id,
                    doctor_id=doc_id,
                    patient_name=patient_name,
                    patient_phone=digits,
                    patient_age=30,
                    priority=priority
                )
                action = "BOOK_TICKET"
                action_data = {
                    "ticket": t_dict,
                    "token_number": t_dict["token_number"],
                    "ticket_id": t_dict["ticket_id"],
                    "doctor_name": t_dict["doctor_name"],
                    "room_number": t_dict["room_number"],
                    "department_name": t_dict["department_name"],
                    "total_fee": t_dict["total_fee"]
                }
                reply = _booking_reply(t_dict, lang)
                state["last_ticket"] = t_dict
                state["last_ticket_id"] = t_dict["ticket_id"]
                state["post_booking"] = True
                state["step"] = "done"

    elif state["step"] == "done":
        yes_words = ["yes", "haan", "ha", "sure", "ok", "okay", "help", "madad", "chahiye"]
        no_words = ["no", "nahi", "naa", "nahin", "thanks", "thank you", "shukriya", "bas", "done", "bye", "nope"]
        if any(w in lower.split() for w in no_words):
            if lang in ["hi", "hinglish"]:
                reply = "Bahut dhanyawaad! Token number display par aane par doctor ke kamre mein pahuchein. Aapka din shubh ho!"
            else:
                reply = "Thank you! Please proceed to your consultation room when your token is called. Wishing you good health!"
            state["step"] = "idle"
        elif any(w in lower.split() for w in yes_words):
            if lang in ["hi", "hinglish"]:
                reply = "Zaroor! Main RITMO voice assistant aapki madad ke liye taiyar hoon. Aap kisi aur doctor ya department ke bare mein puch sakte hain."
            else:
                reply = "Certainly! You can ask about other departments, doctor availability, or hospital guidance."
            state["step"] = "ask_symptom"
        else:
            last_t = state.get("last_ticket")
            if last_t:
                reply = (
                    f"Your token {last_t.get('token_number', '?')} with {clean_doctor_name(last_t.get('doctor_name'))} "
                    f"({clean_room_label(last_t.get('room_number', '?'))}) is confirmed. Say 'receipt' for your pass, "
                    "or tell me another symptom."
                )
            elif len(history) > 2:
                reply = _offline_reply(lang, "ask_symptom")
            else:
                reply = _GREETINGS.get(lang, _GREETINGS["en"])
            state["step"] = "ask_symptom"

    else:
        last_t = state.get("last_ticket")
        if last_t:
            reply = f"Token {last_t.get('token_number', '?')} is confirmed with {clean_doctor_name(last_t.get('doctor_name'))}. How else can I assist?"
        elif len(history) > 2:
            reply = _offline_reply(lang, "ask_symptom")
        else:
            reply = _GREETINGS.get(lang, _GREETINGS["en"])
        state["step"] = "ask_symptom"

    state["offline_step"] = state.get("step", "ask_symptom")
    return _reply_and_save(
        sid,
        history,
        reply,
        action=action,
        action_data=action_data,
        quick_replies=[{"label": "Try Manual Mode", "value": "__MANUAL_MODE__", "variant": "accent"}],
        is_ivr_mode=True,
        backend="offline:rule-fallback",
    )
