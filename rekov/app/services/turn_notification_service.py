"""
rekov/app/services/turn_notification_service.py
===============================================
Unified omnichannel turn alert dispatcher for MediVERSE Queue.
Sends notifications over BOTH WhatsApp and Telegram whenever a patient's
turn arrives (NOW_CALLING), is upcoming (~5 mins), or steps back to #2.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Optional

_TURN_DEDUPE_LOCK = threading.Lock()
_RECENT_TURN_ALERTS: dict[tuple[str, str, int, str], float] = {}


def _should_send_alert(
    ticket_id: str,
    event_type: str,
    call_attempt: int,
    last_called: str = "",
    ttl: float = 15.0,
) -> bool:
    if not ticket_id:
        return True
    key = (ticket_id, event_type, int(call_attempt or 0), str(last_called or ""))
    now = time.monotonic()
    with _TURN_DEDUPE_LOCK:
        # Prune stale entries
        stale = [k for k, ts in _RECENT_TURN_ALERTS.items() if now - ts > 120.0]
        for k in stale:
            _RECENT_TURN_ALERTS.pop(k, None)
        last_ts = _RECENT_TURN_ALERTS.get(key)
        if last_ts is not None and (now - last_ts) < ttl:
            return False
        _RECENT_TURN_ALERTS[key] = now
        return True


def notify_patient_turn(
    ticket: Any,
    *,
    event_type: str = "now_calling",
    stepped_back_promoted_token: Optional[str] = None,
) -> dict[str, Any]:
    """Synchronously dispatch WhatsApp + Telegram turn notifications for a ticket."""
    tid = str(getattr(ticket, "ticket_id", None) or (ticket.get("ticket_id") if isinstance(ticket, dict) else "") or "")
    attempts = int(getattr(ticket, "call_attempts", None) or (ticket.get("call_attempts") if isinstance(ticket, dict) else 0) or 0)
    last_called = str(getattr(ticket, "last_called_at", None) or (ticket.get("last_called_at") if isinstance(ticket, dict) else "") or "")
    if not _should_send_alert(tid, event_type, attempts, last_called):
        return {"ok": True, "deduped": True}

    wa_res: dict[str, Any] = {"ok": False, "skipped": True}
    tg_res: dict[str, Any] = {"ok": False, "skipped": True}

    try:
        from app.services.whatsapp_service import (
            send_now_calling_dm_async,
            send_rejected_no_reply_dm_async,
            send_stepped_back_dm_async,
            send_upcoming_turn_dm,
        )

        if event_type == "upcoming":
            wa_res = send_upcoming_turn_dm(ticket)
        elif event_type == "rejected":
            send_rejected_no_reply_dm_async(ticket)
            wa_res = {"ok": True, "queued": True}
        elif stepped_back_promoted_token:
            send_stepped_back_dm_async(ticket, stepped_back_promoted_token)
            wa_res = {"ok": True, "queued": True}
        else:
            send_now_calling_dm_async(ticket)
            wa_res = {"ok": True, "queued": True}
    except Exception as exc:
        wa_res = {"ok": False, "error": str(exc)}

    try:
        from tgbot.storage import send_telegram_turn_notification

        tg_res = send_telegram_turn_notification(
            ticket,
            event_type=event_type,
            stepped_back_promoted_token=stepped_back_promoted_token,
        )
    except Exception as exc:
        tg_res = {"ok": False, "error": str(exc)}

    return {"ok": bool(wa_res.get("ok") or tg_res.get("ok")), "whatsapp": wa_res, "telegram": tg_res}


def notify_patient_turn_async(
    ticket: Any,
    *,
    event_type: str = "now_calling",
    stepped_back_promoted_token: Optional[str] = None,
) -> None:
    tid = str(getattr(ticket, "ticket_id", None) or (ticket.get("ticket_id") if isinstance(ticket, dict) else "") or "")
    attempts = int(getattr(ticket, "call_attempts", None) or (ticket.get("call_attempts") if isinstance(ticket, dict) else 0) or 0)
    last_called = str(getattr(ticket, "last_called_at", None) or (ticket.get("last_called_at") if isinstance(ticket, dict) else "") or "")
    if not _should_send_alert(tid, event_type, attempts, last_called):
        return

    # Invoke WhatsApp async dispatchers (deferring briefly if registration receipt is still generating/queued)
    try:
        from app.services.whatsapp_service import (
            is_ticket_receipt_pending,
            send_now_calling_dm_async,
            send_rejected_no_reply_dm_async,
            send_stepped_back_dm_async,
            send_upcoming_turn_dm,
        )

        def _dispatch_wa():
            if tid and is_ticket_receipt_pending(tid):
                deadline = time.monotonic() + 12.0
                while time.monotonic() < deadline and is_ticket_receipt_pending(tid):
                    time.sleep(0.25)
                try:
                    from app.services.whatsapp_manager.manager import has_pending_receipt_dispatch
                    if has_pending_receipt_dispatch(tid):
                        q_deadline = time.monotonic() + 70.0
                        while time.monotonic() < q_deadline and has_pending_receipt_dispatch(tid):
                            time.sleep(1.0)
                except Exception:
                    pass
                time.sleep(0.5)

            if event_type == "upcoming":
                send_upcoming_turn_dm(ticket)
            elif event_type == "rejected":
                send_rejected_no_reply_dm_async(ticket)
            elif stepped_back_promoted_token:
                send_stepped_back_dm_async(ticket, stepped_back_promoted_token)
            else:
                send_now_calling_dm_async(ticket)

        if tid and is_ticket_receipt_pending(tid):
            threading.Thread(target=_dispatch_wa, daemon=True).start()
        elif event_type == "upcoming":
            threading.Thread(target=send_upcoming_turn_dm, args=(ticket,), daemon=True).start()
        elif event_type == "rejected":
            send_rejected_no_reply_dm_async(ticket)
        elif stepped_back_promoted_token:
            send_stepped_back_dm_async(ticket, stepped_back_promoted_token)
        else:
            send_now_calling_dm_async(ticket)
    except Exception:
        pass

    # Dispatch Telegram notification on a non-blocking daemon thread
    def _send_tg():
        try:
            from tgbot.storage import send_telegram_turn_notification

            send_telegram_turn_notification(
                ticket,
                event_type=event_type,
                stepped_back_promoted_token=stepped_back_promoted_token,
            )
        except Exception:
            pass

    threading.Thread(target=_send_tg, daemon=True).start()
