"""
Comprehensive tests for the upgraded omnichannel assistant across Web UI, Telegram, and WhatsApp:
  - Main menu (1. Booking, 2. See Existing Status, 3. Check Doctors) + clickable quick_replies
  - Strictly ZERO Qwen execution inside Booking steps
  - Booking steps: Name -> Age -> Phone (WhatsApp add-another check) -> Gender -> Doctors -> Upload Docs
    -> "We are almost done" Confirm / Edit Details review (ONLY confirmation step!) -> Edit loop (1..6) -> Receipt PDF/QR
  - Status flow: Upload PDF receipt (or QR photo) -> PyMuPDF/OpenCV QR decode -> Qwen status reply
  - Check Doctors flow: Live hospital catalog -> Qwen assistant reply
  - Turn alerts sent over both WhatsApp and Telegram
"""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

_TMP_DIR = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["DATA_DIR"] = _TMP_DIR.name
os.environ["WP_CONFIG_FILE"] = str(Path(_TMP_DIR.name) / "wp.json")
os.environ["TELEGRAM_BOT_TOKEN"] = "123456:TESTTOKEN"
os.environ["WAHA_ENABLED"] = "true"
os.environ["WAHA_BASE_URL"] = "http://mock-waha:3001"
os.environ["WAHA_API_KEY"] = "test-waha-key"
os.environ.setdefault("REKOV_NONBLOCKING_COLD_LLM", "1")

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
for _p in (str(ROOT_DIR), str(BACKEND_DIR)):
    while _p in sys.path:
        sys.path.remove(_p)
    sys.path.insert(0, _p)

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402
from app.core.database import SessionLocal, TicketModel, engine  # noqa: E402
from app.services.ai_voice import voice_service as voice_service_module  # noqa: E402
from app.services.pdf_service import generate_receipts  # noqa: E402
from app.services.queue_service import queue_service  # noqa: E402
from app.services.receipt_qr_service import decode_qr_payload_from_bytes  # noqa: E402
from app.services.turn_notification_service import notify_patient_turn  # noqa: E402
from tgbot.handler import handle_telegram_update  # noqa: E402


def tearDownModule():
    try:
        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


class TestOmnichannelFlows(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_booking_web_change_loop_upload_and_zero_qwen(self):
        tmp_sess = Path(_TMP_DIR.name) / "ai_sessions"
        tmp_sess.mkdir(parents=True, exist_ok=True)
        sid = "test-web-booking-01"

        with (
            patch.object(voice_service_module, "AI_SESSIONS_DIR", tmp_sess),
            patch.dict(voice_service_module._sessions, {}, clear=True),
            patch("app.routers.mobile_session.get_supabase_client", return_value=None),
            patch("app.services.ai_voice.llm_brain.generate_llm_reply", side_effect=AssertionError("Qwen MUST NOT run in Booking!")) as _,
            patch("app.services.receipt_qr_service.generate_llm_reply", return_value=("Ticket active. Please wait near Room 101.", "test-qwen")) as mock_qwen,
            patch("app.services.whatsapp_service.send_whatsapp_dm", return_value={"ok": True}),
            patch("app.services.whatsapp_service.send_whatsapp_file", return_value={"ok": True}),
        ):
            # 1. Greet -> ASK_LANGUAGE -> English -> MAIN_MENU with 3 popup options
            g = self.client.post("/api/v1/ai_voice/greet", json={"session_id": sid, "lang": "en-IN", "reset": True}).json()
            self.assertEqual(g["intake_stage"], "ASK_LANGUAGE")
            self.assertGreaterEqual(len(g.get("quick_replies") or []), 2)

            def _chat(msg: str):
                r = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": msg, "screen_context": {"channel": "web"}})
                self.assertEqual(r.status_code, 200)
                return r.json()

            m_lang = _chat("English")
            self.assertEqual(m_lang["intake_stage"], "MAIN_MENU")
            self.assertGreaterEqual(len(m_lang.get("quick_replies") or []), 3)

            self.assertEqual(_chat("1")["intake_stage"], "ASK_NAME")
            r_nm = _chat("Dalwinder Singh")
            self.assertEqual(r_nm["intake_stage"], "ASK_AGE")
            self.assertIn("Dalwinder Singh", r_nm["reply"])
            self.assertNotIn("is that correct", r_nm["reply"].lower())

            r_age = _chat("31")
            self.assertEqual(r_age["intake_stage"], "ASK_PHONE")
            self.assertNotIn("is that correct", r_age["reply"].lower())

            # Reject short/dummy phone
            self.assertEqual(_chat("12345")["intake_stage"], "ASK_PHONE")
            self.assertEqual(_chat("9999999999")["intake_stage"], "ASK_PHONE")
            r_ph = _chat("9876543210")
            self.assertEqual(r_ph["intake_stage"], "ASK_GENDER")
            self.assertEqual([b["value"] for b in r_ph["quick_replies"][:3]], ["Male", "Female", "Other"])

            r_gen = _chat("Male")
            self.assertEqual(r_gen["intake_stage"], "CHOOSE_DOCTOR")
            self.assertNotIn("is that correct", r_gen["reply"].lower())

            # Pick Doctor #1 -> ASK_UPLOAD_DOCS
            r_doc = _chat("1")
            self.assertEqual(r_doc["intake_stage"], "ASK_UPLOAD_DOCS")
            self.assertEqual(_chat("Yes")["intake_stage"], "UPLOAD_DOCS_QR")

            # Upload real PDF file directly in Web UI chat
            up = self.client.post(
                "/api/v1/ai_voice/upload-chat-file",
                data={"session_id": sid, "purpose": "auto"},
                files={"file": ("lab_report.pdf", b"%PDF-1.4\n%Patient Blood Test", "application/pdf")},
            )
            self.assertEqual(up.status_code, 200)
            up_j = up.json()
            self.assertEqual(up_j["intake_stage"], "UPLOAD_DOCS_QR")
            self.assertGreaterEqual(len(up_j["action_data"]["docs"]), 1)

            # Done Uploading -> ASK_EXTRA_NOTES -> enter Extra Notes -> REVIEW_DETAILS ("We are almost done"!)
            r_notes = _chat("Done")
            self.assertEqual(r_notes["intake_stage"], "ASK_EXTRA_NOTES")
            self.assertEqual(r_notes.get("action"), "ASK_EXTRA_NOTES")
            r_rev = _chat("Allergic to penicillin")
            self.assertEqual(r_rev["intake_stage"], "REVIEW_DETAILS")
            self.assertIn("almost done", r_rev["reply"].lower())
            self.assertIn("31", r_rev["reply"])
            self.assertIn("Allergic to penicillin", r_rev["reply"])
            self.assertEqual([b["label"] for b in r_rev["quick_replies"]], ["Confirm & Register", "Edit Details"])

            # Click Edit Details -> asks 1..7 -> Edit Age (2) -> 32 -> straight back to REVIEW_DETAILS (no Yes/No)!
            r_chg = _chat("Edit Details")
            self.assertEqual(r_chg["intake_stage"], "CHANGE_FIELD_PICK")
            self.assertEqual(_chat("2")["intake_stage"], "ASK_AGE")
            r_rev2 = _chat("32")
            self.assertEqual(r_rev2["intake_stage"], "REVIEW_DETAILS")
            self.assertIn("32", r_rev2["reply"])

            # Qwen still has NOT been called anywhere in Booking
            mock_qwen.assert_not_called()

            # Confirm & Register -> creates ticket + generates PDF receipt WITH embedded QR!
            r_done = _chat("Confirm")
            self.assertEqual(r_done["intake_stage"], "COMPLETED")
            self.assertEqual(r_done["action"], "BOOK_TICKET")
            tid = r_done["action_data"]["ticket_id"]
            tck = queue_service.get_ticket(tid)
            self.assertIsNotNone(tck)
            self.assertEqual(tck.patient_age, 32)
            self.assertEqual(tck.patient_gender, "M")
            self.assertEqual(tck.extra_notes, "Allergic to penicillin")

            try:
                user_pdf_path, staff_pdf_path = generate_receipts(tck)
                pdf_bytes = Path(user_pdf_path).read_bytes()

                # Option '2' ("See Existing Status") enters STATUS_WAIT_RECEIPT even when session has a ticket,
                # and offers receipt QR upload + Qwen status explanation!
                self.assertEqual(_chat("main menu")["intake_stage"], "MAIN_MENU")
                r_st_prompt = _chat("2")
                self.assertEqual(r_st_prompt["intake_stage"], "STATUS_WAIT_RECEIPT")
                self.assertTrue(any(tck.token_number in (b.get("value") or "") for b in (r_st_prompt.get("quick_replies") or [])))

                decoded_qr, qr_method = decode_qr_payload_from_bytes(pdf_bytes, "receipt.pdf", "application/pdf")
                self.assertIn(tid, decoded_qr or "")
                self.assertEqual(qr_method, "pdf_qr")

                up_status = self.client.post(
                    "/api/v1/ai_voice/upload-chat-file",
                    data={"session_id": sid, "purpose": "status_receipt"},
                    files={"file": ("REKOV_Receipt.pdf", pdf_bytes, "application/pdf")},
                )
                self.assertEqual(up_status.status_code, 200)
                st_j = up_status.json()
                self.assertEqual(st_j["intake_stage"], "STATUS_ACTIVE")
                self.assertIn(tck.token_number, st_j["reply"])
                self.assertGreaterEqual(mock_qwen.call_count, 1)

                # Also verify identical Kiosk PNG receipt card exists & decodes cleanly
                card_path = Path(user_pdf_path).with_name(f"{tid}_card.png")
                self.assertTrue(card_path.is_file())
                png_qr, png_method = decode_qr_payload_from_bytes(card_path.read_bytes(), card_path.name, "image/png")
                self.assertIn(tid, png_qr or "")
                self.assertEqual(png_method, "image_qr")

                # Check Doctors flow (Menu '3' returns instant catalog; specific doctor Q&A calls Qwen!)
                _chat("main menu")
                r_docs_list = _chat("3")
                self.assertEqual(r_docs_list["intake_stage"], "CHECK_DOCTORS_AI")
                self.assertEqual(r_docs_list["action"], "SHOW_DOCTORS_LIST")

                r_docs_ai = _chat("Which cardiology doctor has the lowest wait?")
                self.assertEqual(r_docs_ai["intake_stage"], "CHECK_DOCTORS_AI")
                self.assertGreaterEqual(mock_qwen.call_count, 2)
            finally:
                _card_rm = Path(user_pdf_path).with_name(f"{tid}_card.png") if "user_pdf_path" in locals() else None
                for p_rm in (
                    user_pdf_path if "user_pdf_path" in locals() else None,
                    staff_pdf_path if "staff_pdf_path" in locals() else None,
                    _card_rm,
                ):
                    if p_rm and Path(p_rm).exists():
                        try:
                            Path(p_rm).unlink(missing_ok=True)
                        except PermissionError:
                            pass
                for doc_info in (up_j.get("action_data") or {}).get("docs") or []:
                    lp = doc_info.get("local_path")
                    if lp and Path(lp).exists():
                        try:
                            Path(lp).unlink(missing_ok=True)
                        except PermissionError:
                            pass
                db = SessionLocal()
                try:
                    db.query(TicketModel).filter(TicketModel.ticket_id == tid).delete(synchronize_session=False)
                    db.commit()
                finally:
                    db.close()

    def test_telegram_inline_buttons_pdf_upload_and_turn_notification(self):
        tmp_sess = Path(_TMP_DIR.name) / "ai_sessions"
        tmp_sess.mkdir(parents=True, exist_ok=True)
        mock_tg = MagicMock()
        mock_tg.is_configured = True
        mock_tg.send_message.return_value = {"ok": True}
        mock_tg.send_photo.return_value = {"ok": True}
        mock_tg.send_document.return_value = {"ok": True}
        mock_tg.download_file_by_id.return_value = (b"%PDF-1.4\n%Telegram Report", "rx_report.pdf")

        with (
            patch.object(voice_service_module, "AI_SESSIONS_DIR", tmp_sess),
            patch.dict(voice_service_module._sessions, {}, clear=True),
            patch("app.routers.mobile_session.get_supabase_client", return_value=None),
        ):
            r0 = handle_telegram_update(
                {"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111, "first_name": "Karan"}, "text": "/start"}},
                client=mock_tg,
                send_reply=True,
            )
            self.assertEqual(r0["intake_stage"], "ASK_LANGUAGE")
            self.assertIn("inline_keyboard", r0["reply_markup"])

            r0_lang = handle_telegram_update(
                {"callback_query": {"id": "cb0", "data": "intake:val:English", "from": {"id": 888111, "first_name": "Karan"}, "message": {"chat": {"id": 888111}}}},
                client=mock_tg,
                send_reply=True,
            )
            self.assertEqual(r0_lang["intake_stage"], "MAIN_MENU")

            # Callback click Booking ('intake:val:1')
            r1 = handle_telegram_update(
                {"callback_query": {"id": "cb1", "data": "intake:val:1", "from": {"id": 888111, "first_name": "Karan"}, "message": {"chat": {"id": 888111}}}},
                client=mock_tg,
                send_reply=True,
            )
            self.assertEqual(r1["intake_stage"], "ASK_NAME")

            r_nm_tg = handle_telegram_update({"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "text": "Karan Gill"}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_nm_tg["intake_stage"], "ASK_AGE")
            self.assertIn("inline_keyboard", r_nm_tg["reply_markup"])
            r_age_tg = handle_telegram_update({"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "text": "40"}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_age_tg["intake_stage"], "ASK_PHONE")
            self.assertIn("keyboard", r_age_tg["reply_markup"])
            r_ph_tg = handle_telegram_update({"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "text": "9811223344"}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_ph_tg["intake_stage"], "ASK_GENDER")
            self.assertIn("inline_keyboard", r_ph_tg["reply_markup"])
            r_gen_tg = handle_telegram_update({"callback_query": {"id": "cb5", "data": "intake:val:Male", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_gen_tg["intake_stage"], "CHOOSE_DOCTOR")
            self.assertIn("inline_keyboard", r_gen_tg["reply_markup"])
            r_doc_tg = handle_telegram_update({"callback_query": {"id": "cb7", "data": "intake:pick:1", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_doc_tg["intake_stage"], "ASK_UPLOAD_DOCS")
            self.assertIn("inline_keyboard", r_doc_tg["reply_markup"])
            handle_telegram_update({"callback_query": {"id": "cb8", "data": "intake:val:Yes", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)

            # Send PDF document in Telegram chat
            r_pdf = handle_telegram_update(
                {"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "document": {"file_id": "FILE123", "file_name": "rx_report.pdf", "mime_type": "application/pdf"}}},
                client=mock_tg,
                send_reply=True,
            )
            self.assertEqual(r_pdf["intake_stage"], "UPLOAD_DOCS_QR")
            self.assertIsNotNone(r_pdf.get("uploaded_document"))

            r_notes_tg = handle_telegram_update({"callback_query": {"id": "cb9", "data": "intake:val:Done", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_notes_tg["intake_stage"], "ASK_EXTRA_NOTES")
            r_rev = handle_telegram_update({"callback_query": {"id": "cb9b", "data": "intake:val:Skip", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_rev["intake_stage"], "REVIEW_DETAILS")
            r_ok = handle_telegram_update({"callback_query": {"id": "cb10", "data": "intake:val:Confirm", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            self.assertEqual(r_ok["intake_stage"], "COMPLETED")
            mock_tg.send_photo.assert_called()
            self.assertIn("_card.png", str(mock_tg.send_photo.call_args[0][1]))
            mock_tg.send_document.assert_called()

            # Verify unified turn notification reaches BOTH WhatsApp & Telegram!
            tid = r_ok["action_data"]["ticket_id"]
            try:
                tck = queue_service.get_ticket(tid)
                from app.services import turn_notification_service as _tns
                _tns._RECENT_TURN_ALERTS.clear()
                with (
                    patch("app.services.whatsapp_service.send_now_calling_dm_async") as mock_wa_turn,
                    patch("tgbot.storage.TelegramBotClient", return_value=mock_tg),
                ):
                    prev_calls = mock_tg.send_message.call_count
                    n_res = notify_patient_turn(tck, event_type="now_calling")
                    mock_wa_turn.assert_called_once()
                    self.assertTrue(n_res["telegram"]["ok"])
                    self.assertGreater(mock_tg.send_message.call_count, prev_calls)
            finally:
                db = SessionLocal()
                try:
                    db.query(TicketModel).filter(TicketModel.ticket_id == tid).delete(synchronize_session=False)
                    db.commit()
                finally:
                    db.close()

    def test_indian_names_spelling_accents_and_stt_patience(self):
        import asyncio
        import numpy as np
        from app.services.ai_voice import stt_service
        from app.services.ai_voice.intake_flow import _clean_candidate_name

        # 1. Letter-by-letter spelling & Indian accent homophone recovery
        self.assertEqual(_clean_candidate_name("D A L W I N D E R S I N G H"), "Dalwinder Singh")
        self.assertEqual(_clean_candidate_name("D.A.L.W.I.N.D.E.R. S.I.N.G.H."), "Dalwinder Singh")
        self.assertEqual(_clean_candidate_name("dal window sing"), "Dalwinder Singh")
        self.assertEqual(_clean_candidate_name("dal vendor singh"), "Dalwinder Singh")
        self.assertEqual(_clean_candidate_name("they will win"), "")
        self.assertEqual(_clean_candidate_name("though"), "")
        self.assertEqual(stt_service.transliterate_devanagari_to_roman("दलविंदर सिंह"), "Dalwinder Singh")

        # 2. Multi-pause word-by-word & chunked letter-by-letter ASK_NAME accumulation
        tmp_sess = Path(_TMP_DIR.name) / "ai_sessions_names"
        tmp_sess.mkdir(parents=True, exist_ok=True)
        with (
            patch.object(voice_service_module, "AI_SESSIONS_DIR", tmp_sess),
            patch.dict(voice_service_module._sessions, {}, clear=True),
        ):
            sid = "test-indian-name-chunks"
            self.client.post("/api/v1/ai_voice/greet", json={"session_id": sid, "lang": "en-IN", "reset": True})
            self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "English"})
            self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "1"})

            # Noise glitches ('though', 'they will win') are ignored safely without polluting chunks
            r_g1 = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "though"}).json()
            self.assertEqual(r_g1["intake_stage"], "ASK_NAME")
            r_g2 = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "they will win"}).json()
            self.assertEqual(r_g2["intake_stage"], "ASK_NAME")

            # Spell letter-by-letter across pauses: 'D A L' -> 'W I N D E R' -> 'S I N G H'
            p1 = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "D A L"}).json()
            self.assertEqual(p1["intake_stage"], "ASK_NAME")
            self.assertIn("dal", p1["reply"].lower())
            p2 = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "W I N D E R"}).json()
            self.assertEqual(p2["intake_stage"], "ASK_NAME")
            p3 = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "S I N G H"}).json()
            self.assertEqual(p3["intake_stage"], "ASK_AGE")
            self.assertIn("Dalwinder Singh", p3["reply"])

            # Clear & test slow word-by-word ('Harpreet' -> 'Kaur')
            self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "main menu"})
            self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "1"})
            w1 = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "Harpreet"}).json()
            self.assertEqual(w1["intake_stage"], "ASK_NAME")
            self.assertTrue(any("Harpreet" in (b.get("label") or "") for b in (w1.get("quick_replies") or [])))
            w2 = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "Kaur"}).json()
            self.assertEqual(w2["intake_stage"], "ASK_AGE")
            self.assertIn("Harpreet Kaur", w2["reply"])

        # 3. Parallel STT ranking picks Devanagari Indian name over 'though' / 'they will win' + patient silence
        pcm_tone = (np.sin(np.linspace(0, 60, 16000)) * 3000).astype(np.int16).tobytes()
        with (
            patch.object(stt_service, "is_elevenlabs_stt_ready", return_value=True),
            patch.object(stt_service, "_elevenlabs_scribe_sync", return_value="though"),
            patch.object(
                stt_service,
                "_google_recognize_sync",
                side_effect=lambda _b, lang="en-IN": "दलविंदर सिंह" if "hi" in lang else "they will win",
            ),
        ):
            txt, eng = asyncio.run(
                stt_service.transcribe_pcm_hybrid(pcm_tone, lang="en-IN", use_google=True, intake_stage="ASK_NAME")
            )
            self.assertEqual(txt, "Dalwinder Singh")
            self.assertIn("translit", eng)

        # Verify SpeechStreamSession does NOT prematurely cut off after 1.5s silence during ASK_NAME
        with patch.object(stt_service, "get_vosk_model", return_value=None):
            sess = stt_service.SpeechStreamSession(lang="en-IN", use_google=True, intake_stage="ASK_NAME")
            loud = (np.sin(np.linspace(0, 20, 4096)) * 2500).astype(np.int16).tobytes()
            quiet = b"\x00\x00" * 4096  # ~256ms per block
            asyncio.run(sess.feed_pcm(loud))
            for _ in range(6):  # ~1.53s silence
                ev_mid = asyncio.run(sess.feed_pcm(quiet))
                self.assertFalse(ev_mid.get("utterance_done"))
            with patch.object(stt_service, "transcribe_pcm_hybrid", return_value=("Dalwinder Singh", "test")):
                ev_flush = asyncio.run(sess.flush_utterance())
                self.assertTrue(ev_flush.get("utterance_done"))
                self.assertEqual(ev_flush.get("final"), "Dalwinder Singh")

    def test_doctor_desk_strictly_filters_assigned_patients(self):
        from datetime import datetime, timedelta
        from app.core.database import SessionLocal, TicketModel
        from app.services.queue_service import queue_service

        db = SessionLocal()
        t_amit_prev = "tck-amitprev0"
        t_amit_id = "tck-amitonly1"
        t_iyer_id = "tck-iyeronly1"
        prev_now = [(r.ticket_id, r.status, r.rss_rank) for r in db.query(TicketModel).filter(TicketModel.status == "NOW_CALLING", TicketModel.doctor_id == "doc_1").all()]
        try:
            db.query(TicketModel).filter(TicketModel.ticket_id.in_([t_amit_prev, t_amit_id, t_iyer_id])).delete(synchronize_session=False)
            now = datetime.utcnow()
            db.add(TicketModel(
                ticket_id=t_amit_prev,
                token_number="GEN-900",
                department_id="dep_gen",
                department_name="General Medicine",
                doctor_id="doc_1",
                doctor_name="Dr. Amit Sharma",
                room_number="Room 101",
                patient_name="Amit Current",
                patient_phone="9876500000",
                status="NOW_CALLING",
                priority_level="STANDARD",
                triage_score=1,
                call_attempts=1,
                last_called_at=now,
                next_call_at=now + timedelta(seconds=90),
                rss_rank=1,
                rss_score=100.0,
                total_fee=35.0,
                created_at=now - timedelta(seconds=10),
            ))
            db.add(TicketModel(
                ticket_id=t_amit_id,
                token_number="GEN-901",
                department_id="dep_gen",
                department_name="General Medicine",
                doctor_id="doc_1",
                doctor_name="Dr. Amit Sharma",
                room_number="Room 101",
                patient_name="Amit Assigned",
                patient_phone="9876500001",
                status="WAITING",
                priority_level="URGENT",
                triage_score=500,
                rss_rank=2,
                rss_score=5000.0,
                total_fee=35.0,
                created_at=now,
            ))
            db.add(TicketModel(
                ticket_id=t_iyer_id,
                token_number="GEN-902",
                department_id="dep_gen",
                department_name="General Medicine",
                doctor_id="doc_5",
                doctor_name="Dr. Rajesh Iyer",
                room_number="Room 102",
                patient_name="Iyer Assigned",
                patient_phone="9876500002",
                status="WAITING",
                priority_level="EMERGENCY",
                triage_score=999,
                rss_rank=1,
                rss_score=9999.0,
                total_fee=35.0,
                created_at=now,
            ))
            db.commit()

            b_amit = self.client.get("/api/v1/queue/board?doctor_id=doc_1").json()
            waiting_ids = {t["ticket_id"] for t in (b_amit.get("waiting_queue") or [])}
            self.assertIn(t_amit_id, waiting_ids)
            self.assertNotIn(t_iyer_id, waiting_ids)
            for row in b_amit.get("waiting_queue") or []:
                self.assertEqual(row.get("doctor_id"), "doc_1")
            if b_amit.get("now_calling"):
                self.assertEqual(b_amit["now_calling"].get("doctor_id"), "doc_1")
                self.assertNotEqual(b_amit["now_calling"].get("ticket_id"), t_iyer_id)

            db.expire_all()
            iyer_before_call = db.query(TicketModel).filter(TicketModel.ticket_id == t_iyer_id).first().status

            called = queue_service.call_next(doctor_id="doc_1", room_number="Room 101")
            self.assertIsNotNone(called)
            self.assertEqual(called.doctor_id, "doc_1")
            self.assertEqual(called.ticket_id, t_amit_id)

            db.expire_all()
            iyer_row = db.query(TicketModel).filter(TicketModel.ticket_id == t_iyer_id).first()
            self.assertEqual(iyer_row.status, iyer_before_call)
            self.assertNotEqual(iyer_row.status, "IN_CONSULTATION")

            # Another doctor with zero assigned waiting patients must NOT pull doc_5's ticket
            none_called = queue_service.call_next(doctor_id="doc_26", room_number="Room 404")
            self.assertIsNone(none_called)
            db.expire_all()
            self.assertEqual(db.query(TicketModel).filter(TicketModel.ticket_id == t_iyer_id).first().status, iyer_before_call)
        finally:
            from pathlib import Path
            rekov_dir = Path(__file__).resolve().parent
            for leftover in (t_amit_prev, t_amit_id, t_iyer_id):
                (rekov_dir / "data" / "receptionist" / "tickets" / f"{leftover}.json").unlink(missing_ok=True)
            db.query(TicketModel).filter(TicketModel.ticket_id.in_([t_amit_prev, t_amit_id, t_iyer_id])).delete(synchronize_session=False)
            for tid_p, st_p, rk_p in prev_now:
                r = db.query(TicketModel).filter(TicketModel.ticket_id == tid_p).first()
                if r:
                    r.status = st_p
                    r.rss_rank = rk_p
                    db.add(r)
            db.commit()
            db.close()

    def test_doctor_copilot_attaches_and_analyzes_all_documents(self):
        import io
        import json
        import shutil
        from datetime import datetime, timedelta
        from pathlib import Path
        from app.core.database import MobileSession, SessionLocal, TicketModel

        tid = "tck-copilotalldocs1"
        sid = "sess-copilotalldocs1"
        rekov_dir = Path(__file__).resolve().parent
        doc_dir = rekov_dir / "data" / "patient_docs" / sid
        doc_dir.mkdir(parents=True, exist_ok=True)
        arch_path = rekov_dir / "data" / "receptionist" / "tickets" / f"{tid}.json"

        rx_txt = doc_dir / "rx_cardiology_note.txt"
        rx_txt.write_text(
            "City Heart Clinic\nDr. Arvind Rao\nBP: 168/102 mmHg\nPulse: 114 bpm\nSpO2: 91%\n"
            "Symptoms: chest tightness, exertional dyspnea\n"
            "Tab Metoprolol 50mg OD\nTab Atorvastatin 20mg HS\n",
            encoding="utf-8",
        )
        lab_txt = doc_dir / "lab_panel_report.txt"
        lab_txt.write_text(
            "Metro Diagnostics Lab\nHbA1c: 8.4%\nTroponin I: negative\nCap Aspirin 75mg OD\n",
            encoding="utf-8",
        )
        extra_txt = doc_dir / "discharge_summary.txt"
        extra_txt.write_text(
            "Follow-up Cardiology Review\nTemp: 38.7 C\nTab Paracetamol 650mg SOS\n",
            encoding="utf-8",
        )
        fourth_txt = doc_dir / "referral_letter_4.txt"
        fourth_txt.write_text(
            "Referring Physician: Dr. Meera Nair\nSymptoms: palpitations\nTab Clopidogrel 75mg OD\n",
            encoding="utf-8",
        )

        db = SessionLocal()
        try:
            db.query(TicketModel).filter(TicketModel.ticket_id == tid).delete(synchronize_session=False)
            db.query(MobileSession).filter(MobileSession.session_id == sid).delete(synchronize_session=False)
            now = datetime.utcnow()
            db.add(MobileSession(
                session_id=sid,
                patient_name="Copilot Doc Patient",
                patient_phone="9876543999",
                department_id="dep_gen",
                chief_complaint="Chest heaviness and fever for 2 days",
                status="SUBMITTED",
                created_at=now,
                expires_at=now + timedelta(hours=6),
                documents=json.dumps([
                    {"name": rx_txt.name, "url": f"/api/v1/sessions/{sid}/files/{rx_txt.name}", "type": "prescription"},
                    {"name": lab_txt.name, "url": f"/api/v1/sessions/{sid}/files/{lab_txt.name}", "type": "lab"},
                    {"name": extra_txt.name, "url": f"/api/v1/sessions/{sid}/files/{extra_txt.name}", "type": "summary"},
                    {"name": fourth_txt.name, "url": f"/api/v1/sessions/{sid}/files/{fourth_txt.name}", "type": "referral"},
                ]),
            ))
            db.add(TicketModel(
                ticket_id=tid,
                token_number="GEN-995",
                department_id="dep_gen",
                department_name="General Medicine",
                doctor_id="doc_1",
                doctor_name="Dr. Amit Sharma",
                room_number="Room 101",
                patient_name="Copilot Doc Patient",
                patient_phone="9876543999",
                patient_age=54,
                patient_gender="M",
                session_id=sid,
                status="NOW_CALLING",
                priority_level="EMERGENCY",
                triage_score=9,
                rss_rank=1,
                rss_score=9500.0,
                total_fee=35.0,
                created_at=now,
                attached_docs=json.dumps([
                    {"name": rx_txt.name, "url": f"/api/v1/sessions/{sid}/files/{rx_txt.name}", "type": "prescription"},
                ]),
            ))
            db.commit()

            # 1. Brief endpoint must attach & scan ALL 4 files (beyond previous [:3] limit!)
            res = self.client.post("/api/v1/ai/doctor-copilot", json={
                "ticket_id": tid,
                "doctor_id": "doc_1",
                "doctor_name": "Dr. Amit Sharma",
                "mode": "brief",
            })
            self.assertEqual(res.status_code, 200, res.text)
            data = res.json()
            self.assertTrue(data["ok"])
            names = [d["name"] for d in data["attached_docs"]]
            self.assertEqual(len(names), 4)
            for fname in (rx_txt.name, lab_txt.name, extra_txt.name, fourth_txt.name):
                self.assertIn(fname, names)
                self.assertIn(fname, data["reply"])
            self.assertIn("Metoprolol", data["reply"])
            self.assertIn("Clopidogrel", data["reply"])
            self.assertTrue(any("SpO2 91%" in a for a in data["ticket"]["alerts"]))

            # 2. Interactive medication question across all attached docs
            res_q = self.client.post("/api/v1/ai/doctor-copilot", json={
                "ticket_id": tid,
                "doctor_id": "doc_1",
                "message": "List all medications and doses",
                "mode": "chat",
                "history": [{"role": "assistant", "content": data["reply"]}],
            })
            self.assertEqual(res_q.status_code, 200, res_q.text)
            q_data = res_q.json()
            self.assertTrue(len(q_data["reply"]) > 20)

            # 3. Real-time upload from inside Doctor Copilot popup attaches 5th document and analyzes it
            res_up = self.client.post(
                "/api/v1/ai/doctor-copilot/upload",
                data={"ticket_id": tid, "doctor_id": "doc_1", "doc_type": "ecg_note"},
                files={"file": ("ecg_rhythm_5.txt", b"ECG Report: Sinus tachycardia 118 bpm\n", "text/plain")},
            )
            self.assertEqual(res_up.status_code, 200, res_up.text)
            up_data = res_up.json()
            self.assertEqual(len(up_data["attached_docs"]), 5)
            self.assertTrue(any("ecg_rhythm_5" in d["name"] for d in up_data["attached_docs"]))
            self.assertIn("Sinus tachycardia", up_data["reply"])
        finally:
            db.query(TicketModel).filter(TicketModel.ticket_id == tid).delete(synchronize_session=False)
            db.query(MobileSession).filter(MobileSession.session_id == sid).delete(synchronize_session=False)
            db.commit()
            db.close()
            arch_path.unlink(missing_ok=True)
            shutil.rmtree(doc_dir, ignore_errors=True)

    def test_doctor_copilot_uses_shared_receptionist_qwen_engine_and_queue_db(self):
        """Verify Doctor Copilot uses the shared Receptionist Qwen engine & handles idle queue/DB without crashing."""
        from datetime import datetime
        from app.core.database import SessionLocal, TicketModel

        tid_wait = "tck-copilotwaitq1"
        db = SessionLocal()
        try:
            db.query(TicketModel).filter(TicketModel.ticket_id == tid_wait).delete(synchronize_session=False)
            db.add(TicketModel(
                ticket_id=tid_wait,
                token_number="GEN-996",
                department_id="dep_gen",
                department_name="General Medicine",
                doctor_id="doc_1",
                doctor_name="Dr. Amit Sharma",
                room_number="Room 101",
                patient_name="Queue Qwen Patient",
                status="WAITING",
                priority_level="STANDARD",
                triage_score=2,
                rss_rank=1,
                total_fee=35.0,
                created_at=datetime.utcnow(),
                attached_docs='[{"name":"cbc_report.pdf","url":"/api/v1/sessions/s1/files/cbc_report.pdf","type":"pdf"}]',
            ))
            db.commit()

            with patch(
                "app.services.ai_voice.llm_brain.generate_llm_reply",
                return_value=("GEN-996 Queue Qwen Patient has cbc_report.pdf attached.", "offline:Qwen/Qwen2.5-0.5B-Instruct"),
            ) as mock_qwen:
                # 1. Opening popup with NO called patient (doctor_id only) must not crash on missing TicketModel columns
                res_brief = self.client.post("/api/v1/ai/doctor-copilot", json={
                    "doctor_id": "doc_1",
                    "doctor_name": "Dr. Amit Sharma",
                    "mode": "brief",
                })
                self.assertEqual(res_brief.status_code, 200, res_brief.text)
                b_data = res_brief.json()
                self.assertTrue(b_data["ok"])
                self.assertTrue(b_data["backend"].startswith("qwen+"))
                self.assertIn("GEN-996", b_data["reply"])

                # 2. Asking waiting/DB question invokes the same Qwen engine (force_qwen=True) & returns ticket cards
                res_chat = self.client.post("/api/v1/ai/doctor-copilot", json={
                    "doctor_id": "doc_1",
                    "doctor_name": "Dr. Amit Sharma",
                    "message": "Which waiting patient has attached files?",
                    "mode": "chat",
                })
                self.assertEqual(res_chat.status_code, 200, res_chat.text)
                c_data = res_chat.json()
                self.assertEqual(c_data["backend"], "qwen+offline:Qwen/Qwen2.5-0.5B-Instruct")
                self.assertIn("GEN-996", c_data["reply"])
                self.assertTrue(mock_qwen.called)
                self.assertTrue(mock_qwen.call_args.kwargs.get("force_qwen"))
        finally:
            db.query(TicketModel).filter(TicketModel.ticket_id == tid_wait).delete(synchronize_session=False)
            db.commit()
            db.close()


if __name__ == "__main__":
    unittest.main()
