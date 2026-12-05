"""
rekov/app/services/ai_voice/medical_classifier.py
=================================================
Multi-tier Bilingual Clinical Symptom & Intent Classifier (English, Hindi Devanagari,
Roman Hindi / Hinglish, & phonetic spelling rescue) mapped across all 16 MediVERSE departments.
"""

from __future__ import annotations

import difflib
import os
import re
from typing import Dict, List, Optional, Tuple
from app.core.config import safe_print

DEPT_META: Dict[str, Tuple[str, str]] = {
    "dep_emg": ("Emergency Triage", "EMG"),
    "dep_card": ("Cardiology", "CARD"),
    "dep_pulm": ("Pulmonology", "PULM"),
    "dep_neuro": ("Neurology", "NEUR"),
    "dep_ortho": ("Orthopedics", "ORTH"),
    "dep_gastro": ("Gastroenterology", "GAST"),
    "dep_ophta": ("Ophthalmology", "EYE"),
    "dep_ent": ("ENT Care", "ENT"),
    "dep_derm": ("Dermatology", "DERM"),
    "dep_gyn": ("Gynecology", "GYN"),
    "dep_ped": ("Pediatrics", "PED"),
    "dep_uro": ("Urology", "URO"),
    "dep_onc": ("Oncology", "ONC"),
    "dep_psych": ("Psychiatry", "PSYC"),
    "dep_pharm": ("Express Pharmacy", "RX"),
    "dep_gen": ("General Medicine", "GEN"),
}

# Weighted symptom phrases: (phrase, weight)
DEPT_RULES: Dict[str, List[Tuple[str, float]]] = {
    "dep_emg": [
        ("emergency", 3.5), ("accident", 3.5), ("unconscious", 4.0), ("not breathing", 4.5),
        ("heavy bleeding", 4.0), ("bleeding", 2.8), ("heart attack", 4.5), ("stroke", 4.0),
        ("seizure", 3.5), ("fainting", 3.0), ("fainted", 3.2), ("collapsed", 3.5),
        ("trauma", 3.2), ("poison", 3.5), ("burn", 2.8), ("choking", 4.0), ("dying", 4.0),
        ("ambulance", 3.2), ("behosh", 4.0), ("beshosh", 4.0), ("khoon", 3.0), ("hadsa", 3.2),
        ("girgya", 3.0), ("gir gaya", 3.0), ("naali", 3.2), ("bachao", 4.0), ("saans nahi", 4.2),
        ("बेहोश", 4.0), ("खून", 3.2), ("दुर्घटना", 3.5), ("एक्सीडेंट", 3.5), ("बचाओ", 4.0),
    ],
    "dep_card": [
        ("chest pain", 4.0), ("chest tight", 3.5), ("heart pain", 4.0), ("cardiology", 3.5),
        ("cardiac", 3.5), ("palpitation", 3.5), ("heartbeat", 2.8), ("angina", 3.8),
        ("ecg", 2.6), ("blood pressure", 2.6), ("hypertension", 3.0), ("cholesterol", 2.4),
        ("bp", 2.0), ("heart", 2.4), ("chest", 2.2), ("seena", 2.6), ("seene", 2.8),
        ("dil", 2.6), ("dhadkan", 3.0), ("chhati", 2.8),
        ("सीने में दर्द", 4.0), ("दिल", 2.8), ("धड़कन", 3.2), ("ब्लड प्रेशर", 2.8),
    ],
    "dep_pulm": [
        ("asthma", 3.8), ("shortness of breath", 3.8), ("breathing difficulty", 3.8),
        ("lungs", 3.2), ("pulmonology", 3.5), ("wheezing", 3.5), ("bronchitis", 3.5),
        ("pneumonia", 3.6), ("tuberculosis", 3.6), ("tb", 2.8), ("breathless", 3.4),
        ("inhaler", 3.0), ("dama", 3.5), ("saans phulna", 3.6), ("saans lene", 3.5),
        ("phephda", 3.2), ("सांस", 3.2), ("दमा", 3.6), ("फेफड़े", 3.4),
    ],
    "dep_neuro": [
        ("migraine", 3.6), ("headache", 3.0), ("severe headache", 3.8), ("dizziness", 3.0),
        ("vertigo", 3.4), ("paralysis", 4.0), ("numbness", 3.2), ("tingling", 2.8),
        ("epilepsy", 3.8), ("fits", 3.5), ("memory loss", 3.4), ("nerve", 2.8),
        ("brain", 3.0), ("neurology", 3.6), ("tremor", 3.2), ("sar dard", 3.2),
        ("sir dard", 3.2), ("chakkar", 3.2), ("lakwa", 4.0), ("mirgi", 3.6),
        ("सिर दर्द", 3.2), ("माइग्रेन", 3.6), ("चक्कर", 3.2), ("लकवा", 4.0),
    ],
    "dep_ortho": [
        ("fracture", 3.8), ("broken bone", 4.0), ("bone pain", 3.4), ("joint pain", 3.4),
        ("knee pain", 3.4), ("back pain", 3.2), ("spine", 3.2), ("sprain", 3.0),
        ("dislocation", 3.6), ("arthritis", 3.4), ("shoulder", 2.4), ("ankle", 2.6),
        ("wrist", 2.6), ("hip", 2.4), ("orthopedics", 3.6), ("ortho", 3.0),
        ("haddi", 3.4), ("ghutna", 3.2), ("kamar", 3.0), ("peeth", 2.8), ("jodon", 3.2), ("moch", 3.4),
        ("हड्डी", 3.4), ("घुटने", 3.2), ("कमर दर्द", 3.4), ("जोड़ों", 3.2), ("मोच", 3.2), ("पैर में दर्द", 3.2),
    ],
    "dep_gastro": [
        ("stomach pain", 3.6), ("stomach upset", 3.6), ("upset stomach", 3.6), ("abdominal pain", 3.5),
        ("stomach cramps", 3.6), ("cramps", 2.4), ("acidity", 3.2), ("heartburn", 3.6), ("acid reflux", 3.8),
        ("reflux", 3.4), ("gerd", 3.8), ("gastritis", 3.4), ("ulcer", 3.4), ("diarrhea", 3.4), ("diarrhoea", 3.4),
        ("loose motion", 3.5), ("vomiting", 3.0), ("puke", 3.2), ("puking", 3.2), ("constipation", 3.2),
        ("indigestion", 3.4), ("food poisoning", 3.8), ("liver", 3.2), ("jaundice", 3.6), ("hepatitis", 3.6),
        ("bloating", 2.8), ("bloated", 3.0), ("nausea", 2.6), ("nauseous", 3.0),
        ("fart", 3.2), ("farts", 3.4), ("farting", 3.4), ("flatulence", 3.6), ("passing gas", 3.6), ("excess gas", 3.5),
        ("burp", 3.2), ("burps", 3.4), ("burping", 3.4), ("belch", 3.4), ("belching", 3.4), ("eructation", 3.4),
        ("sour burp", 3.6), ("bowel", 2.8), ("stool", 2.8),
        ("gas", 2.4), ("stomach", 3.0), ("tummy", 3.0), ("digestion", 3.0),
        ("pet kharab", 4.0), ("pet dard", 3.8), ("pet fulna", 3.6), ("pet phoolna", 3.6), ("pet", 2.8),
        ("kabz", 3.2), ("dast", 3.4), ("ulti", 3.0), ("pilia", 3.4), ("badhazmi", 3.6), ("hazma", 3.2), ("pait", 3.0),
        ("dakar", 3.4), ("khatti dakar", 3.8), ("paad", 3.2),
        ("पेट खराब", 4.0), ("पेट दर्द", 3.8), ("पेट फूलना", 3.6), ("पेट", 2.8), ("एसिडिटी", 3.2), ("कब्ज", 3.2),
        ("दस्त", 3.4), ("उल्टी", 3.0), ("अपच", 3.4), ("बदहजमी", 3.6), ("गैस", 2.8), ("डकार", 3.4), ("खट्टी डकार", 3.8),
    ],
    "dep_ophta": [
        ("eye pain", 3.8), ("blurry vision", 3.8), ("blurred vision", 3.8), ("cataract", 3.8),
        ("glaucoma", 3.8), ("vision", 3.0), ("eye", 2.8), ("eyes", 2.8), ("glasses", 2.6),
        ("red eye", 3.4), ("ophthalmology", 3.6), ("aankh", 3.2), ("aankhon", 3.2),
        ("chashma", 2.8), ("dhundhla", 3.2), ("आंख", 3.4), ("आँख", 3.4), ("नज़र", 3.0),
    ],
    "dep_ent": [
        ("ear pain", 3.6), ("earache", 3.6), ("hearing", 3.2), ("deaf", 3.4),
        ("sinus", 3.4), ("sinusitis", 3.6), ("tonsil", 3.6), ("tonsils", 3.6),
        ("sore throat", 3.2), ("throat pain", 3.2), ("blocked nose", 3.2), ("snoring", 2.8),
        ("ear", 2.6), ("nose", 2.4), ("throat", 2.6), ("ent", 3.4),
        ("kaan", 3.2), ("naak", 2.6), ("gala", 3.0), ("gala kharab", 3.8), ("khichkhich", 3.0),
        ("कान", 3.4), ("नाक", 2.8), ("गला", 3.0), ("गला खराब", 3.8),
    ],
    "dep_derm": [
        ("skin rash", 3.8), ("rash", 3.2), ("rashes", 3.2), ("itching", 3.2),
        ("allergy", 2.8), ("eczema", 3.6), ("psoriasis", 3.8), ("acne", 3.4),
        ("pimple", 3.0), ("pimples", 3.0), ("fungal", 3.4), ("ringworm", 3.6),
        ("hair fall", 3.2), ("hair loss", 3.2), ("dermatology", 3.6), ("skin", 3.0),
        ("khujli", 3.4), ("chamdi", 3.2), ("daane", 3.0), ("daad", 3.4),
        ("त्वचा", 3.4), ("खुजली", 3.4), ("दाने", 3.2), ("एलर्जी", 3.0),
    ],
    "dep_gyn": [
        ("pregnancy", 3.8), ("pregnant", 3.8), ("maternity", 3.8), ("period", 3.2),
        ("periods", 3.4), ("menstrual", 3.6), ("pcos", 3.8), ("pcod", 3.8),
        ("gynecology", 3.8), ("ovary", 3.6), ("prenatal", 3.6), ("ultrasound", 2.2),
        ("garbh", 3.6), ("mahila", 2.6), ("गर्भावस्था", 3.8), ("पीरियड", 3.4), ("महिला", 2.8),
    ],
    "dep_ped": [
        ("child", 3.2), ("baby", 3.4), ("infant", 3.6), ("newborn", 3.8),
        ("toddler", 3.4), ("pediatric", 3.6), ("pediatrics", 3.6), ("vaccination", 3.0),
        ("kid", 2.8), ("son fever", 3.2), ("daughter fever", 3.2),
        ("bacha", 3.2), ("bachcha", 3.2), ("bache", 3.2), ("bacchi", 3.2), ("shishu", 3.6),
        ("बच्चा", 3.4), ("बच्चे", 3.4), ("शिशु", 3.6),
    ],
    "dep_uro": [
        ("kidney stone", 4.0), ("kidney", 3.4), ("urine", 3.2), ("urinary", 3.6),
        ("uti", 3.8), ("bladder", 3.6), ("prostate", 3.8), ("dialysis", 3.8),
        ("urology", 3.6), ("pathri", 3.8), ("peshab", 3.6), ("jalan", 2.4),
        ("किडनी", 3.6), ("पथरी", 3.8), ("पेशाब", 3.6),
    ],
    "dep_onc": [
        ("cancer", 4.0), ("tumor", 4.0), ("tumour", 4.0), ("biopsy", 3.6),
        ("chemotherapy", 4.0), ("chemo", 3.8), ("oncology", 4.0), ("lump", 3.0),
        ("कैंसर", 4.0), ("ट्यूमर", 4.0),
    ],
    "dep_psych": [
        ("depression", 3.8), ("anxiety", 3.8), ("panic attack", 3.8), ("insomnia", 3.6),
        ("sleep disorder", 3.4), ("can't sleep", 3.0), ("stress", 3.0), ("mental health", 3.6),
        ("psychiatry", 3.8), ("therapy", 2.8), ("tension", 2.4), ("nind nahi", 3.2),
        ("तनाव", 3.2), ("डिप्रेशन", 3.8), ("नींद नहीं", 3.4), ("चिंता", 3.4),
    ],
    "dep_pharm": [
        ("pharmacy", 3.6), ("medicine", 2.8), ("refill", 3.4), ("prescription", 2.6),
        ("tablets", 2.8), ("syrup", 2.8), ("dawa", 3.0), ("dawai", 3.0),
        ("दवाई", 3.2), ("दवा", 3.0),
    ],
    "dep_gen": [
        ("fever", 3.0), ("high fever", 3.4), ("cold", 2.4), ("cough", 2.6),
        ("flu", 2.8), ("viral", 3.0), ("weakness", 2.6), ("fatigue", 2.6),
        ("body ache", 3.0), ("body pain", 2.8), ("chills", 2.8), ("checkup", 2.6),
        ("routine checkup", 3.0), ("general", 2.2), ("malaria", 3.2), ("typhoid", 3.2),
        ("dengue", 3.4), ("diabetes", 2.8), ("thyroid", 2.8),
        ("bukhar", 3.2), ("sardi", 2.6), ("khansi", 2.8), ("jukham", 2.8),
        ("kamzori", 2.8), ("thakan", 2.6), ("tabiyat", 2.4),
        ("बुखार", 3.2), ("सर्दी", 2.8), ("खांसी", 2.8), ("कमजोरी", 2.8), ("जुकाम", 2.8),
    ],
}

HIGH_URGENCY_CUES = [
    "severe", "extreme", "intense", "unbearable", "acute", "urgent", "emergency",
    "critical", "cannot breathe", "can't breathe", "bleeding", "fainted", "passed out",
    "bahut zyada", "bahut tej", "tez", "turant", "zyada", "बहुत", "तेज", "तुरंत",
]

CONFIRM_WORDS = {
    "yes", "haan", "ha", "haa", "haji", "hanji", "sure", "ok", "okay", "yup", "yeah",
    "yep", "bilkul", "zaroor", "theek", "thik", "correct", "right", "confirm", "proceed",
    "करो", "हां", "हाँ", "जी", "ठीक", "सही",
}

DENY_WORDS = {
    "no", "nahi", "nahin", "naa", "na", "nope", "wrong", "incorrect", "change",
    "cancel", "mat", "ruko", "galat", "नहीं", "ना", "गलत", "बदलो",
}

GREET_WORDS = {
    "hi", "hello", "hey", "hii", "hiii", "helo", "namaste", "namaskar",
    "namaskaram", "vanakkam", "salam", "assalam", "morning", "evening", "afternoon",
    "नमस्ते", "नमस्कार", "हेलो", "हाय",
}

LANG_HI_WORDS = [
    "mujhe", "mera", "mere", "hai", "hain", "ho", "hogya", "gaya", "gya", "raha", "rahi", "rha",
    "chahiye", "dard", "bukhar", "khoon", "pet", "pait", "sar", "sir", "gala", "seena", "naak",
    "kaan", "ghutna", "peeth", "kamar", "khansi", "jukham", "madad", "takleef", "kamzori", "chakkar",
    "ulti", "kharab", "aankh", "khujli", "moch", "dast", "nind", "peshab", "saans", "dawa",
    "kaise", "kya", "bataye", "batao", "btao", "kuch", "bahut", "thoda", "zyada", "aaj", "subah",
    "raat", "kal", "dikkat", "pareshani", "theek", "thik", "nhi", "nahi",
]

# Common Roman-Hindi / Hinglish typos & phonetic spelling normalizations
_HINGLISH_FIXES: List[Tuple[str, str]] = [
    (r"\bspet\b|\bpeet\b|\bpait\b", "pet"),
    (r"\bkharaab\b|\bkhrab\b|\bkharb\b|\bkhraab\b", "kharab"),
    (r"\bhogya\b|\bhogaya\b|\bho\s+gya\b|\bhoraha\b|\bhorha\b|\bhora\b", "ho gaya"),
    (r"\bbukhaar\b|\bbhukhar\b|\bbhukar\b|\bbukar\b", "bukhar"),
    (r"\bkhaansi\b|\bkhanshi\b|\bkhasi\b", "khansi"),
    (r"\bjukam\b|\bzukaam\b|\bzukam\b|\bjukhaam\b|\bnazla\b", "jukham"),
    (r"\bchakar\b|\bchhakkar\b|\bchakkr\b", "chakkar"),
    (r"\bultee\b|\boolti\b", "ulti"),
    (r"\bseene\b|\bsine\b|\bsina\b|\bchhati\b|\bchati\b", "seena"),
    (r"\bghutne\b|\bgutna\b", "ghutna"),
    (r"\baankhon\b|\bankhon\b|\bankh\b|\baakh\b", "aankh"),
    (r"\bkhujali\b|\bkujli\b", "khujli"),
    (r"\bneend\b", "nind"),
    (r"\bsaans\b|\bsans\b", "saans"),
    (r"\bgale\b|\bgalaa\b", "gala"),
    (r"\bsar\s+bhari\b|\bsir\s+bhari\b|\bmatha\s+dard\b", "sar dard"),
    (r"\bpet\s+me\s+dard\b|\bpet\s+mein\s+dard\b|\bpet\s+m\s+dard\b", "pet dard"),
    (r"\bpet\s+kharab\b|\bpet\s+bigad\b|\bhazma\s+kharab\b|\bbadhazmi\b", "pet kharab"),
    (r"\bgala\s+kharab\b|\bgale\s+me\s+dard\b", "gala kharab"),
    (r"\bloose\s+motion\b|\bpatli\s+tatti\b", "loose motion dast"),
    (r"\bdkar\b|\bdakaar\b|\bdkhar\b", "dakar"),
    (r"\bfartin\b|\bfaart\b|\bfartss\b", "farts"),
    (r"\bburpin\b|\bburpss\b|\bberp\b", "burps"),
]

_DEPT_CLINICAL_GLOSS: Dict[str, str] = {
    "dep_emg": "emergency or critical trauma",
    "dep_card": "chest or heart concern",
    "dep_pulm": "breathing or lung issue",
    "dep_neuro": "headache, migraine, or dizziness",
    "dep_ortho": "bone, joint, back, or sprain pain",
    "dep_gastro": "stomach upset, acidity, or digestive issue",
    "dep_ophta": "eye or vision issue",
    "dep_ent": "ear, nose, or throat issue",
    "dep_derm": "skin rash, allergy, or itching",
    "dep_gyn": "women health or maternity concern",
    "dep_ped": "child or pediatric care",
    "dep_uro": "urinary or kidney concern",
    "dep_onc": "oncology or tumor screening",
    "dep_psych": "sleep, stress, or mental wellness",
    "dep_pharm": "medicines or pharmacy pickup",
    "dep_gen": "fever, cold, cough, or general checkup",
}


def normalize_bilingual_text(text: str) -> str:
    """Normalize common Hindi/Hinglish spellings & typos into clean clinical keywords."""
    out = (text or "").lower().strip()
    if not out:
        return ""
    for pat, repl in _HINGLISH_FIXES:
        out = re.sub(pat, repl, out)
    return re.sub(r"\s{2,}", " ", out).strip()


_ALL_VOCAB: Dict[str, Tuple[str, float]] = {}
for _dep, _pairs in DEPT_RULES.items():
    for _phrase, _w in _pairs:
        if " " not in _phrase and re.match(r"^[a-z]{3,}$", _phrase) and _phrase not in {"eye", "leg", "arm", "hip", "kid", "fit", "flu"}:
            _ALL_VOCAB[_phrase] = (_dep, _w * 0.72)


import json as _json
import os as _os

_LEARNED_SYMPTOMS_FILE = _os.path.join(
    _os.path.dirname(_os.path.dirname(_os.path.dirname(_os.path.dirname(_os.path.abspath(__file__))))),
    "data",
    "qwen_learned_symptoms.json",
)
_LEARNED_SYMPTOMS_CACHE: Dict[str, dict] = {}
_LEARNED_SYMPTOMS_MTIME: float = -1.0


def _load_learned_symptoms() -> Dict[str, dict]:
    global _LEARNED_SYMPTOMS_CACHE, _LEARNED_SYMPTOMS_MTIME
    try:
        if not _os.path.exists(_LEARNED_SYMPTOMS_FILE):
            return _LEARNED_SYMPTOMS_CACHE
        mt = _os.path.getmtime(_LEARNED_SYMPTOMS_FILE)
        if mt != _LEARNED_SYMPTOMS_MTIME:
            with open(_LEARNED_SYMPTOMS_FILE, "r", encoding="utf-8") as fh:
                data = _json.load(fh)
            if isinstance(data, dict):
                _LEARNED_SYMPTOMS_CACHE = data
            _LEARNED_SYMPTOMS_MTIME = mt
    except Exception:
        pass
    return _LEARNED_SYMPTOMS_CACHE


def learn_symptom_mapping(phrase: str, dept_id: str, clinical_meaning: str = "") -> None:
    """Persist verified casual/typo symptom phrase -> department mapping for continual recall."""
    clean_phrase = re.sub(r"\s+", " ", (phrase or "").lower()).strip()
    if not clean_phrase or len(clean_phrase) < 3 or dept_id not in DEPT_META:
        return
    try:
        cache = dict(_load_learned_symptoms())
        entry = cache.get(clean_phrase)
        hits = int((entry or {}).get("hits", 0)) + 1
        cache[clean_phrase] = {
            "dept_id": dept_id,
            "clinical_meaning": (clinical_meaning or "").strip()[:180],
            "hits": hits,
        }
        _os.makedirs(_os.path.dirname(_LEARNED_SYMPTOMS_FILE), exist_ok=True)
        with open(_LEARNED_SYMPTOMS_FILE, "w", encoding="utf-8") as fh:
            _json.dump(cache, fh, ensure_ascii=False, indent=2)
        global _LEARNED_SYMPTOMS_CACHE, _LEARNED_SYMPTOMS_MTIME
        _LEARNED_SYMPTOMS_CACHE = cache
        _LEARNED_SYMPTOMS_MTIME = _os.path.getmtime(_LEARNED_SYMPTOMS_FILE)
    except Exception:
        pass


def _detect_lang(text: str) -> str:
    if any("\u0900" <= ch <= "\u097F" for ch in text):
        return "hi"
    lower = normalize_bilingual_text(text)
    hi_hits = sum(1 for k in LANG_HI_WORDS if re.search(r"\b" + re.escape(k) + r"\b", lower))
    if hi_hits >= 1:
        return "hinglish"
    return "en"


def classify(text: str, hf_token: Optional[str] = None) -> dict:
    """
    Classify patient utterance into `{intent, department, dept_id, code, urgency, is_emergency, confidence, lang, matched_terms, source}`.
    Uses exact weighted clinical scoring + fuzzy spelling/phonetic rescue across all 16 departments.
    """
    if not text or not text.strip():
        return {
            "intent": "QUERY",
            "department": "General Medicine",
            "dept_id": "dep_gen",
            "code": "GEN",
            "urgency": "LOW",
            "is_emergency": False,
            "confidence": 0.4,
            "lang": "en",
            "matched_terms": [],
            "source": "empty",
        }

    lang = _detect_lang(text)
    raw_lower = text.lower().strip()
    lower = normalize_bilingual_text(raw_lower)
    tokens = re.findall(r"[a-zA-Z\u0900-\u097F']+", lower)

    # Confirm / Deny fast path
    if tokens and len(tokens) <= 5:
        if any(t in DENY_WORDS for t in tokens):
            return {
                "intent": "DENY",
                "department": "General Medicine",
                "dept_id": "dep_gen",
                "code": "GEN",
                "urgency": "LOW",
                "is_emergency": False,
                "confidence": 0.94,
                "lang": lang,
                "matched_terms": [],
                "source": "keyword_deny",
            }
        if any(t in CONFIRM_WORDS for t in tokens):
            return {
                "intent": "CONFIRM",
                "department": "General Medicine",
                "dept_id": "dep_gen",
                "code": "GEN",
                "urgency": "LOW",
                "is_emergency": False,
                "confidence": 0.94,
                "lang": lang,
                "matched_terms": [],
                "source": "keyword_confirm",
            }

    scores: Dict[str, float] = {dep: 0.0 for dep in DEPT_RULES}
    matched: Dict[str, List[str]] = {dep: [] for dep in DEPT_RULES}

    # Apply continually learned patient symptom memory before fuzzy fallback
    learned = _load_learned_symptoms()
    if learned:
        for l_phrase, meta in learned.items():
            if l_phrase in lower and isinstance(meta, dict):
                l_dep = str(meta.get("dept_id") or "")
                if l_dep in scores:
                    scores[l_dep] += 3.2
                    matched[l_dep].append(f"learned:{l_phrase}")

    # Exact weighted phrase & token scoring
    for dep, pairs in DEPT_RULES.items():
        for phrase, weight in pairs:
            hit = False
            if re.match(r"^[a-z0-9]+$", phrase) and len(phrase) <= 4:
                hit = bool(re.search(r"\b" + re.escape(phrase) + r"\b", lower))
            else:
                hit = phrase in lower
            if hit:
                scores[dep] += weight
                matched[dep].append(phrase)

    # Fuzzy phonetic spelling rescue if weak exact hits (catches STT misspellings like "stomac", "fevr", "cardio")
    fuzzy_skip = {
        "should", "could", "would", "about", "there", "where", "which", "thing",
        "think", "right", "first", "please", "check", "start", "phone", "number",
        "email", "report", "patient", "doctor", "hospital", "today", "tomorrow",
        "maybe", "really", "actually", "going", "doing", "having", "wrong",
        "kinda", "kind", "little", "feeling", "good", "hello", "sorry", "thanks",
    }
    if max(scores.values()) < 2.0:
        for tok in tokens:
            if len(tok) < 4 or not tok.isascii() or tok in fuzzy_skip:
                continue
            cutoff = 0.86 if len(tok) == 4 else 0.78
            close = difflib.get_close_matches(tok, _ALL_VOCAB.keys(), n=1, cutoff=cutoff)
            if close:
                dep, w = _ALL_VOCAB[close[0]]
                scores[dep] += w
                matched[dep].append(f"{tok}~{close[0]}")

    best_dept_id = max(scores, key=lambda d: scores[d])
    best_score = scores[best_dept_id]

    if best_score <= 0.0:
        if tokens and len(tokens) <= 5 and any(t in GREET_WORDS for t in tokens):
            return {
                "intent": "GREETING",
                "department": "General Medicine",
                "dept_id": "dep_gen",
                "code": "GEN",
                "urgency": "LOW",
                "is_emergency": False,
                "confidence": 0.96,
                "lang": lang,
                "matched_terms": [],
                "source": "greeting",
            }
        return {
            "intent": "QUERY",
            "department": "General Medicine",
            "dept_id": "dep_gen",
            "code": "GEN",
            "urgency": "LOW",
            "is_emergency": False,
            "confidence": 0.55,
            "lang": lang,
            "matched_terms": [],
            "source": "query",
        }

    # Emergency elevation: severe chest pain + breathlessness or explicit emergency
    is_emg = best_dept_id == "dep_emg" or (scores["dep_card"] >= 3.5 and any(w in lower for w in ("severe", "tight", "breath", "sweating", "behosh", "collapse")))
    has_high_cue = any(cue in lower for cue in HIGH_URGENCY_CUES)

    if is_emg or has_high_cue:
        urgency = "HIGH"
    elif best_dept_id != "dep_gen" or best_score >= 2.8:
        urgency = "MEDIUM"
    else:
        urgency = "LOW"

    dept_name, dept_code = DEPT_META.get(best_dept_id, ("General Medicine", "GEN"))
    confidence = round(min(0.99, 0.58 + (best_score / 10.0)), 2)
    clinical_meaning = _DEPT_CLINICAL_GLOSS.get(best_dept_id, dept_name)

    safe_print(f"[CLASSIFIER] {best_dept_id} ({dept_name}) score={best_score:.1f} urgency={urgency} lang={lang} terms={matched[best_dept_id]}")
    return {
        "intent": "MEDICAL",
        "department": dept_name,
        "dept_id": best_dept_id,
        "code": dept_code,
        "urgency": urgency,
        "is_emergency": is_emg,
        "confidence": confidence,
        "lang": lang,
        "matched_terms": matched[best_dept_id][:5],
        "clinical_meaning": clinical_meaning,
        "normalized_text": lower,
        "source": "weighted_clinical_classifier",
    }
