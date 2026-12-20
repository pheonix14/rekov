import asyncio
import json
import os
import sys
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from typing import List, Optional
from app.schemas.kiosk_schemas import (
    QueueBoardResponse, QueueTicket, CallNextRequest, UpdateTicketStatusRequest
)
from app.services.queue_service import queue_service

_ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
if _ROOT_DIR not in sys.path:
    sys.path.insert(0, _ROOT_DIR)

from rss import rss_broadcaster

router = APIRouter(prefix="/queue", tags=["Queue"])

@router.get("/board", response_model=QueueBoardResponse)
def get_queue_board(doctor_id: Optional[str] = None):
    return queue_service.get_queue_board(doctor_id=doctor_id)

@router.get("/stream")
async def stream_queue_board(request: Request, doctor_id: Optional[str] = None):
    """Real-time Server-Sent Events stream pushing RSS-ranked queue snapshots."""
    entry = rss_broadcaster.subscribe()

    async def event_generator():
        _, q = entry
        try:
            # Push immediate snapshot on connect
            initial = queue_service.get_queue_board(doctor_id=doctor_id)
            payload = initial.model_dump() if hasattr(initial, "model_dump") else initial.dict()
            yield f"event: board_update\ndata: {json.dumps(payload)}\n\n"

            while True:
                if await request.is_disconnected():
                    break
                try:
                    await asyncio.wait_for(q.get(), timeout=10.0)
                    board = queue_service.get_queue_board(doctor_id=doctor_id)
                    data = board.model_dump() if hasattr(board, "model_dump") else board.dict()
                    yield f"event: board_update\ndata: {json.dumps(data)}\n\n"
                except asyncio.TimeoutError:
                    # Keep-alive + sync check every 10s
                    board = queue_service.get_queue_board(doctor_id=doctor_id)
                    data = board.model_dump() if hasattr(board, "model_dump") else board.dict()
                    yield f"event: board_update\ndata: {json.dumps(data)}\n\n"
        finally:
            rss_broadcaster.unsubscribe(entry)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )

@router.post("/call-next", response_model=Optional[QueueTicket])
def call_next_patient(req: CallNextRequest):
    ticket = queue_service.call_next(doctor_id=req.doctor_id, room_number=req.room_number)
    return ticket

@router.post("/status", response_model=QueueTicket)
def update_ticket_status(req: UpdateTicketStatusRequest):
    t = queue_service.update_status(req.ticket_id, req.new_status)
    if not t:
        raise HTTPException(status_code=404, detail="Ticket not found")
    return t

@router.get("/ticket/{ticket_id}", response_model=QueueTicket)
def get_single_ticket(ticket_id: str):
    t = queue_service.get_ticket(ticket_id)
    if not t:
        raise HTTPException(status_code=404, detail="Ticket not found")
    return t


@router.get("/ticket/{ticket_id}/page2")
def get_single_ticket_page2(ticket_id: str):
    import sys
    from pathlib import Path

    _root_dir = str(Path(__file__).resolve().parents[3])
    if _root_dir not in sys.path:
        sys.path.append(_root_dir)
    from rekovMD.doctor.doctor_router import get_doctor_page2
    return get_doctor_page2(ticket_id)


@router.get("/ticket/{ticket_id}/pdf")
def get_ticket_pdf(ticket_id: str, refresh: bool = False):
    import sys
    from pathlib import Path

    _root_dir = str(Path(__file__).resolve().parents[3])
    if _root_dir not in sys.path:
        sys.path.append(_root_dir)
    from rekovMD.doctor.doctor_router import download_upgraded_receipt_pdf
    return download_upgraded_receipt_pdf(ticket_id, refresh=refresh)


@router.get("/ticket/{ticket_id}/receipt-image")
def get_ticket_receipt_image(ticket_id: str, refresh: bool = False):
    """Serve the exact DigitalTicketCard clone PNG receipt image."""
    t = queue_service.get_ticket(ticket_id)
    if not t:
        raise HTTPException(status_code=404, detail="Ticket not found")
    from app.services.pdf_service import ensure_receipt_card_png

    card_path, filename = ensure_receipt_card_png(t, force_refresh=refresh)
    if not card_path or not os.path.isfile(card_path):
        raise HTTPException(status_code=404, detail="Receipt image could not be generated")
    return FileResponse(card_path, media_type="image/png", filename=filename)

@router.get("/search")
def search_public_tickets(query: str):
    """Patient-safe lookup by token number or ticket ID without calling /receptionist/* endpoints."""
    q = (query or "").strip()
    if not q:
        return []
    direct = queue_service.get_ticket(q)
    if direct:
        return [direct]
    from app.core.database import SessionLocal, TicketModel

    q_low = q.lower()
    db = SessionLocal()
    try:
        matches = [
            t for t in db.query(TicketModel).all()
            if q_low in (t.token_number or "").lower()
            or q_low in (t.ticket_id or "").lower()
            or q_low in (t.patient_name or "").lower()
        ]
        matches.sort(key=lambda t: getattr(t, "id", 0), reverse=True)
        return [queue_service._model_to_schema(t) for t in matches[:10]]
    finally:
        db.close()


@router.get("/status/{token}")
def get_token_status(token: str):
    t = queue_service.get_ticket(token)
    if not t:
        raise HTTPException(status_code=404, detail="Token or ticket not found in live queue")
    board = queue_service.get_queue_board()
    waiting_for_dept = [
        w for w in board.waiting_queue
        if w.department_id == t.department_id
    ]
    position = t.rss_rank if getattr(t, "rss_rank", 0) and t.rss_rank > 0 else 1
    for idx, w in enumerate(waiting_for_dept, start=1):
        if w.ticket_id == t.ticket_id or w.token_number == t.token_number:
            position = idx
            break
    if t.status == "COMPLETED":
        position = 0
    elif t.status in ("NOW_CALLING", "IN_CONSULTATION"):
        position = 1

    dep = queue_service.departments.get(t.department_id)
    per_patient_wait = dep.wait_time_minutes if dep else 8
    if t.status == "NOW_CALLING":
        est_label = "Now Calling!"
    elif t.status == "IN_CONSULTATION":
        est_label = "In Consultation"
    elif t.status == "COMPLETED":
        est_label = "Completed"
    elif t.status == "SKIPPED":
        est_label = "Marked No-Show / Skipped"
    elif t.status == "REJECTED":
        est_label = "Auto-Rejected (No Reply)"
    else:
        est_mins = max(2, (position - 1) * max(3, per_patient_wait // 2)) if position > 1 else max(2, per_patient_wait // 2)
        est_label = f"~{est_mins} min"

    payload = t.model_dump() if hasattr(t, "model_dump") else t.dict()
    return {
        **payload,
        "position": position,
        "estimated_wait": est_label,
    }

@router.post("/notify-upcoming/{ticket_id}")
def notify_upcoming_patient(ticket_id: str):
    res = queue_service.notify_upcoming(ticket_id)
    if res.get("status") == "error":
        raise HTTPException(status_code=404, detail=res.get("message"))
    return res

