"""
rekov/app/services/whatsapp_manager/manager.py
==============================================
WhatsApp Manager folder bridge for sending confirmed tickets, bill summaries,
digital receipt QR links, generated receipt PDFs, and patient uploaded documents
via WAHA (`POST /api/sendText` + `POST /api/sendFile`), backed by a durable outbox.
"""

from __future__ import annotations

import datetime
import json
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.core.database import MobileSession, SessionLocal
from app.services.pdf_service import ensure_user_receipt_pdf
from app.services.whatsapp_service import (
    _get_wasenderapi_config,
    build_ticket_confirmation_message,
    check_waha_health,
    get_active_whatsapp_provider,
    load_wp_config,
    mark_ticket_whatsapp_managed,
    send_whatsapp_dm,
    send_whatsapp_file,
    to_waha_chat_id,
)

ROOT_DIR = Path(__file__).resolve().parents[4]
BACKEND_DIR = Path(__file__).resolve().parents[3]
OUTBOX_DIR = ROOT_DIR / "data" / "whatsapp_manager"
if not OUTBOX_DIR.parent.exists():
    OUTBOX_DIR = BACKEND_DIR / "data" / "whatsapp_manager"
OUTBOX_DIR.mkdir(parents=True, exist_ok=True)
DISPATCH_LOG = OUTBOX_DIR / "dispatches.jsonl"
_OUTBOX_LOCK = threading.Lock()
_RETRY_LOCK = threading.Lock()
_RETRY_TIMER: Optional[threading.Timer] = None
_RETRY_TARGET_AT: float = 0.0


def _extract_retry_after_seconds(res: Optional[dict]) -> int:
    if not isinstance(res, dict):
        return 0
    resp_body = res.get("response") if isinstance(res.get("response"), dict) else {}
    raw_ra = res.get("retry_after") or resp_body.get("retry_after")
    try:
        if raw_ra is not None:
            return max(1, int(float(raw_ra)))
    except (TypeError, ValueError):
        pass
    if res.get("status_code") == 429:
        return 62
    return 0


def schedule_outbox_retry(delay_seconds: float = 62.0) -> None:
    """Schedule a single deduplicated background flush for RATE_LIMITED_QUEUED / PARTIAL_SENT outbox records."""
    global _RETRY_TIMER, _RETRY_TARGET_AT
    delay = max(3.0, min(130.0, float(delay_seconds)))
    target_at = time.monotonic() + delay

    def _run_flush():
        global _RETRY_TIMER, _RETRY_TARGET_AT
        with _RETRY_LOCK:
            _RETRY_TIMER = None
            _RETRY_TARGET_AT = 0.0
        try:
            flush_queued_whatsapp_dispatches()
        except Exception as exc:
            print(f"[WHATSAPP] Outbox retry error: {exc}")

    with _RETRY_LOCK:
        if _RETRY_TIMER is not None and _RETRY_TIMER.is_alive():
            if _RETRY_TARGET_AT <= target_at + 1.0:
                return
            try:
                _RETRY_TIMER.cancel()
            except Exception:
                pass
        _RETRY_TARGET_AT = target_at
        _RETRY_TIMER = threading.Timer(delay, _run_flush)
        _RETRY_TIMER.daemon = True
        _RETRY_TIMER.start()
        print(f"[WHATSAPP] Scheduled automatic receipt/outbox retry in {delay:.0f}s")


def has_pending_receipt_dispatch(ticket_id: Optional[str]) -> bool:
    tid = str(ticket_id or "").strip()
    if not tid:
        return False
    for entry in _read_outbox_entries():
        if str(entry.get("ticket_id") or "").strip() == tid and entry.get("status") in ("QUEUED", "RATE_LIMITED_QUEUED"):
            return True
    return False


def get_session_uploaded_documents(session_id: Optional[str]) -> List[dict]:
    """Fetch uploaded documents from SQLite MobileSession enriched with disk paths."""
    if not session_id:
        return []

    local_dir = BACKEND_DIR / "data" / "patient_docs" / session_id
    docs: List[dict] = []
    seen_names: set[str] = set()

    db = SessionLocal()
    try:
        ms = db.query(MobileSession).filter(MobileSession.session_id == session_id).first()
        if ms and ms.documents:
            parsed = json.loads(ms.documents)
            if isinstance(parsed, list):
                for item in parsed:
                    if not isinstance(item, dict):
                        continue
                    name = str(item.get("name") or "Document")
                    disk_candidate = Path(str(item.get("local_path") or (local_dir / name)))
                    enriched = {
                        **item,
                        "name": name,
                        "download_url": item.get("download_url") or f"/api/v1/sessions/{session_id}/files/{name}",
                        "local_path": str(disk_candidate) if disk_candidate.is_file() else item.get("local_path", ""),
                    }
                    docs.append(enriched)
                    seen_names.add(name)
    except Exception:
        pass
    finally:
        try:
            db.close()
        except Exception:
            pass

    if local_dir.is_dir():
        for fp in local_dir.iterdir():
            if fp.is_file() and fp.name not in seen_names:
                docs.append({
                    "name": fp.name,
                    "url": f"/api/v1/sessions/{session_id}/files/{fp.name}",
                    "download_url": f"/api/v1/sessions/{session_id}/files/{fp.name}",
                    "local_path": str(fp),
                    "type": "document",
                })
    return docs


def _read_outbox_entries() -> List[dict]:
    if not DISPATCH_LOG.is_file():
        return []
    out: List[dict] = []
    with _OUTBOX_LOCK:
        for line in DISPATCH_LOG.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except Exception:
                continue
    return out


def _append_outbox_entry(entry: dict) -> None:
    with _OUTBOX_LOCK:
        with DISPATCH_LOG.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def _write_outbox_entries(entries: List[dict]) -> None:
    with _OUTBOX_LOCK:
        DISPATCH_LOG.write_text(
            "\n".join(json.dumps(e, ensure_ascii=False) for e in entries) + ("\n" if entries else ""),
            encoding="utf-8",
        )


def _upsert_outbox_entry(entry: dict) -> None:
    """Insert or update an outbox entry keyed by dispatch_id cleanly under lock."""
    did = str(entry.get("dispatch_id") or "").strip()
    with _OUTBOX_LOCK:
        entries: List[dict] = []
        if DISPATCH_LOG.is_file():
            for line in DISPATCH_LOG.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    entries.append(json.loads(line))
                except Exception:
                    continue
        if did:
            replaced = False
            for idx, existing in enumerate(entries):
                if str(existing.get("dispatch_id") or "") == did:
                    entries[idx] = entry
                    replaced = True
                    break
            if not replaced:
                entries.append(entry)
        else:
            entries.append(entry)
        DISPATCH_LOG.write_text(
            "\n".join(json.dumps(e, ensure_ascii=False) for e in entries) + ("\n" if entries else ""),
            encoding="utf-8",
        )


def _collect_attachment_paths(ticket: Dict[str, Any], docs: List[dict]) -> List[Dict[str, str]]:
    """Collect real on-disk files (generated user PDF receipt + uploaded docs) to send."""
    files: List[Dict[str, str]] = []
    tid = str(ticket.get("ticket_id") or "").strip()
    token = str(ticket.get("token_number") or "").strip()
    if tid:
        ensured_path, ensured_name = ensure_user_receipt_pdf(ticket)
        receipt_pdf = Path(ensured_path) if ensured_path else (BACKEND_DIR / "data" / "receipts_user" / f"{tid}_user.pdf")
        if not (receipt_pdf.is_file() and receipt_pdf.stat().st_size > 0):
            for _ in range(10):
                if receipt_pdf.is_file() and receipt_pdf.stat().st_size > 0:
                    break
                time.sleep(0.1)
        if receipt_pdf.is_file() and receipt_pdf.stat().st_size > 0:
            files.append({
                "path": str(receipt_pdf),
                "name": ensured_name or f"MediVERSE_Receipt_{token or tid}.pdf",
                "caption": f"Digital Consultation Receipt ({token or tid})",
            })
    for d in docs:
        lp = str(d.get("local_path") or "")
        if lp and Path(lp).is_file():
            files.append({
                "path": lp,
                "name": str(d.get("name") or Path(lp).name),
                "caption": f"Uploaded Patient Document ({d.get('type', 'document')})",
            })
    return files


def _deliver_record(record: dict) -> dict:
    phone = str(record.get("phone") or "").strip()
    chat_id = to_waha_chat_id(phone)
    if not phone or not chat_id:
        record["status"] = "NO_VALID_PHONE"
        record["delivery_result"] = {"ok": False, "reason": "No valid WhatsApp number provided"}
        return record

    mark_ticket_whatsapp_managed(record.get("ticket_id"))

    provider = get_active_whatsapp_provider()
    if provider == "waha":
        health = check_waha_health(timeout=0.6)
        if not health.get("reachable"):
            record["status"] = "WAHA_OFFLINE_QUEUED"
            record["delivery_result"] = {"ok": False, "reason": health.get("detail") or "WAHA unreachable"}
            record["attachment_results"] = []
            record["last_attempt_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            return record
    elif provider == "wasenderapi":
        ws = _get_wasenderapi_config(load_wp_config())
        if not ws.get("enabled") or not ws.get("api_key"):
            record["status"] = "PROVIDER_NOT_CONFIGURED"
            record["delivery_result"] = {"ok": False, "reason": "WaSenderAPI key not configured"}
            record["attachment_results"] = []
            record["last_attempt_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            return record

    msg_text = str(record.get("message") or "").strip()
    atts = list(record.get("attachment_files") or [])
    delivered_files = set(str(x) for x in (record.get("delivered_files") or []) if x)
    att_results: List[dict] = list(record.get("attachment_results") or []) if delivered_files else []
    dm_res: dict = dict(record.get("delivery_result") or {"ok": False}) if record.get("delivery_result", {}).get("ok") else {"ok": False}

    if atts:
        # Send first attachment (User PDF receipt) WITH the full confirmation summary as caption
        first_att = atts[0]
        first_key = str(first_att.get("path") or first_att.get("name") or "")
        if first_key and first_key in delivered_files and dm_res.get("ok"):
            first_res = {"ok": True, "provider": provider, "filename": first_att.get("name"), "already_sent": True}
        else:
            first_res = send_whatsapp_file(
                phone,
                first_att["path"],
                caption=msg_text or first_att.get("caption", ""),
                filename=first_att.get("name"),
            )
            att_results.append(first_res)
            if first_res.get("ok") and first_key:
                delivered_files.add(first_key)

        if provider == "wasenderapi":
            if first_res.get("ok"):
                dm_res = first_res
            elif first_res.get("status_code") != 429 and not dm_res.get("ok"):
                dm_res = send_whatsapp_dm(phone, msg_text)
            elif not dm_res.get("ok"):
                dm_res = first_res
        elif not dm_res.get("ok"):
            dm_res = send_whatsapp_dm(phone, msg_text)

        for att in atts[1:]:
            att_key = str(att.get("path") or att.get("name") or "")
            if att_key and att_key in delivered_files:
                continue
            f_res = send_whatsapp_file(
                phone,
                att["path"],
                caption=att.get("caption", ""),
                filename=att.get("name"),
            )
            att_results.append(f_res)
            if f_res.get("ok") and att_key:
                delivered_files.add(att_key)
    else:
        if not dm_res.get("ok"):
            dm_res = send_whatsapp_dm(phone, msg_text)

    all_att_ok = all((str(a.get("path") or a.get("name") or "") in delivered_files) for a in atts) if atts else True
    if dm_res.get("ok") and all_att_ok:
        record["status"] = "SENT"
    elif dm_res.get("ok") or any(r.get("ok") for r in att_results):
        record["status"] = "PARTIAL_SENT"
    elif dm_res.get("status_code") == 429:
        record["status"] = "RATE_LIMITED_QUEUED"
    else:
        record["status"] = "WAHA_OFFLINE_QUEUED"

    record["delivered_files"] = sorted(delivered_files)
    record["delivery_result"] = dm_res
    record["attachment_results"] = att_results
    record["last_attempt_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    if record["status"] in ("RATE_LIMITED_QUEUED", "PARTIAL_SENT"):
        ra = _extract_retry_after_seconds(dm_res) or max(
            (_extract_retry_after_seconds(r) for r in att_results if not r.get("ok")),
            default=0,
        )
        if 0 < ra <= 125:
            schedule_outbox_retry(ra + 2.0)
    return record


def send_registration_package_whatsapp(
    ticket: Dict[str, Any],
    *,
    session_id: Optional[str] = None,
    receipt_url: Optional[str] = None,
    reg_number: Optional[str] = None,
    async_send: bool = True,
) -> Dict[str, Any]:
    """
    Dispatch registration summary, bill amount, receipt QR link, generated receipt PDF,
    and uploaded patient documents to the patient's WhatsApp via WAHA + outbox queue.
    """
    phone = str(ticket.get("patient_phone") or "").strip()
    chat_id = to_waha_chat_id(phone)
    docs = get_session_uploaded_documents(session_id)

    class _TicketView:
        pass

    tv = _TicketView()
    for k, v in ticket.items():
        setattr(tv, k, v)
    if receipt_url:
        setattr(tv, "receipt_pdf_url", receipt_url)

    base_msg = build_ticket_confirmation_message(tv)
    extra_lines: List[str] = []
    if reg_number:
        extra_lines.append(f"Registration Ref: #{reg_number}")
    if receipt_url:
        extra_lines.append(f"Digital Receipt Link: {receipt_url}")
    if docs:
        doc_names = ", ".join(str(d.get("name", "Document")) for d in docs[:6])
        extra_lines.append(f"Patient Documents ({len(docs)}): {doc_names}")

    full_message = base_msg + ("\n\n" + "\n".join(extra_lines) if extra_lines else "")
    attachment_files = _collect_attachment_paths(ticket, docs)

    import uuid as _uuid
    dispatch_record: Dict[str, Any] = {
        "dispatch_id": f"wa_{_uuid.uuid4().hex[:12]}",
        "timestamp": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "session_id": session_id or "",
        "ticket_id": ticket.get("ticket_id", ""),
        "token_number": ticket.get("token_number", ""),
        "reg_number": reg_number or "",
        "phone": phone,
        "chat_id": chat_id or "",
        "documents_count": len(docs),
        "attachments_count": len(attachment_files),
        "attachment_files": attachment_files,
        "documents": docs,
        "receipt_url": receipt_url or "",
        "message": full_message,
        "status": "QUEUED" if chat_id else "NO_VALID_PHONE",
    }

    if tid := str(ticket.get("ticket_id") or "").strip():
        mark_ticket_whatsapp_managed(tid)

    def _run():
        done = _deliver_record(dispatch_record)
        _upsert_outbox_entry(done)
        return {
            **done.get("delivery_result", {}),
            "status": done["status"],
            "queued": True,
            "documents_count": len(docs),
            "attachments_count": len(attachment_files),
            "attachment_results": done.get("attachment_results", []),
            "chat_id": chat_id,
            "manager_folder": "whatsapp_manager",
        }

    if async_send:
        _upsert_outbox_entry(dispatch_record)
        threading.Thread(target=_run, daemon=True).start()
        return {
            "ok": bool(chat_id),
            "queued": True,
            "status": "QUEUED" if chat_id else "NO_VALID_PHONE",
            "chat_id": chat_id,
            "documents_count": len(docs),
            "attachments_count": len(attachment_files),
            "manager_folder": "whatsapp_manager",
        }
    return _run()


def get_whatsapp_manager_outbox(limit: int = 50) -> Dict[str, Any]:
    """Return recent whatsapp_manager dispatches and queue status counts."""
    entries = _read_outbox_entries()
    pending = sum(1 for e in entries if e.get("status") in ("QUEUED", "WAHA_OFFLINE_QUEUED", "PARTIAL_SENT", "RATE_LIMITED_QUEUED"))
    sent = sum(1 for e in entries if e.get("status") == "SENT")
    return {
        "total": len(entries),
        "sent": sent,
        "pending_retry": pending,
        "dispatches": list(reversed(entries[-limit:])),
    }


def flush_queued_whatsapp_dispatches() -> Dict[str, Any]:
    """Retry sending all queued/offline whatsapp_manager records now that WAHA may be online."""
    entries = _read_outbox_entries()
    retried = 0
    sent_now = 0
    still_queued = 0
    updated: List[dict] = []
    for entry in entries:
        if entry.get("status") in ("QUEUED", "WAHA_OFFLINE_QUEUED", "PARTIAL_SENT", "RATE_LIMITED_QUEUED"):
            retried += 1
            entry = _deliver_record(entry)
            if entry["status"] == "SENT":
                sent_now += 1
            else:
                still_queued += 1
        updated.append(entry)
    if retried > 0:
        _write_outbox_entries(updated)
    return {"retried": retried, "sent_now": sent_now, "still_queued": still_queued}
