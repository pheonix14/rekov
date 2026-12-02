"""
ritmo/pull.py
==============
RITMO — Real-Time Web UI AI Bridge for CLI & Voice Mode.
Routes chat turns through the EXACT same Web UI AI engine (`/api/v1/ai_voice/chat`
when the Web UI server is running, or `rekov/app/services/ai_voice/voice_service.py`
directly when standalone) so CLI outputs match the Web UI 1:1.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

RITMO_DIR = Path(__file__).resolve().parent
ROOT_DIR = RITMO_DIR.parent
REKOV_DIR = ROOT_DIR / "rekov"

for _p in (str(ROOT_DIR), str(REKOV_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

HF_ROUTER_URL = "https://router.huggingface.co/v1/chat/completions"
DEFAULT_MODEL = "Qwen/Qwen2.5-72B-Instruct"
FALLBACK_MODELS = [
    "Qwen/Qwen2.5-Coder-32B-Instruct",
    "Qwen/Qwen2.5-7B-Instruct",
    "Qwen/Qwen2.5-3B-Instruct",
]


def get_system_prompt() -> str:
    """Use the exact Web UI dynamic hospital system prompt from voice_service.py."""
    try:
        from app.services.ai_voice.voice_service import _get_dynamic_system_prompt
        return _get_dynamic_system_prompt()
    except Exception:
        try:
            from ritmo.pulldata.ritmoscan import get_hospital_context
            ctx = get_hospital_context()
        except Exception:
            ctx = "Available departments: General Medicine, Cardiology, Neurology, Orthopedics, Pediatrics, Emergency Triage."
        return (
            "You are RITMO, the hospital's voice assistant. You speak naturally, helpfully, and concisely.\n"
            "When user confirms, output EXACTLY:\n"
            "[BOOK_TICKET] dept_id=<ID> doctor_id=<ID> priority=<STANDARD|URGENT|EMERGENCY> patient_name=<name>\n"
            "If user asks for a receipt, output EXACTLY:\n"
            "[GENERATE_RECEIPT] ticket_id=<ID>\n\n"
            f"{ctx}"
        )


def _load_config() -> dict:
    for p in (ROOT_DIR / "config.json", REKOV_DIR / "config.json"):
        if p.exists():
            try:
                return json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                pass
    return {}


def _get_token(cfg: dict | None = None) -> str:
    cfg = cfg or _load_config()
    return (
        cfg.get("hf_token")
        or cfg.get("HF_TOKEN")
        or os.environ.get("HF_TOKEN")
        or os.environ.get("HF_API_TOKEN")
        or ""
    )


def _save_history(session_id: str, role: str, content: str):
    """Save conversation history to local SQLite database (ritmohis) if available."""
    if not content:
        return
    try:
        from base.database import SessionLocal, init_db
        from base.models import RitmoHisModel
        init_db()
        db = SessionLocal()
        try:
            his = RitmoHisModel(session_id=session_id, role=role, content=content)
            db.add(his)
            db.commit()
        except Exception:
            pass
        finally:
            db.close()
    except Exception:
        pass


def _hf_request(
    model: str,
    token: str,
    messages: list,
    stream: bool = False,
    max_tokens: int = 512,
    temperature: float = 0.7,
) -> dict:
    payload = json.dumps({
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": stream,
    }).encode()
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "User-Agent": "REKOV-RitmoPull/2.0",
    }
    req = urllib.request.Request(HF_ROUTER_URL, data=payload, headers=headers, method="POST")
    resp = urllib.request.urlopen(req, timeout=30)
    return json.loads(resp.read().decode("utf-8"))


def pull_chat(
    conversation: list,
    token: str = "",
    model: str = DEFAULT_MODEL,
    system_prompt: str | None = None,
    max_tokens: int = 512,
) -> dict:
    if system_prompt is None:
        system_prompt = get_system_prompt()

    token = token or _get_token()
    result = {"reply": "", "model": model, "ok": False, "elapsed_ms": 0, "error": None}
    if not token:
        result["error"] = "HF_TOKEN missing"
        return result

    import time
    messages = [{"role": "system", "content": system_prompt}] + conversation
    models_to_try = [model] + [m for m in FALLBACK_MODELS if m != model]

    for m in models_to_try:
        try:
            t0 = time.time()
            data = _hf_request(m, token, messages, stream=False, max_tokens=max_tokens)
            ms = int((time.time() - t0) * 1000)
            reply = ""
            if isinstance(data, dict) and "choices" in data:
                reply = data["choices"][0].get("message", {}).get("content", "").strip()
            if reply:
                result.update({"reply": reply, "model": m, "ok": True, "elapsed_ms": ms})
                return result
        except urllib.error.HTTPError as e:
            result["error"] = f"HTTP {e.code}"
            if e.code == 401:
                return result
        except Exception as ex:
            result["error"] = str(ex)

    if not result["error"]:
        result["error"] = "All HF models failed or timed out."
    return result


class RitmoPull:
    """
    Stateful AI puller for CLI & Voice modes.
    Uses the exact same Web UI `/api/v1/ai_voice/chat` / `voice_service.generate_voice_response`
    backend so every reply, recommendation, and booking matches the Web UI identically.
    """

    def __init__(self, token: str = "", model: str = DEFAULT_MODEL):
        self.token = token or _get_token()
        self.model = model
        self.session_id = str(uuid.uuid4())
        self.conversation: list[dict] = []

    def send(self, message: str) -> tuple:
        import time
        from ritmo.ticketflow import send_voice_chat

        _save_history(self.session_id, "user", message)
        self.conversation.append({"role": "user", "content": message})

        t0 = time.time()
        res = send_voice_chat(
            self.session_id,
            message,
            screen_context={"page": "/cli", "step": "CLI Assistant"},
        )
        ms = int((time.time() - t0) * 1000)

        self.session_id = res.get("session_id") or self.session_id
        reply = res.get("reply", "")
        action = res.get("action")
        action_data = res.get("action_data") or {}

        _save_history(self.session_id, "assistant", reply)
        self.conversation.append({"role": "assistant", "content": reply})

        return reply, ms, "web_ui_voice_service", action, action_data

    def reset(self):
        self.conversation = []
        self.session_id = str(uuid.uuid4())


def check_pull_status(verbose: bool = True) -> dict:
    token = _get_token()
    status = {"token_ok": bool(token), "errors": []}
    if not token:
        status["errors"].append("HF_TOKEN missing")
    if verbose:
        C = {True: "\x1b[32;1m OK \x1b[0m", False: "\x1b[31;1mFAIL\x1b[0m"}
        print(f"  HF Token    {C[status['token_ok']]}")
    return status


if __name__ == "__main__":
    rp = RitmoPull()
    reply, ms, source, action, action_data = rp.send("Hello")
    print(reply)
