"""
DD/receipt_upgrade_service.py
=============================
Persistence, QR payload parsing, and schema overlay helpers for Doctor Desk
visit verification and real-time upgraded patient receipts.
"""

from __future__ import annotations

import base64
import datetime
import json
import os
import re
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
REKOV_DIR = ROOT_DIR / "rekov"
UPGRADED_DIR = REKOV_DIR / "data" / "upgraded_receipts"
UPGRADED_DIR.mkdir(parents=True, exist_ok=True)


def _safe_tid(ticket_id: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._\-]", "", str(ticket_id or "").strip())


def upgraded_receipt_path(ticket_id: str) -> Path:
    return UPGRADED_DIR / f"{_safe_tid(ticket_id)}.json"


def load_upgraded_receipt(ticket_id: str) -> Dict[str, Any]:
    if not ticket_id:
        return {}
    fp = upgraded_receipt_path(ticket_id)
    if not fp.is_file():
        return {}
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_upgraded_receipt(ticket_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    fp = upgraded_receipt_path(ticket_id)
    curr = load_upgraded_receipt(ticket_id)
    merged = {**curr, **data, "ticket_id": ticket_id}
    fp.write_text(json.dumps(merged, indent=2, ensure_ascii=False), encoding="utf-8")
    return merged


def overlay_upgraded_on_ticket(ticket: Any) -> Any:
    """Attach stored verification and clinical receipt upgrade fields onto a QueueTicket."""
    tid = getattr(ticket, "ticket_id", "") or ""
    meta = load_upgraded_receipt(tid)
    if not meta:
        return ticket

    ticket.visit_verified = bool(meta.get("visit_verified", ticket.visit_verified))
    ticket.verified_at = meta.get("verified_at") or ticket.verified_at
    ticket.verified_by = meta.get("verified_by") or ticket.verified_by
    ticket.verified_doctor_id = meta.get("verified_doctor_id") or ticket.verified_doctor_id
    ticket.receipt_version = int(meta.get("receipt_version") or ticket.receipt_version or 1)
    ticket.diagnosis = meta.get("diagnosis") if meta.get("diagnosis") is not None else ticket.diagnosis
    ticket.prescription = meta.get("prescription") if meta.get("prescription") is not None else ticket.prescription
    ticket.doctor_notes = meta.get("doctor_notes") if meta.get("doctor_notes") is not None else ticket.doctor_notes
    if isinstance(meta.get("extra_items"), list):
        ticket.extra_items = meta["extra_items"]
    if meta.get("base_fee") is not None:
        ticket.base_fee = float(meta["base_fee"])
    if meta.get("total_fee") is not None:
        ticket.total_fee = float(meta["total_fee"])
    ticket.upgraded_at = meta.get("upgraded_at") or ticket.upgraded_at
    return ticket


def parse_receipt_qr_payload(raw_qr: str) -> Dict[str, Any]:
    """
    Parse scanned Digital Receipt QR payload:
    - Full URL (`http://.../receipt?id=tck-xxxx&d=...`)
    - Raw `ticket_id` (`tck-xxxx`), `token_number` (`GEN-105`), or `REG#1234`
    - JSON string (`{"ticket_id": "...", "token_number": "..."}`)
    """
    raw = (raw_qr or "").strip()
    if not raw:
        return {"lookup": "", "decoded": None}

    decoded_compact: Optional[dict] = None
    candidates: List[str] = []

    if raw.startswith("{"):
        try:
            obj = json.loads(raw)
            if isinstance(obj, dict):
                decoded_compact = obj
                for key in ("ticket_id", "id", "token_number", "tk", "reg_number"):
                    if obj.get(key):
                        candidates.append(str(obj[key]).strip())
        except Exception:
            pass

    if "receipt" in raw or raw.startswith(("http://", "https://", "/")):
        try:
            parsed = urllib.parse.urlparse(raw)
            qs = urllib.parse.parse_qs(parsed.query)
            if qs.get("id"):
                candidates.append(qs["id"][0].strip())
            if qs.get("token"):
                candidates.append(qs["token"][0].strip())
            if qs.get("d"):
                b64_raw = qs["d"][0]
                padded = b64_raw + "=" * (-len(b64_raw) % 4)
                try:
                    raw_bytes = base64.b64decode(padded)
                    decoded_json = urllib.parse.unquote(raw_bytes.decode("utf-8", errors="ignore"))
                    obj = json.loads(decoded_json)
                    if isinstance(obj, dict):
                        decoded_compact = obj
                        if obj.get("id"):
                            candidates.append(str(obj["id"]).strip())
                        if obj.get("tk"):
                            candidates.append(str(obj["tk"]).strip())
                except Exception:
                    pass
        except Exception:
            pass

    m_reg = re.search(r"REG#\s*(\d{4})", raw, re.IGNORECASE)
    if m_reg:
        candidates.append(m_reg.group(1))

    if not candidates:
        candidates.append(raw)

    return {
        "lookup": candidates[0],
        "candidates": candidates,
        "decoded": decoded_compact,
    }


def now_timestamp_str() -> str:
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
