"""Python backend adapter connecting rekovMD_gradio UI directly to REKOV services."""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import secrets
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

ROOT_DIR = Path(__file__).resolve().parents[1]
REKOV_DIR = ROOT_DIR / "rekov"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(REKOV_DIR) not in sys.path:
    sys.path.insert(0, str(REKOV_DIR))

from fastapi import HTTPException  # noqa: E402

from app.core.config import save_config_key  # noqa: E402
from app.routers import ai, auth, queue, settings  # noqa: E402
from app.schemas.kiosk_schemas import (  # noqa: E402
    AuthLoginRequest,
    CallNextRequest,
    UpdateTicketStatusRequest,
)
from app.services import sync_service  # noqa: E402
from app.services.queue_service import queue_service  # noqa: E402
from rekov.rekovbot import hub_router  # noqa: E402
from rekovMD.doctor import doctor_router  # noqa: E402
from rekovMD.receptionist import receptionist_router  # noqa: E402

from .bento_html import _safe_float, get_initials, render_bento_dashboard_html, render_topbar_html  # noqa: E402

_ACTIVE_DOCTOR_TOKENS: Dict[str, str] = {}
_REVOKED_TOKENS: set[str] = set()
_SESSION_TTL_SECONDS = 86400


def _sign_doctor_token(user_id: str) -> str:
    exp_ts = int(time.time()) + _SESSION_TTL_SECONDS
    nonce = secrets.token_hex(16)
    payload = f"DOCTOR:{user_id}:{exp_ts}:{nonce}"
    sig = hmac.new(auth._get_signing_secret().encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    tok = f"rmd_doc1.{user_id}.{exp_ts}.{nonce}.{sig}"
    _ACTIVE_DOCTOR_TOKENS[tok] = user_id
    return tok


def _verify_signed_doctor_token(token: str, expected_user_id: Optional[str] = None) -> bool:
    parts = token.split(".")
    if len(parts) != 5 or parts[0] != "rmd_doc1":
        return False
    _, uid, exp_str, nonce, provided_sig = parts
    try:
        exp_ts = int(exp_str)
    except ValueError:
        return False
    if exp_ts <= int(time.time()) or not uid or not nonce or len(provided_sig) != 64:
        return False
    if expected_user_id and uid != expected_user_id:
        return False
    payload = f"DOCTOR:{uid}:{exp_ts}:{nonce}"
    expected_sig = hmac.new(auth._get_signing_secret().encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, provided_sig)


def _extract_chatbot_text(content: Any) -> str:
    """Normalize Gradio 6 Chatbot string or multimodal content blocks into plain text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: List[str] = []
        for item in content:
            if isinstance(item, dict):
                txt = item.get("text") or item.get("value") or ""
                if txt:
                    parts.append(str(txt))
            elif item is not None:
                parts.append(str(item))
        return "\n".join(parts)
    if isinstance(content, dict):
        return str(content.get("text") or content.get("value") or "")
    return str(content)


def _model_to_dict(obj: Any) -> Dict[str, Any]:
    if obj is None:
        return {}
    if isinstance(obj, dict):
        return obj
    if hasattr(obj, "model_dump"):
        return obj.model_dump()
    if hasattr(obj, "dict"):
        return obj.dict()
    return dict(getattr(obj, "__dict__", {}))


def sign_in_staff(username: str, password: str) -> Tuple[bool, Dict[str, Any], str]:
    """Authenticate DOCTOR or RECEPTIONIST strictly against PBKDF2-SHA256 backend auth."""
    u = (username or "").strip()
    p = (password or "").strip()
    if not u or not p:
        return False, {}, "Enter both username and password."
    try:
        res = auth.login(AuthLoginRequest(username=u, pin=p))
        role = str(res.role).upper()
        user_id = str(res.user_id)
        tok = _sign_doctor_token(user_id) if role == "DOCTOR" else str(res.token)
        sess = {
            "authenticated": True,
            "role": role,
            "user_id": user_id,
            "user_name": str(res.name),
            "token": tok,
        }
        return True, sess, f"Signed in as {res.name} ({res.role})."
    except HTTPException as exc:
        return False, {}, str(exc.detail or "Invalid staff credentials.")
    except Exception as exc:
        return False, {}, f"Authentication error: {exc}"


def sign_out_staff(session: Dict[str, Any] | None) -> None:
    """Revoke issued Gradio/Backend session token in-memory and persistently."""
    if not isinstance(session, dict):
        return
    tok = str(session.get("token") or "").strip()
    if not tok:
        return
    _REVOKED_TOKENS.add(tok)
    _ACTIVE_DOCTOR_TOKENS.pop(tok, None)
    auth.revoke_token(tok)


def _verify_receptionist_session(session: Dict[str, Any] | None) -> bool:
    if not isinstance(session, dict) or not session.get("authenticated"):
        return False
    if str(session.get("role") or "").upper() != "RECEPTIONIST":
        return False
    tok = str(session.get("token") or "").strip()
    if not tok or tok in _REVOKED_TOKENS or auth.is_token_revoked(tok):
        return False
    return tok in auth._ACTIVE_RECEPTIONIST_TOKENS or auth._verify_signed_receptionist_token(tok)


def _verify_doctor_session(session: Dict[str, Any] | None, target_doctor_id: Optional[str] = None) -> bool:
    if not isinstance(session, dict) or not session.get("authenticated"):
        return False
    if str(session.get("role") or "").upper() != "DOCTOR":
        return False
    uid = str(session.get("user_id") or "").strip()
    if not uid:
        return False
    if target_doctor_id and str(target_doctor_id).strip() != uid:
        return False
    tok = str(session.get("token") or "").strip()
    if not tok or tok in _REVOKED_TOKENS or auth.is_token_revoked(tok):
        return False
    if tok in _ACTIVE_DOCTOR_TOKENS:
        return _ACTIVE_DOCTOR_TOKENS[tok] == uid
    return _verify_signed_doctor_token(tok, expected_user_id=uid)


def verify_any_staff_session(session: Dict[str, Any] | None) -> bool:
    """Verify session belongs to an authenticated Doctor or Receptionist."""
    return _verify_doctor_session(session) or _verify_receptionist_session(session)


def require_doctor_session(session: Dict[str, Any] | None, target_doctor_id: Optional[str] = None) -> Tuple[bool, str]:
    if not _verify_doctor_session(session, target_doctor_id=target_doctor_id):
        return False, "[403] Valid Doctor login required for clinical actions."
    return True, ""


def require_receptionist_session(session: Dict[str, Any] | None) -> Tuple[bool, str]:
    if not _verify_receptionist_session(session):
        return False, "[403] Valid Receptionist login required for operations."
    return True, ""


def get_staff_directory_tables() -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Return read-only Doctor accounts, Receptionist accounts (without password hashes), and Departments."""
    try:
        staff = auth.list_rmd_staff()
    except Exception:
        staff = {"doctors": [], "receptionists": []}
    doc_rows = [
        {
            "Doctor ID": d.get("doctor_id", ""),
            "Name": d.get("name", ""),
            "Department": d.get("department_id", ""),
            "Username": d.get("username", ""),
            "Room": d.get("room_number", "") or "OPD",
            "Active": "Active" if d.get("is_active") else "Inactive",
        }
        for d in staff.get("doctors", [])
    ]
    rec_rows = [
        {
            "Staff ID": r.get("receptionist_id", ""),
            "Name": r.get("name", ""),
            "Desk": r.get("desk_label", "") or "Front Desk",
            "Username": r.get("username", ""),
            "Active": "Active" if r.get("is_active") else "Inactive",
        }
        for r in staff.get("receptionists", [])
    ]
    docs_all = [_model_to_dict(d) for d in queue_service.doctors.values()]
    dept_rows = []
    for dep in queue_service.departments.values():
        d_dict = _model_to_dict(dep)
        assigned = [x for x in docs_all if x.get("department_id") == d_dict.get("id")]
        lead = ", ".join(x.get("name", "") for x in assigned[:2]) or "Unassigned"
        if len(assigned) > 2:
            lead += f" (+{len(assigned) - 2})"
        dept_rows.append(
            {
                "Dept ID": d_dict.get("id", ""),
                "Department": d_dict.get("name", ""),
                "Code": d_dict.get("code", ""),
                "Wait (min)": d_dict.get("wait_time_minutes", 0),
                "Doctors": f"{len(assigned)} ({lead})",
            }
        )
    return (
        pd.DataFrame(doc_rows or [], columns=["Doctor ID", "Name", "Department", "Username", "Room", "Active"]),
        pd.DataFrame(rec_rows or [], columns=["Staff ID", "Name", "Desk", "Username", "Active"]),
        pd.DataFrame(dept_rows or [], columns=["Dept ID", "Department", "Code", "Wait (min)", "Doctors"]),
    )


def _merged_doctors() -> Dict[str, Dict[str, Any]]:
    """Return live doctor profiles overlaid with active rmd_doctor roster display names."""
    docs = {_model_to_dict(d).get("id"): _model_to_dict(d) for d in queue_service.doctors.values()}
    try:
        staff_docs = auth.list_rmd_staff().get("doctors", [])
    except Exception:
        staff_docs = []
    for item in staff_docs:
        did = str(item.get("doctor_id") or "").strip()
        if did in docs and item.get("is_active", True):
            if item.get("name"):
                docs[did]["name"] = str(item["name"]).strip()
            if item.get("room_number"):
                docs[did]["room_number"] = str(item["room_number"]).strip()
    return docs


def list_doctor_choices() -> List[Tuple[str, str]]:
    """Return dropdown choices (label, doctor_id)."""
    docs = list(_merged_doctors().values())
    return [(f"{d.get('name', d.get('id'))} ({d.get('room_number') or 'OPD'})", str(d.get("id"))) for d in docs]


def get_doctor_workspace(doctor_id: str, show_all: bool = False) -> Dict[str, Any]:
    """Build complete Doctor Desk snapshot from live queue board & sync telemetry."""
    docs = _merged_doctors()
    doc = docs.get(doctor_id) or next(iter(docs.values()), {"id": doctor_id or "doc_5", "name": "Doctor Desk", "is_available": True, "room_number": "Room 102"})
    active_doc_id = str(doc.get("id") or doctor_id or "doc_5")

    try:
        sync_status = sync_service.get_sync_status()
    except Exception:
        sync_status = {"supabase_connected": False, "offline_backups_count": 0, "total_tickets": 0, "synced_count": 0}

    try:
        board = _model_to_dict(queue.get_queue_board(None if show_all else active_doc_id))
    except Exception:
        board = {}
    pool: List[Dict[str, Any]] = []
    seen = set()
    candidates: List[Any] = []
    if board.get("now_calling"):
        candidates.append(board["now_calling"])
    candidates.extend(board.get("active_calls") or [])
    candidates.extend(board.get("recently_called") or [])
    candidates.extend(board.get("waiting_queue") or [])
    candidates.extend(board.get("skipped_no_shows") or [])

    for item in candidates:
        td = _model_to_dict(item)
        tid = str(td.get("ticket_id") or "")
        if tid and tid not in seen:
            seen.add(tid)
            pool.append(td)

    waiting = [_model_to_dict(w) for w in (board.get("waiting_queue") or [])]
    if not show_all:
        waiting = [t for t in waiting if str(t.get("doctor_id") or "") == active_doc_id or str(doc.get("name") or "").lower() in str(t.get("doctor_name") or "").lower()]
        pool = [t for t in pool if str(t.get("doctor_id") or "") == active_doc_id or str(doc.get("name") or "").lower() in str(t.get("doctor_name") or "").lower()]

    is_present = bool(doc.get("is_available", True))
    now_calling = _model_to_dict(board.get("now_calling")) if board.get("now_calling") else None
    active_ticket = now_calling or (pool[0] if pool else None)

    queue_rows = [
        {
            "Ticket ID": t.get("ticket_id", ""),
            "Token": t.get("token_number", ""),
            "Patient": t.get("patient_name", ""),
            "Status": t.get("status", ""),
            "Priority": t.get("priority_level", ""),
            "Doctor": t.get("doctor_name", ""),
            "Room": t.get("room_number", ""),
            "Fee": _safe_float(t.get("total_fee")),
            "Est. Call": t.get("estimated_call_time", "") or "—",
        }
        for t in (pool if show_all else waiting or pool)
    ]
    queue_df = pd.DataFrame(
        queue_rows,
        columns=["Ticket ID", "Token", "Patient", "Status", "Priority", "Doctor", "Room", "Fee", "Est. Call"],
    )

    quick_avatars = [
        {"initials": get_initials(str(t.get("patient_name") or "PT")), "label": str(t.get("token_number") or "")}
        for t in (waiting or pool)[:6]
    ]
    doc_sync = {
        **sync_status,
        "total_tickets": len(pool),
        "synced_count": sum(1 for t in pool if t.get("synced")),
    }
    bento_html = render_bento_dashboard_html(
        role="Doctor",
        holder_name=str(doc.get("name") or "Doctor Desk"),
        holder_id=active_doc_id,
        status_tag="PRESENT" if is_present else "ABSENT",
        meta_right=str(doc.get("room_number") or "OPD"),
        tickets=pool,
        sync_status=doc_sync,
        headline_left_title="Hospital Queue Analytics" if show_all else "Clinical Lane Analytics",
        left_kpi_title="Waiting Queue",
        left_kpi_val=f"{len(waiting)} waiting",
        quick_avatars=quick_avatars,
        recent_rows=pool[:5],
    )
    topbar_html = render_topbar_html(
        "Doctor",
        str(doc.get("name") or "Doctor Desk"),
        f"{doc.get('room_number') or 'OPD'} · {'Active Duty' if is_present else 'DOCTOR ABSENT — LOCKED'}",
        doc_sync,
    )
    ticket_choices = [(f"{t.get('token_number')} — {t.get('patient_name')} ({t.get('status')})", str(t.get("ticket_id"))) for t in pool]
    return {
        "doctor": doc,
        "doctor_id": active_doc_id,
        "is_present": is_present,
        "topbar_html": topbar_html,
        "bento_html": bento_html,
        "queue_df": queue_df,
        "active_ticket": active_ticket,
        "pool": pool,
        "ticket_choices": ticket_choices,
    }


def format_dossier_markdown(ticket: Dict[str, Any] | None) -> str:
    """Format selected patient dossier cleanly into Markdown."""
    if not ticket:
        return "### No patient selected\nNo patients waiting or in consultation right now."
    docs = ticket.get("attached_docs") or []
    tid = str(ticket.get("ticket_id") or "")
    pdf_link = f"/api/v1/queue/ticket/{tid}/pdf" if tid else "#"
    lines = [
        f"### {ticket.get('patient_name', 'Patient')} (`{ticket.get('token_number', '')}`)",
        f"- **Status:** `{ticket.get('status', 'WAITING')}` · **Priority:** `{ticket.get('priority_level', 'STANDARD')}`",
        f"- **Age / Gender:** {ticket.get('patient_age') or '—'} / {ticket.get('patient_gender') or '—'} · **Phone:** `{ticket.get('patient_phone') or '—'}`",
        f"- **Department / Room:** {ticket.get('department_name') or 'General'} · {ticket.get('room_number') or 'OPD'}",
        f"- **Total Fee:** ₹{_safe_float(ticket.get('total_fee')):.2f} · **Est. Call:** {ticket.get('estimated_call_time') or '—'}",
        f"- **Receipt PDF:** [Download Ticket PDF]({pdf_link})",
    ]
    for label, key in (
        ("Notes", "extra_notes"),
        ("Diagnosis", "diagnosis"),
        ("Rx", "prescription"),
        ("Advice", "doctor_notes"),
    ):
        val = str(ticket.get(key) or "").strip()
        if val:
            lines.append(f"- **{label}:** {val}")
    if docs:
        doc_names = ", ".join(str(d.get("name") or "file") for d in docs if isinstance(d, dict))
        lines.append(f"- **Attached Documents ({len(docs)}):** {doc_names}")
    return "\n".join(lines)


def toggle_doctor_presence_state(doctor_id: str, is_present: bool) -> Tuple[bool, bool, str]:
    """Toggle PRESENT/ABSENT state via doctor_router."""
    try:
        updated = _model_to_dict(
            doctor_router.update_doctor_presence(
                doctor_id,
                doctor_router.PresenceUpdateRequest(is_present=bool(is_present)),
            )
        )
        now_present = bool(updated.get("is_available", is_present))
        banner = (
            "Doctor marked **PRESENT** — consultation controls unlocked."
            if now_present
            else "**[STATUS: DOCTOR ABSENT]** Consultation controls, QR Scanner, and Ask Assistant are locked."
        )
        return True, now_present, banner
    except Exception as exc:
        return False, is_present, f"Presence update failed: {exc}"


def doctor_call_next(doctor_id: str, show_all: bool = False) -> Tuple[Optional[str], str]:
    """Call next waiting patient for doctor."""
    docs = {_model_to_dict(d).get("id"): _model_to_dict(d) for d in queue_service.doctors.values()}
    doc = docs.get(doctor_id) or {}
    if not bool(doc.get("is_available", True)):
        return None, "[STATUS: DOCTOR ABSENT] Mark Doctor PRESENT to call next patient."
    try:
        board = _model_to_dict(queue.get_queue_board(None if show_all else doctor_id))
    except Exception:
        board = {}
    waiting = [_model_to_dict(w) for w in (board.get("waiting_queue") or [])]
    own = next((t for t in waiting if str(t.get("doctor_id") or "") == doctor_id), None)
    raw_first_doc = str(waiting[0].get("doctor_id") or "").strip() if (show_all and waiting) else ""
    target_doc = doctor_id if own else (raw_first_doc or doctor_id)
    room = str(doc.get("room_number") or "Room 102")
    try:
        called = queue.call_next_patient(CallNextRequest(doctor_id=target_doc, room_number=room))
    except Exception as exc:
        return None, f"Call next failed: {exc}"
    if not called:
        return None, "No waiting patient found for next call."
    cd = _model_to_dict(called)
    return str(cd.get("ticket_id")), f"Calling {cd.get('token_number')} — {cd.get('patient_name')}"


def doctor_set_ticket_status(doctor_id: str, ticket_id: str, new_status: str) -> str:
    """Update consultation status only while doctor is PRESENT."""
    docs = {_model_to_dict(d).get("id"): _model_to_dict(d) for d in queue_service.doctors.values()}
    doc = docs.get(doctor_id) or {}
    if not bool(doc.get("is_available", True)):
        return "[STATUS: DOCTOR ABSENT] Consultation controls are locked."
    if not ticket_id:
        return "Select a patient ticket first."
    try:
        updated = _model_to_dict(queue.update_ticket_status(UpdateTicketStatusRequest(ticket_id=ticket_id, new_status=new_status)))
        return f"Updated {updated.get('token_number')} -> `{updated.get('status')}`"
    except Exception as exc:
        return f"Status update failed: {exc}"


def doctor_scan_qr(qr_text: str, img_input: Any, doctor_id: str, doctor_name: str) -> Tuple[str, str, float, str, str, str]:
    """Decode uploaded/webcam QR image or raw QR/token payload and verify via doctor_router."""
    docs = {_model_to_dict(d).get("id"): _model_to_dict(d) for d in queue_service.doctors.values()}
    if not bool((docs.get(doctor_id) or {}).get("is_available", True)):
        return "", "[STATUS: DOCTOR ABSENT] QR Scanner is locked while ABSENT.", 0.0, "", "", ""

    payload = (qr_text or "").strip()
    if img_input is not None:
        try:
            buf = io.BytesIO()
            if hasattr(img_input, "save"):
                img_input.save(buf, format="PNG")
            else:
                from PIL import Image

                Image.fromarray(img_input).save(buf, format="PNG")
            decoded = doctor_router._decode_qr_from_image_bytes(buf.getvalue())
            if decoded:
                payload = decoded
        except HTTPException as exc:
            if not payload:
                return "", f"[QR ERR] {exc.detail}", 0.0, "", "", ""
        except Exception as exc:
            if not payload:
                return "", f"[QR ERR] Could not process QR image: {exc}", 0.0, "", "", ""

    if not payload:
        return "", "Upload/capture a receipt QR image or paste a QR URL / Token Number.", 0.0, "", "", ""

    try:
        res = doctor_router.scan_doctor_receipt(
            doctor_router.ScanReceiptRequest(
                qr_data=payload,
                doctor_id=doctor_id,
                doctor_name=doctor_name,
            )
        )
        t = _model_to_dict(res.get("ticket"))
        msg = (
            f"**Verified Ticket `{t.get('token_number')}`** (`{t.get('ticket_id')}`)\n\n"
            f"- Patient: **{t.get('patient_name')}**\n"
            f"- Status: `{t.get('status')}` · Fee: ₹{_safe_float(t.get('total_fee')):.2f}"
        )
        return (
            str(t.get("ticket_id") or ""),
            msg,
            _safe_float(t.get("base_fee") or t.get("total_fee")),
            str(t.get("diagnosis") or ""),
            str(t.get("prescription") or ""),
            str(t.get("doctor_notes") or ""),
        )
    except HTTPException as exc:
        return "", f"[ERR] {exc.detail}", 0.0, "", "", ""
    except Exception as exc:
        return "", f"[ERR] Failed to scan receipt: {exc}", 0.0, "", "", ""


def doctor_upgrade_receipt_action(
    ticket_id: str,
    doctor_id: str,
    doctor_name: str,
    diagnosis: str,
    prescription: str,
    doctor_notes: str,
    base_fee: float,
    extras_text: str,
    mark_status: str,
) -> str:
    """Save upgraded consultation receipt and return downloadable PDF status."""
    docs = {_model_to_dict(d).get("id"): _model_to_dict(d) for d in queue_service.doctors.values()}
    if not bool((docs.get(doctor_id) or {}).get("is_available", True)):
        return "[STATUS: DOCTOR ABSENT] Receipt generation locked while ABSENT."
    if not (ticket_id or "").strip():
        return "Verify or enter a Ticket ID first."
    extra_items = []
    skipped_lines: List[str] = []
    for raw_line in (extras_text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if ":" not in line:
            skipped_lines.append(line)
            continue
        label, amt_raw = line.split(":", 1)
        try:
            amt = float(amt_raw.strip())
        except ValueError:
            skipped_lines.append(line)
            continue
        if label.strip():
            extra_items.append({"label": label.strip(), "amount": amt})
        else:
            skipped_lines.append(line)
    try:
        res = doctor_router.upgrade_doctor_receipt(
            doctor_router.UpgradeReceiptRequest(
                ticket_id=ticket_id.strip(),
                diagnosis=diagnosis,
                prescription=prescription,
                doctor_notes=doctor_notes,
                extra_items=extra_items,
                base_fee=_safe_float(base_fee),
                doctor_id=doctor_id,
                doctor_name=doctor_name,
                mark_status=mark_status or "IN_CONSULTATION",
            )
        )
        warn = f" (Skipped invalid extra lines: `{', '.join(skipped_lines)}`)" if skipped_lines else ""
        return f"**{res.get('message', 'Upgraded receipt saved')}** — PDF ready at `{res.get('pdf_url', '')}`{warn}"
    except HTTPException as exc:
        return f"[ERR] {exc.detail}"
    except Exception as exc:
        return f"[ERR] Failed to generate receipt: {exc}"


def doctor_ask_assistant_chat(
    doctor_id: str,
    doctor_name: str,
    ticket_id: str,
    user_msg: str,
    history: List[Dict[str, Any]] | None,
    mode: str = "chat",
) -> Tuple[List[Dict[str, Any]], str]:
    """Run Doctor Ask Assistant via shared AI Clinical Copilot engine."""
    hist = list(history or [])
    docs = {_model_to_dict(d).get("id"): _model_to_dict(d) for d in queue_service.doctors.values()}
    if not bool((docs.get(doctor_id) or {}).get("is_available", True)):
        hist.append({"role": "assistant", "content": "[STATUS: DOCTOR ABSENT] Ask Assistant is locked while ABSENT."})
        return hist, "assistant:locked"

    msg_clean = _extract_chatbot_text(user_msg).strip()
    if mode == "chat" and not msg_clean:
        return hist, "assistant:ready"

    api_history = [
        ai.DoctorCopilotMessage(role=str(m["role"]), content=_extract_chatbot_text(m.get("content")))
        for m in hist
        if m.get("role") in ("user", "assistant") and _extract_chatbot_text(m.get("content")).strip()
    ]
    req = ai.DoctorCopilotChatRequest(
        ticket_id=ticket_id or None,
        doctor_id=doctor_id,
        doctor_name=doctor_name,
        message=msg_clean or None,
        mode="brief" if mode == "brief" else "chat",
        history=api_history[-8:],
    )
    try:
        res = ai._run_doctor_copilot_sync(req)
        reply = res.reply
        backend = f"backend:{res.backend}"
    except HTTPException as exc:
        reply = f"[ERR] {exc.detail}"
        backend = "assistant:error"
    except Exception as exc:
        reply = f"[ERR] Assistant unavailable: {exc}"
        backend = "assistant:error"

    if mode == "chat":
        hist.append({"role": "user", "content": msg_clean})
    hist.append({"role": "assistant", "content": reply})
    return hist, backend


def doctor_upload_and_analyze_action(
    doctor_id: str,
    ticket_id: str,
    file_path: str | None,
    doc_type: str,
    history: List[Dict[str, Any]] | None,
) -> Tuple[List[Dict[str, Any]], str]:
    """Attach uploaded medical document to ticket and run clinical OCR/AI analysis."""
    hist = list(history or [])
    docs = {_model_to_dict(d).get("id"): _model_to_dict(d) for d in queue_service.doctors.values()}
    if not bool((docs.get(doctor_id) or {}).get("is_available", True)):
        hist.append({"role": "assistant", "content": "[STATUS: DOCTOR ABSENT] Upload analysis locked while ABSENT."})
        return hist, "assistant:locked"
    if not ticket_id or not file_path:
        return hist, "Select a ticket and file first."
    p = Path(file_path)
    if not p.is_file():
        return hist, "Uploaded file not found on disk."
    try:
        res = ai._attach_doc_to_ticket_and_analyze_sync(
            ticket_id=ticket_id,
            filename=p.name,
            raw_bytes=p.read_bytes(),
            doctor_id=doctor_id,
            doc_type=doc_type or "lab_report",
        )
        reply = res.reply
        backend = f"backend:{res.backend}"
    except HTTPException as exc:
        reply = f"[ERR] {exc.detail}"
        backend = "assistant:error"
    except (OSError, Exception) as exc:
        reply = f"[ERR] File analysis failed: {exc}"
        backend = "assistant:error"
    hist.append({"role": "user", "content": f"Uploaded `{p.name}` ({doc_type or 'lab_report'})"})
    hist.append({"role": "assistant", "content": reply})
    return hist, backend


def get_receptionist_workspace(
    search_query: str = "",
    queue_scope: str = "all",
    doctor_filter: str = "ALL",
    status_filter: str = "ALL",
    staff_name: str = "Receptionist Desk",
) -> Dict[str, Any]:
    """Build Receptionist Bento dashboard + filtered queue table."""
    try:
        sync_status = sync_service.get_sync_status()
    except Exception:
        sync_status = {"supabase_connected": False, "offline_backups_count": 0, "total_tickets": 0, "synced_count": 0}

    q = (search_query or "").strip()
    try:
        if q:
            rows_raw = [_model_to_dict(t) for t in receptionist_router.search_tickets(q)]
        elif queue_scope == "live":
            rows_raw = [_model_to_dict(t) for t in receptionist_router.get_live_tickets()]
        else:
            rows_raw, _src = receptionist_router._load_all_tickets_resilient()
    except Exception:
        rows_raw = []

    filtered = []
    for t in rows_raw:
        if doctor_filter and doctor_filter != "ALL" and str(t.get("doctor_id") or "") != doctor_filter:
            continue
        if status_filter and status_filter != "ALL" and str(t.get("status") or "").upper() != status_filter.upper():
            continue
        filtered.append(t)

    df_rows = [
        {
            "Ticket ID": str(t.get("ticket_id") or ""),
            "Token": str(t.get("token_number") or ""),
            "Patient": str(t.get("patient_name") or ""),
            "Phone": str(t.get("patient_phone") or ""),
            "Department": str(t.get("department_name") or ""),
            "Doctor": str(t.get("doctor_name") or ""),
            "Status": str(t.get("status") or ""),
            "Fee": _safe_float(t.get("total_fee")),
        }
        for t in filtered
    ]
    queue_df = pd.DataFrame(
        df_rows,
        columns=["Ticket ID", "Token", "Patient", "Phone", "Department", "Doctor", "Status", "Fee"],
    )

    docs = [_model_to_dict(d) for d in queue_service.doctors.values()]
    quick_avatars = [
        {"initials": get_initials(str(d.get("name") or "DR")), "label": str(d.get("name") or "").replace("Dr.", "").strip().split()[0]}
        for d in docs[:6]
    ]
    bento_html = render_bento_dashboard_html(
        role="Receptionist",
        holder_name=staff_name or "Receptionist Desk",
        holder_id="REKOVMD-REC-01",
        status_tag="CLOUD LIVE" if sync_status.get("supabase_connected") else "PURE-CSV",
        meta_right="Autosave Ready",
        tickets=filtered,
        sync_status=sync_status,
        headline_left_title="Hospital Registration Analytics",
        left_kpi_title="Local CSV Backups",
        left_kpi_val=f"{int(sync_status.get('offline_backups_count') or 0)} tables",
        quick_avatars=quick_avatars,
        recent_rows=filtered[:5],
    )
    topbar_html = render_topbar_html(
        "Receptionist",
        "Receptionist Control Desk",
        f"{staff_name} · Pure-CSV + Cloud Sync",
        sync_status,
    )
    ticket_choices = [(f"{t.get('token_number')} — {t.get('patient_name')} ({t.get('status')})", str(t.get("ticket_id"))) for t in filtered[:100]]
    return {
        "topbar_html": topbar_html,
        "bento_html": bento_html,
        "queue_df": queue_df,
        "sync_status": sync_status,
        "ticket_choices": ticket_choices,
    }


def get_ticket_edit_fields(ticket_id: str) -> Tuple[str, str, str, str, str, str]:
    """Return clean editable patient fields (ticket_id, name, phone, age, gender, notes) without None strings."""
    clean_tid = str(ticket_id or "").strip()
    if not clean_tid:
        return "", "", "", "", "", ""
    try:
        rows_raw, _ = receptionist_router._load_all_tickets_resilient()
        row = next((t for t in rows_raw if str(t.get("ticket_id") or "") == clean_tid), None)
    except Exception:
        row = None
    if not row:
        return clean_tid, "", "", "", "", ""
    age_val = row.get("patient_age")
    return (
        clean_tid,
        str(row.get("patient_name") or ""),
        str(row.get("patient_phone") or ""),
        "" if age_val is None else str(age_val),
        str(row.get("patient_gender") or ""),
        str(row.get("extra_notes") or ""),
    )


def trigger_sync_and_backup() -> str:
    """Execute full sync + offline CSV backup cycle."""
    try:
        res = sync_service.run_sync_cycle()
        return (
            f"Synced **{res.get('synced_in_run', 0)}** tickets "
            f"({res.get('pulled_from_supabase', 0)} pulled). "
            f"**{res.get('total_offline_backups', 0)}** offline CSV backup tables verified."
        )
    except Exception as exc:
        return f"[ERR] Sync & backup failed: {exc}"


def receptionist_update_status(ticket_id: str, new_status: str) -> str:
    if not ticket_id:
        return "Select a Ticket ID first."
    try:
        res = _model_to_dict(
            receptionist_router.resolve_ticket(ticket_id, receptionist_router.TicketStatusUpdate(status=new_status))
        )
        return f"Updated `{res.get('token_number')}` status -> `{res.get('status')}`"
    except HTTPException as exc:
        return f"[ERR] {exc.detail}"
    except Exception as exc:
        return f"[ERR] Status update failed: {exc}"


def receptionist_edit_patient(ticket_id: str, name: str, phone: str, age_raw: str, gender: str, notes: str) -> str:
    if not ticket_id:
        return "Select a Ticket ID to edit."
    age_clean = (age_raw or "").strip()
    age_val = int(age_clean) if age_clean.isdigit() else None
    phone_clean = (phone or "").strip()
    if phone_clean.lower() == "none":
        phone_clean = ""
    try:
        res = _model_to_dict(
            receptionist_router.update_patient_details(
                ticket_id,
                receptionist_router.PatientUpdateRequest(
                    patient_name=(name or "").strip() or None,
                    patient_phone=phone_clean or None,
                    patient_age=age_val,
                    patient_gender=(gender or "").strip() or None,
                    extra_notes=(notes or "").strip() or None,
                ),
            )
        )
        return f"Saved details for **{res.get('patient_name')}** (`{res.get('token_number')}`)"
    except Exception as exc:
        return f"[ERR] {exc}"


def receptionist_ask_assistant_chat(query: Any, history: List[Dict[str, Any]] | None, use_qwen: bool = True) -> Tuple[List[Dict[str, Any]], pd.DataFrame]:
    """Query live Receptionist DB Assistant + Schema Inspector."""
    hist = list(history or [])
    q = _extract_chatbot_text(query).strip()
    if q:
        try:
            res = receptionist_router.receptionist_ai_helper(
                receptionist_router.ReceptionistAiQueryRequest(query=q, use_qwen=bool(use_qwen))
            )
            reply = res.get("answer") or res.get("reply") or json.dumps(res, indent=2, default=str)
        except Exception as exc:
            reply = f"[ERR] Assistant query failed: {exc}"
        hist.append({"role": "user", "content": q})
        hist.append({"role": "assistant", "content": str(reply)})

    try:
        sync_status = sync_service.get_sync_status()
    except Exception:
        sync_status = {"backup_tables": []}
    tbl_rows = [
        {"Backup Table": t.get("name", ""), "Rows": int(t.get("rows") or 0), "Bytes": int(t.get("size_bytes") or 0)}
        for t in (sync_status.get("backup_tables") or [])
    ]
    return hist, pd.DataFrame(tbl_rows, columns=["Backup Table", "Rows", "Bytes"])


def get_rdb_csv_filenames() -> List[str]:
    try:
        ov = receptionist_router.get_rdb_overview()
        items = ov.get("tables") or ov.get("csv_files") or []
        return [str(f.get("filename")) for f in items if f.get("filename")]
    except Exception:
        return []


def load_rdb_csv_dataframe(filename: str) -> pd.DataFrame:
    if not filename:
        return pd.DataFrame()
    try:
        res = receptionist_router.get_rdb_csv_table(filename=filename)
        headers = res.get("headers") or []
        rows = res.get("rows") or []
        return pd.DataFrame(rows, columns=headers)
    except Exception:
        return pd.DataFrame()


def save_rdb_csv_dataframe(filename: str, df: pd.DataFrame) -> str:
    if not filename or df is None:
        return "[ERR] Select a CSV file first."
    headers = [str(c) for c in df.columns]
    rows = [
        ["" if (cell is None or pd.isna(cell)) else str(cell) for cell in row]
        for row in df.values.tolist()
    ]
    try:
        res = receptionist_router.save_rdb_csv_table(
            receptionist_router.RdbTableSaveRequest(filename=filename, headers=headers, rows=rows)
        )
        return f"Saved `{filename}` ({res.get('rows_saved', len(rows))} rows persisted)."
    except HTTPException as exc:
        return f"[ERR] {exc.detail}"
    except Exception as exc:
        return f"[ERR] Save failed: {exc}"


def add_rdb_doctor_action(
    name: str,
    dept_id: str,
    specialty: str,
    room: str,
    fee: float,
    experience_years: int = 5,
) -> str:
    try:
        doc = _model_to_dict(
            receptionist_router.add_doctor(
                receptionist_router.DoctorCreateRequest(
                    name=(name or "").strip(),
                    department_id=(dept_id or "").strip() or "dep_gen",
                    specialty=(specialty or "").strip() or "General Medicine",
                    room_number=(room or "").strip() or "Room 109",
                    consultation_fee=_safe_float(fee) or 500.0,
                    experience_years=max(0, int(experience_years or 5)),
                )
            )
        )
        return f"Created doctor **{doc.get('name')}** (`{doc.get('id')}`)"
    except HTTPException as exc:
        return f"[ERR] {exc.detail}"
    except Exception as exc:
        return f"[ERR] {exc}"


def get_masked_vault_rows(session: Dict[str, Any] | None = None, require_auth: bool = False) -> List[List[str]]:
    """Return API Vault rows with ALL secrets masked (`(hidden)` / `(unset)`)."""
    if require_auth and not _verify_receptionist_session(session):
        return []
    rows: List[List[str]] = []
    for ui_id, cfg_key, label, group, is_secret in settings._VAULT_KEY_DEFS:
        raw_val = settings._read_vault_value(cfg_key)
        configured = settings._is_real_configured(raw_val)
        display_val = ("(hidden)" if configured else "(unset)") if is_secret else str(raw_val or "")
        rows.append([ui_id, label, group, display_val, "Configured" if configured else "Unset"])
    return rows


def save_vault_key_action(session: Dict[str, Any] | None, ui_id: str, new_value: str) -> Tuple[str, pd.DataFrame]:
    """Verify signed receptionist session and persist API Vault key with service reloads."""
    if not _verify_receptionist_session(session):
        return "[403] Valid Receptionist login required to modify API Vault.", pd.DataFrame(
            columns=["Key ID", "Label", "Group", "Value", "Status"]
        )
    meta = next(((c_key, is_sec) for u, c_key, _, _, is_sec in settings._VAULT_KEY_DEFS if u == ui_id), None)
    if not meta:
        return "[ERR] Unknown Vault key ID.", pd.DataFrame(
            get_masked_vault_rows(session, require_auth=True), columns=["Key ID", "Label", "Group", "Value", "Status"]
        )
    cfg_key, is_secret = meta
    val_clean = (new_value or "").strip()
    if is_secret and ui_id != "hf_token" and not val_clean:
        return "Skipped blank secret draft so existing key remains intact.", pd.DataFrame(
            get_masked_vault_rows(session, require_auth=True), columns=["Key ID", "Label", "Group", "Value", "Status"]
        )
    save_config_key(cfg_key, val_clean.lower() in ("true", "1", "yes", "on") if cfg_key == "WAHA_ENABLED" else val_clean)

    if cfg_key in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_KEY"):
        try:
            sync_service.reload_cloud_client()
        except Exception:
            pass
    if cfg_key in ("hf_token", "ai_mode", "OPENAI_API_KEY", "OPENAI_MODEL", "GROQ_API_KEY", "GROQ_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OLLAMA_URL", "OLLAMA_MODEL"):
        try:
            from app.services.ai_voice import llm_brain

            llm_brain._provider_cooldowns.clear()
        except Exception:
            pass
    if cfg_key in ("ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID"):
        try:
            from app.services.ai_voice import elevenlabs_service

            elevenlabs_service._elevenlabs_cooldown_until = 0.0
        except Exception:
            pass

    msg = f"Saved `{cfg_key}` to persistent config."
    if ui_id == "hf_token" and val_clean:
        try:
            v = settings._verify_hf_token_direct(val_clean)
            msg += f" Hugging Face check: `{v.get('status')}` ({v.get('detail')})."
        except Exception as exc:
            msg += f" Hugging Face verify warning: {exc}"
    return msg, pd.DataFrame(get_masked_vault_rows(session, require_auth=True), columns=["Key ID", "Label", "Group", "Value", "Status"])


def trigger_sync_and_backup_for_session(session: Dict[str, Any] | None) -> str:
    if not verify_any_staff_session(session):
        return "[403] Valid staff login required to sync CSV engine."
    return trigger_sync_and_backup()


def get_bot_registrations_df(platform: str = "all") -> pd.DataFrame:
    try:
        res = hub_router.list_bot_registrations(platform=None if platform == "all" else platform, limit=100)
        items = res.get("items") or []
    except Exception:
        items = []
    rows = [
        {
            "Platform": i.get("platform", ""),
            "Chat ID": i.get("chat_id", ""),
            "Patient": i.get("patient_name", ""),
            "Phone": i.get("patient_phone", ""),
            "Stage": i.get("stage", ""),
            "Token": i.get("token_number", ""),
            "Ticket ID": i.get("ticket_id", ""),
            "PDF Sent": "Yes" if i.get("pdf_sent") else "No",
        }
        for i in items
    ]
    return pd.DataFrame(rows, columns=["Platform", "Chat ID", "Patient", "Phone", "Stage", "Token", "Ticket ID", "PDF Sent"])


def bot_resend_pdf_action(platform: str, chat_id: str, ticket_id: str) -> str:
    if not platform or not chat_id:
        return "Select a bot registration row or enter platform & chat ID."
    try:
        res = hub_router.resend_bot_registration_pdf(platform=platform.strip(), chat_id=chat_id.strip(), ticket_id=ticket_id.strip() or None)
        return f"Resent PDF status: `{json.dumps(res, default=str)[:220]}`"
    except Exception as exc:
        return f"[ERR] Resend failed: {exc}"


def bot_reset_action(platform: str, chat_id: str) -> Tuple[str, pd.DataFrame]:
    if not platform or not chat_id:
        return "Enter platform and chat ID.", get_bot_registrations_df()
    try:
        hub_router.reset_bot_registration(platform=platform.strip(), chat_id=chat_id.strip())
        return f"Reset session `{platform}:{chat_id}`.", get_bot_registrations_df()
    except Exception as exc:
        return f"[ERR] Reset failed: {exc}", get_bot_registrations_df()


def export_shift_report_action() -> Tuple[str, pd.DataFrame, List[str]]:
    try:
        res = receptionist_router.export_shift_report()
        df, paths = list_receptionist_files_df()
        return f"Exported shift report `{res.get('csv_file', '')}`.", df, paths
    except Exception as exc:
        df, paths = list_receptionist_files_df()
        return f"[ERR] Export failed: {exc}", df, paths


def get_timetables_df() -> pd.DataFrame:
    docs = [_model_to_dict(d) for d in queue_service.doctors.values()]
    rows = [
        {
            "Doctor ID": d.get("id", ""),
            "Name": d.get("name", ""),
            "Room": d.get("room_number", ""),
            "Shift Schedule": d.get("shift_schedule", ""),
            "Status": "PRESENT" if d.get("is_available") else "ABSENT",
        }
        for d in docs
    ]
    return pd.DataFrame(rows, columns=["Doctor ID", "Name", "Room", "Shift Schedule", "Status"])


def save_doctor_timetable_action(doctor_id: str, shift_schedule: str) -> Tuple[str, pd.DataFrame]:
    if not doctor_id:
        return "Select a doctor first.", get_timetables_df()
    try:
        doctor_router.update_doctor_schedule(
            doctor_id,
            doctor_router.ScheduleUpdateRequest(shift_schedule=(shift_schedule or "").strip()),
        )
        return f"Updated shift for `{doctor_id}` -> `{(shift_schedule or '').strip()}`", get_timetables_df()
    except HTTPException as exc:
        return f"[ERR] {exc.detail}", get_timetables_df()
    except Exception as exc:
        return f"[ERR] Timetable save failed: {exc}", get_timetables_df()


def list_receptionist_files_df() -> Tuple[pd.DataFrame, List[str]]:
    try:
        res = receptionist_router.list_receptionist_files()
        files = res.get("files") or []
    except Exception:
        files = []
    rows = [
        {
            "Path": f.get("rel_path", ""),
            "Name": f.get("name", ""),
            "Category": f.get("category", ""),
            "Size": f.get("size_formatted", ""),
            "Modified": f.get("modified_at", ""),
        }
        for f in files
    ]
    return (
        pd.DataFrame(rows, columns=["Path", "Name", "Category", "Size", "Modified"]),
        [str(f.get("rel_path")) for f in files if f.get("rel_path")],
    )


def preview_receptionist_file_text(rel_path: str) -> str:
    if not rel_path:
        return "Select a file path to preview."
    try:
        res = receptionist_router.get_file_content(path=rel_path)
        return str(res.get("content") or "")
    except Exception as exc:
        return f"[ERR] Could not preview {rel_path}: {exc}"


def get_audit_logs_df(search: str = "") -> pd.DataFrame:
    try:
        res = receptionist_router.get_receptionist_audit_logs(
            limit=120,
            action=None,
            search=(search or "").strip() or None,
        )
        logs = res.get("logs") or []
    except Exception:
        logs = []
    rows = [
        {
            "Timestamp": l.get("timestamp", ""),
            "Actor": l.get("actor", ""),
            "Action": l.get("action", ""),
            "Entity": l.get("entity", ""),
            "Details": l.get("details", ""),
        }
        for l in logs
    ]
    return pd.DataFrame(rows, columns=["Timestamp", "Actor", "Action", "Entity", "Details"])


def add_audit_note_action(note: str) -> Tuple[str, pd.DataFrame]:
    clean = (note or "").strip()
    if not clean:
        return "Enter a note first.", get_audit_logs_df()
    try:
        receptionist_router.create_receptionist_audit_log(
            receptionist_router.AuditEventRequest(action="RECEPTIONIST_NOTE", details=clean, entity="GRADIO_DESK")
        )
        return "Audit note logged.", get_audit_logs_df()
    except Exception as exc:
        return f"[ERR] Could not log audit note: {exc}", get_audit_logs_df()


def decode_qr_for_receptionist(qr_text: str, img_input: Any) -> str:
    payload = (qr_text or "").strip()
    if img_input is not None:
        try:
            buf = io.BytesIO()
            if hasattr(img_input, "save"):
                img_input.save(buf, format="PNG")
            else:
                from PIL import Image

                Image.fromarray(img_input).save(buf, format="PNG")
            decoded = doctor_router._decode_qr_from_image_bytes(buf.getvalue())
            if decoded:
                payload = decoded
        except HTTPException as exc:
            if not payload:
                return f"[QR ERR] {exc.detail}"
        except Exception as exc:
            if not payload:
                return f"[QR ERR] Could not decode image: {exc}"
    if not payload:
        return "Upload/capture a patient receipt QR image or paste a Ticket ID / Token."
    try:
        summary = ai._run_ai_summary_sync(payload)
        return f"### Scanned Token / Payload: `{payload}`\n\n{summary.summary}"
    except HTTPException as exc:
        return f"[ERR] {exc.detail}"
    except Exception as exc:
        return f"[ERR] Could not inspect `{payload}`: {exc}"


def get_backup_tables_df() -> pd.DataFrame:
    try:
        sync_status = sync_service.get_sync_status()
        rows = [
            {"Table": t.get("name", ""), "Rows": int(t.get("rows") or 0), "Size KB": round(_safe_float(t.get("size_bytes")) / 1024, 1)}
            for t in (sync_status.get("backup_tables") or [])
        ]
    except Exception:
        rows = []
    return pd.DataFrame(rows, columns=["Table", "Rows", "Size KB"])
