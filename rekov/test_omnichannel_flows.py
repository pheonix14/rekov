"""
Comprehensive tests for the upgraded omnichannel assistant across Web UI, Telegram, and WhatsApp:
  - Main menu (1. Booking, 2. See Existing Status, 3. Check Doctors) + clickable quick_replies
  - Strictly ZERO Qwen execution inside Booking steps
  - Booking steps: Name (confirm) -> Age (confirm) -> Phone (WhatsApp add-another check) -> Gender (confirm)
    -> Doctor list & select -> Add Documents (PDF saved on server across Web/TG/WA)
    -> "We are almost done" review & Change field loop (1..6) -> Register + embedded-QR PDF receipt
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
            # 1. Greet -> MAIN_MENU with 3 popup options
            g = self.client.post("/api/v1/ai_voice/greet", json={"session_id": sid, "lang": "en-IN", "reset": True}).json()
            self.assertEqual(g["intake_stage"], "MAIN_MENU")
            self.assertGreaterEqual(len(g.get("quick_replies") or []), 3)

            def _chat(msg: str):
                r = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": msg, "screen_context": {"channel": "web"}})
                self.assertEqual(r.status_code, 200)
                return r.json()

            self.assertEqual(_chat("1")["intake_stage"], "ASK_NAME")
            r_nm = _chat("Dalwinder Singh")
            self.assertEqual(r_nm["intake_stage"], "CONFIRM_NAME")
            self.assertIn("Dalwinder Singh", r_nm["reply"])
            self.assertEqual([b["value"] for b in r_nm["quick_replies"]], ["Yes", "No"])

            self.assertEqual(_chat("Yes")["intake_stage"], "ASK_AGE")
            self.assertEqual(_chat("31")["intake_stage"], "CONFIRM_AGE")
            self.assertEqual(_chat("Yes")["intake_stage"], "ASK_PHONE")

            # Reject short/dummy phone
            self.assertEqual(_chat("12345")["intake_stage"], "ASK_PHONE")
            self.assertEqual(_chat("9999999999")["intake_stage"], "ASK_PHONE")
            self.assertEqual(_chat("9876543210")["intake_stage"], "CONFIRM_PHONE")

            self.assertEqual(_chat("Yes")["intake_stage"], "ASK_GENDER")
            r_gen = _chat("Male")
            self.assertEqual(r_gen["intake_stage"], "CONFIRM_GENDER")
            self.assertEqual(_chat("Yes")["intake_stage"], "CHOOSE_DOCTOR")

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

            # Done Uploading -> REVIEW_DETAILS ("We are almost done")
            r_rev = _chat("Done")
            self.assertEqual(r_rev["intake_stage"], "REVIEW_DETAILS")
            self.assertIn("almost done", r_rev["reply"].lower())
            self.assertIn("31", r_rev["reply"])

            # Click Change -> asks 1..6 -> Change Age (2) -> 32 -> Yes -> straight back to REVIEW_DETAILS!
            r_chg = _chat("Change")
            self.assertEqual(r_chg["intake_stage"], "CHANGE_FIELD_PICK")
            self.assertEqual(_chat("2")["intake_stage"], "ASK_AGE")
            self.assertEqual(_chat("32")["intake_stage"], "CONFIRM_AGE")
            r_rev2 = _chat("Yes")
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
                    files={"file": ("MediVERSE_Receipt.pdf", pdf_bytes, "application/pdf")},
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

                # Check Doctors flow (Menu '3') -> calls Qwen!
                _chat("main menu")
                r_docs_ai = _chat("3")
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
            self.assertEqual(r0["intake_stage"], "MAIN_MENU")
            self.assertIn("inline_keyboard", r0["reply_markup"])

            # Callback click Booking ('intake:val:1')
            r1 = handle_telegram_update(
                {"callback_query": {"id": "cb1", "data": "intake:val:1", "from": {"id": 888111, "first_name": "Karan"}, "message": {"chat": {"id": 888111}}}},
                client=mock_tg,
                send_reply=True,
            )
            self.assertEqual(r1["intake_stage"], "ASK_NAME")

            handle_telegram_update({"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "text": "Karan Gill"}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"callback_query": {"id": "cb2", "data": "intake:val:Yes", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "text": "40"}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"callback_query": {"id": "cb3", "data": "intake:val:Yes", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "text": "9811223344"}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"callback_query": {"id": "cb4", "data": "intake:val:Yes", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"callback_query": {"id": "cb5", "data": "intake:val:Male", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"callback_query": {"id": "cb6", "data": "intake:val:Yes", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"callback_query": {"id": "cb7", "data": "intake:pick:1", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
            handle_telegram_update({"callback_query": {"id": "cb8", "data": "intake:val:Yes", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)

            # Send PDF document in Telegram chat
            r_pdf = handle_telegram_update(
                {"message": {"chat": {"id": 888111, "type": "private"}, "from": {"id": 888111}, "document": {"file_id": "FILE123", "file_name": "rx_report.pdf", "mime_type": "application/pdf"}}},
                client=mock_tg,
                send_reply=True,
            )
            self.assertEqual(r_pdf["intake_stage"], "UPLOAD_DOCS_QR")
            self.assertIsNotNone(r_pdf.get("uploaded_document"))

            r_rev = handle_telegram_update({"callback_query": {"id": "cb9", "data": "intake:val:Done", "from": {"id": 888111}, "message": {"chat": {"id": 888111}}}}, client=mock_tg, send_reply=True)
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


if __name__ == "__main__":
    unittest.main()
