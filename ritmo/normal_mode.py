"""
ritmo/normal_mode.py
====================
RITMO Normal Mode -- Guided 4-step registration matching the Web UI (`/kiosk`).
Works both when the Web UI server is running and completely standalone/offline.

Flow (100% aligned with Web UI Kiosk):
  Step 1: Patient Identity  (Name, Phone, optional Age)
  Step 2: Select a Service  (Live 16-department catalog from Web UI CSV/API)
  Step 3: Choose Doctor & Health Combos (Duty Specialist or specific Doctor + Add-on Combos)
  Step 4: Express Triage    (Skip Vitals or enter BP / HR / Temp / Pain / Symptoms)
  Step 5: Complete Check-In (Exact Web UI Digital Ticket Card, PDF receipts, QR code)
"""

import os
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

# -- Language layer -----------------------------------------------------------
try:
    from language.manager import LM, T, T_dept, LANGUAGES
    _LANG_OK = True
except ImportError:
    _LANG_OK = False
    def T(k, fb=""): return fb or k
    def T_dept(k): return ""
    class _FakeLM:
        active = "en"
        def colored(self, t): return t
        @property
        def flag(self): return "[EN]"
        @property
        def color(self): return "\x1b[36;1m"
    LM = _FakeLM()

# -- TTS (ElevenLabs / edge-tts) ----------------------------------------------
try:
    from language.tts_engine import speak_async as _speak
except Exception:
    def _speak(text, lang=None): pass

# -- ANSI ---------------------------------------------------------------------
_RESET   = "\x1b[0m"
_TEAL    = "\x1b[38;5;43m"
_CYAN    = "\x1b[36;1m"
_GREEN   = "\x1b[32;1m"
_YELLOW  = "\x1b[33;1m"
_RED     = "\x1b[31;1m"
_WHITE   = "\x1b[97;1m"
_DIM     = "\x1b[2m"
_MAGENTA = "\x1b[35;1m"

def _c(col, txt): return f"{col}{txt}{_RESET}"
def teal(t):    return _c(_TEAL,    t)
def cyan(t):    return _c(_CYAN,    t)
def green(t):   return _c(_GREEN,   t)
def yellow(t):  return _c(_YELLOW,  t)
def red(t):     return _c(_RED,     t)
def white(t):   return _c(_WHITE,   t)
def dim(t):     return _c(_DIM,     t)
def magenta(t): return _c(_MAGENTA, t)


def _clear():
    os.system("cls" if sys.platform == "win32" else "clear")


def _lang_badge() -> str:
    return f"  {LM.color}{LM.flag}{_RESET}"


def _banner():
    _clear()
    try:
        from rekov_credits import print_rekov_credits
        print_rekov_credits(compact=True, show_contributors=False)
    except Exception:
        pass
    print()
    lang_line = _lang_badge() + dim(f"  {LM.active.upper()} / MediVERSE Kiosk (CLI)")
    print(teal("  +------------------------------------------------------------+"))
    print(teal("  |") + white("   REKOV MediVERSE  --  Express Kiosk Check-In (CLI)      ") + teal("|"))
    print(teal("  +------------------------------------------------------------+"))
    print()
    print(lang_line)
    print()
    print(dim(f"  {T('back_hint', 'Type 0 to go back.')}"))
    print(dim("  -" * 30))
    print()
    _speak(T("welcome_short", "Welcome to REKOV. Please fill in the patient details."))


def _field(label: str, step: int, total: int, default: str = "", required: bool = False, digits_exact: int | None = None) -> str | None:
    tag = f"[{step}/{total}]"
    prompt = f"  {dim(tag)} {LM.color}{label}{_RESET}"
    if default:
        prompt += dim(f"  (default: {default})")
    prompt += "\n  > "

    while True:
        try:
            val = input(prompt).strip()
        except (KeyboardInterrupt, EOFError):
            return None

        if val == "0" or val.lower() in ("skip", "cancel", "exit", "quit", "back"):
            return None

        if _LANG_OK and val:
            from language.manager import detect_lang
            detected = detect_lang(val)
            if detected and detected != LM.active and detected in LANGUAGES:
                print(dim(f"  [Language detected: {LANGUAGES[detected]['name']}. Switching...]"))
                LM.set(detected)

        if val:
            if digits_exact is not None:
                from ritmo.ticketflow import is_valid_10_digit_phone
                clean = val.strip()
                valid = (is_valid_10_digit_phone(clean) if digits_exact == 10
                         else (len(clean) == digits_exact and all("0" <= c <= "9" for c in clean)))
                if not valid:
                    print(red(f"  Please enter an exact {digits_exact}-digit number (digits only)."))
                    continue
                return clean
            return val
        if default:
            return default
        if not required:
            return ""
        print(red(f"  '{label}' is required."))


def _dept_picker(step: int, total: int) -> dict | None:
    from ritmo.ticketflow import get_departments
    depts = get_departments()

    print()
    print(f"  {dim(f'[{step}/{total}]')} {LM.color}{T('your_dept', 'SELECT A SERVICE (Department)')}{_RESET}:")
    print()
    for idx, d in enumerate(depts, 1):
        did = d.get("id", "")
        local_name = T_dept(did) or d.get("name", did)
        code = d.get("code", "")
        wait_m = d.get("wait_time_minutes", 5)
        docs_cnt = d.get("active_doctors_count", 0)
        marker = "  [!]" if did == "dep_emg" else ""
        print(
            f"    {LM.color}{idx:>2}{_RESET}  {local_name:<24} "
            f"{dim(f'[{code}]  Wait: ~{wait_m}m  ({docs_cnt} doctors)')}{red(marker)}"
        )
    print()
    print(dim(f"  Enter 1-{len(depts)}, press Enter for {depts[0]['name']}, or 0 to go back."))
    print()

    while True:
        try:
            val = input("  > ").strip()
        except (KeyboardInterrupt, EOFError):
            return None

        if val == "0" or val.lower() in ("back", "skip", "cancel"):
            return None
        if val == "":
            return depts[0]
        if val.isdigit():
            i = int(val)
            if 1 <= i <= len(depts):
                return depts[i - 1]
        print(red(f"  Invalid '{val}'. Enter 1-{len(depts)} or 0 to go back."))


def _doctor_and_combo_picker(dept: dict, step: int, total: int) -> tuple[dict | None, list[dict]] | None:
    from ritmo.ticketflow import get_doctors, get_combos
    docs = get_doctors(dept["id"])
    combos = get_combos()

    print()
    print(f"  {dim(f'[{step}/{total}]')} {LM.color}SELECT A DOCTOR — {dept['name']}{_RESET}:")
    print()
    print(f"    {green(' 0')}  {white('Next Available Duty Specialist')}  {dim('(Fastest Queue · ₹35.00 · Wait: ~5m)')}")
    for idx, doc in enumerate(docs, 1):
        avail = green("AVAILABLE") if doc.get("is_available", True) else red("UNAVAILABLE")
        fee = float(doc.get("consultation_fee", 35.0))
        wait_m = doc.get("estimated_wait_minutes", 5)
        room = doc.get("room_number", "TBD")
        rating = doc.get("rating", 4.8)
        print(
            f"    {LM.color}{idx:>2}{_RESET}  {doc['name']:<26} "
            f"{dim(f'{room} · ₹{fee:.0f} · ~{wait_m}m · ★{rating}')}  [{avail}]"
        )
    print()
    print(dim(f"  Enter 0-{len(docs)} (Enter = Duty Specialist) or 'back' to cancel."))

    selected_doc = None
    while True:
        try:
            val = input("  > ").strip()
        except (KeyboardInterrupt, EOFError):
            return None
        if val.lower() in ("back", "cancel", "quit", "exit"):
            return None
        if val == "" or val == "0":
            selected_doc = None
            break
        if val.isdigit():
            i = int(val)
            if 1 <= i <= len(docs):
                selected_doc = docs[i - 1]
                break
        print(red(f"  Invalid '{val}'. Enter 0-{len(docs)}."))

    selected_combos: list[dict] = []
    if combos:
        print()
        print(f"  {LM.color}HEALTH COMBO PACKAGES (Optional Add-Ons){_RESET}:")
        print()
        for idx, c in enumerate(combos, 1):
            c_price = float(c["price"])
            c_bump = c.get("priority_bump", 0)
            c_desc = c.get("description", "")
            print(
                f"    {LM.color}{idx:>2}{_RESET}  {c['title']:<32} "
                f"{yellow(f'₹{c_price:.0f}')}  {dim(f'(+{c_bump} priority · {c_desc})')}"
            )
        print()
        print(dim("  Enter numbers separated by comma (e.g. 1,2), or press Enter to skip:"))
        try:
            cval = input("  > ").strip()
        except (KeyboardInterrupt, EOFError):
            return None
        if cval.lower() in ("back", "cancel", "quit", "exit"):
            return None
        if cval:
            for part in cval.replace(" ", ",").split(","):
                part = part.strip()
                if part.isdigit():
                    ci = int(part)
                    if 1 <= ci <= len(combos) and combos[ci - 1] not in selected_combos:
                        selected_combos.append(combos[ci - 1])

    return selected_doc, selected_combos


def _vitals_picker(step: int, total: int) -> dict | None:
    """Match Web UI `/kiosk/vitals`: SKIP VITALS or enter vitals."""
    print()
    print(f"  {dim(f'[{step}/{total}]')} {LM.color}EXPRESS TRIAGE (Vitals){_RESET}:")
    print(dim("  Press Enter or 'S' to SKIP VITALS, 'E' to enter vitals, or '0' to cancel."))
    try:
        choice = input("  > ").strip().lower()
    except (KeyboardInterrupt, EOFError):
        return None

    if choice in ("0", "back", "cancel", "quit", "exit"):
        return None
    if choice in ("", "s", "skip"):
        return {
            "systolic_bp": 0,
            "diastolic_bp": 0,
            "heart_rate": 0,
            "temperature_c": 0.0,
            "pain_score": 0,
            "symptoms": [],
        }

    def _num(prompt_txt: str, default_val, cast_fn):
        raw = input(f"    {prompt_txt} {dim(f'(default {default_val})')}: ").strip()
        if not raw:
            return default_val
        try:
            return cast_fn(raw)
        except Exception:
            return default_val

    sys_bp = _num("Systolic BP (mmHg)", 120, int)
    dia_bp = _num("Diastolic BP (mmHg)", 80, int)
    hr = _num("Heart Rate (bpm)", 75, int)
    temp = _num("Temperature (°C)", 36.8, float)
    pain = _num("Pain Score (0-10)", 0, int)
    sym_raw = input(f"    Symptoms {dim('(comma-separated, optional)')}: ").strip()
    symptoms = [s.strip() for s in sym_raw.split(",") if s.strip()] if sym_raw else []

    return {
        "systolic_bp": max(60, min(240, sys_bp)),
        "diastolic_bp": max(40, min(140, dia_bp)),
        "heart_rate": max(40, min(220, hr)),
        "temperature_c": max(34.0, min(42.0, temp)),
        "pain_score": max(0, min(10, pain)),
        "symptoms": symptoms,
    }


def _confirm_box(name: str, phone: str, age: str, dept: dict, doc: dict | None, combos: list[dict], vitals: dict) -> bool:
    base_fee = float(doc["consultation_fee"]) if doc else 35.0
    combo_fee = sum(float(c["price"]) for c in combos)
    total_fee = base_fee + combo_fee
    doc_label = f"{doc['name']} ({doc['room_number']})" if doc else "Duty Specialist (Desk A)"
    combo_label = ", ".join(c["title"] for c in combos) if combos else "None"
    vitals_label = (
        "Skipped"
        if vitals.get("systolic_bp", 0) == 0
        else f"BP {vitals['systolic_bp']}/{vitals['diastolic_bp']}, HR {vitals['heart_rate']}, Temp {vitals['temperature_c']}°C, Pain {vitals['pain_score']}/10"
    )

    print()
    print(magenta("  +-- CHECK-IN SUMMARY (Web UI Kiosk Parity) ---------------------+"))
    print(magenta(f"  |  {'Patient':<13}: {(name or '--'):<46}|"))
    print(magenta(f"  |  {'Phone':<13}: {(phone or '--'):<46}|"))
    print(magenta(f"  |  {'Age':<13}: {(age or '35'):<46}|"))
    print(magenta(f"  |  {'Department':<13}: {dept['name'][:46]:<46}|"))
    print(magenta(f"  |  {'Doctor':<13}: {doc_label[:46]:<46}|"))
    print(magenta(f"  |  {'Combos':<13}: {combo_label[:46]:<46}|"))
    print(magenta(f"  |  {'Vitals':<13}: {vitals_label[:46]:<46}|"))
    print(magenta(f"  |  {'Total Fee':<13}: ₹{total_fee:<45.2f}|"))
    print(magenta("  +" + "-" * 63 + "+"))
    print()

    prompt_str = white(f"  {T('confirm', 'Complete Check-In and issue ticket?')}  {T('yes_no_skip', '[Y/N/0]')} : ")
    while True:
        try:
            choice = input(prompt_str).strip().lower()
        except (KeyboardInterrupt, EOFError):
            return False
        if choice in ("y", "yes", ""):
            return True
        if choice in ("n", "no", "0", "s", "skip", "cancel"):
            return False
        print(red(f"  {T('invalid', 'Invalid input.')}"))


def _do_receipt_prompt(result: dict):
    from ritmo.ticketflow import generate_receipt, print_ascii_qr

    print()
    try:
        q = T("receipt_q", "Show QR code & open PDF receipt?")
        choice = input(white(f"  {q}  [Y/n]: ")).strip().lower()
    except (KeyboardInterrupt, EOFError):
        return
    if choice in ("n", "no"):
        return

    print()
    print(dim("  Preparing digital receipt + QR code..."))
    try:
        receipt = generate_receipt(result)
    except Exception as e:
        print(red(f"  Receipt failed: {e}"))
        return

    if not receipt.get("ok"):
        print(red(f"  {receipt.get('message', 'Receipt generation failed')}"))
        return

    print()
    print(f"  {white(receipt.get('chat_message', ''))}")
    print()

    pub_url = receipt.get("public_url", "")
    if pub_url:
        print_ascii_qr(pub_url, label="Scan QR to open this digital receipt")
        print()

    pdf_path = receipt.get("pdf_path", "")
    try:
        if pdf_path and os.path.isfile(pdf_path):
            if sys.platform == "win32":
                os.startfile(pdf_path)
            elif sys.platform == "darwin":
                os.system(f'open "{pdf_path}"')
            else:
                os.system(f'xdg-open "{pdf_path}"')
            print(dim("  PDF receipt opened automatically."))
    except Exception:
        if pdf_path:
            print(dim(f"  Open manually: {pdf_path}"))
    _speak(T("receipt_ready", "Receipt is ready."))
    print()


def run_normal_mode():
    """Run the full 4-step Web UI Kiosk registration loop in terminal."""
    from ritmo.ticketflow import book_ticket, generate_receipt, print_web_ui_ticket_card

    while True:
        _banner()

        # Step 1 -- Patient Identity
        name = _field(T("your_name", "Patient Name"), 1, 4, required=True)
        if name is None:
            print(yellow(f"\n  {T('cancelled', 'Registration cancelled.')}"))
            return

        print()
        phone = _field(T("your_phone", "Phone Number (10 digits)"), 1, 4, default="0000000000", required=True, digits_exact=10)
        if phone is None:
            print(yellow(f"\n  {T('cancelled', 'Registration cancelled.')}"))
            return

        print()
        age = _field(T("your_age", "Age (optional)"), 1, 4, default="35")
        if age is None:
            print(yellow(f"\n  {T('cancelled', 'Registration cancelled.')}"))
            return

        # Step 2 -- Service / Department
        dept = _dept_picker(2, 4)
        if dept is None:
            print(yellow(f"\n  {T('cancelled', 'Registration cancelled.')}"))
            return

        # Step 3 -- Doctor & Combos
        doc_combo = _doctor_and_combo_picker(dept, 3, 4)
        if doc_combo is None:
            print(yellow(f"\n  {T('cancelled', 'Registration cancelled.')}"))
            return
        doc, combos = doc_combo

        # Step 4 -- Express Triage Vitals
        vitals = _vitals_picker(4, 4)
        if vitals is None:
            print(yellow(f"\n  {T('cancelled', 'Registration cancelled.')}"))
            return

        # Confirm
        if not _confirm_box(name, phone, age, dept, doc, combos, vitals):
            print(yellow("  Going back to form..."))
            continue

        # Book via canonical Web UI QueueService / API
        print()
        print(dim(f"  {T('booking_wait', 'Completing check-in...')}"))
        payload = {
            "department_id": dept["id"],
            "doctor_id": doc["id"] if doc else None,
            "combo_package_ids": [c["id"] for c in combos],
            "vitals": vitals,
            "patient_name": name,
            "phone": phone,
            "age": age,
        }
        try:
            from ritmo.spinner import Spinner
            with Spinner(T("booking_wait", "Issuing ticket...")):
                result = book_ticket(payload)
        except ImportError:
            result = book_ticket(payload)

        if not result.get("ok"):
            print(red(f"  Booking failed: {result.get('message', 'Unknown error')}"))
            print()
            _speak("Booking failed. Please try again.")
        else:
            receipt_info = generate_receipt(result)
            print_web_ui_ticket_card(result, receipt_info=receipt_info)
            _speak(f"{T('ticket_booked', 'Ticket booked.')} {T('your_token', 'Token')} {result.get('token_number', '')}.")
            _do_receipt_prompt(result)

        print()
        try:
            q = T("another", "Register another patient?")
            again = input(white(f"  {q}  [Y/n]: ")).strip().lower()
        except (KeyboardInterrupt, EOFError):
            again = "n"

        if again in ("n", "no", "0"):
            print()
            print(dim(f"  {T('goodbye', 'Thank you. Goodbye!')}"))
            _speak(T("goodbye", "Thank you. Goodbye!"))
            print()
            return


if __name__ == "__main__":
    run_normal_mode()
