"""
ritmo/ticketflow.py
====================
Canonical ticket booking, catalog, AI chat bridge, and receipt/QR pipeline for CLI.
Mirrors the Web UI (Next.js + FastAPI `rekov/app/`) 1:1:
  - Uses the live Web UI API (http://localhost:3000/api/v1 or :4040/api/v1) when running,
    or imports `rekov/app/services/queue_service.py`, `pdf_service.py`, `storage_service.py`,
    `sync_service.py`, and `ai_voice/voice_service.py` directly when standalone.
  - Produces the EXACT same ticket IDs (`tck-...`), token numbers (`GEN-101`, `CARD-101`, ...),
    doctor assignments, room numbers, triage scores, priority levels, fees, PDFs, QR payloads,
    and Digital Ticket Card output as the Web UI.
"""

from __future__ import annotations

import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
REKOV_DIR = ROOT_DIR / "rekov"

for _p in (str(ROOT_DIR), str(REKOV_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)


# ── Config & Environment ──────────────────────────────────────────────────────

def _load_config() -> dict:
    for p in (ROOT_DIR / "config.json", REKOV_DIR / "config.json"):
        if p.exists():
            try:
                return json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                pass
    return {}


def _bootstrap_env() -> None:
    cfg = _load_config()
    sb = cfg.get("supabase", {}) if isinstance(cfg.get("supabase"), dict) else {}
    url = sb.get("url") or cfg.get("SUPABASE_URL") or os.environ.get("SUPABASE_URL", "")
    key = sb.get("key") or cfg.get("SUPABASE_KEY") or os.environ.get("SUPABASE_KEY", "")
    if url:
        os.environ.setdefault("SUPABASE_URL", url)
    if key:
        os.environ.setdefault("SUPABASE_KEY", key)
    hf = (
        cfg.get("hf_token")
        or cfg.get("HF_TOKEN")
        or os.environ.get("HF_TOKEN", "")
        or os.environ.get("HF_API_TOKEN", "")
    )
    if hf:
        os.environ.setdefault("HF_TOKEN", hf)
        os.environ.setdefault("HF_API_TOKEN", hf)
        os.environ.setdefault("HUGGINGFACE_API_KEY", hf)


_bootstrap_env()


def _sb_creds() -> tuple[str, str]:
    cfg = _load_config()
    sb = cfg.get("supabase", {}) if isinstance(cfg.get("supabase"), dict) else {}
    url = sb.get("url") or cfg.get("SUPABASE_URL") or os.environ.get("SUPABASE_URL", "")
    key = sb.get("key") or cfg.get("SUPABASE_KEY") or os.environ.get("SUPABASE_KEY", "")
    if "YOUR_PROJECT" in str(url) or "YOUR_SUPABASE" in str(key):
        return "", ""
    return str(url).strip(), str(key).strip()


# ── Live Web UI API Bridge (with direct service fallback) ─────────────────────

def _detect_api_base() -> Optional[str]:
    """Return running Web UI / FastAPI base URL if reachable, else None."""
    env_url = os.environ.get("NEXT_PUBLIC_API_URL", "").strip().rstrip("/")
    candidates = []
    if env_url:
        candidates.append(env_url)
    for base in ("http://127.0.0.1:3000/api/v1", "http://127.0.0.1:4040/api/v1"):
        if base not in candidates:
            candidates.append(base)

    for base in candidates:
        try:
            req = urllib.request.Request(f"{base}/health", method="GET")
            with urllib.request.urlopen(req, timeout=0.45) as resp:
                if resp.status == 200:
                    return base
        except Exception:
            continue
    return None


def _api_json(
    method: str,
    path: str,
    payload: Optional[dict] = None,
    api_base: Optional[str] = None,
    timeout: float = 8.0,
) -> Optional[Any]:
    base = api_base or _detect_api_base()
    if not base:
        return None
    url = f"{base}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}
    except Exception:
        return None


def _get_queue_service():
    from app.services.queue_service import queue_service
    return queue_service


def _schema_to_dict(obj: Any) -> dict:
    if isinstance(obj, dict):
        return obj
    if hasattr(obj, "model_dump"):
        return obj.model_dump()
    if hasattr(obj, "dict"):
        return obj.dict()
    return dict(obj.__dict__)


# ── Canonical Web UI Catalog Functions ────────────────────────────────────────

def get_departments() -> list[dict]:
    """Return the exact same department list as Web UI `/api/v1/kiosk/departments`."""
    live = _api_json("GET", "/kiosk/departments")
    if isinstance(live, list) and live:
        return live
    qs = _get_queue_service()
    return [_schema_to_dict(d) for d in qs.departments.values()]


def get_doctors(department_id: Optional[str] = None) -> list[dict]:
    """Return the exact same doctor list as Web UI `/api/v1/kiosk/doctors`."""
    qs_path = f"/kiosk/doctors?department_id={urllib.parse.quote(department_id)}" if department_id else "/kiosk/doctors"
    live = _api_json("GET", qs_path)
    if isinstance(live, list):
        return live
    qs = _get_queue_service()
    docs = [_schema_to_dict(d) for d in qs.doctors.values()]
    if department_id:
        docs = [d for d in docs if d.get("department_id") == department_id]
    return docs


def get_combos() -> list[dict]:
    """Return the exact same health combo packages as Web UI `/api/v1/kiosk/combos`."""
    live = _api_json("GET", "/kiosk/combos")
    if isinstance(live, list):
        return live
    qs = _get_queue_service()
    return [_schema_to_dict(c) for c in qs.health_combos.values()]


def get_queue_board() -> dict:
    """Return the exact same live queue board as Web UI `/api/v1/queue/board`."""
    live = _api_json("GET", "/queue/board")
    if isinstance(live, dict) and "waiting_queue" in live:
        return live
    qs = _get_queue_service()
    return _schema_to_dict(qs.get_queue_board())


def send_voice_chat(
    session_id: Optional[str],
    message: str,
    screen_context: Optional[dict] = None,
) -> dict:
    """Call the exact same AI Voice Assistant endpoint/service as the Web UI."""
    payload = {
        "session_id": session_id,
        "message": message,
        "screen_context": screen_context or {"page": "/cli", "step": "CLI Assistant"},
    }
    live = _api_json("POST", "/ai_voice/chat", payload=payload, timeout=20.0)
    if isinstance(live, dict) and "reply" in live:
        return live

    from app.services.ai_voice.voice_service import generate_voice_response
    return generate_voice_response(session_id, message, screen_context=payload["screen_context"])


def _resolve_dept(dept_raw: str) -> tuple[str, str]:
    """Resolve department ID and canonical name from live Web UI department catalog."""
    depts = get_departments()
    key = (dept_raw or "dep_gen").strip().lower()

    # Exact id, code, or name match
    for d in depts:
        if key in (
            str(d.get("id", "")).lower(),
            str(d.get("code", "")).lower(),
            str(d.get("name", "")).lower(),
        ):
            return d["id"], d["name"]

    # Common aliases
    aliases = {
        "general": "dep_gen", "gen": "dep_gen", "medicine": "dep_gen",
        "cardio": "dep_card", "heart": "dep_card",
        "ped": "dep_ped", "pediatric": "dep_ped", "child": "dep_ped",
        "ortho": "dep_ortho", "bone": "dep_ortho",
        "neuro": "dep_neuro", "brain": "dep_neuro",
        "eye": "dep_ophta", "dep_eye": "dep_ophta", "ophta": "dep_ophta", "ophthalmology": "dep_ophta",
        "ent": "dep_ent",
        "derm": "dep_derm", "skin": "dep_derm",
        "gyn": "dep_gyn", "gynae": "dep_gyn", "gynaecology": "dep_gyn",
        "gastro": "dep_gastro", "stomach": "dep_gastro",
        "onc": "dep_onc", "oncology": "dep_onc",
        "pulm": "dep_pulm", "lungs": "dep_pulm",
        "psy": "dep_psych", "dep_psy": "dep_psych", "psych": "dep_psych",
        "uro": "dep_uro", "kidney": "dep_uro",
        "pharm": "dep_pharm", "pharmacy": "dep_pharm", "rx": "dep_pharm",
        "emg": "dep_emg", "emergency": "dep_emg",
    }
    if key in aliases:
        target = aliases[key]
        for d in depts:
            if d.get("id") == target:
                return d["id"], d["name"]

    # Substring fallback
    for d in depts:
        dname = str(d.get("name", "")).lower()
        did = str(d.get("id", "")).lower()
        if key in dname or dname in key or key in did:
            return d["id"], d["name"]

    for d in depts:
        if d.get("id") == "dep_gen":
            return d["id"], d["name"]
    return ("dep_gen", "General Medicine")


# ── Web UI URL & Receipt Helpers (matching DigitalTicketCard.tsx) ─────────────

def build_receipt_url(ticket: dict, host: str = "http://localhost:3000") -> str:
    """
    Build the exact same `/receipt?id=...&d=...` URL as Web UI `DigitalTicketCard.tsx`
    `buildReceiptUrl(ticket)`.
    """
    tid = ticket.get("ticket_id", "UNKNOWN")
    compact = {
        "id": tid,
        "tk": ticket.get("token_number") or ticket.get("token", ""),
        "pn": ticket.get("patient_name") or ticket.get("patient", "Patient"),
        "dp": ticket.get("department_name") or ticket.get("dept_name", "General Medicine"),
        "dr": ticket.get("doctor_name") or "Duty Specialist",
        "rm": ticket.get("room_number") or "Desk A",
        "ec": ticket.get("estimated_call_time") or "~5-10 mins",
        "pl": ticket.get("priority_level") or "STANDARD",
        "fee": float(ticket.get("total_fee", ticket.get("fee", 35.0)) or 0.0),
        "st": ticket.get("status") or "WAITING",
    }
    try:
        raw_json = json.dumps(compact, ensure_ascii=False, separators=(",", ":"))
        encoded = base64.b64encode(raw_json.encode("utf-8")).decode("ascii")
        return f"{host.rstrip('/')}/receipt?id={urllib.parse.quote(str(tid))}&d={urllib.parse.quote(encoded)}"
    except Exception:
        return f"{host.rstrip('/')}/receipt?id={urllib.parse.quote(str(tid))}"


def format_ticket_receipt_message(ticket: dict, qr_url: str = "") -> str:
    """
    Exact Python port of Web UI `DigitalTicketCard.tsx`'s `formatTicketReceiptMessage()`.
    """
    doc = str(ticket.get("doctor_name") or "").strip()
    doc_name = (doc if doc.startswith("Dr.") else f"Dr. {doc}") if doc else ""
    room = str(ticket.get("room_number") or "").strip()
    room_str = (room if room.lower().startswith("room") else f"Room {room}") if room else ""
    token_num = ticket.get("token_number") or ticket.get("token", "")
    parts = [p for p in (f"Token: {token_num}", doc_name, room_str) if p]
    ctx = " | ".join(parts)
    href = qr_url or build_receipt_url(ticket)
    return f"Here is your digital receipt ({ctx}). Click [DOWNLOAD PDF]({href}) to save it."


def normalize_ticket_dict(ticket: dict, age: Any = "", supabase_synced: bool = False, message: str = "") -> dict:
    """Return a dict containing all Web UI `QueueTicket` fields + CLI convenience aliases."""
    tid = ticket.get("ticket_id", "")
    token = ticket.get("token_number") or ticket.get("token", "")
    dept_id = ticket.get("department_id", "dep_gen")
    dept_name = ticket.get("department_name") or ticket.get("dept_name", "General Medicine")
    doc_id = ticket.get("doctor_id")
    doc_name = str(ticket.get("doctor_name") or "Duty Specialist").strip()
    if doc_name and doc_name != "Duty Specialist" and not doc_name.startswith("Dr."):
        doc_name = f"Dr. {doc_name}"
    room_num = str(ticket.get("room_number") or "Desk A").strip()
    if room_num and room_num.isdigit():
        room_num = f"Room {room_num}"
    pname = ticket.get("patient_name") or ticket.get("patient", "Guest Patient")
    phone = ticket.get("patient_phone") or ticket.get("phone") or ""
    status = ticket.get("status") or "WAITING"
    priority = ticket.get("priority_level") or "STANDARD"
    triage_score = int(ticket.get("triage_score", 1) or 1)
    combos = ticket.get("combos_selected") or []
    total_fee = float(ticket.get("total_fee", ticket.get("fee", 35.0)) or 0.0)
    created_at = ticket.get("created_at") or ""
    est_call = ticket.get("estimated_call_time") or "~5-10 mins"
    pdf_url = ticket.get("receipt_pdf_url") or ""
    if pdf_url and "YOUR_PROJECT" in str(pdf_url):
        pdf_url = ""

    return {
        "ok": bool(tid and token),
        "ticket_id": tid,
        "token_number": token,
        "token": token,
        "department_id": dept_id,
        "department_name": dept_name,
        "dept_name": dept_name,
        "doctor_id": doc_id,
        "doctor_name": doc_name,
        "room_number": room_num,
        "patient_name": pname,
        "patient": pname,
        "patient_phone": phone,
        "phone": phone,
        "age": age,
        "status": status,
        "priority_level": priority,
        "triage_score": triage_score,
        "combos_selected": combos,
        "total_fee": total_fee,
        "fee": total_fee,
        "created_at": created_at,
        "estimated_call_time": est_call,
        "receipt_pdf_url": pdf_url or None,
        "supabase_synced": supabase_synced,
        "message": message or f"Ticket {token} booked",
    }


# ── ASCII QR Code Renderer ────────────────────────────────────────────────────

def ascii_qr(data_url: str, width: int = 35) -> list[str]:
    """Render a QR code as compact Unicode half-block ASCII lines for terminal."""
    try:
        import qrcode
        qr = qrcode.QRCode(
            version=None,
            error_correction=qrcode.constants.ERROR_CORRECT_L,
            box_size=1,
            border=2,
        )
        qr.add_data(data_url)
        qr.make(fit=True)
        matrix = qr.modules

        lines = []
        for r in range(0, len(matrix), 2):
            row_top = matrix[r]
            row_bot = matrix[r + 1] if r + 1 < len(matrix) else [False] * len(row_top)
            line = ""
            for t, b in zip(row_top, row_bot):
                if t and b:
                    line += "█"
                elif t and not b:
                    line += "▀"
                elif not t and b:
                    line += "▄"
                else:
                    line += " "
            lines.append(line)
        return lines
    except Exception:
        return []


def print_ascii_qr(data_url: str, label: str = "Scan QR to open this digital receipt"):
    lines = ascii_qr(data_url)
    if not lines:
        return
    w = len(lines[0]) + 4
    print("  +" + "-" * w + "+")
    for ln in lines:
        print("  |  " + ln + "  |")
    print("  +" + "-" * w + "+")
    print(f"  {label:^{w + 2}}")


# ── 1. BOOK TICKET (100% Web UI Parity via API or queue_service) ──────────────

def is_valid_10_digit_phone(val: str) -> bool:
    """Return True iff trimmed val is strictly 10 ASCII digits."""
    clean = (val or "").strip()
    return len(clean) == 10 and all("0" <= c <= "9" for c in clean)


def normalize_10_digit_phone(val: str, default: str = "0000000000") -> str:
    """Return val trimmed if valid 10-digit phone, else default."""
    clean = (val or "").strip()
    return clean if is_valid_10_digit_phone(clean) else default


def _parse_int(val: Any, default: int) -> int:
    try:
        return int(float(str(val).strip()))
    except Exception:
        return default


def book_ticket(action_data: dict) -> dict:
    """
    Book a ticket using the exact same backend pipeline as Web UI (`/api/v1/kiosk/ticket`
    or `queue_service.create_ticket`).
    """
    dept_raw = action_data.get("department_id") or action_data.get("dept_id") or action_data.get("dept", "dep_gen")
    dept_id, _ = _resolve_dept(str(dept_raw))

    doctor_id = action_data.get("doctor_id") or None
    combo_ids = action_data.get("combo_package_ids") or action_data.get("combos") or []
    if isinstance(combo_ids, str):
        combo_ids = [c.strip() for c in combo_ids.split(",") if c.strip()]

    pname = str(action_data.get("patient_name") or action_data.get("name") or "Guest Patient").strip()
    if pname.lower() in ("", "patient", "<name>", "unknown", "none", "guest"):
        pname = "Guest Patient"

    raw_phone = str(action_data.get("phone") or action_data.get("patient_phone") or "").strip()
    phone = normalize_10_digit_phone(raw_phone, default="0000000000")
    age = _parse_int(action_data.get("age"), 35)
    gender = str(action_data.get("gender") or "Unknown")
    insurance_member = bool(action_data.get("insurance_member", False))
    priority_hint = str(action_data.get("priority") or action_data.get("priority_level") or "").upper()

    vitals_payload = action_data.get("vitals")
    if vitals_payload is None and (priority_hint == "EMERGENCY" or dept_id == "dep_emg"):
        vitals_payload = {
            "systolic_bp": 120,
            "diastolic_bp": 80,
            "heart_rate": 120,
            "temperature_c": 39.0,
            "pain_score": 9,
            "symptoms": ["Emergency Triage"],
        }

    req_payload = {
        "department_id": dept_id,
        "doctor_id": doctor_id,
        "combo_package_ids": combo_ids,
        "vitals": vitals_payload,
        "patient": {
            "national_id": action_data.get("national_id") or f"ID-{abs(hash(pname + phone)) % 900000 + 100000}",
            "full_name": pname,
            "phone": phone,
            "age": age,
            "gender": gender,
            "insurance_member": insurance_member,
        },
        "payment_method": action_data.get("payment_method") or "EXPRESS_KIOSK",
    }

    # 1. Prefer live Web UI server if running so counters & queue board stay in sync
    api_base = _detect_api_base()
    if api_base:
        live_ticket = _api_json("POST", "/kiosk/ticket", payload=req_payload, api_base=api_base, timeout=12.0)
        if isinstance(live_ticket, dict) and live_ticket.get("ticket_id"):
            sb_url, _ = _sb_creds()
            return normalize_ticket_dict(
                live_ticket,
                age=age,
                supabase_synced=bool(sb_url),
                message=f"Ticket {live_ticket.get('token_number')} booked -> Web UI API",
            )

    # 2. Direct in-process call to exact same Web UI QueueService
    try:
        from app.schemas.kiosk_schemas import PatientRegistration, TicketCreateRequest, VitalsInput
        from app.services.sync_service import run_sync_cycle

        qs = _get_queue_service()
        vitals_obj = VitalsInput(**vitals_payload) if isinstance(vitals_payload, dict) else None
        req_obj = TicketCreateRequest(
            department_id=dept_id,
            doctor_id=doctor_id,
            combo_package_ids=combo_ids,
            vitals=vitals_obj,
            patient=PatientRegistration(**req_payload["patient"]),
            payment_method=req_payload["payment_method"],
        )
        t_schema = qs.create_ticket(req_obj)
        t_dict = _schema_to_dict(t_schema)

        # Ensure PDFs, QR, and Supabase sync finish cleanly in standalone CLI mode
        receipt_info = generate_receipt(t_dict)
        if receipt_info.get("storage_url"):
            t_dict["receipt_pdf_url"] = receipt_info["storage_url"]

        sb_synced = False
        try:
            sync_res = run_sync_cycle()
            sb_synced = bool(sync_res.get("supabase_connected") and sync_res.get("synced_in_run", 0) >= 0)
            # Verify ticket actually synced
            from app.core.database import SessionLocal, TicketModel
            db = SessionLocal()
            try:
                rec = db.query(TicketModel).filter(TicketModel.ticket_id == t_dict["ticket_id"]).first()
                if rec is not None:
                    sb_synced = bool(rec.synced)
            finally:
                db.close()
        except Exception:
            sb_synced = False

        msg = (
            f"Ticket {t_dict['token_number']} booked -> Supabase [CLOUD]"
            if sb_synced
            else f"Ticket {t_dict['token_number']} booked (Saved locally in SQLite)"
        )
        return normalize_ticket_dict(t_dict, age=age, supabase_synced=sb_synced, message=msg)
    except Exception as e:
        return {
            "ok": False,
            "ticket_id": "",
            "token_number": "",
            "token": "",
            "department_id": dept_id,
            "department_name": "",
            "dept_name": "",
            "doctor_name": "Duty Specialist",
            "room_number": "Desk A",
            "patient_name": pname,
            "patient": pname,
            "phone": phone,
            "age": age,
            "fee": 0.0,
            "total_fee": 0.0,
            "supabase_synced": False,
            "message": f"Booking failed: {e}",
        }


# ── 2. GENERATE RECEIPT (PDF + QR + Web UI URL + Supabase Storage) ────────────

def _ensure_qrcode() -> bool:
    try:
        import qrcode  # noqa: F401
        return True
    except ImportError:
        import subprocess
        subprocess.check_call(
            [sys.executable, "-m", "pip", "install", "qrcode[pil]", "--quiet"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return True


def generate_receipt(ticket_data: dict) -> dict:
    """
    Generate the exact same Patient/Hospital PDF receipts (`pdf_service.generate_receipts`),
    QR code (`rekov/data/qr_codes/{ticket_id}_qr.png`), and Web UI receipt URL as the Web UI.
    """
    norm = normalize_ticket_dict(ticket_data, age=ticket_data.get("age", ""))
    tid = norm["ticket_id"] or "UNKNOWN"

    from app.schemas.kiosk_schemas import QueueTicket
    from app.services.pdf_service import OUR_DIR, USER_DIR, generate_receipts
    from app.services.storage_service import upload_receipt

    qt = QueueTicket(
        ticket_id=tid,
        token_number=norm["token_number"] or "GEN-101",
        department_id=norm["department_id"],
        department_name=norm["department_name"],
        doctor_id=norm.get("doctor_id"),
        doctor_name=norm["doctor_name"],
        room_number=norm["room_number"],
        patient_name=norm["patient_name"],
        patient_phone=norm["patient_phone"],
        status=norm["status"],
        priority_level=norm["priority_level"],
        triage_score=norm["triage_score"],
        combos_selected=norm["combos_selected"],
        total_fee=norm["total_fee"],
        created_at=norm["created_at"] or "",
        estimated_call_time=norm["estimated_call_time"],
        receipt_pdf_url=norm.get("receipt_pdf_url"),
    )

    user_pdf = Path(USER_DIR) / f"{tid}_user.pdf"
    our_pdf = Path(OUR_DIR) / f"{tid}_our.pdf"
    if not (user_pdf.exists() and our_pdf.exists()):
        user_path_str, our_path_str = generate_receipts(qt)
        user_pdf = Path(user_path_str)
        our_pdf = Path(our_path_str)

    sb_url, sb_key = _sb_creds()
    storage_url = None
    receipt_synced = False
    if sb_url and sb_key:
        pub_url = upload_receipt(str(user_pdf), "receipts", f"user/{tid}_user.pdf")
        upload_receipt(str(our_pdf), "receipts", f"our/{tid}_our.pdf")
        if pub_url:
            storage_url = pub_url
            receipt_synced = True
            try:
                from app.core.database import SessionLocal, TicketModel
                db = SessionLocal()
                try:
                    t_db = db.query(TicketModel).filter(TicketModel.ticket_id == tid).first()
                    if t_db:
                        t_db.receipt_pdf_url = pub_url
                        t_db.synced = False
                        db.add(t_db)
                        db.commit()
                finally:
                    db.close()
            except Exception:
                pass

    web_receipt_url = build_receipt_url(norm)
    qr_target = storage_url or web_receipt_url

    qr_dir = REKOV_DIR / "data" / "qr_codes"
    qr_dir.mkdir(parents=True, exist_ok=True)
    qr_path = qr_dir / f"{tid}_qr.png"

    qr_ok = False
    try:
        _ensure_qrcode()
        import qrcode
        qr_img = qrcode.make(qr_target)
        qr_img.save(str(qr_path))
        qr_ok = True
        if sb_url and sb_key:
            upload_receipt(str(qr_path), "receipts", f"qr/{tid}_qr.png")
    except Exception:
        qr_ok = False

    ascii_lines = ascii_qr(qr_target) if qr_target else []
    chat_msg = format_ticket_receipt_message(norm, qr_target)

    return {
        "ok": True,
        "pdf_path": str(user_pdf),
        "our_pdf_path": str(our_pdf),
        "html_path": str(user_pdf),  # backwards-compatible key for callers that open receipt file
        "qr_path": str(qr_path) if qr_ok else None,
        "public_url": qr_target,
        "web_receipt_url": web_receipt_url,
        "storage_url": storage_url,
        "receipt_synced": receipt_synced,
        "ascii_qr_lines": ascii_lines,
        "chat_message": chat_msg,
        "message": f"Receipt saved -> {user_pdf.name}",
    }


# ── 3. FETCH TICKET ───────────────────────────────────────────────────────────

def get_ticket(ticket_id: str) -> dict:
    """Fetch a single ticket from live API or local SQLite / Supabase."""
    live = _api_json("GET", f"/queue/ticket/{urllib.parse.quote(ticket_id)}")
    if isinstance(live, dict) and live.get("ticket_id"):
        return {"ok": True, "ticket": live}
    try:
        qs = _get_queue_service()
        t = qs.get_ticket(ticket_id)
        if t:
            return {"ok": True, "ticket": _schema_to_dict(t)}
    except Exception as e:
        return {"ok": False, "ticket": None, "error": str(e)}
    return {"ok": False, "ticket": None, "error": "Not found"}


# ── 4. TERMINAL TICKET CARD (Exact Web UI DigitalTicketCard Layout) ───────────

def print_web_ui_ticket_card(ticket: dict, receipt_info: Optional[dict] = None) -> None:
    """
    Print the EXACT same ticket fields, labels, order, and currency (₹) as
    Web UI `TicketModal.tsx` + `DigitalTicketCard.tsx`.
    """
    t = normalize_ticket_dict(ticket)
    combos_str = ", ".join(t["combos_selected"]) if t["combos_selected"] else "None"
    receipt_url = (receipt_info or {}).get("public_url") or t.get("receipt_pdf_url") or build_receipt_url(t)

    R = "\x1b[0m"
    GREEN = "\x1b[32;1m"
    RED = "\x1b[31;1m"
    YELLOW = "\x1b[33;1m"
    CYAN = "\x1b[36;1m"
    WHITE = "\x1b[97;1m"
    DIM = "\x1b[2m"

    W = 64
    border = "+" + "-" * W + "+"

    def row(label: str, val: str, color: str = WHITE) -> str:
        max_val = W - 21
        disp_val = val if len(val) <= max_val else (val[: max_val - 3] + "...")
        pad = max(0, W - 20 - len(disp_val))
        return f"  {RED}|{R}  {DIM}{label:<16}:{R} {color}{disp_val}{R}{' ' * pad}{RED}|{R}"

    print()
    print(f"  {RED}{border}{R}")
    header_l = "DISPENSER SLOT • TICKET ISSUED"
    header_r = "REKOV-KIOSK"
    gap = max(1, W - 6 - len(header_l) - len(header_r))
    print(f"  {RED}|{R}  {GREEN}*{R} {WHITE}{header_l}{R}{' ' * gap}{DIM}{header_r}{R}  {RED}|{R}")
    print(f"  {RED}{border}{R}")
    title = "CHECK-IN COMPLETE — Please take your ticket"
    print(f"  {RED}|{R}  {WHITE}{title:<{W - 4}}{R}  {RED}|{R}")
    token_line = f"YOUR TOKEN NUMBER: {t['token_number']}   [{t['priority_level']}]"
    print(f"  {RED}|{R}  {GREEN}{token_line:<{W - 4}}{R}  {RED}|{R}")
    print(f"  {RED}{border}{R}")
    print(row("Reference ID", str(t["ticket_id"])))
    print(row("Patient", str(t["patient_name"])))
    print(row("Department", str(t["department_name"])))
    print(row("Doctor", str(t["doctor_name"])))
    print(row("Room", str(t["room_number"])))
    print(row("Est. Call Time", str(t["estimated_call_time"])))
    print(row("Total Fee", f"₹{t['total_fee']:.2f}", YELLOW))
    if t["combos_selected"]:
        print(row("Packages", combos_str[:W - 22]))
    print(row("Status", str(t["status"]), GREEN))
    print(f"  {RED}{border}{R}")
    print()

    if t.get("supabase_synced"):
        print(f"  {GREEN}[OK] Stored in Supabase - accessible from any device.{R}")
    else:
        print(f"  {YELLOW}[!]  Saved locally in SQLite (rekov/data/database/local.db).{R}")
    print(f"  {DIM}Receipt URL :{R} {CYAN}{receipt_url[:80]}{'...' if len(receipt_url) > 80 else ''}{R}")
    if receipt_info and receipt_info.get("pdf_path"):
        print(f"  {DIM}PDF Receipt :{R} {CYAN}{receipt_info['pdf_path']}{R}")
    print()
