import os
import csv
import json
import uuid
import re
import requests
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

from app.core.config import settings
from app.services.ai_voice.medical_classifier import classify as medical_classify
from app.services.ai_voice.llm_brain import (
    warm_llm_async,
    build_rag_system_prompt,
    generate_llm_reply,
    clean_reply_text,
    clean_room_label,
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
    
    # Try fetching recent tickets
    recent_tickets_context = ""
    try:
        from app.services.queue_service import queue_service
        all_tickets = queue_service.get_all_tickets()
        if all_tickets:
            recent_tickets_context = "\n\n-- RECENT APPOINTMENT TICKETS --\n"
            for t in sorted(all_tickets, key=lambda x: x.created_at, reverse=True)[:10]:
                recent_tickets_context += f"  TICKET: {t.token_number} | Patient: {t.patient_name} | Dept: {t.department_name} | Doctor: {t.doctor_name} | Room: {t.room_number}\n"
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

# ---- Disk-Backed Persistent Session Storage (survives server restarts & page navigation) ----
AI_SESSIONS_DIR = Path(__file__).resolve().parent.parent.parent.parent / "data" / "ai_sessions"
if not AI_SESSIONS_DIR.parent.exists():
    AI_SESSIONS_DIR = Path.cwd() / "data" / "ai_sessions"
AI_SESSIONS_DIR.mkdir(parents=True, exist_ok=True)

_sessions: Dict[str, dict] = {}


def _safe_sid(session_id: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_\-]", "_", session_id)[:80] or "default"


def _load_session_disk(session_id: str) -> Optional[dict]:
    fp = AI_SESSIONS_DIR / f"{_safe_sid(session_id)}.json"
    if not fp.is_file():
        return None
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
    sess = _sessions.get(session_id)
    if not isinstance(sess, dict):
        return
    fp = AI_SESSIONS_DIR / f"{_safe_sid(session_id)}.json"
    try:
        snapshot = {
            "history": (sess.get("history") or [])[-40:],
            "pending_action": sess.get("pending_action"),
            "last_suggestion": sess.get("last_suggestion"),
            "post_booking": sess.get("post_booking"),
            "last_ticket_id": sess.get("last_ticket_id"),
            "last_ticket": sess.get("last_ticket"),
            "offline_step": sess.get("offline_step"),
            "dept_id": sess.get("dept_id"),
            "doctor": sess.get("doctor"),
            "patient_name": sess.get("patient_name"),
            "intake": sess.get("intake"),
            "booked_tickets": (sess.get("booked_tickets") or [])[-10:],
        }
        fp.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def get_or_create_session(session_id: str | None) -> tuple:
    """Return (session_id, history_list), restoring from disk if needed."""
    if not session_id:
        session_id = str(uuid.uuid4())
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
    get_or_create_session(session_id)
    return _sessions[session_id]


def get_session_history(session_id: str) -> List[dict]:
    get_or_create_session(session_id)
    sess = _sessions.get(session_id)
    if isinstance(sess, dict):
        return sess.get("history", [])
    return []

def _detect_language(text: str) -> str:
    """Detect script/language from text."""
    for ch in text:
        cp = ord(ch)
        if 0x0900 <= cp <= 0x097F: return "hi"
        if 0x0980 <= cp <= 0x09FF: return "bn"
        if 0x0B80 <= cp <= 0x0BFF: return "ta"
        if 0x0C00 <= cp <= 0x0C7F: return "te"
        if 0x0900 <= cp <= 0x097F: return "mr"  # Devanagari shared
        if 0x0A80 <= cp <= 0x0AFF: return "gu"
        if 0x0C80 <= cp <= 0x0CFF: return "kn"
        if 0x0D00 <= cp <= 0x0D7F: return "ml"
        if 0x0A00 <= cp <= 0x0A7F: return "pa"
        if 0x0600 <= cp <= 0x06FF: return "ur"
    return "en"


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
        "en": ["ear", "nose", "throat", "sinus", "snoring", "deaf", "hearing", "tonsil"],
        "hi": ["kaan", "naak", "gala", "kan me dard", "naak band", "gala kharab", "tonsil"],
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
        "en": ["stomach", "liver", "digestion", "acidity", "gas", "constipation", "diarrhea", "ulcer"],
        "hi": ["pet", "gas", "acidity", "kabz", "khana nahi pach raha", "pet dard", "kabaj"],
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
    """Match user text to a department ID using comprehensive symptom rules."""
    lower = text.lower()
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
            "urgency": result.get("urgency", "LOW"),
            "is_emergency": is_emergency,
        }
    except Exception as e:
        print(f"[CLASSIFIER] Error: {e} — using basic heuristic")
        lang = _detect_language(user_message)
        lower = user_message.lower()
        words = lower.split()
        confirm_words = ["yes", "haan", "ha", "sure", "ok", "okay", "theek", "bilkul", "proceed", "confirm"]
        deny_words = ["no", "nahi", "nahin", "naa", "cancel", "mat", "ruko"]
        emg_words = ["emergency", "accident", "unconscious", "behosh", "girgya", "naali", "bachao", "bleeding"]
        if any(w in words for w in confirm_words) and len(words) <= 4:
            return {"intent": "CONFIRM", "is_nonsense": False, "lang": lang, "department": "General Medicine", "urgency": "LOW", "is_emergency": False}
        if any(w in words for w in deny_words) and len(words) <= 3:
            return {"intent": "DENY", "is_nonsense": False, "lang": lang, "department": "General Medicine", "urgency": "LOW", "is_emergency": False}
        is_emg = any(kw in lower for kw in emg_words)
        return {"intent": "MEDICAL", "is_nonsense": False, "lang": lang,
                "department": "Emergency" if is_emg else "General Medicine",
                "urgency": "HIGH" if is_emg else "LOW", "is_emergency": is_emg}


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
    """Extract 10-digit mobile number from digits or spoken number words."""
    digits = re.sub(r"\D", "", text)
    if len(digits) >= 10:
        return digits[-10:]
    num_map = {
        "zero": "0", "shunya": "0", "sunya": "0", "one": "1", "ek": "1", "two": "2", "do": "2",
        "three": "3", "teen": "3", "four": "4", "char": "4", "chaar": "4",
        "five": "5", "paanch": "5", "panch": "5", "six": "6", "chhah": "6", "che": "6",
        "seven": "7", "saat": "7", "sat": "7", "eight": "8", "aath": "8", "ath": "8",
        "nine": "9", "nau": "9", "no": "9"
    }
    extracted_digits = []
    for w in text.lower().replace("-", " ").replace(",", " ").split():
        if w in num_map:
            extracted_digits.append(num_map[w])
        elif w.isdigit():
            extracted_digits.append(w)
    combined = "".join(extracted_digits)
    if len(combined) >= 10:
        return combined[-10:]
    elif len(combined) >= 4:
        return combined
    return digits if digits else "9876543210"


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
    doc = t_dict["doctor_name"]
    dept = t_dict["department_name"]
    room_lbl = clean_room_label(t_dict["room_number"])
    if lang in ["hi", "hinglish"]:
        return (
            f"Badhai ho {name} ji! Aapka token {token} confirm ho gaya hai — "
            f"Dr. {doc} ({dept}), {room_lbl}. "
            f"Aapki digital receipt screen par taiyar hai. Kya aur koi madad chahiye?"
        )
    return (
        f"Your appointment token {token} is confirmed for {name} "
        f"with Dr. {doc} in {dept} ({room_lbl}). Your digital receipt is ready on screen. "
        f"Let me know if you need anything else."
    )


def _execute_ticket_booking(
    dept_id: str = "dep_gen",
    doctor_id: str | None = None,
    patient_name: str = "Guest Patient",
    patient_phone: str = "9999999999",
    patient_age: int = 30,
    priority: str = "STANDARD",
    reg_number: str | None = None,
) -> dict:
    """
    Directly creates the ticket in SQLite via queue_service.
    Generates real token number (e.g. GEN-1, CARD-1), logs to receipts.csv,
    updates offline JSON snapshots and returns the complete ticket dict.
    """
    try:
        from app.services.queue_service import queue_service
        from app.schemas.kiosk_schemas import TicketCreateRequest, PatientRegistration, VitalsInput

        if not dept_id or dept_id not in queue_service.departments:
            dept_id = "dep_gen"

        if not doctor_id or doctor_id not in queue_service.doctors:
            best_doc = _get_best_doctor(dept_id)
            if best_doc and "id" in best_doc:
                doctor_id = best_doc["id"]

        clean_name = (patient_name or "Guest Patient").strip()
        if clean_name.lower() in ["patient", "user", "me", "myself", "mera", "self", "kiosk", "none", "guest"]:
            clean_name = "Guest Patient"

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
                phone=patient_phone or "9999999999",
                age=patient_age or 30,
                gender="O"
            ),
            payment_method="EXPRESS_CARD"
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
            "patient_name": patient_name or "Guest Patient",
            "patient_phone": patient_phone or "9999999999",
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
    return out


def start_guided_greeting(
    session_id: Optional[str] = None,
    lang: str = "en",
    reset: bool = False,
) -> dict:
    """Return an instant warm AI greeting without trapping the user in a rigid name loop."""
    sid, history = get_or_create_session(session_id)
    sess_data = get_session_data(sid)
    if reset or not (sess_data.get("intake") or {}).get("stage"):
        sess_data["intake"] = {"stage": "START"}
    norm_lang = "hi" if (lang or "").lower().startswith("hi") else "en"
    greet_msg = (
        "Namaste! Main RITMO AI assistant hoon. Aap apni takleef, doctors ya fees pooch sakte hain, ya appointment book karne ke liye bol sakte hain."
        if norm_lang == "hi"
        else "Hello! I am your RITMO hospital AI assistant. Ask me about symptoms, available doctors, fees, or tell me if you want to book an appointment."
    )
    return _reply_and_save(
        sid,
        history,
        greet_msg,
        backend="fast:greeting",
        intake_stage=sess_data["intake"].get("stage", "START"),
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
    sc_phone = screen_context.get("patient_phone", "") or (sc_typing if sc_field == "phone" else "")

    # Guard against immediate voice cancellation ("stop stop stop" / "cancel chat")
    raw_stop_low = (user_message or "").lower().strip()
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

    # Guard against stray noise / filler words like 'and', 'if', 'the', 'uh', 'hmm', 'huh'
    pending_stage = (sess_data.get("pending_action") or {}).get("stage")
    intake_stage = (sess_data.get("intake") or {}).get("stage")
    if pending_stage != "COLLECT_NAME" and intake_stage not in ("ASK_NAME", "CONFIRM_NAME"):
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

    # Run guided multi-step intake when started via /greet (ASK_NAME) or in an active guided form step
    active_guided_stages = {
        "ASK_NAME", "CONFIRM_NAME", "ASK_PHONE", "ASK_PROBLEM", "CONFIRM_PROBLEM",
        "ASK_UPLOAD_DOCS", "UPLOAD_DOCS_QR", "CHOOSE_DOCTOR",
        "CONFIRM_DOCTOR", "CONFIRM_REGISTRATION",
    }
    if intake_stage in active_guided_stages or any(
        p in raw_user_lower for p in ("guided registration", "step by step register", "register step by step")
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
                hf_api_token=hf_api_token,
                book_ticket_cb=_execute_ticket_booking,
                reply_and_save_cb=_reply_and_save,
            )
            if intake_result is not None:
                return intake_result
        except Exception as intake_err:
            print(f"[VOICE INTAKE] Fallback to conversational AI flow due to error: {intake_err}")

    # 1. Run automatic speech intent & moderation classification on the focused core message
    classification = classify_speech_intent(core_message, hf_api_token)
    intent = classification.get("intent", "MEDICAL")
    is_nonsense = classification.get("is_nonsense", False)
    lang = classification.get("lang", _detect_language(core_message))

    # Fast-path clean greetings ("hello", "hi", "hey", "namaste", "good morning") so AI replies instantly without stalling
    greet_tokens = re.findall(r"[a-zA-Z\u0900-\u097F]+", user_lower)
    pure_greet_words = {
        "hi", "hello", "hey", "hii", "hiii", "helo", "namaste", "namaskar",
        "good", "morning", "afternoon", "evening", "there", "assistant", "ritmo", "mediverse",
    }
    if pending_stage != "COLLECT_NAME" and greet_tokens and all(t in pure_greet_words for t in greet_tokens) and not _match_department(core_message, lang):
        if lang in ("hi", "hinglish") or "namaste" in greet_tokens or "namaskar" in greet_tokens:
            greet_reply = "Namaste! Main RITMO hospital assistant hoon. Aaj main aapki kya madad kar sakta hoon? Apne lakshan ya kaunse doctor chahiye woh bataein."
        else:
            greet_reply = "Hello! I am the RITMO hospital assistant. How can I help you today? You can tell me your symptoms or which doctor you need."
        return _reply_and_save(sid, history, greet_reply, is_ivr_mode=False, backend="fast:greeting")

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
        history.append({"role": "assistant", "content": reply})
        return {"session_id": sid, "reply": reply, "action": None, "action_data": None, "is_ivr_mode": False}

    # 2. Handle Off-Topic / Abusive Guardrail
    if is_nonsense and any(aw in user_lower for aw in ["fuck", "chutiya", "madarchod", "bhosdike", "gandu"]):
        reply = "Main RITMO hospital assistant hoon. Kripya apni sehat ya doctor ke bare mein poochein." if lang in ["hi", "hinglish"] else "I am the RITMO hospital assistant. Please let me know how I can help with your visit or symptoms."
        history.append({"role": "assistant", "content": reply})
        return {"session_id": sid, "reply": reply, "action": None, "action_data": None, "is_ivr_mode": False}

    # 2.5 Handle Post-Booking & Direct Memory Recall (so token/booking/last message is never forgotten!)
    last_ticket = sess_data.get("last_ticket")
    if isinstance(last_ticket, dict) and any(
        k in user_lower
        for k in ["my token", "token number", "which room", "room number", "which doctor", "my appointment", "did i book", "what was booked", "last booking"]
    ):
        t_num = last_ticket.get("token_number", "?")
        doc_n = last_ticket.get("doctor_name", "your doctor")
        rm_n = clean_room_label(last_ticket.get("room_number", "?"))
        p_n = last_ticket.get("patient_name", "you")
        reply = f"Your appointment token {t_num} for {p_n} is with Dr. {doc_n} in {rm_n}. Would you like your receipt or anything else?"
        return _reply_and_save(sid, history, reply)

    if any(k in user_lower for k in ["last message", "what did i say", "forget", "remember me", "repeat that", "say again"]):
        prior_msgs = [m for m in history[:-1] if m.get("role") in ("user", "assistant")]
        last_u = next((m["content"] for m in reversed(prior_msgs) if m["role"] == "user"), None)
        last_a = next((m["content"] for m in reversed(prior_msgs) if m["role"] == "assistant"), None)
        if last_ticket:
            reply = f"Earlier you asked '{last_u or 'to book'}' and I confirmed token {last_ticket.get('token_number', '?')} with Dr. {last_ticket.get('doctor_name', '?')} ({clean_room_label(last_ticket.get('room_number', '?'))})."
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
            doc_n = (last_ticket or {}).get("doctor_name", "your doctor")
            rm_n = clean_room_label((last_ticket or {}).get("room_number", "?"))
            reply = f"Your appointment token {t_num} with Dr. {doc_n} ({rm_n}) is already confirmed. Say 'receipt' to download it, ask a question, or say 'no' if you're all set."
            return _reply_and_save(sid, history, reply)

        sess_data["post_booking"] = None

    # 3. Handle Active Multi-Turn Patient Registration State Machine
    pending = sess_data.get("pending_action")

    # Rejection ("NO", "NAHI", "CANCEL") during pending booking
    if intent == "DENY" and pending:
        sess_data["pending_action"] = None
        if lang in ["hi", "hinglish"]:
            reply = "Theek hai, maine booking cancel kar di hai. Kya main kisi aur doctor ya department ke bare mein madad karoon?"
        else:
            reply = "No problem, I cancelled that booking. Let me know if you'd like to check another doctor or ask anything else."
        return _reply_and_save(sid, history, reply, backend="fast:cancel")

    # Step A: User provides name during COLLECT_NAME stage -> Reject single words & book only when >= 2 words!
    if pending and pending.get("stage") == "COLLECT_NAME":
        patient_name = _extract_name_from_text(user_message, is_explicit_name_turn=True)
        if not patient_name or len(patient_name.split()) < 2:
            retry_msg = (
                "Kripya apna poora naam (pehla aur aakhri naam dono, jaise 'Raju Verma') batayein — ek shabd ka naam maanya nahi hai."
                if lang in ["hi", "hinglish"]
                else "Please provide your full name (both first and last name, e.g. 'Raju Verma') — single words aren't accepted as a name."
            )
            return _reply_and_save(sid, history, retry_msg, backend="fast:name-retry")
        dept_id = pending.get("dept_id", "dep_gen")
        doctor_id = pending.get("doctor_id")
        priority = pending.get("priority", "STANDARD")

        t_dict = _execute_ticket_booking(
            dept_id=dept_id,
            doctor_id=doctor_id,
            patient_name=patient_name,
            patient_phone=sc_phone or "9999999999",
            patient_age=30,
            priority=priority
        )
        sess_data["pending_action"] = None
        sess_data["post_booking"] = True
        sess_data["offline_step"] = "done"
        sess_data["last_ticket_id"] = t_dict["ticket_id"]
        sess_data["last_ticket"] = t_dict

        reply = _booking_reply(t_dict, lang)
        return _reply_and_save(
            sid,
            history,
            reply,
            action="BOOK_TICKET",
            action_data={
                "ticket": t_dict,
                "token_number": t_dict["token_number"],
                "ticket_id": t_dict["ticket_id"],
                "doctor_name": t_dict["doctor_name"],
                "room_number": t_dict["room_number"],
                "department_name": t_dict["department_name"],
                "total_fee": t_dict["total_fee"]
            },
        )

    # Step B: User Confirms ("YES", "HAAN", "BOOK IT") to a proposed doctor/department
    if intent == "CONFIRM" and pending and pending.get("stage") == "AWAITING_CONFIRM":
        p_name = pending.get("patient_name") or sc_name
        if p_name and p_name.lower() not in ["", "patient", "user", "guest patient", "none"]:
            t_dict = _execute_ticket_booking(
                dept_id=pending.get("dept_id", "dep_gen"),
                doctor_id=pending.get("doctor_id"),
                patient_name=p_name,
                patient_phone=sc_phone or "9999999999",
                patient_age=30,
                priority=pending.get("priority", "STANDARD")
            )
            sess_data["pending_action"] = None
            sess_data["post_booking"] = True
            sess_data["offline_step"] = "done"
            sess_data["last_ticket_id"] = t_dict["ticket_id"]
            sess_data["last_ticket"] = t_dict

            reply = _booking_reply(t_dict, lang)
            return _reply_and_save(
                sid,
                history,
                reply,
                action="BOOK_TICKET",
                action_data={
                    "ticket": t_dict,
                    "token_number": t_dict["token_number"],
                    "ticket_id": t_dict["ticket_id"],
                    "doctor_name": t_dict["doctor_name"],
                    "room_number": t_dict["room_number"],
                    "department_name": t_dict["department_name"],
                    "total_fee": t_dict["total_fee"]
                },
            )
        else:
            pending["stage"] = "COLLECT_NAME"
            _save_session_disk(sid)
            if lang in ["hi", "hinglish"]:
                reply = "Zaroor! Appointment token ke liye kripya apna poora naam (pehla aur aakhri naam) bataein."
            else:
                reply = "Sure! Please tell me your full name (first and last name) for your appointment token."
            return _reply_and_save(sid, history, reply)

    # Step C: Direct receipt / ABHA / emergency fast-track triggers
    if any(w in user_lower for w in ["receipt", "invoice", "bill", "download pdf"]) and sess_data.get("last_ticket_id"):
        reply = "I am pulling up your digital receipt right now."
        history.append({"role": "assistant", "content": reply})
        return {
            "session_id": sid,
            "reply": reply,
            "action": "GENERATE_RECEIPT",
            "action_data": {"ticket_id": sess_data["last_ticket_id"]},
            "is_ivr_mode": False,
        }

    if any(w in user_lower for w in ["abha", "upload document", "medical report", "abha card"]):
        reply = "Please scan the ABHA QR code on screen to securely upload your health card or medical records."
        history.append({"role": "assistant", "content": reply})
        return {
            "session_id": sid,
            "reply": reply,
            "action": "UPLOAD_ABHA_DOCUMENTS",
            "action_data": {"ref_id": sid},
            "is_ivr_mode": False,
        }

    # 4. REAL HYBRID NEURAL LLM (Ollama / Cloud API / Local Qwen2.5 + Live Hospital RAG)
    departments, doctors, combos = _get_live_catalog()
    recent_tickets = []
    try:
        from app.services.queue_service import queue_service
        recent_tickets = sorted(queue_service.get_all_tickets(), key=lambda x: x.created_at, reverse=True)[:5]
    except Exception:
        pass

    matched_dept = _match_department(core_message, lang)
    if not matched_dept and classification.get("intent") == "MEDICAL":
        name_to_id = {
            "Emergency": "dep_emg", "Cardiology": "dep_card", "Orthopedics": "dep_ortho",
            "Pediatrics": "dep_ped", "Neurology": "dep_neuro", "Dermatology": "dep_derm",
            "ENT": "dep_ent", "Gastroenterology": "dep_gastro", "General Medicine": "dep_gen",
            "Pharmacy": "dep_pharm",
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
        history.append({"role": "assistant", "content": reply})
        return {"session_id": sid, "reply": reply, "action": None, "action_data": None, "is_ivr_mode": False}

    system_prompt = build_rag_system_prompt(
        user_message=core_message,
        lang=lang,
        departments=departments,
        doctors=doctors,
        combos=combos,
        recent_tickets=recent_tickets,
        screen_context=screen_context,
        matched_dept_id=matched_dept,
        pending_action=pending,
        last_ticket=sess_data.get("last_ticket"),
    )

    llm_reply, backend_used = generate_llm_reply(
        system_prompt=system_prompt,
        history=history,
        user_message=core_message,
        hf_token=hf_api_token or "",
    )

    if not llm_reply:
        print("[AI Voice] Neural LLM still warming/unavailable, using smart offline fallback")
        return _offline_flow(sid, history, core_message, screen_context)

    reply = llm_reply

    # Strip/execute any structured action tag if emitted by LLM
    action = None
    action_data = None
    clean_reply = clean_reply_text(reply)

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

        if not raw_name or len(raw_name.split()) < 2:
            sess_data["pending_action"] = {
                "action": "BOOK_TICKET",
                "stage": "COLLECT_NAME",
                "dept_id": dept_id,
                "doctor_id": doctor_id or "",
                "priority": priority,
            }
            ask_msg = (
                "Kripya appointment token ke liye apna poora naam (pehla aur aakhri naam) bataein."
                if lang in ["hi", "hinglish"]
                else "Please tell me your full name (first and last name) so I can complete your appointment booking."
            )
            return _reply_and_save(sid, history, ask_msg, backend=f"{backend_used}:need-fullname")

        t_dict = _execute_ticket_booking(
            dept_id=dept_id,
            doctor_id=doctor_id,
            patient_name=raw_name,
            patient_phone=sc_phone or "9999999999",
            patient_age=30,
            priority=priority
        )
        sess_data["last_ticket_id"] = t_dict["ticket_id"]
        sess_data["last_ticket"] = t_dict
        sess_data["post_booking"] = True
        sess_data["offline_step"] = "done"
        sess_data["pending_action"] = None
        action_data = {
            "ticket": t_dict,
            "token_number": t_dict["token_number"],
            "ticket_id": t_dict["ticket_id"],
            "doctor_name": t_dict["doctor_name"],
            "room_number": t_dict["room_number"],
            "department_name": t_dict["department_name"],
            "total_fee": t_dict["total_fee"]
        }
        prefix = clean_reply.split("[BOOK_TICKET]")[0].strip()
        clean_reply = prefix if len(prefix) >= 10 else _booking_reply(t_dict, lang)

    elif "[GENERATE_RECEIPT]" in clean_reply:
        action = "GENERATE_RECEIPT"
        parts_str = clean_reply.split("[GENERATE_RECEIPT]")[1].strip().split("\n")[0]
        parsed_args = {k: v for part in parts_str.split() if "=" in part for k, v in [part.split("=", 1)]}
        action_data = {"ticket_id": parsed_args.get("ticket_id") or sess_data.get("last_ticket_id")}
        clean_reply = clean_reply.split("[GENERATE_RECEIPT]")[0].strip() or "I am generating your digital receipt now."

    # Remember proposed doctor/department silently ONLY if clinical/booking context applies (not casual greetings!)
    is_pure_greeting = intent == "GREETING" or (
        any(g in re.findall(r"[a-zA-Z]+", user_lower) for g in ["hi", "hello", "hey", "namaste", "namaskar"])
        and len(user_lower.split()) <= 4
        and not matched_dept
    )
    if not action and not is_pure_greeting:
        dept_from_reply = _match_department(clean_reply, lang) or matched_dept
        if dept_from_reply or any(w in clean_reply.lower() for w in ["dr.", "book", "appointment", "token"]):
            final_dept = dept_from_reply or "dep_gen"
            doc = _get_best_doctor(final_dept)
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
        is_ivr_mode=False,
        backend=backend_used,
    )


# ---- Offline session state ----
_offline_state: Dict[str, dict] = {}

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
        _offline_state[sid] = {"step": "greeting", "dept_id": None, "doctor": None, "lang": lang}
        return {
            "session_id": sid,
            "reply": "Returned to main menu. How can I help you today?",
            "action": "GO_BACK",
            "action_data": None
        }

    # Handle ABHA & Medical Document Upload Intent
    abha_words = ["abha", "document", "upload", "record", "report", "abha card", "card"]
    if any(aw in lower for aw in abha_words):
        return {
            "session_id": sid,
            "reply": "Please scan the QR code to upload your ABHA card or medical documents. It will auto-fill your details instantly.",
            "action": "UPLOAD_ABHA_DOCUMENTS",
            "action_data": {"ref_id": sid}
        }

    # Run medical classifier on every input for smart routing
    classification = medical_classify(user_message)
    intent = classification.get("intent", "QUERY")
    class_dept_name = classification.get("department", "General Medicine")
    
    # Map department string to ID (e.g. "Emergency" -> "dep_emg")
    dept_id = None
    if intent == "MEDICAL" or intent == "CONFIRM":
        # Rough mapping from classifier to internal ID
        name_to_id = {
            "Emergency": "dep_emg", "Cardiology": "dep_card", "Orthopedics": "dep_ortho",
            "Pediatrics": "dep_ped", "Neurology": "dep_neuro", "Dermatology": "dep_derm",
            "ENT": "dep_ent", "Gastroenterology": "dep_gastro", "General Medicine": "dep_gen",
            "Pharmacy": "dep_pharm" # Assuming Pharmacy might be there
        }
        dept_id = name_to_id.get(class_dept_name) or _match_department(user_message, lang)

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
            reply = f"Hi! Your token {last_t.get('token_number', '?')} with Dr. {last_t.get('doctor_name', '?')} is confirmed. How else can I assist?"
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
            if p_name and p_name.lower() not in ["", "patient", "guest patient", "none"]:
                dept_id = state.get("dept_id") or "dep_gen"
                doctor = state.get("doctor")
                doc_id = doctor.get("id", "") if doctor else ""
                priority = "EMERGENCY" if dept_id == "dep_emg" else "STANDARD"

                t_dict = _execute_ticket_booking(
                    dept_id=dept_id,
                    doctor_id=doc_id,
                    patient_name=p_name,
                    patient_phone="9999999999",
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
            dept_id = state.get("dept_id") or "dep_gen"
            doctor = state.get("doctor")
            doc_id = doctor.get("id", "") if doctor else ""
            priority = "EMERGENCY" if dept_id == "dep_emg" else "STANDARD"

            t_dict = _execute_ticket_booking(
                dept_id=dept_id,
                doctor_id=doc_id,
                patient_name=patient_name,
                patient_phone="9999999999",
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
                    f"Your token {last_t.get('token_number', '?')} with Dr. {last_t.get('doctor_name', '?')} "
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
            reply = f"Token {last_t.get('token_number', '?')} is confirmed with Dr. {last_t.get('doctor_name', '?')}. How else can I assist?"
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
        is_ivr_mode=True,
        backend="offline:rule-fallback",
    )
