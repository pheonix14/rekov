import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests
from fastapi import APIRouter, HTTPException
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


def _load_or_scan_doc_meta(doc: Dict[str, Any], session_id: Optional[str]) -> Dict[str, Any]:
    existing = doc.get("scan_meta")
    if isinstance(existing, dict) and existing:
        return existing
    name = os.path.basename(str(doc.get("name") or "").strip())
    local_path_raw = str(doc.get("local_path") or "").strip()
    rekov_dir = Path(__file__).resolve().parents[2]
    candidates: List[Path] = []
    if local_path_raw:
        candidates.append(Path(local_path_raw))
    if session_id and name:
        safe_sid = re.sub(r"[^a-zA-Z0-9._\-]", "", session_id)
        if safe_sid:
            candidates.append(rekov_dir / "data" / "patient_docs" / safe_sid / name)

    target: Optional[Path] = next((p for p in candidates if p.is_file()), None)
    if not target:
        return {}

    cache_path = target.with_name(target.name + ".scan_cache.json")
    if cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            if isinstance(cached, dict):
                return cached
        except Exception:
            pass

    try:
        if target.stat().st_size > 6 * 1024 * 1024:
            return {}
        from app.services.document_scanner import build_compact_scan_summary, scan_document_bytes

        raw_bytes = target.read_bytes()
        scanned = scan_document_bytes(file_bytes=raw_bytes, filename=target.name, content_type="")
        compact = build_compact_scan_summary(scanned)
        if compact:
            try:
                cache_path.write_text(json.dumps(compact, ensure_ascii=False, indent=2), encoding="utf-8")
            except Exception:
                pass
        return compact
    except Exception:
        return {}


@router.get("/summary/{ticket_id}", response_model=AISummaryResponse)
def get_ai_summary(ticket_id: str):
    """Generate a strictly grounded clinical brief for the Doctor Desk (no hallucination, fast fallback)."""
    resolved_id = ticket_id
    try:
        from DD.receipt_upgrade_service import parse_receipt_qr_payload
        from app.services.queue_service import queue_service

        parsed = parse_receipt_qr_payload(ticket_id)
        for cand in (parsed.get("candidates") or [ticket_id]):
            matched = queue_service.get_ticket(str(cand))
            if matched:
                resolved_id = matched.ticket_id
                break
    except Exception:
        pass

    db = SessionLocal()
    try:
        ticket = db.query(TicketModel).filter(TicketModel.ticket_id == resolved_id).first()
        if not ticket:
            ticket = db.query(TicketModel).filter(TicketModel.token_number == resolved_id).first()
        if not ticket:
            raise HTTPException(status_code=404, detail="Ticket not found")

        p_age = getattr(ticket, "patient_age", None)
        p_gender = getattr(ticket, "patient_gender", None)
        p_session = getattr(ticket, "session_id", None)
        attached_docs: List[Dict[str, Any]] = [
            d for d in _parse_json_list(getattr(ticket, "attached_docs", None)) if isinstance(d, dict)
        ]

        rekov_dir = Path(__file__).resolve().parents[2]
        arch_path = rekov_dir / "data" / "receptionist" / "tickets" / f"{ticket.ticket_id}.json"
        if arch_path.is_file():
            try:
                arch = json.loads(arch_path.read_text(encoding="utf-8"))
                if isinstance(arch, dict):
                    if p_age is None and arch.get("patient_age") is not None:
                        p_age = arch.get("patient_age")
                    if not p_gender and arch.get("patient_gender"):
                        p_gender = arch.get("patient_gender")
                    if not p_session and arch.get("session_id"):
                        p_session = arch.get("session_id")
                    if not attached_docs and isinstance(arch.get("attached_docs"), list):
                        attached_docs = [d for d in arch["attached_docs"] if isinstance(d, dict)]
            except Exception:
                pass

        chief_complaint = ""
        session_docs_by_name: Dict[str, Dict[str, Any]] = {}
        if p_session:
            ms = db.query(MobileSession).filter(MobileSession.session_id == p_session).first()
            if ms:
                chief_complaint = str(getattr(ms, "chief_complaint", "") or "").strip()
                if p_age is None and getattr(ms, "patient_age", None) is not None:
                    p_age = ms.patient_age
                if not p_gender and getattr(ms, "patient_gender", None):
                    p_gender = ms.patient_gender
                for sd in _parse_json_list(getattr(ms, "documents", None)):
                    if isinstance(sd, dict) and sd.get("name"):
                        session_docs_by_name[str(sd["name"])] = sd
                if not attached_docs and session_docs_by_name:
                    attached_docs = list(session_docs_by_name.values())

        up_diag = up_rx = up_notes = ""
        try:
            from DD.receipt_upgrade_service import load_upgraded_receipt

            up = load_upgraded_receipt(ticket.ticket_id) or {}
            up_diag = str(up.get("diagnosis") or "").strip()
            up_rx = str(up.get("prescription") or "").strip()
            up_notes = str(up.get("doctor_notes") or "").strip()
        except Exception:
            pass

        combos = [str(c).strip() for c in _parse_json_list(ticket.combos_selected) if str(c).strip()]

        doc_summaries: List[str] = []
        for idx, raw_doc in enumerate(attached_docs[:3]):
            doc = dict(raw_doc)
            dname = str(doc.get("name") or f"document_{idx + 1}")
            if not doc.get("scan_meta") and dname in session_docs_by_name:
                if session_docs_by_name[dname].get("scan_meta"):
                    doc["scan_meta"] = session_docs_by_name[dname]["scan_meta"]
            meta = _load_or_scan_doc_meta(doc, p_session) if idx == 0 or doc.get("scan_meta") else (doc.get("scan_meta") or {})
            bits: List[str] = []
            if meta.get("document_type"):
                bits.append(str(meta["document_type"]))
            elif doc.get("type"):
                bits.append(str(doc["type"]))
            src_bits = [str(meta[k]) for k in ("clinic_name", "doctor_name") if meta.get(k)]
            if src_bits:
                bits.append("source: " + " / ".join(src_bits))
            if meta.get("doc_patient_name"):
                bits.append(f"name on slip: {meta['doc_patient_name']}")
            if isinstance(meta.get("vitals"), dict) and meta["vitals"]:
                v = meta["vitals"]
                v_bits: List[str] = []
                if v.get("systolic_bp") and v.get("diastolic_bp"):
                    v_bits.append(f"BP {v['systolic_bp']}/{v['diastolic_bp']}")
                if v.get("heart_rate"):
                    v_bits.append(f"HR {v['heart_rate']} bpm")
                if v.get("spo2"):
                    v_bits.append(f"SpO2 {v['spo2']}%")
                if v.get("temperature_c"):
                    v_bits.append(f"Temp {v['temperature_c']}°C")
                if v_bits:
                    bits.append("vitals: " + ", ".join(v_bits))
            if meta.get("symptoms"):
                bits.append("symptoms: " + ", ".join(str(s) for s in meta["symptoms"][:4]))
            if meta.get("needs_review"):
                bits.append("handwritten — inspect attached image directly")
            detail = "; ".join(bits) if bits else "attached file available for review"
            doc_summaries.append(f"{dname} ({detail})")

        demo_bits: List[str] = []
        if p_age is not None:
            demo_bits.append(f"{p_age} yrs")
        gen_lbl = _format_gender(p_gender)
        if gen_lbl:
            demo_bits.append(gen_lbl)
        demo_str = f" ({', '.join(demo_bits)})" if demo_bits else ""

        context_lines = [
            f"Token: {ticket.token_number}",
            f"Patient: {ticket.patient_name}{demo_str}",
            f"Department: {ticket.department_name or 'General Medicine'}",
            f"Doctor: {ticket.doctor_name or 'Duty Specialist'}",
            f"Room: {ticket.room_number or 'Assigned Room'}",
            f"Priority: {ticket.priority_level or 'STANDARD'} (Triage Score: {int(ticket.triage_score or 1)}/10)",
            f"Selected Packages/Tests: {', '.join(combos) if combos else 'None'}",
            f"Chief Complaint / Intake Notes: {chief_complaint or 'Not recorded at intake'}",
            f"Attached Documents: {' | '.join(doc_summaries) if doc_summaries else 'None'}",
        ]
        if ticket.promotion_note:
            context_lines.append(f"Queue Note: {ticket.promotion_note}")
        if up_diag:
            context_lines.append(f"Recorded Diagnosis: {up_diag}")
        if up_rx:
            context_lines.append(f"Recorded Prescription: {up_rx}")
        if up_notes:
            context_lines.append(f"Doctor Notes: {up_notes}")

        try:
            from app.services.ai_voice.llm_brain import _in_cooldown, _set_cooldown, get_active_ai_mode
        except Exception:
            _in_cooldown = lambda _p: False  # noqa: E731
            _set_cooldown = lambda _p, _s=300.0: None  # noqa: E731
            get_active_ai_mode = lambda: "huggingface"  # noqa: E731

        ai_mode = get_active_ai_mode()
        masked_context = "\n".join(context_lines).replace(str(ticket.patient_name or ""), "[PATIENT]")
        if ticket.patient_phone:
            masked_context = masked_context.replace(str(ticket.patient_phone), "[PHONE]")

        sys_prompt = (
            "You are a hospital clinical assistant. Write exactly 2 concise, factual sentences for the doctor using ONLY the verified ticket fields below. "
            "CRITICAL: NEVER invent an age, sex, medical history (e.g., hypertension, diabetes, cardiac events), vitals, diagnosis, or surgery not explicitly written in the record. "
            "If an attached prescription is marked handwritten or lacks full OCR text, instruct the doctor to inspect the attached document directly."
        )
        messages = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": masked_context},
        ]

        if ai_mode != "simple":
            cloud_candidates = []
            groq_key = _cfg_or_env("GROQ_API_KEY", "groq_api_key")
            if groq_key and not _in_cooldown("groq"):
                cloud_candidates.append(("groq", "https://api.groq.com/openai/v1/chat/completions", groq_key, os.getenv("GROQ_MODEL", "llama-3.1-8b-instant")))
            openai_key = _cfg_or_env("OPENAI_API_KEY", "openai_api_key")
            if openai_key and not _in_cooldown("openai"):
                cloud_candidates.append(("openai", "https://api.openai.com/v1/chat/completions", openai_key, os.getenv("OPENAI_MODEL", "gpt-4o-mini")))
            openrouter_key = _cfg_or_env("OPENROUTER_API_KEY", "openrouter_api_key")
            if openrouter_key and not _in_cooldown("openrouter"):
                cloud_candidates.append(("openrouter", "https://openrouter.ai/api/v1/chat/completions", openrouter_key, os.getenv("OPENROUTER_MODEL", "qwen/qwen-2.5-7b-instruct")))
            hf_token = _cfg_or_env("hf_token", "HF_TOKEN", "HF_API_TOKEN", "HUGGINGFACE_API_KEY")
            if ai_mode != "local" and hf_token and len(hf_token) > 10 and not _in_cooldown("hf"):
                cloud_candidates.append(("hf", "https://router.huggingface.co/v1/chat/completions", hf_token, "Qwen/Qwen2.5-72B-Instruct"))

            for prov, url, key, model_name in cloud_candidates:
                try:
                    resp = requests.post(
                        url,
                        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                        json={"model": model_name, "messages": messages, "max_tokens": 110, "temperature": 0.1},
                        timeout=3.0,
                    )
                    if resp.status_code == 200:
                        choices = resp.json().get("choices") or []
                        txt = ((choices[0].get("message") or {}).get("content") or "").strip() if choices else ""
                        if txt:
                            return AISummaryResponse(summary=txt.replace("[PATIENT]", ticket.patient_name or "Patient"))
                    elif resp.status_code in (401, 402, 403):
                        _set_cooldown(prov, 3600.0 if resp.status_code == 402 else 300.0)
                    else:
                        _set_cooldown(prov, 30.0)
                except Exception as exc:
                    print(f"[AI Summary] {prov}/{model_name} failed: {exc}")
                    _set_cooldown(prov, 30.0)

        first_sentence_parts = [
            f"{ticket.patient_name}{demo_str} ({ticket.token_number}) is queued for {ticket.department_name or 'General Medicine'} with {ticket.doctor_name or 'Duty Specialist'}",
            f"Priority: {ticket.priority_level or 'STANDARD'} (triage score {int(ticket.triage_score or 1)}/10)",
        ]
        if combos:
            first_sentence_parts.append(f"Selected: {', '.join(combos)}")
        sentence_1 = " — ".join(first_sentence_parts) + "."

        second_parts: List[str] = []
        if chief_complaint:
            second_parts.append(f"Intake note: {chief_complaint}")
        if up_diag or up_notes:
            diag_bits = [x for x in (up_diag, up_notes) if x]
            second_parts.append(f"Recorded notes: {'; '.join(diag_bits)}")
        if doc_summaries:
            second_parts.append(f"Attached docs: {'; '.join(doc_summaries)}")
        elif not second_parts:
            second_parts.append("No prior symptoms or attached documents recorded yet — assess presenting complaints during consultation")
        sentence_2 = ". ".join(second_parts) + "."

        return AISummaryResponse(summary=f"{sentence_1} {sentence_2}")

    finally:
        db.close()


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
