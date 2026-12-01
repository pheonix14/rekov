from fastapi import APIRouter, WebSocket, WebSocketDisconnect, UploadFile, File, Form, HTTPException
from pydantic import BaseModel
from typing import List, Optional, Any
import os
import json
import time
import base64
import asyncio
import threading
from app.services.ai_voice.voice_service import generate_voice_response, get_session_history
from app.services.ai_voice.elevenlabs_service import generate_tts_audio
from app.services.ai_voice.stt_service import (
    SpeechStreamSession,
    decode_audio_to_pcm16k,
    transcribe_pcm_hybrid,
    get_vosk_model,
    is_vosk_ready,
)

# Warm local Vosk acoustic model in background so first utterance has zero load lag
threading.Thread(target=get_vosk_model, daemon=True).start()

router = APIRouter(prefix="/ai_voice", tags=["AI Voice Interface"])

class ChatRequest(BaseModel):
    session_id: Optional[str] = None
    message: str
    screen_context: Optional[dict] = None

class ChatMessage(BaseModel):
    role: str
    content: str

class ChatResponse(BaseModel):
    session_id: str
    reply: str
    action: Optional[str] = None
    action_data: Optional[dict] = None
    audio_base64: Optional[str] = None

class TTSRequest(BaseModel):
    text: str
    voice: Optional[str] = None

class TTSResponse(BaseModel):
    audio_base64: Optional[str] = None

@router.post("/tts", response_model=TTSResponse)
@router.post("/tts/", response_model=TTSResponse)
def synthesize_tts(request: TTSRequest):
    """Generate high-definition neural audio (Indian English / Hindi) for any text."""
    audio_bytes = generate_tts_audio(request.text, voice_id=request.voice)
    audio_b64 = None
    if audio_bytes:
        audio_b64 = base64.b64encode(audio_bytes).decode('utf-8')
    return TTSResponse(audio_base64=audio_b64)

@router.post("/chat", response_model=ChatResponse)
@router.post("/chat/", response_model=ChatResponse)
def chat_with_voice_assistant(request: ChatRequest):
    """Send a message to the AI voice assistant. Returns reply + any actions + TTS audio."""
    result = generate_voice_response(request.session_id, request.message, screen_context=request.screen_context)

    # -- Structured terminal log --------------------------------------------------
    sid = result.get("session_id", "?")
    action_name = result.get("action") or "NONE"
    action_data = result.get("action_data")
    action_summary = ""
    if action_data and isinstance(action_data, dict):
        action_summary = "  " + "  ".join(f"{k}={v}" for k, v in list(action_data.items())[:4])
    print(f"\n[VOICE] session={sid}")
    print(f"  USER : {request.message}")
    print(f"  AI   : {result.get('reply', '')}")
    print(f"  ACTION : {action_name}{action_summary}")
    print("-" * 60)
    # -----------------------------------------------------------------------------

    # Generate TTS audio only if configured with valid key (frontend speaks immediately with zero-lag Web Speech)
    audio_b64 = None
    if result.get("reply"):
        eleven_key = os.getenv("ELEVENLABS_API_KEY", "")
        if eleven_key and len(eleven_key) > 10 and not eleven_key.startswith("YOUR_"):
            audio_bytes = generate_tts_audio(result["reply"])
            if audio_bytes:
                audio_b64 = base64.b64encode(audio_bytes).decode('utf-8')

    return ChatResponse(
        session_id=result["session_id"],
        reply=result["reply"],
        action=result.get("action"),
        action_data=result.get("action_data"),
        audio_base64=audio_b64
    )

class HistoryResponse(BaseModel):
    session_id: str
    messages: List[ChatMessage]

@router.get("/history/{session_id}", response_model=HistoryResponse)
def get_chat_history(session_id: str):
    """Retrieve chat history for a session."""
    history = get_session_history(session_id)
    return HistoryResponse(
        session_id=session_id,
        messages=[ChatMessage(role=m["role"], content=m["content"]) for m in history]
    )

@router.get("/keywords")
@router.get("/keywords/")
def get_voice_keywords():
    """Retrieve dynamic list of wake words and confirm keywords."""
    import os, json
    kw_path = os.path.join(os.getcwd(), "data", "keywords.json")
    if os.path.exists(kw_path):
        with open(kw_path, encoding="utf-8") as f:
            return json.load(f)
    return {
        "wake_words": ["wake up", "hello", "jaag jao", "jaag jao prashant", "wake up prashant", "hey prashant", "prashant"],
        "confirm_words": ["yes", "haan", "ha", "sure", "continue", "ok"],
        "back_words": ["back", "peeche", "wapas", "main menu"]
    }


@router.get("/stt-status")
def stt_status():
    """Verify server-side Vosk + Google STT readiness for Brave/all-browser voice input."""
    return {
        "vosk_ready": is_vosk_ready(),
        "google_stt_ready": True,
        "modes": ["browser_ws", "host_mic_ws", "http_transcribe"],
    }


@router.post("/transcribe")
async def transcribe_audio_file(
    file: UploadFile = File(...),
    lang: str = Form("en-IN"),
):
    """HTTP audio transcription fallback (supports WebM, WAV, OGG, MP4, raw 16k PCM)."""
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty audio upload")

    try:
        pcm_bytes = await asyncio.to_thread(decode_audio_to_pcm16k, raw_bytes, file.filename or "audio.webm")
        text, engine = await transcribe_pcm_hybrid(pcm_bytes, lang=lang, use_google=True)
        return {"text": text, "engine": engine}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Transcription error: {e}")


@router.websocket("/ws/listen")
async def websocket_browser_stt(websocket: WebSocket):
    """
    Real-time bidirectional always-on STT WebSocket.
    Client sends raw 16kHz 16-bit mono PCM binary chunks (or JSON config messages).
    Server streams back real-time RMS levels, Vosk partials, and Google/Vosk finals.
    """
    await websocket.accept()
    lang = websocket.query_params.get("lang", "en-IN")
    stream_session = SpeechStreamSession(lang=lang)
    last_vad_sent = 0.0

    try:
        await websocket.send_json({
            "type": "ready",
            "vosk_ready": stream_session.model is not None,
            "mode": "browser_ws",
        })

        while True:
            msg = await websocket.receive()
            if msg["type"] == "websocket.disconnect":
                break

            if msg.get("text"):
                try:
                    ctrl = json.loads(msg["text"])
                    if ctrl.get("type") == "config" and ctrl.get("lang"):
                        stream_session.set_lang(ctrl["lang"])
                except Exception:
                    pass
                continue

            pcm_bytes = msg.get("bytes")
            if not pcm_bytes:
                continue

            ev = await stream_session.feed_pcm(pcm_bytes)
            now = time.monotonic()

            if ev.get("partial"):
                await websocket.send_json({"type": "partial", "text": ev["partial"]})

            if ev.get("final"):
                await websocket.send_json({
                    "type": "final",
                    "text": ev["final"],
                    "engine": ev.get("engine", "vosk"),
                })

            if now - last_vad_sent >= 0.14 or ev.get("speaking"):
                if now - last_vad_sent >= 0.09:
                    last_vad_sent = now
                    await websocket.send_json({
                        "type": "vad",
                        "rms": ev.get("rms", 0),
                        "speaking": ev.get("speaking", False),
                    })
    except WebSocketDisconnect:
        pass
    except Exception as e:
        try:
            await websocket.send_json({"type": "error", "detail": str(e)})
        except Exception:
            pass


@router.websocket("/ws/host-mic")
async def websocket_host_mic_stt(websocket: WebSocket):
    """
    Server/Kiosk Hardware Microphone WebSocket fallback.
    Captures directly from the Windows default microphone via sounddevice
    when browser getUserMedia is restricted or unavailable.
    """
    await websocket.accept()
    lang = websocket.query_params.get("lang", "en-IN")
    stream_session = SpeechStreamSession(lang=lang)
    loop = asyncio.get_running_loop()
    audio_q: asyncio.Queue = asyncio.Queue(maxsize=64)
    sd_stream = None

    try:
        import sounddevice as sd

        def _audio_cb(indata, frames, time_info, status):
            data = bytes(indata)
            try:
                loop.call_soon_threadsafe(audio_q.put_nowait, data)
            except Exception:
                pass

        sd_stream = sd.RawInputStream(
            samplerate=16000,
            channels=1,
            dtype="int16",
            blocksize=1280,  # 80ms frames
            callback=_audio_cb,
        )
        sd_stream.start()
        await websocket.send_json({"type": "ready", "mode": "host_mic_ws"})

        last_vad_sent = 0.0
        while True:
            # Handle optional disconnect/config without blocking audio queue
            pcm_bytes = await audio_q.get()
            ev = await stream_session.feed_pcm(pcm_bytes)
            now = time.monotonic()

            if ev.get("partial"):
                await websocket.send_json({"type": "partial", "text": ev["partial"]})
            if ev.get("final"):
                await websocket.send_json({
                    "type": "final",
                    "text": ev["final"],
                    "engine": ev.get("engine", "vosk"),
                })
            if now - last_vad_sent >= 0.12:
                last_vad_sent = now
                await websocket.send_json({
                    "type": "vad",
                    "rms": ev.get("rms", 0),
                    "speaking": ev.get("speaking", False),
                })
    except WebSocketDisconnect:
        pass
    except Exception as e:
        try:
            await websocket.send_json({"type": "error", "detail": str(e)})
        except Exception:
            pass
    finally:
        if sd_stream is not None:
            try:
                sd_stream.stop()
                sd_stream.close()
            except Exception:
                pass
