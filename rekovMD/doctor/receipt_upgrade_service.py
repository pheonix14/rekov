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
    for k in ("verified_at", "verified_by", "verified_doctor_id", "diagnosis", "prescription", "doctor_notes", "upgraded_at"):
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
