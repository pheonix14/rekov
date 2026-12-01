"""
rekov/app/services/ai_voice/stt_service.py
===========================================
Hybrid Real-Time Speech-to-Text Engine for 24/7 Always-On Voice AI.

Why this exists:
Privacy browsers (like Brave) and locked-down kiosk environments block or kill
browser-side `webkitSpeechRecognition` with `network` / `service-not-allowed` errors.
This engine accepts continuous 16kHz mono PCM audio from ANY browser's WebAudio API
(via WebSocket) OR from the Windows host microphone (`sounddevice`), running:
  1. Instant local Vosk neural streaming (`data/vosk-model`) -> real-time partials (<80ms)
     & offline finals (100% offline/Brave compatible).
  2. Server-side Google Speech enhancement (`speech_recognition`) -> crisp accuracy for
     Indian English (`en-IN`), Hindi (`hi-IN`), medical symptoms & names, with strict 1.8s
     timeout and seamless fallback to Vosk text.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import subprocess
import threading
from pathlib import Path
from typing import Optional, Tuple

import numpy as np

logger = logging.getLogger(__name__)

_ROOT_DIR = Path(__file__).resolve().parents[4]
_MODEL_CANDIDATES = [
    _ROOT_DIR / "data" / "vosk-model",
    Path.cwd() / "data" / "vosk-model",
    Path.cwd().parent / "data" / "vosk-model",
]

_vosk_model = None
_vosk_lock = threading.Lock()
_vosk_checked = False


def get_vosk_model():
    """Thread-safe singleton loader for local Vosk acoustic model."""
    global _vosk_model, _vosk_checked
    if _vosk_checked:
        return _vosk_model

    with _vosk_lock:
        if _vosk_checked:
            return _vosk_model
        _vosk_checked = True
        try:
            import vosk
            vosk.SetLogLevel(-1)
            for cand in _MODEL_CANDIDATES:
                if cand.is_dir() and (cand / "am").exists():
                    _vosk_model = vosk.Model(str(cand))
                    logger.info("[STT] Loaded local Vosk model from %s", cand)
                    return _vosk_model
            logger.warning("[STT] Vosk model directory not found; using Google STT only.")
        except Exception as e:
            logger.warning("[STT] Could not load Vosk model: %s", e)
        return _vosk_model


def is_vosk_ready() -> bool:
    return get_vosk_model() is not None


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
    lang: str = "en-IN",
    use_google: bool = True,
) -> Tuple[str, str]:
    """
    Transcribe buffered 16kHz 16-bit mono PCM speech into text.
    Tries fast server-side Google STT (accurate for en-IN / hi-IN & names)
    with a 1.8s timeout, falling back cleanly to `vosk_hint` or fresh Vosk decode.
    """
    if not pcm_bytes or len(pcm_bytes) < 3200:
        clean_hint = vosk_hint.strip()
        return (clean_hint, "vosk" if clean_hint else "none")

    # Quick Vosk fallback if caller didn't supply a Vosk result already
    resolved_vosk = vosk_hint.strip()
    if not resolved_vosk:
        model = get_vosk_model()
        if model is not None:
            try:
                import vosk
                rec = vosk.KaldiRecognizer(model, 16000)
                rec.AcceptWaveform(pcm_bytes)
                resolved_vosk = (json.loads(rec.FinalResult()).get("text") or "").strip()
            except Exception:
                resolved_vosk = ""

    if use_google and len(pcm_bytes) >= 9600:
        try:
            google_text = await asyncio.wait_for(
                asyncio.to_thread(_google_recognize_sync, pcm_bytes, lang),
                timeout=1.8,
            )
            if google_text:
                return (google_text, "google")
        except asyncio.TimeoutError:
            pass
        except Exception:
            pass

    if resolved_vosk:
        return (resolved_vosk, "vosk")
    return ("", "none")


def decode_audio_to_pcm16k(raw_bytes: bytes, filename: str = "audio.webm") -> bytes:
    """Convert uploaded WAV/WebM/OGG audio bytes to 16kHz 16-bit mono PCM."""
    ext = Path(filename).suffix.lower()
    if ext == ".pcm":
        return raw_bytes

    # Fast in-memory WAV decode without spawning ffmpeg when already 16k PCM WAV
    if ext == ".wav" and raw_bytes[:4] == b"RIFF":
        import io
        import wave
        try:
            with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
                if wf.getframerate() == 16000 and wf.getnchannels() == 1 and wf.getsampwidth() == 2:
                    return wf.readframes(wf.getnframes())
        except Exception:
            pass

    # Use ffmpeg pipe for compressed browser recordings (webm/opus/mp4/ogg)
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", "pipe:0",
        "-ar", "16000", "-ac", "1", "-f", "s16le", "pipe:1",
    ]
    proc = subprocess.run(cmd, input=raw_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=8)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg decode failed: {proc.stderr.decode('utf-8', errors='replace')}")
    return proc.stdout


class SpeechStreamSession:
    """
    Stateful streaming STT processor for a continuous 16kHz 16-bit mono PCM stream.
    Performs adaptive RMS Voice Activity Detection + Vosk streaming partials
    + automatic utterance boundary detection + Google/Vosk final transcription.
    """

    def __init__(self, lang: str = "en-IN"):
        self.lang = lang or "en-IN"
        self.model = get_vosk_model()
        self.rec = None
        if self.model is not None:
            import vosk
            self.rec = vosk.KaldiRecognizer(self.model, 16000)

        self.noise_floor: float = 180.0
        self.speech_buffer = bytearray()
        self.pre_roll = bytearray()
        self.is_speech_active: bool = False
        self.voice_bytes: int = 0
        self.silence_ms: float = 0.0
        self.last_partial: str = ""
        self.current_vosk_text: str = ""

    def set_lang(self, lang: str):
        if lang and lang.strip():
            self.lang = lang.strip()

    def _compute_rms(self, pcm_bytes: bytes) -> float:
        if len(pcm_bytes) < 2:
            return 0.0
        samples = np.frombuffer(pcm_bytes[: (len(pcm_bytes) // 2) * 2], dtype=np.int16)
        if samples.size == 0:
            return 0.0
        return float(np.sqrt(np.mean(samples.astype(np.float32) ** 2)))

    async def feed_pcm(self, pcm_bytes: bytes) -> dict:
        """
        Process one PCM chunk (~50-100ms).
        Returns events dictionary: { rms, speaking, partial?, final?, engine? }
        """
        if not pcm_bytes:
            return {}

        chunk_ms = (len(pcm_bytes) / 2.0) / 16.0  # 16 samples per ms at 16kHz
        rms = self._compute_rms(pcm_bytes)
        threshold = max(210.0, self.noise_floor * 2.2)
        speaking_now = rms > threshold

        # Track ambient noise floor gently only when silent
        if not speaking_now and not self.is_speech_active:
            self.noise_floor = max(90.0, min(420.0, self.noise_floor * 0.92 + rms * 0.08))

        events: dict = {
            "rms": round(min(100.0, (rms / 2500.0) * 100.0), 1),
            "speaking": speaking_now,
        }

        # Feed Vosk continuously for real-time partials & phrase detection
        vosk_utterance_finished = False
        if self.rec is not None:
            if self.rec.AcceptWaveform(pcm_bytes):
                res = json.loads(self.rec.Result())
                phrase = (res.get("text") or "").strip()
                if phrase:
                    self.current_vosk_text = f"{self.current_vosk_text} {phrase}".strip()
                    vosk_utterance_finished = True
            else:
                partial = (json.loads(self.rec.PartialResult()).get("partial") or "").strip()
                if partial and partial != self.last_partial:
                    self.last_partial = partial
                    events["partial"] = f"{self.current_vosk_text} {partial}".strip()
                    if not speaking_now:
                        # Vosk already detected words cleanly even on softer mic gain
                        speaking_now = True
                        events["speaking"] = True

        # Rolling ~240ms pre-roll buffer so initial consonant of first word isn't cut off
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

        # Guard against overly long continuous monologue > 12s
        utterance_too_long = len(self.speech_buffer) >= (16000 * 2 * 12)
        silence_ended = self.is_speech_active and self.silence_ms >= 820.0

        if (vosk_utterance_finished and self.silence_ms >= 350.0) or silence_ended or utterance_too_long:
            # Flush any remaining Vosk partial into final result
            tail_vosk = ""
            if self.rec is not None:
                try:
                    tail_vosk = (json.loads(self.rec.FinalResult()).get("text") or "").strip()
                except Exception:
                    tail_vosk = ""

            combined_vosk = f"{self.current_vosk_text} {tail_vosk}".strip()
            buf = bytes(self.speech_buffer)
            had_enough_voice = self.voice_bytes >= 6400 or len(combined_vosk) > 0

            # Reset utterance state immediately so next phrase starts clean
            self.speech_buffer.clear()
            self.is_speech_active = False
            self.voice_bytes = 0
            self.silence_ms = 0.0
            self.last_partial = ""
            self.current_vosk_text = ""

            if had_enough_voice:
                final_text, engine = await transcribe_pcm_hybrid(
                    buf,
                    vosk_hint=combined_vosk,
                    lang=self.lang,
                    use_google=True,
                )
                if final_text and len(final_text.strip()) >= 1:
                    events["final"] = final_text.strip()
                    events["engine"] = engine

        return events
