"""
rekov/app/routers/rss.py
========================
FastAPI endpoints for the RSS (Ranking & Scheduling System).
"""

import os
import sys
from datetime import datetime, timedelta
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

_ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
if _ROOT_DIR not in sys.path:
    sys.path.insert(0, _ROOT_DIR)

from app.core.database import SessionLocal, TicketModel  # noqa: E402
from rss import rss_model, rss_scheduler
from app.services.queue_service import queue_service

router = APIRouter(prefix="/rss", tags=["RSS Ranking"])


class DemoQueueRequest(BaseModel):
    clear_existing: bool = True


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


@router.post("/demo-1234")
def seed_demo_queue_1234(body: DemoQueueRequest = DemoQueueRequest()):
    """Seed a clean 1 -> 2 -> 3 -> 4 queue for real-time 5-call swap verification."""
    db = SessionLocal()
    now = datetime.utcnow()
    try:
        if body.clear_existing:
            active_rows = (
                db.query(TicketModel)
                .filter(TicketModel.status.in_(["WAITING", "NOW_CALLING", "IN_CONSULTATION", "SKIPPED"]))
                .all()
            )
            for row in active_rows:
                row.status = "ARCHIVED"
                row.next_call_at = None
                row.rss_rank = 0
                db.add(row)
        else:
            demo_rows = db.query(TicketModel).filter(TicketModel.token_number.in_(["DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4"])).all()
            for row in demo_rows:
                row.status = "ARCHIVED"
                row.next_call_at = None
                row.rss_rank = 0
                db.add(row)

        db.commit()

        patients = [
            ("DEMO-1", "Patient 1", "9800000001"),
            ("DEMO-2", "Patient 2", "9800000002"),
            ("DEMO-3", "Patient 3", "9800000003"),
            ("DEMO-4", "Patient 4", "9800000004"),
        ]
        for idx, (tok, name, phone) in enumerate(patients):
            t_id = f"demo-{idx + 1}-{int(now.timestamp())}"
            rec = TicketModel(
                ticket_id=t_id,
                token_number=tok,
                department_id="dep_gen",
                department_name="General Medicine",
                doctor_id="doc_1",
                doctor_name="Dr. Marcus Vance",
                room_number="Room 101",
                patient_name=name,
                patient_phone=phone,
                status="NOW_CALLING" if idx == 0 else "WAITING",
                priority_level="STANDARD",
                triage_score=1,
                combos_selected="[]",
                total_fee=35.0,
                created_at=now + timedelta(seconds=idx),
                estimated_call_time="Now Calling" if idx == 0 else f"~{(idx) * 5} mins",
                call_attempts=1 if idx == 0 else 0,
                last_called_at=now if idx == 0 else None,
                next_call_at=(now + timedelta(seconds=rss_model.config.call_interval_seconds)) if idx == 0 else None,
                rss_score=25.0,
                rss_rank=idx + 1,
                no_show_count=0,
                promotion_note=None,
                synced=False,
            )
            db.add(rec)
        db.commit()
    finally:
        db.close()

    rss_model.last_promotion_event = "Demo Queue Seeded: DEMO-1 (#1) -> DEMO-2 (#2) -> DEMO-3 (#3) -> DEMO-4 (#4)"
    rss_scheduler.notify_change("demo_1234_seeded", evaluate=True)
    return {
        "status": "ok",
        "message": rss_model.last_promotion_event,
        "board": queue_service.get_queue_board(),
    }
