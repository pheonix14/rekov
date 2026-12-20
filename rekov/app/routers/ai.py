import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

_ROOT_DIR = str(Path(__file__).resolve().parents[3])
if _ROOT_DIR not in sys.path:
    sys.path.append(_ROOT_DIR)

import requests
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from dotenv import load_dotenv
from app.core.database import MobileSession, SessionLocal, TicketModel
from app.core.config import settings

load_dotenv()
_backend_env = Path(__file__).resolve().parents[3] / ".env"
_root_env = Path(__file__).resolve().parents[4] / ".env"
if _backend_env.exists():
    load_dotenv(_backend_env)
if _root_env.exists():
    load_dotenv(_root_env)

router = APIRouter(prefix="/ai", tags=["AI Summaries"])


class AISummaryResponse(BaseModel):
    summary: str


class DoctorCopilotMessage(BaseModel):
    role: str
    content: str


class DoctorCopilotChatRequest(BaseModel):
    ticket_id: Optional[str] = None
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = None
    message: Optional[str] = None
    mode: str = "brief"  # "brief" | "chat"
    history: List[DoctorCopilotMessage] = []
    model: Optional[str] = None


class FluidModelSelectRequest(BaseModel):
    model_id: str


class FluidStateSyncRequest(BaseModel):
    activeSessionId: str
    selectedModelId: str = "auto"
    sessions: List[Dict[str, Any]] = []
    updatedAt: Optional[float] = None


class DoctorCopilotChatResponse(BaseModel):
    ok: bool = True
    reply: str
    backend: str
    ticket: Optional[Dict[str, Any]] = None
    attached_docs: List[Dict[str, Any]] = []
    quick_prompts: List[str] = []
    tickets: List[Dict[str, Any]] = []
    doctors: List[Dict[str, Any]] = []


def _cfg_or_env(*names: str) -> str:
    cfg = getattr(settings, "CONFIG", {}) or {}
    for name in names:
        val = cfg.get(name) or getattr(settings, name, None) or os.getenv(name)
        if val and str(val).strip() and not str(val).strip().startswith("YOUR_"):
            return str(val).strip()
    return ""


def _parse_json_list(raw: Any) -> List[Any]:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return []
    return []


def _format_gender(g: Optional[str]) -> str:
    s = str(g or "").strip().upper()
    if s in ("M", "MALE"):
        return "Male"
    if s in ("F", "FEMALE"):
        return "Female"
    return s or ""


def _safe_session_id(session_id: Optional[str]) -> str:
    return re.sub(r"[^a-zA-Z0-9._\-]", "", str(session_id or ""))


def _load_or_scan_doc_meta(doc: Dict[str, Any], session_id: Optional[str]) -> Dict[str, Any]:
    existing = doc.get("scan_meta")
    name = os.path.basename(str(doc.get("name") or "").strip())
    local_path_raw = str(doc.get("local_path") or "").strip()
    rekov_dir = Path(__file__).resolve().parents[2]
    candidates: List[Path] = []
    if local_path_raw:
        candidates.append(Path(local_path_raw))
    safe_sid = _safe_session_id(session_id)
    if safe_sid and name:
        candidates.append(rekov_dir / "data" / "patient_docs" / safe_sid / name)

    target: Optional[Path] = next((p for p in candidates if p.is_file()), None)

    if isinstance(existing, dict) and existing:
        compact = dict(existing)
    elif target:
        from app.services.csv_backup_service import get_data_dir, read_csv_rows, upsert_csv_row

        scans_csv = get_data_dir() / "document_scans.csv"
        cache_key = f"{safe_sid or 'direct'}::{target.name}"
        compact = {}
        _, scan_rows = read_csv_rows(scans_csv)
        for srow in scan_rows:
            if srow.get("cache_key") == cache_key:
                try:
                    loaded_meta = json.loads(srow.get("scan_meta_json") or "{}")
                    if isinstance(loaded_meta, dict):
                        compact = loaded_meta
                        break
                except Exception:
                    pass
        if not compact:
            cache_path = target.with_name(target.name + ".scan_cache.json")
            if cache_path.is_file():
                try:
                    cached = json.loads(cache_path.read_text(encoding="utf-8"))
                    if isinstance(cached, dict):
                        compact = cached
                except Exception:
                    compact = {}
        if not compact:
            try:
                if target.stat().st_size <= 6 * 1024 * 1024:
                    from app.services.document_scanner import build_compact_scan_summary, scan_document_bytes

                    raw_bytes = target.read_bytes()
                    scanned = scan_document_bytes(file_bytes=raw_bytes, filename=target.name, content_type="")
                    compact = build_compact_scan_summary(scanned)
                    if compact:
                        try:
                            upsert_csv_row(
                                scans_csv,
                                ["cache_key", "session_id", "filename", "scan_meta_json"],
                                "cache_key",
                                {
                                    "cache_key": cache_key,
                                    "session_id": safe_sid,
                                    "filename": target.name,
                                    "scan_meta_json": json.dumps(compact, ensure_ascii=False),
                                },
                            )
                        except Exception:
                            pass
            except Exception:
                compact = {}
    else:
        compact = {}

    if compact and not compact.get("medications") and compact.get("ocr_excerpt"):
        try:
            from app.services.document_scanner import _extract_medications_from_text

            ex_lines = [ln.strip() for ln in re.split(r"[\n;|]+", str(compact["ocr_excerpt"])) if ln.strip()]
            meds = _extract_medications_from_text(ex_lines)
            if meds:
                compact["medications"] = meds
        except Exception:
            pass
    return compact


def _format_vitals_bits(vitals: Any) -> List[str]:
    if not isinstance(vitals, dict) or not vitals:
        return []
    out: List[str] = []
    if vitals.get("systolic_bp") and vitals.get("diastolic_bp"):
        out.append(f"BP {vitals['systolic_bp']}/{vitals['diastolic_bp']} mmHg")
    if vitals.get("heart_rate"):
        out.append(f"HR {vitals['heart_rate']} bpm")
    if vitals.get("spo2") is not None:
        out.append(f"SpO2 {vitals['spo2']}%")
    if vitals.get("temperature_c") is not None:
        out.append(f"Temp {vitals['temperature_c']}°C")
    return out


def _resolve_ticket_row(db, ticket_lookup: Optional[str], doctor_id: Optional[str] = None) -> Optional[TicketModel]:
    if ticket_lookup and str(ticket_lookup).strip():
        raw_ref = str(ticket_lookup).strip()
        resolved_id = raw_ref
        try:
            from rekovMD.doctor.receipt_upgrade_service import parse_receipt_qr_payload
            from app.services.queue_service import queue_service

            parsed = parse_receipt_qr_payload(raw_ref)
            for cand in (parsed.get("candidates") or [raw_ref]):
                matched = queue_service.get_ticket(str(cand))
                if matched:
                    resolved_id = matched.ticket_id
                    break
        except Exception:
            pass

        row = db.query(TicketModel).filter(TicketModel.ticket_id == resolved_id).first()
        if not row:
            row = db.query(TicketModel).filter(TicketModel.token_number == resolved_id).first()
        if row:
            return row

    if doctor_id and str(doctor_id).strip():
        did = str(doctor_id).strip()
        return (
            db.query(TicketModel)
            .filter(
                TicketModel.doctor_id == did,
                TicketModel.status.in_(["NOW_CALLING", "IN_CONSULTATION"]),
            )
            .order_by(TicketModel.last_called_at.desc(), TicketModel.id.desc())
            .first()
        )
    return None


def _build_doc_entry(raw_doc: Dict[str, Any], idx: int, session_id: Optional[str]) -> Dict[str, Any]:
    doc = dict(raw_doc)
    dname = os.path.basename(str(doc.get("name") or f"document_{idx + 1}").strip())
    meta = _load_or_scan_doc_meta(doc, session_id)
    safe_sid = _safe_session_id(session_id)

    raw_dl = str(doc.get("download_url") or doc.get("url") or "").strip()
    if not raw_dl and safe_sid and dname:
        raw_dl = f"/api/v1/sessions/{safe_sid}/files/{dname}"
    raw_url = str(doc.get("url") or raw_dl).strip()
    doc_type_label = str(meta.get("document_type") or doc.get("type") or "Attached Document")

    highlights: List[str] = [doc_type_label]
    bits: List[str] = [doc_type_label]

    src_bits = [str(meta[k]) for k in ("clinic_name", "doctor_name") if meta.get(k)]
    if src_bits:
        src_str = " / ".join(src_bits)
        highlights.append(f"Source: {src_str}")
        bits.append(f"source: {src_str}")

    if meta.get("doc_patient_name"):
        highlights.append(f"Slip Name: {meta['doc_patient_name']}")
        bits.append(f"name on slip: {meta['doc_patient_name']}")

    vitals_bits = _format_vitals_bits(meta.get("vitals"))
    if vitals_bits:
        vitals_str = ", ".join(vitals_bits)
        highlights.append(f"Vitals: {vitals_str}")
        bits.append(f"vitals: {vitals_str}")

    symptoms = [str(s).strip() for s in (meta.get("symptoms") or []) if str(s).strip()]
    if symptoms:
        sym_str = ", ".join(symptoms[:6])
        highlights.append(f"Symptoms/Dx: {sym_str}")
        bits.append(f"symptoms: {sym_str}")

    meds = [str(m).strip() for m in (meta.get("medications") or []) if str(m).strip()]
    if meds:
        med_str = "; ".join(meds[:8])
        highlights.append(f"Meds: {med_str}")
        bits.append(f"medications: {med_str}")

    if meta.get("needs_review"):
        highlights.append("Handwritten / Visual Check Needed")
        bits.append("handwritten — inspect attached image directly")

    summary_line = f"{dname} ({'; '.join(bits)})" if bits else f"{dname} (attached file available)"
    return {
        "name": dname,
        "url": raw_url,
        "download_url": raw_dl or raw_url,
        "type": str(doc.get("type") or doc_type_label),
        "scan_meta": meta or None,
        "highlights": highlights,
        "summary_line": summary_line,
    }


def _merge_all_ticket_docs(
    ticket: TicketModel,
    arch: Dict[str, Any],
    ms: Optional[MobileSession],
    rekov_dir: Path,
    p_session: Optional[str],
) -> List[Dict[str, Any]]:
    """Collect and deeply analyze EVERY attached document across DB, archive, session, and disk."""
    merged_by_key: Dict[str, Dict[str, Any]] = {}
    ordered_keys: List[str] = []

    def _absorb(items: List[Any]) -> None:
        for item in items:
            if not isinstance(item, dict):
                continue
            name = os.path.basename(str(item.get("name") or item.get("url") or item.get("download_url") or "").strip())
            if not name:
                continue
            k = name.lower()
            if k not in merged_by_key:
                merged_by_key[k] = dict(item)
                merged_by_key[k]["name"] = name
                ordered_keys.append(k)
            else:
                cur = merged_by_key[k]
                for field in ("url", "download_url", "local_path", "type", "scan_meta"):
                    if not cur.get(field) and item.get(field):
                        cur[field] = item[field]

    _absorb(_parse_json_list(getattr(ticket, "attached_docs", None)))
    if isinstance(arch.get("attached_docs"), list):
        _absorb(arch["attached_docs"])
    if ms is not None:
        _absorb(_parse_json_list(getattr(ms, "documents", None)))

    safe_sid = _safe_session_id(p_session)
    if safe_sid:
        disk_dir = rekov_dir / "data" / "patient_docs" / safe_sid
        if disk_dir.is_dir():
            for fp in sorted(disk_dir.iterdir()):
                if not fp.is_file():
                    continue
                if fp.name.startswith(".") or fp.name.endswith(".scan_cache.json"):
                    continue
                _absorb([{
                    "name": fp.name,
                    "url": f"/api/v1/sessions/{safe_sid}/files/{fp.name}",
                    "download_url": f"/api/v1/sessions/{safe_sid}/files/{fp.name}",
                    "local_path": str(fp),
                    "type": "pdf" if fp.suffix.lower() == ".pdf" else "image",
                }])

    return [_build_doc_entry(merged_by_key[k], idx, p_session) for idx, k in enumerate(ordered_keys)]


def _collect_alerts(ticket_info: Dict[str, Any], enriched_docs: List[Dict[str, Any]]) -> List[str]:
    alerts: List[str] = []
    prio = str(ticket_info.get("priority_level") or "STANDARD").upper()
    triage = int(ticket_info.get("triage_score") or 1)
    if prio in ("EMERGENCY", "CRITICAL") or triage >= 8:
        alerts.append(f"High urgency case ({prio}, triage {triage}/10) — prioritize clinical review.")

    p_name = str(ticket_info.get("patient_name") or "").strip().lower()
    for doc in enriched_docs:
        meta = doc.get("scan_meta") or {}
        dname = doc["name"]
        vitals = meta.get("vitals") if isinstance(meta.get("vitals"), dict) else {}
        if vitals:
            sbp = vitals.get("systolic_bp")
            if isinstance(sbp, (int, float)) and (sbp >= 160 or sbp < 90):
                alerts.append(f"Abnormal BP recorded in {dname}: {sbp}/{vitals.get('diastolic_bp', '?')} mmHg.")
            hr = vitals.get("heart_rate")
            if isinstance(hr, (int, float)) and (hr >= 110 or hr <= 50):
                alerts.append(f"Notable heart rate in {dname}: {hr} bpm.")
            spo2 = vitals.get("spo2")
            if isinstance(spo2, (int, float)) and spo2 < 94:
                alerts.append(f"Low oxygen saturation in {dname}: SpO2 {spo2}%.")
            temp = vitals.get("temperature_c")
            if isinstance(temp, (int, float)) and temp >= 38.5:
                alerts.append(f"Pyrexia noted in {dname}: Temp {temp}°C.")

        if meta.get("needs_review"):
            alerts.append(f"{dname} appears handwritten or partial OCR — visually confirm dosage/notes.")

        slip_name = str(meta.get("doc_patient_name") or "").strip()
        if slip_name and p_name and slip_name.lower() not in p_name and p_name not in slip_name.lower():
            alerts.append(f"Verify identity on {dname}: slip mentions '{slip_name}'.")

    return alerts[:8]


def _collect_ticket_dossier(ticket_lookup: Optional[str] = None, doctor_id: Optional[str] = None) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        ticket = _resolve_ticket_row(db, ticket_lookup, doctor_id=doctor_id)
        if not ticket and ticket_lookup and str(ticket_lookup).strip():
            raise HTTPException(status_code=404, detail="Ticket not found")

        q_doc_id = str(doctor_id or getattr(ticket, "doctor_id", "") or "").strip()
        waiting_summary: List[Dict[str, Any]] = []
        if q_doc_id:
            waiting_rows = (
                db.query(TicketModel)
                .filter(TicketModel.doctor_id == q_doc_id, TicketModel.status == "WAITING")
                .order_by(TicketModel.rss_rank.asc(), TicketModel.created_at.asc())
                .limit(5)
                .all()
            )
            for wr in waiting_rows:
                w_names: List[str] = []
                for wd in _parse_json_list(getattr(wr, "attached_docs", None)):
                    if isinstance(wd, dict) and wd.get("name"):
                        nm = os.path.basename(str(wd["name"]).strip())
                        if nm and nm not in w_names:
                            w_names.append(nm)
                if getattr(wr, "session_id", None):
                    w_ms = db.query(MobileSession).filter(MobileSession.session_id == wr.session_id).first()
                    if w_ms:
                        for sd in _parse_json_list(getattr(w_ms, "documents", None)):
                            if isinstance(sd, dict) and sd.get("name"):
                                nm = os.path.basename(str(sd["name"]).strip())
                                if nm and nm not in w_names:
                                    w_names.append(nm)
                waiting_summary.append({
                    "ticket_id": wr.ticket_id,
                    "token_number": wr.token_number,
                    "patient_name": wr.patient_name,
                    "priority_level": wr.priority_level or "STANDARD",
                    "triage_score": int(wr.triage_score or 1),
                    "docs_count": len(w_names),
                    "doc_names": w_names[:6],
                })

        if not ticket:
            return {
                "found": False,
                "ticket": {
                    "doctor_id": q_doc_id,
                    "queue_waiting_summary": waiting_summary,
                    "alerts": [],
                },
                "attached_docs": [],
                "context_summary_short": "",
                "context_full": "",
                "raw_patient_name": "",
                "raw_patient_phone": "",
                "raw_doctor_name": "",
            }

        p_age = getattr(ticket, "patient_age", None)
        p_gender = getattr(ticket, "patient_gender", None)
        p_session = getattr(ticket, "session_id", None)

        from app.services.csv_backup_service import load_ticket_archive_row

        rekov_dir = Path(__file__).resolve().parents[2]
        arch: Dict[str, Any] = load_ticket_archive_row(ticket.ticket_id)
        if not arch:
            arch_path = rekov_dir / "data" / "receptionist" / "tickets" / f"{ticket.ticket_id}.json"
            if arch_path.is_file():
                try:
                    loaded_arch = json.loads(arch_path.read_text(encoding="utf-8"))
                    if isinstance(loaded_arch, dict):
                        arch = loaded_arch
                except Exception:
                    arch = {}

        if p_age is None and arch.get("patient_age") is not None:
            p_age = arch.get("patient_age")
        if not p_gender and arch.get("patient_gender"):
            p_gender = arch.get("patient_gender")
        if not p_session and arch.get("session_id"):
            p_session = arch.get("session_id")

        ms: Optional[MobileSession] = None
        chief_complaint = ""
        if p_session:
            ms = db.query(MobileSession).filter(MobileSession.session_id == p_session).first()
            if ms:
                chief_complaint = str(getattr(ms, "chief_complaint", "") or "").strip()
                if p_age is None and getattr(ms, "patient_age", None) is not None:
                    p_age = ms.patient_age
                if not p_gender and getattr(ms, "patient_gender", None):
                    p_gender = ms.patient_gender

        up_diag = up_rx = up_notes = ""
        try:
            from rekovMD.doctor.receipt_upgrade_service import load_upgraded_receipt

            up = load_upgraded_receipt(ticket.ticket_id) or {}
            up_diag = str(up.get("diagnosis") or "").strip()
            up_rx = str(up.get("prescription") or "").strip()
            up_notes = str(up.get("doctor_notes") or "").strip()
        except Exception:
            pass

        combos = [str(c).strip() for c in _parse_json_list(ticket.combos_selected) if str(c).strip()]
        enriched_docs = _merge_all_ticket_docs(ticket, arch, ms, rekov_dir, p_session)

        demo_bits: List[str] = []
        if p_age is not None:
            demo_bits.append(f"{p_age} yrs")
        gen_lbl = _format_gender(p_gender)
        if gen_lbl:
            demo_bits.append(gen_lbl)
        demo_str = f" ({', '.join(demo_bits)})" if demo_bits else ""

        ticket_info: Dict[str, Any] = {
            "ticket_id": ticket.ticket_id,
            "token_number": ticket.token_number,
            "patient_name": ticket.patient_name,
            "age": p_age,
            "gender": gen_lbl or None,
            "demo_str": demo_str,
            "department_name": ticket.department_name or "General Medicine",
            "doctor_id": ticket.doctor_id,
            "doctor_name": ticket.doctor_name or "Duty Specialist",
            "room_number": ticket.room_number or "Assigned Room",
            "status": ticket.status,
            "priority_level": ticket.priority_level or "STANDARD",
            "triage_score": int(ticket.triage_score or 1),
            "combos": combos,
            "chief_complaint": chief_complaint,
            "extra_notes": str(getattr(ticket, "extra_notes", None) or arch.get("extra_notes") or "").strip(),
            "promotion_note": str(ticket.promotion_note or "").strip(),
            "up_diag": up_diag,
            "up_rx": up_rx,
            "up_notes": up_notes,
            "queue_waiting_summary": waiting_summary,
        }
        ticket_info["alerts"] = _collect_alerts(ticket_info, enriched_docs)

        doc_summaries = [d["summary_line"] for d in enriched_docs]
        short_lines = [
            f"Token: {ticket.token_number}",
            f"Patient: {ticket.patient_name}{demo_str}",
            f"Department: {ticket_info['department_name']}",
            f"Doctor: {ticket_info['doctor_name']}",
            f"Room: {ticket_info['room_number']}",
            f"Priority: {ticket_info['priority_level']} (Triage Score: {ticket_info['triage_score']}/10)",
            f"Selected Packages/Tests: {', '.join(combos) if combos else 'None'}",
            f"Chief Complaint / Intake Notes: {chief_complaint or 'Not recorded at intake'}",
            f"Attached Documents ({len(doc_summaries)}): {' | '.join(doc_summaries[:3]) if doc_summaries else 'None'}",
        ]
        if ticket_info["extra_notes"]:
            short_lines.append(f"Patient Extra Notes: {ticket_info['extra_notes']}")
        if ticket_info["promotion_note"]:
            short_lines.append(f"Queue Note: {ticket_info['promotion_note']}")
        if up_diag:
            short_lines.append(f"Recorded Diagnosis: {up_diag}")
        if up_rx:
            short_lines.append(f"Recorded Prescription: {up_rx}")
        if up_notes:
            short_lines.append(f"Doctor Notes: {up_notes}")

        full_lines = list(short_lines)
        if ticket_info["alerts"]:
            full_lines.append("Clinical Alerts: " + " | ".join(ticket_info["alerts"]))
        if enriched_docs:
            full_lines.append("--- FULL ATTACHED DOCUMENTS ANALYSIS ---")
            for idx, d in enumerate(enriched_docs, start=1):
                meta = d.get("scan_meta") or {}
                full_lines.append(f"[Doc {idx}] {d['summary_line']}")
                if meta.get("ocr_excerpt"):
                    full_lines.append(f"    OCR Text ({d['name']}): {str(meta['ocr_excerpt'])[:550]}")

        return {
            "found": True,
            "ticket": ticket_info,
            "attached_docs": enriched_docs,
            "context_summary_short": "\n".join(short_lines),
            "context_full": "\n".join(full_lines),
            "raw_patient_name": str(ticket.patient_name or ""),
            "raw_patient_phone": str(ticket.patient_phone or ""),
            "raw_doctor_name": str(ticket.doctor_name or ""),
        }
    finally:
        db.close()


def _run_doctor_llm(
    sys_prompt: str,
    user_prompt: str,
    history: Optional[List[Dict[str, str]]] = None,
    raw_patient_name: str = "",
    raw_doctor_name: str = "",
    raw_patient_phone: str = "",
    max_tokens: int = 180,
    allow_local_if_warm: bool = True,
    model_override: Optional[str] = None,
) -> Tuple[Optional[str], str]:
    """Run PII-safe Doctor AI Copilot inference via the shared Receptionist Qwen engine."""
    try:
        from app.services.ai_voice import llm_brain
        from rekovMD.receptionist.receptionist_ai import run_qwen_chat

        if (
            not model_override
            and not allow_local_if_warm
            and getattr(llm_brain, "_local_model", None) is None
        ):
            hf_cooling = bool(hasattr(llm_brain, "_in_cooldown") and llm_brain._in_cooldown("hf"))
            llm_brain.warm_llm_async(delay_s=0.0)
            if llm_brain.get_active_ai_mode() == "local" or hf_cooling:
                return None, "verified-dossier-engine"
        effective_max_tokens = min(max_tokens, 80) if getattr(llm_brain, "_local_model", None) is not None else max_tokens

        ans, source_lbl = run_qwen_chat(
            system_prompt=sys_prompt,
            user_message=user_prompt,
            history=history,
            max_new_tokens=effective_max_tokens,
            max_history=4,
            mask_patient_name=raw_patient_name,
            mask_patient_phone=raw_patient_phone,
            extra_pii_names=[n for n in (raw_patient_name, raw_doctor_name) if n],
            model_override=model_override,
        )
        if ans:
            return ans, source_lbl
    except Exception as exc:
        print(f"[AI Copilot] Qwen engine note: {exc}")

    return None, "verified-dossier-engine"


def _build_copilot_brief(dossier: Dict[str, Any], ai_insight: Optional[str] = None) -> str:
    ticket = dossier.get("ticket") or {}
    docs = dossier.get("attached_docs") or []

    if not dossier.get("found"):
        waiting = ticket.get("queue_waiting_summary") or []
        lines = ["QWEN READY"]
        if waiting:
            lines.append(f"No patient is currently called in consultation. {len(waiting)} waiting patient(s) queued for you:")
            for idx, w in enumerate(waiting, start=1):
                doc_note = f" — {w['docs_count']} doc(s) attached" if w.get("docs_count") else ""
                lines.append(
                    f"  {idx}. {w['token_number']} | {w['patient_name']} ({w['priority_level']}, triage {w['triage_score']}/10){doc_note}"
                )
            lines.append("Click CALL NEXT to bring a patient into consultation, and all their attached documents will load here automatically.")
        else:
            lines.append("No active patient or waiting queue currently assigned to you. Ask any clinical workflow question or attach a report to analyze it in real time.")
        return "\n".join(lines)

    sections: List[str] = [
        f"PATIENT BRIEF — {ticket['patient_name']}{ticket.get('demo_str') or ''} ({ticket['token_number']})",
        f"Dept: {ticket['department_name']} | {ticket['doctor_name']} ({ticket['room_number']}) | Priority: {ticket['priority_level']} (Triage {ticket['triage_score']}/10)",
    ]

    alerts = ticket.get("alerts") or []
    if alerts:
        sections.append("\nALERTS & FLAGS:\n" + "\n".join(f"• {a}" for a in alerts))

    intake_lines: List[str] = []
    if ticket.get("chief_complaint"):
        intake_lines.append(f"• Chief Complaint / Intake: {ticket['chief_complaint']}")
    if ticket.get("combos"):
        intake_lines.append(f"• Requested Tests / Packages: {', '.join(ticket['combos'])}")
    if ticket.get("extra_notes"):
        intake_lines.append(f"• Patient Extra Notes: {ticket['extra_notes']}")
    if ticket.get("promotion_note"):
        intake_lines.append(f"• Queue Note: {ticket['promotion_note']}")
    if ticket.get("up_diag") or ticket.get("up_rx") or ticket.get("up_notes"):
        if ticket.get("up_diag"):
            intake_lines.append(f"• Saved Diagnosis: {ticket['up_diag']}")
        if ticket.get("up_rx"):
            intake_lines.append(f"• Saved Prescription: {ticket['up_rx']}")
        if ticket.get("up_notes"):
            intake_lines.append(f"• Doctor Notes: {ticket['up_notes']}")
    if not intake_lines:
        intake_lines.append("• No prior intake complaint or saved visit notes recorded yet — capture presenting symptoms during examination.")
    sections.append("\nCLINICAL CONTEXT:\n" + "\n".join(intake_lines))

    if docs:
        doc_blocks: List[str] = [f"\nATTACHED DOCUMENTS ANALYZED ({len(docs)}):"]
        for idx, d in enumerate(docs, start=1):
            meta = d.get("scan_meta") or {}
            doc_blocks.append(f"{idx}. {d['name']} [{meta.get('document_type') or d.get('type') or 'Document'}]")
            meta_bits: List[str] = []
            if meta.get("clinic_name") or meta.get("doctor_name"):
                src = " / ".join(str(x) for x in (meta.get("clinic_name"), meta.get("doctor_name")) if x)
                meta_bits.append(f"Source: {src}")
            v_bits = _format_vitals_bits(meta.get("vitals"))
            if v_bits:
                meta_bits.append("Vitals: " + ", ".join(v_bits))
            if meta.get("symptoms"):
                meta_bits.append("Symptoms/Dx: " + ", ".join(str(s) for s in meta["symptoms"]))
            if meta.get("medications"):
                meta_bits.append("Medications: " + "; ".join(str(m) for m in meta["medications"]))
            if meta.get("needs_review"):
                meta_bits.append("Handwritten/Partial OCR — verify original file visually")
            for mb in meta_bits:
                doc_blocks.append(f"   - {mb}")
            if meta.get("ocr_excerpt"):
                doc_blocks.append(f"   - OCR Extract: {str(meta['ocr_excerpt'])[:280]}")
        sections.append("\n".join(doc_blocks))
    else:
        sections.append("\nATTACHED DOCUMENTS:\n• No files attached yet. Use '+ Attach File' below to upload a report or prescription for instant AI analysis.")

    if ai_insight:
        sections.append(f"\nAI CLINICAL SYNTHESIS:\n{ai_insight.strip()}")

    return "\n".join(sections)


def _build_deterministic_followup(dossier: Dict[str, Any], question: str) -> str:
    q = (question or "").lower()
    docs = dossier.get("attached_docs") or []
    ticket = dossier.get("ticket") or {}

    if not dossier.get("found"):
        return _build_copilot_brief(dossier)

    if any(k in q for k in ("med", "drug", "rx", "prescription", "tablet", "dose")):
        meds: List[str] = []
        for d in docs:
            m_list = (d.get("scan_meta") or {}).get("medications") or []
            if m_list:
                meds.append(f"• {d['name']}: " + "; ".join(str(x) for x in m_list))
        if ticket.get("up_rx"):
            meds.append(f"• Active Desk Prescription: {ticket['up_rx']}")
        if meds:
            return "EXTRACTED MEDICATIONS & RX:\n" + "\n".join(meds) + "\n\nVerify dosages against original attached slips before finalizing."
        return "No structured medications were detected in the attached OCR text yet. Inspect any handwritten prescriptions directly using the attached document viewer above."

    if any(k in q for k in ("vital", "bp", "heart", "pulse", "spo2", "temp", "red flag", "risk", "alert")):
        lines: List[str] = []
        for d in docs:
            v_bits = _format_vitals_bits((d.get("scan_meta") or {}).get("vitals"))
            if v_bits:
                lines.append(f"• {d['name']}: " + ", ".join(v_bits))
        alerts = ticket.get("alerts") or []
        if alerts:
            lines.append("Flags:\n" + "\n".join(f"• {a}" for a in alerts))
        if lines:
            return "VITALS & RISK ASSESSMENT:\n" + "\n".join(lines)
        return f"No vital signs parsed from attached files for {ticket.get('patient_name')}. Priority is {ticket.get('priority_level')} (triage {ticket.get('triage_score')}/10). Measure baseline BP, HR, SpO2, and Temp in room."

    if any(k in q for k in ("draft", "summary", "note", "soap", "consult", "final")):
        all_sym = []
        all_med = []
        for d in docs:
            meta = d.get("scan_meta") or {}
            all_sym.extend(meta.get("symptoms") or [])
            all_med.extend(meta.get("medications") or [])
        draft_parts = [
            f"CONSULTATION NOTE DRAFT — {ticket.get('patient_name')}{ticket.get('demo_str') or ''} ({ticket.get('token_number')})",
            f"Chief Complaint / Intake: {ticket.get('chief_complaint') or (', '.join(all_sym) if all_sym else 'Assess presenting symptoms')}",
            f"Attached Evidence Reviewed: {len(docs)} document(s)" + (f" ({', '.join(d['name'] for d in docs)})" if docs else ""),
            f"Assessment / Diagnosis: {ticket.get('up_diag') or 'Pending physician confirmation'}",
            f"Medications / Plan: {ticket.get('up_rx') or ('; '.join(all_med) if all_med else 'Add Rx & follow-up instructions in QR Upgrade panel')}",
        ]
        if ticket.get("combos"):
            draft_parts.append(f"Ordered Packages/Tests: {', '.join(ticket['combos'])}")
        return "\n".join(draft_parts)

    return _build_copilot_brief(dossier)


def _quick_prompts_for_dossier(dossier: Dict[str, Any]) -> List[str]:
    docs = dossier.get("attached_docs") or []
    if not dossier.get("found"):
        return [
            "Which waiting patient has attached files?",
            "Summarize whole database & queue",
            "Which doctors are absent or available?",
            "Show all waiting patients",
        ]
    prompts = [
        f"Analyze all {len(docs)} attached document(s)" if docs else "Review clinical intake & priorities",
        "Check vitals & red flags",
        "List all medications & doses",
        "Draft consultation note & Rx summary",
        "Summarize whole database & queue",
    ]
    return prompts


def _build_short_deterministic_summary(dossier: Dict[str, Any]) -> str:
    ticket = dossier["ticket"]
    docs = dossier["attached_docs"]
    first_sentence_parts = [
        f"{ticket['patient_name']}{ticket.get('demo_str') or ''} ({ticket['token_number']}) is queued for {ticket['department_name']} with {ticket['doctor_name']}",
        f"Priority: {ticket['priority_level']} (triage score {ticket['triage_score']}/10)",
    ]
    if ticket.get("combos"):
        first_sentence_parts.append(f"Selected: {', '.join(ticket['combos'])}")
    sentence_1 = " — ".join(first_sentence_parts) + "."

    second_parts: List[str] = []
    if ticket.get("chief_complaint"):
        second_parts.append(f"Intake note: {ticket['chief_complaint']}")
    if ticket.get("up_diag") or ticket.get("up_notes"):
        diag_bits = [x for x in (ticket.get("up_diag"), ticket.get("up_notes")) if x]
        second_parts.append(f"Recorded notes: {'; '.join(diag_bits)}")
    if docs:
        second_parts.append(f"Attached docs: {'; '.join(d['summary_line'] for d in docs[:3])}")
    elif not second_parts:
        second_parts.append("No prior symptoms or attached documents recorded yet — assess presenting complaints during consultation")
    sentence_2 = ". ".join(second_parts) + "."
    return f"{sentence_1} {sentence_2}"


def _run_ai_summary_sync(ticket_id: str) -> AISummaryResponse:
    dossier = _collect_ticket_dossier(ticket_lookup=ticket_id)
    if not dossier.get("found"):
        raise HTTPException(status_code=404, detail="Ticket not found")

    sys_prompt = (
        "You are a hospital clinical assistant. Write exactly 2 concise, factual sentences for the doctor using ONLY the verified ticket fields below. "
        "CRITICAL: NEVER invent an age, sex, medical history (e.g., hypertension, diabetes, cardiac events), vitals, diagnosis, or surgery not explicitly written in the record. "
        "If an attached prescription is marked handwritten or lacks full OCR text, instruct the doctor to inspect the attached document directly."
    )
    txt, _ = _run_doctor_llm(
        sys_prompt=sys_prompt,
        user_prompt=dossier["context_summary_short"],
        raw_patient_name=dossier["raw_patient_name"],
        raw_doctor_name=dossier["raw_doctor_name"],
        raw_patient_phone=dossier["raw_patient_phone"],
        max_tokens=110,
        allow_local_if_warm=False,
    )
    if txt:
        return AISummaryResponse(summary=txt)
    return AISummaryResponse(summary=_build_short_deterministic_summary(dossier))


def _is_db_or_queue_question(msg_clean: str, dossier_found: bool) -> bool:
    if not dossier_found:
        return True
    q = (msg_clean or "").lower()
    active_clinical_kws = (
        "vital", "bp", "spo2", "pulse", "heart rate", "med", "drug", "rx", "prescription",
        "dose", "attached document", "scan", "ocr", "diagnosis", "draft", "soap", "complaint",
    )
    if any(k in q for k in active_clinical_kws):
        return False
    db_kws = (
        "whole database", "database", "db", "revenue", "billed", "fees",
        "which doctors", "absent", "all waiting", "waiting patient", "departments", "combos",
        "offline backup", "unsynced",
    )
    return any(k in q for k in db_kws)


def _run_doctor_copilot_sync(req: DoctorCopilotChatRequest) -> DoctorCopilotChatResponse:
    from rekovMD.receptionist.receptionist_ai import handle_doctor_db_copilot_query

    dossier = _collect_ticket_dossier(ticket_lookup=req.ticket_id, doctor_id=req.doctor_id)
    msg_clean = (req.message or "").strip()
    is_chat = (req.mode or "").lower() == "chat" and bool(msg_clean)
    quick_prompts = _quick_prompts_for_dossier(dossier)
    history_list = [{"role": m.role, "content": m.content} for m in (req.history or [])]
    waiting_summary = (dossier.get("ticket") or {}).get("queue_waiting_summary") or []

    if not is_chat:
        ai_insight: Optional[str] = None
        backend_used = "verified-dossier-engine"
        tickets_cards: List[Dict[str, Any]] = []
        doctors_cards: List[Dict[str, Any]] = []
        if dossier.get("found"):
            t_info = dossier.get("ticket") or {}
            has_clinical_evidence = bool(
                t_info.get("chief_complaint")
                or dossier.get("attached_docs")
                or t_info.get("up_diag")
                or t_info.get("up_rx")
                or t_info.get("up_notes")
                or t_info.get("combos")
            )
            if has_clinical_evidence:
                sys_prompt = (
                    "You are Qwen, a hospital clinical copilot helping a physician in real time. Using ONLY the verified patient dossier and ALL attached document extracts below, "
                    "write a sharp 3-4 sentence clinical synthesis highlighting: key complaints, notable vitals/medications found across the attached documents, "
                    "potential risks or discrepancies, and recommended immediate examination focus. Never invent clinical history not present in the dossier."
                )
                max_tok = 160
            else:
                sys_prompt = (
                    "You are Qwen, a hospital clinical copilot. No symptoms, vitals, or attached files are recorded yet for [PATIENT]. "
                    "Write 1 short factual reminder telling the doctor to record presenting complaints during exam or attach reports via '+ Attach File'. "
                    "CRITICAL: Do NOT invent any symptoms, diagnoses, vitals, or history."
                )
                max_tok = 55
            insight, backend_used = _run_doctor_llm(
                sys_prompt=sys_prompt,
                user_prompt=dossier["context_full"],
                raw_patient_name=dossier["raw_patient_name"],
                raw_doctor_name=dossier["raw_doctor_name"],
                raw_patient_phone=dossier["raw_patient_phone"],
                max_tokens=max_tok,
                allow_local_if_warm=False,
            )
            if insight and len(insight.strip()) >= 25:
                ai_insight = insight
        else:
            db_brief = handle_doctor_db_copilot_query(
                query="Give a 2-sentence Qwen waiting queue and database readiness overview for the doctor.",
                doctor_id=req.doctor_id,
                doctor_name=req.doctor_name,
                waiting_summary=waiting_summary,
            )
            src = str(db_brief.get("source") or "")
            if src.startswith("qwen+") and db_brief.get("reply"):
                ai_insight = str(db_brief["reply"])
                backend_used = src
            tickets_cards = db_brief.get("tickets") or []
            doctors_cards = db_brief.get("doctors") or []

        reply = _build_copilot_brief(dossier, ai_insight=ai_insight)
        if not dossier.get("found") and ai_insight:
            reply = f"{reply}\n\nQWEN DB & QUEUE INSIGHT:\n{ai_insight.strip()}"

        return DoctorCopilotChatResponse(
            ok=True,
            reply=reply,
            backend=backend_used,
            ticket=dossier["ticket"],
            attached_docs=dossier["attached_docs"],
            quick_prompts=quick_prompts,
            tickets=tickets_cards,
            doctors=doctors_cards,
        )

    # Interactive follow-up question from doctor -> use shared Qwen engine for DB/queue OR clinical dossier
    if _is_db_or_queue_question(msg_clean, bool(dossier.get("found"))):
        db_res = handle_doctor_db_copilot_query(
            query=msg_clean,
            doctor_id=req.doctor_id,
            doctor_name=req.doctor_name,
            waiting_summary=waiting_summary,
            active_ticket_summary=dossier.get("context_summary_short") or "",
            history=history_list,
            model_override=req.model,
        )
        return DoctorCopilotChatResponse(
            ok=True,
            reply=str(db_res.get("reply") or _build_copilot_brief(dossier)),
            backend=str(db_res.get("source") or "verified-dossier-engine"),
            ticket=dossier["ticket"],
            attached_docs=dossier["attached_docs"],
            quick_prompts=quick_prompts,
            tickets=db_res.get("tickets") or [],
            doctors=db_res.get("doctors") or [],
        )

    sys_prompt = (
        "You are Qwen, a hospital AI clinical copilot advising the attending doctor in real time. "
        "Answer the doctor's question directly and thoroughly using ONLY the verified patient dossier and ALL attached document OCR extracts below. "
        "Cite specific attached document names when referencing medications, vitals, symptoms, or lab lines. "
        "CRITICAL: Never fabricate values, past medical history, or tests absent from the record; explicitly note what is missing if the doctor asks for unrecorded data."
    )
    user_payload = (
        f"PATIENT DOSSIER & ALL ATTACHED DOCUMENTS:\n{dossier['context_full']}\n\n"
        f"ATTENDING DOCTOR QUESTION: {msg_clean}"
    )

    ai_reply, backend_used = _run_doctor_llm(
        sys_prompt=sys_prompt,
        user_prompt=user_payload,
        history=history_list,
        raw_patient_name=dossier["raw_patient_name"],
        raw_doctor_name=dossier["raw_doctor_name"],
        raw_patient_phone=dossier["raw_patient_phone"],
        max_tokens=160,
        allow_local_if_warm=False,
        model_override=req.model,
    )
    if ai_reply and len(ai_reply.strip()) >= 30:
        final_reply = ai_reply.strip()
    else:
        final_reply = _build_deterministic_followup(dossier, msg_clean)
        backend_used = "verified-dossier-engine"

    return DoctorCopilotChatResponse(
        ok=True,
        reply=final_reply,
        backend=backend_used,
        ticket=dossier["ticket"],
        attached_docs=dossier["attached_docs"],
        quick_prompts=quick_prompts,
    )


def _attach_doc_to_ticket_and_analyze_sync(
    ticket_id: str,
    file_bytes: bytes,
    filename: str,
    content_type: str,
    doc_type: str,
    doctor_id: Optional[str],
) -> DoctorCopilotChatResponse:
    from app.routers.mobile_session import persist_session_document
    from rekovMD.receptionist.receptionist_router import _merge_ticket_and_session_docs
    from app.services.queue_service import queue_service

    db = SessionLocal()
    try:
        t = _resolve_ticket_row(db, ticket_id, doctor_id=doctor_id)
        if not t:
            raise HTTPException(status_code=404, detail="Ticket not found")
        sid, _ = _merge_ticket_and_session_docs(db, t)
        actual_tid = t.ticket_id
    finally:
        db.close()

    persist_session_document(
        session_id=sid,
        file_bytes=file_bytes,
        filename=filename or "clinical_attachment.jpg",
        content_type=content_type or "application/octet-stream",
        doc_type=doc_type or "clinical_report",
    )

    db2 = SessionLocal()
    try:
        t2 = db2.query(TicketModel).filter(TicketModel.ticket_id == actual_tid).first()
        if t2:
            _merge_ticket_and_session_docs(db2, t2)
    finally:
        db2.close()

    try:
        qt = queue_service.get_ticket(actual_tid)
        if qt:
            queue_service._sync_archive_snapshot(qt)
    except Exception:
        pass

    return _run_doctor_copilot_sync(
        DoctorCopilotChatRequest(
            ticket_id=actual_tid,
            doctor_id=doctor_id,
            mode="brief",
        )
    )


@router.get("/summary/{ticket_id}", response_model=AISummaryResponse)
async def get_ai_summary(ticket_id: str):
    """Generate a strictly grounded clinical brief for the Doctor Desk (no hallucination, fast fallback)."""
    return await run_in_threadpool(_run_ai_summary_sync, ticket_id)


@router.post("/doctor-copilot", response_model=DoctorCopilotChatResponse)
async def doctor_copilot_chat(request: DoctorCopilotChatRequest):
    """Real-time Doctor Desk AI Copilot that automatically attaches and analyzes all patient documents."""
    return await run_in_threadpool(_run_doctor_copilot_sync, request)


@router.post("/doctor-copilot/upload", response_model=DoctorCopilotChatResponse)
async def doctor_copilot_upload_attachment(
    ticket_id: str = Form(...),
    file: UploadFile = File(...),
    doc_type: str = Form(default="clinical_report"),
    doctor_id: Optional[str] = Form(default=None),
):
    """Attach an extra report/prescription from Doctor AI Copilot and immediately re-analyze all docs."""
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    return await run_in_threadpool(
        _attach_doc_to_ticket_and_analyze_sync,
        ticket_id,
        raw,
        file.filename or "attachment.jpg",
        file.content_type or "application/octet-stream",
        doc_type,
        doctor_id,
    )


class ParseIdentityRequest(BaseModel):
    text: str
    field: str  # "name" or "phone"

class ParseIdentityResponse(BaseModel):
    extracted: str

@router.post("/parse_identity", response_model=ParseIdentityResponse)
def parse_identity(request: ParseIdentityRequest):
    """Use AI to extract name or phone from natural language spoken text."""
    hf_api_token = (
        settings.CONFIG.get("hf_token")
        or settings.CONFIG.get("HF_TOKEN")
        or getattr(settings, "HF_TOKEN", "")
        or os.getenv("HF_API_TOKEN")
        or os.getenv("HUGGINGFACE_API_KEY")
        or os.getenv("HF_TOKEN")
    )

    if request.field == "name":
        system_prompt = (
            "Extract ONLY the person's full name from the input text. "
            "Output NOTHING else. No conversational filler, no punctuation. "
            "If the user spells it out or adds words like 'my name is', remove them.\n"
            "Examples:\n"
            "'my name is john wick' -> 'John Wick'\n"
            "'I am Alice' -> 'Alice'\n"
            "'john d o e' -> 'John Doe'"
        )
    else:
        system_prompt = (
            "Extract ONLY the 10-digit phone number from the text. "
            "Output NOTHING else. No spaces, no symbols."
        )

    if hf_api_token and len(hf_api_token) > 10 and not hf_api_token.startswith("YOUR_"):
        API_URL = "https://router.huggingface.co/v1/chat/completions"
        headers = {
            "Authorization": f"Bearer {hf_api_token}",
            "Content-Type": "application/json"
        }

        qwen_models = [
            "Qwen/Qwen2.5-72B-Instruct",
            "Qwen/Qwen2.5-Coder-32B-Instruct"
        ]

        for model_name in qwen_models:
            try:
                response = requests.post(API_URL, headers=headers, json={
                    "model": model_name,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": request.text}
                    ],
                    "max_tokens": 30,
                    "temperature": 0.1
                }, timeout=5)

                if response.status_code == 200:
                    result = response.json()
                    choices = result.get("choices", [])
                    if choices and "message" in choices[0] and "content" in choices[0]["message"]:
                        extracted = choices[0]["message"]["content"].strip()
                        if request.field == "phone":
                            import re
                            digits = re.sub(r"\D", "", extracted)
                            extracted = digits if len(digits) == 10 else ""
                        return ParseIdentityResponse(extracted=extracted)
            except Exception as e:
                print(f"[AI Parse Identity] Error with {model_name}: {e}")

    # Offline local Qwen fallback before regex fallback
    try:
        from app.services.ai_voice.llm_brain import generate_llm_reply
        local_ext, _ = generate_llm_reply(
            system_prompt=system_prompt,
            history=[],
            user_message=request.text,
            hf_token="",
            offline_only=True,
        )
        if local_ext:
            extracted = local_ext.strip().strip("'\"")
            if request.field == "phone":
                import re
                digits = re.sub(r"\D", "", extracted)
                if len(digits) == 10:
                    return ParseIdentityResponse(extracted=digits)
            elif extracted and len(extracted.split()) <= 5:
                return ParseIdentityResponse(extracted=extracted)
    except Exception as local_err:
        print(f"[AI Parse Identity] Local Qwen fallback error: {local_err}")

    # Fallback if both fail
    if request.field == "phone":
        import re
        digits = re.sub(r"\D", "", request.text)
        return ParseIdentityResponse(extracted=digits if len(digits) == 10 else "")
    return ParseIdentityResponse(extracted=request.text)


import threading
import time as _time
from app.core.database import DATA_DIR as _REKOV_DATA_DIR

_FLUID_STATE_LOCK = threading.Lock()
_FLUID_STATE_PATH = Path(_REKOV_DATA_DIR) / "fluid_ai_state.json"


@router.get("/models")
def get_fluid_models():
    """Return real-time AI model catalog and currently selected Fluid AI model."""
    from app.services.ai_voice import llm_brain

    return {
        "active_model": llm_brain.get_runtime_model_selection(),
        "ai_mode": llm_brain.get_active_ai_mode(),
        "models": llm_brain.list_available_models(),
    }


@router.put("/models/select")
def select_fluid_model(body: FluidModelSelectRequest):
    """Switch Fluid AI runtime model immediately across Receptionist and Doctor consultations."""
    from app.services.ai_voice import llm_brain

    chosen = llm_brain.set_runtime_model_selection(body.model_id)
    return {
        "ok": True,
        "active_model": chosen,
        "ai_mode": llm_brain.get_active_ai_mode(),
        "models": llm_brain.list_available_models(),
    }


@router.get("/fluid-state")
def get_fluid_ai_state():
    """Read cross-domain persisted Fluid AI chat history and active model state."""
    with _FLUID_STATE_LOCK:
        if _FLUID_STATE_PATH.is_file():
            try:
                data = json.loads(_FLUID_STATE_PATH.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
    from app.services.ai_voice import llm_brain

    return {
        "activeSessionId": "",
        "selectedModelId": llm_brain.get_runtime_model_selection(),
        "sessions": [],
        "updatedAt": 0,
    }


@router.put("/fluid-state")
def put_fluid_ai_state(body: FluidStateSyncRequest):
    """Persist cross-domain Fluid AI chat history so Ask Agent stays synced across origins and tabs."""
    from app.services.ai_voice import llm_brain

    if body.selectedModelId:
        llm_brain.set_runtime_model_selection(body.selectedModelId)

    trimmed_sessions = []
    for sess in (body.sessions or [])[:30]:
        if not isinstance(sess, dict):
            continue
        msgs = [
            {
                "id": str(m.get("id") or ""),
                "role": "assistant" if m.get("role") == "assistant" else "user",
                "content": str(m.get("content") or "")[:4000],
                "source": str(m.get("source") or ""),
                "timestamp": str(m.get("timestamp") or ""),
            }
            for m in (sess.get("messages") or [])[-60:]
            if isinstance(m, dict)
        ]
        trimmed_sessions.append({
            "id": str(sess.get("id") or ""),
            "title": str(sess.get("title") or "Session")[:120],
            "domain": str(sess.get("domain") or "receptionist")[:40],
            "modelId": str(sess.get("modelId") or body.selectedModelId or "auto")[:120],
            "updatedAt": int(sess.get("updatedAt") or int(_time.time() * 1000)),
            "messages": msgs,
        })

    payload = {
        "activeSessionId": str(body.activeSessionId or ""),
        "selectedModelId": str(body.selectedModelId or "auto"),
        "sessions": trimmed_sessions,
        "updatedAt": float(body.updatedAt or (_time.time() * 1000)),
    }
    with _FLUID_STATE_LOCK:
        _FLUID_STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = _FLUID_STATE_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        tmp.replace(_FLUID_STATE_PATH)
    return {"ok": True, **payload}
