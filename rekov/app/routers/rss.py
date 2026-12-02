"""
rekov/app/routers/rss.py
========================
FastAPI endpoints for the RSS (Ranking & Scheduling System).
"""

import os
import sys
from fastapi import APIRouter, HTTPException

_ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
if _ROOT_DIR not in sys.path:
    sys.path.insert(0, _ROOT_DIR)

from rss import rss_model, rss_scheduler
from app.services.queue_service import queue_service

router = APIRouter(prefix="/rss", tags=["RSS Ranking"])


@router.get("/status")
def get_rss_status():
    """Return RSS ranking config, live ranked queue, and latest call/promotion state."""
    board = queue_service.get_queue_board()
    return {
        "model": rss_model.config.model_name,
        "max_calls": rss_model.config.max_calls,
        "call_interval_seconds": rss_model.config.call_interval_seconds,
        "last_promotion_event": rss_model.last_promotion_event,
        "last_call_event": rss_model.last_call_event,
        "board": board,
    }


@router.post("/rank")
def trigger_rss_rank():
    """Force immediate RSS score/rank evaluation and broadcast to connected clients."""
    cycle = rss_scheduler.notify_change("manual_rank", evaluate=True)
    return {
        "status": "ok",
        "cycle": cycle,
        "board": queue_service.get_queue_board(),
    }


@router.post("/arrived/{ticket_id}")
def mark_patient_arrived(ticket_id: str):
    """Mark patient as arrived (stops 5-call timer and starts consultation)."""
    updated = rss_model.mark_arrived(ticket_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Ticket not found")
    rss_scheduler.notify_change("patient_arrived", evaluate=False)
    return queue_service._model_to_schema(updated)


@router.post("/recall/{ticket_id}")
def recall_patient_now(ticket_id: str):
    """Immediately advance to next call attempt (up to 5) or promote if at 5/5."""
    res = rss_model.recall_now(ticket_id)
    if res.get("status") == "error":
        raise HTTPException(status_code=400, detail=res.get("detail", "Recall failed"))
    rss_scheduler.notify_change("manual_recall", evaluate=False)
    return res


@router.post("/skip/{ticket_id}")
def skip_and_promote_next(ticket_id: str):
    """Swap missed #1 caller behind promoted #2 (or mark SKIPPED if repeat/empty)."""
    res = rss_model.skip_and_promote(ticket_id)
    if res.get("status") == "error":
        raise HTTPException(status_code=404, detail=res.get("detail", "Ticket not found"))
    rss_scheduler.notify_change("manual_skip_promote", evaluate=False)
    return res
