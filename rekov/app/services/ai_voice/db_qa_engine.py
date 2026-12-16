"""
rekov/app/services/ai_voice/db_qa_engine.py
===========================================
Zero-RAM real-time hospital database Q&A engine shared across Voice AI, Doctor Directory,
and Receptionist Desk. Supplies verified aggregates to cloud LLMs and provides accurate
bilingual (EN / HI) answers directly from live catalog & queue state even when cloud
providers return 402/429.
"""

from __future__ import annotations

import re
from typing import Any, List, Optional, Tuple


_QUESTION_WORDS_RE = re.compile(
    r"\?|\b(?:what|which|when|where|who|whom|whose|why|how|many|much|lowest|cheapest|minimum|"
    r"least|min|highest|costliest|fastest|quickest|shortest|fee|fees|cost|price|pricing|"
    r"wait|waiting|room|shift|timing|schedule|package|packages|combo|combos|plan|queue|"
    r"count|total|tell|explain|show|details|info|status|available|kitna|kitne|kitni|kya|"
    r"kaun|kahan|kaha|kaise|kab|sabse|kam|sasta|kharcha|daam)\b|"
    r"(?:क्या|कौन|कहाँ|कहां|कैसे|कब|कितना|कितने|कितनी|सबसे\s*कम|फीस|पैकेज|कॉम्बो|कतार|मरीज|उपलब्ध)",
    re.IGNORECASE,
)

_BOOKING_INTENT_RE = re.compile(
    r"^(?:book|booking|select|choose|pick|reserve|take|want)\b",
    re.IGNORECASE,
)

_NAME_INTRO_RE = re.compile(
    r"^(?:hi+|hello+|hey+|my\s+(?:full\s+)?name\s+is|i\s+am|this\s+is|name\s*[:\-])\b",
    re.IGNORECASE,
)


def is_hi_lang(lang: str) -> bool:
    return (lang or "").lower().startswith("hi") or (lang or "").lower() == "hinglish"


def looks_like_informational_question(text: str) -> bool:
    """Detect whether user text is asking for DB info rather than selecting a doctor/name."""
    raw = (text or "").strip()
    if not raw:
        return False
    low = raw.lower()
    if re.match(r"^(?:doctor|dr|option|number|no\.?)?\s*#?\s*\d{1,2}\s*$", low):
        return False
    if _BOOKING_INTENT_RE.match(low) and "?" not in raw:
        return False
    tokens = re.findall(r"[a-z0-9\u0900-\u097f]+", low)
    if tokens and all(len(t) == 1 for t in tokens):
        return False
    if _NAME_INTRO_RE.match(low) and "?" not in raw and not _QUESTION_WORDS_RE.search(raw):
        return False
    if _QUESTION_WORDS_RE.search(raw):
        return True
    multi_letter = [t for t in tokens if len(t) >= 2]
    if len(multi_letter) >= 6:
        return True
    return False


def _clean_fee(val: Any) -> float:
    try:
        return float(str(val or 0).replace(",", "").strip())
    except Exception:
        return 0.0


def _clean_wait(val: Any) -> int:
    """Parse integer wait minutes safely, preserving `0` (unlike `val or 99`)."""
    if val is None or isinstance(val, bool):
        return 99
    s = str(val).strip()
    if not s:
        return 99
    m = re.search(r"\d+", s)
    if not m:
        return 99
    try:
        return int(m.group(0))
    except Exception:
        return 99


def _fmt_fee(val: Any) -> str:
    f = _clean_fee(val)
    return str(int(f)) if f.is_integer() else f"{f:.2f}"


def _is_avail(doc: dict) -> bool:
    raw = doc.get("is_available")
    if isinstance(raw, bool):
        return raw and str(doc.get("status", "")).upper() != "ABSENT"
    return str(raw or "").lower() in ("true", "1", "yes") and str(doc.get("status", "")).upper() != "ABSENT"


def _dept_map(depts: List[dict]) -> dict[str, str]:
    return {str(d.get("id") or ""): str(d.get("name") or "") for d in depts}


def _term_matches(term: str, low_q: str, raw_q: str) -> bool:
    if any("\u0900" <= ch <= "\u097F" for ch in term):
        return term in raw_q
    if " " in term:
        return term in low_q
    # Word-boundary regex prevents "ent" matching "department"/"patient" or "kid" matching "kidney".
    if len(term) <= 5:
        return bool(re.search(rf"\b{re.escape(term)}\b", low_q))
    return term in low_q


def match_department_in_query(query: str, depts: List[dict]) -> Optional[str]:
    raw = (query or "").strip()
    low = raw.lower()
    for d in depts:
        dname = str(d.get("name") or "").lower()
        dcode = str(d.get("code") or "").lower()
        if dname and dname in low:
            return d.get("id")
        if dcode and len(dcode) >= 2 and re.search(rf"\b{re.escape(dcode)}\b", low):
            return d.get("id")

    aliases = (
        ("dep_card", ("cardio", "heart", "dil", "ecg", "chest pain", "कार्डियोलॉजी", "दिल", "हृदय")),
        ("dep_gen", ("general", "fever", "cold", "cough", "checkup", "physician", "बुखार", "जुकाम", "सामान्य")),
        ("dep_ortho", ("ortho", "bone", "fracture", "joint", "knee", "back pain", "हड्डी", "ऑर्थोपेडिक")),
        ("dep_ped", ("pediat", "paediat", "child", "baby", "kid", "बच्चा", "शिशु")),
        ("dep_neuro", ("neuro", "brain", "migraine", "headache", "stroke", "सिरदर्द", "न्यूरो")),
        ("dep_derm", ("derm", "skin", "rash", "त्वचा", "चर्म")),
        ("dep_ent", ("ent", "ear", "nose", "throat", "कान", "नाक", "गला")),
        ("dep_ophta", ("ophth", "eye", "vision", "आंख", "आँख")),
        ("dep_gyn", ("gyn", "obst", "pregnan", "महिला", "प्रसूति")),
        ("dep_emg", ("emerg", "accident", "trauma", "urgent", "आपात", "इमरजेंसी")),
        ("dep_pharm", ("pharm", "pharmacy", "medicine", "फार्मेसी", "दवा")),
    )
    for dep_id, terms in aliases:
        if any(_term_matches(t, low, raw) for t in terms):
            if any(str(d.get("id")) == dep_id for d in depts):
                return dep_id
    return None


def find_doctors_in_query(query: str, docs: List[dict]) -> List[dict]:
    low = re.sub(r"\bdr\.?\b", " ", (query or "").lower())
    low = re.sub(r"\s+", " ", low).strip()
    hits: List[Tuple[int, dict]] = []
    for doc in docs:
        raw_name = str(doc.get("name") or "")
        clean_name = re.sub(r"^dr\.?\s*", "", raw_name.lower()).strip()
        if not clean_name:
            continue
        if clean_name in low:
            hits.append((10, doc))
            continue
        parts = [p for p in clean_name.split() if len(p) >= 4]
        matched_parts = sum(1 for p in parts if re.search(rf"\b{re.escape(p)}\b", low))
        if matched_parts >= 1 and (len(parts) <= 1 or matched_parts >= 2 or f"dr {parts[-1]}" in query.lower() or f"dr. {parts[-1]}" in query.lower()):
            hits.append((matched_parts * 3, doc))
    hits.sort(key=lambda x: x[0], reverse=True)
    return [d for _, d in hits]


def compute_catalog_aggregates(
    depts: List[dict],
    docs: List[dict],
    combos: List[dict],
    matched_dept_id: Optional[str] = None,
) -> str:
    """Return accurate pre-computed min-fee, fastest-wait, and counts for LLM grounding."""
    dmap = _dept_map(depts)
    scoped = [d for d in docs if (not matched_dept_id or d.get("department_id") == matched_dept_id)]
    avail = [d for d in scoped if _is_avail(d)]
    pool = avail or scoped
    if not pool:
        return f"Departments={len(depts)}, Doctors={len(docs)}, Packages={len(combos)}."

    cheapest = min(pool, key=lambda d: (_clean_fee(d.get("consultation_fee")), _clean_wait(d.get("estimated_wait_minutes"))))
    fastest = min(pool, key=lambda d: (_clean_wait(d.get("estimated_wait_minutes")), _clean_fee(d.get("consultation_fee"))))
    dept_lbl = dmap.get(matched_dept_id, "Hospital-wide") if matched_dept_id else "Hospital-wide"
    return (
        f"{dept_lbl}: {len(avail)}/{len(scoped)} available | "
        f"Lowest fee={cheapest.get('name')} ({cheapest.get('room_number')}, Rs.{_fmt_fee(cheapest.get('consultation_fee'))}, ~{cheapest.get('estimated_wait_minutes', '?')}m) | "
        f"Shortest wait={fastest.get('name')} ({fastest.get('room_number')}, ~{fastest.get('estimated_wait_minutes', '?')}m, Rs.{_fmt_fee(fastest.get('consultation_fee'))}) | "
        f"Total packages={len(combos)}."
    )


def answer_public_db_question(
    query: str,
    depts: List[dict],
    docs: List[dict],
    combos: List[dict],
    queue_tickets: Optional[List[Any]] = None,
    lang: str = "en",
) -> Optional[str]:
    """Answer real-time public DB questions in EN or HI without exposing patient PII."""
    raw = (query or "").strip()
    if not raw:
        return None
    low = raw.lower()
    hi = is_hi_lang(lang) or bool(re.search(r"[\u0900-\u097F]", raw))
    dmap = _dept_map(depts)
    matched_dept_id = match_department_in_query(raw, depts)
    doc_hits = find_doctors_in_query(raw, docs)

    # 1. Health packages / combos query
    if any(k in low for k in ("combo", "combos", "package", "packages", "wellness", "health check", "checkup package")) or any(
        w in raw for w in ("पैकेज", "कॉम्बो", "हेल्थ चेक")
    ):
        if not combos:
            return (
                "अभी कोई हेल्थ कॉम्बो पैकेज उपलब्ध नहीं है।"
                if hi
                else "No health combo packages are currently configured."
            )
        items = []
        for c in combos[:6]:
            title = c.get("title") or c.get("name") or "Package"
            price = _fmt_fee(c.get("price"))
            desc = str(c.get("description") or "").strip()
            items.append(f"• {title} — Rs. {price}" + (f" ({desc})" if desc else ""))
        hdr = f"REKOV में {len(combos)} हेल्थ पैकेज उपलब्ध हैं:" if hi else f"We have {len(combos)} health checkup packages available:"
        return f"{hdr}\n" + "\n".join(items)

    # 2. Public live queue / waiting patient counts (no PII)
    if any(k in low for k in ("waiting", "queue", "in line", "how many patient", "ticket", "tickets")) or any(
        w in raw for w in ("कतार", "कितने मरीज", "टिकट", "वेटिंग")
    ):
        all_t = list(queue_tickets or [])
        active = [t for t in all_t if str((t.get("status") if isinstance(t, dict) else getattr(t, "status", "")) or "").upper() in ("WAITING", "NOW_CALLING", "IN_CONSULTATION")]
        waiting = [t for t in all_t if str((t.get("status") if isinstance(t, dict) else getattr(t, "status", "")) or "").upper() == "WAITING"]
        calling = [t for t in all_t if str((t.get("status") if isinstance(t, dict) else getattr(t, "status", "")) or "").upper() == "NOW_CALLING"]
        if hi:
            return (
                f"लाइव कतार स्थिति: अभी {len(waiting)} मरीज कतार में प्रतीक्षा कर रहे हैं"
                + (f" ({len(calling)} की कॉल चल रही है, कुल सक्रिय टिकट: {len(active)})।" if active else "।")
            )
        return (
            f"Live queue status: {len(waiting)} patient(s) currently WAITING"
            + (f", {len(calling)} NOW CALLING ({len(active)} active total across {len(all_t)} today)." if all_t else ".")
        )

    # 3. Specific doctor inquiry (room / fee / wait / shift / availability)
    if doc_hits:
        d = doc_hits[0]
        dep_n = dmap.get(str(d.get("department_id") or ""), "General")
        avail_txt = ("उपलब्ध" if _is_avail(d) else "अवकाश पर") if hi else ("Available" if _is_avail(d) else "Off-duty")
        room = str(d.get("room_number") or "TBD")
        fee = _fmt_fee(d.get("consultation_fee"))
        wait = d.get("estimated_wait_minutes", 10)
        shift = str(d.get("shift_schedule") or "09:00 AM - 05:00 PM")
        if hi:
            return (
                f"{d.get('name')} ({dep_n}) अभी {avail_txt} हैं — "
                f"कमरा: {room}, फीस: Rs. {fee}, अनुमानित प्रतीक्षा: ~{wait} मिनट (शिफ्ट: {shift})।"
            )
        return (
            f"{d.get('name')} ({dep_n}) is {avail_txt} in {room} | "
            f"Fee: Rs. {fee} | Wait: ~{wait}m | Shift: {shift}."
        )

    # 4. Lowest/highest fee or shortest/fastest wait lookup
    asks_lowest_fee = (
        any(k in low for k in ("lowest", "cheapest", "minimum", "least", "affordable", "budget", "low fee", "min fee"))
        or any(w in raw for w in ("सबसे कम", "सस्ता", "कम फीस"))
    )
    asks_fastest = (
        any(k in low for k in ("fastest", "shortest", "quickest", "lowest wait", "min wait", "less wait"))
        or any(w in raw for w in ("सबसे जल्दी", "कम समय", "कम इंतजार"))
    )
    asks_highest_fee = any(k in low for k in ("highest", "costliest", "expensive", "max fee"))
    if asks_lowest_fee or asks_fastest or asks_highest_fee:
        scoped = [d for d in docs if (not matched_dept_id or d.get("department_id") == matched_dept_id)]
        avail = [d for d in scoped if _is_avail(d)]
        pool = avail or scoped
        if pool:
            if asks_lowest_fee:
                pick = min(pool, key=lambda d: (_clean_fee(d.get("consultation_fee")), _clean_wait(d.get("estimated_wait_minutes"))))
                metric_hi, metric_en = "सबसे कम फीस", "lowest fee"
            elif asks_highest_fee:
                pick = max(pool, key=lambda d: _clean_fee(d.get("consultation_fee")))
                metric_hi, metric_en = "अधिकतम फीस", "highest fee"
            else:
                pick = min(pool, key=lambda d: (_clean_wait(d.get("estimated_wait_minutes")), _clean_fee(d.get("consultation_fee"))))
                metric_hi, metric_en = "सबसे कम प्रतीक्षा समय", "shortest wait"
            dep_n = dmap.get(str(pick.get("department_id") or ""), "Hospital")
            scope_lbl = dmap.get(matched_dept_id, "अस्पताल" if hi else "all departments") if matched_dept_id else ("अस्पताल" if hi else "all departments")
            fee = _fmt_fee(pick.get("consultation_fee"))
            wait = pick.get("estimated_wait_minutes", 10)
            if hi:
                return f"{scope_lbl} में {metric_hi} {pick.get('name')} ({dep_n}, {pick.get('room_number')}) के पास है — फीस: Rs. {fee}, प्रतीक्षा: ~{wait} मिनट।"
            return f"In {scope_lbl}, {pick.get('name')} ({dep_n}, {pick.get('room_number')}) has the {metric_en}: Rs. {fee} | Wait: ~{wait}m."

    # 5. Department list or doctor count in a department
    asks_depts = any(k in low for k in ("department", "departments", "depts", "specialties")) or "विभाग" in raw
    asks_docs = any(k in low for k in ("doctor", "doctors", "specialist", "specialists")) or any(w in raw for w in ("डॉक्टर", "चिकित्सक"))
    if asks_docs and matched_dept_id:
        dep_n = dmap.get(matched_dept_id, matched_dept_id)
        all_in_dept = [d for d in docs if d.get("department_id") == matched_dept_id]
        avail_in_dept = [d for d in all_in_dept if _is_avail(d)]
        top_lines = ", ".join(
            f"{d.get('name')} ({d.get('room_number')}, Rs. {_fmt_fee(d.get('consultation_fee'))}, ~{d.get('estimated_wait_minutes', '?')}m)"
            for d in (avail_in_dept or all_in_dept)[:4]
        )
        if hi:
            return f"{dep_n} में {len(all_in_dept)} डॉक्टर पंजीकृत हैं ({len(avail_in_dept)} अभी उपलब्ध): {top_lines}।"
        return f"{dep_n} has {len(all_in_dept)} doctor(s) ({len(avail_in_dept)} available now): {top_lines}."

    if asks_depts and not matched_dept_id:
        names = ", ".join(str(d.get("name") or "?") for d in depts[:16])
        if hi:
            return f"REKOV अस्पताल में {len(depts)} विभाग हैं: {names}।"
        return f"REKOV Hospital has {len(depts)} departments: {names}."

    return None
