"""
rekov/app/services/ai_voice/intake_flow.py
==========================================
Scripted-first, non-breaking patient registration & clinical triage pipeline:
  1. Random warm scripted greetings (zero eager Qwen loading)
  2. Collect patient Name -> Confirm Yes/No -> Correction loop if No
  3. Collect 10-digit Phone number (for WhatsApp & receipt)
  4. Ask health Problem -> Multi-tier Clinical Classifier -> Categorize & Confirm (Yes / No / Ask Qwen)
     - On-demand Qwen solution engine with guaranteed fallback so the loop never breaks
  5. Offer Document Upload via scannable QR (/mobile-form/upload?session=...)
  6. Show Doctor roster properly grouped (Available / Busy / Others) -> Choose & "Are you sure?" confirm
  7. Present Registration Number (e.g. #2332) + Bill & Amount -> Confirm Registration?
  8. Issue real Ticket + Scannable Receipt QR + WhatsApp delivery via `whatsapp_manager`
"""

from __future__ import annotations

import datetime
import difflib
import os
import random
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.core.database import MobileSession, SessionLocal, TicketModel
from app.services.ai_voice.llm_brain import (
    build_rag_system_prompt,
    clean_reply_text,
    clean_room_label,
    generate_llm_reply,
)
from app.services.ai_voice.medical_classifier import (
    CONFIRM_WORDS,
    DENY_WORDS,
    GREET_WORDS,
    classify as medical_classify,
)
from app.services.whatsapp_manager import (
    get_session_uploaded_documents,
    send_registration_package_whatsapp,
)

GREETINGS_EN: List[str] = [
    "Hello and welcome to MediVERSE Hospital! Let's get you checked in quickly. May I know your full name?",
    "Hi there! Glad to help you at MediVERSE today. To start your registration, what is your name?",
    "Good day! Welcome to the MediVERSE Care Desk. Please tell me your full name so we can begin.",
    "Namaste and welcome to MediVERSE! I can guide you straight to the right doctor. What name should I put on your pass?",
    "Hey! Welcome to MediVERSE Hospital. Before we check symptoms and doctors, could you tell me your full name?",
    "Warm welcome to MediVERSE! Let's get your visit set up step by step. First, what is your name?",
    "Hello! Ready whenever you are. Tell me your full name so I can start your patient file.",
    "Welcome to MediVERSE Medical Center! To open your registration, please share your good name.",
    "Hi! I am your MediVERSE registration assistant. Let's keep things quick — what is your full name?",
    "Greetings from MediVERSE! I'll help you classify your concern and book a doctor. May I have your name first?",
    "Hello! Step one of check-in takes just a moment. Please tell or type your full name.",
    "Welcome aboard at MediVERSE! Tell me your full name first, and we'll get you taken care of right away.",
    "Hi and welcome! Let's create your consultation pass. What is your full name?",
    "Good to see you at MediVERSE! Who am I assisting today? Please share your full name.",
]

GREETINGS_HI: List[str] = [
    "Namaste! MediVERSE Hospital mein aapka swagat hai. Shuru karne ke liye kripya apna poora naam bataiye.",
    "Hello ji! MediVERSE mein aapka swagat hai. Registration shuru karne ke liye apna naam batayein.",
    "Swagat hai! Main aapke doctor booking aur madad ke liye taiyar hoon. Sabse pehle apna poora naam bataiye.",
    "Namaskar! MediVERSE Care Desk par aapka swagat hai. Kripya apna naam batayein.",
    "Hi! Aapki registration jaldi shuru karte hain. Kripya apna poora naam boliye ya type kijiye.",
    "MediVERSE Hospital mein khushamdeed! Pehle apna poora naam batayein, phir hum aage badhenge.",
]

_EXTRA_GREET_WORDS = {
    "there", "assistant", "mediverse", "ritmo", "hospital", "sir", "madam",
    "ji", "bro", "good", "day", "to", "you", "hlo", "helo", "namaste",
}

_NAME_STRIP_PREFIX = re.compile(
    r"^(?:no+\s*,?\s*|nahi+\s*,?\s*|wrong\s*,?\s*|incorrect\s*,?\s*|actually\s*,?\s*|"
    r"sorry\s*,?\s*|hi+\s*,?\s*|hello+\s*,?\s*|hey+\s*,?\s*|namaste\s*,?\s*|"
    r"then\s+|or\s+|take\s+|use\s+|put\s+|so\s+|well\s+|ok(?:ay)?\s+|"
    r"mera\s+naam\s+|my\s+name\s+is\s+|i\s+am\s+|i'm\s+|myself\s+|this\s+is\s+|"
    r"call\s+me\s+|change\s+(?:it\s+)?to\s+|correct\s+(?:it\s+)?to\s+|it\s+is\s+|its\s+|it's\s+|is\s+)+",
    re.IGNORECASE,
)

_NAME_STRIP_SUFFIX = re.compile(
    r"(?:\s+(?:hai|h|ji|sir|madam|please|pls|ok|okay|then|or|is|only|now|my\s+name|is\s+my\s+name))+$",
    re.IGNORECASE,
)

_NON_NAME_WORDS = (
    CONFIRM_WORDS
    | DENY_WORDS
    | GREET_WORDS
    | {
        "name", "naam", "guest", "patient", "user", "unknown", "none", "skip",
        "start", "chat", "restart", "reset", "new", "registration", "help", "desk",
        "correct", "wrong", "change", "edit", "phone", "number", "doctor",
        "the", "a", "an", "you", "know", "read", "what", "huh", "like", "well",
        "this", "that", "there", "here", "uh", "um", "umm", "uhh", "er", "ah",
        "oh", "hm", "hmm", "just", "really", "actually", "basically", "something",
        "anything", "nothing", "stop", "someone", "anyone", "wait", "random", "say",
        "said", "phrase", "repeat", "continue", "hello", "open",
        # Conversational filler/connector words so non-name speech is never taken as a name
        "then", "or", "is", "was", "am", "are", "be", "been", "being", "my",
        "called", "take", "put", "use", "only", "so", "and", "but", "if", "as",
        "for", "of", "to", "in", "on", "at", "with", "let", "see", "mean", "meant",
        "it", "its", "it's", "bol", "raha", "rahi", "bata", "likho", "mera",
        "hai", "hoon", "not", "sir", "madam", "ji", "bhai", "yaar", "bro",
        "though", "although", "because", "cause", "cuz", "can", "could", "would",
        "should", "might", "may", "must", "will", "shall", "your", "yours", "youre",
        "you're", "moved", "move", "me", "we", "our", "us", "they", "them", "their",
        "he", "she", "him", "her", "his", "did", "does", "do", "doing", "done",
        "have", "has", "had", "having", "going", "gonna", "wanna", "gotta", "go",
        "come", "came", "make", "made", "want", "need", "think", "thought", "said",
        "about", "from", "into", "over", "under", "again", "after", "before", "while",
        "very", "much", "more", "some", "many", "every", "other", "another",
        "maybe", "perhaps", "probably", "sorry", "pardon", "excuse", "one", "two",
    }
)

_QWEN_FIRST_AID_FALLBACK: Dict[str, str] = {
    "dep_emg": "Please seek immediate emergency care right away — stay calm, avoid exertion, keep airways clear, and ask nearby staff for urgent triage.",
    "dep_card": "Rest upright, loosen tight clothing, avoid physical exertion, and monitor breathing. If chest pain spreads to arm/jaw or causes sweating, treat as urgent emergency.",
    "dep_pulm": "Sit upright slowly, take steady breaths, keep away from smoke/dust, and stay hydrated. Seek urgent help if lips turn bluish or breathing worsens.",
    "dep_neuro": "Sit or lie down safely in a quiet, dimly lit space and hydrate well. Sudden weakness, slurred speech, or severe spinning requires urgent care.",
    "dep_ortho": "Immobilize and rest the affected limb/joint, apply a cold pack wrapped in cloth for 15 minutes, and avoid putting weight on it before X-ray/doctor review.",
    "dep_gastro": "Take small sips of ORS/water, stick to bland light food (rice, curd, toast), and avoid spicy, oily, or caffeinated items until examined.",
    "dep_ophta": "Avoid rubbing your eyes, rinse gently with clean water if irritated, remove contact lenses, and reduce bright screen glare until examination.",
    "dep_ent": "Gargle with warm salt water, stay hydrated with warm liquids, avoid cold drinks, and inhale mild steam for nasal or sinus congestion.",
    "dep_derm": "Keep the area clean and dry, avoid scratching or unprescribed steroid creams, and wear loose breathable cotton clothing.",
    "dep_gyn": "Rest comfortably, keep hydrated, track symptom timing/cycle details, and avoid self-medicating without specialist confirmation.",
    "dep_ped": "Keep the child hydrated with small frequent sips, monitor temperature every 2 hours, use light clothing, and seek immediate care if lethargic or refusing fluids.",
    "dep_uro": "Drink plenty of clean water to flush the urinary tract (unless fluid-restricted) and note any fever, back pain, or burning during urination.",
    "dep_onc": "Keep prior biopsy/scan reports handy so our specialist can review your exact history promptly.",
    "dep_psych": "Find a calm quiet spot, practice slow 4-second breathing, and know you are in safe hands — our specialist will speak with you confidentially.",
    "dep_pharm": "Keep your prescription slip or medicine strips ready for rapid verification at Express Pharmacy.",
    "dep_gen": "Stay hydrated with water or ORS, take adequate rest, monitor your temperature, and avoid taking antibiotics without a doctor's prescription.",
}


def get_random_greeting(lang: str = "en") -> str:
    """Return a varied scripted greeting asking the user for their name (never loads Qwen)."""
    pool = GREETINGS_HI if lang in ("hi", "hinglish") else GREETINGS_EN
    return random.choice(pool)


def _norm_tokens(text: str) -> List[str]:
    return re.findall(r"[a-z0-9\u0900-\u097F']+", (text or "").lower())


def _is_pure_greeting(text: str) -> bool:
    tokens = [t for t in _norm_tokens(text) if not t.isdigit()]
    if not tokens or len(tokens) > 5:
        return False
    return all(t in (GREET_WORDS | _EXTRA_GREET_WORDS) for t in tokens)


def _is_yes(text: str, cls: Optional[dict] = None) -> bool:
    tokens = _norm_tokens(text)
    if not tokens:
        return False
    # Denial overrides if first word or clear negative phrasing appears
    if tokens[0] in DENY_WORDS:
        return False
    if len(tokens) <= 6 and any(t in DENY_WORDS for t in tokens):
        return False
    if cls and cls.get("intent") == "CONFIRM":
        return True
    if tokens[0] in CONFIRM_WORDS:
        return True
    return len(tokens) <= 6 and any(t in CONFIRM_WORDS for t in tokens)


def _is_no(text: str, cls: Optional[dict] = None) -> bool:
    tokens = _norm_tokens(text)
    if not tokens:
        return False
    if tokens[0] in DENY_WORDS:
        return True
    if cls and cls.get("intent") == "DENY":
        return True
    return len(tokens) <= 6 and any(t in DENY_WORDS for t in tokens)


def _wants_qwen(text: str) -> bool:
    lower = (text or "").lower().strip()
    cues = (
        "qwen", "ask ai", "ask qwen", "ai advice", "solution", "remedy",
        "first aid", "home care", "what should i do", "medicine", "tablet",
        "explain", "kya karu", "upay", "ilaj", "samjhao", "batao", "bataye",
        "recommend", "suggest", "precaution", "serious", "dangerous",
    )
    if any(c in lower for c in cues):
        return True
    return lower.endswith("?") and len(lower) >= 6


def _wants_restart(text: str) -> bool:
    lower = (text or "").lower().strip()
    return any(p in lower for p in (
        "start over", "restart", "reset chat", "new registration",
        "new patient", "book another", "fresh booking",
    ))


def _wants_full_doctor_list(text: str) -> bool:
    lower = (text or "").lower().strip()
    return any(p in lower for p in (
        "all doctor", "all doctors", "show all", "full list", "show list",
        "other doctor", "other doctors", "others", "busy", "available",
        "list", "sabhi doctor", "sab doctor",
    ))


def _clean_candidate_name(text: str) -> str:
    """Extract a clean name during name-collection turns without accidentally eating 'yes'/'no'/digits."""
    raw = (text or "").strip()
    if not raw:
        return ""

    # Strip up to two stacked conversational prefixes ("no, my name is Rahul")
    cleaned = raw
    for _ in range(3):
        updated = _NAME_STRIP_PREFIX.sub("", cleaned).strip(" ,.-")
        if updated == cleaned:
            break
        cleaned = updated

    cleaned = _NAME_STRIP_SUFFIX.sub("", cleaned).strip(" ,.-")
    # Remove embedded symptom clause if user gave name + symptom in one sentence
    symptom_split = re.split(r"\b(?:and\s+i\s+have|i\s+have|having|suffering|with\s+fever|aur\s+mujhe)\b", cleaned, maxsplit=1, flags=re.IGNORECASE)
    if symptom_split and symptom_split[0].strip():
        cleaned = symptom_split[0].strip(" ,.-")

    digits_only = re.sub(r"\D", "", cleaned)
    if len(digits_only) >= 5:
        return ""

    words = [w for w in re.split(r"\s+", cleaned) if w]
    filtered: List[str] = []
    for w in words:
        is_dotted_initial = bool(re.fullmatch(r"[A-Za-z]\.", w))
        w_clean = w if is_dotted_initial else re.sub(r"[^a-zA-Z\u0900-\u097F.\-']", "", w).strip(".-")
        if not w_clean:
            continue
        if not is_dotted_initial and w_clean.lower() in _NON_NAME_WORDS:
            continue
        filtered.append(w_clean)

    # Reject single-word inputs and require at least two real name words (first + last name)
    if len(filtered) < 2 or not any(len(w.replace(".", "")) >= 2 for w in filtered):
        return ""

    # Support full names with surnames and multi-word names (e.g. 'Aron Smith', 'Aron Kumar Verma Gill')
    joined = " ".join(filtered[:5]).strip()
    if len(joined) < 4:
        return ""
    if any("\u0900" <= c <= "\u097F" for c in joined):
        return joined
    return " ".join(tok if tok.endswith(".") else tok.title() for tok in joined.split())


def _extract_phone_number(text: str) -> Tuple[str, int]:
    """Extract digits from typed numerals or spoken English/Hindi number words."""
    digits = re.sub(r"\D", "", text or "")
    if len(digits) >= 10:
        last10 = digits[-10:]
        return last10, len(digits)

    word_map = {
        "zero": "0", "oh": "0", "o": "0", "shunya": "0", "sunya": "0",
        "one": "1", "ek": "1", "two": "2", "do": "2",
        "three": "3", "teen": "3", "four": "4", "char": "4", "chaar": "4",
        "five": "5", "paanch": "5", "panch": "5", "six": "6", "chhah": "6", "che": "6",
        "seven": "7", "saat": "7", "sat": "7", "eight": "8", "aath": "8", "ath": "8",
        "nine": "9", "nau": "9",
    }
    buf: List[str] = []
    for tok in re.split(r"[\s,\-]+", (text or "").lower()):
        if not tok:
            continue
        if tok in word_map:
            buf.append(word_map[tok])
        else:
            d = re.sub(r"\D", "", tok)
            if d:
                buf.append(d)

    combined = "".join(buf)
    if len(combined) >= 10:
        return combined[-10:], len(combined)
    best = combined if len(combined) > len(digits) else digits
    return best, len(best)


def _format_fee(val: Any) -> str:
    try:
        num = float(val or 0.0)
        return str(int(num)) if abs(num - int(num)) < 0.01 else f"{num:.2f}"
    except Exception:
        return "35"


def _active_doctor_queue_counts() -> Dict[str, int]:
    """Count currently active queue tickets per doctor_id in SQLite."""
    counts: Dict[str, int] = {}
    db = SessionLocal()
    try:
        rows = (
            db.query(TicketModel.doctor_id)
            .filter(TicketModel.status.in_(["WAITING", "IN_CONSULTATION", "NOW_CALLING"]))
            .all()
        )
        for (doc_id,) in rows:
            if doc_id:
                counts[doc_id] = counts.get(doc_id, 0) + 1
    except Exception:
        pass
    finally:
        try:
            db.close()
        except Exception:
            pass
    return counts


def build_doctor_roster(
    depts: List[dict],
    docs: List[dict],
    focus_dept_id: Optional[str] = None,
    show_all: bool = False,
) -> Dict[str, Any]:
    """
    Group live hospital doctors properly into:
      - available (on-duty, queue < 3 and wait <= 12m)
      - busy (on-duty, queue >= 3 or wait > 12m)
      - unavailable (off-duty / currently unavailable)
    """
    dept_lookup = {d.get("id"): d.get("name", d.get("id")) for d in depts}
    q_counts = _active_doctor_queue_counts()

    candidates = list(docs)
    if focus_dept_id and not show_all:
        dept_docs = [d for d in docs if d.get("department_id") == focus_dept_id]
        if dept_docs:
            candidates = dept_docs

    available: List[dict] = []
    busy: List[dict] = []
    unavailable: List[dict] = []

    for raw in candidates:
        is_avail = str(raw.get("is_available", True)).lower() in ("true", "1", "yes")
        wait_mins = int(float(raw.get("estimated_wait_minutes") or 10))
        q_len = q_counts.get(str(raw.get("id")), 0)
        eff_wait = wait_mins + (q_len * 5)
        entry = {
            "id": str(raw.get("id")),
            "name": str(raw.get("name", "Specialist")),
            "department_id": str(raw.get("department_id", "dep_gen")),
            "department_name": dept_lookup.get(raw.get("department_id"), str(raw.get("department_id", "General Medicine"))),
            "specialty": str(raw.get("specialty", "Medical Specialist")),
            "room_number": clean_room_label(raw.get("room_number")),
            "fee": float(raw.get("consultation_fee") or 35.0),
            "fee_display": _format_fee(raw.get("consultation_fee") or 35.0),
            "wait_minutes": eff_wait,
            "active_queue": q_len,
            "rating": float(raw.get("rating") or 4.8),
            "shift": str(raw.get("shift_schedule") or ""),
            "is_available": is_avail,
        }
        if not is_avail:
            entry["availability_status"] = "UNAVAILABLE"
            unavailable.append(entry)
        elif q_len >= 3 or wait_mins > 12:
            entry["availability_status"] = "BUSY"
            busy.append(entry)
        else:
            entry["availability_status"] = "AVAILABLE"
            available.append(entry)

    # Prioritize matching specialty first, then best wait/rating
    available.sort(key=lambda x: (0 if focus_dept_id and x["department_id"] == focus_dept_id else 1, x["wait_minutes"], -x["rating"]))
    busy.sort(key=lambda x: (0 if focus_dept_id and x["department_id"] == focus_dept_id else 1, x["wait_minutes"], -x["rating"]))
    unavailable.sort(key=lambda x: (0 if focus_dept_id and x["department_id"] == focus_dept_id else 1, x["name"]))

    ordered = available + busy + unavailable
    for idx, doc in enumerate(ordered, start=1):
        doc["option_index"] = idx

    return {
        "available": available,
        "busy": busy,
        "unavailable": unavailable,
        "all_listed": ordered,
        "showing_all": show_all,
        "department_id": focus_dept_id or "dep_gen",
        "department": dept_lookup.get(focus_dept_id, "General Medicine") if focus_dept_id else "All Departments",
    }


def _format_roster_reply(roster: Dict[str, Any], header_note: str = "") -> str:
    lines: List[str] = []
    if header_note:
        lines.append(header_note)
    scope = "All Hospital Departments" if roster.get("showing_all") else roster.get("department", "Selected Department")
    lines.append(f"Doctors in {scope}:")

    if roster["available"]:
        lines.append("\n[AVAILABLE NOW]")
        for d in roster["available"][:8]:
            lines.append(
                f"{d['option_index']}. {d['name']} ({d['specialty']}) - {d['room_number']} | Wait: ~{d['wait_minutes']}m | Fee: Rs. {d['fee_display']}"
            )
    else:
        lines.append("\n[AVAILABLE NOW] None free immediately in this filter.")

    if roster["busy"]:
        lines.append("\n[BUSY (Active Queue)]")
        for d in roster["busy"][:8]:
            lines.append(
                f"{d['option_index']}. {d['name']} ({d['specialty']}) - {d['room_number']} | Queue: {d['active_queue']}, Wait: ~{d['wait_minutes']}m | Fee: Rs. {d['fee_display']}"
            )

    if roster["unavailable"]:
        lines.append("\n[OTHERS / OFF-DUTY]")
        for d in roster["unavailable"][:6]:
            lines.append(
                f"{d['option_index']}. {d['name']} ({d['department_name']}) - Off-Duty ({d['shift'] or 'Unavailable'})"
            )

    lines.append(
        "\nReply with the doctor's number (e.g. '1') or name to select, or say 'Show All Doctors' to view every department."
    )
    return "\n".join(lines)


def _match_doctor_selection(text: str, roster: Dict[str, Any]) -> Optional[dict]:
    listed = roster.get("all_listed") or []
    if not listed:
        return None

    clean = (text or "").strip()
    lower = clean.lower()

    # 1. Exact option number ("1", "2", "doctor 2", "option 1", "number 3")
    m_num = re.match(r"^(?:doctor|dr|option|number|no\.?|choose|pick|select)?\s*#?\s*(\d{1,2})\s*$", lower)
    if m_num:
        idx = int(m_num.group(1))
        for d in listed:
            if d["option_index"] == idx:
                return d

    # 2. Substring match on full or last/first name
    stripped = re.sub(r"\b(?:dr\.?|doctor|choose|select|pick|want|book|with)\b", "", lower).strip()
    if stripped and len(stripped) >= 3:
        for d in listed:
            d_name_clean = re.sub(r"^dr\.?\s*", "", d["name"].lower()).strip()
            if stripped in d_name_clean or d_name_clean in stripped:
                return d

        # 3. Fuzzy close match across doctor names (handles voice STT imperfections)
        name_map = {re.sub(r"^dr\.?\s*", "", d["name"].lower()).strip(): d for d in listed}
        best = difflib.get_close_matches(stripped, list(name_map.keys()), n=1, cutoff=0.62)
        if best:
            return name_map[best[0]]

        # Token-level last-name / first-name fuzzy rescue
        user_words = [w for w in stripped.split() if len(w) >= 3]
        for uw in user_words:
            for nm_key, doc_obj in name_map.items():
                for part in nm_key.split():
                    if len(part) >= 4 and difflib.SequenceMatcher(None, uw, part).ratio() >= 0.78:
                        return doc_obj

    return None


def _invoke_qwen_solution(
    *,
    problem_text: str,
    user_query: str,
    dept_id: str,
    department: str,
    patient_name: str,
    depts: List[dict],
    docs: List[dict],
    history: List[dict],
    lang: str,
    hf_api_token: str = "",
) -> Tuple[str, str]:
    """
    Lazy on-demand Qwen invocation for clinical guidance/solutions during problem triage.
    Guarantees a non-breaking structured response even if external/local Qwen is unavailable.
    """
    top_doc = next(
        (d for d in docs if d.get("department_id") == dept_id and str(d.get("is_available", True)).lower() in ("true", "1", "yes")),
        None,
    )
    doc_hint = f" Top {department} specialist: {top_doc.get('name')} ({clean_room_label(top_doc.get('room_number'))})." if top_doc else ""
    clinical_instruction = (
        f"You are Qwen at MediVERSE Hospital. Reply in 2 short plain sentences (safe immediate self-care & red flags to watch) "
        f"for {department} ({problem_text or user_query}).{doc_hint} Match language ({lang}). Never ask for name or phone."
    )
    qwen_question = (
        f"Patient {patient_name or 'user'} reports '{problem_text}'. "
        f"Question: '{user_query}'. Give practical clinical guidance."
    )

    llm_raw, llm_backend = None, "clinical_fallback"
    try:
        llm_raw, llm_backend = generate_llm_reply(
            clinical_instruction,
            history[-2:],
            qwen_question,
            hf_token=hf_api_token or os.getenv("HF_API_TOKEN", ""),
            max_new_tokens=64,
            max_history=1,
        )
    except Exception:
        llm_raw, llm_backend = None, "clinical_fallback"
    cleaned = clean_reply_text(llm_raw or "", finish_sentence=True) if llm_raw else ""
    if cleaned and cleaned[-1] not in ".!?":
        last_dot = max(cleaned.rfind("."), cleaned.rfind("!"), cleaned.rfind("?"))
        if last_dot >= 24:
            cleaned = cleaned[: last_dot + 1].strip()

    if cleaned and len(cleaned) >= 18:
        solution_text = cleaned
        used_backend = llm_backend
    else:
        advice = _QWEN_FIRST_AID_FALLBACK.get(dept_id, _QWEN_FIRST_AID_FALLBACK["dep_gen"])
        solution_text = (
            f"For your reported concern ({problem_text}) under {department}: {advice} "
            f"Confirming this department will connect you directly with a {department} specialist."
        )
        used_backend = f"{llm_backend}+clinical_fallback"

    footer = (
        f"\n\n---\nReady to continue? Say **Yes** to confirm **{department}** and proceed to document upload, "
        f"**No** to change your symptoms/category, or ask Qwen another question."
    )
    return solution_text + footer, used_backend


def _generate_reg_number() -> str:
    """Generate a unique 4-digit registration reference number checked against SQLite."""
    used: set[str] = set()
    db = SessionLocal()
    try:
        rows = db.query(TicketModel.promotion_note).filter(TicketModel.promotion_note.isnot(None)).all()
        for (note,) in rows:
            if note and "REG#" in str(note):
                used.add(str(note).split("REG#", 1)[1].strip()[:4])
    except Exception:
        pass
    finally:
        try:
            db.close()
        except Exception:
            pass

    for _ in range(30):
        cand = str(random.randint(1000, 9999))
        if cand not in used:
            return cand
    return str(random.randint(1000, 9999))


def _ensure_mobile_session_row(
    sid: str,
    patient_name: Optional[str] = None,
    patient_phone: Optional[str] = None,
    dept_id: Optional[str] = None,
) -> None:
    """Ensure a real SQLite MobileSession row backs the document-upload QR immediately."""
    db = SessionLocal()
    try:
        ms = db.query(MobileSession).filter(MobileSession.session_id == sid).first()
        now = datetime.datetime.utcnow()
        if not ms:
            ms = MobileSession(
                session_id=sid,
                status="SUBMITTED" if patient_name else "PENDING",
                patient_name=patient_name,
                patient_phone=patient_phone,
                department_id=dept_id,
                created_at=now,
                expires_at=now + datetime.timedelta(hours=2),
            )
            db.add(ms)
        else:
            if patient_name:
                ms.patient_name = patient_name
            if patient_phone:
                ms.patient_phone = patient_phone
            if dept_id:
                ms.department_id = dept_id
            ms.expires_at = now + datetime.timedelta(hours=2)
        db.commit()
    except Exception:
        pass
    finally:
        try:
            db.close()
        except Exception:
            pass


def handle_guided_intake(
    *,
    sid: str,
    sess_data: dict,
    history: List[dict],
    user_message: str,
    depts: List[dict],
    docs: List[dict],
    screen_context: Optional[dict],
    hf_api_token: str,
    book_ticket_cb: Callable[..., dict],
    reply_and_save_cb: Callable[..., dict],
) -> Optional[dict]:
    """
    Execute the scripted patient intake state machine.
    Returns a response dict when handled by intake flow, keeping the conversation loop intact.
    """
    intake: dict = sess_data.setdefault("intake", {})
    stage: str = intake.get("stage") or "START"
    text = (user_message or "").strip()
    lower = text.lower()
    cls = medical_classify(text)
    lang = cls.get("lang") or "en"

    # Restart / New Registration trigger anytime
    if _wants_restart(text):
        sess_data["intake"] = {"stage": "ASK_NAME"}
        greet = get_random_greeting(lang)
        return reply_and_save_cb(
            sid, history, greet,
            backend="scripted:greeting-restart",
            intake_stage="ASK_NAME",
        )

    # Post-booking memory recall & graceful new greeting after COMPLETED
    if stage == "COMPLETED":
        if _is_pure_greeting(text):
            sess_data["intake"] = {"stage": "ASK_NAME"}
            greet = get_random_greeting(lang)
            return reply_and_save_cb(
                sid, history, greet,
                backend="scripted:greeting",
                intake_stage="ASK_NAME",
            )
        # Recall previously booked ticket/number details without losing history
        booked = sess_data.get("booked_tickets") or []
        if booked and any(w in lower for w in ("number", "token", "room", "bill", "amount", "receipt", "doctor", "qr", "whatsapp")):
            last = booked[-1]
            reg_no = last.get("reg_number") or intake.get("reg_number") or "N/A"
            fee_disp = _format_fee(last.get("total_fee"))
            return reply_and_save_cb(
                sid,
                history,
                f"Your registration number is {reg_no} (Token {last.get('token_number')}) with "
                f"{last.get('doctor_name')} in {last.get('department_name')} ({clean_room_label(last.get('room_number'))}). "
                f"Total bill amount: Rs. {fee_disp}. Say 'new registration' anytime to start another check-in.",
                action="BOOK_TICKET",
                action_data=last,
                backend="scripted:memory-recall",
                intake_stage="COMPLETED",
            )
        # Allow answering medical questions with Qwen after booking too
        if _wants_qwen(text) or cls.get("intent") == "MEDICAL":
            last = booked[-1] if booked else {}
            dept_id = cls.get("dept_id") or last.get("department_id") or "dep_gen"
            dept_name = cls.get("department") or last.get("department_name") or "General Medicine"
            sol, backend_tag = _invoke_qwen_solution(
                problem_text=intake.get("problem_text") or text,
                user_query=text,
                dept_id=dept_id,
                department=dept_name,
                patient_name=intake.get("patient_name") or "Patient",
                depts=depts,
                docs=docs,
                history=history,
                lang=lang,
                hf_api_token=hf_api_token,
            )
            return reply_and_save_cb(sid, history, sol, backend=backend_tag, intake_stage="COMPLETED")

        sess_data["intake"] = {"stage": "ASK_NAME"}
        greet = get_random_greeting(lang)
        return reply_and_save_cb(sid, history, greet, backend="scripted:greeting", intake_stage="ASK_NAME")

    # 1. START / GREETING
    if stage == "START":
        if _is_pure_greeting(text):
            intake["stage"] = "ASK_NAME"
            greet = get_random_greeting(lang)
            return reply_and_save_cb(
                sid, history, greet,
                backend="scripted:greeting",
                intake_stage="ASK_NAME",
            )
        # If user immediately gave their name on turn 1 ("My name is Rahul") or started with symptoms:
        cand = _clean_candidate_name(text) if any(k in lower for k in ("my name is", "mera naam", "i am ", "i'm ", "myself ")) or cls.get("intent") != "MEDICAL" else ""
        if cand and not cls.get("matched_terms") and cls.get("intent") not in ("MEDICAL", "QUERY"):
            intake["patient_name"] = cand
            intake["stage"] = "CONFIRM_NAME"
            return reply_and_save_cb(
                sid, history,
                f"I noted your name as **{cand}**. Is that right? Please say **Yes** or **No**.",
                backend="scripted:confirm-name",
                intake_stage="CONFIRM_NAME",
            )
        # If user opened straight with a medical problem/question, greet warmly first and ask name (keep strict order!)
        if cls.get("matched_terms"):
            intake["prefill_problem"] = text
        intake["stage"] = "ASK_NAME"
        greet = get_random_greeting(lang)
        return reply_and_save_cb(
            sid, history, greet,
            backend="scripted:greeting",
            intake_stage="ASK_NAME",
        )

    # 2A. ASK_NAME
    if stage == "ASK_NAME":
        if _is_pure_greeting(text):
            greet = get_random_greeting(lang)
            return reply_and_save_cb(
                sid, history, greet,
                backend="scripted:greeting",
                intake_stage="ASK_NAME",
            )
        if cls.get("intent") == "MEDICAL" and cls.get("matched_terms"):
            intake["prefill_problem"] = text
            dept_label = cls.get("department") or "specialist care"
            return reply_and_save_cb(
                sid, history,
                f"I noted that you need help with {dept_label}. Before I recommend a doctor, may I have your full name?",
                backend="scripted:ask-name-after-symptom",
                intake_stage="ASK_NAME",
            )
        cand = _clean_candidate_name(text)
        if not cand:
            single_words = [
                w for w in re.split(r"\s+", (text or "").strip())
                if re.sub(r"[^a-zA-Z\u0900-\u097F]", "", w)
            ]
            if len(single_words) == 1:
                return reply_and_save_cb(
                    sid, history,
                    "Please say or type your **full name** (both first and last name, e.g. 'Raju Verma') — single words aren't accepted as a name.",
                    backend="scripted:ask-name-retry",
                    intake_stage="ASK_NAME",
                )
            return reply_and_save_cb(
                sid, history,
                "Please tell me your full name (first and last name, e.g. 'Raju Kashyap') so I can start your registration.",
                backend="scripted:ask-name-retry",
                intake_stage="ASK_NAME",
            )
        intake["patient_name"] = cand
        intake["stage"] = "CONFIRM_NAME"
        return reply_and_save_cb(
            sid, history,
            f"I heard your name as **{cand}**. Is that correct? Please say **Yes** or **No**.",
            backend="scripted:confirm-name",
            intake_stage="CONFIRM_NAME",
        )

    # 2B. CONFIRM_NAME (Yes/No + Correction Loop)
    if stage == "CONFIRM_NAME":
        if _is_yes(text, cls):
            intake["stage"] = "ASK_PHONE"
            name = intake.get("patient_name", "there")
            return reply_and_save_cb(
                sid, history,
                f"Great, confirmed as **{name}**! Now, what is your 10-digit mobile phone number (for your receipt QR & WhatsApp updates)?",
                backend="scripted:ask-phone",
                intake_stage="ASK_PHONE",
            )
        if _is_no(text, cls):
            # Did user already speak/type the corrected name inline (e.g. "No, my name is Priya Sharma")?
            corrected = _clean_candidate_name(text)
            if corrected and corrected.lower() != (intake.get("patient_name") or "").lower():
                intake["patient_name"] = corrected
                intake["stage"] = "CONFIRM_NAME"
                return reply_and_save_cb(
                    sid, history,
                    f"Updated your name to **{corrected}**. Is that right now? Please say **Yes** or **No**.",
                    backend="scripted:confirm-name-corrected",
                    intake_stage="CONFIRM_NAME",
                )
            intake["stage"] = "ASK_NAME"
            return reply_and_save_cb(
                sid, history,
                "No problem! Let's fix that — please tell me or type your correct full name.",
                backend="scripted:correct-name",
                intake_stage="ASK_NAME",
            )
        # If user typed a brand new name directly while on confirm turn, treat as correction & re-confirm
        alt_name = _clean_candidate_name(text)
        if alt_name and alt_name.lower() != (intake.get("patient_name") or "").lower():
            intake["patient_name"] = alt_name
            return reply_and_save_cb(
                sid, history,
                f"Did you mean **{alt_name}**? Please confirm with **Yes** or **No**.",
                backend="scripted:confirm-name-corrected",
                intake_stage="CONFIRM_NAME",
            )
        return reply_and_save_cb(
            sid, history,
            f"Please confirm: is your name **{intake.get('patient_name', '')}**? Say **Yes** to continue or **No** to correct it.",
            backend="scripted:confirm-name-prompt",
            intake_stage="CONFIRM_NAME",
        )

    # 3. ASK_PHONE
    if stage == "ASK_PHONE":
        phone, digit_cnt = _extract_phone_number(text)
        if digit_cnt < 10:
            return reply_and_save_cb(
                sid, history,
                f"I only caught {digit_cnt} digit(s). Please share your complete 10-digit mobile number so we can send your receipt QR & documents on WhatsApp.",
                backend="scripted:ask-phone-retry",
                intake_stage="ASK_PHONE",
            )
        intake["patient_phone"] = phone
        # If user mentioned symptoms on turn 1 before giving name, pre-classify automatically!
        prefill = intake.pop("prefill_problem", None)
        if prefill:
            p_cls = medical_classify(prefill)
            intake["problem_text"] = prefill
            intake["dept_id"] = p_cls["dept_id"]
            intake["department"] = p_cls["department"]
            intake["dept_code"] = p_cls["code"]
            intake["urgency"] = p_cls["urgency"]
            intake["matched_terms"] = p_cls.get("matched_terms") or []
            intake["stage"] = "CONFIRM_PROBLEM"
            return reply_and_save_cb(
                sid, history,
                f"Phone **{phone}** saved! Earlier you mentioned '{prefill}'. I categorized this under **{p_cls['department']} ({p_cls['code']})** [Priority: {p_cls['urgency']}]. "
                f"Is this right? Say **Yes** to continue, **No** to change it, or **Ask Qwen** for AI medical guidance.",
                backend="classifier:confirm-problem",
                intake_stage="CONFIRM_PROBLEM",
            )

        intake["stage"] = "ASK_PROBLEM"
        return reply_and_save_cb(
            sid, history,
            f"Got it, phone **{phone}** is saved! Now tell me, what health problem or symptoms are you having today?",
            backend="scripted:ask-problem",
            intake_stage="ASK_PROBLEM",
        )

    # 4A. ASK_PROBLEM
    if stage == "ASK_PROBLEM":
        if len(text) < 2 or _is_pure_greeting(text):
            return reply_and_save_cb(
                sid, history,
                "Please describe your symptoms or health concern (for example: 'high fever and cough', 'chest pain', 'knee fracture', or in Hindi 'pet dard hai').",
                backend="scripted:ask-problem-retry",
                intake_stage="ASK_PROBLEM",
            )

        intake["problem_text"] = text
        intake["dept_id"] = cls["dept_id"]
        intake["department"] = cls["department"]
        intake["dept_code"] = cls["code"]
        intake["urgency"] = cls["urgency"]
        intake["matched_terms"] = cls.get("matched_terms") or []
        intake["stage"] = "CONFIRM_PROBLEM"

        terms_note = f" (Detected cues: {', '.join(intake['matched_terms'][:4])})" if intake["matched_terms"] else ""
        action_msg = (
            f"I classified your problem under **{intake['department']} ({intake['dept_code']})** — Priority: **{intake['urgency']}**{terms_note}.\n\n"
            f"Is this category right? Say **Yes** to continue, **No** to re-describe/change category, or say **Ask Qwen** for Qwen AI advice & solution first."
        )
        # If user explicitly included "ask qwen" inside their initial problem text, answer immediately AND keep confirmation loop active!
        if "qwen" in lower:
            sol, b_tag = _invoke_qwen_solution(
                problem_text=text,
                user_query=text,
                dept_id=intake["dept_id"],
                department=intake["department"],
                patient_name=intake.get("patient_name", "Patient"),
                depts=depts,
                docs=docs,
                history=history,
                lang=lang,
                hf_api_token=hf_api_token,
            )
            return reply_and_save_cb(
                sid, history,
                f"Categorized under **{intake['department']} ({intake['dept_code']})** [Priority: {intake['urgency']}].\n\n{sol}",
                backend=b_tag,
                intake_stage="CONFIRM_PROBLEM",
            )

        return reply_and_save_cb(
            sid, history,
            action_msg,
            action="PROBLEM_CLASSIFIED",
            action_data={
                "department": intake["department"],
                "dept_id": intake["dept_id"],
                "code": intake["dept_code"],
                "urgency": intake["urgency"],
                "confidence": cls.get("confidence", 0.7),
                "matched_terms": intake["matched_terms"],
            },
            backend=f"classifier:{cls.get('source', 'weighted')}",
            intake_stage="CONFIRM_PROBLEM",
        )

    # 4B. CONFIRM_PROBLEM (Yes / No / Ask Qwen loop!)
    if stage == "CONFIRM_PROBLEM":
        if _wants_qwen(text):
            sol, b_tag = _invoke_qwen_solution(
                problem_text=intake.get("problem_text") or text,
                user_query=text,
                dept_id=intake.get("dept_id", "dep_gen"),
                department=intake.get("department", "General Medicine"),
                patient_name=intake.get("patient_name", "Patient"),
                depts=depts,
                docs=docs,
                history=history,
                lang=lang,
                hf_api_token=hf_api_token,
            )
            return reply_and_save_cb(
                sid, history,
                sol,
                backend=b_tag,
                intake_stage="CONFIRM_PROBLEM",
            )

        if _is_yes(text, cls):
            intake["stage"] = "ASK_UPLOAD_DOCS"
            return reply_and_save_cb(
                sid, history,
                f"Confirmed under **{intake.get('department', 'General Medicine')}**!\n\n"
                f"Would you like to upload any previous medical documents, prescriptions, or lab reports? Say **Yes** to get the upload QR code, or **No** to proceed straight to choosing your doctor.",
                backend="scripted:ask-upload-docs",
                intake_stage="ASK_UPLOAD_DOCS",
            )

        if _is_no(text, cls):
            # Did user specify a new symptom or department inline ("no, heart pain" / "no cardiology")?
            alt_text = re.sub(r"^(?:no+|nahi+|wrong|change(?:\s+to)?)\s*,?\s*", "", text, flags=re.IGNORECASE).strip()
            if alt_text:
                alt_cls = medical_classify(alt_text)
                if alt_cls.get("matched_terms"):
                    intake["problem_text"] = alt_text
                    intake["dept_id"] = alt_cls["dept_id"]
                    intake["department"] = alt_cls["department"]
                    intake["dept_code"] = alt_cls["code"]
                    intake["urgency"] = alt_cls["urgency"]
                    intake["matched_terms"] = alt_cls.get("matched_terms") or []
                    return reply_and_save_cb(
                        sid, history,
                        f"Re-classified under **{intake['department']} ({intake['dept_code']})** [Priority: {intake['urgency']}]. "
                        f"Is this right? Say **Yes** to proceed, **No** to change again, or **Ask Qwen** for AI medical advice.",
                        backend="classifier:reclassified",
                        intake_stage="CONFIRM_PROBLEM",
                    )
            intake["stage"] = "ASK_PROBLEM"
            return reply_and_save_cb(
                sid, history,
                "Okay! Please describe your symptoms again or name the exact department you want (e.g., Cardiology, Dermatology, Orthopedics, ENT, Pediatrics).",
                backend="scripted:ask-problem-reset",
                intake_stage="ASK_PROBLEM",
            )

        # If user described new symptoms directly without saying yes/no, re-classify seamlessly
        if cls.get("matched_terms"):
            intake["problem_text"] = text
            intake["dept_id"] = cls["dept_id"]
            intake["department"] = cls["department"]
            intake["dept_code"] = cls["code"]
            intake["urgency"] = cls["urgency"]
            intake["matched_terms"] = cls.get("matched_terms") or []
            return reply_and_save_cb(
                sid, history,
                f"Updated classification to **{intake['department']} ({intake['dept_code']})** [Priority: {intake['urgency']}]. "
                f"Say **Yes** to continue, **No** to adjust, or **Ask Qwen** for a medical solution first.",
                backend="classifier:updated",
                intake_stage="CONFIRM_PROBLEM",
            )

        # Fallback: ask Qwen if user typed a detailed non-yes/no statement, keeping the loop intact
        sol, b_tag = _invoke_qwen_solution(
            problem_text=intake.get("problem_text") or text,
            user_query=text,
            dept_id=intake.get("dept_id", "dep_gen"),
            department=intake.get("department", "General Medicine"),
            patient_name=intake.get("patient_name", "Patient"),
            depts=depts,
            docs=docs,
            history=history,
            lang=lang,
            hf_api_token=hf_api_token,
        )
        return reply_and_save_cb(sid, history, sol, backend=b_tag, intake_stage="CONFIRM_PROBLEM")

    # 5A. ASK_UPLOAD_DOCS
    if stage == "ASK_UPLOAD_DOCS":
        if _is_yes(text, cls) or any(w in lower for w in ("upload", "document", "report", "file", "photo", "prescription", "qr")):
            intake["stage"] = "UPLOAD_DOCS_QR"
            _ensure_mobile_session_row(
                sid,
                patient_name=intake.get("patient_name"),
                patient_phone=intake.get("patient_phone"),
                dept_id=intake.get("dept_id"),
            )
            existing_docs = get_session_uploaded_documents(sid)
            return reply_and_save_cb(
                sid, history,
                "Scan the QR code below on your phone (or tap **Open Upload Page**) to upload reports/prescriptions. "
                "When you are finished — or want to continue — say **Done** or **Continue**.",
                action="SHOW_DOCUMENT_UPLOAD",
                action_data={
                    "session_id": sid,
                    "upload_path": f"/mobile-form/upload?session={sid}",
                    "docs": existing_docs,
                },
                backend="scripted:upload-qr",
                intake_stage="UPLOAD_DOCS_QR",
            )
        if _is_no(text, cls) or any(w in lower for w in ("skip", "later", "next", "doctor", "continue")):
            intake["stage"] = "CHOOSE_DOCTOR"
            roster = build_doctor_roster(depts, docs, focus_dept_id=intake.get("dept_id"), show_all=False)
            intake["showing_all_doctors"] = False
            return reply_and_save_cb(
                sid, history,
                _format_roster_reply(roster, "No documents needed right now. Please choose your doctor:"),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                backend="scripted:doctor-roster",
                intake_stage="CHOOSE_DOCTOR",
            )
        return reply_and_save_cb(
            sid, history,
            "Would you like to upload any medical documents or reports? Please say **Yes** for the Upload QR or **No** to choose your doctor.",
            backend="scripted:ask-upload-prompt",
            intake_stage="ASK_UPLOAD_DOCS",
        )

    # 5B. UPLOAD_DOCS_QR (Wait until user says Done / Skip / Continue / uploaded)
    if stage == "UPLOAD_DOCS_QR":
        if _is_yes(text, cls) or _is_no(text, cls) or any(w in lower for w in ("done", "finish", "finished", "upload", "skip", "next", "continue", "ready", "doctor")):
            uploaded = get_session_uploaded_documents(sid)
            intake["uploaded_docs_count"] = len(uploaded)
            intake["stage"] = "CHOOSE_DOCTOR"
            roster = build_doctor_roster(depts, docs, focus_dept_id=intake.get("dept_id"), show_all=False)
            intake["showing_all_doctors"] = False
            note = (
                f"Awesome — received {len(uploaded)} uploaded document(s) for your WhatsApp & doctor file!"
                if uploaded
                else "Moving ahead! Here is the current doctor availability list:"
            )
            return reply_and_save_cb(
                sid, history,
                _format_roster_reply(roster, note),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                backend="scripted:doctor-roster",
                intake_stage="CHOOSE_DOCTOR",
            )
        uploaded = get_session_uploaded_documents(sid)
        return reply_and_save_cb(
            sid, history,
            f"Upload QR is open ({len(uploaded)} document(s) detected so far). Say **Done** or **Skip** whenever you're ready to choose your doctor.",
            action="SHOW_DOCUMENT_UPLOAD",
            action_data={
                "session_id": sid,
                "upload_path": f"/mobile-form/upload?session={sid}",
                "docs": uploaded,
            },
            backend="scripted:upload-qr-wait",
            intake_stage="UPLOAD_DOCS_QR",
        )

    # 6A. CHOOSE_DOCTOR (Available / Busy / Others properly grouped)
    if stage == "CHOOSE_DOCTOR":
        show_all = bool(intake.get("showing_all_doctors", False))
        if _wants_full_doctor_list(text):
            show_all = True
            intake["showing_all_doctors"] = True
            roster = build_doctor_roster(depts, docs, focus_dept_id=intake.get("dept_id"), show_all=True)
            return reply_and_save_cb(
                sid, history,
                _format_roster_reply(roster, "Here is the complete hospital roster grouped by Available, Busy, and Off-Duty:"),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                backend="scripted:doctor-roster-all",
                intake_stage="CHOOSE_DOCTOR",
            )

        roster = build_doctor_roster(depts, docs, focus_dept_id=intake.get("dept_id"), show_all=show_all)
        picked = _match_doctor_selection(text, roster)
        if not picked and not show_all:
            # Try matching across full hospital list in case user named a doctor from another department
            full_roster = build_doctor_roster(depts, docs, focus_dept_id=intake.get("dept_id"), show_all=True)
            picked = _match_doctor_selection(text, full_roster)

        if not picked:
            return reply_and_save_cb(
                sid, history,
                _format_roster_reply(roster, "I didn't match a doctor from that reply. Pick a number or doctor name below:"),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                backend="scripted:doctor-roster-retry",
                intake_stage="CHOOSE_DOCTOR",
            )

        if not picked.get("is_available", True):
            return reply_and_save_cb(
                sid, history,
                f"**{picked['name']}** ({picked['department_name']}) is currently **Off-Duty / Unavailable** ({picked.get('shift') or 'off shift'}). "
                f"Please select an Available or Busy doctor from the list above, or say **Show All Doctors**.",
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                backend="scripted:doctor-unavailable",
                intake_stage="CHOOSE_DOCTOR",
            )

        intake["selected_doctor"] = picked
        intake["dept_id"] = picked["department_id"]
        intake["department"] = picked["department_name"]
        intake["stage"] = "CONFIRM_DOCTOR"
        status_lbl = "Available now" if picked["availability_status"] == "AVAILABLE" else f"Busy ({picked['active_queue']} in queue)"
        return reply_and_save_cb(
            sid, history,
            f"You selected **{picked['name']}** ({picked['specialty']}, {picked['room_number']}) — Status: **{status_lbl}**, "
            f"Est. Wait: **~{picked['wait_minutes']} mins**, Consultation Fee: **Rs. {picked['fee_display']}**.\n\n"
            f"Are you sure you want to choose **{picked['name']}**? Please say **Yes** or **No**.",
            backend="scripted:confirm-doctor",
            intake_stage="CONFIRM_DOCTOR",
        )

    # 6B. CONFIRM_DOCTOR ("Are you sure?" -> Registration # & Bill Confirmation)
    if stage == "CONFIRM_DOCTOR":
        if _is_yes(text, cls) or any(w in lower for w in ("sure", "yes", "confirm", "haan")):
            picked = intake.get("selected_doctor") or {}
            reg_no = intake.get("reg_number") or _generate_reg_number()
            intake["reg_number"] = reg_no
            intake["stage"] = "CONFIRM_REGISTRATION"
            fee_disp = picked.get("fee_display") or _format_fee(picked.get("fee") or 35.0)
            p_name = intake.get("patient_name") or "Guest Patient"
            p_phone = intake.get("patient_phone") or ""
            return reply_and_save_cb(
                sid, history,
                f"Your number is **{reg_no}**.\n"
                f"Patient: **{p_name}** ({p_phone}) | Doctor: **{picked.get('name', 'Specialist')}** "
                f"({picked.get('department_name', intake.get('department', 'General Medicine'))}, {picked.get('room_number', 'Room 101')}).\n"
                f"Your bill and total amount will be **Rs. {fee_disp}**.\n\n"
                f"Confirm registration? Please say **Yes** or **No**.",
                action="CONFIRM_REGISTRATION",
                action_data={
                    "reg_number": reg_no,
                    "patient_name": p_name,
                    "patient_phone": p_phone,
                    "doctor_name": picked.get("name"),
                    "department_name": picked.get("department_name"),
                    "room_number": picked.get("room_number"),
                    "total_fee": picked.get("fee") or 35.0,
                    "fee_display": fee_disp,
                },
                backend="scripted:confirm-registration",
                intake_stage="CONFIRM_REGISTRATION",
            )

        if _is_no(text, cls) or _wants_full_doctor_list(text) or any(w in lower for w in ("change", "another", "back", "list")):
            intake["stage"] = "CHOOSE_DOCTOR"
            show_all = _wants_full_doctor_list(text) or bool(intake.get("showing_all_doctors"))
            roster = build_doctor_roster(depts, docs, focus_dept_id=intake.get("dept_id"), show_all=show_all)
            return reply_and_save_cb(
                sid, history,
                _format_roster_reply(roster, "Sure! Please pick another doctor from the list:"),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                backend="scripted:doctor-roster",
                intake_stage="CHOOSE_DOCTOR",
            )

        picked = intake.get("selected_doctor") or {}
        return reply_and_save_cb(
            sid, history,
            f"Are you sure you want to proceed with **{picked.get('name', 'this doctor')}**? Please say **Yes** or **No**.",
            backend="scripted:confirm-doctor-prompt",
            intake_stage="CONFIRM_DOCTOR",
        )

    # 7. CONFIRM_REGISTRATION ("confirm registration?" -> Book + Receipt QR + WhatsApp Manager)
    if stage == "CONFIRM_REGISTRATION":
        if _is_yes(text, cls) or any(w in lower for w in ("confirm", "book", "register", "proceed")):
            picked = intake.get("selected_doctor") or {}
            reg_no = intake.get("reg_number") or _generate_reg_number()
            p_name = intake.get("patient_name") or "Guest Patient"
            p_phone = intake.get("patient_phone") or "9999999999"
            priority = "EMERGENCY" if intake.get("dept_id") == "dep_emg" or intake.get("urgency") == "HIGH" else "STANDARD"

            t_dict = book_ticket_cb(
                dept_id=intake.get("dept_id") or "dep_gen",
                doctor_id=picked.get("id"),
                patient_name=p_name,
                patient_phone=p_phone,
                patient_age=30,
                priority=priority,
                reg_number=reg_no,
            )

            origin = ((screen_context or {}).get("origin") or "").rstrip("/")
            receipt_url = (
                f"{origin}/receipt?id={t_dict.get('ticket_id')}"
                if origin
                else f"/receipt?id={t_dict.get('ticket_id')}"
            )

            wa_res = send_registration_package_whatsapp(
                t_dict,
                session_id=sid,
                receipt_url=receipt_url,
                reg_number=reg_no,
                async_send=False,
            )
            docs_attached = get_session_uploaded_documents(sid)

            enriched_ticket = {
                **t_dict,
                "reg_number": reg_no,
                "receipt_url": receipt_url,
                "uploaded_docs": docs_attached,
                "whatsapp_dispatch": wa_res,
                "show_receipt_qr": True,
            }
            sess_data.setdefault("booked_tickets", []).append(enriched_ticket)
            sess_data["last_ticket"] = enriched_ticket
            intake["stage"] = "COMPLETED"

            fee_disp = _format_fee(t_dict.get("total_fee"))
            docs_note = f" Along with {len(docs_attached)} uploaded document(s)," if docs_attached else ""
            wa_status = str(wa_res.get("status") or "QUEUED")
            wa_note = (
                f"sent directly to WhatsApp (**{p_phone}**) via **whatsapp_manager**."
                if wa_status == "SENT"
                else f"queued in **whatsapp_manager** outbox for **{p_phone}** (WAHA ready to deliver once connected)."
            )
            reply_msg = (
                f"Registration Confirmed!\n"
                f"Number: **{reg_no}** | Token: **{t_dict.get('token_number')}**\n"
                f"Doctor: **{t_dict.get('doctor_name')}** ({t_dict.get('department_name')}, {clean_room_label(t_dict.get('room_number'))})\n"
                f"Total Bill Amount: **Rs. {fee_disp}**\n\n"
                f"Your scannable **Receipt QR** is attached below.{docs_note} your receipt PDF and documents are {wa_note}"
            )
            return reply_and_save_cb(
                sid, history,
                reply_msg,
                action="BOOK_TICKET",
                action_data=enriched_ticket,
                backend="scripted:registration-confirmed",
                intake_stage="COMPLETED",
            )

        if _is_no(text, cls) or any(w in lower for w in ("cancel", "change", "no", "doctor")):
            intake["stage"] = "CHOOSE_DOCTOR"
            roster = build_doctor_roster(depts, docs, focus_dept_id=intake.get("dept_id"), show_all=bool(intake.get("showing_all_doctors")))
            return reply_and_save_cb(
                sid, history,
                _format_roster_reply(roster, "Registration paused — nothing has been charged or booked. Choose another doctor or say 'start over':"),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                backend="scripted:registration-cancelled",
                intake_stage="CHOOSE_DOCTOR",
            )

        return reply_and_save_cb(
            sid, history,
            f"Your registration number is **{intake.get('reg_number', '')}** (Bill: Rs. {_format_fee((intake.get('selected_doctor') or {}).get('fee'))}). "
            f"Say **Yes** to confirm registration and get your Receipt QR, or **No** to change doctor.",
            backend="scripted:confirm-registration-prompt",
            intake_stage="CONFIRM_REGISTRATION",
        )

    return None
