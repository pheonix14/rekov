from typing import Any, List, Optional, Dict
from datetime import datetime, timedelta
from difflib import SequenceMatcher
import re
import uuid
import json
import sys
import os

_SERVICES_DIR = os.path.dirname(os.path.abspath(__file__))
_ROOT_DIR = os.path.abspath(os.path.join(_SERVICES_DIR, "..", "..", ".."))
if _ROOT_DIR not in sys.path:
    sys.path.insert(0, _ROOT_DIR)

from app.schemas.kiosk_schemas import (
    Department, Doctor, Receptionist, HealthComboPackage, VitalsInput,
    PatientRegistration, QueueTicket, TicketCreateRequest, QueueBoardResponse, RSSMeta,
    validate_patient_identity,
)
from app.core.database import SessionLocal, TicketModel
from app.services.ai_voice.llm_brain import clean_doctor_name
from rss import rss_model, rss_scheduler

import csv
import threading
from app.services.pdf_service import generate_receipts
from app.services.storage_service import upload_receipt
from app.services.whatsapp_service import (
    send_now_calling_dm_async,
    send_ticket_confirmation_dm,
    send_upcoming_turn_dm,
)

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "data", "database")

class QueueService:
    def __init__(self):
        self._lock = threading.RLock()
        self.departments: Dict[str, Department] = {}
        self.doctors: Dict[str, Doctor] = {}
        self.receptionists: Dict[str, Receptionist] = {}
        self.health_combos: Dict[str, HealthComboPackage] = {}
        self.counters: Dict[str, int] = {"GEN": 100, "CARD": 100, "PED": 100, "ORTH": 100, "RX": 100, "EMG": 900}
        
        self._load_csv_data()
        self._sync_counters_from_db()

    def _bump_counter_token(self, tok: Any) -> None:
        if not tok or not isinstance(tok, str) or "-" not in tok:
            return
        prefix, num_str = tok.strip().rsplit("-", 1)
        if num_str.isdigit():
            num = int(num_str)
            if num > self.counters.get(prefix, 100):
                self.counters[prefix] = num

    @staticmethod
    def _atomic_write_json(target_path: str, payload: Any) -> None:
        os.makedirs(os.path.dirname(target_path), exist_ok=True)
        tmp_path = f"{target_path}.tmp.{os.getpid()}.{threading.get_ident()}"
        with open(tmp_path, "w", encoding="utf-8") as wf:
            json.dump(payload, wf, indent=2, ensure_ascii=False)
            wf.flush()
        os.replace(tmp_path, target_path)

    def _sync_counters_from_db(self):
        """Advance token counters past existing tickets across tickets.csv, CSV archives, and receipts.csv."""
        db = SessionLocal()
        try:
            rows = db.query(TicketModel.token_number).all()
            for (tok,) in rows:
                self._bump_counter_token(tok)
        except Exception:
            pass
        finally:
            db.close()

        try:
            from app.services.csv_backup_service import (
                get_backup_dir,
                get_data_dir,
                get_tickets_archive_csv,
                read_csv_rows,
            )

            for csv_fp in (
                get_tickets_archive_csv(),
                get_backup_dir() / "tickets_backup.csv",
                get_data_dir() / "receipts.csv",
            ):
                _, rows = read_csv_rows(csv_fp)
                for row in rows:
                    self._bump_counter_token(row.get("token_number"))
        except Exception:
            pass

        receipt_file = os.path.join(DATA_DIR, "receipts.csv")
        if os.path.isfile(receipt_file):
            try:
                with open(receipt_file, mode="r", encoding="utf-8") as rf:
                    for row in csv.DictReader(rf):
                        self._bump_counter_token(row.get("token_number"))
            except Exception:
                pass

    def _load_csv_data(self):
        with self._lock:
            self._load_csv_data_locked()

    def _load_csv_data_locked(self):
        self.departments.clear()
        self.doctors.clear()
        self.receptionists.clear()
        self.health_combos.clear()

        # Load Departments
        dept_file = os.path.join(DATA_DIR, "departments.csv")
        if os.path.exists(dept_file):
            with open(dept_file, mode="r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    dep_code = row["code"].strip().upper()
                    if dep_code not in self.counters:
                        self.counters[dep_code] = 100
                    self.departments[row["id"]] = Department(
                        id=row["id"], name=row["name"], code=dep_code, description=row.get("description", ""),
                        active_doctors_count=int(float(row.get("active_doctors_count", 0) or 0)),
                        wait_time_minutes=int(float(row.get("wait_time_minutes", 0) or 0))
                    )
        
        # Load Doctors
        doc_file = os.path.join(DATA_DIR, "doctors.csv")
        if os.path.exists(doc_file):
            with open(doc_file, mode="r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    is_avail_str = str(row.get("is_available", "True")).strip().lower()
                    self.doctors[row["id"]] = Doctor(
                        id=row["id"], name=row["name"], department_id=row["department_id"],
                        specialty=row.get("specialty", ""), room_number=row.get("room_number", "TBD"),
                        is_available=is_avail_str in ("true", "1", "yes"),
                        estimated_wait_minutes=int(float(row.get("estimated_wait_minutes", 5) or 5)),
                        consultation_fee=float(row.get("consultation_fee", 0.0) or 0.0),
                        rating=float(row.get("rating", 4.8) or 4.8),
                        experience_years=int(float(row.get("experience_years", 1) or 1)),
                        arrival_time=row.get("arrival_time") or None,
                        pin=row.get("pin") or None,
                        shift_schedule=row.get("shift_schedule") or None
                    )
                    
        # Load Receptionists
        rec_file = os.path.join(DATA_DIR, "receptionists.csv")
        if os.path.exists(rec_file):
            with open(rec_file, mode="r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    self.receptionists[row["id"]] = Receptionist(
                        id=row["id"], name=row["name"], pin=row["pin"]
                    )
                    
        # Load Combos
        cmb_file = os.path.join(DATA_DIR, "combos.csv")
        if os.path.exists(cmb_file):
            with open(cmb_file, mode="r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    inc_tests = [t.strip() for t in row.get("included_tests", "").split(";") if t.strip()]
                    self.health_combos[row["id"]] = HealthComboPackage(
                        id=row["id"], title=row["title"], category=row.get("category", "General"),
                        description=row.get("description", ""), included_tests=inc_tests,
                        price=float(row.get("price", 0.0) or 0.0),
                        priority_bump=int(float(row.get("priority_bump", 0) or 0))
                    )

    def _save_csv_data(self):
        with self._lock:
            self._save_csv_data_locked()

    def _save_csv_data_locked(self):
        # Recalculate active doctors per department
        for d in self.departments.values():
            d.active_doctors_count = sum(1 for doc in self.doctors.values() if doc.department_id == d.id and doc.is_available)

        rdb_dir = os.path.abspath(os.path.join(os.path.dirname(DATA_DIR), "..", "..", "data", "receptionist", "rdbmanager"))
        os.makedirs(rdb_dir, exist_ok=True)

        def write_csv_pair(filename, headers, rows_iter):
            for base_dir in (DATA_DIR, rdb_dir):
                target = os.path.join(base_dir, filename)
                tmp_path = f"{target}.tmp.{os.getpid()}.{threading.get_ident()}"
                with open(tmp_path, mode="w", encoding="utf-8", newline="") as f:
                    writer = csv.writer(f)
                    writer.writerow(headers)
                    for r in rows_iter():
                        writer.writerow(r)
                    f.flush()
                os.replace(tmp_path, target)

        # Save Departments
        write_csv_pair(
            "departments.csv",
            ["id", "name", "code", "description", "active_doctors_count", "wait_time_minutes"],
            lambda: ([d.id, d.name, d.code, d.description, d.active_doctors_count, d.wait_time_minutes] for d in self.departments.values())
        )
        
        # Save Doctors
        write_csv_pair(
            "doctors.csv",
            ["id", "name", "department_id", "specialty", "room_number", "is_available", "estimated_wait_minutes", "consultation_fee", "rating", "experience_years", "arrival_time", "pin", "shift_schedule"],
            lambda: ([d.id, d.name, d.department_id, d.specialty, d.room_number, str(d.is_available), d.estimated_wait_minutes, d.consultation_fee, d.rating, d.experience_years, d.arrival_time or "", d.pin or "", d.shift_schedule or ""] for d in self.doctors.values())
        )
                
        # Save Receptionists
        with open(os.path.join(DATA_DIR, "receptionists.csv"), mode="w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["id", "name", "pin"])
            for r in self.receptionists.values():
                writer.writerow([r.id, r.name, r.pin])
                
        # Save Combos
        write_csv_pair(
            "combos.csv",
            ["id", "title", "category", "description", "included_tests", "price", "priority_bump"],
            lambda: ([c.id, c.title, c.category, c.description, ";".join(c.included_tests), c.price, c.priority_bump] for c in self.health_combos.values())
        )

        # Also maintain unified pricing_tags.csv inside rdbmanager/
        with open(os.path.join(rdb_dir, "pricing_tags.csv"), mode="w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["item_id", "item_type", "name", "category_or_dept", "price_tag", "priority_or_wait", "status"])
            for d in self.doctors.values():
                dep_obj = self.departments.get(d.department_id)
                dep_name = dep_obj.name if dep_obj else d.department_id
                writer.writerow([d.id, "DOCTOR_CONSULTATION", d.name, dep_name, d.consultation_fee, f"{d.estimated_wait_minutes} min wait", "ACTIVE" if d.is_available else "UNAVAILABLE"])
            for c in self.health_combos.values():
                writer.writerow([c.id, "SERVICE_PACKAGE", c.title, c.category, c.price, f"Priority +{c.priority_bump}", "ACTIVE"])

    def reload_data(self):
        self._load_csv_data()
        
    def save_data(self):
        self._save_csv_data()

    def _model_to_schema(self, m: TicketModel) -> QueueTicket:
        next_call_in: Optional[int] = None
        if m.status == "NOW_CALLING" and m.next_call_at:
            next_call_in = max(0, int((m.next_call_at - datetime.utcnow()).total_seconds()))

        p_age = getattr(m, "patient_age", None)
        p_gender = getattr(m, "patient_gender", None)
        p_session = getattr(m, "session_id", None)
        raw_docs = getattr(m, "attached_docs", None)
        try:
            docs_list = json.loads(raw_docs) if raw_docs else []
            if not isinstance(docs_list, list):
                docs_list = []
        except Exception:
            docs_list = []

        if p_age is None or not p_gender or not p_session or not docs_list:
            try:
                from app.services.csv_backup_service import load_ticket_archive_row

                arch = load_ticket_archive_row(m.ticket_id)
                if not arch:
                    rec_fp = os.path.abspath(os.path.join(os.path.dirname(DATA_DIR), "receptionist", "tickets", f"{m.ticket_id}.json"))
                    if os.path.isfile(rec_fp):
                        with open(rec_fp, "r", encoding="utf-8") as rf:
                            arch = json.load(rf)
                if isinstance(arch, dict):
                    if p_age is None and arch.get("patient_age") not in (None, ""):
                        p_age = int(float(arch["patient_age"]))
                    if not p_gender and arch.get("patient_gender"):
                        p_gender = arch.get("patient_gender")
                    if not p_session and arch.get("session_id"):
                        p_session = arch.get("session_id")
                    if not docs_list and isinstance(arch.get("attached_docs"), list):
                        docs_list = arch.get("attached_docs")
            except Exception:
                pass

        # Enrich attached_docs with cached/persisted scan_meta when available
        if docs_list and p_session:
            safe_sid = "".join(ch for ch in str(p_session) if ch.isalnum() or ch in "._-")
            if safe_sid:
                docs_base = os.path.abspath(os.path.join(os.path.dirname(DATA_DIR), "patient_docs", safe_sid))
                enriched_docs = []
                for raw_d in docs_list:
                    if not isinstance(raw_d, dict):
                        continue
                    d_copy = dict(raw_d)
                    if not d_copy.get("scan_meta") and d_copy.get("name"):
                        cache_fp = os.path.join(docs_base, f"{os.path.basename(str(d_copy['name']))}.scan_cache.json")
                        if os.path.isfile(cache_fp):
                            try:
                                with open(cache_fp, "r", encoding="utf-8") as cf:
                                    cached_meta = json.load(cf)
                                if isinstance(cached_meta, dict) and cached_meta:
                                    d_copy["scan_meta"] = cached_meta
                            except Exception:
                                pass
                    enriched_docs.append(d_copy)
                docs_list = enriched_docs

        # Resolve canonical doctor room instead of letting legacy 'Desk A' placeholder persist
        resolved_room = (m.room_number or "").strip()
        if (not resolved_room or resolved_room.lower() == "desk a") and m.doctor_id and m.doctor_id in self.doctors:
            doc_room = (self.doctors[m.doctor_id].room_number or "").strip()
            if doc_room:
                resolved_room = doc_room
        if not resolved_room:
            resolved_room = "Desk A"

        ticket = QueueTicket(
            ticket_id=m.ticket_id,
            token_number=m.token_number,
            department_id=m.department_id or "dep_gen",
            department_name=m.department_name or "General Medicine",
            doctor_id=m.doctor_id,
            doctor_name=m.doctor_name or "Duty Specialist",
            room_number=resolved_room,
            patient_name=m.patient_name or "Patient",
            patient_phone=m.patient_phone,
            patient_age=p_age,
            patient_gender=p_gender,
            session_id=p_session,
            attached_docs=docs_list,
            extra_notes=getattr(m, "extra_notes", None),
            status=m.status or "WAITING",
            priority_level=m.priority_level or "STANDARD",
            triage_score=int(m.triage_score or 1),
            combos_selected=json.loads(m.combos_selected or "[]"),
            total_fee=float(m.total_fee or 0.0),
            created_at=m.created_at.strftime("%H:%M:%S") if m.created_at else "",
            estimated_call_time=m.estimated_call_time or "~5 mins",
            receipt_pdf_url=m.receipt_pdf_url,
            call_attempts=int(m.call_attempts or 0),
            max_calls=rss_model.config.max_calls,
            call_interval_seconds=rss_model.config.call_interval_seconds,
            next_call_in_seconds=next_call_in,
            last_called_at=m.last_called_at.isoformat() if m.last_called_at else None,
            rss_score=float(m.rss_score or 0.0),
            rss_rank=int(m.rss_rank or 0),
            no_show_count=int(m.no_show_count or 0),
            promotion_note=m.promotion_note,
            synced=bool(getattr(m, "synced", False)),
        )
        try:
            try:
                from DD.receipt_upgrade_service import overlay_upgraded_on_ticket
            except ImportError:
                import sys
                from pathlib import Path
                _root = str(Path(__file__).resolve().parents[3])
                if _root not in sys.path:
                    sys.path.insert(0, _root)
                from DD.receipt_upgrade_service import overlay_upgraded_on_ticket
            ticket = overlay_upgraded_on_ticket(ticket)
        except Exception:
            pass
        return ticket

    def _sync_archive_snapshot(self, ticket: QueueTicket) -> None:
        """Keep consolidated CSV ticket archive & offline CSV backup synchronized cleanly."""
        try:
            from app.services.csv_backup_service import refresh_all_csv_backups, upsert_ticket_archive_row

            payload = ticket.model_dump() if hasattr(ticket, "model_dump") else (ticket.dict() if hasattr(ticket, "dict") else dict(ticket.__dict__))
            upsert_ticket_archive_row(payload)
            refresh_all_csv_backups()
        except Exception:
            pass

    def calculate_triage(self, vitals: Optional[VitalsInput]) -> tuple[str, int]:
        if not vitals:
            return ("STANDARD", 1)
        score = 1
        if vitals.systolic_bp >= 160 or vitals.diastolic_bp >= 100: score += 4
        elif vitals.systolic_bp >= 140 or vitals.diastolic_bp >= 90: score += 2
        if vitals.heart_rate >= 110 or vitals.heart_rate <= 50: score += 3
        if vitals.temperature_c >= 38.5: score += 3
        if vitals.pain_score >= 8: score += 5
        elif vitals.pain_score >= 5: score += 2

        if score >= 7: return ("EMERGENCY", score)
        elif score >= 4: return ("URGENT", score)
        return ("STANDARD", score)

    def create_ticket(self, req: TicketCreateRequest) -> QueueTicket:
        clean_full_name, clean_phone = validate_patient_identity(req.patient.full_name, req.patient.phone)
        req.patient.full_name = clean_full_name
        req.patient.phone = clean_phone
        with self._lock:
            dep = self.departments.get(req.department_id, self.departments["dep_gen"])
            code = dep.code
            
            # Thread-safe counter increment
            self.counters[code] = self.counters.get(code, 100) + 1
            token_num = f"{code}-{self.counters[code]}"

            doctor = self.doctors.get(req.doctor_id) if req.doctor_id else None
            doc_name = doctor.name if doctor else "Duty Specialist"
            room_num = doctor.room_number if doctor else "Desk A"

            base_fee = doctor.consultation_fee if doctor else 35.0
            combo_titles = []
            combo_fee = 0.0
            for cid in req.combo_package_ids:
                if cid in self.health_combos:
                    cb = self.health_combos[cid]
                    combo_titles.append(cb.title)
                    combo_fee += cb.price

            total_fee = base_fee + combo_fee
            if req.patient.insurance_member:
                total_fee = round(total_fee * 0.2, 2)

            priority_lvl, triage_sc = self.calculate_triage(req.vitals)

            ticket_id = f"tck-{uuid.uuid4().hex[:8]}"
            now = datetime.utcnow()

        db = SessionLocal()
        try:
            url = os.environ.get("SUPABASE_URL")
            expected_pdf_url = f"{url}/storage/v1/object/public/receipts/user/{ticket_id}_user.pdf" if url else ""

            db_ticket = TicketModel(
                ticket_id=ticket_id,
                token_number=token_num,
                department_id=dep.id,
                department_name=dep.name,
                doctor_id=doctor.id if doctor else None,
                doctor_name=doc_name,
                room_number=room_num,
                patient_name=req.patient.full_name,
                patient_phone=req.patient.phone,
                patient_age=req.patient.age,
                patient_gender=req.patient.gender,
                session_id=req.session_id,
                attached_docs=json.dumps(req.attached_docs or []),
                extra_notes=(getattr(req, "extra_notes", None) or "").strip() or None,
                status="WAITING",
                priority_level=priority_lvl,
                triage_score=triage_sc,
                combos_selected=json.dumps(combo_titles),
                total_fee=total_fee,
                estimated_call_time="~5-10 mins",
                synced=False,
                receipt_pdf_url=expected_pdf_url
            )
            db_ticket.rss_score = rss_model.score_ticket(db_ticket, now)
            db.add(db_ticket)
            db.commit()
            db.refresh(db_ticket)

            # Reserve WaSenderAPI slot so RSS NOW_CALLING doesn't beat the registration receipt
            skip_auto_wa = bool(getattr(req, "skip_auto_whatsapp", False))
            if not skip_auto_wa and req.patient.phone:
                try:
                    from app.services.whatsapp_service import mark_ticket_receipt_pending
                    mark_ticket_receipt_pending(ticket_id, ttl_seconds=12.0)
                except Exception:
                    pass

            # Immediately rank via RSS & notify real-time SSE listeners
            rss_scheduler.notify_change("ticket_created", evaluate=True)
            db.refresh(db_ticket)

            # Append to receipts.csv for flat-file tracking
            self._append_receipt(
                ticket_id=ticket_id,
                token_number=token_num,
                patient_name=req.patient.full_name,
                patient_phone=req.patient.phone or "",
                department=dep.name,
                doctor=doc_name,
                room=room_num,
                total_fee=total_fee,
                priority=priority_lvl,
                triage_score=triage_sc,
                combos="; ".join(combo_titles),
                created_at=now.strftime("%Y-%m-%d %H:%M:%S")
            )

            t = self._model_to_schema(db_ticket)

            # Sync ticket atomically into consolidated CSV archive & offline CSV backups
            try:
                from app.services.csv_backup_service import refresh_all_csv_backups, upsert_ticket_archive_row

                archive_payload = t.model_dump() if hasattr(t, "model_dump") else (t.dict() if hasattr(t, "dict") else dict(t.__dict__))
                archive_payload["patient_age"] = req.patient.age
                archive_payload["patient_gender"] = req.patient.gender
                archive_payload["session_id"] = req.session_id
                archive_payload["attached_docs"] = t.attached_docs or (req.attached_docs or [])
                upsert_ticket_archive_row(archive_payload)
                refresh_all_csv_backups()
            except Exception:
                pass

            print(f"[TICKET]  CREATED   {token_num:12s} | {req.patient.full_name} | {dep.name} | {clean_doctor_name(doc_name)} | {priority_lvl} (score={triage_sc}) | fee={total_fee}")

            # Fire and forget PDF Generation + Instant WhatsApp PDF Dispatch + Supabase Upload
            def _process_receipts(tck: QueueTicket, skip_wa: bool = skip_auto_wa):
                user_path = ""
                our_path = ""
                qr_path = ""
                card_path = ""
                wa_dispatched = False

                def _dispatch_whatsapp_now():
                    nonlocal wa_dispatched
                    if wa_dispatched or skip_wa:
                        return
                    wa_dispatched = True
                    try:
                        wa_res = send_ticket_confirmation_dm(tck)
                        if isinstance(wa_res, dict) and not wa_res.get("ok") and not wa_res.get("skipped") and not wa_res.get("deduped"):
                            resp_body = wa_res.get("response") if isinstance(wa_res.get("response"), dict) else {}
                            try:
                                ra = int(float(resp_body.get("retry_after") or 6))
                            except (TypeError, ValueError):
                                ra = 6
                            from app.services.whatsapp_manager import send_registration_package_whatsapp
                            from app.services.whatsapp_manager.manager import schedule_outbox_retry
                            t_dict = tck.model_dump() if hasattr(tck, "model_dump") else (tck.dict() if hasattr(tck, "dict") else dict(tck.__dict__))
                            send_registration_package_whatsapp(
                                t_dict,
                                session_id=req.session_id,
                                receipt_url=tck.receipt_pdf_url,
                                async_send=True,
                            )
                            if 0 < ra <= 125:
                                schedule_outbox_retry(ra + 2.0)
                    except Exception as wa_err:
                        print(f"[WAHA]     WARN        {tck.token_number} - {wa_err}")
                    finally:
                        try:
                            from app.services.whatsapp_service import clear_ticket_receipt_pending
                            clear_ticket_receipt_pending(tck.ticket_id)
                        except Exception:
                            pass

                try:
                    print(f"[RECEIPT]  GENERATING  {tck.token_number} for {tck.patient_name}")
                    user_path, our_path = generate_receipts(tck)
                    print(f"[RECEIPT]  GENERATED   {tck.token_number} -> user={user_path}")

                    # Generate local QR code PNG in data/qr_codes/
                    qr_dir = os.path.join(os.path.dirname(DATA_DIR), "qr_codes")
                    os.makedirs(qr_dir, exist_ok=True)
                    qr_path = os.path.join(qr_dir, f"{tck.ticket_id}_qr.png")
                    target_qr_content = tck.receipt_pdf_url or f"http://localhost:3000/receipt/?id={tck.ticket_id}"
                    try:
                        import qrcode
                        qr_img = qrcode.make(target_qr_content)
                        qr_img.save(qr_path)
                        print(f"[RECEIPT]  QR SAVED   {tck.token_number} -> {qr_path}")
                    except Exception as qr_err:
                        print(f"[RECEIPT]  QR WARN    {qr_err}")

                    # Upload PDF receipt & assets to Supabase bucket before sending WhatsApp so receipt_pdf_url exists
                    pub_url = upload_receipt(user_path, "receipts", f"user/{tck.ticket_id}_user.pdf")
                    upload_receipt(our_path, "receipts", f"our/{tck.ticket_id}_our.pdf")
                    if qr_path and os.path.isfile(qr_path):
                        upload_receipt(qr_path, "receipts", f"qr/{tck.ticket_id}_qr.png")

                    card_path = os.path.join(os.path.dirname(user_path), f"{tck.ticket_id}_card.png") if user_path else ""
                    if pub_url and user_path and os.path.isfile(user_path):
                        tck.receipt_pdf_url = pub_url
                        try:
                            from app.services.pdf_service import render_receipt_card_png, _generate_customer_card_pdf
                            render_receipt_card_png(tck, card_path)
                            _generate_customer_card_pdf(tck, user_path)
                        except Exception:
                            pass
                    if card_path and os.path.isfile(card_path):
                        upload_receipt(card_path, "receipts", f"card/{tck.ticket_id}_card.png")

                    if pub_url:
                        tck.receipt_pdf_url = pub_url
                        db2 = SessionLocal()
                        try:
                            t_db = db2.query(TicketModel).filter(TicketModel.ticket_id == tck.ticket_id).first()
                            if t_db:
                                t_db.receipt_pdf_url = pub_url
                                t_db.synced = False  # trigger resync with receipt_pdf_url
                                db2.add(t_db)
                                db2.commit()
                        finally:
                            db2.close()
                        self._sync_archive_snapshot(tck)
                    elif tck.receipt_pdf_url and "YOUR_PROJECT" in tck.receipt_pdf_url:
                        tck.receipt_pdf_url = None

                    print(f"[RECEIPT]  UPLOADED    {tck.token_number} -> {pub_url or 'Local Only'}")
                except Exception as e:
                    print(f"[RECEIPT]  FAILED      {tck.token_number} - {e}")
                finally:
                    _dispatch_whatsapp_now()

            threading.Thread(target=_process_receipts, args=(t,), daemon=True).start()

            return t
        finally:
            db.close()

    def _append_receipt(self, **row):
        """Append a single receipt row to receipts.csv cleanly."""
        with self._lock:
            from app.services.csv_backup_service import get_data_dir

            receipt_dir = str(get_data_dir())
            os.makedirs(receipt_dir, exist_ok=True)
            receipt_file = os.path.join(receipt_dir, "receipts.csv")
            file_exists = os.path.exists(receipt_file)
            fieldnames = [
                "ticket_id", "token_number", "patient_name", "patient_phone",
                "department", "doctor", "room", "total_fee", "priority",
                "triage_score", "combos", "created_at"
            ]
            with open(receipt_file, mode="a", encoding="utf-8", newline="") as f:
                writer = csv.DictWriter(f, fieldnames=fieldnames)
                if not file_exists:
                    writer.writeheader()
                writer.writerow(row)

    def _ticket_matches_doctor(self, m: TicketModel, doctor_id: str) -> bool:
        """Strictly match tickets assigned to the specified doctor_id (fallback by exact doctor name only if unassigned)."""
        target_id = (doctor_id or "").strip()
        if not target_id:
            return True
        t_doc_id = (m.doctor_id or "").strip()
        if t_doc_id:
            return t_doc_id == target_id
        doc = self.doctors.get(target_id)
        if not doc or not (m.doctor_name or "").strip():
            return False
        norm = lambda s: (s or "").lower().replace("dr.", "").split("(")[0].strip()
        return norm(m.doctor_name) == norm(doc.name)

    def get_all_tickets(self, doctor_id: Optional[str] = None) -> List[QueueTicket]:
        """Return live QueueTicket records from DB (optionally filtered to one doctor)."""
        db = SessionLocal()
        try:
            tickets = db.query(TicketModel).order_by(TicketModel.id.desc()).all()
            if doctor_id:
                tickets = [t for t in tickets if self._ticket_matches_doctor(t, doctor_id)]
            return [self._model_to_schema(t) for t in tickets]
        finally:
            db.close()

    def get_queue_board(self, doctor_id: Optional[str] = None) -> QueueBoardResponse:
        # Ensure RSS model evaluates any pending auto-call or promotion before snapshotting
        rss_model.evaluate_cycle()
        db = SessionLocal()
        try:
            tickets = db.query(TicketModel).all()
            if doctor_id:
                tickets = [t for t in tickets if self._ticket_matches_doctor(t, doctor_id)]
            
            waiting = [t for t in tickets if t.status == "WAITING"]
            # Order waiting queue using RSS Rank & Score
            waiting.sort(key=lambda t: (t.rss_rank if (t.rss_rank and t.rss_rank > 0) else 999999, -float(t.rss_score or 0.0), t.id))
            
            now_calling = [t for t in tickets if t.status == "NOW_CALLING"]
            if now_calling:
                now_calling.sort(key=lambda t: (t.last_called_at or t.created_at or datetime.min), reverse=True)
            now_call = self._model_to_schema(now_calling[0]) if now_calling else None
            active_calls_list = [self._model_to_schema(t) for t in now_calling]

            recently_called = [self._model_to_schema(t) for t in tickets if t.status == "IN_CONSULTATION"]
            recently_called.sort(key=lambda t: t.created_at, reverse=True)

            skipped_all = [t for t in tickets if t.status in ("SKIPPED", "REJECTED")]
            skipped_all.sort(key=lambda t: t.id, reverse=True)

            completed = [t for t in tickets if t.status == "COMPLETED"]

            return QueueBoardResponse(
                now_calling=now_call,
                active_calls=active_calls_list,
                recently_called=recently_called if not doctor_id else recently_called[:4],
                waiting_queue=[self._model_to_schema(t) for t in waiting],
                skipped_no_shows=[self._model_to_schema(t) for t in (skipped_all if not doctor_id else skipped_all[:6])],
                completed_today=len(completed),
                average_wait_minutes=6,
                rss_meta=RSSMeta(
                    model_name=rss_model.config.model_name,
                    max_calls=rss_model.config.max_calls,
                    call_interval_seconds=rss_model.config.call_interval_seconds,
                    active_waiting_count=len(waiting),
                    skipped_no_show_count=len(skipped_all),
                    last_promotion_event=rss_model.last_promotion_event,
                ),
            )
        finally:
            db.close()

    def call_next(self, doctor_id: Optional[str] = None, room_number: Optional[str] = None) -> Optional[QueueTicket]:
        db = SessionLocal()
        now = datetime.utcnow()
        try:
            # Demote current NOW_CALLING -> IN_CONSULTATION (strictly scoped to this doctor when doctor_id is supplied)
            now_calling_rows = db.query(TicketModel).filter(TicketModel.status == "NOW_CALLING").all()
            current = None
            for row in now_calling_rows:
                if not doctor_id or self._ticket_matches_doctor(row, doctor_id):
                    current = row
                    break
            if current:
                current.status = "IN_CONSULTATION"
                current.next_call_at = None
                current.rss_rank = 0
                current.synced = False
                db.add(current)

            # Get next waiting sorted by RSS Score, strictly for this doctor when doctor_id is given
            waiting = db.query(TicketModel).filter(TicketModel.status == "WAITING").all()
            if doctor_id:
                waiting = [t for t in waiting if self._ticket_matches_doctor(t, doctor_id)]

            if not waiting:
                db.commit()
                if current:
                    db.refresh(current)
                    self._sync_archive_snapshot(self._model_to_schema(current))
                rss_scheduler.notify_change("call_next_empty", evaluate=False)
                return None

            ranked = rss_model.rank_waiting(waiting, start_rank=1, now_utc=now)
            top_ticket, top_score, _ = ranked[0]
            
            top_ticket.status = "NOW_CALLING"
            top_ticket.call_attempts = 1
            top_ticket.last_called_at = now
            top_ticket.next_call_at = now + timedelta(seconds=rss_model.config.call_interval_seconds)
            top_ticket.rss_score = top_score
            top_ticket.rss_rank = 1

            assigned_doc = self.doctors.get(top_ticket.doctor_id or "") or (self.doctors.get(doctor_id) if doctor_id else None)
            canonical_room = (assigned_doc.room_number if assigned_doc and assigned_doc.room_number else "").strip()
            incoming_room = (room_number or "").strip()
            if incoming_room and incoming_room.lower() != "desk a":
                top_ticket.room_number = incoming_room
            elif not (top_ticket.room_number or "").strip() or (top_ticket.room_number or "").strip().lower() == "desk a":
                top_ticket.room_number = canonical_room or incoming_room or "Desk A"

            top_ticket.synced = False
                
            db.add(top_ticket)
            db.commit()
            if current:
                db.refresh(current)
                self._sync_archive_snapshot(self._model_to_schema(current))
            db.refresh(top_ticket)
            result_ticket = self._model_to_schema(top_ticket)
            self._sync_archive_snapshot(result_ticket)
            from app.services.turn_notification_service import notify_patient_turn_async
            notify_patient_turn_async(result_ticket, event_type="now_calling")
            rss_scheduler.notify_change("call_next", evaluate=True)
            return result_ticket
        finally:
            db.close()

    def get_ticket(self, ticket_id: str) -> Optional[QueueTicket]:
        db = SessionLocal()
        try:
            q = ticket_id.strip()
            t = db.query(TicketModel).filter(TicketModel.ticket_id.ilike(q)).first()
            if not t:
                t = (
                    db.query(TicketModel)
                    .filter(TicketModel.token_number.ilike(q))
                    .order_by(TicketModel.id.desc())
                    .first()
                )
            if not t and q:
                q_reg = q[4:].strip() if q.upper().startswith("REG#") else q
                if q_reg:
                    t = db.query(TicketModel).filter(TicketModel.promotion_note.ilike(f"%REG#{q_reg}%")).order_by(TicketModel.id.desc()).first()
            if not t:
                # Search by phone number (strip spaces or special chars)
                clean_phone = "".join(filter(str.isdigit, q))
                if clean_phone and len(clean_phone) >= 4:
                    t = db.query(TicketModel).filter(TicketModel.patient_phone.like(f"%{clean_phone}%")).order_by(TicketModel.id.desc()).first()
            if t:
                return self._model_to_schema(t)
            return None
        finally:
            db.close()

    def purge_ticket_completely(self, lookup: str) -> Optional[Dict[str, Any]]:
        """
        Permanently erase a ticket and all associated traces (SQLite/CSV tables, archive/backup CSVs,
        session events, bot/WhatsApp/mobile sessions, local receipt PDFs, and Supabase Postgres)
        so cancelling removes the booking as if it never existed.
        """
        q = (lookup or "").strip()
        if not q:
            return None

        db = SessionLocal()
        try:
            t = db.query(TicketModel).filter(TicketModel.ticket_id.ilike(q)).first()
            if not t:
                t = (
                    db.query(TicketModel)
                    .filter(TicketModel.token_number.ilike(q))
                    .order_by(TicketModel.id.desc())
                    .first()
                )
            if not t:
                clean_phone = "".join(filter(str.isdigit, q))
                if len(clean_phone) >= 4:
                    t = (
                        db.query(TicketModel)
                        .filter(TicketModel.patient_phone.like(f"%{clean_phone[-10:]}%"))
                        .order_by(TicketModel.id.desc())
                        .first()
                    )
            if not t:
                return None

            meta = {
                "ticket_id": str(t.ticket_id),
                "token_number": str(t.token_number),
                "patient_name": str(t.patient_name),
                "patient_phone": str(t.patient_phone or ""),
                "session_id": str(getattr(t, "session_id", None) or ""),
            }
            db.query(TicketModel).filter(TicketModel.ticket_id == meta["ticket_id"]).delete(synchronize_session=False)
            db.commit()
        finally:
            db.close()

        # Scrub from SQLite/CSV BotSession / MobileSession / WhatsappSession tables
        try:
            from app.core.database import BotSession, MobileSession, WhatsappSession
            db2 = SessionLocal()
            try:
                if meta["session_id"]:
                    db2.query(MobileSession).filter(MobileSession.session_id == meta["session_id"]).delete(synchronize_session=False)
                for bs in db2.query(BotSession).all():
                    st_raw = str(bs.state or "")
                    if meta["ticket_id"] in st_raw or meta["token_number"] in st_raw:
                        try:
                            st_obj = json.loads(st_raw)
                            st_obj.pop("ticket_id", None)
                            st_obj.pop("token_number", None)
                            st_obj.pop("reg_number", None)
                            st_obj.pop("pdf_sent", None)
                            bs.state = json.dumps(st_obj, ensure_ascii=False)
                            db2.add(bs)
                        except Exception:
                            pass
                if meta["patient_phone"]:
                    digits10 = "".join(filter(str.isdigit, meta["patient_phone"]))[-10:]
                    if len(digits10) >= 8:
                        db2.query(WhatsappSession).filter(WhatsappSession.phone_number.like(f"%{digits10}%")).delete(synchronize_session=False)
                db2.commit()
            finally:
                db2.close()
        except Exception as exc:
            print(f"[PURGE] Session cleanup note: {exc}")

        # Remove per-ticket JSON archives so _rehydrate_tickets_from_archives never resurrects it
        json_archive_dirs = [
            os.path.join(_ROOT_DIR, "data", "receptionist", "tickets"),
            os.path.join(_ROOT_DIR, "data", "tickets"),
            os.path.join(os.path.dirname(DATA_DIR), "tickets"),
        ]
        for jdir in json_archive_dirs:
            if not os.path.isdir(jdir):
                continue
            for fn in os.listdir(jdir):
                if fn.endswith(".json") and (meta["ticket_id"] in fn or meta["token_number"] in fn):
                    try:
                        os.remove(os.path.join(jdir, fn))
                    except Exception:
                        pass

        # Scrub matching rows from CSV archives, backups, receipts, and session events
        csv_targets = [
            os.path.join(DATA_DIR, "receipts.csv"),
            os.path.join(DATA_DIR, "session_events.csv"),
            os.path.join(DATA_DIR, "mobile_sessions.csv"),
        ]
        try:
            from app.services.csv_backup_service import get_backup_dir, get_tickets_archive_csv
            csv_targets.append(str(get_tickets_archive_csv()))
            csv_targets.append(str(get_backup_dir() / "tickets_backup.csv"))
            csv_targets.append(str(get_backup_dir() / "receipts_backup.csv"))
        except Exception:
            pass

        match_vals = {v for v in (meta["ticket_id"], meta["token_number"], meta["session_id"]) if v}
        with self._lock:
            for csv_fp in csv_targets:
                if not csv_fp or not os.path.isfile(csv_fp):
                    continue
                try:
                    with open(csv_fp, mode="r", encoding="utf-8", errors="replace", newline="") as f:
                        reader = csv.DictReader(f)
                        fieldnames = reader.fieldnames or []
                        rows = list(reader)
                    kept = [
                        r for r in rows
                        if not any(
                            str(r.get(k) or "") in match_vals
                            for k in ("ticket_id", "token_number", "session_id")
                        )
                    ]
                    if len(kept) != len(rows) and fieldnames:
                        with open(csv_fp, mode="w", encoding="utf-8", newline="") as f:
                            writer = csv.DictWriter(f, fieldnames=fieldnames)
                            writer.writeheader()
                            writer.writerows(kept)
                except Exception as exc:
                    print(f"[PURGE] CSV scrub error on {csv_fp}: {exc}")

        # Remove local receipt PDFs if present
        pdf_dirs = [
            os.path.join(_ROOT_DIR, "data", "receipts"),
            os.path.join(_ROOT_DIR, "data", "receptionist", "receipts"),
            os.path.join(os.path.dirname(DATA_DIR), "receipts"),
            os.path.join(os.path.dirname(DATA_DIR), "receipts_user"),
            os.path.join(os.path.dirname(DATA_DIR), "receipts_doctor"),
            os.path.join(os.path.dirname(DATA_DIR), "qr_codes"),
        ]
        for pdir in pdf_dirs:
            if not os.path.isdir(pdir):
                continue
            for fn in os.listdir(pdir):
                if meta["ticket_id"] in fn or meta["token_number"] in fn:
                    try:
                        os.remove(os.path.join(pdir, fn))
                    except Exception:
                        pass

        # Erase from Supabase so cloud pull never resurrects the cancelled ticket
        supabase_deleted = False
        try:
            from app.services.storage_service import get_supabase_client, sb_table
            client = get_supabase_client()
            if client:
                sb_table(client, "tickets").delete().eq("ticket_id", meta["ticket_id"]).execute()
                supabase_deleted = True
                try:
                    sb_table(client, "receipts").delete().eq("ticket_id", meta["ticket_id"]).execute()
                except Exception:
                    pass
                print(f"[PURGE] Deleted {meta['token_number']} ({meta['ticket_id']}) from Supabase + local CSVs")
        except Exception as exc:
            print(f"[PURGE] Supabase delete note: {exc}")

        try:
            rss_scheduler.notify_change("purge_ticket", evaluate=True)
        except Exception:
            pass

        meta["supabase_deleted"] = supabase_deleted
        return meta

    def notify_upcoming(self, ticket_id: str) -> Dict[str, Any]:
        t = self.get_ticket(ticket_id)
        if not t:
            return {"status": "error", "message": "Ticket not found"}
        phone = t.patient_phone or "Registered Number"
        msg = f"Your turn is upcoming in 5 minutes! Token {t.token_number}, Patient {t.patient_name}, Room {t.room_number}, {clean_doctor_name(t.doctor_name)}."
        from app.services.turn_notification_service import notify_patient_turn
        notify_res = notify_patient_turn(t, event_type="upcoming")
        wa_res = notify_res.get("whatsapp") or {}
        tg_res = notify_res.get("telegram") or {}
        wa_status = "sent" if (wa_res.get("ok") or tg_res.get("ok")) else ("skipped" if wa_res.get("skipped") else "failed")
        return {
            "status": wa_status,
            "phone": phone,
            "chat_id": wa_res.get("chat_id", ""),
            "token_number": t.token_number,
            "message": msg,
            "whatsapp_sent": bool(wa_res.get("ok")),
            "telegram_sent": bool(tg_res.get("ok")),
            "whatsapp_detail": wa_res.get("error") or wa_res.get("reason") or "Sent via WAHA",
        }

    def update_status(self, ticket_id: str, new_status: str) -> Optional[QueueTicket]:
        db = SessionLocal()
        try:
            t = db.query(TicketModel).filter(TicketModel.ticket_id == ticket_id).first()
            if not t:
                t = (
                    db.query(TicketModel)
                    .filter(TicketModel.token_number == ticket_id)
                    .order_by(TicketModel.id.desc())
                    .first()
                )
            if t:
                now = datetime.utcnow()
                if new_status == "NOW_CALLING":
                    # Transition any other NOW_CALLING ticket for this same doctor into IN_CONSULTATION
                    for other in db.query(TicketModel).filter(TicketModel.status == "NOW_CALLING", TicketModel.ticket_id != t.ticket_id).all():
                        if (t.doctor_id and other.doctor_id == t.doctor_id) or (not t.doctor_id and other.doctor_name == t.doctor_name):
                            other.status = "IN_CONSULTATION"
                            other.next_call_at = None
                            other.rss_rank = 0
                            other.synced = False
                            db.add(other)
                    t.call_attempts = max(1, int(t.call_attempts or 1))
                    t.last_called_at = now
                    t.next_call_at = now + timedelta(seconds=rss_model.config.call_interval_seconds)
                    t.rss_rank = 1
                t.status = new_status
                if new_status != "NOW_CALLING":
                    t.next_call_at = None
                if new_status == "IN_CONSULTATION":
                    t.rss_rank = 0
                    t.promotion_note = f"Arrived at Call {t.call_attempts or 1}/{rss_model.config.max_calls}"
                elif new_status == "SKIPPED":
                    t.rss_rank = 0
                    t.no_show_count = int(t.no_show_count or 0) + 1
                    if t.no_show_count >= 2:
                        new_status = "REJECTED"
                        t.status = "REJECTED"
                        t.promotion_note = f"Auto-cancelled after {t.no_show_count} demotions"
                    else:
                        t.promotion_note = f"Demoted ({t.no_show_count}/2) — Marked No-Show / Skipped"
                elif new_status == "REJECTED":
                    t.rss_rank = 0
                    t.no_show_count = int(t.no_show_count or 0) + 1
                    t.promotion_note = f"Rejected after {rss_model.config.max_calls} unanswered calls"
                elif new_status == "COMPLETED":
                    t.rss_rank = 0
                elif new_status == "WAITING":
                    t.call_attempts = 0
                    t.last_called_at = None
                    t.next_call_at = None
                    t.rss_score = rss_model.score_ticket(t)
                t.synced = False
                db.add(t)
                db.commit()
                db.refresh(t)
                schema = self._model_to_schema(t)
                self._sync_archive_snapshot(schema)
                if new_status == "NOW_CALLING":
                    from app.services.turn_notification_service import notify_patient_turn_async
                    notify_patient_turn_async(schema, event_type="now_calling")
                elif new_status == "REJECTED":
                    from app.services.turn_notification_service import notify_patient_turn_async
                    notify_patient_turn_async(schema, event_type="rejected")
                rss_scheduler.notify_change(
                    f"status_{new_status}",
                    evaluate=(new_status in ("COMPLETED", "SKIPPED", "REJECTED", "CANCELLED", "WAITING")),
                )
                return schema
            return None
        finally:
            db.close()

    def match_scanned_catalog(
        self,
        raw_text: str = "",
        scanned_doctor: str = "",
        scanned_department_id: str = "",
        scanned_department_text: str = "",
        symptoms: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Match scanned doctor name and/or department against live hospital database records."""
        combined = " ".join(
            part for part in [scanned_department_text, " ".join(symptoms or []), raw_text] if part
        )
        lower_combined = re.sub(r"\s+", " ", combined.lower()).strip()

        # 1. Match Department against DB records and clinical specialty keywords (specific before dep_gen)
        specialty_rules = [
            ("dep_card", [r"\bcardiolog(?:y|ist)\b", r"\bcardiac\b", r"\becg\b", r"\becho\b", r"\bheart\b"]),
            ("dep_ortho", [r"\borthop(?:a)?edic(?:s|ian)?\b", r"\bortho\b", r"\bspine\b", r"\bfracture\b", r"\bjoint\b"]),
            ("dep_neuro", [r"\bneurolog(?:y|ist)\b", r"\bneuro\b", r"\bstroke\b", r"\bepilepsy\b", r"\bmigraine\b"]),
            ("dep_ophta", [r"\bophthalmolog(?:y|ist)\b", r"\boptometr(?:y|ist)\b", r"\bcataract\b", r"\bretina\b", r"\bglaucoma\b"]),
            ("dep_ent", [r"\bent\b", r"\botolaryngolog(?:y|ist)\b", r"\bear[\s,&-]+nose[\s,&-]+throat\b", r"\bsinus\b"]),
            ("dep_derm", [r"\bdermatolog(?:y|ist)\b", r"\bderma\b", r"\bskin\b", r"\beczema\b"]),
            ("dep_gyn", [r"\bgyn(?:a)?ecolog(?:y|ist)\b", r"\bobstetric(?:s|ian)?\b", r"\bob[\s/-]?gyn\b", r"\bmaternity\b", r"\bantenatal\b"]),
            ("dep_gastro", [r"\bgastroenterolog(?:y|ist)\b", r"\bgastro\b", r"\bhepatolog(?:y|ist)\b", r"\bendoscop(?:y|ist)\b", r"\bliver\b"]),
            ("dep_onc", [r"\boncolog(?:y|ist)\b", r"\bchemotherapy\b", r"\btumor\b", r"\bcancer\b"]),
            ("dep_pulm", [r"\bpulmonolog(?:y|ist)\b", r"\brespiratory\b", r"\basthma\b", r"\bchest\s*(?:clinic|specialist|medicine)\b"]),
            ("dep_psych", [r"\bpsychiatr(?:y|ist)\b", r"\bpsycholog(?:y|ist)\b", r"\bmental\s+(?:health|wellness)\b"]),
            ("dep_uro", [r"\burolog(?:y|ist)\b", r"\bnephrolog(?:y|ist)\b", r"\bkidney\s+stone\b"]),
            ("dep_ped", [r"\bp(?:a)?ediatric(?:s|ian)?\b", r"\bneonatolog(?:y|ist)\b", r"\bchild\s+(?:specialist|clinic|care)\b"]),
            ("dep_emg", [r"\bemergency\b", r"\bcasualty\b", r"\btrauma\b"]),
            ("dep_pharm", [r"\bexpress\s+pharmacy\b", r"\bclinical\s+pharmacist\b"]),
            ("dep_gen", [r"\bgeneral\s+medicine\b", r"\bgeneral\s+physician\b", r"\bfamily\s+(?:medicine|physician)\b", r"\binternal\s+medicine\b"]),
        ]

        matched_dep_id: Optional[str] = None
        if scanned_department_id and scanned_department_id in self.departments:
            matched_dep_id = scanned_department_id

        # Specific DB department name/code/specialty pattern wins over generic scanned_department_id
        for dep_id, dep_obj in self.departments.items():
            dep_name_low = dep_obj.name.lower()
            if dep_name_low and re.search(rf"\b{re.escape(dep_name_low)}\b", lower_combined):
                if not matched_dep_id or matched_dep_id == "dep_gen":
                    matched_dep_id = dep_id
                    break
            if scanned_department_text and dep_obj.code:
                if re.search(rf"\b{re.escape(dep_obj.code.lower())}\b", scanned_department_text.lower()):
                    matched_dep_id = dep_id
                    break

        if not matched_dep_id or matched_dep_id == "dep_gen":
            for dep_id, patterns in specialty_rules:
                if dep_id not in self.departments:
                    continue
                if any(re.search(pat, lower_combined) for pat in patterns):
                    matched_dep_id = dep_id
                    break

        # 2. Match Doctor against DB records
        def _clean_doc_tokens(s: str) -> List[str]:
            stripped = re.sub(
                r"\b(?:M\.?B\.?B\.?S\.?|M\.?D\.?|M\.?S\.?|D\.?M\.?|M\.?Ch\.?|D\.?N\.?B\.?|F\.?R\.?C\.?S\.?|B\.?D\.?S\.?|M\.?D\.?S\.?|B\.?A\.?M\.?S\.?|B\.?H\.?M\.?S\.?|D\.?O\.?)\b",
                " ",
                s or "",
                flags=re.IGNORECASE,
            )
            cleaned = re.sub(r"[^a-z\s]", " ", stripped.lower())
            skip = {
                "dr", "doctor", "prof", "mr", "mrs", "ms", "consultant",
                "senior", "chief", "director", "surgeon", "specialist", "physician",
            }
            return [t for t in cleaned.split() if t and t not in skip]

        surname_counts: Dict[str, int] = {}
        doc_entries: List[tuple[Doctor, List[str]]] = []
        for doc in self.doctors.values():
            dtoks = _clean_doc_tokens(doc.name)
            if len(dtoks) >= 2:
                surname_counts[dtoks[-1]] = surname_counts.get(dtoks[-1], 0) + 1
                doc_entries.append((doc, dtoks))

        candidates: List[tuple[str, bool]] = []
        if scanned_doctor:
            candidates.append((scanned_doctor, True))
        for ln in (raw_text or "").splitlines()[:18]:
            ln_s = ln.strip()
            if ln_s:
                candidates.append((ln_s, bool(re.search(r"\b(?:dr|doctor)\.?\b", ln_s, re.IGNORECASE))))

        best_doc: Optional[Doctor] = None
        best_score = 0.0
        tied = False

        # Direct full-name scan: scanned_doctor first, then header lines (skipping explicit Patient lines)
        non_patient_lines = [
            ln.strip()
            for ln in (raw_text or "").splitlines()[:20]
            if ln.strip() and not re.search(r"^\s*(?:patient|pt\.?|name\s*:|s/o|d/o|w/o|c/o)\b", ln, re.IGNORECASE)
        ]
        prioritized_blobs = []
        if scanned_doctor:
            prioritized_blobs.append((scanned_doctor.lower(), 0.25))
        if non_patient_lines:
            prioritized_blobs.append((re.sub(r"\s+", " ", " ".join(non_patient_lines).lower()), 0.0))

        for blob, blob_bonus in prioritized_blobs:
            for doc, dtoks in doc_entries:
                first, last = dtoks[0], dtoks[-1]
                pat = rf"\b{re.escape(first)}\s+(?:[a-z]\.?\s+)?{re.escape(last)}\b"
                if re.search(pat, blob):
                    score = 1.0 + blob_bonus + (0.05 if doc.department_id == matched_dep_id else 0.0)
                    if score > best_score:
                        best_score = score
                        best_doc = doc
                        tied = False
            if best_doc and blob_bonus > 0:
                break

        if not best_doc:
            scored_matches: List[tuple[float, Doctor]] = []
            for cand_raw, has_dr_prefix in candidates:
                ctoks = _clean_doc_tokens(cand_raw)
                if not ctoks:
                    continue
                for doc, dtoks in doc_entries:
                    first, last = dtoks[0], dtoks[-1]
                    target_full = f"{first} {last}"
                    doc_score = 0.0
                    # Adjacent pair fuzzy/initial match
                    for i in range(len(ctoks) - 1):
                        t1, t2 = ctoks[i], ctoks[i + 1]
                        if len(t1) == 1 and t1 == first[0] and t2 == last:
                            if surname_counts.get(last, 0) == 1 or doc.department_id == matched_dep_id:
                                doc_score = max(doc_score, 0.90 + (0.04 if doc.department_id == matched_dep_id else 0.0))
                        else:
                            pair = f"{t1} {t2}"
                            ratio = SequenceMatcher(None, pair, target_full).ratio()
                            last_sim = SequenceMatcher(None, t2, last).ratio()
                            first_sim = SequenceMatcher(None, t1, first).ratio()
                            if ratio >= 0.84 and (last_sim >= 0.72 or first_sim >= 0.75):
                                doc_score = max(doc_score, ratio + (0.04 if doc.department_id == matched_dep_id else 0.0))
                    # Single unique surname right after "Dr."
                    if has_dr_prefix and doc_score == 0.0 and last in ctoks:
                        if surname_counts.get(last, 0) == 1:
                            doc_score = 0.83 + (0.05 if doc.department_id == matched_dep_id else 0.0)
                        elif matched_dep_id and doc.department_id == matched_dep_id:
                            doc_score = 0.88
                    if doc_score >= 0.82:
                        scored_matches.append((doc_score, doc))

            if scored_matches:
                scored_matches.sort(key=lambda item: item[0], reverse=True)
                top_score, top_doc = scored_matches[0]
                if len(scored_matches) > 1 and scored_matches[1][1].id != top_doc.id and abs(scored_matches[1][0] - top_score) < 0.02:
                    tied = True
                if not tied:
                    best_doc = top_doc
                    best_score = top_score

        matched_dep_db = False
        if best_doc:
            # Keep department aligned with matched hospital doctor so Kiosk Step 3 & Step 4 stay consistent
            matched_dep_id = best_doc.department_id
            matched_dep_db = matched_dep_id in self.departments
        elif matched_dep_id:
            matched_dep_db = matched_dep_id in self.departments

        dep_obj = self.departments.get(matched_dep_id) if matched_dep_id else None
        return {
            "doctor_id": best_doc.id if best_doc else None,
            "doctor_name": best_doc.name if best_doc else None,
            "doctor_specialty": best_doc.specialty if best_doc else None,
            "doctor_room": best_doc.room_number if best_doc else None,
            "matched_doctor_db": bool(best_doc),
            "doctor_match_score": round(best_score, 3) if best_doc else 0.0,
            "department_id": dep_obj.id if dep_obj else None,
            "department_name": dep_obj.name if dep_obj else None,
            "matched_department_db": matched_dep_db,
        }

queue_service = QueueService()
