"""
ritmo/booking.py
================
Canonical ticket booking helper for RITMO.
Delegates to `ritmo.ticketflow.book_ticket` so CLI bookings produce the exact same
Web UI ticket format, doctor/room assignment, PDFs, QR codes, and database records.
"""
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))


def book_ticket_local(action_data: dict) -> str:
    """Book a ticket using the canonical Web UI QueueService pipeline."""
    from ritmo.ticketflow import book_ticket

    res = book_ticket(action_data)
    if not res.get("ok"):
        return res.get("message", "Booking failed.")
    return (
        f"Ticket {res['token_number']} booked for {res['patient_name']} "
        f"in {res['department_name']} ({res['doctor_name']}, {res['room_number']})."
    )
