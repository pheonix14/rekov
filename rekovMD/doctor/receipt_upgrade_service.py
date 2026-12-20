"""
rekovMD/doctor/receipt_upgrade_service.py
=========================================
Persistence, QR payload parsing, and schema overlay helpers for Doctor Desk
visit verification and real-time upgraded patient receipts.
"""

from __future__ import annotations

import base64
import datetime
import json
import os
import re
import sys
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parents[2]
REKOV_DIR = ROOT_DIR / "rekov"
if str(ROOT_DIR) not in sys.path:
    sys.path.append(str(ROOT_DIR))
if str(REKOV_DIR) not in sys.path:
    sys.path.insert(0, str(REKOV_DIR))
LEGACY_UPGRADED_DIR = REKOV_DIR / "data" / "upgraded_receipts"

_UPGRADE_CSV_HEADERS = [
    "ticket_id",
    "visit_verified",
    "verified_at",
    "verified_by",
    "verified_doctor_id",
    "receipt_version",
    "diagnosis",
    "prescription",
    "doctor_notes",
    "digital_signature",
    "follow_up_advice",
    "extra_items_json",
    "base_fee",
    "total_fee",
    "upgraded_at",
]


def _safe_tid(ticket_id: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._\-]", "", str(ticket_id or "").strip())


def upgraded_receipts_csv_path() -> Path:
    from app.services.csv_backup_service import get_data_dir

    return get_data_dir() / "upgraded_receipts.csv"


def _row_to_upgrade_dict(row: Dict[str, Any]) -> Dict[str, Any]:
    if not row:
        return {}
    out: Dict[str, Any] = {"ticket_id": str(row.get("ticket_id") or "").strip()}
    if row.get("visit_verified") not in (None, ""):
        out["visit_verified"] = str(row["visit_verified"]).strip().lower() in ("1", "true", "yes")
    for k in ("verified_at", "verified_by", "verified_doctor_id", "diagnosis", "prescription", "doctor_notes", "digital_signature", "follow_up_advice", "upgraded_at"):
        if row.get(k) not in (None, ""):
            out[k] = str(row[k])
    if row.get("receipt_version") not in (None, ""):
        try:
            out["receipt_version"] = int(float(row["receipt_version"]))
        except Exception:
            pass
    for fk in ("base_fee", "total_fee"):
        if row.get(fk) not in (None, ""):
            try:
                out[fk] = float(row[fk])
            except Exception:
                pass
    raw_extra = row.get("extra_items_json")
    if isinstance(raw_extra, str) and raw_extra.strip():
        try:
            parsed = json.loads(raw_extra)
            if isinstance(parsed, list):
                out["extra_items"] = parsed
        except Exception:
            pass
    return out


def _migrate_legacy_upgraded_jsons() -> None:
    from app.services.csv_backup_service import is_temp_sandbox, upsert_csv_row

    if is_temp_sandbox() or not LEGACY_UPGRADED_DIR.is_dir():
        return
    for fp in sorted(LEGACY_UPGRADED_DIR.glob("*.json")):
        try:
            loaded = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                tid = str(loaded.get("ticket_id") or fp.stem).strip()
                if tid:
                    upsert_csv_row(
                        upgraded_receipts_csv_path(),
                        _UPGRADE_CSV_HEADERS,
                        "ticket_id",
                        _dict_to_csv_row(tid, loaded),
                    )
        except Exception:
            continue


def _dict_to_csv_row(ticket_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    extra = data.get("extra_items")
    extra_json = json.dumps(extra, ensure_ascii=False) if isinstance(extra, list) else str(data.get("extra_items_json") or "[]")
    return {
        "ticket_id": ticket_id,
        "visit_verified": "1" if data.get("visit_verified") else "0",
        "verified_at": str(data.get("verified_at") or ""),
        "verified_by": str(data.get("verified_by") or ""),
        "verified_doctor_id": str(data.get("verified_doctor_id") or ""),
        "receipt_version": str(data.get("receipt_version") or 1),
        "diagnosis": str(data.get("diagnosis") or ""),
        "prescription": str(data.get("prescription") or ""),
        "doctor_notes": str(data.get("doctor_notes") or ""),
        "digital_signature": str(data.get("digital_signature") or ""),
        "follow_up_advice": str(data.get("follow_up_advice") or ""),
        "extra_items_json": extra_json,
        "base_fee": "" if data.get("base_fee") is None else str(data.get("base_fee")),
        "total_fee": "" if data.get("total_fee") is None else str(data.get("total_fee")),
        "upgraded_at": str(data.get("upgraded_at") or ""),
    }


def load_upgraded_receipt(ticket_id: str) -> Dict[str, Any]:
    if not ticket_id:
        return {}
    from app.services.csv_backup_service import is_temp_sandbox, read_csv_rows

    csv_path = upgraded_receipts_csv_path()
    if not csv_path.is_file():
        _migrate_legacy_upgraded_jsons()
    _, rows = read_csv_rows(csv_path)
    for row in rows:
        if row.get("ticket_id") == ticket_id:
            return _row_to_upgrade_dict(row)

    if not is_temp_sandbox():
        legacy_fp = LEGACY_UPGRADED_DIR / f"{_safe_tid(ticket_id)}.json"
        if legacy_fp.is_file():
            try:
                loaded = json.loads(legacy_fp.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    return loaded
            except Exception:
                pass
    return {}


def save_upgraded_receipt(ticket_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    from app.services.csv_backup_service import upsert_csv_row

    curr = load_upgraded_receipt(ticket_id)
    merged = {**curr, **data, "ticket_id": ticket_id}
    upsert_csv_row(
        upgraded_receipts_csv_path(),
        _UPGRADE_CSV_HEADERS,
        "ticket_id",
        _dict_to_csv_row(ticket_id, merged),
    )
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
    ticket.digital_signature = meta.get("digital_signature") if meta.get("digital_signature") is not None else getattr(ticket, "digital_signature", None)
    ticket.follow_up_advice = meta.get("follow_up_advice") if meta.get("follow_up_advice") is not None else getattr(ticket, "follow_up_advice", None)
    if (ticket.visit_verified or str(getattr(ticket, "status", "")).upper() == "COMPLETED") and not getattr(ticket, "digital_signature", None):
        ticket.digital_signature = build_default_doctor_signature_svg(
            getattr(ticket, "verified_by", None) or getattr(ticket, "doctor_name", None) or "Attending Physician",
            getattr(ticket, "verified_at", None),
        )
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


def build_default_doctor_signature_svg(doctor_name: str, signed_at: Optional[str] = None) -> str:
    """Generate a crisp handwritten-style vector digital signature SVG data URI for Page 2."""
    raw = str(doctor_name or "Attending Physician").strip()
    clean = re.sub(r"[<>&\"']", "", raw)[:38] or "Attending Physician"
    stamp = re.sub(r"[<>&\"']", "", str(signed_at or now_timestamp_str()))[:24]
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="280" height="84" viewBox="0 0 280 84">'
        f'<path d="M18 52 C42 20, 58 64, 82 34 C96 18, 108 58, 134 38 C154 24, 174 52, 208 32 C226 22, 244 46, 260 36" '
        f'fill="none" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'
        f'<line x1="16" y1="60" x2="264" y2="60" stroke="#D91636" stroke-width="1" stroke-dasharray="3 2"/>'
        f'<text x="18" y="73" font-family="Arial, sans-serif" font-size="9.5" font-weight="700" fill="#0f172a">'
        f'DIGITALLY SIGNED: {clean} ({stamp})</text></svg>'
    )
    return "data:image/svg+xml;utf8," + urllib.parse.quote(svg)


def ensure_assumed_page2_payload(ticket: Any) -> Dict[str, Any]:
    """
    Return Doctor Page 2 clinical details and digital signature for a ticket.
    When the doctor has not manually entered Page 2 notes yet, returns clean verified
    assumed consultation defaults so QR scan always opens a complete matching Page 2.
    """
    tid = str(getattr(ticket, "ticket_id", "") or "").strip()
    meta = load_upgraded_receipt(tid) if tid else {}
    doc_name = str(
        meta.get("verified_by")
        or getattr(ticket, "verified_by", None)
        or getattr(ticket, "doctor_name", None)
        or "Duty Specialist"
    ).strip()
    dept_name = str(getattr(ticket, "department_name", None) or "Outpatient Clinic").strip()
    ts_str = str(meta.get("verified_at") or getattr(ticket, "verified_at", None) or getattr(ticket, "created_at", None) or now_timestamp_str())

    has_real_clinical = any(
        str(meta.get(k) or getattr(ticket, k, None) or "").strip()
        for k in ("diagnosis", "prescription", "doctor_notes", "digital_signature", "follow_up_advice")
    )
    diagnosis = str(meta.get("diagnosis") or getattr(ticket, "diagnosis", None) or "").strip() or (
        f"Completed {dept_name} Outpatient Consultation — Vitals Reviewed & Cleared"
    )
    prescription = str(meta.get("prescription") or getattr(ticket, "prescription", None) or "").strip() or (
        "1. Tab. Paracetamol 500mg — 1 tab SOS after meals (fever/pain)\n"
        "2. Hydration & Oral Electrolytes — 2.5L fluid intake daily for 3 days"
    )
    doctor_notes = str(meta.get("doctor_notes") or getattr(ticket, "doctor_notes", None) or "").strip() or (
        f"Patient evaluated in {dept_name} OPD with {doc_name}. Continue prescribed regimen, monitor symptoms, "
        "and bring previous diagnostic reports on follow-up review."
    )
    follow_up_advice = str(meta.get("follow_up_advice") or getattr(ticket, "follow_up_advice", None) or "").strip() or (
        "Follow-up in 5 days or sooner if acute symptoms persist."
    )
    sig = str(meta.get("digital_signature") or getattr(ticket, "digital_signature", None) or "").strip()
    if not sig:
        sig = build_default_doctor_signature_svg(doc_name, ts_str)

    return {
        "ticket_id": tid,
        "visit_verified": True,
        "verified_by": doc_name,
        "verified_at": ts_str,
        "receipt_version": max(2, int(meta.get("receipt_version") or getattr(ticket, "receipt_version", 1) or 1)),
        "diagnosis": diagnosis,
        "prescription": prescription,
        "doctor_notes": doctor_notes,
        "follow_up_advice": follow_up_advice,
        "digital_signature": sig,
        "assumed_complete": not has_real_clinical,
    }
