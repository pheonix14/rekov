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
from app.schemas.kiosk_schemas import validate_patient_identity
from app.services.ai_voice.llm_brain import (
    build_rag_system_prompt,
    clean_reply_text,
    clean_room_label,
    generate_llm_reply,
)
from app.services.ai_voice.medical_classifier import (
    CONFIRM_WORDS,
    DENY_WORDS,
    DEPT_META,
    GREET_WORDS,
    classify as medical_classify,
    learn_symptom_mapping,
)
from app.services.whatsapp_manager import (
    get_session_uploaded_documents,
    send_registration_package_whatsapp,
)

GREETINGS_EN: List[str] = [
    "Hello and welcome to REKOV Hospital! Let's get you checked in quickly. May I know your full name?",
    "Hi there! Glad to help you at REKOV today. To start your registration, what is your name?",
    "Good day! Welcome to the REKOV Care Desk. Please tell me your full name so we can begin.",
    "Namaste and welcome to REKOV! I can guide you straight to the right doctor. What name should I put on your pass?",
    "Hey! Welcome to REKOV Hospital. Before we check symptoms and doctors, could you tell me your full name?",
    "Warm welcome to REKOV! Let's get your visit set up step by step. First, what is your name?",
    "Hello! Ready whenever you are. Tell me your full name so I can start your patient file.",
    "Welcome to REKOV Medical Center! To open your registration, please share your good name.",
    "Hi! I am your REKOV registration assistant. Let's keep things quick — what is your full name?",
    "Greetings from REKOV! I'll help you classify your concern and book a doctor. May I have your name first?",
    "Hello! Step one of check-in takes just a moment. Please tell or type your full name.",
    "Welcome aboard at REKOV! Tell me your full name first, and we'll get you taken care of right away.",
    "Hi and welcome! Let's create your consultation pass. What is your full name?",
    "Good to see you at REKOV! Who am I assisting today? Please share your full name.",
]

GREETINGS_HI: List[str] = [
    "Namaste! REKOV Hospital mein aapka swagat hai. Shuru karne ke liye kripya apna poora naam bataiye.",
    "Hello ji! REKOV mein aapka swagat hai. Registration shuru karne ke liye apna naam batayein.",
    "Swagat hai! Main aapke doctor booking aur madad ke liye taiyar hoon. Sabse pehle apna poora naam bataiye.",
    "Namaskar! REKOV Care Desk par aapka swagat hai. Kripya apna naam batayein.",
    "Hi! Aapki registration jaldi shuru karte hain. Kripya apna poora naam boliye ya type kijiye.",
    "REKOV Hospital mein khushamdeed! Pehle apna poora naam batayein, phir hum aage badhenge.",
]

_EXTRA_GREET_WORDS = {
    "there", "assistant", "rekov", "ritmo", "hospital", "sir", "madam",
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
        "english", "hindi", "tamil", "telugu", "bengali", "kannada", "marathi", "gujarati", "punjabi", "malayalam",
    }
)

_GARBAGE_NAME_PHRASES = {
    "they will win", "it will win", "the will win", "though", "although",
    "thank you", "you know", "what is", "how are you", "who are you",
}

_PHONETIC_LETTER_WORDS: Dict[str, str] = {
    "ay": "A", "eh": "A",
    "bee": "B",
    "cee": "C", "sea": "C",
    "dee": "D",
    "ee": "E",
    "ef": "F", "eff": "F",
    "gee": "G", "ji": "G",
    "aitch": "H", "etch": "H",
    "eye": "I", "ai": "I",
    "jay": "J",
    "kay": "K",
    "el": "L", "ell": "L",
    "em": "M",
    "en": "N",
    "oh": "O",
    "pee": "P",
    "cue": "Q", "queue": "Q",
    "ar": "R", "are": "R",
    "ess": "S", "es": "S",
    "tee": "T", "tea": "T",
    "you": "U",
    "vee": "V",
    "double u": "W", "double you": "W", "doubleu": "W", "doubleyou": "W", "dubya": "W",
    "ex": "X",
    "why": "Y",
    "zee": "Z", "zed": "Z",
}

_COMMON_INDIAN_SURNAMES = (
    "singh", "kaur", "sharma", "verma", "gupta", "patel", "khan", "kumar",
    "gill", "sandhu", "sidhu", "dhillon", "bhatia", "kapoor", "malhotra",
    "chopra", "joshi", "nair", "iyer", "menon", "reddy", "rao", "yadav",
    "mishra", "tiwari", "pandey", "jain", "agarwal", "aggarwal", "bansal",
    "choudhary", "chaudhary", "thakur", "chauhan", "rathore", "sen", "das",
    "roy", "bose", "dutta", "pillai", "hegde", "gowda", "shetty", "kulkarni",
    "deshmukh", "patil", "jadhav", "pawar", "ansari", "qureshi", "sheikh",
    "siddiqui", "ali", "mirza", "rader", "mehta", "shah", "arora", "sethi",
)

_INDIAN_ACCENT_NAME_REPAIRS: List[Tuple[re.Pattern, str]] = [
    (re.compile(r"\b(?:dal|doll|tail|del|the\s+all)\s*(?:winder|window|vendor|vinder|wander|winter|winner)\b", re.IGNORECASE), "Dalwinder"),
    (re.compile(r"\b(?:bal|ball|bull)\s*(?:winder|window|vendor|vinder)\b", re.IGNORECASE), "Balwinder"),
    (re.compile(r"\b(?:kul|cool)\s*(?:winder|window|vendor|vinder)\b", re.IGNORECASE), "Kulwinder"),
    (re.compile(r"\b(?:har|her)\s*(?:preet|prit|peet)\b", re.IGNORECASE), "Harpreet"),
    (re.compile(r"\b(?:gur|girl)\s*(?:preet|prit|peet)\b", re.IGNORECASE), "Gurpreet"),
    (re.compile(r"\b(?:jas|jazz|just)\s*(?:preet|prit|peet)\b", re.IGNORECASE), "Jaspreet"),
    (re.compile(r"\b(?:man|men)\s*(?:preet|prit|peet)\b", re.IGNORECASE), "Manpreet"),
    (re.compile(r"\b(?:sukh|suk|suck)\s*(?:dev|deve|day)\b", re.IGNORECASE), "Sukhdev"),
    (re.compile(r"\b([A-Za-z]{3,})\s+(?:sing|sink|seeing)\b", re.IGNORECASE), r"\1 Singh"),
]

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


def _split_joined_indian_surname(token: str) -> List[str]:
    low = re.sub(r"[^a-z]", "", (token or "").lower())
    if len(low) < 6:
        return [token] if token else []
    for sur in sorted(_COMMON_INDIAN_SURNAMES, key=len, reverse=True):
        if low.endswith(sur) and len(low) - len(sur) >= 3:
            first_part = low[: len(low) - len(sur)]
            return [first_part.title(), sur.title()]
    return [low.title()]


def _repair_indian_accent_name(text: str) -> str:
    txt = (text or "").strip()
    if not txt:
        return ""
    if any("\u0900" <= c <= "\u097F" for c in txt):
        try:
            from app.services.ai_voice.stt_service import transliterate_devanagari_to_roman
            txt = transliterate_devanagari_to_roman(txt)
        except Exception:
            pass
    for pat, repl in _INDIAN_ACCENT_NAME_REPAIRS:
        txt = pat.sub(repl, txt)
    return txt


def _assemble_spelled_name(text: str, *, allow_partial: bool = False) -> Optional[str]:
    """
    Assemble letter-by-letter spelling such as:
      - 'D A L W I N D E R S I N G H' -> 'Dalwinder Singh'
      - 'D. A. L. W. I. N. D. E. R. Singh' -> 'Dalwinder Singh'
      - 'D for Delhi A for Apple L for Lion' -> 'DAL' / 'Dal...'
      - 'dee ay el double u ai en dee ee ar' -> 'Dalwinder'
    """
    raw = (text or "").strip()
    if not raw:
        return None

    # Normalize 'X for Word' / 'X as in Word' spelling cues into isolated letters
    norm = re.sub(r"\b([A-Za-z])\s+(?:for|as\s+in|like)\s+[A-Za-z]+\b", r"\1", raw, flags=re.IGNORECASE)
    norm = re.sub(r"\bdouble\s+(?:u|you)\b", "W", norm, flags=re.IGNORECASE)
    # Normalize dotted initials without spaces: 'D.A.L.W.I.N.D.E.R' -> 'D A L W I N D E R'
    norm = re.sub(r"(?<=\b[A-Za-z])\.(?=[A-Za-z]\b)", " ", norm)
    norm = re.sub(r"(?<=\b[A-Za-z])-(?=[A-Za-z]\b)", " ", norm)

    raw_tokens = [t.strip(".,-") for t in re.split(r"\s+", norm) if t.strip(".,-")]
    if not raw_tokens:
        return None

    letter_or_phonetic_flags: List[bool] = []
    mapped_tokens: List[str] = []
    for tok in raw_tokens:
        low = tok.lower()
        if len(tok) == 1 and tok.isalpha():
            letter_or_phonetic_flags.append(True)
            mapped_tokens.append(tok.upper())
        elif low in _PHONETIC_LETTER_WORDS and low not in ("you", "are", "see", "tea", "oh", "eye", "why"):
            letter_or_phonetic_flags.append(True)
            mapped_tokens.append(_PHONETIC_LETTER_WORDS[low])
        else:
            letter_or_phonetic_flags.append(False)
            mapped_tokens.append(tok)

    # Second pass: promote ambiguous phonetic words ('you', 'are', 'see', etc.) ONLY if already clearly spelling
    if sum(1 for x in letter_or_phonetic_flags if x) >= 2:
        for i, tok in enumerate(mapped_tokens):
            low = tok.lower()
            if not letter_or_phonetic_flags[i] and low in _PHONETIC_LETTER_WORDS:
                letter_or_phonetic_flags[i] = True
                mapped_tokens[i] = _PHONETIC_LETTER_WORDS[low]

    letter_count = sum(1 for f in letter_or_phonetic_flags if f)
    if letter_count < 2 and not (allow_partial and letter_count >= 1 and len(raw_tokens) <= 2):
        return None

    words_out: List[str] = []
    cur_letters: List[str] = []
    for is_ltr, tok in zip(letter_or_phonetic_flags, mapped_tokens):
        if tok.lower() in ("space", "next", "surname", "last", "slash"):
            if cur_letters:
                words_out.append("".join(cur_letters))
                cur_letters.clear()
            continue
        if is_ltr:
            cur_letters.append(tok)
        else:
            if cur_letters:
                words_out.append("".join(cur_letters))
                cur_letters.clear()
            w_clean = re.sub(r"[^a-zA-Z\u0900-\u097F'\-]", "", tok)
            if w_clean and w_clean.lower() not in _NON_NAME_WORDS:
                words_out.append(w_clean)
    if cur_letters:
        words_out.append("".join(cur_letters))

    if not words_out:
        return None
    if len(words_out) == 1 and len(words_out[0]) >= 6:
        split_parts = _split_joined_indian_surname(words_out[0])
        if len(split_parts) >= 2:
            return " ".join(split_parts)
        if allow_partial:
            return words_out[0].title()
        return None

    if len(words_out) >= 2 and all(len(w) >= 2 for w in words_out):
        return " ".join(w.title() for w in words_out[:5])
    if allow_partial:
        return " ".join(w.upper() if len(w) <= 2 else w.title() for w in words_out[:5])
    return None


def _extract_partial_name_chunk(text: str) -> str:
    """Extract a single clean word or partial spelled fragment for multi-pause word-by-word ASK_NAME."""
    raw = (text or "").strip()
    if not raw:
        return ""
    norm_low = re.sub(r"[^a-z0-9\s]", " ", raw.lower()).strip()
    norm_low = re.sub(r"\s+", " ", norm_low)
    if norm_low in _GARBAGE_NAME_PHRASES:
        return ""

    repaired = _repair_indian_accent_name(raw)
    cleaned = repaired
    for _ in range(3):
        updated = _NAME_STRIP_PREFIX.sub("", cleaned).strip(" ,.-")
        if updated == cleaned:
            break
        cleaned = updated
    if not cleaned:
        return ""

    # Run spelling check BEFORE suffix strip so trailing spelled letter 'H' isn't eaten as Hindi 'h' ('hai')
    spelled_partial = _assemble_spelled_name(cleaned, allow_partial=True)
    if spelled_partial:
        return spelled_partial

    cleaned = _NAME_STRIP_SUFFIX.sub("", cleaned).strip(" ,.-")
    if not cleaned:
        return ""

    words = [re.sub(r"[^a-zA-Z\u0900-\u097F'\-]", "", w) for w in cleaned.split()]
    words = [w for w in words if w]
    if not words:
        return ""
    kept = [w for w in words if w.lower() not in _NON_NAME_WORDS and w.lower() not in _EXTRA_GREET_WORDS]
    # Do not extract stray 1 short word like 'win' out of garbage sentences like 'they will win'
    if len(words) >= 2 and len(kept) == 1 and len(kept[0]) <= 3:
        return ""
    if len(kept) == 1 and len(kept[0]) >= 3:
        return kept[0].title()
    return ""


def _clean_candidate_name(text: str, *, allow_hindi_script: bool = False) -> str:
    """Extract a clean name during name-collection turns without accidentally eating 'yes'/'no'/digits."""
    raw = (text or "").strip()
    if not raw:
        return ""

    norm_low = re.sub(r"[^a-z0-9\s]", " ", raw.lower()).strip()
    norm_low = re.sub(r"\s+", " ", norm_low)
    if norm_low in _GARBAGE_NAME_PHRASES:
        return ""

    # Strip up to two stacked conversational prefixes ("no, my name is Rahul")
    cleaned = raw
    if not allow_hindi_script:
        cleaned = _repair_indian_accent_name(cleaned)
    for _ in range(3):
        updated = _NAME_STRIP_PREFIX.sub("", cleaned).strip(" ,.-")
        if updated == cleaned:
            break
        cleaned = updated

    # Run spelling assembly BEFORE suffix strip so spelled 'S I N G H' never loses trailing 'H'
    spelled = _assemble_spelled_name(cleaned, allow_partial=False)
    if spelled:
        return spelled

    cleaned = _NAME_STRIP_SUFFIX.sub("", cleaned).strip(" ,.-")
    # Remove embedded symptom clause if user gave name + symptom in one sentence
    symptom_split = re.split(r"\b(?:and\s+i\s+have|i\s+have|having|suffering|with\s+fever|aur\s+mujhe)\b", cleaned, maxsplit=1, flags=re.IGNORECASE)
    if symptom_split and symptom_split[0].strip():
        cleaned = symptom_split[0].strip(" ,.-")

    digits_only = re.sub(r"\D", "", cleaned)
    if len(digits_only) >= 5:
        return ""

    # Handle letter-by-letter / phonetic spelling (e.g. 'D A L W I N D E R S I N G H')
    spelled = _assemble_spelled_name(cleaned, allow_partial=False)
    if spelled:
        return spelled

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

    # Require at least two real name words (or dotted initial + surname)
    if len(filtered) < 2 or not any(len(w.replace(".", "")) >= 2 for w in filtered):
        return ""

    # Prevent random non-name English fragments like 'they will win' -> 'Win' (already len<2), keep >=4 chars
    joined = " ".join(filtered[:5]).strip()
    if len(joined) < 4:
        return ""
    if any("\u0900" <= c <= "\u097F" for c in joined):
        return joined
    return " ".join(tok if tok.endswith(".") else tok.title() for tok in joined.split())


def _extract_phone_number(text: str) -> Tuple[str, int]:
    """Extract digits from typed numerals or spoken English/Hindi number words."""
    digits = re.sub(r"\D", "", text or "")
    if len(digits) == 10:
        return digits, 10
    if len(digits) > 10:
        return digits, len(digits)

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


def _stage_continue_footer(stage: str, intake: dict) -> str:
    if stage == "CONFIRM_PROBLEM":
        dept = intake.get("department") or "General Medicine"
        return (
            f"\n\n---\nReady to continue? Say **Yes** to confirm **{dept}** and proceed to document upload, "
            f"**No** to change your symptoms/category, or ask Qwen another question."
        )
    if stage == "ASK_NAME":
        return "\n\n---\nTo continue check-in, please tell me your **full name** (first and last name)."
    if stage == "CONFIRM_NAME":
        return f"\n\n---\nStill checking your name (**{intake.get('patient_name', '')}**) — say **Yes** to confirm or **No** to edit it."
    if stage == "ASK_PHONE":
        return "\n\n---\nPlease share your **10-digit mobile number** next to continue registration."
    if stage in ("ASK_PROBLEM", "START"):
        return "\n\n---\nWhenever ready, describe your symptoms or say your full name to continue registration."
    if stage in ("ASK_UPLOAD_DOCS", "UPLOAD_DOCS_QR"):
        return "\n\n---\nSay **Yes** for Upload QR, **Done** if uploaded, or **No** to proceed to Extra Notes."
    if stage == "ASK_EXTRA_NOTES":
        return "\n\n---\nPlease share any **Extra Notes** for the doctor, or tap **Skip Extra Notes** to review your booking."
    if stage == "CHOOSE_DOCTOR":
        return "\n\n---\nPick a doctor by number/name or say **Show All Doctors** to proceed."
    if stage == "CONFIRM_DOCTOR":
        doc_n = (intake.get("selected_doctor") or {}).get("name", "your chosen doctor")
        return f"\n\n---\nSay **Yes** to confirm **{doc_n}**, or **No** to choose another doctor."
    if stage == "CONFIRM_REGISTRATION":
        return f"\n\n---\nRegistration ref **#{intake.get('reg_number', '')}** is ready — say **Yes** to book or **No** to change doctor."
    return "\n\n---\nAsk Qwen anything else or say **new registration** to start another visit."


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
    stage: str = "CONFIRM_PROBLEM",
    intake: Optional[dict] = None,
) -> Tuple[str, str]:
    """
    Lazy on-demand Qwen invocation giving access ONLY to anonymized live hospital DB
    (departments, doctors, rooms, fees, wait times — never patient PII).
    Guarantees a non-breaking structured response even if external/local Qwen is unavailable.
    """
    public_db_prompt = build_rag_system_prompt(
        user_message=f"{department} {problem_text} {user_query}",
        lang=lang,
        departments=depts,
        doctors=docs,
        combos=[],
        matched_dept_id=dept_id,
        include_pii=False,
    )
    clinical_instruction = (
        f"You are Qwen at REKOV Hospital (Privacy-Safe Mode: never ask for or mention personal names, phones, or IDs). "
        f"Reply in 2 concise plain sentences using the live hospital doctors/fees/rooms below plus safe immediate self-care & red flags for {department}. "
        f"Match language ({lang}).\n\n{public_db_prompt}"
    )
    qwen_question = (
        f"Clinical inquiry ({department}, concern: '{problem_text or user_query}'): '{user_query}'. "
        f"Explain clearly using the live hospital catalog."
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
            force_qwen=True,
            extra_pii_names=[patient_name] if patient_name else None,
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
        top_doc = next(
            (d for d in docs if d.get("department_id") == dept_id and str(d.get("is_available", True)).lower() in ("true", "1", "yes")),
            None,
        )
        doc_tip = f" Available doctor: {top_doc.get('name')} ({clean_room_label(top_doc.get('room_number'))}, Fee Rs. {_format_fee(top_doc.get('consultation_fee'))})." if top_doc else ""
        solution_text = (
            f"For {problem_text or 'your question'} under {department}: {advice}{doc_tip}"
        )
        used_backend = f"{llm_backend}+clinical_fallback"

    footer = _stage_continue_footer(stage, intake or {"department": department})
    return solution_text + footer, used_backend


_SYMPTOM_TYPO_MAP = {
    "efever": "fever", "fevar": "fever", "feaver": "fever", "fevr": "fever", "bukhar": "fever",
    "andgas": "and gas", "gaas": "gas", "gass": "gas", "acidity": "acidity", "acdit": "acidity",
    "hedache": "headache", "headach": "headache", "headcaeh": "headache", "sar dard": "headache", "sardard": "headache",
    "legpain": "leg pain", "backpain": "back pain", "throatpain": "throat pain", "bodypain": "body pain",
    "stomachak": "stomach ache", "stomachache": "stomach ache", "pet dard": "stomach ache",
    "vomting": "vomiting", "vomitting": "vomiting", "ulti": "vomiting",
    "coldd": "cold", "coughh": "cough", "khansi": "cough", "jukam": "cold",
    "breathin": "breathing trouble", "saans": "breathing difficulty",
    "chetpain": "chest pain", "chestpain": "chest pain", "painn": "pain",
    "loosemotion": "loose motion", "diarhea": "diarrhea", "diarrhia": "diarrhea",
}


def _normalize_symptom_typos(raw_text: str) -> str:
    txt = re.sub(r"\s+", " ", (raw_text or "").strip())
    if not txt:
        return ""
    low = txt.lower()
    # Split accidentally joined words like "efeverandgas" / "andgas"
    low = re.sub(r"\band([a-z]{3,})\b", r"and \1", low)
    low = re.sub(r"\be([a-z]{4,})\b", lambda m: m.group(1) if f"e{m.group(1)}" in _SYMPTOM_TYPO_MAP else m.group(0), low)
    tokens = low.split()
    fixed = [_SYMPTOM_TYPO_MAP.get(t.strip(",.?!"), t) for t in tokens]
    out = " ".join(fixed)
    for bad, good in _SYMPTOM_TYPO_MAP.items():
        if bad in out:
            out = re.sub(r"\b" + re.escape(bad) + r"\b", good, out)
    return re.sub(r"\s+", " ", out).strip()


def _attach_doctor_note_to_db(sess_data: dict, intake: dict, note_text: str) -> Optional[str]:
    """Attach Qwen's reviewed clinical note to `intake` and any linked SQLite/CSV ticket so doctors see it live."""
    clean_note = re.sub(r"\s+", " ", (note_text or "").strip())[:500]
    if not clean_note:
        return None
    existing = str(intake.get("extra_notes") or "").strip()
    if existing and clean_note not in existing:
        combined = f"{existing} | {clean_note}"[:500]
    else:
        combined = clean_note
    intake["extra_notes"] = combined

    target_id = str(
        intake.get("status_ticket_id")
        or (sess_data.get("last_ticket") or {}).get("ticket_id")
        or sess_data.get("last_ticket_id")
        or ""
    ).strip()
    if target_id:
        try:
            db = SessionLocal()
            try:
                t = db.query(TicketModel).filter(TicketModel.ticket_id == target_id).first()
                if t:
                    cur = str(getattr(t, "extra_notes", None) or "").strip()
                    t.extra_notes = f"{cur} | {clean_note}"[:500] if (cur and clean_note not in cur) else clean_note
                    t.synced = False
                    db.add(t)
                    db.commit()
                    return str(t.token_number)
            finally:
                db.close()
        except Exception as exc:
            print(f"[QWEN-NOTE] Failed updating ticket extra_notes: {exc}")
    return None


_COLLOQUIAL_CLINICAL_HINTS: List[Tuple[str, str]] = [
    (r"\b(?:farts?|farting|paad)\b", "flatulence (excess gas)"),
    (r"\b(?:burps?|burping|dakar|khatti dakar)\b", "belching (burps / reflux)"),
    (r"\b(?:loose motion|patli tatti|dast)\b", "diarrhea (loose motion)"),
    (r"\b(?:pet\s*(?:dard|pain))\b", "abdominal pain (stomach pain)"),
    (r"\b(?:pet\s*(?:kharab|fulna|phoolna))\b", "upset stomach / bloating"),
    (r"\b(?:bukhar|bukhaar)\b", "fever"),
    (r"\b(?:khansi|khaansi)\b", "cough"),
    (r"\b(?:chakkar)\b", "dizziness / vertigo"),
]


def _expand_colloquial_clinical_terms(normalized: str) -> str:
    """Enrich casual/colloquial symptom phrasing with clear clinical equivalents while preserving patient wording."""
    base = (normalized or "").strip()
    if not base:
        return ""
    notes: List[str] = []
    lower_b = base.lower()
    for pat, clinical in _COLLOQUIAL_CLINICAL_HINTS:
        if re.search(pat, lower_b) and clinical not in notes:
            notes.append(clinical)
    if notes and not any(c.split("(")[0].strip() in lower_b for c in notes):
        return f"{base} ({', '.join(notes)})"
    return base


def _build_qwen_symptom_review(
    *,
    raw_symptoms: str,
    depts: List[dict],
    docs: List[dict],
    history: List[dict],
    lang: str,
    hf_api_token: str = "",
    use_qwen: bool = True,
) -> Tuple[str, str, str, str, str]:
    """
    Interpret noisy/typo/colloquial patient symptom input (e.g. 'efever andgas', 'farts and burps'),
    write a structured clinical review, persist learned symptom mappings, and draft a clean Doctor Note.
    Returns `(reply_text, note_draft, dept_id, dept_name, backend_tag)`.
    """
    normalized = _normalize_symptom_typos(raw_symptoms)
    clinical_understood = _expand_colloquial_clinical_terms(normalized)
    cls = medical_classify(clinical_understood or normalized or raw_symptoms)
    dept_id = cls.get("dept_id") or "dep_gen"
    dept_name = cls.get("department") or "General Medicine"

    # Persist clear symptom-to-department understandings so Qwen continuously learns user vocabulary
    if (cls.get("intent") == "MEDICAL" or dept_id != "dep_gen") and len(normalized) >= 3:
        learn_symptom_mapping(normalized, dept_id, clinical_meaning=clinical_understood)

    llm_review = ""
    backend_tag = "manual:clinical_review" if not use_qwen else "qwen+clinical_review"
    if use_qwen:
        try:
            sys_p = (
                f"You are Qwen at REKOV Hospital (Privacy-Safe Mode: never ask for names, phones, or IDs). "
                f"A patient wrote symptoms: '{raw_symptoms}' (understood clinically as: '{clinical_understood}', recommended department: '{dept_name}'). "
                f"Write 2 complete plain sentences: (1) explain what these symptoms indicate & why {dept_name} fits, "
                f"and (2) give practical immediate self-care & precautions before seeing the doctor. Zero emojis."
            )
            ans, backend_tag = generate_llm_reply(
                sys_p,
                history[-2:],
                f"Write a helpful 2-sentence clinical review for: {clinical_understood}",
                hf_token=hf_api_token or os.getenv("HF_API_TOKEN", ""),
                max_new_tokens=150,
                max_history=1,
                force_qwen=True,
            )
            cleaned_ans = clean_reply_text(ans or "", finish_sentence=True) if ans else ""
            if cleaned_ans and cleaned_ans[-1] not in ".!?।":
                last_dot = max(cleaned_ans.rfind("."), cleaned_ans.rfind("!"), cleaned_ans.rfind("?"), cleaned_ans.rfind("।"))
                if last_dot >= 24:
                    cleaned_ans = cleaned_ans[: last_dot + 1].strip()
            if cleaned_ans and len(cleaned_ans) >= 20:
                llm_review = cleaned_ans
                # If rule classifier fell back to General Medicine, let Qwen's clinical reply teach the right specialty
                if dept_id == "dep_gen":
                    ans_low = cleaned_ans.lower()
                    for d_id_cand, (d_nm_cand, _code) in DEPT_META.items():
                        if d_id_cand != "dep_gen" and d_nm_cand.lower() in ans_low:
                            dept_id = d_id_cand
                            dept_name = d_nm_cand
                            learn_symptom_mapping(normalized, dept_id, clinical_meaning=clinical_understood)
                            break
        except Exception:
            pass

    advice = _QWEN_FIRST_AID_FALLBACK.get(dept_id, _QWEN_FIRST_AID_FALLBACK["dep_gen"])
    top_doc = next(
        (d for d in docs if d.get("department_id") == dept_id and str(d.get("is_available", True)).lower() in ("true", "1", "yes")),
        None,
    )
    doc_line = (
        f"**{top_doc.get('name')}** ({clean_room_label(top_doc.get('room_number'))}, Fee Rs. {_format_fee(top_doc.get('consultation_fee'))})"
        if top_doc
        else f"**{dept_name} Specialist**"
    )

    note_draft = f"Patient reports: {clinical_understood} -> {dept_name} review."
    if _is_hi(lang):
        reply_txt = (
            f"**Qwen लक्षण समीक्षा (Clinical Review):**\n"
            f"• समझे गए लक्षण: **{clinical_understood}**\n"
            f"• सुझाये गए विभाग व डॉक्टर: **{dept_name}** — {doc_line}\n"
            f"• सलाह / सावधानी: {llm_review or advice}\n\n"
            f"**डॉक्टर के लिए तैयार नोट:** _{note_draft}_\n\n"
            f"आप चाहें तो **और विवरण जोड़ें (Add More Details)** या सीधे **डॉक्टर के लिए नोट जोड़ें (Add as Note to Doctor)** दबाएं।"
        )
    else:
        reply_txt = (
            f"**Qwen Clinical Review:**\n"
            f"• Understood Symptoms: **{clinical_understood}**\n"
            f"• Recommended Dept & Doctor: **{dept_name}** — {doc_line}\n"
            f"• Immediate Review & Care: {llm_review or advice}\n\n"
            f"**Draft Note for Doctor:** _{note_draft}_\n\n"
            f"Tap **Add More Details** to add duration/medicines, or **Add as Note to Doctor** to save this onto your record."
        )
    return reply_txt, note_draft, dept_id, dept_name, backend_tag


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


MENU_QUICK_REPLIES: List[dict] = [
    {"label": "1. Booking", "value": "1", "variant": "primary"},
    {"label": "2. See Existing Status", "value": "2", "variant": "accent"},
    {"label": "3. Check Doctors", "value": "3", "variant": "secondary"},
]

YES_NO_QUICK_REPLIES: List[dict] = [
    {"label": "Yes", "value": "Yes", "variant": "primary"},
    {"label": "No", "value": "No", "variant": "danger"},
]

GENDER_QUICK_REPLIES: List[dict] = [
    {"label": "Male", "value": "Male", "variant": "secondary"},
    {"label": "Female", "value": "Female", "variant": "secondary"},
    {"label": "Other", "value": "Other", "variant": "secondary"},
]

UPLOAD_ASK_QUICK_REPLIES: List[dict] = [
    {"label": "Add Documents (PDF / Photo)", "value": "Yes", "variant": "primary"},
    {"label": "Skip Documents", "value": "No", "variant": "secondary"},
]

REVIEW_QUICK_REPLIES: List[dict] = [
    {"label": "Confirm & Register", "value": "Confirm", "variant": "primary"},
    {"label": "Edit Details", "value": "Change", "variant": "danger"},
]


LANGUAGE_QUICK_REPLIES: List[dict] = [
    {"label": "English", "value": "english", "variant": "primary"},
    {"label": "हिंदी (Hindi)", "value": "hindi", "variant": "accent"},
]


def _is_hi(lang: Optional[str]) -> bool:
    return str(lang or "").strip().lower().startswith("hi")


def _language_prompt_text() -> str:
    return (
        "Welcome to **REKOV** — Developed by **pheonix14**\n\n"
        "Please choose your language / कृपया अपनी भाषा चुनें:\n"
        "1. **English**\n"
        "2. **हिंदी (Hindi)**"
    )


def _extract_language_choice(text: str) -> Optional[str]:
    raw = (text or "").strip()
    low = raw.lower()
    if low in ("1", "en", "eng", "english") or any(w in low for w in ("english", "अंग्रेजी", "इंग्लिश")):
        return "en"
    if low in ("2", "hi", "hin", "hindi", "hinglish") or any(w in low for w in ("hindi", "hinglish")) or any(
        w in raw for w in ("हिंदी", "हिन्दी")
    ):
        return "hi"
    return None


def _menu_quick_replies(lang: str = "en") -> List[dict]:
    if _is_hi(lang):
        return [
            {"label": "1. अपॉइंटमेंट बुक करें", "value": "1", "variant": "primary"},
            {"label": "2. मौजूदा स्टेटस देखें", "value": "2", "variant": "accent"},
            {"label": "3. डॉक्टर और फीस देखें", "value": "3", "variant": "secondary"},
            {"label": "4. बुकिंग रद्द करें (Cancel)", "value": "4", "variant": "danger"},
            {"label": "Qwen से लक्षण समीक्षा करें", "value": "ask qwen", "variant": "accent"},
            {"label": "भाषा बदलें", "value": "language", "variant": "secondary"},
        ]
    return [
        {"label": "1. Booking", "value": "1", "variant": "primary"},
        {"label": "2. See Existing Status", "value": "2", "variant": "accent"},
        {"label": "3. Check Doctors", "value": "3", "variant": "secondary"},
        {"label": "4. Cancel Booking", "value": "4", "variant": "danger"},
        {"label": "Ask Qwen (Symptom Review)", "value": "ask qwen", "variant": "accent"},
        {"label": "Language", "value": "language", "variant": "secondary"},
    ]


def _nav_quick_replies(intake: Optional[dict] = None) -> List[dict]:
    """Return clickable navigation buttons appropriate for standard or edit mode."""
    hi = _is_hi(intake.get("lang") if isinstance(intake, dict) else "en")
    back_lbl = "सारांश पर वापस जाएं" if hi else "Back to Summary"
    menu_lbl = "मुख्य मेनू" if hi else "Main Menu"
    if isinstance(intake, dict) and intake.get("editing_field"):
        return [
            {"label": back_lbl, "value": "back", "variant": "accent"},
            {"label": menu_lbl, "value": "main menu", "variant": "secondary"},
        ]
    return [{"label": menu_lbl, "value": "main menu", "variant": "secondary"}]


def _gender_stage_quick_replies(intake: Optional[dict] = None) -> List[dict]:
    hi = _is_hi(intake.get("lang") if isinstance(intake, dict) else "en")
    opts = (
        [
            {"label": "पुरुष (Male)", "value": "Male", "variant": "secondary"},
            {"label": "महिला (Female)", "value": "Female", "variant": "secondary"},
            {"label": "अन्य (Other)", "value": "Other", "variant": "secondary"},
        ]
        if hi
        else GENDER_QUICK_REPLIES
    )
    return [*opts, *_nav_quick_replies(intake)]


def _upload_ask_stage_quick_replies(intake: Optional[dict] = None) -> List[dict]:
    hi = _is_hi(intake.get("lang") if isinstance(intake, dict) else "en")
    opts = (
        [
            {"label": "दस्तावेज़ जोड़ें (PDF / फ़ोटो)", "value": "Yes", "variant": "primary"},
            {"label": "दस्तावेज़ छोड़ें (Skip)", "value": "No", "variant": "secondary"},
        ]
        if hi
        else UPLOAD_ASK_QUICK_REPLIES
    )
    return [*opts, *_nav_quick_replies(intake)]


def _review_quick_replies(lang: str = "en") -> List[dict]:
    if _is_hi(lang):
        return [
            {"label": "रजिस्ट्रेशन कन्फर्म करें", "value": "Confirm", "variant": "primary"},
            {"label": "विवरण बदलें (Edit)", "value": "Change", "variant": "danger"},
        ]
    return REVIEW_QUICK_REPLIES


def _change_field_quick_replies(lang: str = "en") -> List[dict]:
    if _is_hi(lang):
        return [
            {"label": "1. नाम", "value": "1", "variant": "secondary"},
            {"label": "2. उम्र", "value": "2", "variant": "secondary"},
            {"label": "3. फ़ोन", "value": "3", "variant": "secondary"},
            {"label": "4. लिंग", "value": "4", "variant": "secondary"},
            {"label": "5. डॉक्टर", "value": "5", "variant": "secondary"},
            {"label": "6. दस्तावेज़", "value": "6", "variant": "secondary"},
            {"label": "7. अतिरिक्त नोट्स", "value": "7", "variant": "secondary"},
            {"label": "सारांश पर वापस जाएं", "value": "back", "variant": "accent"},
        ]
    return CHANGE_FIELD_QUICK_REPLIES


CHANGE_FIELD_QUICK_REPLIES: List[dict] = [
    {"label": "1. Name", "value": "1", "variant": "secondary"},
    {"label": "2. Age", "value": "2", "variant": "secondary"},
    {"label": "3. Phone", "value": "3", "variant": "secondary"},
    {"label": "4. Gender", "value": "4", "variant": "secondary"},
    {"label": "5. Doctor", "value": "5", "variant": "secondary"},
    {"label": "6. Documents", "value": "6", "variant": "secondary"},
    {"label": "7. Extra Notes", "value": "7", "variant": "secondary"},
    {"label": "Back to Summary", "value": "back", "variant": "accent"},
]


def _menu_reply_text(lang: str = "en") -> str:
    if _is_hi(lang):
        return (
            "**REKOV** में आपका स्वागत है — **pheonix14** द्वारा विकसित\n\n"
            "1. **अपॉइंटमेंट बुक करें (Booking)**\n"
            "2. **मौजूदा स्टेटस देखें (Status)**\n"
            "3. **डॉक्टर और फीस देखें (Doctors)**\n"
            "4. **बुकिंग रद्द करें (Cancel & Erase)**"
        )
    return (
        "Welcome to **REKOV** — Developed by **pheonix14**\n\n"
        "1. **Booking**\n"
        "2. **See Existing Status**\n"
        "3. **Check Doctors**\n"
        "4. **Cancel Booking**"
    )


_AGE_UNITS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
    "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
}
_AGE_TENS = {
    "twenty": 20, "thirty": 30, "forty": 40, "fourty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}
_AGE_INDIC_WORDS = {
    "ek": 1, "do": 2, "teen": 3, "char": 4, "paanch": 5, "panch": 5,
    "chhe": 6, "che": 6, "saat": 7, "aath": 8, "nau": 9, "das": 10,
    "gyarah": 11, "barah": 12, "terah": 13, "chaudah": 14, "pandrah": 15,
    "solah": 16, "satrah": 17, "atharah": 18, "unnis": 19, "bees": 20,
    "ikkees": 21, "baees": 22, "teis": 23, "chaubis": 24, "pachchis": 25,
    "pachis": 25, "chhabbis": 26, "sattais": 27, "atthais": 28, "untis": 29,
    "tees": 30, "ikatis": 31, "battis": 32, "taintis": 33, "chautis": 34,
    "paintis": 35, "chhattis": 36, "saintis": 37, "adtis": 38, "untalis": 39,
    "chalis": 40, "pachas": 50, "saath": 60, "sattar": 70, "assi": 80,
    "nabbe": 90, "sau": 100,
    "बीस": 20, "पच्चीस": 25, "तीस": 30, "चालीस": 40, "पचास": 50,
    "साठ": 60, "सत्तर": 70, "अस्सी": 80, "नब्बे": 90, "सौ": 100,
}


def _extract_age(text: str) -> Optional[int]:
    """Extract a realistic patient age (1-120) from digits or spoken English/Hindi number words."""
    raw = (text or "").strip()
    if not raw:
        return None

    # 1. Numeric digits (including e.g. '28', '28yo', '28 yrs', or Unicode Devanagari digits)
    nums = re.findall(r"(?<!\d)(\d{1,3})(?=\s*(?:yo|yrs?|years?|saal)?\b)", raw, flags=re.IGNORECASE)
    if len(nums) == 1:
        val = int(nums[0])
        if 1 <= val <= 120:
            return val

    # 2. Spoken number words (e.g. 'Twenty', 'twenty-five', 'one hundred five', 'bees', 'pachchis')
    low = raw.lower().replace("-", " ")
    raw_tokens = re.findall(r"[a-z\u0900-\u097F0-9]+", low)
    tokens: List[str] = []
    for tok in raw_tokens:
        if tok in _AGE_TENS or tok in _AGE_UNITS or tok in _AGE_INDIC_WORDS or tok == "hundred" or tok.isdigit():
            tokens.append(tok)
            continue
        split_done = False
        for tens_w in _AGE_TENS:
            if tok.startswith(tens_w) and tok[len(tens_w):] in _AGE_UNITS:
                tokens.extend([tens_w, tok[len(tens_w):]])
                split_done = True
                break
        if not split_done:
            tokens.append(tok)

    for tok in tokens:
        if tok in _AGE_INDIC_WORDS and len(tokens) <= 4:
            val = _AGE_INDIC_WORDS[tok]
            if 1 <= val <= 120:
                return val

    # Handle digit-by-digit spoken age like 'two zero' -> 20, 'two eight' -> 28, 'one zero five' -> 105
    digit_words = [t for t in tokens if t in _AGE_UNITS and _AGE_UNITS[t] <= 9]
    if 2 <= len(digit_words) <= 3 and len(digit_words) == len([t for t in tokens if t in _AGE_UNITS or t in _AGE_TENS or t == "hundred" or t.isdigit()]):
        joined_val = int("".join(str(_AGE_UNITS[t]) for t in digit_words))
        if 1 <= joined_val <= 120:
            return joined_val

    current = 0
    found_word_num = False
    for tok in tokens:
        if tok in _AGE_UNITS:
            current += _AGE_UNITS[tok]
            found_word_num = True
        elif tok in _AGE_TENS:
            current += _AGE_TENS[tok]
            found_word_num = True
        elif tok == "hundred":
            current = (current if current > 0 else 1) * 100
            found_word_num = True
        elif tok.isdigit() and found_word_num:
            current += int(tok)
    if found_word_num and 1 <= current <= 120:
        return current
    return None


def _extract_gender(text: str, *, allow_numeric: bool = True) -> Optional[str]:
    """Normalize patient gender selection across English/Hindi keywords and button indices."""
    low = (text or "").strip().lower()
    if not low:
        return None
    tokens = set(re.findall(r"[a-z\u0900-\u097F]+", low))
    if low in ("1", "m") or tokens & {"male", "man", "boy", "gentleman", "purush", "ladka", "mard", "पुरुष", "लड़का", "मर्द"}:
        return "Male"
    if low in ("2", "f") or tokens & {"female", "woman", "girl", "lady", "mahila", "aurat", "ladki", "stri", "महिला", "औरत", "लड़की", "स्त्री"}:
        return "Female"
    if low in ("3", "o") or tokens & {"other", "nonbinary", "prefer", "transgender", "अन्य"}:
        return "Other"
    if allow_numeric and re.fullmatch(r"\s*1\s*", low):
        return "Male"
    return None


def _gender_code(label: str) -> str:
    l = (label or "").strip().lower()
    if l.startswith("m"):
        return "M"
    if l.startswith("f"):
        return "F"
    return "O"


def _prompt_docs_upload(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    channel: str,
    reply_and_save_cb: Callable[..., dict],
) -> dict:
    intake["stage"] = "UPLOAD_DOCS_QR"
    _ensure_mobile_session_row(
        sid,
        patient_name=intake.get("patient_name"),
        patient_phone=intake.get("patient_phone"),
        dept_id=intake.get("dept_id"),
    )
    existing_docs = get_session_uploaded_documents(sid)
    hi = _is_hi(intake.get("lang"))
    if channel == "telegram":
        msg = (
            "कृपया अपना **PDF या फ़ोटो** सीधे यहीं Telegram में भेजें (यह हमारे सर्वर पर सुरक्षित रूप से सेव हो जाएगा)।\n"
            "अपलोड पूरा होने पर **हो गया (Done)** दबाएं, या आगे बढ़ने के लिए **छोड़ें (Skip)** दबाएं।"
            if hi
            else "Please send your **PDF or photo** directly right here in Telegram (it will be saved securely on our server).\n"
            "Tap **Done Uploading** once finished, or **Skip** to proceed."
        )
        qr = [
            {"label": "हो गया (Done)" if hi else "Done Uploading", "value": "Done", "variant": "primary"},
            {"label": "छोड़ें (Skip)" if hi else "Skip", "value": "Skip", "variant": "secondary"},
            *_nav_quick_replies(intake),
        ]
    elif channel == "whatsapp":
        msg = (
            "कृपया अपना **PDF या फ़ोटो** सीधे यहीं WhatsApp में भेजें।\n"
            "पूरा होने पर **Done** (या **1**) लिखें, या छोड़ने के लिए **Skip** (**2**) लिखें।"
            if hi
            else "Please send your **PDF or photo** directly right here in WhatsApp (it will be stored safely on our server).\n"
            "When finished, reply **Done** (or **1**) to review your details, or **Skip** (**2**)."
        )
        qr = [
            {"label": "हो गया (Done)" if hi else "Done Uploading", "value": "Done", "variant": "primary"},
            {"label": "छोड़ें (Skip)" if hi else "Skip", "value": "Skip", "variant": "secondary"},
        ]
    else:
        msg = (
            "आप नीचे दिए गए अटैचमेंट बटन से अपना **PDF या फ़ोटो** अपलोड कर सकते हैं।\n"
            "पूरा होने पर **हो गया (Done)** दबाएं, या **छोड़ें (Skip)** चुनें।"
            if hi
            else "You can upload your **PDF or image** right here in chat using the attachment button below (or scan the upload QR).\n"
            "Tap **Done Uploading** when finished, or **Skip** to continue."
        )
        qr = [
            {"label": "PDF / फ़ोटो अपलोड करें" if hi else "Upload PDF / Image", "value": "__UPLOAD_DOC__", "variant": "primary"},
            {"label": "हो गया (Done)" if hi else "Done Uploading", "value": "Done", "variant": "accent"},
            {"label": "छोड़ें (Skip)" if hi else "Skip", "value": "Skip", "variant": "secondary"},
            *_nav_quick_replies(intake),
        ]
    return reply_and_save_cb(
        sid,
        history,
        msg,
        action="SHOW_DOCUMENT_UPLOAD",
        action_data={
            "session_id": sid,
            "upload_path": f"/mobile-form/upload?session={sid}",
            "docs": existing_docs,
        },
        quick_replies=qr,
        backend="scripted:upload-docs",
        intake_stage="UPLOAD_DOCS_QR",
    )


def _prompt_extra_notes_step(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    reply_and_save_cb: Callable[..., dict],
) -> dict:
    intake["stage"] = "ASK_EXTRA_NOTES"
    lang = str(intake.get("lang") or "en")
    hi = _is_hi(lang)
    current_note = str(intake.get("extra_notes") or "").strip()
    if hi:
        msg = (
            "**अतिरिक्त नोट्स (Extra Notes)** (वैकल्पिक)\n"
            "कृपया डॉक्टर के लिए कोई अतिरिक्त जानकारी लिखें या बोलें (जैसे एलर्जी, चल रही दवाइयाँ, लक्षण या विशेष अनुरोध), "
            "या आगे बढ़ने के लिए **छोड़ें (Skip Extra Notes)** दबाएं।"
        )
        qr = [
            {"label": "अतिरिक्त नोट्स छोड़ें (Skip)", "value": "Skip", "variant": "secondary"},
            {"label": "Qwen से पूछें", "value": "ask qwen extra notes", "variant": "accent"},
            *_nav_quick_replies(intake),
        ]
    else:
        msg = (
            "**Extra Notes** (Optional)\n"
            "Please type or speak any extra notes for your doctor (allergies, current medications, symptoms, or special instructions), "
            "or tap **Skip Extra Notes** to continue."
        )
        qr = [
            {"label": "Skip Extra Notes", "value": "Skip", "variant": "secondary"},
            {"label": "Ask to Qwen", "value": "ask qwen extra notes", "variant": "accent"},
            *_nav_quick_replies(intake),
        ]
    return reply_and_save_cb(
        sid,
        history,
        msg,
        action="ASK_EXTRA_NOTES",
        action_data={"session_id": sid, "current_note": current_note},
        quick_replies=qr,
        backend="scripted:ask-extra-notes",
        intake_stage="ASK_EXTRA_NOTES",
    )


def _render_review_response(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    reply_and_save_cb: Callable[..., dict],
) -> dict:
    picked = intake.get("selected_doctor") or {}
    reg_no = intake.get("reg_number") or _generate_reg_number()
    intake["reg_number"] = reg_no
    intake["stage"] = "REVIEW_DETAILS"
    uploaded = get_session_uploaded_documents(sid)
    intake["uploaded_docs_count"] = len(uploaded)
    lang = str(intake.get("lang") or "en")
    hi = _is_hi(lang)
    doc_names = ", ".join(str(d.get("name", "Doc")) for d in uploaded[:4]) if uploaded else ("कोई नहीं" if hi else "None")
    if len(uploaded) > 4:
        doc_names += f" (+{len(uploaded) - 4} और)" if hi else f" (+{len(uploaded) - 4} more)"

    p_name = intake.get("patient_name") or "-"
    p_age = intake.get("patient_age") or "-"
    p_phone = intake.get("patient_phone") or "-"
    p_gender = intake.get("patient_gender") or "-"
    extra_notes_val = str(intake.get("extra_notes") or "").strip()
    extra_notes_disp = extra_notes_val if extra_notes_val else ("कोई नहीं" if hi else "None")
    doc_name = picked.get("name") or "Specialist"
    dept_name = picked.get("department_name") or intake.get("department") or "General Medicine"
    room_lbl = clean_room_label(picked.get("room_number") or "Room 101")
    fee_disp = picked.get("fee_display") or _format_fee(picked.get("fee") or 35.0)

    if hi:
        g_map = {"Male": "पुरुष (Male)", "Female": "महिला (Female)", "Other": "अन्य (Other)"}
        p_gender_disp = g_map.get(str(p_gender), str(p_gender))
        summary = (
            f"लगभग हो गया! कृपया एक बार अपने विवरण की पुष्टि करें:\n\n"
            f"1. **नाम**: {p_name}\n"
            f"2. **उम्र**: {p_age} वर्ष\n"
            f"3. **फ़ोन**: {p_phone}\n"
            f"4. **लिंग**: {p_gender_disp}\n"
            f"5. **डॉक्टर**: {doc_name} ({dept_name}, {room_lbl} — Rs. {fee_disp})\n"
            f"6. **दस्तावेज़**: {len(uploaded)} संलग्न ({doc_names})\n"
            f"7. **अतिरिक्त नोट्स**: {extra_notes_disp}\n\n"
            f"अपनी रसीद बनाने के लिए **रजिस्ट्रेशन कन्फर्म करें** दबाएं, या कुछ बदलने के लिए **विवरण बदलें** दबाएं।"
        )
    else:
        summary = (
            f"We are almost done! Please confirm your details once:\n\n"
            f"1. **Name**: {p_name}\n"
            f"2. **Age**: {p_age} yrs\n"
            f"3. **Phone**: {p_phone}\n"
            f"4. **Gender**: {p_gender}\n"
            f"5. **Doctor**: {doc_name} ({dept_name}, {room_lbl} — Rs. {fee_disp})\n"
            f"6. **Documents**: {len(uploaded)} attached ({doc_names})\n"
            f"7. **Extra Notes**: {extra_notes_disp}\n\n"
            f"Tap **Confirm & Register** to generate your receipt, or **Edit Details** if you want to change anything."
        )
    return reply_and_save_cb(
        sid,
        history,
        summary,
        action="CONFIRM_REGISTRATION",
        action_data={
            "reg_number": reg_no,
            "patient_name": p_name,
            "patient_age": p_age,
            "patient_phone": p_phone,
            "patient_gender": p_gender,
            "doctor_name": doc_name,
            "department_name": dept_name,
            "room_number": room_lbl,
            "total_fee": picked.get("fee") or 35.0,
            "fee_display": fee_disp,
            "documents_count": len(uploaded),
            "extra_notes": extra_notes_val,
        },
        quick_replies=_review_quick_replies(lang),
        backend="scripted:review-details",
        intake_stage="REVIEW_DETAILS",
    )


def _prompt_after_age_phone_step(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    channel: str,
    wa_phone: str,
    reply_and_save_cb: Callable[..., dict],
    lead_note: str = "",
) -> dict:
    """After age entry: use WhatsApp 'add another number?' check if available, else ask 10-digit phone."""
    clean_wa = re.sub(r"\D", "", str(wa_phone or ""))[-10:]
    prefix = f"{lead_note}\n" if lead_note else ""
    hi = _is_hi(intake.get("lang"))
    if channel == "whatsapp" and len(clean_wa) == 10 and len(set(clean_wa)) > 1:
        intake["wa_detected_phone"] = clean_wa
        intake["stage"] = "WA_PHONE_CHOICE"
        return reply_and_save_cb(
            sid,
            history,
            (
                f"{prefix}आपका WhatsApp नंबर (**{clean_wa}**) हमारे पास है। क्या आप कोई दूसरा 10-अंकीय फ़ोन नंबर जोड़ना चाहते हैं?"
                if hi
                else f"{prefix}We already have your WhatsApp number (**{clean_wa}**). Do you want to add another 10-digit phone number?"
            ),
            quick_replies=[
                {"label": f"यही नंबर रखें ({clean_wa})" if hi else f"Keep {clean_wa}", "value": "No", "variant": "primary"},
                {"label": "दूसरा नंबर जोड़ें" if hi else "Add Another Number", "value": "Yes", "variant": "secondary"},
            ],
            backend="scripted:wa-phone-choice",
            intake_stage="WA_PHONE_CHOICE",
        )
    intake["stage"] = "ASK_PHONE"
    return reply_and_save_cb(
        sid,
        history,
        (
            f"{prefix}कृपया अपना **10-अंकीय मोबाइल नंबर** दर्ज करें (केवल 10 अंक) ताकि रसीद और बारी की सूचना भेजी जा सके।"
            if hi
            else f"{prefix}Please share your **10-digit mobile phone number** (10 digits only) for your receipt and turn alerts."
        ),
        quick_replies=_nav_quick_replies(intake),
        backend="scripted:ask-phone",
        intake_stage="ASK_PHONE",
    )


def _advance_after_name(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    name_val: str,
    reply_and_save_cb: Callable[..., dict],
) -> dict:
    """Accept patient name directly (no per-field Yes/No prompt) and proceed to Age or Review."""
    intake.pop("partial_name_chunks", None)
    intake["patient_name"] = name_val
    if intake.pop("editing_field", None) == "name":
        return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
    intake["stage"] = "ASK_AGE"
    hi = _is_hi(intake.get("lang"))
    return reply_and_save_cb(
        sid,
        history,
        (
            f"नाम दर्ज हो गया: **{name_val}**!\nअब कृपया अपनी **उम्र** बताएं (1–120 वर्ष)।"
            if hi
            else f"Name noted: **{name_val}**!\nNow, please share your **age** (in years, 1–120)."
        ),
        quick_replies=_nav_quick_replies(intake),
        backend="scripted:ask-age",
        intake_stage="ASK_AGE",
    )


def _advance_after_age(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    age_val: int,
    channel: str,
    wa_phone: str,
    reply_and_save_cb: Callable[..., dict],
) -> dict:
    """Accept patient age directly and proceed to Phone (or back to Review when editing)."""
    intake["patient_age"] = age_val
    if intake.pop("editing_field", None) == "age":
        return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
    hi = _is_hi(intake.get("lang"))
    return _prompt_after_age_phone_step(
        sid=sid,
        intake=intake,
        history=history,
        channel=channel,
        wa_phone=wa_phone,
        reply_and_save_cb=reply_and_save_cb,
        lead_note=f"उम्र दर्ज हो गई: **{age_val} वर्ष**!" if hi else f"Age noted: **{age_val} years**!",
    )


def _advance_after_phone(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    phone_val: str,
    reply_and_save_cb: Callable[..., dict],
) -> dict:
    """Accept 10-digit phone directly and proceed to clickable Gender buttons (or Review)."""
    intake["patient_phone"] = phone_val
    if intake.pop("editing_field", None) == "phone":
        return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
    intake["stage"] = "ASK_GENDER"
    hi = _is_hi(intake.get("lang"))
    return reply_and_save_cb(
        sid,
        history,
        (
            f"फ़ोन नंबर **{phone_val}** सेव हो गया!\nकृपया अपना **लिंग (Gender)** चुनें:"
            if hi
            else f"Phone number **{phone_val}** saved!\nPlease select your **gender**:"
        ),
        quick_replies=_gender_stage_quick_replies(intake),
        backend="scripted:ask-gender",
        intake_stage="ASK_GENDER",
    )


def _advance_after_gender(
    *,
    sid: str,
    intake: dict,
    history: List[dict],
    gender_val: str,
    depts: List[dict],
    docs: List[dict],
    reply_and_save_cb: Callable[..., dict],
) -> dict:
    """Accept gender directly and proceed to Doctors / Documents (or Review)."""
    intake["patient_gender"] = gender_val
    if intake.pop("editing_field", None) == "gender":
        return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
    hi = _is_hi(intake.get("lang"))
    if intake.get("selected_doctor") and not intake.get("editing_doctor_preselect"):
        picked = intake["selected_doctor"]
        intake["stage"] = "ASK_UPLOAD_DOCS"
        return reply_and_save_cb(
            sid,
            history,
            (
                f"लिंग: **{gender_val}**! डॉक्टर पहले से चुने गए हैं: **{picked['name']}** ({picked['department_name']})।\n\n"
                f"क्या आप कोई मेडिकल दस्तावेज़ (PDF या फ़ोटो) जोड़ना चाहते हैं?"
                if hi
                else f"Gender: **{gender_val}**! Doctor already chosen: **{picked['name']}** ({picked['department_name']}).\n\n"
                f"Do you want to add any medical documents (PDF or image)?"
            ),
            quick_replies=_upload_ask_stage_quick_replies(intake),
            backend="scripted:ask-upload-docs",
            intake_stage="ASK_UPLOAD_DOCS",
        )
    intake["stage"] = "CHOOSE_DOCTOR"
    intake["showing_all_doctors"] = True
    roster = build_doctor_roster(depts, docs, show_all=True)
    return reply_and_save_cb(
        sid,
        history,
        _format_roster_reply(
            roster,
            f"लिंग: **{gender_val}**! कृपया नीचे दिए गए डॉक्टरों में से चुनें:"
            if hi
            else f"Gender: **{gender_val}**! Please select a doctor below:",
        ),
        action="SHOW_DOCTORS_LIST",
        action_data=roster,
        quick_replies=_nav_quick_replies(intake),
        backend="scripted:doctor-roster",
        intake_stage="CHOOSE_DOCTOR",
    )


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
    Omnichannel assistant state machine:
      - MAIN_MENU: Booking / See Existing Status / Check Doctors
      - Booking: STRICTLY scripted (ZERO Qwen) -> Name -> Age -> Phone (WhatsApp aware) -> Gender -> Doctors -> Documents (PDF/photo upload) -> Review & Change (1..6) -> Register + Receipt PDF/QR
      - See Existing Status: QR receipt PDF/image lookup + Qwen assistant
      - Check Doctors: Live hospital catalog + Qwen assistant
    """
    intake: dict = sess_data.setdefault("intake", {})
    stage: str = intake.get("stage") or "MAIN_MENU"
    text = (user_message or "").strip()
    lower = text.lower()
    channel = str((screen_context or {}).get("channel") or "web").lower()
    use_qwen = not bool((screen_context or {}).get("manual_mode") or sess_data.get("manual_mode"))
    cls = medical_classify(text)
    if not intake.get("lang_locked") and cls.get("lang") in ("hi", "hinglish"):
        intake["lang"] = cls["lang"]
    lang = intake.get("lang") or cls.get("lang") or "en"
    hi = _is_hi(lang)

    # Global menu / restart / language triggers (never touch Qwen)
    if lower in ("language", "change language", "bhasha", "lang", "/lang", "/language") or any(
        w in text for w in ("भाषा", "भाषा बदलें")
    ):
        intake["stage"] = "ASK_LANGUAGE"
        return reply_and_save_cb(
            sid,
            history,
            _language_prompt_text(),
            quick_replies=LANGUAGE_QUICK_REPLIES,
            backend="scripted:ask-language",
            intake_stage="ASK_LANGUAGE",
        )

    if lower in ("hindi", "hindii", "speak hindi", "switch to hindi", "use hindi", "hindi please") or text.strip() in ("हिंदी", "हिन्दी", "हिंदी (Hindi)", "हिन्दी (Hindi)"):
        intake["lang"] = "hi"
        intake["lang_locked"] = True
        sess_data["preferred_lang"] = "hi-IN"
        if stage in ("ASK_LANGUAGE", "START", ""):
            intake["stage"] = "MAIN_MENU"
        cur_next = intake.get("stage") or "MAIN_MENU"
        return reply_and_save_cb(
            sid,
            history,
            _menu_reply_text("hi") if cur_next == "MAIN_MENU" else "ठीक है, अब पूरी वेबसाइट और सहायक हिंदी में सक्रिय है। आप आगे बोल या लिख सकते हैं।",
            action="SET_LANGUAGE",
            action_data={"speech_lang": "hi-IN", "lang": "hi", "label": "Hindi (हिंदी)"},
            quick_replies=_menu_quick_replies("hi") if cur_next == "MAIN_MENU" else _nav_quick_replies(intake),
            backend="scripted:set-language-hi",
            intake_stage=cur_next,
        )

    if lower in ("english", "speak english", "switch to english", "use english", "english please"):
        intake["lang"] = "en"
        intake["lang_locked"] = True
        sess_data["preferred_lang"] = "en-IN"
        if stage in ("ASK_LANGUAGE", "START", ""):
            intake["stage"] = "MAIN_MENU"
        cur_next = intake.get("stage") or "MAIN_MENU"
        return reply_and_save_cb(
            sid,
            history,
            _menu_reply_text("en") if cur_next == "MAIN_MENU" else "Okay, language switched back to English across the website and assistant.",
            action="SET_LANGUAGE",
            action_data={"speech_lang": "en-IN", "lang": "en", "label": "English"},
            quick_replies=_menu_quick_replies("en") if cur_next == "MAIN_MENU" else _nav_quick_replies(intake),
            backend="scripted:set-language-en",
            intake_stage=cur_next,
        )

    _is_explicit_main_menu_btn = lower in ("main menu", "/menu") or any(w in text for w in ("मुख्य मेनू", "मेनू"))
    _is_in_active_flow = stage not in ("MAIN_MENU", "START", "COMPLETED", "ASK_LANGUAGE")
    _is_soft_start_cmd = lower in ("start", "/start", "restart", "home", "menu", "begin")

    if _is_in_active_flow and _is_soft_start_cmd and not _is_explicit_main_menu_btn:
        # Preserve active session instead of wiping the user's progress on accidental "start"/"restart"
        return reply_and_save_cb(
            sid,
            history,
            (
                "आपका सत्र पहले से सक्रिय है — जहाँ आपने छोड़ा था वहीं से जारी रखें। (बाहर निकलने के लिए मुख्य मेनू दबाएं।)"
                if hi
                else "Your session is already active — continuing right where you left off. (Tap Main Menu only if you want to exit.)"
            ),
            quick_replies=_nav_quick_replies(intake),
            backend="scripted:session-preserved",
            intake_stage=stage,
        )

    if _wants_restart(text) or _is_explicit_main_menu_btn or (not _is_in_active_flow and lower in ("menu", "home", "start", "/menu")):
        preserved_note = str(intake.get("extra_notes") or "").strip()
        sess_data["intake"] = {
            "stage": "MAIN_MENU",
            "lang": lang,
            "lang_locked": bool(intake.get("lang_locked")),
            **({"extra_notes": preserved_note} if preserved_note else {}),
        }
        return reply_and_save_cb(
            sid,
            history,
            _menu_reply_text(lang),
            quick_replies=_menu_quick_replies(lang),
            backend="scripted:main-menu",
            intake_stage="MAIN_MENU",
        )

    # Global Ask Qwen Symptom Review triggers + Action Buttons ("Add as Note to Doctor" / "Add More Details")
    if text == "__ADD_MORE_DETAILS__" or lower in ("add more details", "more details", "और विवरण जोड़ें"):
        intake["stage"] = "QWEN_ADD_DETAILS"
        return reply_and_save_cb(
            sid,
            history,
            (
                "कृपया और विवरण लिखें या बोलें (जैसे कितने दिन से है, बुखार कितना है, कोई एलर्जी या ली गई दवाई):"
                if hi
                else "Please type or speak more details (how many days, severity, medications taken, or allergies):"
            ),
            quick_replies=[
                {"label": "Keep Current Note & Add to Doctor" if not hi else "वर्तमान नोट डॉक्टर को जोड़ें", "value": "Add as Note to Doctor", "variant": "primary"},
                *_nav_quick_replies(intake),
            ],
            backend="scripted:qwen-add-details",
            intake_stage="QWEN_ADD_DETAILS",
        )

    if text == "__ADD_AS_DOCTOR_NOTE__" or lower in ("add as note to doctor", "add note to doctor", "add this as note to doctor", "डॉक्टर के लिए नोट जोड़ें"):
        draft_note = str(intake.get("qwen_review_note") or intake.get("problem_text") or "").strip()
        if not draft_note:
            draft_note = "Symptom note requested via Qwen assistant"
        tok_updated = _attach_doctor_note_to_db(sess_data, intake, draft_note)
        return_to = str(intake.pop("qwen_return_stage", "") or "")
        has_all_core = bool(
            intake.get("patient_name")
            and intake.get("patient_age")
            and intake.get("patient_phone")
            and intake.get("selected_doctor")
        )
        if return_to in ("ASK_EXTRA_NOTES", "REVIEW_DETAILS", "CONFIRM_REGISTRATION") or has_all_core:
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

        # Resume in-progress booking or advance directly into booking (never wipe/reset back to MAIN_MENU!)
        saved_note_banner = (
            f"डॉक्टर के लिए नोट सुरक्षित: **{draft_note}**\n\n"
            if hi
            else f"Saved as **Note to Doctor**: {draft_note}\n\n"
        )
        if not intake.get("patient_name"):
            intake["stage"] = "ASK_NAME"
            return reply_and_save_cb(
                sid,
                history,
                saved_note_banner + (
                    "आइए आपकी बुकिंग पूरी करें — कृपया अपना **पूरा नाम** (पहला और अंतिम नाम) बताएं।"
                    if hi
                    else "Let's continue your booking so this note attaches to your visit — please share your **full name** (first and last name)."
                ),
                action="DOCTOR_NOTE_SAVED",
                action_data={"note": draft_note, "token_number": tok_updated},
                quick_replies=_nav_quick_replies(intake),
                backend="qwen+doctor_note_saved",
                intake_stage="ASK_NAME",
            )
        if not intake.get("patient_age"):
            intake["stage"] = "ASK_AGE"
            return reply_and_save_cb(sid, history, saved_note_banner + ("कृपया अपनी **उम्र** (1–120) बताएं:" if hi else "Please share your **age** (1–120 years):"), action="DOCTOR_NOTE_SAVED", action_data={"note": draft_note}, quick_replies=_nav_quick_replies(intake), backend="qwen+doctor_note_saved", intake_stage="ASK_AGE")
        if not intake.get("patient_phone"):
            intake["stage"] = "ASK_PHONE"
            return reply_and_save_cb(sid, history, saved_note_banner + ("कृपया अपना **10-अंकीय फ़ोन नंबर** दर्ज करें:" if hi else "Please enter your **10-digit mobile number**:"), action="DOCTOR_NOTE_SAVED", action_data={"note": draft_note}, quick_replies=_nav_quick_replies(intake), backend="qwen+doctor_note_saved", intake_stage="ASK_PHONE")
        if not intake.get("selected_doctor"):
            roster = build_doctor_roster(depts, docs, show_all=True)
            intake["stage"] = "CHOOSE_DOCTOR"
            return reply_and_save_cb(sid, history, saved_note_banner + ("कृपया नीचे से अपना डॉक्टर चुनें:" if hi else "Please pick your doctor from the list below:"), action="SHOW_DOCTORS_LIST", action_data=roster, quick_replies=_nav_quick_replies(intake), backend="qwen+doctor_note_saved", intake_stage="CHOOSE_DOCTOR")
        return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

    if stage == "QWEN_ADD_DETAILS":
        prev_raw = str(intake.get("qwen_raw_symptoms") or intake.get("problem_text") or "").strip()
        merged_raw = f"{prev_raw}. Extra details: {text}".strip(". ")
        intake["qwen_raw_symptoms"] = merged_raw
        rev_txt, note_draft, d_id, d_name, b_tag = _build_qwen_symptom_review(
            raw_symptoms=merged_raw,
            depts=depts,
            docs=docs,
            history=history,
            lang=lang,
            hf_api_token=hf_api_token,
            use_qwen=use_qwen,
        )
        intake["qwen_review_note"] = note_draft
        if not intake.get("selected_doctor"):
            intake["dept_id"] = d_id
            intake["department"] = d_name
        intake["stage"] = "QWEN_SYMPTOM_REVIEW"
        return reply_and_save_cb(
            sid,
            history,
            rev_txt,
            action="QWEN_REVIEW_READY",
            action_data={"note_draft": note_draft, "department": d_name, "dept_id": d_id},
            quick_replies=[
                {"label": "Add as Note to Doctor" if not hi else "डॉक्टर के लिए नोट जोड़ें", "value": "Add as Note to Doctor", "variant": "primary"},
                {"label": "Add More Details" if not hi else "और विवरण जोड़ें", "value": "Add More Details", "variant": "accent"},
                *_nav_quick_replies(intake),
            ],
            backend=b_tag,
            intake_stage="QWEN_SYMPTOM_REVIEW",
        )

    if lower in ("ask qwen", "ask to qwen", "ask qwen symptom review", "qwen review", "qwen") or lower.startswith(("ask qwen ", "ask to qwen ")) or stage in ("ASK_QWEN_SYMPTOMS", "QWEN_SYMPTOM_REVIEW"):
        if stage in ("ASK_QWEN_SYMPTOMS", "QWEN_SYMPTOM_REVIEW") and lower in ("back", "skip"):
            ret = intake.pop("qwen_return_stage", "")
            if ret == "ASK_EXTRA_NOTES":
                return _prompt_extra_notes_step(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
            if ret in ("REVIEW_DETAILS", "CONFIRM_REGISTRATION"):
                return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
            intake["stage"] = "MAIN_MENU"
            return reply_and_save_cb(sid, history, _menu_reply_text(lang), quick_replies=_menu_quick_replies(lang), backend="scripted:main-menu", intake_stage="MAIN_MENU")

        if stage not in ("ASK_QWEN_SYMPTOMS", "QWEN_SYMPTOM_REVIEW", "QWEN_ADD_DETAILS", "MAIN_MENU", "START", "COMPLETED", "ASK_LANGUAGE"):
            intake["qwen_return_stage"] = stage

        symptom_payload = ""
        if stage in ("ASK_QWEN_SYMPTOMS", "QWEN_SYMPTOM_REVIEW") and lower not in ("ask qwen", "ask to qwen"):
            symptom_payload = text
        elif lower.startswith("ask qwen ") and "extra notes" not in lower:
            symptom_payload = text[9:].strip()
        elif lower.startswith("ask to qwen "):
            rest = text[12:].strip()
            symptom_payload = str(intake.get("problem_text") or "").strip() if "using the hospital database" in rest.lower() else rest
        if not symptom_payload:
            intake["stage"] = "ASK_QWEN_SYMPTOMS"
            return reply_and_save_cb(
                sid,
                history,
                (
                    "**Qwen लक्षण समीक्षा (Ask Qwen):**\nकृपया अपने लक्षण लिखें या बोलें (जैसे `efever andgas`, `बुखार और पेट दर्द`, `गले में खराश`), मैं समझकर डॉक्टर के लिए समीक्षा तैयार कर दूँगा।"
                    if hi
                    else "**Ask Qwen (Clinical Symptom Review):**\nTell me your symptoms in your own words (even with spelling mistakes like `efever andgas`, `chest heaviness`, etc.) and I will understand, review them, and prepare a **Note to Doctor**."
                ),
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:ask-qwen-symptoms",
                intake_stage="ASK_QWEN_SYMPTOMS",
            )
        intake["qwen_raw_symptoms"] = symptom_payload
        rev_txt, note_draft, d_id, d_name, b_tag = _build_qwen_symptom_review(
            raw_symptoms=symptom_payload,
            depts=depts,
            docs=docs,
            history=history,
            lang=lang,
            hf_api_token=hf_api_token,
            use_qwen=use_qwen,
        )
        intake["qwen_review_note"] = note_draft
        if not intake.get("selected_doctor"):
            intake["dept_id"] = d_id
            intake["department"] = d_name
        intake["stage"] = "QWEN_SYMPTOM_REVIEW"
        return reply_and_save_cb(
            sid,
            history,
            rev_txt,
            action="QWEN_REVIEW_READY",
            action_data={"note_draft": note_draft, "department": d_name, "dept_id": d_id},
            quick_replies=[
                {"label": "Add as Note to Doctor" if not hi else "डॉक्टर के लिए नोट जोड़ें", "value": "Add as Note to Doctor", "variant": "primary"},
                {"label": "Add More Details" if not hi else "और विवरण जोड़ें", "value": "Add More Details", "variant": "accent"},
                *_nav_quick_replies(intake),
            ],
            backend=b_tag,
            intake_stage="QWEN_SYMPTOM_REVIEW",
        )

    # Global Permanent Cancel & Erase Appointment Handler (works from Menu Button, Receipt Button, Status Card, WhatsApp & Telegram)
    m_confirm_cancel = re.match(r"^confirm_cancel[:\s]+([A-Za-z0-9\-_]+)$", text, re.IGNORECASE)
    if m_confirm_cancel or (stage == "CANCEL_CONFIRM" and _is_yes(text, cls)):
        target_lookup = (
            m_confirm_cancel.group(1).strip()
            if m_confirm_cancel
            else str(intake.get("cancel_target_id") or "")
        )
        from app.services.queue_service import queue_service
        purged = queue_service.purge_ticket_completely(target_lookup)
        intake.pop("cancel_target_id", None)
        intake.pop("status_ticket_id", None)
        if (sess_data.get("last_ticket") or {}).get("ticket_id") == (purged or {}).get("ticket_id"):
            sess_data.pop("last_ticket", None)
            sess_data.pop("last_ticket_id", None)
        sess_data["booked_tickets"] = [
            bt for bt in (sess_data.get("booked_tickets") or [])
            if bt.get("ticket_id") != (purged or {}).get("ticket_id")
        ]
        sess_data["intake"] = {"stage": "MAIN_MENU", "lang": lang, "lang_locked": bool(intake.get("lang_locked"))}
        if purged:
            msg_done = (
                f"बुकिंग रद्द कर दी गई! टोकन **{purged['token_number']}** ({purged['patient_name']}) और इसके सभी रिकॉर्ड डेटाबेस से स्थायी रूप से हटा दिए गए हैं।"
                if hi
                else f"Appointment Cancelled! Token **{purged['token_number']}** ({purged['patient_name']}) and all database/CSV/cloud records have been **permanently erased** as if it never existed."
            )
        else:
            msg_done = "No matching active record remained in the database (already removed)."
        return reply_and_save_cb(
            sid,
            history,
            msg_done,
            action="TICKET_CANCELLED",
            action_data=purged or {"lookup": target_lookup},
            quick_replies=_menu_quick_replies(lang),
            backend="scripted:ticket-purged",
            intake_stage="MAIN_MENU",
        )

    m_cancel_cmd = re.match(r"^(?:cancel|cancel booking|cancel appointment)[:\s]+([A-Za-z0-9\-_]+)$", text, re.IGNORECASE)
    wants_cancel_now = (
        bool(m_cancel_cmd)
        or (stage in ("MAIN_MENU", "START", "COMPLETED", "STATUS_ACTIVE") and (
            lower in ("4", "option 4", "cancel", "cancel booking", "cancel appointment", "delete booking", "delete ticket")
            or any(w in text for w in ("रद्द", "कैंसल"))
        ))
        or stage == "CANCEL_WAIT_TOKEN"
    )
    if wants_cancel_now:
        if stage == "CANCEL_CONFIRM" and _is_no(text, cls):
            intake["stage"] = "MAIN_MENU"
            return reply_and_save_cb(
                sid,
                history,
                "Your booking was **not** cancelled.",
                quick_replies=_menu_quick_replies(lang),
                backend="scripted:cancel-aborted",
                intake_stage="MAIN_MENU",
            )
        lookup_val = ""
        if m_cancel_cmd:
            lookup_val = m_cancel_cmd.group(1).strip()
        elif stage == "CANCEL_WAIT_TOKEN":
            lookup_val = text.strip()
        else:
            wa_phone = re.sub(r"\D", "", str((screen_context or {}).get("patient_phone") or ""))[-10:]
            lookup_val = str(
                intake.get("status_ticket_id")
                or (sess_data.get("last_ticket") or {}).get("ticket_id")
                or sess_data.get("last_ticket_id")
                or wa_phone
                or ""
            ).strip()

        from app.services.queue_service import queue_service
        t_found = queue_service.get_ticket(lookup_val) if lookup_val else None
        if not t_found:
            intake["stage"] = "CANCEL_WAIT_TOKEN"
            return reply_and_save_cb(
                sid,
                history,
                (
                    "बुकिंग रद्द करने और सभी रिकॉर्ड मिटाने के लिए कृपया अपना **टोकन नंबर** (जैसे `GEN-101`) या **10-अंकीय फ़ोन नंबर** लिखें।"
                    if hi
                    else "Please share your **Token Number** (e.g. `GEN-101`) or **10-digit Phone Number** to cancel and permanently erase your booking."
                ),
                quick_replies=[{"label": "Main Menu" if not hi else "मुख्य मेनू", "value": "main menu", "variant": "secondary"}],
                backend="scripted:cancel-prompt-token",
                intake_stage="CANCEL_WAIT_TOKEN",
            )
        intake["stage"] = "CANCEL_CONFIRM"
        intake["cancel_target_id"] = t_found.ticket_id
        return reply_and_save_cb(
            sid,
            history,
            (
                f"क्या आप वाकई टोकन **{t_found.token_number}** ({t_found.patient_name} — {t_found.doctor_name}) को रद्द करके डेटाबेस से स्थायी रूप से मिटाना चाहते हैं?"
                if hi
                else f"Are you sure you want to permanently cancel & erase Token **{t_found.token_number}** ({t_found.patient_name} — {t_found.doctor_name}) from the database?"
            ),
            action="CANCEL_CONFIRM",
            action_data={"ticket_id": t_found.ticket_id, "token_number": t_found.token_number},
            quick_replies=[
                {"label": "Confirm Cancel & Erase" if not hi else "हाँ, रद्द करें और मिटाएँ", "value": f"confirm_cancel {t_found.ticket_id}", "variant": "danger"},
                {"label": "Keep Booking" if not hi else "बुकिंग रखें", "value": "main menu", "variant": "secondary"},
            ],
            backend="scripted:cancel-confirm",
            intake_stage="CANCEL_CONFIRM",
        )

    # ── QUESTION 0: LANGUAGE (English / Hindi) ──
    if stage == "ASK_LANGUAGE":
        chosen_lang = _extract_language_choice(text)
        if chosen_lang in ("en", "hi"):
            intake["lang"] = chosen_lang
            intake["lang_locked"] = True
            sess_data["preferred_lang"] = "hi-IN" if chosen_lang == "hi" else "en-IN"
            intake["stage"] = "MAIN_MENU"
            return reply_and_save_cb(
                sid,
                history,
                _menu_reply_text(chosen_lang),
                action="SET_LANGUAGE",
                action_data={
                    "speech_lang": "hi-IN" if chosen_lang == "hi" else "en-IN",
                    "lang": chosen_lang,
                    "label": "Hindi (हिंदी)" if chosen_lang == "hi" else "English",
                },
                quick_replies=_menu_quick_replies(chosen_lang),
                backend="scripted:main-menu",
                intake_stage="MAIN_MENU",
            )
        # Allow impatient users typing book/register/status/doctors directly from Question 0
        if any(
            w in lower
            for w in (
                "book", "booking", "appointment", "register", "registration",
                "new patient", "guided registration", "status", "doctor", "doctors",
            )
        ) or any(
            w in text for w in ("बुक", "बुकिंग", "अपॉइंटमेंट", "रजिस्ट्रेशन", "स्टेटस", "डॉक्टर")
        ):
            stage = "MAIN_MENU"
            intake["stage"] = "MAIN_MENU"
        else:
            return reply_and_save_cb(
                sid,
                history,
                _language_prompt_text(),
                quick_replies=LANGUAGE_QUICK_REPLIES,
                backend="scripted:ask-language",
                intake_stage="ASK_LANGUAGE",
            )

    # Global helper: open booking / status / doctors from top-level states
    if stage in ("MAIN_MENU", "START", "COMPLETED"):
        if (
            lower in ("1", "option 1")
            or any(w in lower for w in ("book", "booking", "appointment", "register", "registration", "new patient", "guided registration"))
            or any(w in text for w in ("बुक", "अपॉइंटमेंट", "बुकिंग", "रजिस्ट्रेशन"))
        ):
            preserved_note = str(intake.get("extra_notes") or "").strip()
            sess_data["intake"] = {
                "stage": "ASK_NAME",
                "lang": lang,
                "lang_locked": bool(intake.get("lang_locked")),
                **({"extra_notes": preserved_note} if preserved_note else {}),
            }
            return reply_and_save_cb(
                sid,
                history,
                (
                    "बिल्कुल! आइए आपकी **बुकिंग** शुरू करते हैं।\nकृपया अपना **पूरा नाम** (पहला और अंतिम नाम) बताएं।"
                    if hi
                    else "Sure, let's start your **booking**!\nPlease share your **full name** (first and last name)."
                ),
                quick_replies=[{"label": "मुख्य मेनू" if hi else "Main Menu", "value": "main menu", "variant": "secondary"}],
                backend="scripted:ask-name",
                intake_stage="ASK_NAME",
            )

        if (
            lower in ("2", "option 2")
            or any(w in lower for w in ("status", "existing", "my ticket", "check ticket", "track", "receipt qr"))
            or any(w in text for w in ("स्टेटस", "रसीद", "टोकन"))
        ):
            # Check if an ID/token was passed inline (never match bare menu option "2")
            inline_tok = None
            from app.services.receipt_qr_service import extract_lookup_key_from_text, lookup_ticket_and_queue_info, answer_status_with_qwen
            stripped_q = re.sub(r"\b(?:status|existing|check|see|track|my|ticket|token|receipt|please)\b", "", text, flags=re.IGNORECASE).strip()
            if stripped_q and lower not in ("2", "option 2"):
                inline_tok = extract_lookup_key_from_text(stripped_q)
            if inline_tok:
                tck, qinfo = lookup_ticket_and_queue_info(inline_tok)
                if tck:
                    intake["stage"] = "STATUS_ACTIVE"
                    intake["status_ticket_id"] = tck.ticket_id
                    ans, btag = answer_status_with_qwen(
                        ticket=tck, queue_info=qinfo, user_query=text, history=history, lang=lang, hf_api_token=hf_api_token, use_qwen=use_qwen
                    )
                    return reply_and_save_cb(
                        sid,
                        history,
                        ans,
                        action="TICKET_STATUS",
                        action_data={"ticket": tck.model_dump() if hasattr(tck, "model_dump") else {}, "queue_info": qinfo},
                        quick_replies=[
                            {"label": "Refresh Status", "value": tck.token_number, "variant": "accent"},
                            {"label": "Cancel Appointment", "value": f"cancel {tck.ticket_id}", "variant": "danger"},
                            {"label": "Upload Another Receipt", "value": "__UPLOAD_RECEIPT__", "variant": "secondary"},
                            {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
                        ],
                        backend=btag,
                        intake_stage="STATUS_ACTIVE",
                    )

            intake["stage"] = "STATUS_WAIT_RECEIPT"
            last_t = sess_data.get("last_ticket") or {}
            qr_opts = [
                {"label": "Upload Receipt PDF / Photo", "value": "__UPLOAD_RECEIPT__", "variant": "primary"},
            ]
            if last_t.get("token_number"):
                qr_opts.append({"label": f"Check {last_t['token_number']}", "value": str(last_t["token_number"]), "variant": "accent"})
            qr_opts.append({"label": "Main Menu", "value": "main menu", "variant": "secondary"})
            return reply_and_save_cb(
                sid,
                history,
                (
                    "कृपया यहीं चैट में अपनी **PDF रसीद** या **रसीद QR फ़ोटो** भेजें ताकि मैं उसका QR स्कैन कर सकूँ, या अपना टोकन नंबर (जैसे `GEN-106`) / 10-अंकीय फ़ोन नंबर लिखें।"
                    if hi
                    else "Please upload/send your **PDF receipt** or **receipt QR photo** right here in chat so I can scan its QR code, or type your Ticket ID / Token (e.g. `GEN-106`) or 10-digit Phone Number."
                ),
                action="PROMPT_RECEIPT_UPLOAD",
                action_data={"session_id": sid, "purpose": "status_receipt"},
                quick_replies=qr_opts,
                backend="scripted:status-prompt",
                intake_stage="STATUS_WAIT_RECEIPT",
            )

        if (
            lower in ("3", "option 3")
            or any(w in lower for w in ("doctor", "doctors", "specialist", "check doctor", "fee", "fees", "schedule"))
            or any(w in text for w in ("डॉक्टर", "फीस", "शुल्क"))
        ):
            from app.services.receipt_qr_service import answer_doctors_with_qwen
            intake["stage"] = "CHECK_DOCTORS_AI"
            doc_reply, roster, btag = answer_doctors_with_qwen(
                user_query=text if lower not in ("3", "option 3", "check doctors", "doctors") else "List our available hospital doctors, specialties, rooms, fees, and wait times.",
                depts=depts,
                docs=docs,
                history=history,
                lang=lang,
                hf_api_token=hf_api_token,
                use_qwen=use_qwen,
            )
            return reply_and_save_cb(
                sid,
                history,
                doc_reply,
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                quick_replies=[
                    {"label": "अपॉइंटमेंट बुक करें" if hi else "Book Appointment", "value": "1", "variant": "primary"},
                    {"label": "मौजूदा स्टेटस देखें" if hi else "See Existing Status", "value": "2", "variant": "accent"},
                    {"label": "मुख्य मेनू" if hi else "Main Menu", "value": "main menu", "variant": "secondary"},
                ],
                backend=btag,
                intake_stage="CHECK_DOCTORS_AI",
            )

        # COMPLETED memory shortcut for receipt/token queries
        if stage == "COMPLETED":
            booked = sess_data.get("booked_tickets") or []
            if booked and any(w in lower for w in ("receipt", "token", "room", "bill", "pdf", "qr", "ticket")):
                last = booked[-1]
                return reply_and_save_cb(
                    sid,
                    history,
                    (
                        f"आपकी बुकिंग कन्फर्म है: टोकन **{last.get('token_number')}**, डॉक्टर **{last.get('doctor_name')}** ({clean_room_label(last.get('room_number'))}), बिल **Rs. {_format_fee(last.get('total_fee'))}**।"
                        if hi
                        else f"Your booking is confirmed: Token **{last.get('token_number')}** with **{last.get('doctor_name')}** ({clean_room_label(last.get('room_number'))}), Bill **Rs. {_format_fee(last.get('total_fee'))}**."
                    ),
                    action="BOOK_TICKET",
                    action_data=last,
                    quick_replies=_menu_quick_replies(lang),
                    backend="scripted:memory-recall",
                    intake_stage="COMPLETED",
                )

        # Default menu presentation on MAIN_MENU / START
        intake["stage"] = "MAIN_MENU"
        return reply_and_save_cb(
            sid,
            history,
            _menu_reply_text(lang),
            quick_replies=_menu_quick_replies(lang),
            backend="scripted:main-menu",
            intake_stage="MAIN_MENU",
        )

    # ── FLOW 2: SEE EXISTING STATUS (QR Receipt / Token + Qwen) ──
    if stage in ("STATUS_WAIT_RECEIPT", "STATUS_ACTIVE"):
        if lower in ("book", "booking", "book appointment", "1"):
            sess_data["intake"] = {"stage": "ASK_NAME", "lang": lang}
            return reply_and_save_cb(
                sid,
                history,
                "Sure, let's start your **booking**! Please share your **full name** (first and last name).",
                quick_replies=_nav_quick_replies(),
                backend="scripted:ask-name",
                intake_stage="ASK_NAME",
            )
        from app.services.receipt_qr_service import answer_status_with_qwen, lookup_ticket_and_queue_info

        wa_or_tg_phone = re.sub(r"\D", "", str((screen_context or {}).get("patient_phone") or ""))[-10:]
        lookup_input = text
        if lower in ("use my last ticket", "my last ticket", "last ticket", "last", "refresh", "refresh status"):
            lookup_input = str(intake.get("status_ticket_id") or (sess_data.get("last_ticket") or {}).get("ticket_id") or "")

        tck, qinfo = lookup_ticket_and_queue_info(
            lookup_input,
            session_last_ticket_id=intake.get("status_ticket_id") if stage == "STATUS_ACTIVE" else None,
            fallback_phone=wa_or_tg_phone if ("my " in lower or "check my" in lower) else None,
        )
        if not tck:
            intake["stage"] = "STATUS_WAIT_RECEIPT"
            return reply_and_save_cb(
                sid,
                history,
                "I couldn't find a ticket matching that yet. Please upload your **PDF receipt** / **receipt QR photo** in chat, or type your exact Token Number (e.g. `GEN-106`) or 10-digit Phone Number.",
                action="PROMPT_RECEIPT_UPLOAD",
                action_data={"session_id": sid, "purpose": "status_receipt"},
                quick_replies=[
                    {"label": "Upload Receipt PDF / Photo", "value": "__UPLOAD_RECEIPT__", "variant": "primary"},
                    {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
                ],
                backend="status:not-found",
                intake_stage="STATUS_WAIT_RECEIPT",
            )

        intake["stage"] = "STATUS_ACTIVE"
        intake["status_ticket_id"] = tck.ticket_id
        ans, btag = answer_status_with_qwen(
            ticket=tck,
            queue_info=qinfo,
            user_query=text,
            history=history,
            lang=lang,
            hf_api_token=hf_api_token,
            use_qwen=use_qwen,
        )
        return reply_and_save_cb(
            sid,
            history,
            ans,
            action="TICKET_STATUS",
            action_data={"ticket": tck.model_dump() if hasattr(tck, "model_dump") else {}, "queue_info": qinfo},
            quick_replies=[
                {"label": "Refresh Status", "value": tck.token_number, "variant": "accent"},
                {"label": "Cancel Appointment", "value": f"cancel {tck.ticket_id}", "variant": "danger"},
                {"label": "Upload Another Receipt", "value": "__UPLOAD_RECEIPT__", "variant": "secondary"},
                {"label": "Book Another", "value": "book", "variant": "primary"},
                {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
            ],
            backend=btag,
            intake_stage="STATUS_ACTIVE",
        )

    # ── FLOW 3: CHECK DOCTORS (Live DB + Qwen) ──
    if stage == "CHECK_DOCTORS_AI":
        if lower in ("book", "booking", "book appointment", "book now"):
            sess_data["intake"] = {"stage": "ASK_NAME", "lang": lang}
            return reply_and_save_cb(
                sid,
                history,
                "Great! Let's start your **booking**.\nPlease share your **full name** (first and last name).",
                quick_replies=_nav_quick_replies(),
                backend="scripted:ask-name",
                intake_stage="ASK_NAME",
            )
        if lower in ("status", "see existing status", "existing status", "check status"):
            intake["stage"] = "STATUS_WAIT_RECEIPT"
            return reply_and_save_cb(
                sid,
                history,
                "Please upload your **PDF receipt / QR photo** in chat or type your Token Number / 10-digit phone.",
                action="PROMPT_RECEIPT_UPLOAD",
                action_data={"session_id": sid, "purpose": "status_receipt"},
                quick_replies=[
                    {"label": "Upload Receipt PDF / Photo", "value": "__UPLOAD_RECEIPT__", "variant": "primary"},
                    {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
                ],
                backend="scripted:status-prompt",
                intake_stage="STATUS_WAIT_RECEIPT",
            )
        from app.services.ai_voice.db_qa_engine import answer_public_db_question, looks_like_informational_question
        from app.services.queue_service import queue_service

        is_info_q = looks_like_informational_question(text)
        # Check if user picked a doctor right from the doctor cards ("1", "Dr. Amit Sharma", "book Dr. Priya")
        # Never hijack informational questions ("What is the room and wait time of Dr. Priya Patel?") into ASK_NAME
        if not is_info_q:
            all_roster = build_doctor_roster(depts, docs, show_all=True)
            picked_from_ai = _match_doctor_selection(text, all_roster)
            if picked_from_ai and picked_from_ai.get("is_available", True):
                sess_data["intake"] = {
                    "stage": "ASK_NAME",
                    "lang": lang,
                    "selected_doctor": picked_from_ai,
                    "dept_id": picked_from_ai["department_id"],
                    "department": picked_from_ai["department_name"],
                }
                return reply_and_save_cb(
                    sid,
                    history,
                    f"Got it — we'll book you with **{picked_from_ai['name']}** ({picked_from_ai['department_name']}).\n"
                    f"First, please share your **full name** (first and last name).",
                    quick_replies=_nav_quick_replies(),
                    backend="scripted:ask-name",
                    intake_stage="ASK_NAME",
                )

        # Direct answers for health packages/combos or live queue questions while browsing doctors
        if (
            is_info_q
            and (
                any(k in lower for k in ("combo", "combos", "package", "packages", "wellness", "queue", "waiting", "how many patient"))
                or any(w in text for w in ("पैकेज", "कॉम्बो", "कतार", "मरीज"))
            )
        ):
            live_combos = [c.model_dump() if hasattr(c, "model_dump") else vars(c) for c in getattr(queue_service, "health_combos", {}).values()]
            live_tickets = queue_service.get_all_tickets() if hasattr(queue_service, "get_all_tickets") else []
            direct_ans = answer_public_db_question(text, depts, docs, live_combos, queue_tickets=live_tickets, lang=lang)
            if direct_ans:
                return reply_and_save_cb(
                    sid,
                    history,
                    direct_ans,
                    quick_replies=[
                        {"label": "Book Appointment" if not hi else "अपॉइंटमेंट बुक करें", "value": "book", "variant": "primary"},
                        {"label": "Main Menu" if not hi else "मुख्य मेनू", "value": "main menu", "variant": "secondary"},
                    ],
                    backend="db-rag:deterministic",
                    intake_stage="CHECK_DOCTORS_AI",
                )

        from app.services.receipt_qr_service import answer_doctors_with_qwen
        doc_reply, roster, btag = answer_doctors_with_qwen(
            user_query=text,
            depts=depts,
            docs=docs,
            history=history,
            lang=lang,
            hf_api_token=hf_api_token,
            use_qwen=use_qwen,
        )
        return reply_and_save_cb(
            sid,
            history,
            doc_reply,
            action="SHOW_DOCTORS_LIST",
            action_data=roster,
            quick_replies=[
                {"label": "Book Appointment", "value": "book", "variant": "primary"},
                {"label": "See Existing Status", "value": "status", "variant": "accent"},
                {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
            ],
            backend=btag,
            intake_stage="CHECK_DOCTORS_AI",
        )

    # ── FLOW 1: DETERMINISTIC BOOKING (ZERO QWEN) ──

    # 1A. ASK_NAME
    if stage == "ASK_NAME":
        if intake.get("editing_field") and lower in ("back", "cancel", "review", "back to summary"):
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        if lower in ("2", "see existing status", "status") and not intake.get("editing_field"):
            intake["stage"] = "STATUS_WAIT_RECEIPT"
            return reply_and_save_cb(
                sid,
                history,
                "Please upload your **PDF receipt** / **QR photo** or type your Token Number / Phone.",
                action="PROMPT_RECEIPT_UPLOAD",
                action_data={"session_id": sid, "purpose": "status_receipt"},
                quick_replies=[
                    {"label": "Upload Receipt PDF / Photo", "value": "__UPLOAD_RECEIPT__", "variant": "primary"},
                    {"label": "Main Menu", "value": "main menu", "variant": "secondary"},
                ],
                backend="scripted:status-prompt",
                intake_stage="STATUS_WAIT_RECEIPT",
            )
        if text.strip() == "__CLEAR_NAME__" or lower in ("clear name", "restart name", "start name over"):
            intake.pop("partial_name_chunks", None)
            return reply_and_save_cb(
                sid,
                history,
                "Cleared! Please take your time and say your **first and last name** slowly, or spell it letter by letter (e.g. **D A L W I N D E R  S I N G H**).",
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:ask-name-cleared",
                intake_stage="ASK_NAME",
            )
        if text.strip() == "__SPELL_HINT__":
            return reply_and_save_cb(
                sid,
                history,
                "Go ahead — spell your name slowly letter by letter (e.g. **D A L W I N D E R  S I N G H**). Pause or tap **Done Speaking** when finished.",
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:ask-name-spell-hint",
                intake_stage="ASK_NAME",
            )
        if text.strip() == "__ACCEPT_PARTIAL_NAME__":
            partial_joined = " ".join(intake.get("partial_name_chunks") or []).strip()
            if partial_joined:
                assembled_p = _assemble_spelled_name(partial_joined, allow_partial=True) or partial_joined
                final_nm = assembled_p.title() if not any("\u0900" <= c <= "\u097F" for c in assembled_p) else assembled_p
                return _advance_after_name(
                    sid=sid,
                    intake=intake,
                    history=history,
                    name_val=final_nm,
                    reply_and_save_cb=reply_and_save_cb,
                )

        from app.services.ai_voice.db_qa_engine import answer_public_db_question, looks_like_informational_question
        from app.services.queue_service import queue_service

        if looks_like_informational_question(text):
            live_combos = [c.model_dump() if hasattr(c, "model_dump") else vars(c) for c in getattr(queue_service, "health_combos", {}).values()]
            live_tickets = queue_service.get_all_tickets() if hasattr(queue_service, "get_all_tickets") else []
            db_ans = answer_public_db_question(text, depts, docs, live_combos, queue_tickets=live_tickets, lang=lang)
            if db_ans or "?" in text:
                prompt_tail = (
                    "बुकिंग जारी रखने के लिए कृपया अपना **पूरा नाम** (पहला और अंतिम नाम) लिखें।"
                    if hi
                    else "Whenever you're ready to continue booking, please share your **full name** (first and last name)."
                )
                reply_msg = f"{db_ans}\n\n{prompt_tail}" if db_ans else prompt_tail
                return reply_and_save_cb(
                    sid,
                    history,
                    reply_msg,
                    quick_replies=_nav_quick_replies(intake),
                    backend="db-rag:ask-name-question-guard",
                    intake_stage="ASK_NAME",
                )

        cand = _clean_candidate_name(text, allow_hindi_script=(lang == "hi"))
        if not cand:
            partial_chunk = _extract_partial_name_chunk(text)
            if partial_chunk:
                chunks = list(intake.get("partial_name_chunks") or [])
                chunks.append(partial_chunk)
                intake["partial_name_chunks"] = chunks
                # Combine continuous spelled single-letter runs cleanly ('DAL' + 'WINDER' + 'SINGH' -> 'Dalwinder Singh')
                raw_combined = " ".join(chunks)
                # Try both space-separated words and compact spelled join when chunks came letter-by-letter
                cand_combined = _clean_candidate_name(raw_combined, allow_hindi_script=(lang == "hi"))
                if not cand_combined and all(c.isalpha() and len(c) <= 4 for c in chunks) and len(chunks) >= 3:
                    cand_combined = _assemble_spelled_name("".join(chunks), allow_partial=False) or ""
                if cand_combined:
                    return _advance_after_name(
                        sid=sid,
                        intake=intake,
                        history=history,
                        name_val=cand_combined,
                        reply_and_save_cb=reply_and_save_cb,
                    )

                display_so_far = (
                    "".join(chunks)
                    if all(len(c) <= 2 for c in chunks)
                    else " ".join(chunks)
                )
                partial_qrs = []
                if len(display_so_far) >= 3:
                    partial_qrs.append({"label": f"Use '{display_so_far}'", "value": "__ACCEPT_PARTIAL_NAME__", "variant": "primary"})
                partial_qrs.extend([
                    {"label": "Clear Name", "value": "__CLEAR_NAME__", "variant": "secondary"},
                    *_nav_quick_replies(intake),
                ])
                return reply_and_save_cb(
                    sid,
                    history,
                    f"Got part of your name: **{display_so_far}**.\nPlease say or spell your **last name / next letters** (or tap **Use '{display_so_far}'** if that's complete).",
                    quick_replies=partial_qrs,
                    backend="scripted:ask-name-partial",
                    intake_stage="ASK_NAME",
                )

            return reply_and_save_cb(
                sid,
                history,
                (
                    f"कृपया अपना **पूरा नाम** बताएं (पहला और अंतिम नाम, जैसे 'राहुल शर्मा'), या एक-एक अक्षर लिखें (**R A H U L  S H A R M A**)।"
                    if hi
                    else f"Please share your **full name** slowly (first and last name, e.g. 'Dalwinder Singh'), or spell it letter by letter (**D A L W I N D E R  S I N G H**)."
                ),
                quick_replies=[
                    {"label": "अक्षर से लिखें" if hi else "Spell Letter by Letter", "value": "__SPELL_HINT__", "variant": "accent"},
                    {"label": "साफ़ करें" if hi else "Clear & Retry", "value": "__CLEAR_NAME__", "variant": "secondary"},
                    *_nav_quick_replies(intake),
                ],
                backend="scripted:ask-name-retry",
                intake_stage="ASK_NAME",
            )
        return _advance_after_name(
            sid=sid,
            intake=intake,
            history=history,
            name_val=cand,
            reply_and_save_cb=reply_and_save_cb,
        )

    # 1B. CONFIRM_NAME (Legacy compatibility only; new flow skips directly to ASK_AGE)
    if stage == "CONFIRM_NAME":
        if _is_yes(text, cls):
            return _advance_after_name(
                sid=sid,
                intake=intake,
                history=history,
                name_val=str(intake.get("patient_name") or ""),
                reply_and_save_cb=reply_and_save_cb,
            )
        alt_name = _clean_candidate_name(text, allow_hindi_script=(lang == "hi"))
        if alt_name and alt_name.lower() != (intake.get("patient_name") or "").lower():
            return _advance_after_name(
                sid=sid,
                intake=intake,
                history=history,
                name_val=alt_name,
                reply_and_save_cb=reply_and_save_cb,
            )
        intake["stage"] = "ASK_NAME"
        return reply_and_save_cb(
            sid,
            history,
            "Please share your **full name** (first and last name).",
            quick_replies=_nav_quick_replies(intake),
            backend="scripted:correct-name",
            intake_stage="ASK_NAME",
        )

    # 2A. ASK_AGE
    if stage == "ASK_AGE":
        if intake.get("editing_field") and lower in ("back", "cancel", "review", "back to summary"):
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        age_val = _extract_age(text)
        if age_val is None:
            return reply_and_save_cb(
                sid,
                history,
                (
                    "कृपया `1` से `120` के बीच सही **उम्र** दर्ज करें (उदाहरण: `28`)।"
                    if hi
                    else "Please enter a valid **age** between `1` and `120` (for example: `28`)."
                ),
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:ask-age-retry",
                intake_stage="ASK_AGE",
            )
        return _advance_after_age(
            sid=sid,
            intake=intake,
            history=history,
            age_val=age_val,
            channel=channel,
            wa_phone=str((screen_context or {}).get("patient_phone") or ""),
            reply_and_save_cb=reply_and_save_cb,
        )

    # 2B. CONFIRM_AGE (Legacy compatibility only)
    if stage == "CONFIRM_AGE":
        alt_age = _extract_age(text)
        if _is_yes(text, cls) or (alt_age is not None):
            chosen_age = int(alt_age if alt_age is not None else (intake.get("patient_age") or 30))
            return _advance_after_age(
                sid=sid,
                intake=intake,
                history=history,
                age_val=chosen_age,
                channel=channel,
                wa_phone=str((screen_context or {}).get("patient_phone") or ""),
                reply_and_save_cb=reply_and_save_cb,
            )
        intake["stage"] = "ASK_AGE"
        return reply_and_save_cb(
            sid,
            history,
            "Please enter your **age** (1–120).",
            quick_replies=_nav_quick_replies(intake),
            backend="scripted:correct-age",
            intake_stage="ASK_AGE",
        )

    # 3A-WA. WA_PHONE_CHOICE (WhatsApp already has sender phone: keep or add another number?)
    if stage == "WA_PHONE_CHOICE":
        wa_ph = str(intake.get("wa_detected_phone") or "")
        ph_typed, cnt_typed = _extract_phone_number(text)
        if cnt_typed == 10 and len(set(ph_typed)) > 1:
            return _advance_after_phone(
                sid=sid,
                intake=intake,
                history=history,
                phone_val=ph_typed,
                reply_and_save_cb=reply_and_save_cb,
            )
        if _is_yes(text, cls) or any(w in lower for w in ("add", "another", "other", "change", "new", "2")):
            intake["stage"] = "ASK_PHONE"
            return reply_and_save_cb(
                sid,
                history,
                "Sure! Please share the **10-digit phone number** you want to use (10 digits only).",
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:ask-phone",
                intake_stage="ASK_PHONE",
            )
        if _is_no(text, cls) or any(w in lower for w in ("keep", "same", "use", "1")) or wa_ph in lower:
            return _advance_after_phone(
                sid=sid,
                intake=intake,
                history=history,
                phone_val=wa_ph,
                reply_and_save_cb=reply_and_save_cb,
            )
        return reply_and_save_cb(
            sid,
            history,
            f"We already have your WhatsApp number (**{wa_ph}**). Do you want to add another number?",
            quick_replies=[
                {"label": f"Keep {wa_ph}", "value": "No", "variant": "primary"},
                {"label": "Add Another Number", "value": "Yes", "variant": "secondary"},
            ],
            backend="scripted:wa-phone-choice",
            intake_stage="WA_PHONE_CHOICE",
        )

    # 3A. ASK_PHONE
    if stage == "ASK_PHONE":
        if intake.get("editing_field") and lower in ("back", "cancel", "review", "back to summary"):
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        phone, digit_cnt = _extract_phone_number(text)
        if digit_cnt != 10 or len(set(phone)) <= 1:
            if hi:
                msg = (
                    f"मुझे {digit_cnt} अंक मिले। कृपया सही **10-अंकीय मोबाइल नंबर** दर्ज करें (केवल 10 अंक)।"
                    if digit_cnt != 10
                    else "यह सही मोबाइल नंबर नहीं लगता। कृपया सही **10-अंकीय मोबाइल नंबर** दर्ज करें।"
                )
            else:
                msg = (
                    f"I caught {digit_cnt} digits. Please share a valid **10-digit mobile number** (10 digits only)."
                    if digit_cnt != 10
                    else "That doesn't look like a real mobile number. Please share a valid **10-digit mobile number** (10 digits only)."
                )
            return reply_and_save_cb(
                sid,
                history,
                msg,
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:ask-phone-retry",
                intake_stage="ASK_PHONE",
            )
        return _advance_after_phone(
            sid=sid,
            intake=intake,
            history=history,
            phone_val=phone,
            reply_and_save_cb=reply_and_save_cb,
        )

    # 3B. CONFIRM_PHONE (Legacy compatibility only)
    if stage == "CONFIRM_PHONE":
        alt_ph, alt_cnt = _extract_phone_number(text)
        if alt_cnt == 10 and len(set(alt_ph)) > 1:
            return _advance_after_phone(
                sid=sid,
                intake=intake,
                history=history,
                phone_val=alt_ph,
                reply_and_save_cb=reply_and_save_cb,
            )
        if _is_yes(text, cls) and intake.get("patient_phone"):
            return _advance_after_phone(
                sid=sid,
                intake=intake,
                history=history,
                phone_val=str(intake["patient_phone"]),
                reply_and_save_cb=reply_and_save_cb,
            )
        intake["stage"] = "ASK_PHONE"
        return reply_and_save_cb(
            sid,
            history,
            "Please enter your **10-digit mobile phone number** (10 digits only).",
            quick_replies=_nav_quick_replies(intake),
            backend="scripted:correct-phone",
            intake_stage="ASK_PHONE",
        )

    # 4A. ASK_GENDER
    if stage == "ASK_GENDER":
        if intake.get("editing_field") and lower in ("back", "cancel", "review", "back to summary"):
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        g_val = _extract_gender(text)
        if not g_val:
            return reply_and_save_cb(
                sid,
                history,
                (
                    "कृपया अपना **लिंग (Gender)** चुनें (`पुरुष / Male`, `महिला / Female`, या `अन्य / Other`):"
                    if hi
                    else "Please select your **gender** (`Male`, `Female`, or `Other`):"
                ),
                quick_replies=_gender_stage_quick_replies(intake),
                backend="scripted:ask-gender-retry",
                intake_stage="ASK_GENDER",
            )
        return _advance_after_gender(
            sid=sid,
            intake=intake,
            history=history,
            gender_val=g_val,
            depts=depts,
            docs=docs,
            reply_and_save_cb=reply_and_save_cb,
        )

    # 4B. CONFIRM_GENDER (Legacy compatibility only)
    if stage == "CONFIRM_GENDER":
        alt_g = _extract_gender(text, allow_numeric=False)
        if alt_g:
            return _advance_after_gender(
                sid=sid,
                intake=intake,
                history=history,
                gender_val=alt_g,
                depts=depts,
                docs=docs,
                reply_and_save_cb=reply_and_save_cb,
            )
        if _is_yes(text, cls) and intake.get("patient_gender"):
            return _advance_after_gender(
                sid=sid,
                intake=intake,
                history=history,
                gender_val=str(intake["patient_gender"]),
                depts=depts,
                docs=docs,
                reply_and_save_cb=reply_and_save_cb,
            )
        intake["stage"] = "ASK_GENDER"
        return reply_and_save_cb(
            sid,
            history,
            "Please select your **gender**:",
            quick_replies=_gender_stage_quick_replies(intake),
            backend="scripted:correct-gender",
            intake_stage="ASK_GENDER",
        )

    # 5. CHOOSE_DOCTOR (Show list & select, ZERO Qwen)
    if stage == "CHOOSE_DOCTOR":
        if intake.get("editing_field") and lower in ("back", "cancel", "review", "back to summary"):
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        show_all = True
        intake["showing_all_doctors"] = True
        roster = build_doctor_roster(depts, docs, show_all=show_all)
        picked = _match_doctor_selection(text, roster)
        if not picked:
            return reply_and_save_cb(
                sid,
                history,
                _format_roster_reply(
                    roster,
                    "कृपया नंबर लिखकर (जैसे `1`) या बटन दबाकर डॉक्टर चुनें:"
                    if hi
                    else "Please pick a doctor by number (e.g. `1`) or click a doctor button:",
                ),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:doctor-roster-retry",
                intake_stage="CHOOSE_DOCTOR",
            )
        if not picked.get("is_available", True):
            return reply_and_save_cb(
                sid,
                history,
                (
                    f"**{picked['name']}** ({picked['department_name']}) अभी **उपलब्ध नहीं (Off-Duty)** हैं। कृपया कोई उपलब्ध डॉक्टर चुनें।"
                    if hi
                    else f"**{picked['name']}** ({picked['department_name']}) is currently **Off-Duty / Unavailable**. Please pick an Available or Busy doctor."
                ),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:doctor-unavailable",
                intake_stage="CHOOSE_DOCTOR",
            )
        intake["selected_doctor"] = picked
        intake["dept_id"] = picked["department_id"]
        intake["department"] = picked["department_name"]
        if intake.pop("editing_field", None) == "doctor":
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

        intake["stage"] = "ASK_UPLOAD_DOCS"
        if hi:
            status_lbl = "अभी उपलब्ध" if picked["availability_status"] == "AVAILABLE" else f"व्यस्त (कतार में {picked['active_queue']})"
            ask_doc_msg = (
                f"डॉक्टर चुने गए: **{picked['name']}** ({picked['department_name']}, {picked['room_number']} — {status_lbl}, शुल्क: **Rs. {picked['fee_display']}**)।\n\n"
                f"क्या आप कोई मेडिकल दस्तावेज़ (PDF या फ़ोटो) जोड़ना चाहते हैं?"
            )
        else:
            status_lbl = "Available now" if picked["availability_status"] == "AVAILABLE" else f"Busy ({picked['active_queue']} in queue)"
            ask_doc_msg = (
                f"Doctor selected: **{picked['name']}** ({picked['department_name']}, {picked['room_number']} — {status_lbl}, Fee: **Rs. {picked['fee_display']}**).\n\n"
                f"Do you want to add any medical documents (PDF or image)?"
            )
        return reply_and_save_cb(
            sid,
            history,
            ask_doc_msg,
            quick_replies=_upload_ask_stage_quick_replies(intake),
            backend="scripted:ask-upload-docs",
            intake_stage="ASK_UPLOAD_DOCS",
        )

    # 6A. ASK_UPLOAD_DOCS (check skip/no BEFORE upload substring keywords like 'documents' in 'Skip Documents')
    if stage == "ASK_UPLOAD_DOCS":
        if (
            _is_no(text, cls)
            or lower in ("2", "skip", "skip documents", "no, skip", "continue", "next")
            or any(w in lower for w in ("skip", "no document", "no docs", "without document"))
            or any(w in text for w in ("छोड़ें", "नहीं", "आगे"))
        ):
            if intake.pop("editing_field", None) == "docs":
                return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
            if str(intake.get("extra_notes") or "").strip() and intake.get("qwen_review_note"):
                return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
            return _prompt_extra_notes_step(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        if (
            _is_yes(text, cls)
            or lower in ("1", "upload", "add", "add documents", "add documents (pdf / photo)", "yes, add documents")
            or any(w in lower for w in ("upload", "document", "report", "file", "photo", "pdf", "prescription"))
            or any(w in text for w in ("दस्तावेज़", "फ़ोटो", "फोटो", "रिपोर्ट", "अपलोड", "जोड़ें"))
        ):
            return _prompt_docs_upload(
                sid=sid,
                intake=intake,
                history=history,
                channel=channel,
                reply_and_save_cb=reply_and_save_cb,
            )
        return reply_and_save_cb(
            sid,
            history,
            (
                "क्या आप कोई मेडिकल दस्तावेज़ (प्रिस्क्रिप्शन, लैब रिपोर्ट, या PDF) जोड़ना चाहते हैं?"
                if hi
                else "Do you want to add any documents (prescriptions, lab reports, or PDFs)?"
            ),
            quick_replies=_upload_ask_stage_quick_replies(intake),
            backend="scripted:ask-upload-prompt",
            intake_stage="ASK_UPLOAD_DOCS",
        )

    # 6B. UPLOAD_DOCS_QR (Wait for PDF/photo uploads in chat or Done/Skip)
    if stage == "UPLOAD_DOCS_QR":
        if (
            _is_yes(text, cls)
            or _is_no(text, cls)
            or lower in ("1", "2")
            or any(w in lower for w in ("done", "finish", "finished", "skip", "next", "continue", "ready", "review", "confirm"))
            or any(w in text for w in ("हो गया", "छोड़ें", "आगे", "सारांश"))
        ):
            if intake.pop("editing_field", None) == "docs":
                return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
            if str(intake.get("extra_notes") or "").strip() and intake.get("qwen_review_note"):
                return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
            return _prompt_extra_notes_step(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        uploaded = get_session_uploaded_documents(sid)
        return _prompt_docs_upload(
            sid=sid,
            intake=intake,
            history=history,
            channel=channel,
            reply_and_save_cb=reply_and_save_cb,
        )

    # 6C. ASK_EXTRA_NOTES (Optional patient notes before Review)
    if stage == "ASK_EXTRA_NOTES":
        lower_clean = re.sub(r"[.!?,।]+$", "", lower).strip()
        if intake.get("editing_field") and lower_clean in ("back", "cancel", "review", "back to summary"):
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

        if (
            _is_no(text, cls)
            or lower_clean in ("skip", "skip it", "skip this", "skip step", "skip extra notes", "skip notes", "none", "no note", "no notes", "nothing", "na", "n/a", "next", "continue", "done", "pass")
            or any(w in lower_clean for w in ("skip", "no extra note", "no notes", "nothing else"))
            or any(w in text for w in ("छोड़ें", "नहीं", "कुछ नहीं", "आगे"))
        ):
            if intake.pop("editing_field", None) == "extra_notes":
                intake["extra_notes"] = ""
            else:
                intake.setdefault("extra_notes", "")
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

        if "qwen" in lower_clean or any(w in text for w in ("Qwen", "सलाह")):
            extra_sym = re.sub(r"\b(?:ask|to|qwen|extra|notes)\b", "", lower_clean).strip()
            intake["qwen_return_stage"] = "ASK_EXTRA_NOTES"
            if not extra_sym:
                intake["stage"] = "ASK_QWEN_SYMPTOMS"
                return reply_and_save_cb(
                    sid,
                    history,
                    "**Ask Qwen:** Type your symptoms (e.g. `efever andgas`) and I will write a clinical review so you can add more details or attach it as a **Note to Doctor**.",
                    quick_replies=[
                        {"label": "Back to Extra Notes", "value": "back", "variant": "secondary"},
                        *_nav_quick_replies(intake),
                    ],
                    backend="scripted:ask-qwen-symptoms",
                    intake_stage="ASK_QWEN_SYMPTOMS",
                )
            intake["qwen_raw_symptoms"] = extra_sym
            rev_txt, note_draft, d_id, d_name, b_tag = _build_qwen_symptom_review(
                raw_symptoms=extra_sym,
                depts=depts,
                docs=docs,
                history=history,
                lang=lang,
                hf_api_token=hf_api_token,
                use_qwen=use_qwen,
            )
            intake["qwen_review_note"] = note_draft
            intake["stage"] = "QWEN_SYMPTOM_REVIEW"
            return reply_and_save_cb(
                sid,
                history,
                rev_txt,
                action="QWEN_REVIEW_READY",
                action_data={"note_draft": note_draft, "department": d_name, "dept_id": d_id},
                quick_replies=[
                    {"label": "Add as Note to Doctor" if not hi else "डॉक्टर के लिए नोट जोड़ें", "value": "Add as Note to Doctor" if not hi else "डॉक्टर के लिए नोट जोड़ें", "variant": "primary"},
                    {"label": "Add More Details" if not hi else "और विवरण जोड़ें", "value": "Add More Details" if not hi else "और विवरण जोड़ें", "variant": "accent"},
                    {"label": "Skip Extra Notes" if not hi else "नोट्स छोड़ें", "value": "Skip", "variant": "secondary"},
                ],
                backend=b_tag,
                intake_stage="QWEN_SYMPTOM_REVIEW",
            )

        cleaned_note = re.sub(r"\s+", " ", (text or "").strip())[:500]
        if not cleaned_note:
            return _prompt_extra_notes_step(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

        intake["extra_notes"] = cleaned_note
        intake.pop("editing_field", None)
        return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

    # 7A. REVIEW_DETAILS ("We are almost done!" — Confirm vs Edit Details)
    if stage in ("REVIEW_DETAILS", "CONFIRM_REGISTRATION"):
        if (
            lower in ("change", "change details", "edit", "edit details", "modify", "update", "2")
            or _is_no(text, cls)
            or any(w in text for w in ("बदलें", "विवरण बदलें", "सुधार"))
        ):
            intake["stage"] = "CHANGE_FIELD_PICK"
            return reply_and_save_cb(
                sid,
                history,
                (
                    "आप कौन-सा विवरण बदलना चाहते हैं? बटन दबाएं या **1–7** लिखें:\n\n"
                    "1. नाम\n2. उम्र\n3. फ़ोन नंबर\n4. लिंग\n5. डॉक्टर\n6. दस्तावेज़\n7. अतिरिक्त नोट्स"
                    if hi
                    else "Which detail do you want to edit? Tap a button or reply **1–7**:\n\n"
                    "1. Name\n2. Age\n3. Phone Number\n4. Gender\n5. Doctor\n6. Documents\n7. Extra Notes"
                ),
                quick_replies=_change_field_quick_replies(lang),
                backend="scripted:change-field-pick",
                intake_stage="CHANGE_FIELD_PICK",
            )
        # Allow direct inline field pick like "change phone" / "edit extra notes" / "3"
        inline_pick_map = {
            "change name": "name",
            "edit name": "name",
            "change age": "age",
            "edit age": "age",
            "change phone": "phone",
            "edit phone": "phone",
            "change number": "phone",
            "edit number": "phone",
            "change gender": "gender",
            "edit gender": "gender",
            "change doctor": "doctor",
            "edit doctor": "doctor",
            "change document": "docs",
            "edit document": "docs",
            "change documents": "docs",
            "edit documents": "docs",
            "change note": "extra_notes",
            "edit note": "extra_notes",
            "change notes": "extra_notes",
            "edit notes": "extra_notes",
            "change extra notes": "extra_notes",
            "edit extra notes": "extra_notes",
        }
        for phrase, fld in inline_pick_map.items():
            if phrase in lower:
                intake["editing_field"] = fld
                if fld == "name":
                    intake["stage"] = "ASK_NAME"
                    return reply_and_save_cb(sid, history, "Okay! Please share the updated **full name**:", quick_replies=_nav_quick_replies(intake), backend="scripted:edit-name", intake_stage="ASK_NAME")
                if fld == "age":
                    intake["stage"] = "ASK_AGE"
                    return reply_and_save_cb(sid, history, "Okay! Please enter the updated **age** (1–120):", quick_replies=_nav_quick_replies(intake), backend="scripted:edit-age", intake_stage="ASK_AGE")
                if fld == "phone":
                    return _prompt_after_age_phone_step(sid=sid, intake=intake, history=history, channel=channel, wa_phone=str((screen_context or {}).get("patient_phone") or ""), reply_and_save_cb=reply_and_save_cb)
                if fld == "gender":
                    intake["stage"] = "ASK_GENDER"
                    return reply_and_save_cb(sid, history, "Please select the updated **gender**:", quick_replies=_gender_stage_quick_replies(intake), backend="scripted:edit-gender", intake_stage="ASK_GENDER")
                if fld == "doctor":
                    intake["stage"] = "CHOOSE_DOCTOR"
                    roster = build_doctor_roster(depts, docs, show_all=True)
                    return reply_and_save_cb(sid, history, _format_roster_reply(roster, "Please select another doctor:"), action="SHOW_DOCTORS_LIST", action_data=roster, quick_replies=_nav_quick_replies(intake), backend="scripted:edit-doctor", intake_stage="CHOOSE_DOCTOR")
                if fld == "docs":
                    return _prompt_docs_upload(sid=sid, intake=intake, history=history, channel=channel, reply_and_save_cb=reply_and_save_cb)
                if fld == "extra_notes":
                    return _prompt_extra_notes_step(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

        if (
            _is_yes(text, cls)
            or lower in ("confirm", "confirm & register", "1", "ok", "okay", "book", "register", "proceed")
            or any(w in text for w in ("कन्फर्म", "रजिस्ट्रेशन कन्फर्म", "ठीक"))
        ):
            picked = intake.get("selected_doctor") or {}
            reg_no = intake.get("reg_number") or _generate_reg_number()
            raw_name = str(intake.get("patient_name") or "").strip()
            raw_phone = str(intake.get("patient_phone") or "").strip()
            try:
                p_name, p_phone = validate_patient_identity(raw_name, raw_phone)
            except ValueError:
                if not raw_name or len(raw_name.split()) < 2:
                    intake["stage"] = "ASK_NAME"
                    return reply_and_save_cb(
                        sid,
                        history,
                        "No receipt can be generated without your full name and 10-digit phone number. Please share your **full name**.",
                        backend="scripted:require-name",
                        intake_stage="ASK_NAME",
                    )
                intake["stage"] = "ASK_PHONE"
                return reply_and_save_cb(
                    sid,
                    history,
                    "No receipt can be generated without a valid **10-digit phone number** (10 digits only). Please enter your number.",
                    backend="scripted:require-phone",
                    intake_stage="ASK_PHONE",
                )

            p_age = int(intake.get("patient_age") or 30)
            p_gender_lbl = str(intake.get("patient_gender") or "Other")
            p_gender_code = _gender_code(p_gender_lbl)
            priority = "EMERGENCY" if intake.get("dept_id") == "dep_emg" else "STANDARD"
            docs_attached = get_session_uploaded_documents(sid)
            extra_notes_val = str(intake.get("extra_notes") or "").strip()

            t_dict = book_ticket_cb(
                dept_id=intake.get("dept_id") or "dep_gen",
                doctor_id=picked.get("id"),
                patient_name=p_name,
                patient_phone=p_phone,
                patient_age=p_age,
                patient_gender=p_gender_code,
                priority=priority,
                reg_number=reg_no,
                session_id=sid,
                attached_docs=docs_attached,
                extra_notes=extra_notes_val or None,
                skip_auto_whatsapp=(channel == "whatsapp"),
            )

            origin = ((screen_context or {}).get("origin") or "").rstrip("/")
            receipt_url = (
                f"{origin}/receipt?id={t_dict.get('ticket_id')}"
                if origin
                else f"/receipt?id={t_dict.get('ticket_id')}"
            )

            if channel == "whatsapp":
                wa_res = {
                    "ok": True,
                    "status": "SENDING_WITH_PDF_REPLY",
                    "documents_count": len(docs_attached),
                    "manager_folder": "whatsapp_manager",
                }
                wa_note = f"sent with your User PDF receipt right here to WhatsApp (**{p_phone}**)."
            elif channel == "telegram":
                wa_res = send_registration_package_whatsapp(
                    t_dict,
                    session_id=sid,
                    receipt_url=receipt_url,
                    reg_number=reg_no,
                    async_send=True,
                )
                wa_note = f"sent here in Telegram (and queued to WhatsApp **{p_phone}**). We will also notify you when your turn comes!"
            else:
                wa_res = send_registration_package_whatsapp(
                    t_dict,
                    session_id=sid,
                    receipt_url=receipt_url,
                    reg_number=reg_no,
                    async_send=True,
                )
                wa_status = str(wa_res.get("status") or "QUEUED")
                wa_note = (
                    f"sent to WhatsApp (**{p_phone}**) and ready to download below. We'll message you when your turn comes!"
                    if wa_status == "SENT"
                    else f"ready below (and queued for WhatsApp **{p_phone}**). We'll alert you when your turn comes!"
                )

            enriched_ticket = {
                **t_dict,
                "session_id": sid,
                "reg_number": reg_no,
                "patient_age": p_age,
                "patient_gender": p_gender_code,
                "extra_notes": extra_notes_val or t_dict.get("extra_notes"),
                "receipt_url": receipt_url,
                "uploaded_docs": docs_attached,
                "whatsapp_dispatch": wa_res,
                "show_receipt_qr": True,
            }
            sess_data.setdefault("booked_tickets", []).append(enriched_ticket)
            sess_data["last_ticket"] = enriched_ticket
            sess_data["last_ticket_id"] = t_dict.get("ticket_id")
            intake["stage"] = "COMPLETED"

            fee_disp = _format_fee(t_dict.get("total_fee"))
            if hi:
                docs_note = f" ({len(docs_attached)} दस्तावेज़ संलग्न)" if docs_attached else ""
                extra_note_line = f"\nअतिरिक्त नोट्स: {extra_notes_val}" if extra_notes_val else ""
                reply_msg = (
                    f"रजिस्ट्रेशन कन्फर्म हो गया!\n"
                    f"रेफ़रेंस: **#{reg_no}** | टोकन: **{t_dict.get('token_number')}**\n"
                    f"मरीज़: **{p_name}** ({p_age} वर्ष, {p_gender_lbl}, {p_phone})\n"
                    f"डॉक्टर: **{t_dict.get('doctor_name')}** ({t_dict.get('department_name')}, {clean_room_label(t_dict.get('room_number'))})\n"
                    f"कुल बिल: **Rs. {fee_disp}**{docs_note}{extra_note_line}\n\n"
                    f"आपकी रसीद QR और PDF नीचे/चैट में भेज दी गई है। आपकी बारी आने पर हम आपको सूचित करेंगे!"
                )
            else:
                docs_note = f" ({len(docs_attached)} document(s) attached)" if docs_attached else ""
                extra_note_line = f"\nExtra Notes: {extra_notes_val}" if extra_notes_val else ""
                reply_msg = (
                    f"Registration Confirmed!\n"
                    f"Ref: **#{reg_no}** | Token: **{t_dict.get('token_number')}**\n"
                    f"Patient: **{p_name}** ({p_age} yrs, {p_gender_lbl}, {p_phone})\n"
                    f"Doctor: **{t_dict.get('doctor_name')}** ({t_dict.get('department_name')}, {clean_room_label(t_dict.get('room_number'))})\n"
                    f"Total Bill: **Rs. {fee_disp}**{docs_note}{extra_note_line}\n\n"
                    f"Your receipt QR & PDF are {wa_note}"
                )
            return reply_and_save_cb(
                sid,
                history,
                reply_msg,
                action="BOOK_TICKET",
                action_data=enriched_ticket,
                quick_replies=[
                    {"label": "मौजूदा स्टेटस देखें" if hi else "Check Existing Status", "value": f"status {t_dict.get('token_number')}", "variant": "accent"},
                    {"label": "बुकिंग रद्द करें" if hi else "Cancel Appointment", "value": f"cancel {t_dict.get('ticket_id')}", "variant": "danger"},
                    {"label": "मुख्य मेनू" if hi else "Main Menu", "value": "main menu", "variant": "secondary"},
                ],
                backend="scripted:registration-confirmed",
                intake_stage="COMPLETED",
            )

        return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)

    # 7B. CHANGE_FIELD_PICK ("Which one do you want to change? 1 2 3 4 5 6")
    if stage == "CHANGE_FIELD_PICK":
        if lower in ("back", "done", "cancel", "review", "back to summary") or any(w in text for w in ("वापस", "सारांश")):
            intake.pop("editing_field", None)
            return _render_review_response(sid=sid, intake=intake, history=history, reply_and_save_cb=reply_and_save_cb)
        if lower in ("1", "name", "1. name") or "name" in lower or "नाम" in text:
            intake["editing_field"] = "name"
            intake["stage"] = "ASK_NAME"
            return reply_and_save_cb(sid, history, "ठीक है! कृपया सही **पूरा नाम** लिखें:" if hi else "Okay! Please share your corrected **full name**:", quick_replies=_nav_quick_replies(intake), backend="scripted:edit-name", intake_stage="ASK_NAME")
        if lower in ("2", "age", "2. age") or "age" in lower or "उम्र" in text:
            intake["editing_field"] = "age"
            intake["stage"] = "ASK_AGE"
            return reply_and_save_cb(sid, history, "ठीक है! कृपया सही **उम्र** लिखें (1–120):" if hi else "Okay! Please enter your corrected **age** (1–120):", quick_replies=_nav_quick_replies(intake), backend="scripted:edit-age", intake_stage="ASK_AGE")
        if lower in ("3", "phone", "number", "mobile", "3. phone") or any(w in lower for w in ("phone", "number", "mobile")) or any(w in text for w in ("फ़ोन", "फोन", "नंबर")):
            intake["editing_field"] = "phone"
            return _prompt_after_age_phone_step(
                sid=sid,
                intake=intake,
                history=history,
                channel=channel,
                wa_phone=str((screen_context or {}).get("patient_phone") or ""),
                reply_and_save_cb=reply_and_save_cb,
            )
        if lower in ("4", "gender", "4. gender") or "gender" in lower or "लिंग" in text:
            intake["editing_field"] = "gender"
            intake["stage"] = "ASK_GENDER"
            return reply_and_save_cb(
                sid,
                history,
                "कृपया अपना **लिंग (Gender)** चुनें:" if hi else "Please select your **gender**:",
                quick_replies=_gender_stage_quick_replies(intake),
                backend="scripted:edit-gender",
                intake_stage="ASK_GENDER",
            )
        if lower in ("5", "doctor", "5. doctor") or "doctor" in lower or "डॉक्टर" in text:
            intake["editing_field"] = "doctor"
            intake["stage"] = "CHOOSE_DOCTOR"
            roster = build_doctor_roster(depts, docs, show_all=True)
            return reply_and_save_cb(
                sid,
                history,
                _format_roster_reply(roster, "कृपया सूची से दूसरा डॉक्टर चुनें:" if hi else "Please pick another doctor from the list:"),
                action="SHOW_DOCTORS_LIST",
                action_data=roster,
                quick_replies=_nav_quick_replies(intake),
                backend="scripted:edit-doctor",
                intake_stage="CHOOSE_DOCTOR",
            )
        if lower in ("6", "doc", "docs", "document", "documents", "pdf", "6. documents") or any(w in lower for w in ("doc", "file", "pdf")) or "दस्तावेज़" in text:
            intake["editing_field"] = "docs"
            return _prompt_docs_upload(
                sid=sid,
                intake=intake,
                history=history,
                channel=channel,
                reply_and_save_cb=reply_and_save_cb,
            )
        if lower in ("7", "note", "notes", "extra note", "extra notes", "7. extra notes") or any(w in lower for w in ("note", "extra")) or "नोट्स" in text:
            intake["editing_field"] = "extra_notes"
            return _prompt_extra_notes_step(
                sid=sid,
                intake=intake,
                history=history,
                reply_and_save_cb=reply_and_save_cb,
            )
        return reply_and_save_cb(
            sid,
            history,
            (
                "कृपया चुनें कि आप क्या बदलना चाहते हैं (`1` नाम, `2` उम्र, `3` फ़ोन, `4` लिंग, `5` डॉक्टर, `6` दस्तावेज़, `7` अतिरिक्त नोट्स, या `वापस`):"
                if hi
                else "Please pick what you want to change (`1` Name, `2` Age, `3` Phone, `4` Gender, `5` Doctor, `6` Documents, `7` Extra Notes, or `back` to return):"
            ),
            quick_replies=_change_field_quick_replies(lang),
            backend="scripted:change-field-retry",
            intake_stage="CHANGE_FIELD_PICK",
        )

    return None
