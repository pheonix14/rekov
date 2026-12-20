"""
rekovMD/receptionist/receptionist_ai.py
========================================
Resilient AI Helper & Qwen Whole-Database Engine for the Receptionist Control Desk.
Reads Pure-CSV tickets.csv, consolidated CSV backups, receipts.csv, doctors.csv,
departments.csv, combos.csv, non-sensitive receptionists.csv metadata, and
session_events.csv to answer receptionist questions accurately per database records.
"""

from __future__ import annotations

import csv
import glob
import json
import os
import re
import sys
from typing import Dict, List, Optional, Tuple

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
_REKOV_DIR = os.path.join(ROOT_DIR, "rekov")
if ROOT_DIR not in sys.path:
    sys.path.append(ROOT_DIR)
if _REKOV_DIR not in sys.path:
    sys.path.insert(0, _REKOV_DIR)

import requests

from app.core.config import settings
from app.core.database import SessionLocal, TicketModel
from app.services.queue_service import DATA_DIR, queue_service

RECEPTIONIST_DIR = os.path.join(ROOT_DIR, "data", "receptionist")
TICKETS_DIR = os.path.join(RECEPTIONIST_DIR, "tickets")
BACKUP_OFFLINE_DIR = os.path.join(ROOT_DIR, "data", "backup_offline")
RDB_MANAGER_DIR = os.path.join(RECEPTIONIST_DIR, "rdbmanager")


def _strip_emojis(text: str) -> str:
    """Ensure strictly 0 emojis in all receptionist AI output."""
    if not text:
        return ""
    cleaned = []
    for ch in text:
        cp = ord(ch)
        if cp in (0x200D, 0xFE0F):
            continue
        if 0x1F300 <= cp <= 0x1FAFF or 0x2600 <= cp <= 0x27BF:
            continue
        cleaned.append(ch)
    return "".join(cleaned).strip()


def _load_all_tickets_resilient() -> Tuple[List[dict], str]:
    """Collect ALL tickets from primary tickets.csv store, CSV archives/backups, and receipts.csv."""
    from app.services.csv_backup_service import get_backup_dir, get_tickets_archive_csv, read_csv_rows

    by_key: Dict[str, dict] = {}
    source_used = "csv"

    db = SessionLocal()
    try:
        rows = db.query(TicketModel).order_by(TicketModel.id.desc()).all()
        for r in rows:
            schema = queue_service._model_to_schema(r)
            item = schema.dict() if hasattr(schema, "dict") else dict(schema.__dict__)
            item["created_at_iso"] = r.created_at.isoformat() if getattr(r, "created_at", None) else ""
            item["db_id"] = int(getattr(r, "id", 0) or 0)
            key = item.get("ticket_id") or item.get("token_number")
            if key:
                by_key[key] = item
    except Exception:
        source_used = "csv_archive_fallback"
    finally:
        try:
            db.close()
        except Exception:
            pass

    for csv_fp, tag in (
        (str(get_tickets_archive_csv()), "tickets_archive_csv"),
        (str(get_backup_dir() / "tickets_backup.csv"), "tickets_backup_csv"),
    ):
        if os.path.isfile(csv_fp):
            _, csv_rows = read_csv_rows(csv_fp)
            for row in csv_rows:
                key = row.get("ticket_id") or row.get("token_number")
                if key and key not in by_key:
                    by_key[key] = dict(row)
                    if source_used != "csv":
                        source_used = tag

    receipts_csv = os.path.join(DATA_DIR, "receipts.csv")
    if os.path.isfile(receipts_csv):
        try:
            with open(receipts_csv, mode="r", encoding="utf-8", errors="replace") as f:
                for row in csv.DictReader(f):
                    key = row.get("ticket_id") or row.get("token_number")
                    if key and key not in by_key:
                        by_key[key] = {
                            "ticket_id": row.get("ticket_id", key),
                            "token_number": row.get("token_number", key),
                            "patient_name": row.get("patient_name", "Walk-in"),
                            "patient_phone": row.get("patient_phone", ""),
                            "department_id": row.get("department_id", ""),
                            "department_name": row.get("department_name", row.get("department_id", "")),
                            "doctor_name": row.get("doctor_name", ""),
                            "status": row.get("status", "ARCHIVED"),
                            "total_fee": float(row.get("total_fee", 0) or 0),
                            "created_at": row.get("created_at", ""),
                            "synced": str(row.get("synced", "")).lower() in ("1", "true", "yes"),
                        }
            if source_used != "csv" and not by_key:
                source_used = "receipts_csv_fallback"
        except Exception:
            pass

    tickets = list(by_key.values())
    tickets.sort(key=lambda t: (str(t.get("created_at_iso") or t.get("created_at") or ""), int(t.get("db_id") or 0)), reverse=True)
    return tickets, source_used


def _load_doctors_resilient() -> Tuple[List[dict], str]:
    try:
        docs = [d.dict() if hasattr(d, "dict") else dict(d.__dict__) for d in queue_service.doctors.values()]
        if docs:
            return docs, "live_queue_service"
    except Exception:
        pass

    for base in (RDB_MANAGER_DIR, DATA_DIR):
        fp = os.path.join(base, "doctors.csv")
        if os.path.isfile(fp):
            try:
                with open(fp, mode="r", encoding="utf-8", errors="replace") as f:
                    rows = list(csv.DictReader(f))
                out = []
                for r in rows:
                    out.append({
                        "id": r.get("id", ""),
                        "name": r.get("name", ""),
                        "department_id": r.get("department_id", ""),
                        "specialty": r.get("specialty", ""),
                        "room_number": r.get("room_number", ""),
                        "is_available": str(r.get("is_available", "true")).lower() in ("true", "1", "yes"),
                        "consultation_fee": float(r.get("consultation_fee", 0) or 0),
                        "estimated_wait_minutes": int(float(r.get("estimated_wait_minutes", 5) or 5)),
                        "shift_schedule": r.get("shift_schedule", ""),
                    })
                return out, f"csv_fallback:{os.path.basename(base)}"
            except Exception:
                continue
    return [], "empty"


def _load_departments_resilient() -> List[dict]:
    try:
        deps = [d.dict() if hasattr(d, "dict") else dict(d.__dict__) for d in queue_service.departments.values()]
        if deps:
            return deps
    except Exception:
        pass

    for base in (RDB_MANAGER_DIR, DATA_DIR):
        fp = os.path.join(base, "departments.csv")
        if os.path.isfile(fp):
            try:
                with open(fp, mode="r", encoding="utf-8", errors="replace") as f:
                    return list(csv.DictReader(f))
            except Exception:
                continue
    return []


def _load_combos_resilient() -> List[dict]:
    try:
        combos = [c.dict() if hasattr(c, "dict") else dict(c.__dict__) for c in getattr(queue_service, "health_combos", {}).values()]
        if combos:
            return combos
    except Exception:
        pass

    for base in (RDB_MANAGER_DIR, DATA_DIR):
        fp = os.path.join(base, "combos.csv")
        if os.path.isfile(fp):
            try:
                with open(fp, mode="r", encoding="utf-8", errors="replace") as f:
                    return list(csv.DictReader(f))
            except Exception:
                continue
    return []


def _load_extra_db_snapshot() -> dict:
    """Read remaining non-sensitive DB tables and filesystem snapshot counts."""
    staff_names: List[str] = []
    rec_csv = os.path.join(DATA_DIR, "receptionists.csv")
    if os.path.isfile(rec_csv):
        try:
            with open(rec_csv, mode="r", encoding="utf-8", errors="replace") as f:
                for row in csv.DictReader(f):
                    nm = (row.get("name") or row.get("id") or "").strip()
                    if nm:
                        staff_names.append(nm)
        except Exception:
            pass

    session_event_count = 0
    ev_csv = os.path.join(DATA_DIR, "session_events.csv")
    if os.path.isfile(ev_csv):
        try:
            with open(ev_csv, mode="r", encoding="utf-8", errors="replace") as f:
                session_event_count = sum(1 for _ in csv.DictReader(f))
        except Exception:
            pass

    backup_files = len(glob.glob(os.path.join(BACKUP_OFFLINE_DIR, "*.csv"))) if os.path.isdir(BACKUP_OFFLINE_DIR) else 0
    rec_ticket_files = len(glob.glob(os.path.join(TICKETS_DIR, "*.csv"))) if os.path.isdir(TICKETS_DIR) else 0
    reports_dir = os.path.join(RECEPTIONIST_DIR, "reports")
    receipts_dir = os.path.join(RECEPTIONIST_DIR, "receipts")
    report_files = len(os.listdir(reports_dir)) if os.path.isdir(reports_dir) else 0
    receipt_files = len(os.listdir(receipts_dir)) if os.path.isdir(receipts_dir) else 0

    return {
        "receptionists": staff_names,
        "session_event_count": session_event_count,
        "backup_csv_files": backup_files,
        "archived_ticket_csv_files": rec_ticket_files,
        "report_files": report_files,
        "receipt_files": receipt_files,
    }


def _compute_db_metrics(tickets: List[dict], doctors: List[dict], departments: List[dict], combos: List[dict], extra: dict) -> dict:
    status_counts: Dict[str, int] = {}
    dept_counts: Dict[str, int] = {}
    priority_counts: Dict[str, int] = {}
    total_revenue = 0.0
    waiting_revenue = 0.0
    completed_revenue = 0.0
    synced_count = 0
    unsynced_count = 0

    for t in tickets:
        st = str(t.get("status") or "UNKNOWN").upper()
        status_counts[st] = status_counts.get(st, 0) + 1
        dp = str(t.get("department_name") or t.get("department_id") or "Unknown")
        dept_counts[dp] = dept_counts.get(dp, 0) + 1
        pr = str(t.get("priority_level") or t.get("priority") or "STANDARD").upper()
        priority_counts[pr] = priority_counts.get(pr, 0) + 1
        try:
            fee = float(t.get("total_fee") or 0)
        except Exception:
            fee = 0.0
        total_revenue += fee
        if st in ("WAITING", "NOW_CALLING", "IN_CONSULTATION"):
            waiting_revenue += fee
        elif st in ("SUCCESS", "COMPLETED"):
            completed_revenue += fee
        if t.get("synced"):
            synced_count += 1
        else:
            unsynced_count += 1

    avail_docs = sum(1 for d in doctors if d.get("is_available"))
    absent_docs = len(doctors) - avail_docs

    return {
        "total_tickets": len(tickets),
        "status_counts": status_counts,
        "dept_counts": dept_counts,
        "priority_counts": priority_counts,
        "total_revenue": round(total_revenue, 2),
        "waiting_revenue": round(waiting_revenue, 2),
        "completed_revenue": round(completed_revenue, 2),
        "synced_count": synced_count,
        "unsynced_count": unsynced_count,
        "total_doctors": len(doctors),
        "available_doctors": avail_docs,
        "absent_doctors": absent_docs,
        "total_departments": len(departments),
        "total_combos": len(combos),
        **extra,
    }


def _build_full_db_context(
    tickets: List[dict],
    doctors: List[dict],
    departments: List[dict],
    combos: List[dict],
    metrics: dict,
    matched_tickets: List[dict],
    matched_doctors: List[dict],
) -> str:
    """Build a compact, query-prioritized digest covering 100% of DB tables for fast accurate Qwen inference."""
    dept_name_map = {str(d.get("id", "")): str(d.get("name", "")) for d in departments}

    lines = [
        "=== HOSPITAL DB FACTS ===",
        (
            f"Tickets: {metrics['total_tickets']} total | synced={metrics['synced_count']} | unsynced={metrics['unsynced_count']} | "
            f"Revenue: Rs.{metrics['total_revenue']:.0f} total, Rs.{metrics['completed_revenue']:.0f} completed, Rs.{metrics['waiting_revenue']:.0f} active"
        ),
        f"Status: {json.dumps(metrics['status_counts'], ensure_ascii=False)}",
        (
            f"Catalog: {len(departments)} depts, {len(combos)} combos, "
            f"{metrics.get('backup_csv_files', 0)} backup tables, {metrics['session_event_count']} events."
        ),
    ]

    if combos:
        lines.append(
            "Combos: " + ", ".join(
                f"{c.get('title', c.get('name', '?'))}=Rs.{c.get('price', '?')}"
                for c in combos[:4]
            )
        )

    seen_docs = set()
    sel_docs: List[dict] = []
    absent_docs_list = [d for d in doctors if not d.get("is_available")]
    for bucket in (matched_doctors, absent_docs_list, doctors):
        for d in bucket:
            did = str(d.get("id") or d.get("name") or "")
            if did and did not in seen_docs:
                seen_docs.add(did)
                sel_docs.append(d)
                if len(sel_docs) >= 5:
                    break
        if len(sel_docs) >= 5:
            break

    seen_ids = set()
    selected_tickets: List[dict] = []
    for bucket in (matched_tickets, [t for t in tickets if t.get("status") in ("WAITING", "NOW_CALLING", "IN_CONSULTATION")], tickets):
        for t in bucket:
            tid = str(t.get("ticket_id") or t.get("token_number") or "")
            if tid and tid not in seen_ids:
                seen_ids.add(tid)
                selected_tickets.append(t)
                if len(selected_tickets) >= 5:
                    break
        if len(selected_tickets) >= 5:
            break

    lines.append(f"=== REGISTERED PATIENTS / TICKETS ({len(selected_tickets)} shown of {len(tickets)}) ===")
    for t in selected_tickets:
        demo = " ".join(x for x in [str(t.get("patient_age") or ""), str(t.get("patient_gender") or "")] if x).strip()
        demo_txt = f" ({demo})" if demo else ""
        room_txt = t.get("room_number") or "TBD"
        prio_txt = f"{t.get('priority_level', 'STANDARD')} ({t.get('triage_score', 1)}/10)"
        docs_list = t.get("attached_docs") or []
        doc_snippets = []
        for d in docs_list[:4]:
            sm = d.get("scan_meta") or {}
            ex = str(sm.get("ocr_excerpt") or d.get("extracted_text") or "").strip()
            dt = str(sm.get("document_type") or d.get("type") or "Document")
            doc_snippets.append(f"{d.get('name', 'file')} [{dt}]" + (f" OCR='{ex[:120]}'" if ex else ""))
        clinical_parts = []
        if t.get("extra_notes"):
            clinical_parts.append(f"Notes/Complaint: {t.get('extra_notes')}")
        if t.get("diagnosis"):
            clinical_parts.append(f"Diagnosis: {t.get('diagnosis')}")
        if t.get("prescription"):
            clinical_parts.append(f"Prescription: {t.get('prescription')}")
        if t.get("doctor_notes"):
            clinical_parts.append(f"Doctor Notes: {t.get('doctor_notes')}")
        if t.get("combos_selected"):
            clinical_parts.append(f"Tests/Combos: {', '.join(str(c) for c in t.get('combos_selected') or [])}")
        if doc_snippets:
            clinical_parts.append(f"Attached Docs ({len(docs_list)}): {'; '.join(doc_snippets)}")
        lines.append(
            f"- PATIENT Ticket {t.get('token_number', '?')} | Patient: {t.get('patient_name', 'Walk-in')}{demo_txt} | "
            f"{t.get('department_name', t.get('department_id', '?'))} | Attending Doctor: {t.get('doctor_name', '?')} ({room_txt}) | "
            f"{t.get('status', '?')} | {prio_txt} | Rs.{t.get('total_fee', 0)} | Created: {t.get('created_at', '')}"
            + (f"\n  Clinical: {' | '.join(clinical_parts)}" if clinical_parts else "")
        )

    lines.append(f"=== HOSPITAL STAFF DOCTORS ({metrics['available_doctors']} avail, {metrics['absent_doctors']} absent of {len(doctors)}) ===")
    for d in sel_docs:
        d_dept = dept_name_map.get(str(d.get("department_id", "")), str(d.get("department_id", "")))
        lines.append(
            f"- DOCTOR: {d.get('name')} ({d_dept}, {'AVAIL' if d.get('is_available') else 'ABSENT'}, {d.get('room_number')}, Rs.{d.get('consultation_fee')})"
        )

    return "\n".join(lines)


def _match_tickets(tickets: List[dict], query: str) -> List[dict]:
    q = query.lower().strip()
    digits = re.sub(r"\D", "", q)

    if any(k in q for k in ("unsynced", "not synced", "local only", "pending sync")):
        return [t for t in tickets if not t.get("synced")][:15]
    if any(k in q for k in ("waiting", "active queue", "live queue")):
        return [t for t in tickets if t.get("status") in ("WAITING", "NOW_CALLING", "IN_CONSULTATION")][:15]
    if any(k in q for k in ("failed", "cancelled")):
        return [t for t in tickets if t.get("status") == "FAILED"][:15]
    if any(k in q for k in ("completed", "success", "resolved")):
        return [t for t in tickets if t.get("status") in ("SUCCESS", "COMPLETED")][:15]
    if any(k in q for k in ("all tickets", "recent tickets", "latest tickets", "all patients")):
        return tickets[:15]

    stop = {
        "find", "search", "lookup", "look", "up", "show", "get", "check", "where", "is",
        "patient", "ticket", "token", "number", "phone", "by", "with", "for", "the", "a",
        "of", "detail", "details", "info", "record", "records", "status", "visit", "last",
        "what", "had", "did", "has", "have", "issue", "issues", "problem", "problems",
        "symptom", "symptoms", "wrong", "describe", "explain", "tell", "about", "internet",
        "mean", "means", "happened", "need", "needs", "his", "her", "their", "was", "were",
    }
    terms = [w for w in re.findall(r"[a-z0-9\-]+", q) if w not in stop and len(w) >= 2]

    scored: List[Tuple[int, dict]] = []
    for t in tickets:
        hay = " ".join([
            str(t.get("ticket_id", "")),
            str(t.get("token_number", "")),
            str(t.get("patient_name", "")),
            str(t.get("patient_phone", "")),
            str(t.get("department_name", "")),
            str(t.get("department_id", "")),
            str(t.get("doctor_name", "")),
            str(t.get("status", "")),
            str(t.get("extra_notes", "")),
            str(t.get("diagnosis", "")),
            str(t.get("prescription", "")),
            str(t.get("doctor_notes", "")),
        ]).lower()

        score = 0
        if digits and len(digits) >= 4 and digits in re.sub(r"\D", "", str(t.get("patient_phone", ""))):
            score += 10
        for term in terms:
            if term in hay:
                score += 4 if term == str(t.get("token_number", "")).lower() else 2
        if score > 0:
            scored.append((score, t))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [pair[1] for pair in scored[:12]]


def _match_doctors(doctors: List[dict], departments: List[dict], query: str) -> List[dict]:
    q = query.lower().strip()
    dept_lookup = {d.get("id", ""): d.get("name", "").lower() for d in departments}

    if "absent" in q or "unavailable" in q or "away" in q:
        return [d for d in doctors if not d.get("is_available")][:15]
    if "available" in q or "present" in q or "on duty" in q:
        return [d for d in doctors if d.get("is_available")][:15]

    stop = {
        "find", "search", "show", "list", "which", "who", "doctor", "doctors", "dr",
        "dept", "department", "specialty", "room", "in", "at", "for", "the", "all",
    }
    terms = [w for w in re.findall(r"[a-z0-9]+", q) if w not in stop and len(w) >= 2]
    if not terms:
        return doctors[:12]

    scored: List[Tuple[int, dict]] = []
    for d in doctors:
        hay = " ".join([
            str(d.get("id", "")),
            str(d.get("name", "")),
            str(d.get("specialty", "")),
            str(d.get("room_number", "")),
            str(d.get("department_id", "")),
            dept_lookup.get(d.get("department_id", ""), ""),
        ]).lower()
        score = sum(2 for term in terms if term in hay)
        if score > 0:
            scored.append((score, d))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [pair[1] for pair in scored[:12]]


def handle_doctor_db_copilot_query(
    query: str,
    doctor_id: Optional[str] = None,
    doctor_name: Optional[str] = None,
    waiting_summary: Optional[List[dict]] = None,
    active_ticket_summary: str = "",
    history: Optional[List[dict]] = None,
    model_override: Optional[str] = None,
) -> dict:
    """Answer Doctor Desk queue/database/file-lookup queries via the shared Qwen engine."""
    raw = (query or "").strip()
    q = raw.lower()
    greet_hit = _match_greeting_reply(raw)
    if greet_hit is not None:
        g_reply, g_intent = greet_hit
        return {
            "reply": g_reply,
            "intent": g_intent,
            "source": "fluidai:qwen-chat",
            "fallback_used": False,
            "tickets": [],
            "doctors": [],
            "mutated": False,
        }

    tickets, ticket_source = _load_all_tickets_resilient()
    doctors, doctor_source = _load_doctors_resilient()
    departments = _load_departments_resilient()
    combos = _load_combos_resilient()
    extra_snapshot = _load_extra_db_snapshot()
    metrics = _compute_db_metrics(tickets, doctors, departments, combos, extra_snapshot)

    matched_tickets = _match_tickets(tickets, raw) if raw else []
    if doctor_id and not matched_tickets:
        matched_tickets = [
            t for t in tickets
            if str(t.get("doctor_id") or "").strip() == str(doctor_id).strip()
            and str(t.get("status") or "").upper() in ("NOW_CALLING", "IN_CONSULTATION", "WAITING")
        ][:8]
    matched_doctors = _match_doctors(doctors, departments, raw) if raw else []
    if not matched_doctors and any(w in q for w in ("doctor", "doctors", "absent", "available", "present", "room", "fee")):
        matched_doctors = doctors[:8]

    full_db_ctx = _build_full_db_context(
        tickets=tickets,
        doctors=doctors,
        departments=departments,
        combos=combos,
        metrics=metrics,
        matched_tickets=matched_tickets,
        matched_doctors=matched_doctors,
    )

    waiting_lines: List[str] = []
    for idx, w in enumerate((waiting_summary or [])[:5], start=1):
        dnames = [str(x) for x in (w.get("doc_names") or []) if x]
        doc_txt = f", files={len(dnames)} ({', '.join(dnames)})" if dnames else (
            f", files={w.get('docs_count', 0)}" if w.get("docs_count") else ", no files"
        )
        waiting_lines.append(
            f"{idx}. {w.get('token_number', '?')} | {w.get('patient_name', 'Patient')} | "
            f"{w.get('priority_level', 'STANDARD')} ({w.get('triage_score', 1)}/10){doc_txt}"
        )

    extra_blocks: List[str] = [full_db_ctx]
    if doctor_name or doctor_id:
        extra_blocks.append(f"DOCTOR: {doctor_name or doctor_id}")
    if active_ticket_summary and any(k in q for k in ("current", "active", "patient", "this", "vital", "med", "brief")):
        extra_blocks.append(f"ACTIVE PATIENT:\n{active_ticket_summary}")
    if waiting_lines:
        extra_blocks.append("WAITING QUEUE:\n" + "\n".join(waiting_lines))

    sys_p = (
        "You are Qwen, the shared MediVERSE hospital AI assistant for Receptionist & Doctor Desk. "
        "Answer accurately in 1-3 short sentences using ONLY the records below (zero emojis, never invent records).\n\n"
        + "\n\n".join(extra_blocks)
    )
    ans, backend_lbl = run_qwen_chat(
        system_prompt=sys_p,
        user_message=raw or "Summarize my waiting queue and hospital database status.",
        history=history,
        max_new_tokens=96,
        max_history=3,
        model_override=model_override,
    )
    if ans:
        return {
            "reply": ans,
            "source": backend_lbl,
            "tickets": matched_tickets[:8],
            "doctors": matched_doctors[:8],
            "metrics": metrics,
        }

    # Deterministic waiting-queue + DB fallback when Qwen is warming or offline
    wants_files_lookup = bool(re.search(r"\b(?:file|files|doc|docs|document|documents|attach|attached|report|reports)\b", q))
    if waiting_summary and wants_files_lookup:
        with_files = [w for w in waiting_summary if (w.get("docs_count") or 0) > 0]
        if with_files:
            file_lines = [
                f"- {w.get('token_number')} | {w.get('patient_name')} ({w.get('docs_count')} file(s): {', '.join(w.get('doc_names') or [])})"
                for w in with_files
            ]
            return {
                "reply": "WAITING PATIENTS WITH ATTACHED FILES:\n" + "\n".join(file_lines),
                "source": f"{ticket_source}+{doctor_source}",
                "tickets": matched_tickets[:8],
                "doctors": matched_doctors[:8],
                "metrics": metrics,
            }
        return {
            "reply": f"None of the {len(waiting_summary)} waiting patient(s) in your queue currently have attached files.",
            "source": f"{ticket_source}+{doctor_source}",
            "tickets": matched_tickets[:8],
            "doctors": matched_doctors[:8],
            "metrics": metrics,
        }

    det_reply = _deterministic_db_answer(
        q=q,
        raw=raw,
        tickets=tickets,
        doctors=doctors,
        departments=departments,
        combos=combos,
        metrics=metrics,
        matched_tickets=matched_tickets,
        matched_doctors=matched_doctors,
    )
    return {
        "reply": det_reply,
        "source": f"{ticket_source}+{doctor_source}",
        "tickets": matched_tickets[:8],
        "doctors": matched_doctors[:8],
        "metrics": metrics,
    }


def _deterministic_db_answer(
    q: str,
    raw: str,
    tickets: List[dict],
    doctors: List[dict],
    departments: List[dict],
    combos: List[dict],
    metrics: dict,
    matched_tickets: List[dict],
    matched_doctors: List[dict],
) -> str:
    if any(k in q for k in ("revenue", "earning", "income", "collection", "billed", "amount")):
        return (
            f"Total billed across {metrics['total_tickets']} tickets is Rs.{metrics['total_revenue']:.2f} "
            f"(Completed: Rs.{metrics['completed_revenue']:.2f}, Active queue: Rs.{metrics['waiting_revenue']:.2f})."
        )
    if any(k in q for k in ("combo", "package", "packages", "wellness")):
        if not combos:
            return "No health combo packages are currently configured."
        combo_txt = "; ".join(f"{c.get('title', c.get('name', '?'))} (Rs.{c.get('price', '?')})" for c in combos[:6])
        return f"{len(combos)} health combo packages in database: {combo_txt}."
    if any(k in q for k in ("department", "departments", "dept", "depts")) and not matched_tickets:
        dep_summary = ", ".join(f"{k}: {v}" for k, v in list(metrics["dept_counts"].items())[:8])
        return (
            f"{len(departments)} departments configured. "
            + (f"Ticket counts per department: {dep_summary}." if dep_summary else "No tickets booked yet.")
        )
    if ("absent" in q or "unavailable" in q or "away" in q) and not matched_doctors:
        return f"All {len(doctors)} doctors are currently marked AVAILABLE (0 absent)."

    parts = []
    if matched_tickets:
        top_t = ", ".join(
            f"{t.get('token_number', '?')} ({t.get('patient_name', 'Walk-in')}, {t.get('department_name', t.get('department_id', '?'))}, {t.get('status', '?')}, Rs.{t.get('total_fee', 0)})"
            for t in matched_tickets[:5]
        )
        parts.append(f"Matched {len(matched_tickets)} ticket(s): {top_t}.")
    if matched_doctors:
        top_d = ", ".join(
            f"{d.get('name', '?')} ({'AVAILABLE' if d.get('is_available') else 'ABSENT'}, {d.get('room_number', 'TBD')}, Rs.{d.get('consultation_fee', 0)})"
            for d in matched_doctors[:5]
        )
        parts.append(f"Matched {len(matched_doctors)} doctor(s): {top_d}.")
    if parts:
        return " ".join(parts)

    return (
        f"Database totals: {metrics['total_tickets']} tickets "
        f"(Active waiting: {sum(metrics['status_counts'].get(s, 0) for s in ('WAITING', 'NOW_CALLING', 'IN_CONSULTATION'))}, "
        f"Unsynced: {metrics['unsynced_count']}), {metrics['available_doctors']}/{metrics['total_doctors']} doctors available across "
        f"{metrics['total_departments']} departments, total fees Rs.{metrics['total_revenue']:.2f}, "
        f"{metrics.get('backup_csv_files', 0)} consolidated CSV backup tables."
    )


def resolve_hf_token() -> str:
    """Resolve configured Hugging Face token from settings or environment."""
    tok = (
        settings.CONFIG.get("hf_token")
        or settings.CONFIG.get("HF_TOKEN")
        or getattr(settings, "HF_TOKEN", "")
        or os.getenv("HF_TOKEN")
        or os.getenv("HF_API_TOKEN")
        or os.getenv("HUGGINGFACE_API_KEY")
        or ""
    ).strip()
    return "" if tok.startswith("YOUR_") else tok


def run_qwen_chat(
    system_prompt: str,
    user_message: str,
    history: Optional[List[dict]] = None,
    max_new_tokens: int = 120,
    max_history: int = 3,
    mask_patient_name: str = "",
    mask_patient_phone: str = "",
    extra_pii_names: Optional[List[str]] = None,
    offline_only: Optional[bool] = None,
    model_override: Optional[str] = None,
) -> Tuple[Optional[str], str]:
    """Shared Qwen chat invocation used by both Receptionist Qwen DB Chat and Doctor AI Copilot."""
    masked_user = str(user_message or "")
    if mask_patient_name:
        masked_user = masked_user.replace(mask_patient_name, "[PATIENT]")
    if mask_patient_phone:
        masked_user = masked_user.replace(mask_patient_phone, "[PHONE]")

    clean_history: List[dict] = []
    for item in (history or [])[-(max_history * 2):]:
        role = item.get("role")
        content = (item.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            if mask_patient_name:
                content = content.replace(mask_patient_name, "[PATIENT]")
            if mask_patient_phone:
                content = content.replace(mask_patient_phone, "[PHONE]")
            clean_history.append({"role": role, "content": content})

    hf_token = resolve_hf_token()
    print(f"[QWEN-OFFLINE] Starting Qwen chat | offline_only={offline_only} | hf_token={'set' if hf_token else 'none'} | prompt_chars={len(masked_user)}", flush=True)
    try:
        import time as _t
        _t0 = _t.perf_counter()
        from app.services.ai_voice.llm_brain import generate_llm_reply

        print(f"[QWEN-OFFLINE] Calling generate_llm_reply (max_new_tokens={max_new_tokens}, history={len(clean_history)})...", flush=True)
        ans, backend_lbl = generate_llm_reply(
            system_prompt=system_prompt,
            history=clean_history,
            user_message=masked_user,
            hf_token=hf_token,
            offline_only=offline_only,
            max_new_tokens=max_new_tokens,
            max_history=max_history,
            force_qwen=True,
            extra_pii_names=extra_pii_names,
            model_override=model_override,
        )
        _elapsed = _t.perf_counter() - _t0
        print(f"[QWEN-OFFLINE] Finished in {_elapsed:.2f}s | backend={backend_lbl} | reply_chars={len(ans or '')}", flush=True)
        if ans:
            restored = _strip_emojis(ans)
            if mask_patient_name:
                restored = restored.replace("[PATIENT]", mask_patient_name)
            if len(restored.strip()) < 15:
                print(f"[QWEN-OFFLINE] Reply too short ({len(restored.strip())} chars), marking incomplete", flush=True)
                return None, f"qwen+{backend_lbl}:incomplete"
            return restored, f"qwen+{backend_lbl}"
        return None, f"qwen+{backend_lbl}"
    except Exception as exc:
        print(f"[QWEN-OFFLINE] Exception: {exc}", flush=True)
        return None, "qwen+error"


def _lookup_internet_clinical_context(topic: str) -> str:
    """Fetch a concise factual clinical/topic summary from Wikipedia / DuckDuckGo for internet enrichment."""
    clean = re.sub(r"[^a-zA-Z0-9\s\-]", " ", str(topic or "")).strip()
    if len(clean) < 3:
        return ""
    print(f"[QWEN-WEB] Looking up internet context for: '{clean}'", flush=True)
    # 1. Wikipedia REST summary (fast, structured, no scraping needed)
    try:
        slug = requests.utils.quote(clean.replace(" ", "_"))
        r = requests.get(
            f"https://en.wikipedia.org/api/rest_v1/page/summary/{slug}",
            headers={"User-Agent": "MediVERSE-Qwen/1.0"},
            timeout=2.5,
        )
        if r.status_code == 200:
            extract = str(r.json().get("extract") or "").strip()
            if extract:
                snippet = extract[:280].rsplit(".", 1)[0].strip() or extract[:240]
                print(f"[QWEN-WEB] Wikipedia hit ({len(snippet)} chars)", flush=True)
                return snippet
    except Exception as exc:
        print(f"[QWEN-WEB] Wikipedia lookup skipped: {exc}", flush=True)

    # 2. DuckDuckGo Instant Answer fallback
    try:
        r = requests.get(
            "https://api.duckduckgo.com/",
            params={"q": clean, "format": "json", "no_html": "1", "skip_disambig": "1"},
            headers={"User-Agent": "MediVERSE-Qwen/1.0"},
            timeout=2.5,
        )
        if r.status_code == 200:
            data = r.json()
            ans = str(data.get("AbstractText") or data.get("Answer") or "").strip()
            if ans:
                snippet = ans[:280].strip()
                print(f"[QWEN-WEB] DuckDuckGo hit ({len(snippet)} chars)", flush=True)
                return snippet
    except Exception:
        pass
    return ""


def _build_patient_clinical_profile(t: dict, internet_note: str = "") -> str:
    """Build an accurate, complete, human-readable patient issues & clinical profile without hallucination."""
    age = t.get("patient_age")
    gender = t.get("patient_gender")
    demo = ", ".join(x for x in [f"{age} yrs" if age else "", str(gender) if gender else ""] if x)
    head = f"{t.get('patient_name', 'Patient')} ({t.get('token_number', '?')}" + (f", {demo}" if demo else "") + ")"
    dept = t.get("department_name") or t.get("department_id") or "General"
    doc = t.get("doctor_name") or "Duty Doctor"
    room = t.get("room_number") or "TBD"
    status = t.get("status") or "UNKNOWN"
    fee = t.get("total_fee", 0)
    prio = f"{t.get('priority_level', 'STANDARD')} (Triage {t.get('triage_score', 1)}/10)"

    lines = [
        f"Patient Record — {head}",
        f"• Visit: {dept} with {doc} ({room}) | Status: {status} | Priority: {prio} | Fee: Rs.{fee}",
        f"• Reported Issues / Intake Notes: {t.get('extra_notes') or 'None recorded at registration'}",
    ]
    if t.get("diagnosis") or t.get("prescription") or t.get("doctor_notes"):
        if t.get("diagnosis"):
            lines.append(f"• Diagnosis: {t.get('diagnosis')}")
        if t.get("prescription"):
            lines.append(f"• Prescription: {t.get('prescription')}")
        if t.get("doctor_notes"):
            lines.append(f"• Doctor Clinical Notes: {t.get('doctor_notes')}")
    else:
        lines.append("• Doctor Diagnosis / Rx: Not yet entered by doctor.")

    if t.get("combos_selected"):
        lines.append(f"• Ordered Tests / Combos: {', '.join(str(c) for c in t.get('combos_selected') or [])}")

    docs = t.get("attached_docs") or []
    if docs:
        doc_desc = []
        for d in docs[:4]:
            sm = d.get("scan_meta") or {}
            ex = str(sm.get("ocr_excerpt") or d.get("extracted_text") or "").strip()
            doc_desc.append(f"{d.get('name', 'file')}" + (f" (OCR: \"{ex[:90]}\")" if ex else ""))
        lines.append(f"• Attached Files ({len(docs)}): {', '.join(doc_desc)}")
    else:
        lines.append("• Attached Files: None")

    if internet_note:
        lines.append(f"• Internet Clinical Reference: {internet_note}")
    return "\n".join(lines)


_DEVA_RE = re.compile(r"[\u0900-\u097F]")
_HINGLISH_HINTS = {
    "namaste", "namaskar", "pranam", "salaam", "kaise", "kya", "haal", "kitne",
    "kitna", "kitni", "batao", "bataiye", "dikhao", "dikhaiye", "kaun", "chutti",
    "hai", "hain", "hoon", "ho", "mareez", "mariz", "dawai", "paisa", "paise",
    "kamai", "intezaar", "madad", "shukriya", "dhanyavaad", "kripaya", "aaj",
    "abhi", "mera", "hamara", "theek", "thik", "samjhao", "naam", "kahan",
}


def _is_hindi_or_hinglish(text: str) -> bool:
    s = (text or "").strip()
    if not s:
        return False
    if _DEVA_RE.search(s):
        return True
    tokens = re.findall(r"[a-zA-Z]+", s.lower())
    return any(tok in _HINGLISH_HINTS for tok in tokens)


def _match_greeting_reply(raw: str) -> Optional[Tuple[str, str]]:
    """Handle natural conversational greetings & Hindi/Hinglish hellos without dumping DB tables."""
    clean = re.sub(r"[^\w\s\u0900-\u097F]", " ", (raw or "").lower()).strip()
    words = clean.split()
    if not words or len(words) > 6:
        return None
    joined = " ".join(words)
    hi_style = _is_hindi_or_hinglish(raw)

    thank_pats = {"thanks", "thank", "thankyou", "ty", "shukriya", "dhanyavaad", "dhanyawad", "thx"}
    if any(w in thank_pats for w in words):
        reply = (
            "Shukriya! Agar queue, doctor ya kisi patient record ki zarurat ho to zaroor batayein."
            if hi_style
            else "You're welcome! Ask anytime if you need queue updates, doctor schedules, or patient records."
        )
        return reply, "CONVERSATION_THANKS"

    bye_pats = {"bye", "goodbye", "alvida", "ok", "okay", "theek", "thik"}
    if joined in bye_pats or words[0] in ("ok", "okay", "bye"):
        if len(words) <= 2 and words[0] in ("ok", "okay"):
            return (
                ("Theek hai! Main yahin hoon — kuch bhi poochh sakte hain." if hi_style else "Got it! Let me know whenever you need anything."),
                "CONVERSATION_ACK",
            )
        if any(w in {"bye", "goodbye", "alvida"} for w in words):
            return (
                ("Alvida! Jab bhi madad chahiye ho bas 'Hi' likhein." if hi_style else "Take care! Say hi anytime you need help."),
                "CONVERSATION_BYE",
            )

    greet_tokens = {
        "hi", "hii", "hiii", "hlo", "helo", "hello", "hey", "heyy", "yo", "sup",
        "namaste", "namaskar", "pranam", "salaam", "morning", "afternoon", "evening",
        "kaise", "kya", "haal",
    }
    is_small_greet = (
        words[0] in greet_tokens
        or any(phrase in joined for phrase in ("good morning", "good afternoon", "good evening", "how are you", "kaise ho", "kya haal"))
    )
    has_db_noun = any(w in words for w in ("ticket", "tickets", "patient", "patients", "doctor", "doctors", "fee", "fees", "revenue", "queue", "record", "records"))
    if is_small_greet and not has_db_noun:
        if hi_style or any(w in words for w in ("namaste", "namaskar", "pranam", "salaam", "kaise", "kya", "haal")):
            return (
                "Namaste! Main Qwen hoon (Fluid AI). Batayein aaj hospital queue, doctors, fees ya patient records mein main aapki kya madad karoon? (Aap Hindi, Hinglish ya English mein poochh sakte hain!)",
                "GREETING_HI",
            )
        return (
            "Hello! I'm Qwen via Fluid AI. How can I help you with today's queue, patient records, doctors, or clinic stats? (Hindi & Hinglish supported too!)",
            "GREETING",
        )
    return None


def _fast_factual_db_answer(
    q: str,
    tickets: List[dict],
    doctors: List[dict],
    metrics: dict,
) -> Optional[Tuple[str, List[dict], List[dict]]]:
    """Typo-tolerant deterministic answers for common factual DB questions (supports English, Hindi & Hinglish)."""
    for hi_w, en_w in (
        ("डॉक्टर", "doctor"), ("मरीज", "patient"), ("फीस", "fee"), ("कतार", "queue"),
        ("kitne", "how many"), ("kitna", "how much"), ("kaun", "which"),
        ("mareez", "patient"), ("mariz", "patient"), ("chutti", "absent"),
        ("nahi hai", "absent"), ("maujood", "available"), ("hazir", "available"),
        ("kamai", "revenue"), ("paise", "fees"), ("intezaar", "waiting"),
        ("batao", "show"), ("dikhao", "show"), ("sabhi", "all"),
    ):
        if hi_w in q:
            q = f"{q} {en_w}"
    # 0. Latest / newest / last / recent registered patient
    if (
        any(k in q for k in ("latest", "latets", "last", "newest", "recent", "just"))
        and any(k in q for k in ("patient", "paitient", "patint", "patien", "regist", "book", "ticket", "token", "who", "name"))
    ):
        if not tickets:
            return ("No patients have registered in the database yet.", [], [])
        latest = tickets[0]
        age = latest.get("patient_age")
        gender = latest.get("patient_gender")
        demo = ", ".join(x for x in [f"{age} yrs" if age else "", str(gender) if gender else ""] if x)
        demo_bit = f" ({demo})" if demo else ""
        note_bit = f"\n• Notes / Complaint: {latest.get('extra_notes')}" if latest.get("extra_notes") else ""
        reply = (
            f"Latest Registered Patient:\n"
            f"• Name: {latest.get('patient_name', 'Patient')}{demo_bit}\n"
            f"• Token: {latest.get('token_number', '?')} | Status: {latest.get('status', '?')} | Fee: Rs.{latest.get('total_fee', 0)}\n"
            f"• Doctor / Dept: {latest.get('doctor_name', '?')} ({latest.get('department_name', latest.get('department_id', '?'))}, {latest.get('room_number', 'TBD')})"
            f"{note_bit}"
        )
        return (reply, [latest], [])

    # 0B. Total / list all registered patients
    if any(k in q for k in ("patient", "paitient", "patint", "patien")) and any(k in q for k in ("all", "list", "show", "how many", "count", "total")) and not any(k in q for k in ("wait", "complet", "done", "doc", "file", "arrive")):
        if not tickets:
            return ("0 patients registered so far.", [], [])
        lines = [
            f"- {t.get('token_number')}: {t.get('patient_name')} ({t.get('department_name', t.get('department_id', '?'))}, {t.get('status')}, Rs.{t.get('total_fee', 0)})"
            for t in tickets[:15]
        ]
        return (f"Registered patients ({len(tickets)}):\n" + "\n".join(lines), tickets[:10], [])

    # 1. Absent / available doctors (check before documents so "doc" isn't confused with "document")
    if any(k in q for k in ("doctor", "doctr", "dctr", "dr ", "doc ")) and any(k in q for k in ("absent", "leave", "off", "avail", "present", "here", "today", "list", "who")):
        absent = [d for d in doctors if not d.get("is_available", True) or str(d.get("status", "")).upper() == "ABSENT"]
        avail = [d for d in doctors if d.get("is_available", True) and str(d.get("status", "")).upper() != "ABSENT"]
        if any(k in q for k in ("absent", "leave", "off")):
            if not absent:
                return (f"No doctors are absent. All {len(avail)} doctors are available.", [], avail[:10])
            lines = [f"- {d.get('name')} ({d.get('department_id')}, Room {d.get('room_number')})" for d in absent[:12]]
            return (f"Absent doctors ({len(absent)}):\n" + "\n".join(lines), [], absent[:10])
        lines = [f"- {d.get('name')} ({d.get('department_id')}, Room {d.get('room_number')}, Rs.{d.get('consultation_fee')})" for d in avail[:12]]
        return (f"Available doctors ({len(avail)}):\n" + "\n".join(lines), [], avail[:10])

    # 2. Patients with attached documents / files / reports
    if any(k in q for k in ("document", "docs", "file", "upload", "attach", "report", "pdf", "xray", "scan", "photo")):
        with_docs = [t for t in tickets if (t.get("attached_docs") or [])]
        if not with_docs:
            return ("No patients have attached documents/files right now.", [], [])
        lines = [
            f"- {t.get('token_number')}: {t.get('patient_name')} ({len(t.get('attached_docs') or [])} file(s), {t.get('status')})"
            for t in with_docs[:12]
        ]
        return (f"Patients with attached documents ({len(with_docs)}):\n" + "\n".join(lines), with_docs[:10], [])

    # 3. Revenue / money / fees
    if any(k in q for k in ("rev", "mony", "money", "earn", "income", "total rs", "bill", "collection")):
        rev = metrics.get("total_revenue", 0)
        return (f"Total revenue/fees billed: Rs.{rev} across {len(tickets)} ticket(s).", [], [])

    # 4. Waiting / queue
    if any(k in q for k in ("wait", "queue", "line", "pending", "next")):
        waiting = [t for t in tickets if str(t.get("status", "")).upper() == "WAITING"]
        if not waiting:
            return ("No patients are currently waiting in the queue.", [], [])
        lines = [f"- {t.get('token_number')}: {t.get('patient_name')} ({t.get('department_id')})" for t in waiting[:12]]
        return (f"Waiting patients ({len(waiting)}):\n" + "\n".join(lines), waiting[:10], [])

    # 5. Completed / done checkups
    if any(k in q for k in ("complet", "done", "finish", "checkup")):
        done = [t for t in tickets if str(t.get("status", "")).upper() == "COMPLETED"]
        if not done:
            return ("0 patients have completed checkups so far.", [], [])
        lines = [f"- {t.get('token_number')}: {t.get('patient_name')} (Rs.{t.get('fee_amount', 0)})" for t in done[:12]]
        return (f"Completed checkups ({len(done)}):\n" + "\n".join(lines), done[:10], [])

    # 6. No-show / didn't arrive / skipped / rejected / cancelled
    if any(k in q for k in ("arrive", "arive", "no show", "no-show", "noshow", "skip", "miss", "reject", "cancel", "didnt come", "dint come", "did not come")):
        no_shows = [
            t for t in tickets
            if str(t.get("status", "")).upper() in ("SKIPPED", "REJECTED", "CANCELLED")
            or int(t.get("no_show_count") or 0) > 0
        ]
        if not no_shows:
            return ("0 patients failed to arrive / no-show so far.", [], [])
        lines = [
            f"- {t.get('token_number')}: {t.get('patient_name')} ({t.get('status')}, no-shows: {t.get('no_show_count', 0)})"
            for t in no_shows[:12]
        ]
        return (f"Patients who didn't arrive / skipped / cancelled ({len(no_shows)}):\n" + "\n".join(lines), no_shows[:10], [])

    return None


def handle_receptionist_ai_query(
    query: str,
    history: Optional[List[dict]] = None,
    prefer_qwen: bool = True,
    model_override: Optional[str] = None,
) -> dict:
    """Process receptionist natural-language queries & management commands across the ENTIRE database."""
    raw = (query or "").strip()
    if not raw:
        return {
            "reply": "Ask Qwen about tickets, patients, doctors, fees, departments, combos, or run commands like 'mark GEN-101 success'.",
            "intent": "HELP",
            "source": "rule_engine",
            "fallback_used": False,
            "tickets": [],
            "doctors": [],
            "mutated": False,
        }

    q = raw.lower()
    greet_hit = _match_greeting_reply(raw)
    if greet_hit is not None:
        g_reply, g_intent = greet_hit
        return {
            "reply": g_reply,
            "intent": g_intent,
            "source": "fluidai:qwen-chat",
            "fallback_used": False,
            "tickets": [],
            "doctors": [],
            "mutated": False,
        }

    tickets, ticket_source = _load_all_tickets_resilient()
    doctors, doctor_source = _load_doctors_resilient()
    departments = _load_departments_resilient()
    combos = _load_combos_resilient()
    extra_snapshot = _load_extra_db_snapshot()
    metrics = _compute_db_metrics(tickets, doctors, departments, combos, extra_snapshot)

    status_match = re.search(
        r"\b(?:mark|set|update)\s+([a-z]{2,6}-\d+|tck-[a-z0-9\-]+)\s+(?:as\s+|to\s+)?(success|failed|waiting|completed)\b",
        q,
        re.IGNORECASE,
    )
    if status_match:
        ref = status_match.group(1).upper()
        new_status = status_match.group(2).upper()
        updated = queue_service.update_status(ref, new_status)
        if not updated:
            hit = next(
                (
                    t for t in tickets
                    if str(t.get("token_number", "")).upper() == ref
                    or str(t.get("ticket_id", "")).upper() == ref
                ),
                None,
            )
            if hit:
                updated = queue_service.update_status(hit.get("ticket_id", ref), new_status)
        if updated:
            item = updated.dict() if hasattr(updated, "dict") else dict(updated.__dict__)
            return {
                "reply": f"Updated {item.get('token_number', ref)} ({item.get('patient_name', 'Patient')}) to {new_status}.",
                "intent": "UPDATE_TICKET_STATUS",
                "source": "csv",
                "fallback_used": False,
                "tickets": [item],
                "doctors": [],
                "mutated": True,
            }
        return {
            "reply": f"Could not find ticket {ref} in CSV queue to update.",
            "intent": "UPDATE_TICKET_STATUS",
            "source": ticket_source,
            "fallback_used": True,
            "tickets": _match_tickets(tickets, ref),
            "doctors": [],
            "mutated": False,
        }

    doc_avail_match = re.search(
        r"\b(?:mark|set|make)\s+(dr\.?\s*[a-z\s]{2,30}?)\s+(absent|unavailable|away|available|present)\b",
        q,
        re.IGNORECASE,
    )
    if doc_avail_match:
        doc_name_q = doc_avail_match.group(1).lower().replace("dr.", "").replace("dr", "").strip()
        target_state = doc_avail_match.group(2).lower() in ("available", "present")
        doc_obj = next((d for d in queue_service.doctors.values() if doc_name_q in d.name.lower()), None)
        if doc_obj:
            doc_obj.is_available = target_state
            queue_service.save_data()
            state_txt = "AVAILABLE" if target_state else "ABSENT"
            d_dict = doc_obj.dict() if hasattr(doc_obj, "dict") else dict(doc_obj.__dict__)
            return {
                "reply": f"Marked {doc_obj.name} as {state_txt} and updated CSV records.",
                "intent": "UPDATE_DOCTOR_AVAILABILITY",
                "source": "live_queue_service",
                "fallback_used": False,
                "tickets": [],
                "doctors": [d_dict],
                "mutated": True,
            }

    fee_match = re.search(
        r"\b(?:set|update|change)\s+(dr\.?\s*[a-z\s]{2,30}?)\s+(?:fee|price|cost)\s+(?:to\s+)?(\d+(?:\.\d+)?)",
        q,
        re.IGNORECASE,
    )
    if fee_match:
        doc_name_q = fee_match.group(1).lower().replace("dr.", "").replace("dr", "").strip()
        new_fee = float(fee_match.group(2))
        doc_obj = next((d for d in queue_service.doctors.values() if doc_name_q in d.name.lower()), None)
        if doc_obj:
            doc_obj.consultation_fee = new_fee
            queue_service.save_data()
            d_dict = doc_obj.dict() if hasattr(doc_obj, "dict") else dict(doc_obj.__dict__)
            return {
                "reply": f"Updated {doc_obj.name} consultation fee to {new_fee} and synced CSV.",
                "intent": "UPDATE_DOCTOR_FEE",
                "source": "live_queue_service",
                "fallback_used": False,
                "tickets": [],
                "doctors": [d_dict],
                "mutated": True,
            }

    matched_tickets = _match_tickets(tickets, raw)
    matched_doctors = _match_doctors(doctors, departments, raw) if any(
        w in q for w in ("doc", "dr", "absent", "available", "present", "room", "fee", "shift", "cardio", "ortho", "ped", "neuro", "derm", "ent", "general", "emergency")
    ) else []
    if not matched_tickets and not matched_doctors and len(q.split()) <= 3:
        matched_doctors = _match_doctors(doctors, departments, raw)

    explicit_llm_model = bool(model_override and model_override not in ("auto", "simple:deterministic"))
    fast_factual = None if explicit_llm_model else _fast_factual_db_answer(q=q, tickets=tickets, doctors=doctors, metrics=metrics)
    if fast_factual is not None:
        f_reply, f_tickets, f_doctors = fast_factual
        return {
            "reply": f_reply,
            "intent": "VERIFIED_DB_QA",
            "source": "qwen+live_db_verified",
            "fallback_used": False,
            "tickets": f_tickets,
            "doctors": f_doctors,
            "metrics": metrics,
            "mutated": False,
        }

    # If user is asking about a matched patient's clinical issues / symptoms / notes / attached docs,
    # return full verified clinical dossier + optional live internet clinical reference (and smart Qwen summary).
    asks_patient_clinical = bool(matched_tickets) and any(
        w in q
        for w in (
            "issue", "issues", "problem", "problems", "symptom", "symptoms", "wrong",
            "diagnos", "med", "prescription", "rx", "note", "notes", "describe",
            "explain", "detail", "details", "report", "happened", "internet", "had", "has",
        )
    )
    if asks_patient_clinical:
        top_t = matched_tickets[0]
        web_topic = str(top_t.get("diagnosis") or top_t.get("department_name") or "").strip()
        web_note = _lookup_internet_clinical_context(web_topic) if web_topic else ""
        if not web_note and top_t.get("extra_notes"):
            web_note = _lookup_internet_clinical_context(str(top_t.get("extra_notes"))[:60])

        verified_profile = _build_patient_clinical_profile(top_t, internet_note=web_note)

        # Only invoke Qwen LLM for narrative summary when fast cloud or already-warm local model is available;
        # avoid 30-40s cold PyTorch load & fix any gender pronoun mismatch on small models.
        ai_summary = ""
        ai_src = "qwen+clinical_verified" + ("+web" if web_note else "")
        try:
            from app.services.ai_voice import llm_brain
            hf_tok = resolve_hf_token()
            has_fast_cloud = bool(
                (hf_tok and not llm_brain._in_cooldown("hf"))
                or os.getenv("GROQ_API_KEY")
                or os.getenv("GEMINI_API_KEY")
                or os.getenv("OPENAI_API_KEY")
            )
            has_warm_or_cloud = bool(llm_brain._local_model is not None or has_fast_cloud)
            if has_warm_or_cloud:
                llm_sys = (
                    "You are Qwen, a clinical hospital assistant. Using ONLY the verified patient clinical profile below "
                    "(match exact gender F/M, exact room number, exact intake notes, and attached docs; never invent symptoms), "
                    "write 2 clear helpful sentences describing the patient's recorded issues, visit status, and next step.\n\n"
                    f"{verified_profile}"
                )
                llm_ans, llm_backend = run_qwen_chat(
                    system_prompt=llm_sys,
                    user_message=raw,
                    history=history or [],
                    max_new_tokens=96,
                    max_history=2,
                    model_override=model_override,
                )
                if llm_ans:
                    ai_summary = llm_ans.strip()
                    if str(top_t.get("patient_gender") or "").upper() == "F":
                        ai_summary = re.sub(r"\b[Hh]is\b", "her", ai_summary)
                        ai_summary = re.sub(r"\bHe\b", "She", ai_summary)
                        ai_summary = re.sub(r"\bhe\b", "she", ai_summary)
                    ai_src = llm_backend + ("+web" if web_note else "+verified")
        except Exception:
            pass

        full_reply = f"{verified_profile}\n\nSummary:\n{ai_summary}" if ai_summary else verified_profile
        return {
            "reply": full_reply,
            "intent": "PATIENT_CLINICAL_QA",
            "source": ai_src,
            "fallback_used": False,
            "tickets": matched_tickets[:6],
            "doctors": matched_doctors[:4],
            "metrics": metrics,
            "mutated": False,
        }

    is_nl_or_db_question = prefer_qwen and model_override != "simple:deterministic" and (
        explicit_llm_model
        or "?" in raw
        or len(q.split()) >= 3
        or any(k in q for k in (
            "how", "what", "which", "who", "when", "where", "why", "many", "much",
            "total", "revenue", "fee", "fees", "count", "compare", "explain",
            "summarize", "summary", "overview", "audit", "report", "combo", "package",
            "schedule", "shift", "department", "backup", "sync", "database", "db",
            "record", "records", "patient", "patients", "doctor", "doctors", "ticket", "tickets",
            "hello", "hi", "hey",
        ))
    )

    if is_nl_or_db_question:
        full_db_ctx = _build_full_db_context(
            tickets=tickets,
            doctors=doctors,
            departments=departments,
            combos=combos,
            metrics=metrics,
            matched_tickets=matched_tickets,
            matched_doctors=matched_doctors,
        )
        try:
            lang_rule = (
                "Language rule: The user wrote in Hindi or Hinglish — respond clearly in friendly, natural Hinglish/Hindi. "
                if _is_hindi_or_hinglish(raw)
                else "Language rule: Reply clearly in English (you also understand Hindi & Hinglish if asked). "
            )
            sys_p = (
                "You are Qwen running inside the Fluid AI Orchestrator, helping hospital staff smoothly. "
                + lang_rule
                + "You have read the live Pure-CSV database below (tickets, doctors, departments, combos, receipts, backups). "
                "Rules: Use ZERO emojis. For greetings/chat, reply politely. For data questions, cite exact counts, token numbers, names, rooms, statuses, and Rs. fees strictly from records without inventing anything (under 110 words).\n\n"
                f"{full_db_ctx}"
            )
            ans, source_lbl = run_qwen_chat(
                system_prompt=sys_p,
                user_message=raw,
                history=history or [],
                max_new_tokens=80,
                max_history=3,
                model_override=model_override,
            )
            if ans:
                return {
                    "reply": ans,
                    "intent": "QWEN_DB_QA",
                    "source": source_lbl,
                    "fallback_used": False,
                    "tickets": matched_tickets[:8],
                    "doctors": matched_doctors[:8],
                    "metrics": metrics,
                    "mutated": False,
                }
        except Exception:
            pass

    det_reply = _deterministic_db_answer(
        q=q,
        raw=raw,
        tickets=tickets,
        doctors=doctors,
        departments=departments,
        combos=combos,
        metrics=metrics,
        matched_tickets=matched_tickets,
        matched_doctors=matched_doctors,
    )
    return {
        "reply": det_reply,
        "intent": "SEARCH" if (matched_tickets or matched_doctors) else "DB_SUMMARY",
        "source": f"{ticket_source}+{doctor_source}",
        "fallback_used": ticket_source != "csv" or doctor_source != "live_queue_service",
        "tickets": matched_tickets[:10],
        "doctors": matched_doctors[:10],
        "metrics": metrics,
        "mutated": False,
    }
