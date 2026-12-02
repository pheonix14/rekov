"""
ritmo/voice.py
==============
RITMO Voice Mode — Always-listening speech I/O loop.
Completely terminal-based, no ports needed.

STT options (pick at runtime):
  A — Google Web Speech (free, online, no key) — all 7 languages
  B — Vosk              (100% offline, ~40MB model) — English only by default
  C — Manual (keyboard) — type instead of speaking

TTS:
  ElevenLabs (eleven_multilingual_v2) if elevenlabs_key in config.json
  else edge-tts (free Microsoft neural voices) — all 7 languages

Language: set via language/manager.py LM singleton (persists session)
  /lang command in voice loop to switch language mid-session

Works standalone:
  python ritmo/voice.py
or via interface.py -> 1 -> 3.
"""

import os
import sys
import asyncio
import tempfile
import threading
import time
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

# ── ANSI (minimal, no dependency on ritmocli) ─────────────────────────────────
_RESET   = "\x1b[0m"
_TEAL    = "\x1b[38;5;43m"
_CYAN    = "\x1b[36;1m"
_GREEN   = "\x1b[32;1m"
_YELLOW  = "\x1b[33;1m"
_RED     = "\x1b[31;1m"
_WHITE   = "\x1b[97;1m"
_DIM     = "\x1b[2m"
_MAGENTA = "\x1b[35;1m"

def _t(col, txt): return f"{col}{txt}{_RESET}"
def teal(t):    return _t(_TEAL,    t)
def cyan(t):    return _t(_CYAN,    t)
def green(t):   return _t(_GREEN,   t)
def yellow(t):  return _t(_YELLOW,  t)
def red(t):     return _t(_RED,     t)
def white(t):   return _t(_WHITE,   t)
def dim(t):     return _t(_DIM,     t)
def magenta(t): return _t(_MAGENTA, t)


# ─────────────────────────────────────────────────────────────────────────────
#  DEPENDENCY AUTO-INSTALLER
# ─────────────────────────────────────────────────────────────────────────────

def _pip_install(*pkgs):
    import subprocess
    print(yellow(f"  [VOICE] Installing: {' '.join(pkgs)}..."))
    subprocess.check_call(
        [sys.executable, "-m", "pip", "install", *pkgs, "--quiet"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    print(green(f"  [VOICE] Installed: {' '.join(pkgs)}"))


def _ensure_edge_tts():
    try:
        import edge_tts
        return True
    except ImportError:
        _pip_install("edge-tts")
        return True


def _ensure_pygame():
    try:
        import pygame
        return True
    except ImportError:
        _pip_install("pygame")
        return True


def _ensure_speech_recognition():
    try:
        import speech_recognition
        return True
    except ImportError:
        _pip_install("SpeechRecognition", "PyAudio")
        return True


def _ensure_vosk():
    try:
        import vosk
        return True
    except ImportError:
        _pip_install("vosk")
        return True


# ─────────────────────────────────────────────────────────────────────────────
#  TTS — unified multilingual engine (ElevenLabs -> edge-tts -> silent)
# ─────────────────────────────────────────────────────────────────────────────

try:
    from language.tts_engine import speak as _lang_speak, TTS_ENGINE
    from language.manager    import LM as _LM
    _LANG_VOICE = True
except ImportError:
    _LANG_VOICE  = False
    TTS_ENGINE   = "edge-tts"
    _LM          = None


def speak(text: str, lang: str | None = None):
    """Speak text in the active session language.
    Routes to ElevenLabs (if key set) or edge-tts fallback.
    """
    if not text or not text.strip():
        return
    sentences = text.replace("—", ".").split(".")
    short = ". ".join(s.strip() for s in sentences[:2] if s.strip())
    if _LANG_VOICE:
        _lang_speak(short or text[:200], lang=lang)
    else:
        # Legacy edge-tts fallback
        _ensure_edge_tts()
        _ensure_pygame()
        import edge_tts, pygame
        async def _run():
            with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as f:
                tmp = f.name
            try:
                await edge_tts.Communicate(short or text[:200], "en-IN-NeerjaNeural").save(tmp)
                pygame.mixer.init()
                pygame.mixer.music.load(tmp)
                pygame.mixer.music.play()
                while pygame.mixer.music.get_busy():
                    pygame.time.wait(80)
                pygame.mixer.music.unload()
            finally:
                try: os.unlink(tmp)
                except Exception: pass
        asyncio.run(_run())


# ─────────────────────────────────────────────────────────────────────────────
#  STT — Google / Vosk / Manual
# ─────────────────────────────────────────────────────────────────────────────

class _GoogleSTT:
    """Online STT via Google Web Speech API (free, no key).
    Supports all 7 languages via language code passed to recognize_google.
    """
    name = "Google Web Speech"
    label = "A — Google Web Speech  (online, free, 7 languages)"

    def __init__(self):
        _ensure_speech_recognition()
        import speech_recognition as sr
        self._sr = sr
        self._r  = sr.Recognizer()

    def _lang_code(self) -> str:
        """Return BCP-47 lang code from active session language."""
        try:
            from language.manager import LM
            return LM.stt_code()
        except Exception:
            return "en-IN"

    def listen(self, timeout=6, phrase_limit=15) -> str:
        """Record from mic, return recognised text in active language."""
        sr   = self._sr
        lang = self._lang_code()
        with sr.Microphone() as src:
            self._r.adjust_for_ambient_noise(src, duration=0.3)
            print(dim(f"  [mic] {lang}  — listening..."))
            audio = self._r.listen(src, timeout=timeout, phrase_time_limit=phrase_limit)
        text = self._r.recognize_google(audio, language=lang)
        return text


class _VoskSTT:
    """Offline STT via Vosk (40MB model auto-downloaded)."""
    name = "Vosk Offline"
    label = "B — Vosk Offline STT   (no internet, ~40MB model download)"
    MODEL_DIR = ROOT_DIR / "data" / "vosk-model"

    def __init__(self):
        _ensure_vosk()
        import vosk
        import json
        if not self.MODEL_DIR.exists():
            self._download_model()
        self._model = vosk.Model(str(self.MODEL_DIR))
        self._json = json

    def _download_model(self):
        import urllib.request, zipfile
        MODEL_URL = "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip"
        zip_path = ROOT_DIR / "data" / "vosk-model.zip"
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        print(yellow("  [VOSK] Downloading ~40MB model (one-time)..."))
        urllib.request.urlretrieve(MODEL_URL, zip_path)
        print(yellow("  [VOSK] Extracting..."))
        with zipfile.ZipFile(zip_path, "r") as z:
            z.extractall(zip_path.parent)
        # Rename extracted folder
        for d in zip_path.parent.iterdir():
            if d.is_dir() and "vosk-model" in d.name and d != self.MODEL_DIR:
                d.rename(self.MODEL_DIR)
                break
        zip_path.unlink(missing_ok=True)
        print(green("  [VOSK] Model ready."))

    def listen(self, timeout=6, phrase_limit=15) -> str:
        import vosk
        try:
            import sounddevice as sd
        except ImportError:
            _pip_install("sounddevice")
            import sounddevice as sd

        RATE = 16000
        CHUNK = 4096
        rec = vosk.KaldiRecognizer(self._model, RATE)

        print(dim("  [mic]  Speak now... (Vosk offline)"))
        frames = []
        silence_count = 0
        started = False

        def _cb(indata, f, t, s):
            nonlocal silence_count, started
            data = bytes(indata)
            frames.append(data)
            if rec.AcceptWaveform(data):
                started = True
            silence_count += 1

        with sd.RawInputStream(samplerate=RATE, channels=1, dtype="int16",
                               blocksize=CHUNK, callback=_cb):
            deadline = time.time() + timeout
            while time.time() < deadline:
                time.sleep(0.1)
                if started and silence_count > 20:
                    break

        all_audio = b"".join(frames)
        rec.AcceptWaveform(all_audio)
        result = self._json.loads(rec.FinalResult())
        text = result.get("text", "").strip()
        if not text:
            raise ValueError("No speech detected")
        return text


class _ManualSTT:
    """Keyboard fallback — user types instead of speaking."""
    name = "Manual (keyboard)"
    label = "C — Manual Keyboard    (type instead of speaking)"

    def listen(self, timeout=60, phrase_limit=None) -> str:
        try:
            text = input(cyan("  You  ->  ")).strip()
        except EOFError:
            text = "quit"
        if not text:
            raise ValueError("Empty input")
        return text


_STT_OPTIONS = {
    "A": _GoogleSTT,
    "B": _VoskSTT,
    "C": _ManualSTT,
}


def pick_stt_engine() -> object:
    """Let user pick STT engine at startup."""
    try:
        from language.manager import LM as _lm
        lang_badge = f"{_lm.color}{_lm.flag}\x1b[0m"
    except Exception:
        lang_badge = "[EN]"

    print()
    print(teal("  +-- RITMO Voice -- Select STT Engine ---------------------------+"))
    print()
    for key, cls in _STT_OPTIONS.items():
        print(f"    {cyan(key)}  {cls.label}")
    print()
    print(dim(f"  Active language: {lang_badge}  (type /lang to change)"))
    print()
    while True:
        try:
            choice = input(white("  Choose [A/B/C]: ")).strip().upper() or "A"
        except (KeyboardInterrupt, EOFError):
            print(); sys.exit(0)
        if choice == "/LANG":
            try:
                from language.picker import switch_language_prompt
                from language.manager import LM as _lm, set_lang
                new_key = switch_language_prompt(current=_lm.active)
                set_lang(new_key)
            except Exception:
                pass
            continue
        if choice in _STT_OPTIONS:
            cls = _STT_OPTIONS[choice]
            print(green(f"  [OK] STT: {cls.name}"))
            try:
                from language.manager import LM as _lm
                print(green(f"  [OK] Language: {_lm.name} ({_lm.stt_code()})"))
            except Exception:
                pass
            return cls()
        print(red(f"  Invalid '{choice}'. Enter A, B, or C."))


# ─────────────────────────────────────────────────────────────────────────────
#  VOICE LOOP
# ─────────────────────────────────────────────────────────────────────────────

def _collect_field_voice(prompt: str, stt, fallback: str = "", digits_exact: int | None = None) -> str:
    """Speak prompt, listen for response. Falls back to manual keyboard."""
    from ritmo.ticketflow import is_valid_10_digit_phone
    speak(prompt)
    print(dim(f"  [Listening for: {prompt[:40]}...]"))
    for attempt in range(3):
        try:
            text = stt.listen(timeout=8)
            print(f"  You  ->  {white(text)}")
            if digits_exact == 10:
                clean = (text or "").replace(" ", "").replace("-", "").strip()
                if is_valid_10_digit_phone(clean):
                    return clean
                if attempt < 2:
                    speak("Please say an exact 10-digit phone number.")
                continue
            return text
        except Exception:
            if attempt < 2:
                speak("Sorry, I didn't catch that. Please repeat.")
    speak("You can type the phone number instead." if digits_exact == 10 else "I'll skip that. You can type it instead.")
    while True:
        try:
            text = input(cyan("  (type here) : ")).strip()
            if not text:
                return fallback
            if digits_exact == 10:
                clean = text.replace(" ", "").replace("-", "").strip()
                if is_valid_10_digit_phone(clean):
                    return clean
                print(red("  Please enter an exact 10-digit phone number (digits only)."))
                continue
            return text
        except Exception:
            return fallback
    return fallback


def run_voice_loop(ai_reply_fn, stt_engine=None):
    """
    Main voice loop.

    ai_reply_fn(text: str) -> (reply: str, action: str|None, action_data: dict)

    Runs until user says "quit", "exit", or "goodbye".
    """
    from ritmo.ticketflow import book_ticket, generate_receipt

    if stt_engine is None:
        stt_engine = pick_stt_engine()

    os.system("cls" if sys.platform == "win32" else "clear")

    # Get current language info
    try:
        from language.manager import LM as _vlm, T as _vT
        _lang_badge = f"{_vlm.color}{_vlm.flag}\x1b[0m"
        _lang_name  = _vlm.name
        _speak_lang = _vlm.active
    except Exception:
        _lang_badge  = "[EN]"
        _lang_name   = "English"
        _speak_lang  = "en"
        def _vT(k, fb=""): return fb or k

    print()
    print(teal("  +-- RITMO Voice Mode --------------------------------------------+"))
    print(teal("  |  ") + white("Always listening. Speak in your language.") + teal(" " * 18 + "|"))
    print(teal("  " + "+" + "-" * 64 + "+"))
    print()
    print(f"  Language : {_lang_badge}  {_lang_name}")
    print(dim(f"  TTS      : {TTS_ENGINE}"))
    print(dim("  Commands : /lang (switch language)  /receipt  /quit"))
    print(dim("  -" * 34))
    print()

    greeting = _vT("welcome", "Hello! I am the RITMO assistant. What health issue can I help you with today?")
    print(f"  RITMO  ->  {white(greeting)}")
    speak(greeting, lang=_speak_lang)

    _last_ticket = {}

    while True:
        # -- Listen -----------------------------------------------------------
        try:
            from language.manager import LM as _vlm
            _lang_badge = f"{_vlm.color}{_vlm.flag}\x1b[0m"
        except Exception:
            _lang_badge = "[EN]"

        print()
        print(dim(f"  [{stt_engine.name}]  {_lang_badge}  listening..."))
        try:
            user_text = stt_engine.listen(timeout=7)
        except KeyboardInterrupt:
            break
        except Exception:
            # Timeout / no speech — just keep listening
            continue

        if not user_text.strip():
            continue

        print(f"  You   ->  {cyan(user_text)}")

        # Quit keywords (multilingual)
        _quit_words = {"quit", "exit", "bye", "goodbye", "stop",
                       "बंद", "बाहर", "विदाई", "বিদায়", "থামো", "bye"}
        if user_text.lower().strip() in _quit_words:
            try:
                from language.manager import LM as _vlm, T as _vT
                farewell = _vT("goodbye", "Goodbye! Stay healthy.")
                _sp_lang = _vlm.active
            except Exception:
                farewell = "Goodbye! Stay healthy."
                _sp_lang = "en"
            print(f"  RITMO ->  {white(farewell)}")
            speak(farewell, lang=_sp_lang)
            break

        # /lang command — switch language mid-session
        if user_text.strip().lower() == "/lang":
            try:
                from language.picker  import switch_language_prompt
                from language.manager import LM as _vlm, set_lang
                new_key = switch_language_prompt(current=_vlm.active)
                set_lang(new_key)
                from language.manager import LM as _vlm2, T as _vT2
                speak(_vT2("welcome", "Language switched."), lang=_vlm2.active)
            except Exception as _le:
                print(red(f"  [LANG] Could not switch: {_le}"))
            continue

        # /receipt keyboard shortcut
        if user_text.strip().lower() == "/receipt" and _last_ticket:
            try:
                from ritmo.ritmocli import _do_receipt
                _do_receipt(_last_ticket)
            except Exception:
                pass
            continue

        # -- AI reply ---------------------------------------------------------
        try:
            from language.manager import LM as _vlm, T as _vT
            _thinking = _vT("thinking", "Thinking...")
            _sp_lang  = _vlm.active
        except Exception:
            _thinking = "Thinking..."
            _sp_lang  = "en"

        print(dim(f"  RITMO ->  {_thinking}"))
        try:
            reply, action, action_data = ai_reply_fn(user_text)
        except Exception as e:
            err = f"Sorry, error: {str(e)[:60]}"
            print(f"  RITMO ->  {red(err)}")
            speak(err, lang=_sp_lang)
            continue

        import re
        clean_reply = re.sub(r"\[(BOOK_TICKET|GENERATE_RECEIPT|EMERGENCY)\][^\n]*", "", reply).strip()
        if not clean_reply:
            clean_reply = reply[:200]

        print(f"  RITMO ->  {white(clean_reply)}")
        speak(clean_reply, lang=_sp_lang)

        # ── Handle actions via voice ──────────────────────────────────────────
        if action == "BOOK_TICKET":
            from ritmo.ticketflow import (
                book_ticket,
                generate_receipt,
                normalize_ticket_dict,
                print_web_ui_ticket_card,
            )

            if isinstance((action_data or {}).get("ticket"), dict) and action_data["ticket"].get("ticket_id"):
                result = normalize_ticket_dict(action_data["ticket"])
                receipt_info = generate_receipt(result)
                if receipt_info.get("storage_url"):
                    result["receipt_pdf_url"] = receipt_info["storage_url"]
                    result["supabase_synced"] = bool(receipt_info.get("receipt_synced"))
            else:
                pname = (action_data or {}).get("patient_name", "")
                if not pname or "<" in pname:
                    pname = _collect_field_voice("What is the patient's full name?", stt_engine, "Guest Patient")
                from ritmo.ticketflow import is_valid_10_digit_phone
                phone = (action_data or {}).get("phone", "")
                if not is_valid_10_digit_phone(str(phone)):
                    phone = _collect_field_voice("Please say the 10-digit phone number.", stt_engine, "0000000000", digits_exact=10)
                age = (action_data or {}).get("age", "")
                if not age:
                    age = _collect_field_voice("What is the patient's age?", stt_engine, "35")

                action_data = dict(action_data or {})
                action_data.update({"patient_name": pname, "phone": phone, "age": age})
                speak(f"Booking ticket for {pname}. Please wait.")
                result = book_ticket(action_data)
                receipt_info = generate_receipt(result) if result.get("ok") else {}

            if result.get("ok"):
                token = result["token_number"]
                dept  = result["department_name"]
                print_web_ui_ticket_card(result, receipt_info=receipt_info)
                _last_ticket = result

                # Ask about receipt
                speak("Would you like me to open your digital receipt and QR code?")
                print(dim("  Listening for yes/no..."))
                try:
                    yn = stt_engine.listen(timeout=6)
                    if any(w in yn.lower() for w in ("yes", "yeah", "sure", "please", "ok", "generate", "haan", "ha")):
                        if receipt_info.get("ok"):
                            if receipt_info.get("chat_message"):
                                print(f"  {white(receipt_info['chat_message'])}")
                            speak("Digital receipt is ready.")
                            pdf_path = receipt_info.get("pdf_path") or receipt_info.get("html_path", "")
                            try:
                                if sys.platform == "win32" and pdf_path and os.path.isfile(pdf_path):
                                    os.startfile(pdf_path)
                            except Exception:
                                pass
                            lines = receipt_info.get("ascii_qr_lines", [])
                            if lines:
                                w = len(lines[0]) + 4
                                print("  +" + "-" * w + "+")
                                for ln in lines:
                                    print("  |  " + ln + "  |")
                                print("  +" + "-" * w + "+")
                except Exception:
                    pass
            else:
                speak("I'm sorry, the booking failed. Please try again.")

        elif action == "GENERATE_RECEIPT":
            from ritmo.ticketflow import generate_receipt
            if _last_ticket:
                speak("Generating receipt. One moment.")
                receipt = generate_receipt(_last_ticket)
                if receipt["ok"]:
                    if receipt.get("chat_message"):
                        print(f"  {white(receipt['chat_message'])}")
                    speak("Receipt is ready.")
                    pdf_path = receipt.get("pdf_path") or receipt.get("html_path", "")
                    try:
                        if sys.platform == "win32" and pdf_path and os.path.isfile(pdf_path):
                            os.startfile(pdf_path)
                    except Exception:
                        pass
            else:
                speak("Please book a ticket first, then I can generate a receipt.")

        elif action == "EMERGENCY":
            from ritmo.ticketflow import book_ticket, generate_receipt, print_web_ui_ticket_card
            speak("Emergency detected! Routing to emergency department immediately.")
            action_data = dict(action_data or {})
            action_data["dept_id"] = "dep_emg"
            result = book_ticket(action_data)
            if result.get("ok"):
                receipt_info = generate_receipt(result)
                print_web_ui_ticket_card(result, receipt_info=receipt_info)
                speak(f"Emergency ticket created. Token {result['token_number']}. Please proceed to emergency immediately.")
                _last_ticket = result


# ─────────────────────────────────────────────────────────────────────────────
#  Standalone test
# ─────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    def _dummy_ai(text):
        # Simple echo for testing without AI
        return f"You said: {text}", None, {}

    run_voice_loop(_dummy_ai)
