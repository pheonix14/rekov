"""
rekov/rekovbot/telegram/router.py
=================================
FastAPI endpoints under `/api/v1/bot/telegram/...` exposing MediVERSE's
`tgbot` package for webhook delivery, long-polling lifecycle control, token
configuration, QR/PDF ticket dispatch, session telemetry, and a local setup UI.
"""

from __future__ import annotations

import hmac
import sys
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

_ROOT_DIR = Path(__file__).resolve().parents[3]
if str(_ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(_ROOT_DIR))

from app.services.queue_service import queue_service
from tgbot import (
    TelegramBotClient,
    flush_telegram_outbox,
    get_telegram_config,
    get_telegram_outbox,
    get_telegram_status,
    handle_telegram_update,
    list_user_profiles,
    runner,
    save_telegram_config,
    send_telegram_registration_package,
    start_telegram_bot_if_configured,
    stop_telegram_bot,
)

router = APIRouter(prefix="/telegram", tags=["Telegram Bot Integration"])


class TelegramConfigUpdate(BaseModel):
    bot_token: Optional[str] = None
    enabled: Optional[bool] = None
    mode: Optional[str] = None  # "auto" | "polling" | "webhook"
    public_url: Optional[str] = None
    webhook_secret: Optional[str] = None
    default_country_code: Optional[str] = None
    start_now: bool = True


class SendTelegramMessageRequest(BaseModel):
    chat_id: str
    message: str


class SimulateTelegramUpdateRequest(BaseModel):
    chat_id: str = "999000111"
    text: str = "/start"
    callback_data: Optional[str] = None
    sender_name: str = "Telegram Patient"
    origin: Optional[str] = None


def _process_update_background(update: Dict[str, Any], origin: str) -> None:
    try:
        handle_telegram_update(update, origin_override=origin, send_reply=True)
    except Exception as exc:
        print(f"[TGBOT] Background update error: {exc}")


@router.get("/status")
def telegram_status(verify: bool = False):
    """Return current Telegram bot status, config summary, sessions count, and outbox stats."""
    return get_telegram_status(verify_remote=verify)


@router.post("/config")
def update_telegram_config(req: TelegramConfigUpdate):
    """Save Telegram Bot configuration and apply polling or webhook lifecycle cleanly."""
    cfg = save_telegram_config(
        bot_token=req.bot_token,
        enabled=req.enabled,
        mode=req.mode,
        public_url=req.public_url,
        webhook_secret=req.webhook_secret,
        default_country_code=req.default_country_code,
    )

    if req.start_now:
        stop_telegram_bot()
        apply_res = start_telegram_bot_if_configured()
    else:
        apply_res = {"ok": True, "skipped": True}

    return {
        "ok": True,
        "config": {k: v for k, v in cfg.items() if k != "bot_token"},
        "apply": apply_res,
        "status": get_telegram_status(verify_remote=bool(cfg.get("token_configured"))),
    }


@router.post("/polling/start")
def start_telegram_polling():
    """Start (or restart) background Telegram `getUpdates` polling."""
    res = runner.restart()
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("reason") or "Could not start Telegram polling")
    return res


@router.post("/polling/stop")
def stop_telegram_polling():
    """Gracefully stop background Telegram long-polling."""
    return stop_telegram_bot()


@router.get("/sessions")
def telegram_sessions():
    """List active Telegram users, registration stages, and latest tickets."""
    users = list_user_profiles()
    return {"total": len(users), "sessions": users}


@router.get("/outbox")
def telegram_outbox(limit: int = 50):
    """Return recent Telegram Receipt QR & PDF dispatches."""
    return get_telegram_outbox(limit=limit)


@router.post("/outbox/flush")
def telegram_outbox_flush():
    """Retry any queued Telegram receipt QR / PDF deliveries."""
    return flush_telegram_outbox()


@router.post("/send")
def send_telegram_message(req: SendTelegramMessageRequest):
    """Send a real Telegram message directly to `chat_id`."""
    tg = TelegramBotClient()
    if not tg.is_configured:
        raise HTTPException(status_code=400, detail="TELEGRAM_BOT_TOKEN is not configured")
    res = tg.send_message(req.chat_id, req.message)
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("description") or res.get("reason") or "Failed to send Telegram message")
    return res


@router.post("/send-ticket/{ticket_id}")
def send_ticket_telegram(ticket_id: str, chat_id: str):
    """Deliver ticket confirmation summary + QR PNG + PDF receipt directly to Telegram `chat_id`."""
    ticket = queue_service.get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    t_dict = ticket.model_dump() if hasattr(ticket, "model_dump") else dict(ticket.__dict__)
    promo = str(t_dict.get("promotion_note") or "")
    reg_no = promo.split("REG#", 1)[1].strip()[:4] if "REG#" in promo else ""
    res = send_telegram_registration_package(
        chat_id=chat_id,
        ticket=t_dict,
        reg_number=reg_no,
    )
    return res


@router.post("/simulate")
def simulate_telegram_turn(req: SimulateTelegramUpdateRequest):
    """
    Exercise the full real backend Telegram pipeline without external network calls
    to api.telegram.org (used by verification & `/bot/telegram/connect` testing).
    """
    if req.callback_data:
        upd: Dict[str, Any] = {
            "callback_query": {
                "id": "sim_cb_1",
                "data": req.callback_data,
                "from": {"id": req.chat_id, "first_name": req.sender_name, "is_bot": False},
                "message": {"chat": {"id": req.chat_id, "type": "private"}},
            }
        }
    else:
        upd = {
            "message": {
                "message_id": 1,
                "from": {"id": req.chat_id, "first_name": req.sender_name, "is_bot": False},
                "chat": {"id": req.chat_id, "type": "private"},
                "text": req.text,
            }
        }
    return handle_telegram_update(upd, origin_override=req.origin, send_reply=False)


@router.post("/webhook")
async def telegram_webhook(request: Request, background_tasks: BackgroundTasks):
    """
    Webhook endpoint for Telegram Bot API (`https://<PUBLIC_URL>/api/v1/bot/telegram/webhook`).
    """
    try:
        cfg = get_telegram_config()
        expected_secret = cfg.get("webhook_secret") or ""
        if expected_secret:
            hdr_secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
            if not hmac.compare_digest(hdr_secret, expected_secret):
                raise HTTPException(status_code=403, detail="Invalid Telegram webhook secret")

        data = await request.json()
        origin = cfg.get("public_url") or str(request.base_url).rstrip("/")
        background_tasks.add_task(_process_update_background, data, origin)
        return {"status": "ok"}
    except HTTPException:
        raise
    except Exception as exc:
        print(f"[TGBOT] Webhook error: {exc}")
        return {"status": "error", "detail": str(exc)}


@router.get("/connect", response_class=HTMLResponse)
def telegram_connect_page():
    """Browser control desk for configuring, verifying, and testing the MediVERSE Telegram Bot."""
    return """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MediVERSE Telegram Bot Desk</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#090d16; color:#f1f5f9; padding:28px; display:flex; justify-content:center; }
    .wrap { width:100%; max-width:760px; display:grid; gap:16px; }
    .card { background:#111827; border:1px solid #243047; border-radius:14px; padding:22px; }
    h1 { margin:0 0 6px; font-size:22px; }
    .muted { color:#94a3b8; font-size:13px; margin:0 0 14px; }
    .badge { display:inline-block; padding:4px 10px; border-radius:999px; font-size:12px; font-weight:700; background:#1e293b; color:#cbd5e1; margin-right:6px; }
    .badge.ok { background:rgba(34,197,94,.16); color:#4ade80; }
    .badge.warn { background:rgba(250,204,21,.16); color:#facc15; }
    label { display:block; font-size:12px; color:#94a3b8; margin:10px 0 4px; }
    input, select { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #334155; background:#0b1220; color:#f8fafc; font-size:14px; }
    .row { display:flex; gap:10px; margin-top:14px; flex-wrap:wrap; }
    button { padding:10px 16px; border:none; border-radius:8px; background:#2563eb; color:#fff; font-weight:700; cursor:pointer; }
    button.green { background:#22c55e; color:#041208; }
    button.red { background:#dc2626; color:#fff; }
    pre { background:#060a12; border:1px solid #1e293b; border-radius:8px; padding:12px; overflow:auto; font-size:12px; color:#cbd5e1; max-height:260px; }
    a { color:#60a5fa; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>MediVERSE Telegram Bot Control Desk</h1>
      <p class="muted">Configure your BotFather token for live localhost long-polling or HTTPS webhooks.</p>
      <div id="badges"></div>
      <div id="botlink" style="margin-top:10px;font-size:14px;"></div>

      <label>Telegram Bot Token (from @BotFather)</label>
      <input id="tok" type="password" placeholder="123456789:AA..." />

      <div class="row">
        <div style="flex:1;min-width:160px;">
          <label>Delivery Mode</label>
          <select id="mode">
            <option value="auto">Auto (Polling local / Webhook HTTPS)</option>
            <option value="polling">Long Polling (Localhost ready)</option>
            <option value="webhook">Webhook (HTTPS public URL)</option>
          </select>
        </div>
        <div style="flex:2;min-width:220px;">
          <label>Public HTTPS URL (optional, webhook & receipt links)</label>
          <input id="pub" placeholder="https://your-domain.example.com" />
        </div>
      </div>

      <div class="row">
        <button class="green" onclick="saveCfg()">Save & Connect Bot</button>
        <button onclick="postApi('/api/v1/bot/telegram/polling/start')">Restart Polling</button>
        <button class="red" onclick="postApi('/api/v1/bot/telegram/polling/stop')">Stop Polling</button>
        <button onclick="refresh(true)">Verify Status</button>
      </div>
      <div id="msg" class="muted" style="margin-top:10px;"></div>
    </div>

    <div class="card">
      <h1 style="font-size:17px;">Backend Dry-Run Tester</h1>
      <p class="muted">Test a message or command against the live MediVERSE Telegram handler.</p>
      <div class="row">
        <input id="simChat" style="max-width:180px;" value="999000111" placeholder="chat_id" />
        <input id="simText" style="flex:1;" value="/start" placeholder="Type /start, symptoms, yes..." />
        <button onclick="runSim()">Simulate Turn</button>
      </div>
      <pre id="out">Waiting...</pre>
    </div>
  </div>
  <script>
    async function refresh(verify=false) {
      const r = await fetch('/api/v1/bot/telegram/status' + (verify ? '?verify=true' : ''));
      const d = await r.json();
      document.getElementById('mode').value = d.mode || 'auto';
      if (d.public_url) document.getElementById('pub').value = d.public_url;
      document.getElementById('badges').innerHTML =
        `<span class="badge ${d.token_configured ? 'ok' : 'warn'}">${d.token_configured ? 'TOKEN: ' + d.token_preview : 'NO TOKEN'}</span>` +
        `<span class="badge ${d.running ? 'ok' : 'warn'}">${d.running ? 'POLLING ACTIVE' : 'MODE: ' + d.effective_mode.toUpperCase()}</span>` +
        `<span class="badge">USERS: ${d.active_users_count || 0}</span>`;
      document.getElementById('botlink').innerHTML = d.bot_link
        ? `Connected Bot: <a href="${d.bot_link}" target="_blank">@${d.bot_username}</a> (${d.bot_first_name || 'MediVERSE'})`
        : (d.last_error ? `Last Error: <span style="color:#f87171">${d.last_error}</span>` : 'Paste a BotFather token above to connect live.');
      document.getElementById('out').textContent = JSON.stringify(d, null, 2);
    }
    async function saveCfg() {
      const body = { mode: document.getElementById('mode').value, public_url: document.getElementById('pub').value.trim(), start_now: true };
      const tok = document.getElementById('tok').value.trim();
      if (tok) body.bot_token = tok;
      const r = await fetch('/api/v1/bot/telegram/config', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
      const d = await r.json();
      document.getElementById('msg').textContent = 'Saved configuration.';
      document.getElementById('out').textContent = JSON.stringify(d, null, 2);
      refresh(false);
    }
    async function postApi(url) {
      const r = await fetch(url, { method:'POST' });
      document.getElementById('out').textContent = JSON.stringify(await r.json(), null, 2);
      refresh(false);
    }
    async function runSim() {
      const r = await fetch('/api/v1/bot/telegram/simulate', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ chat_id: document.getElementById('simChat').value, text: document.getElementById('simText').value })
      });
      document.getElementById('out').textContent = JSON.stringify(await r.json(), null, 2);
    }
    refresh(false);
  </script>
</body>
</html>"""
