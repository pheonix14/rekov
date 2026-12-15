from fastapi import APIRouter, WebSocket, WebSocketDisconnect, UploadFile, File, Form, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from typing import List, Optional, Any
import os
import json
import time
import base64
import asyncio
import threading
try:
    import numpy as np
except ImportError:
    np = None  # Optional in minimal headless deployments
from app.core.config import safe_print
from app.services.ai_voice.voice_service import (
    generate_voice_response,
    get_session_history,
    handle_chat_file_upload,
    start_guided_greeting,
)
from app.services.ai_voice.elevenlabs_service import (
    generate_tts_audio,
    get_elevenlabs_api_key,
    get_elevenlabs_voice_id,
    synthesize_tts_with_meta,
)
from app.services.ai_voice.llm_brain import warm_llm_async, get_llm_status
from app.services.ai_voice.stt_service import (
    SpeechStreamSession,
    decode_audio_to_pcm16k,
    transcribe_pcm_hybrid,
    transcribe_recorded_note,
    get_vosk_model,
    is_vosk_ready,
    is_elevenlabs_stt_ready,
    learn_stt_correction,
    get_learned_corrections,
    delete_learned_correction,
)

router = APIRouter(prefix="/ai_voice", tags=["AI Voice Interface"])

class ChatRequest(BaseModel):
    session_id: Optional[str] = None
    message: str
    screen_context: Optional[dict] = None
    history: Optional[List[dict]] = None
    last_ticket: Optional[dict] = None

class ChatMessage(BaseModel):
    role: str
    content: str

class ChatResponse(BaseModel):
    session_id: str
    reply: str
    action: Optional[str] = None
    action_data: Optional[dict] = None
    quick_replies: Optional[List[dict]] = None
    audio_base64: Optional[str] = None
    is_ivr_mode: bool = False
    backend: Optional[str] = None
    model_used: Optional[str] = None
    model_mode: Optional[str] = None
    intake_stage: Optional[str] = None

class TTSRequest(BaseModel):
    text: str
    voice: Optional[str] = None

class TTSResponse(BaseModel):
    audio_base64: Optional[str] = None
    provider: str = "none"
    elevenlabs_configured: bool = False

@router.post("/tts", response_model=TTSResponse)
@router.post("/tts/", response_model=TTSResponse)
def synthesize_tts(request: TTSRequest):
    """Generate TTS audio (strictly ElevenLabs-only when key is configured)."""
    audio_bytes, provider, eleven_cfg = synthesize_tts_with_meta(request.text, voice_id=request.voice)
    audio_b64 = base64.b64encode(audio_bytes).decode('utf-8') if audio_bytes else None
    return TTSResponse(
        audio_base64=audio_b64,
        provider=provider,
        elevenlabs_configured=eleven_cfg,
    )

class GreetRequest(BaseModel):
    session_id: Optional[str] = None
    lang: Optional[str] = "en"
    reset: bool = False
    manual_mode: bool = False


@router.get("/greet")
@router.get("/greet/")
def get_scripted_greeting(session_id: Optional[str] = None, lang: str = "en", reset: bool = False, manual_mode: bool = False):
    """Return a random warm scripted greeting without loading Qwen."""
    return start_guided_greeting(session_id=session_id, lang=lang, reset=reset, manual_mode=manual_mode)


@router.post("/greet")
@router.post("/greet/")
def post_scripted_greeting(req: Optional[GreetRequest] = None):
    """Return a random warm scripted greeting without loading Qwen."""
    body = req or GreetRequest()
    return start_guided_greeting(
        session_id=body.session_id,
        lang=body.lang or "en",
        reset=bool(body.reset),
        manual_mode=bool(body.manual_mode),
    )


@router.post("/manual")
@router.post("/manual/")
def post_manual_mode_greeting(req: Optional[GreetRequest] = None):
    """Start the Telegram-equivalent guided Manual Mode cleanly without Qwen."""
    body = req or GreetRequest()
    return start_guided_greeting(
        session_id=body.session_id,
        lang=body.lang or "en",
        reset=True,
        manual_mode=True,
    )


@router.post("/chat", response_model=ChatResponse)
@router.post("/chat/", response_model=ChatResponse)
def chat_with_voice_assistant(request: ChatRequest):
    """Send a message to the AI voice assistant. Returns reply + any actions + TTS audio."""
    result = generate_voice_response(
        request.session_id,
        request.message,
        screen_context=request.screen_context,
        client_history=request.history,
        client_last_ticket=request.last_ticket,
    )

    # -- Structured terminal log --------------------------------------------------
    sid = result.get("session_id", "?")
    action_name = result.get("action") or "NONE"
    action_data = result.get("action_data")
    action_summary = ""
    if action_data and isinstance(action_data, dict):
        action_summary = "  " + "  ".join(f"{k}={v}" for k, v in list(action_data.items())[:4])
    safe_print(f"\n[VOICE] session={sid}")
    safe_print(f"  USER : {request.message}")
    safe_print(f"  AI   : {result.get('reply', '')}")
    safe_print(f"  ACTION : {action_name}{action_summary}")
    safe_print("-" * 60)
    # -----------------------------------------------------------------------------

    # Frontend speakBilingualText() fetches /ai_voice/tts directly; omit duplicate synthesis here to save latency & credits
    audio_b64 = None

    return ChatResponse(
        session_id=result["session_id"],
        reply=result["reply"],
        action=result.get("action"),
        action_data=result.get("action_data"),
        quick_replies=result.get("quick_replies"),
        audio_base64=audio_b64,
        is_ivr_mode=bool(result.get("is_ivr_mode", False)),
        backend=result.get("backend"),
        model_used=result.get("backend"),
        model_mode="online" if str(result.get("backend", "")).startswith(("cloud", "online")) else "local",
        intake_stage=result.get("intake_stage"),
    )


@router.post("/upload-chat-file", response_model=ChatResponse)
@router.post("/upload-chat-file/", response_model=ChatResponse)
async def upload_chat_file(
    session_id: str = Form(...),
    purpose: str = Form("auto"),
    file: UploadFile = File(...),
):
    """Upload a PDF/image in Web UI chat (stored for booking OR QR-decoded via Qwen for status check)."""
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty file uploaded")
    res = await run_in_threadpool(
        handle_chat_file_upload,
        session_id=session_id,
        file_bytes=raw_bytes,
        filename=file.filename or "upload.pdf",
        content_type=file.content_type or "",
        purpose=purpose,
    )
    return ChatResponse(
        session_id=res["session_id"],
        reply=res["reply"],
        action=res.get("action"),
        action_data=res.get("action_data"),
        quick_replies=res.get("quick_replies"),
        audio_base64=None,
        is_ivr_mode=bool(res.get("is_ivr_mode", False)),
        backend=res.get("backend"),
        model_used=res.get("backend"),
        model_mode="online" if str(res.get("backend", "")).startswith(("cloud", "online")) else "local",
        intake_stage=res.get("intake_stage"),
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
    """Verify server-side Vosk + Google STT + ElevenLabs + Qwen readiness."""
    return {
        "vosk_ready": is_vosk_ready(),
        "google_stt_ready": True,
        "elevenlabs_tts_ready": bool(get_elevenlabs_api_key()),
        "elevenlabs_stt_ready": is_elevenlabs_stt_ready(),
        "elevenlabs_voice_id": get_elevenlabs_voice_id(),
        "modes": ["browser_ws", "host_mic_ws", "http_transcribe"],
        "qwen": get_llm_status(),
    }


@router.post("/warmup")
@router.post("/warmup/")
def warmup_voice_qwen():
    """Called when Voice Chat opens ('start chat') to prepare best Qwen runtime (online or offline)."""
    warm_llm_async()
    return get_llm_status()


class LearnSttRequest(BaseModel):
    heard: str
    corrected: str


@router.get("/learn-stt")
def list_learned_stt():
    """Return learned accent/phrase corrections stored for adaptive STT."""
    return get_learned_corrections()


@router.post("/learn-stt")
def add_learned_stt(req: LearnSttRequest):
    """Teach the STT engine what a misheard phrase actually means."""
    return learn_stt_correction(req.heard, req.corrected)


@router.delete("/learn-stt")
def remove_learned_stt(heard: str):
    """Remove a learned STT correction rule."""
    return delete_learned_correction(heard)


@router.post("/transcribe")
async def transcribe_audio_file(
    file: UploadFile = File(...),
    lang: str = Form("en-IN"),
    intake_stage: str = Form("START"),
    mode: str = Form("standard"),
):
    """HTTP audio transcription endpoint (supports WebM, WAV, OGG, MP4, raw 16k PCM)."""
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty audio upload")

    try:
        pcm_bytes = await asyncio.to_thread(decode_audio_to_pcm16k, raw_bytes, file.filename or "audio.webm")
        if str(mode or "").strip().lower() == "note":
            text, engine, duration_sec = await transcribe_recorded_note(
                pcm_bytes, lang=lang, intake_stage=intake_stage
            )
            return {"text": text, "engine": engine, "duration_sec": duration_sec}
        text, engine = await transcribe_pcm_hybrid(pcm_bytes, lang=lang, use_google=True, intake_stage=intake_stage)
        return {"text": text, "engine": engine, "duration_sec": round(len(pcm_bytes) / 32000.0, 1)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Transcription error: {e}")


@router.websocket("/ws/listen")
async def websocket_browser_stt(websocket: WebSocket):
    """
    Real-time bidirectional always-on STT WebSocket.
    Client sends raw 16kHz 16-bit mono PCM binary chunks (or JSON config/flush messages).
    Server streams back real-time RMS levels, Vosk partials, and Google/Vosk finals.
    """
    await websocket.accept()
    lang = websocket.query_params.get("lang", "en-IN")
    listen_mode = websocket.query_params.get("mode", "wake")
    intake_stage = websocket.query_params.get("intake_stage", "START")
    stream_session = SpeechStreamSession(lang=lang, use_google=(listen_mode != "wake"), intake_stage=intake_stage)
    last_vad_sent = 0.0

    try:
        await websocket.send_json({
            "type": "ready",
            "vosk_ready": stream_session.model is not None,
            "mode": "browser_ws",
            "listen_mode": listen_mode,
        })

        while True:
            msg = await websocket.receive()
            if msg["type"] == "websocket.disconnect":
                break

            async def _notify_processing(hint_txt: str):
                await websocket.send_json({"type": "processing", "text": hint_txt})

            if msg.get("text"):
                try:
                    ctrl = json.loads(msg["text"])
                    if ctrl.get("type") == "config":
                        if ctrl.get("lang"):
                            stream_session.set_lang(ctrl["lang"])
                        if ctrl.get("mode") in ("wake", "chat"):
                            stream_session.set_mode(ctrl["mode"])
                        if ctrl.get("intake_stage"):
                            stream_session.set_intake_stage(ctrl["intake_stage"])
                    elif ctrl.get("type") == "flush":
                        ev_f = await stream_session.flush_utterance(on_processing=_notify_processing)
                        if ev_f.get("utterance_done") or ev_f.get("final"):
                            await websocket.send_json({
                                "type": "final",
                                "text": ev_f.get("final", ""),
                                "engine": ev_f.get("engine", "none"),
                            })
                except Exception:
                    pass
                continue

            pcm_bytes = msg.get("bytes")
            if not pcm_bytes:
                continue

            ev = await stream_session.feed_pcm(pcm_bytes, on_processing=_notify_processing)
            now = time.monotonic()

            if ev.get("partial"):
                await websocket.send_json({"type": "partial", "text": ev["partial"]})

            if ev.get("utterance_done") or ev.get("final"):
                await websocket.send_json({
                    "type": "final",
                    "text": ev.get("final", ""),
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
    finally:
        stream_session.close()


import threading as _host_threading

_host_mic_lock = _host_threading.Lock()
_host_mic_gen = 0
_host_mic_active = None  # tuple(stream, stop_event)
_host_note_active = None  # dict(stream, stop_event, buf, lock, started_at, rms, gen)
_closed_stream_ids: set = set()


class NoteStopRequest(BaseModel):
    lang: str = "en-IN"
    intake_stage: str = "START"


async def _shutdown_host_stream(stream_obj, stop_ev) -> None:
    """Signal PortAudio callback stop, drain briefly, and close stream at most once."""
    if stop_ev is not None:
        try:
            stop_ev.set()
        except Exception:
            pass
    if stream_obj is None:
        return
    stream_id = id(stream_obj)
    with _host_mic_lock:
        if stream_id in _closed_stream_ids:
            return
        _closed_stream_ids.add(stream_id)
        if len(_closed_stream_ids) > 128:
            _closed_stream_ids.clear()
            _closed_stream_ids.add(stream_id)
    await asyncio.sleep(0.03)
    try:
        stream_obj.stop()
    except Exception:
        pass
    try:
        stream_obj.close()
    except Exception:
        pass


@router.post("/notes/start")
async def start_host_note_recording():
    """Start full-buffer 16kHz mono PCM recording on host microphone (pauses real-time WS host mic)."""
    global _host_mic_gen, _host_mic_active, _host_note_active
    import sounddevice as sd

    with _host_mic_lock:
        prev_ws = _host_mic_active
        prev_note = _host_note_active
        _host_mic_active = None
        _host_note_active = None
        _host_mic_gen += 1
        my_gen = _host_mic_gen

    if prev_ws is not None:
        await _shutdown_host_stream(prev_ws[0], prev_ws[1])
    if prev_note is not None:
        await _shutdown_host_stream(prev_note.get("stream"), prev_note.get("stop_event"))

    stop_ev = _host_threading.Event()
    buf_lock = _host_threading.Lock()
    state = {
        "stream": None,
        "stop_event": stop_ev,
        "buf": bytearray(),
        "lock": buf_lock,
        "started_at": time.monotonic(),
        "rms": 0.0,
        "gen": my_gen,
    }
    max_bytes = 16000 * 2 * 180  # Cap host note buffer safely at 3 minutes

    def _note_cb(indata, frames, time_info, status):
        if stop_ev.is_set() or my_gen != _host_mic_gen:
            return
        data = bytes(indata)
        lvl = 0.0
        try:
            if np is not None:
                samples = np.frombuffer(data, dtype=np.int16)
                if samples.size:
                    rms_val = float(np.sqrt(np.mean(samples.astype(np.float32) ** 2)))
                    lvl = round(min(100.0, (rms_val / 800.0) * 100.0), 1)
        except Exception:
            lvl = 0.0
        with buf_lock:
            state["rms"] = lvl
            if len(state["buf"]) < max_bytes:
                state["buf"].extend(data)

    try:
        sd_stream = sd.RawInputStream(
            samplerate=16000,
            channels=1,
            dtype="int16",
            blocksize=1280,
            callback=_note_cb,
        )
        sd_stream.start()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Host mic note recording failed: {e}")

    with _host_mic_lock:
        if my_gen != _host_mic_gen:
            # Another caller superseded us before stream started
            asyncio.create_task(_shutdown_host_stream(sd_stream, stop_ev))
            raise HTTPException(status_code=409, detail="Host microphone session superseded")
        state["stream"] = sd_stream
        _host_note_active = state

    return {"ok": True, "recording": True, "mode": "host_mic"}


@router.get("/notes/status")
def get_host_note_status():
    """Return live host-mic note duration and RMS level while recording."""
    with _host_mic_lock:
        note = _host_note_active
    if note is None:
        return {"recording": False, "duration_sec": 0.0, "rms": 0.0}
    with note["lock"]:
        duration_sec = round(len(note["buf"]) / 32000.0, 1)
        rms = note.get("rms", 0.0)
    return {"recording": True, "duration_sec": duration_sec, "rms": rms}


@router.post("/notes/stop")
async def stop_and_decode_host_note(req: NoteStopRequest):
    """Stop host microphone note recording cleanly and run batch decoding over the full clip."""
    global _host_note_active
    with _host_mic_lock:
        note = _host_note_active
        _host_note_active = None

    if note is None:
        return {"text": "", "engine": "none", "duration_sec": 0.0}

    await _shutdown_host_stream(note.get("stream"), note.get("stop_event"))
    with note["lock"]:
        pcm_bytes = bytes(note["buf"])

    text, engine, duration_sec = await transcribe_recorded_note(
        pcm_bytes, lang=req.lang, intake_stage=req.intake_stage
    )
    return {"text": text, "engine": engine, "duration_sec": duration_sec}


@router.post("/notes/cancel")
async def cancel_host_note():
    """Cancel and discard active host microphone note recording."""
    global _host_note_active
    with _host_mic_lock:
        note = _host_note_active
        _host_note_active = None
    if note is not None:
        await _shutdown_host_stream(note.get("stream"), note.get("stop_event"))
    return {"ok": True, "cancelled": True}


@router.websocket("/ws/host-mic")
async def websocket_host_mic_stt(websocket: WebSocket):
    """
    Server/Kiosk Hardware Microphone WebSocket fallback.
    Captures directly from the Windows default microphone via sounddevice
    when browser getUserMedia is restricted or unavailable.
    Serialized across connections to prevent PortAudio Windows access violations.
    """
    global _host_mic_gen, _host_mic_active

    await websocket.accept()
    lang = websocket.query_params.get("lang", "en-IN")
    listen_mode = websocket.query_params.get("mode", "wake")
    intake_stage = websocket.query_params.get("intake_stage", "START")
    stream_session = SpeechStreamSession(lang=lang, use_google=(listen_mode != "wake"), intake_stage=intake_stage)
    loop = asyncio.get_running_loop()
    audio_q: asyncio.Queue = asyncio.Queue(maxsize=64)
    stop_ev = _host_threading.Event()
    sd_stream = None
    my_gen = 0

    try:
        import sounddevice as sd

        with _host_mic_lock:
            prev = _host_mic_active
            prev_note = _host_note_active
            _host_mic_active = None
            _host_note_active = None
            _host_mic_gen += 1
            my_gen = _host_mic_gen

        if prev is not None:
            await _shutdown_host_stream(prev[0], prev[1])
        if prev_note is not None:
            await _shutdown_host_stream(prev_note.get("stream"), prev_note.get("stop_event"))

        def _audio_cb(indata, frames, time_info, status):
            if stop_ev.is_set() or my_gen != _host_mic_gen or loop.is_closed():
                return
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
        with _host_mic_lock:
            if my_gen == _host_mic_gen:
                _host_mic_active = (sd_stream, stop_ev)
        await websocket.send_json({"type": "ready", "mode": "host_mic_ws"})

        async def _notify_processing(hint_txt: str):
            await websocket.send_json({"type": "processing", "text": hint_txt})

        async def _ctrl_reader():
            while not stop_ev.is_set() and my_gen == _host_mic_gen:
                try:
                    raw_msg = await websocket.receive_text()
                    ctrl = json.loads(raw_msg)
                    if ctrl.get("type") == "config":
                        if ctrl.get("lang"):
                            stream_session.set_lang(ctrl["lang"])
                        if ctrl.get("mode") in ("wake", "chat"):
                            stream_session.set_mode(ctrl["mode"])
                        if ctrl.get("intake_stage"):
                            stream_session.set_intake_stage(ctrl["intake_stage"])
                    elif ctrl.get("type") == "flush":
                        ev_f = await stream_session.flush_utterance(on_processing=_notify_processing)
                        if ev_f.get("utterance_done") or ev_f.get("final"):
                            await websocket.send_json({
                                "type": "final",
                                "text": ev_f.get("final", ""),
                                "engine": ev_f.get("engine", "none"),
                            })
                except WebSocketDisconnect:
                    stop_ev.set()
                    break
                except Exception:
                    break

        ctrl_task = asyncio.create_task(_ctrl_reader())
        last_vad_sent = 0.0
        while not stop_ev.is_set() and my_gen == _host_mic_gen:
            # Non-blocking check for PCM or disconnect timeout so dead sockets clean up promptly
            try:
                pcm_bytes = await asyncio.wait_for(audio_q.get(), timeout=2.0)
            except asyncio.TimeoutError:
                await websocket.send_json({"type": "vad", "rms": 0.0, "speaking": False})
                continue

            ev = await stream_session.feed_pcm(pcm_bytes, on_processing=_notify_processing)
            now = time.monotonic()

            if ev.get("partial"):
                await websocket.send_json({"type": "partial", "text": ev["partial"]})
            if ev.get("utterance_done") or ev.get("final"):
                await websocket.send_json({
                    "type": "final",
                    "text": ev.get("final", ""),
                    "engine": ev.get("engine", "vosk"),
                })
            if now - last_vad_sent >= 0.12:
                last_vad_sent = now
                await websocket.send_json({
                    "type": "vad",
                    "rms": ev.get("rms", 0),
                    "speaking": ev.get("speaking", False),
                })
        ctrl_task.cancel()
    except WebSocketDisconnect:
        pass
    except Exception as e:
        try:
            await websocket.send_json({"type": "error", "detail": str(e)})
        except Exception:
            pass
    finally:
        await _shutdown_host_stream(sd_stream, stop_ev)
        stream_session.close()
        with _host_mic_lock:
            if _host_mic_active and _host_mic_active[0] is sd_stream:
                _host_mic_active = None
