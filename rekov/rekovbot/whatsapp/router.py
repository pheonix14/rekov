import hmac
import os
from typing import Optional

from dotenv import load_dotenv
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from fastapi.responses import HTMLResponse, PlainTextResponse, Response
from pydantic import BaseModel

from app.core.database import SessionLocal, WhatsappSession
from app.services.queue_service import queue_service
from app.services.whatsapp_service import (
    _get_wasenderapi_config,
    build_ticket_confirmation_message,
    check_waha_health,
    download_whatsapp_media,
    extract_wasenderapi_webhook_items,
    format_phone_number,
    get_active_whatsapp_provider,
    get_waha_qr_png,
    is_wasenderapi_incoming_event,
    load_wp_config,
    request_waha_pairing_code,
    send_ticket_user_pdf_whatsapp,
    send_whatsapp_dm,
    send_whatsapp_file,
    send_whatsapp_interactive_buttons,
    send_wp_json_test,
    start_waha_session,
)
from rekovbot.session_manager import get_or_create_session, update_session

load_dotenv()

router = APIRouter(prefix="/whatsapp", tags=["WhatsApp Bot Integration"])

WHATSAPP_TOKEN = os.getenv("WHATSAPP_TOKEN")
WHATSAPP_VERIFY_TOKEN = os.getenv("WHATSAPP_VERIFY_TOKEN", "rekov_verify_123")


class SendWhatsAppDMRequest(BaseModel):
    phone_number: str
    message: str
    session: Optional[str] = None


class SimulateWhatsAppMessageRequest(BaseModel):
    phone_number: str = "919476495496"
    message: str = "hi REG-WA-DEMO01"
    sender_name: str = "WhatsApp Patient"
    reset: bool = False


def _extract_sender_digits(chat_id: str) -> str:
    local = str(chat_id).split("@", 1)[0]
    return "".join(ch for ch in local if ch.isdigit())


def _lookup_ticket_status_reply(chat_id: str, query_text: str) -> str:
    parts = query_text.strip().split(maxsplit=1)
    lookup = parts[1].strip() if len(parts) > 1 else _extract_sender_digits(chat_id)
    if not lookup:
        return "Please send your token number (e.g. 'status GEN-101') to check your queue status."

    ticket = queue_service.get_ticket(lookup)
    if not ticket and len(lookup) > 10:
        ticket = queue_service.get_ticket(lookup[-10:])

    if not ticket:
        return (
            f"No active MediVERSE ticket found for '{lookup}'.\n"
            "Send 'hi' to start a new registration or check with your token number (e.g. 'status GEN-101')."
        )

    return (
        f"MediVERSE Ticket Status\n"
        f"Token: {ticket.token_number}\n"
        f"Patient: {ticket.patient_name}\n"
        f"Status: {ticket.status}\n"
        f"Department: {ticket.department_name}\n"
        f"Doctor: {ticket.doctor_name}\n"
        f"Room: {ticket.room_number}\n"
        f"Est. Call Time: {ticket.estimated_call_time}"
    )


def _save_whatsapp_kiosk_session(phone: str) -> None:
    normalized = format_phone_number(phone) or _extract_sender_digits(phone)
    if not normalized:
        return
    db = SessionLocal()
    try:
        db.add(WhatsappSession(phone_number=normalized, status="pending"))
        db.commit()
        try:
            from app.services.session_sync import sync_whatsapp_session_async
            sync_whatsapp_session_async(normalized, "pending")
        except Exception:
            pass
    except Exception as exc:
        print(f"[WAHA] Failed saving WhatsappSession: {exc}")
    finally:
        db.close()


def process_whatsapp_media_message(
    chat_id: str,
    provider: str,
    media_info: dict,
    *,
    caption: str = "",
    session: Optional[str] = None,
) -> str:
    """Download incoming PDF/image media from WhatsApp and route to Receipt QR Status or Server Doc Store."""
    file_bytes, fname, mime = download_whatsapp_media(provider, media_info)
    if not file_bytes:
        reply = (
            "I couldn't download that file right now. Please resend the PDF/photo "
            "or type your message (or Token Number if checking status)."
        )
        send_whatsapp_dm(chat_id, reply, session=session)
        return reply

    try:
        from app.services.whatsapp_manager import handle_whatsapp_media_message
        res = handle_whatsapp_media_message(
            chat_id,
            file_bytes,
            fname,
            mime,
            caption=caption,
        )
        reply = res.get("reply") or f"Saved {fname} on server."
    except Exception as exc:
        print(f"[WhatsApp] Media handler error: {exc}")
        reply = "Received your attachment, though something went wrong saving it. Please try sending again."

    send_whatsapp_dm(chat_id, reply, session=session)
    return reply


def process_whatsapp_message(chat_id: str, text: str, session: Optional[str] = None) -> str:
    """
    Process an incoming WhatsApp message via unified whatsapp_manager.bot + WAHA/WaSenderAPI.
    Always ensures every booked WhatsApp registration dispatches the real User PDF receipt.
    """
    raw_text = (text or "").strip()
    lower_text = raw_text.lower()

    if lower_text in ("pdf", "/pdf", "get pdf", "send pdf"):
        digits = _extract_sender_digits(chat_id)
        ticket = queue_service.get_ticket(digits[-10:] if len(digits) > 10 else digits)
        if ticket:
            pdf_res = send_ticket_user_pdf_whatsapp(ticket, phone_number=chat_id, ensure_pdf=True, session=session)
            reply = f"Here is your MediVERSE User PDF receipt for token *{ticket.token_number}*."
            if not pdf_res.get("ok"):
                send_whatsapp_dm(chat_id, reply + f"\n(Gateway notice: {pdf_res.get('error') or pdf_res.get('reason')})", session=session)
            return reply

    # If the patient has an active NOW_CALLING ticket and replies to acknowledge their turn, stop the 50-call auto-reject timer
    import re as _re_turn
    if _re_turn.match(
        r"^(?:ok+|okay|yes|yeah|yep|haan+|ha+|ji|coming|on\s+(?:my\s+|the\s+)?way|here|arriving|wait|aa\s+rah[aei]|pahunch\s+rah[aei]|[1-5]\s*min(?:s|utes?)?)[.! ]*$",
        lower_text,
    ):
        digits = _extract_sender_digits(chat_id)
        if digits:
            try:
                from rss import rss_model
                confirmed = rss_model.confirm_patient_reply(digits)
                if confirmed:
                    reply = (
                        f"Confirmed! We have noted your reply for Token *{confirmed.token_number}* "
                        f"({confirmed.doctor_name}, {confirmed.room_number}). Please proceed to {confirmed.room_number} now."
                    )
                    send_whatsapp_dm(chat_id, reply, session=session)
                    return reply
            except Exception:
                pass

    res: dict = {}
    try:
        from app.services.whatsapp_manager import handle_whatsapp_bot_message, reset_whatsapp_bot_session
        if lower_text in ("/reset", "reset chat", "main menu", "/menu"):
            res = reset_whatsapp_bot_session(chat_id)
        else:
            res = handle_whatsapp_bot_message(chat_id, raw_text)
        reply = res.get("reply")
        if not reply:
            from rekovbot.brand_assets import ensure_welcome_greeting_text
            reply = ensure_welcome_greeting_text(
                "Hello! Welcome to MediVERSE Hospital. How can I assist you?\n\n1. Booking\n2. See Existing Status\n3. Check Doctors"
            )

        if res.get("action") == "BOOK_TICKET":
            _save_whatsapp_kiosk_session(_extract_sender_digits(chat_id))
            action_data = res.get("action_data")
            if isinstance(action_data, dict) and action_data.get("ticket_id"):
                pdf_res = send_ticket_user_pdf_whatsapp(
                    action_data,
                    phone_number=chat_id,
                    caption=reply,
                    ensure_pdf=True,
                    session=session,
                )
                try:
                    from app.services.whatsapp_manager.bot import _extract_wa_digits, _upsert_wa_bot_session
                    _upsert_wa_bot_session(
                        _extract_wa_digits(chat_id),
                        session_id=str(res.get("session_id") or action_data.get("session_id") or ""),
                        reg_id=str(res.get("reg_id") or ""),
                        step="done",
                        ticket_id=str(action_data.get("ticket_id") or ""),
                        token_number=str(action_data.get("token_number") or ""),
                        reg_number=str(action_data.get("reg_number") or ""),
                        pdf_sent=bool(pdf_res.get("pdf_sent") or pdf_res.get("ok")),
                    )
                except Exception:
                    pass
                try:
                    tck_id = str(action_data.get("ticket_id") or "")
                    tok_no = str(action_data.get("token_number") or "")
                    send_whatsapp_interactive_buttons(
                        chat_id,
                        f"Quick Actions for Token *{tok_no}*:\n• Reply *Cancel* (or click below) to cancel & erase this booking\n• Reply *Status* to check queue",
                        buttons=[
                            {"id": f"cancel {tck_id}", "title": "Cancel Appointment"},
                            {"id": f"status {tok_no}", "title": "Check Status"},
                            {"id": "main menu", "title": "Main Menu"},
                        ],
                        session=session,
                    )
                except Exception:
                    pass
                return reply
    except Exception as exc:
        print(f"[WhatsApp] Bot bridge error: {exc}")
        from rekovbot.brand_assets import ensure_welcome_greeting_text
        reply = ensure_welcome_greeting_text(
            "Hello! Welcome to MediVERSE Hospital! Please share your full name or reply 'status <TOKEN>'."
        )

    result: dict = {}
    used_file = False
    quick_btns = [
        {"id": str(qr.get("value") or ""), "title": str(qr.get("label") or qr.get("value") or "")[:20]}
        for qr in (res.get("quick_replies") or [])
        if isinstance(qr, dict) and not str(qr.get("value") or "").startswith("__UPLOAD_")
    ][:3]
    if res.get("send_welcome_photo") and res.get("welcome_photo_path"):
        used_file = True
        result = send_whatsapp_file(
            chat_id,
            str(res["welcome_photo_path"]),
            caption=reply,
            filename="mediverse_ai.jpg",
            session=session,
        )
    if not result.get("ok") and result.get("status_code") != 429:
        used_file = False
        if quick_btns and len(quick_btns) <= 3 and str(res.get("action") or "") in ("CANCEL_CONFIRM", "TICKET_STATUS", "QWEN_REVIEW_READY", "TICKET_CANCELLED"):
            result = send_whatsapp_interactive_buttons(chat_id, reply, buttons=quick_btns, session=session)
        else:
            result = send_whatsapp_dm(chat_id, reply, session=session)
    if not result.get("ok"):
        if result.get("status_code") == 429:
            resp_body = result.get("response") if isinstance(result.get("response"), dict) else {}
            try:
                ra = int(float(resp_body.get("retry_after") or 60))
            except (TypeError, ValueError):
                ra = 60
            if 0 < ra <= 125:
                import threading as _th
                def _retry_reply():
                    if used_file and res.get("welcome_photo_path"):
                        r2 = send_whatsapp_file(
                            chat_id,
                            str(res["welcome_photo_path"]),
                            caption=reply,
                            filename="mediverse_ai.jpg",
                            session=session,
                        )
                        if not r2.get("ok") and r2.get("status_code") != 429:
                            send_whatsapp_dm(chat_id, reply, session=session)
                    else:
                        send_whatsapp_dm(chat_id, reply, session=session)
                _t = _th.Timer(ra + 2.0, _retry_reply)
                _t.daemon = True
                _t.start()
                print(f"[WhatsApp] Rate-limited (429) on reply to {chat_id}; retrying automatically in {ra + 2}s.")
        else:
            print(f"[WhatsApp] Reply to {chat_id} ({result.get('error') or result.get('reason')}): {reply}")
    return reply


@router.get("/status")
def whatsapp_status():
    """Check WAHA service connectivity and active session status."""
    return check_waha_health()


@router.post("/session/start")
def whatsapp_session_start(session: Optional[str] = None):
    """Ensure the configured WAHA WhatsApp session is started."""
    res = start_waha_session(session=session)
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("error") or res.get("reason") or "Failed to start WAHA session")
    return res


@router.get("/qr")
def whatsapp_qr_image(session: Optional[str] = None):
    """Proxy the current WAHA WhatsApp QR PNG image without exposing X-Api-Key."""
    ok, data, status_code = get_waha_qr_png(session=session)
    if not ok:
        raise HTTPException(status_code=status_code, detail=data)
    return Response(content=data, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.get("/connect", response_class=HTMLResponse)
def whatsapp_connect_page():
    """Provider-aware WhatsApp status, webhook setup, test-DM, and dry-run page served on port 3000."""
    return """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MediVERSE WhatsApp Connect</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0b0d12; color:#f1f5f9; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px; }
    .card { width:100%; max-width:520px; background:#141821; border:1px solid #262c3a; border-radius:16px; padding:26px; box-shadow:0 20px 50px rgba(0,0,0,.5); text-align:center; }
    h1 { margin:0 0 8px; font-size:22px; }
    .badge { display:inline-block; padding:5px 12px; border-radius:999px; font-size:12px; font-weight:700; background:#1e293b; color:#94a3b8; margin-bottom:14px; }
    .badge.ok { background:rgba(34,197,94,.16); color:#4ade80; }
    .badge.warn { background:rgba(250,204,21,.16); color:#facc15; }
    .badge.err { background:rgba(239,68,68,.18); color:#f87171; }
    .note { text-align:left; font-size:12px; line-height:1.5; background:#0f172a; border:1px solid #263147; border-radius:10px; padding:10px 12px; color:#cbd5e1; margin:10px 0; word-break:break-word; }
    .qr-box { background:#fff; padding:14px; border-radius:12px; display:inline-block; margin:12px 0; }
    .qr-box img { width:260px; height:260px; display:block; }
    .row { display:flex; gap:8px; margin-top:12px; }
    input { flex:1; padding:10px 12px; border-radius:8px; border:1px solid #334155; background:#0f172a; color:#fff; font-size:14px; }
    button { padding:10px 16px; border:none; border-radius:8px; background:#22c55e; color:#041208; font-weight:800; cursor:pointer; }
    button.sec { background:#2563eb; color:#fff; }
    #log, pre#simOut { margin-top:12px; font-size:12px; color:#cbd5e1; min-height:20px; word-break:break-word; text-align:left; background:#0f172a; border-radius:8px; padding:10px; white-space:pre-wrap; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Rekov MediVERSE · WhatsApp</h1>
    <div id="badge" class="badge">Checking WhatsApp gateway...</div>
    <div id="providerNote" class="note" style="display:none;"></div>
    <p id="qrHelp" style="font-size:13px;color:#94a3b8;margin:0 0 10px;display:none;">WhatsApp &rarr; Linked Devices &rarr; Link a Device</p>
    <div id="qrWrap" class="qr-box" style="display:none;"><img id="qrImg" alt="WhatsApp QR" /></div>
    <div id="controls" style="margin-top:8px;display:none;">
      <button class="sec" onclick="startSess()">Start / Refresh QR</button>
    </div>
    <div class="row">
      <input id="phone" value="7001687569" placeholder="Phone e.g. 7001687569" />
      <button onclick="sendTest()">Send Test DM</button>
    </div>
    <div id="log">Ready.</div>
    <div class="row">
      <input id="simPhone" value="919476495496" placeholder="Sim phone" />
      <input id="simText" value="hi REG-WA-DEMO01" placeholder="Dry-run message" />
      <button class="sec" onclick="runSim()">Simulate</button>
    </div>
    <pre id="simOut">Dry-run simulator output will appear here...</pre>
  </div>
  <script>
    async function startSess() {
      document.getElementById('log').textContent = 'Starting session...';
      await fetch('/api/v1/bot/whatsapp/session/start', { method: 'POST' });
      refresh();
    }
    async function sendTest() {
      const phone = document.getElementById('phone').value.trim();
      const log = document.getElementById('log');
      log.textContent = 'Sending test DM...';
      const r = await fetch('/api/v1/bot/whatsapp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone_number: phone, message: 'Hello from Rekov MediVERSE! WhatsApp integration check.' })
      });
      const d = await r.json();
      log.textContent = r.ok ? ('Sent via ' + (d.provider || 'gateway') + ' to ' + d.chat_id) : ('Error: ' + (d.detail || JSON.stringify(d)));
      refresh();
    }
    async function runSim() {
      const phone = document.getElementById('simPhone').value.trim();
      const text = document.getElementById('simText').value;
      const out = document.getElementById('simOut');
      const r = await fetch('/api/v1/bot/whatsapp/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone_number: phone, message: text })
      });
      out.textContent = JSON.stringify(await r.json(), null, 2);
    }
    async function refresh() {
      try {
        const r = await fetch('/api/v1/bot/whatsapp/status', { cache: 'no-store' });
        const d = await r.json();
        const badge = document.getElementById('badge');
        const note = document.getElementById('providerNote');
        const qrWrap = document.getElementById('qrWrap');
        const qrHelp = document.getElementById('qrHelp');
        const controls = document.getElementById('controls');
        if (d.provider === 'wasenderapi') {
          qrWrap.style.display = 'none';
          qrHelp.style.display = 'none';
          controls.style.display = 'none';
          note.style.display = 'block';
          if (d.outbound_blocked) {
            badge.className = 'badge err';
            badge.textContent = 'WASENDERAPI QUOTA CAP (HTTP 429)';
          } else if (d.reachable) {
            badge.className = 'badge ok';
            badge.textContent = 'WASENDERAPI CONNECTED (' + String(d.session || 'connected').toUpperCase() + ')';
          } else {
            badge.className = 'badge warn';
            badge.textContent = 'WASENDERAPI UNREACHABLE';
          }
          const hookUrl = d.webhook_url || (window.location.origin + (d.webhook_path || '/api/v1/bot/whatsapp/webhook'));
          note.innerHTML =
            `<div>${String(d.detail || '').replace(/</g, '&lt;')}</div>` +
            `<div style="margin-top:8px;"><strong>WaSenderAPI Webhook URL:</strong><br/><code>${String(hookUrl).replace(/</g, '&lt;')}</code></div>`;
          return;
        }
        note.style.display = 'none';
        controls.style.display = 'block';
        if (!d.reachable) {
          badge.className = 'badge warn';
          badge.textContent = 'WAHA OFFLINE (:3001)';
          qrWrap.style.display = 'none';
          qrHelp.style.display = 'none';
          return;
        }
        const sess = (d.sessions || [])[0];
        const st = sess ? sess.status : 'STOPPED';
        if (st === 'WORKING') {
          badge.className = 'badge ok';
          badge.textContent = 'CONNECTED · WORKING' + (sess.me && sess.me.id ? ' (' + sess.me.id.split('@')[0] + ')' : '');
          qrWrap.style.display = 'none';
          qrHelp.style.display = 'none';
        } else if (st === 'SCAN_QR_CODE') {
          badge.className = 'badge warn';
          badge.textContent = 'SCAN QR CODE TO LINK';
          document.getElementById('qrImg').src = '/api/v1/bot/whatsapp/qr?t=' + Date.now();
          qrWrap.style.display = 'inline-block';
          qrHelp.style.display = 'block';
        } else {
          badge.className = 'badge';
          badge.textContent = 'SESSION: ' + st;
          qrWrap.style.display = 'none';
          qrHelp.style.display = 'none';
          if (st === 'STOPPED') { startSess(); }
        }
      } catch (e) {}
    }
    refresh();
    setInterval(refresh, 5000);
  </script>
</body>
</html>"""


@router.post("/simulate")
def simulate_whatsapp_turn(req: SimulateWhatsAppMessageRequest):
    """
    Exercise the full WhatsApp intake/chatbot handler locally without calling external gateways
    (useful when testing locally without a public tunnel or during WaSenderAPI quota limits).
    """
    from app.services.whatsapp_manager import handle_whatsapp_bot_message, reset_whatsapp_bot_session

    msg = (req.message or "").strip()
    lower = msg.lower()
    if req.reset or lower in ("/start", "start", "restart", "new registration", "/register", "reset", "/menu"):
        res = reset_whatsapp_bot_session(req.phone_number)
    else:
        res = handle_whatsapp_bot_message(req.phone_number, msg, sender_name=req.sender_name)

    return {
        "ok": True,
        "provider": get_active_whatsapp_provider(load_wp_config()),
        "chat_id": _extract_sender_digits(req.phone_number) or req.phone_number,
        "session_id": res.get("session_id"),
        "reg_id": res.get("reg_id"),
        "intake_stage": res.get("intake_stage"),
        "reply": res.get("reply"),
        "quick_replies": res.get("quick_replies") or [],
        "action": res.get("action"),
        "action_data": res.get("action_data"),
        "send_welcome_photo": bool(res.get("send_welcome_photo")),
        "welcome_photo_path": res.get("welcome_photo_path"),
        "outbound_note": "dry-run (external WhatsApp gateway send skipped)",
    }


@router.post("/send")
def send_whatsapp_message(req: SendWhatsAppDMRequest):
    """Send a WhatsApp DM via WAHA (`POST /api/sendText`)."""
    result = send_whatsapp_dm(req.phone_number, req.message, session=req.session)
    if not result.get("ok"):
        status_code = 400 if result.get("skipped") else 502
        raise HTTPException(
            status_code=status_code,
            detail=result.get("error") or result.get("reason") or "Failed to send WhatsApp DM",
        )
    return result


@router.post("/send-test")
def send_wp_test_message():
    """Send the test WhatsApp DM configured in wp.json."""
    result = send_wp_json_test()
    if not result.get("ok"):
        status_code = 400 if result.get("skipped") else 502
        raise HTTPException(
            status_code=status_code,
            detail=result.get("error") or result.get("reason") or "Failed to send wp.json test DM",
        )
    return result


@router.post("/pair")
def whatsapp_request_pairing_code(phone_number: Optional[str] = None, session: Optional[str] = None):
    """Request an 8-digit WhatsApp Web pairing code using wp.json pairing_phone or passed number."""
    result = request_waha_pairing_code(phone_number=phone_number, session=session)
    if not result.get("ok"):
        status_code = 400 if result.get("skipped") else 502
        raise HTTPException(
            status_code=status_code,
            detail=result.get("error") or result.get("reason") or result.get("response") or "Pairing code request failed",
        )
    return result


@router.post("/send-ticket/{ticket_id}")
def send_ticket_whatsapp(ticket_id: str, phone_number: Optional[str] = None):
    """Send (or resend) ticket confirmation summary + real User PDF receipt via WhatsApp."""
    ticket = queue_service.get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    target_phone = phone_number or ticket.patient_phone
    if not target_phone:
        raise HTTPException(status_code=400, detail="No patient phone number available for this ticket")

    result = send_ticket_user_pdf_whatsapp(ticket, phone_number=target_phone, ensure_pdf=True)
    if not result.get("ok"):
        code = int(result.get("status_code") or 0)
        if code == 429:
            resp_body = result.get("response") if isinstance(result.get("response"), dict) else {}
            try:
                ra = int(float(resp_body.get("retry_after") or 60))
            except (TypeError, ValueError):
                ra = 60
            if 0 < ra <= 125:
                try:
                    from app.services.whatsapp_manager import send_registration_package_whatsapp
                    from app.services.whatsapp_manager.manager import schedule_outbox_retry
                    t_dict = ticket.model_dump() if hasattr(ticket, "model_dump") else (ticket.dict() if hasattr(ticket, "dict") else dict(ticket.__dict__))
                    t_dict["patient_phone"] = target_phone
                    send_registration_package_whatsapp(
                        t_dict,
                        receipt_url=getattr(ticket, "receipt_pdf_url", None),
                        async_send=True,
                    )
                    schedule_outbox_retry(ra + 2.0)
                    return {
                        "ok": True,
                        "queued": True,
                        "status": "RATE_LIMITED_QUEUED",
                        "retry_after": ra + 2,
                        "chat_id": result.get("chat_id") or target_phone,
                        "detail": f"Queued for automatic retry in {ra + 2}s (WaSenderAPI trial limit)",
                    }
                except Exception:
                    pass
        status_code = 429 if code == 429 else (400 if result.get("skipped") else 502)
        raise HTTPException(
            status_code=status_code,
            detail=result.get("error") or result.get("reason") or "Failed to send ticket WhatsApp PDF",
        )
    return result


@router.get("/webhook")
async def verify_whatsapp_webhook(request: Request):
    """Verify webhook challenge if configured with Meta WhatsApp Cloud API."""
    mode = request.query_params.get("hub.mode")
    token = request.query_params.get("hub.verify_token")
    challenge = request.query_params.get("hub.challenge")
    if mode == "subscribe" and token == WHATSAPP_VERIFY_TOKEN and challenge is not None:
        return PlainTextResponse(content=challenge, status_code=200)
    raise HTTPException(status_code=403, detail="Verification failed")


@router.post("/webhook")
async def whatsapp_webhook(request: Request, background_tasks: BackgroundTasks):
    """
    Unified webhook endpoint supporting WaSenderAPI (`messages.upsert`), WAHA (`devlikeapro/waha`),
    and Meta WhatsApp Cloud API payloads.
    """
    try:
        data = await request.json()

        # 0. WaSenderAPI webhook payload (`message.received`, `messages.received`, `messages.upsert`, etc.)
        if isinstance(data, dict) and is_wasenderapi_incoming_event(data.get("event")) and isinstance(data.get("data"), dict):
            ws_cfg = _get_wasenderapi_config(load_wp_config())
            expected_sig = ws_cfg.get("webhook_secret") or ""
            if expected_sig:
                got_sig = request.headers.get("X-Webhook-Signature") or ""
                if not hmac.compare_digest(got_sig, expected_sig):
                    raise HTTPException(status_code=401, detail="Invalid WaSenderAPI webhook signature")

            items = extract_wasenderapi_webhook_items(data)
            if not items:
                return {"status": "ignored", "reason": "non-dm-or-fromMe"}

            last_chat_id = ""
            queued_count = 0
            last_type = "text"
            for item in items:
                raw_sender = item["sender"]
                body = item["body"]
                if item["has_doc"]:
                    background_tasks.add_task(
                        process_whatsapp_media_message,
                        raw_sender,
                        "wasenderapi",
                        {"event_data": item["event_data"]},
                        caption=body,
                    )
                    queued_count += 1
                    last_chat_id = raw_sender
                    last_type = "media"
                elif body:
                    background_tasks.add_task(process_whatsapp_message, raw_sender, body)
                    queued_count += 1
                    last_chat_id = raw_sender

            if queued_count:
                res = {"status": "queued", "provider": "wasenderapi", "chat_id": last_chat_id, "count": queued_count}
                if last_type == "media":
                    res["type"] = "media"
                return res
            return {"status": "ignored", "reason": "empty-text"}

        # 1. WAHA webhook payload: {"event": "message", "session": "default", "payload": {...}}
        if isinstance(data, dict) and "payload" in data and isinstance(data["payload"], dict):
            event_name = str(data.get("event", "")).lower()
            payload = data["payload"]
            if event_name not in ("message", "message.any"):
                return {"status": "ignored", "event": event_name}

            if payload.get("fromMe"):
                return {"status": "ignored", "reason": "fromMe"}

            chat_id = str(payload.get("from") or "")
            body = str(payload.get("body") or "").strip()
            waha_session = data.get("session") or "default"

            if not chat_id or chat_id == "status@broadcast" or chat_id.endswith("@g.us"):
                return {"status": "ignored", "reason": "non-dm"}

            has_media = bool(payload.get("hasMedia") or payload.get("mediaUrl") or payload.get("media"))
            if has_media:
                background_tasks.add_task(
                    process_whatsapp_media_message,
                    chat_id,
                    "waha",
                    {"payload": payload},
                    caption=body,
                    session=waha_session,
                )
                return {"status": "queued", "provider": "waha", "type": "media", "chat_id": chat_id}

            if not body:
                return {"status": "ignored", "reason": "empty-text"}

            background_tasks.add_task(process_whatsapp_message, chat_id, body, waha_session)
            return {"status": "queued", "provider": "waha", "chat_id": chat_id}

        # 2. Meta WhatsApp Cloud API fallback payload
        if isinstance(data, dict) and "entry" in data:
            entry = (data.get("entry") or [{}])[0]
            changes = (entry.get("changes") or [{}])[0]
            value = changes.get("value", {})
            messages = value.get("messages", [])
            if messages:
                msg = messages[0]
                sender = str(msg.get("from") or "")
                mtype = str(msg.get("type") or "")
                body = str((msg.get("text") or {}).get("body") or (msg.get(mtype) or {}).get("caption") or "").strip()
                if sender and mtype in ("document", "image"):
                    background_tasks.add_task(
                        process_whatsapp_media_message,
                        sender,
                        "meta",
                        {"message": msg},
                        caption=body,
                    )
                    return {"status": "queued", "provider": "meta", "type": "media", "chat_id": sender}
                if sender and body:
                    background_tasks.add_task(process_whatsapp_message, sender, body)
                    return {"status": "queued", "provider": "meta", "chat_id": sender}

        return {"status": "ignored"}
    except Exception as exc:
        print(f"[WAHA] Webhook error: {exc}")
        return {"status": "error", "detail": str(exc)}


@router.get("/manager/outbox")
def whatsapp_manager_outbox(limit: int = 50):
    """Inspect real whatsapp_manager delivery history, attachments, and offline queue."""
    from app.services.whatsapp_manager import get_whatsapp_manager_outbox
    return get_whatsapp_manager_outbox(limit=limit)


@router.post("/manager/flush")
def whatsapp_manager_flush():
    """Retry any queued whatsapp_manager dispatches through WAHA."""
    from app.services.whatsapp_manager import flush_queued_whatsapp_dispatches
    return flush_queued_whatsapp_dispatches()
