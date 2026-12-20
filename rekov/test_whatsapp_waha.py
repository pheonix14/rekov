"""
Tests for WAHA (`devlikeapro/waha`) WhatsApp integration in REKOV.
Uses a temporary DATA_DIR for SQLite and mocks outbound HTTP requests to WAHA.
"""

import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

# Isolate SQLite DB before importing app modules
_TMP_DIR = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["DATA_DIR"] = _TMP_DIR.name
os.environ["WP_CONFIG_FILE"] = str(Path(_TMP_DIR.name) / "wp.json")
os.environ["WAHA_BASE_URL"] = "http://mock-waha:3000"
os.environ["WAHA_API_KEY"] = "test-secret-key"
os.environ["WAHA_SESSION"] = "default"
os.environ["WAHA_ENABLED"] = "true"
os.environ["WAHA_DEFAULT_COUNTRY_CODE"] = "91"

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402
from app.core.database import SessionLocal, TicketModel, engine  # noqa: E402
from app.schemas.kiosk_schemas import PatientRegistration, QueueTicket, TicketCreateRequest  # noqa: E402
from app.services import queue_service as queue_service_module  # noqa: E402
from app.services import whatsapp_service  # noqa: E402
from app.services.ai_voice import voice_service as voice_service_module  # noqa: E402
from app.services.queue_service import queue_service  # noqa: E402


def tearDownModule():
    try:
        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


def _mock_waha_ok(*args, **kwargs):
    resp = MagicMock()
    resp.ok = True
    resp.status_code = 201
    resp.headers = {"content-type": "application/json"}
    resp.json.return_value = {"id": "wamid-test-123", "sent": True}
    return resp


class TestWahaWhatsappIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_phone_normalization_and_chat_id(self):
        self.assertEqual(whatsapp_service.format_phone_number("9876543210"), "919876543210")
        self.assertEqual(whatsapp_service.format_phone_number("+91 98765-43210"), "919876543210")
        self.assertEqual(whatsapp_service.format_phone_number("09876543210"), "919876543210")
        self.assertEqual(whatsapp_service.format_phone_number("919876543210"), "919876543210")
        self.assertEqual(whatsapp_service.to_waha_chat_id("9876543210"), "919876543210@c.us")
        self.assertEqual(whatsapp_service.to_waha_chat_id("919876543210@c.us"), "919876543210@c.us")
        self.assertIsNone(whatsapp_service.to_waha_chat_id("0000000000"))
        self.assertIsNone(whatsapp_service.to_waha_chat_id("9999999999"))
        self.assertIsNone(whatsapp_service.to_waha_chat_id("12345"))
        self.assertIsNone(whatsapp_service.to_waha_chat_id(""))

    @patch.dict(
        os.environ,
        {
            "WAHA_BASE_URL": "http://mock-waha:3000",
            "WAHA_API_KEY": "test-secret-key",
            "WAHA_SESSION": "default",
            "WAHA_ENABLED": "true",
        },
    )
    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    def test_send_whatsapp_dm_payload_and_headers(self, mock_post):
        res = whatsapp_service.send_whatsapp_dm("9876543210", "Welcome to REKOV!")
        self.assertTrue(res["ok"])
        self.assertEqual(res["chat_id"], "919876543210@c.us")
        mock_post.assert_called_once()
        call_url = mock_post.call_args[0][0]
        call_kwargs = mock_post.call_args[1]
        self.assertEqual(call_url, "http://mock-waha:3000/api/sendText")
        self.assertEqual(call_kwargs["headers"]["X-Api-Key"], "test-secret-key")
        self.assertEqual(
            call_kwargs["json"],
            {
                "session": "default",
                "chatId": "919876543210@c.us",
                "text": "Welcome to REKOV!",
            },
        )

    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    def test_bot_send_endpoint(self, mock_post):
        resp = self.client.post(
            "/api/v1/bot/whatsapp/send",
            json={"phone_number": "919876543210", "message": "Token GEN-105 ready"},
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["chat_id"], "919876543210@c.us")
        mock_post.assert_called_once()

    def test_bot_send_invalid_phone_returns_400(self):
        resp = self.client.post(
            "/api/v1/bot/whatsapp/send",
            json={"phone_number": "0000000000", "message": "Should skip"},
        )
        self.assertEqual(resp.status_code, 400)

    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    def test_waha_webhook_conversation_flow(self, mock_post):
        tmp_sessions_dir = Path(_TMP_DIR.name) / "ai_sessions"
        tmp_sessions_dir.mkdir(parents=True, exist_ok=True)
        with (
            patch.object(voice_service_module, "AI_SESSIONS_DIR", tmp_sessions_dir),
            patch.dict(voice_service_module._sessions, {}, clear=True),
        ):
            # Ignore fromMe messages to avoid reply loops
            ignored = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": True, "body": "hi"}},
            )
            self.assertEqual(ignored.status_code, 200)
            self.assertEqual(ignored.json()["status"], "ignored")
            mock_post.assert_not_called()

            # Incoming 'hi' -> triggers assistant greeting
            r_hi = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "hi"}},
            )
            self.assertEqual(r_hi.status_code, 200)
            self.assertEqual(r_hi.json()["status"], "queued")

            # 'guided registration' -> enters guided registration pipeline and asks name
            r1 = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "guided registration"}},
            )
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.json()["status"], "queued")
            self.assertIn("name", mock_post.call_args[1]["json"]["text"].lower())

            # Name -> directly asks age (no per-field confirmation)
            r2 = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "Aarav Sharma"}},
            )
            self.assertEqual(r2.status_code, 200)
            self.assertIn("aarav sharma", mock_post.call_args[1]["json"]["text"].lower())
            self.assertIn("age", mock_post.call_args[1]["json"]["text"].lower())

            # Age -> directly offers WhatsApp detected phone or add another
            r_age = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "28"}},
            )
            self.assertEqual(r_age.status_code, 200)
            self.assertIn("9876543210", mock_post.call_args[1]["json"]["text"].lower())

            # Provide 10-digit Phone -> directly asks gender
            r3 = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "9876543210"}},
            )
            self.assertEqual(r3.status_code, 200)
            self.assertIn("gender", mock_post.call_args[1]["json"]["text"].lower())

            # Gender -> directly shows doctors list
            r_g = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "Male"}},
            )
            self.assertEqual(r_g.status_code, 200)
            self.assertIn("doctor", mock_post.call_args[1]["json"]["text"].lower())

            # Select first doctor ('1') -> asks document upload -> skip ('no') -> review details
            r7 = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "1"}},
            )
            self.assertEqual(r7.status_code, 200)
            self.assertIn("document", mock_post.call_args[1]["json"]["text"].lower())

            r8 = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "no"}},
            )
            self.assertEqual(r8.status_code, 200)
            self.assertIn("extra notes", mock_post.call_args[1]["json"]["text"].lower())

            r8b = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "no extra allergies"}},
            )
            self.assertEqual(r8b.status_code, 200)
            self.assertIn("almost done", mock_post.call_args[1]["json"]["text"].lower())

            # Confirm registration ('yes') -> books ticket & dispatches User PDF + creates WhatsappSession
            r9 = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                json={"event": "message", "session": "default", "payload": {"from": "919876543210@c.us", "fromMe": False, "body": "yes"}},
            )
            self.assertEqual(r9.status_code, 200)
            sent_texts = [
                (c.kwargs.get("json") or {}).get("text")
                or (c.kwargs.get("json") or {}).get("caption")
                or ""
                for c in mock_post.call_args_list
            ]
            self.assertTrue(
                any("registration confirmed" in txt.lower() for txt in sent_texts),
                f"Expected registration confirmation in WhatsApp outputs, got: {sent_texts[-3:]}",
            )

            latest = self.client.get("/api/v1/kiosk/whatsapp/latest")
            self.assertEqual(latest.status_code, 200)
            self.assertEqual(latest.json()["status"], "found")
            self.assertEqual(latest.json()["phone_number"], "919876543210")

    def test_kiosk_whatsapp_webhook_accepts_waha_payload(self):
        resp = self.client.post(
            "/api/v1/kiosk/whatsapp/webhook",
            json={"event": "message", "payload": {"from": "919988776655@c.us", "fromMe": False, "body": "hello"}},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["status"], "success")
        self.assertEqual(resp.json()["phone_number"], "919988776655")

        latest = self.client.get("/api/v1/kiosk/whatsapp/latest")
        self.assertEqual(latest.status_code, 200)
        self.assertEqual(latest.json()["phone_number"], "919988776655")

    def test_mobile_session_submit_sends_welcome_dm(self):
        created = self.client.post("/api/v1/sessions/create").json()
        sid = created["session_id"]

        with patch("app.routers.mobile_session.send_registration_welcome_dm_async") as mock_async:
            sub = self.client.post(
                f"/api/v1/sessions/{sid}/submit",
                json={
                    "patient_name": "Priya Nair",
                    "patient_phone": "9876543210",
                    "department_id": "dep_card",
                    "chief_complaint": "Chest checkup",
                },
            )
            self.assertEqual(sub.status_code, 200)
            mock_async.assert_called_once()
            kwargs = mock_async.call_args[1]
            self.assertEqual(kwargs["phone"], "9876543210")
            self.assertEqual(kwargs["patient_name"], "Priya Nair")
            self.assertEqual(kwargs["session_id"], sid)

    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    def test_create_ticket_and_call_next_trigger_waha(self, mock_post):
        done_event = threading.Event()
        orig_send = queue_service_module.send_ticket_confirmation_dm

        def _wrapped_send(tck):
            try:
                return orig_send(tck)
            finally:
                done_event.set()

        req = TicketCreateRequest(
            department_id="dep_gen",
            doctor_id="doc_1",
            combo_package_ids=[],
            patient=PatientRegistration(
                national_id="ID-999999",
                full_name="Kabir Sen",
                phone="9876543210",
                age=28,
                gender="M",
            ),
        )
        req2 = TicketCreateRequest(
            department_id="dep_gen",
            doctor_id="doc_1",
            combo_package_ids=[],
            patient=PatientRegistration(
                national_id="ID-999998",
                full_name="Asha Verma",
                phone="9876501234",
                age=31,
                gender="F",
            ),
        )
        with (
            patch.object(queue_service_module, "DATA_DIR", _TMP_DIR.name),
            patch.object(queue_service, "_append_receipt"),
            patch.object(queue_service_module, "generate_receipts", return_value=("u.pdf", "o.pdf")),
            patch.object(queue_service_module, "upload_receipt", return_value="https://example.com/r.pdf"),
            patch.object(queue_service_module, "send_ticket_confirmation_dm", side_effect=_wrapped_send),
        ):
            ticket = queue_service.create_ticket(req)
            self.assertTrue(done_event.wait(timeout=8.0))
            self.assertGreaterEqual(mock_post.call_count, 1)
            sent_text = mock_post.call_args[1]["json"]["text"]
            self.assertIn(ticket.token_number, sent_text)
            self.assertIn("https://example.com/r.pdf", sent_text)

            # Resend ticket endpoint
            resend = self.client.post(f"/api/v1/bot/whatsapp/send-ticket/{ticket.ticket_id}")
            self.assertEqual(resend.status_code, 200)
            self.assertTrue(resend.json()["ok"])

            # Create a second waiting ticket (RSS auto-promotes #1 when slot is free)
            done_event.clear()
            ticket2 = queue_service.create_ticket(req2)
            self.assertTrue(done_event.wait(timeout=8.0))

        # Now-calling notification on call_next
        with patch("app.services.whatsapp_service.send_now_calling_dm_async") as mock_call_dm:
            called = queue_service.call_next(doctor_id="doc_1", room_number="Room 101")
            self.assertIsNotNone(called)
            import time as _t; _t.sleep(0.15)
            mock_call_dm.assert_called_once()
            self.assertEqual(mock_call_dm.call_args[0][0].ticket_id, ticket2.ticket_id)

        # Cleanup test tickets from isolated DB
        db = SessionLocal()
        try:
            db.query(TicketModel).filter(
                TicketModel.ticket_id.in_([ticket.ticket_id, ticket2.ticket_id])
            ).delete(synchronize_session=False)
            db.commit()
        finally:
            db.close()

    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    def test_notify_upcoming_sends_waha_alert(self, mock_post):
        sample_ticket = QueueTicket(
            ticket_id="tck-test1234",
            token_number="CARD-101",
            department_id="dep_card",
            department_name="Cardiology",
            doctor_id="doc_2",
            doctor_name="Dr. Elena Rostova",
            room_number="Room 204",
            patient_name="Rohan Mehta",
            patient_phone="9876543210",
            status="WAITING",
            priority_level="URGENT",
            triage_score=5,
            combos_selected=[],
            total_fee=65.0,
            created_at="12:00:00",
            estimated_call_time="~5 mins",
            receipt_pdf_url=None,
        )
        with patch.object(queue_service, "get_ticket", return_value=sample_ticket):
            resp = self.client.post("/api/v1/queue/notify-upcoming/tck-test1234")
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertEqual(data["status"], "sent")
            self.assertTrue(data["whatsapp_sent"])
            self.assertEqual(data["chat_id"], "919876543210@c.us")
            mock_post.assert_called_once()
            self.assertIn("CARD-101", mock_post.call_args[1]["json"]["text"])

    @patch("app.services.whatsapp_service.requests.get")
    def test_waha_status_and_settings_endpoints(self, mock_get):
        resp_mock = MagicMock()
        resp_mock.ok = True
        resp_mock.status_code = 200
        resp_mock.headers = {"content-type": "application/json"}
        resp_mock.json.return_value = [{"name": "default", "status": "WORKING"}]
        mock_get.return_value = resp_mock

        for path in ("/api/v1/bot/whatsapp/status", "/api/v1/settings/waha"):
            resp = self.client.get(path)
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["reachable"])
            self.assertEqual(body["session"], "default")
            self.assertTrue(body["api_key_configured"])
            self.assertEqual(body["sessions"][0]["status"], "WORKING")

    @patch("app.services.whatsapp_service.requests.get")
    def test_connection_server_mounts_whatsapp_router(self, mock_get):
        resp_mock = MagicMock()
        resp_mock.ok = True
        resp_mock.status_code = 200
        resp_mock.headers = {"content-type": "application/json"}
        resp_mock.json.return_value = [{"name": "default", "status": "WORKING"}]
        mock_get.return_value = resp_mock

        sys.path.insert(0, str(ROOT_DIR))
        import connection.server as unified_server

        unified_client = TestClient(unified_server.app)
        resp = unified_client.get("/api/v1/bot/whatsapp/status")
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json()["reachable"])

        waha_settings = unified_client.get("/api/v1/settings/waha")
        self.assertEqual(waha_settings.status_code, 200)
        self.assertTrue(waha_settings.json()["reachable"])

        sess = unified_client.post("/api/v1/sessions/create")
        self.assertEqual(sess.status_code, 200)
        self.assertIn("session_id", sess.json())

        connect_page = unified_client.get("/api/v1/bot/whatsapp/connect")
        self.assertEqual(connect_page.status_code, 200)
        self.assertIn("REKOV", connect_page.text)

    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    @patch("app.services.whatsapp_service.requests.get")
    def test_waha_session_start_and_qr_endpoints(self, mock_get, mock_post):
        qr_resp = MagicMock()
        qr_resp.ok = True
        qr_resp.status_code = 200
        qr_resp.headers = {"content-type": "image/png"}
        qr_resp.content = b"\x89PNG\r\n\x1a\nMOCKQR"
        mock_get.return_value = qr_resp

        started = self.client.post("/api/v1/bot/whatsapp/session/start")
        self.assertEqual(started.status_code, 200)
        self.assertTrue(started.json()["ok"])

        qr = self.client.get("/api/v1/bot/whatsapp/qr")
        self.assertEqual(qr.status_code, 200)
        self.assertEqual(qr.headers["content-type"], "image/png")
        self.assertTrue(qr.content.startswith(b"\x89PNG"))

    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    def test_wp_json_meta_cloud_and_send_test(self, mock_post):
        import json as _json
        wp_file = Path(os.environ["WP_CONFIG_FILE"])
        try:
            wp_file.write_text(
                _json.dumps({
                    "provider": "auto",
                    "default_country_code": "91",
                    "meta_cloud": {
                        "enabled": True,
                        "phone_number_id": "1234567890",
                        "access_token": "EAATESTTOKEN",
                        "api_version": "v21.0",
                    },
                    "test": {
                        "phone_number": "7001687569",
                        "message": "WP JSON Meta test",
                    },
                }),
                encoding="utf-8",
            )
            resp = self.client.post("/api/v1/bot/whatsapp/send-test")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["provider"], "meta_cloud")
            self.assertIn("graph.facebook.com/v21.0/1234567890/messages", mock_post.call_args[0][0])
            self.assertEqual(mock_post.call_args[1]["json"]["to"], "917001687569")
        finally:
            if wp_file.exists():
                wp_file.unlink()

    @patch("app.services.whatsapp_service.requests.post", side_effect=_mock_waha_ok)
    @patch("app.services.whatsapp_service.requests.get")
    def test_wp_json_wasenderapi_dm_and_status(self, mock_get, mock_post):
        import json as _json

        status_resp = MagicMock()
        status_resp.ok = True
        status_resp.status_code = 200
        status_resp.headers = {"content-type": "application/json"}
        status_resp.json.return_value = {"status": "connected"}
        mock_get.return_value = status_resp

        wp_file = Path(os.environ["WP_CONFIG_FILE"])
        try:
            wp_file.write_text(
                _json.dumps({
                    "provider": "wasenderapi",
                    "default_country_code": "91",
                    "wasenderapi": {
                        "enabled": True,
                        "base_url": "https://www.wasenderapi.com",
                        "api_key": "ws-test-token-1234",
                        "webhook_secret": "ws-hook-secret",
                    },
                    "test": {
                        "phone_number": "7001687569",
                        "message": "WP JSON WaSenderAPI test",
                    },
                }),
                encoding="utf-8",
            )
            st = self.client.get("/api/v1/bot/whatsapp/status")
            self.assertEqual(st.status_code, 200)
            st_body = st.json()
            self.assertEqual(st_body["provider"], "wasenderapi")
            self.assertTrue(st_body["reachable"])
            self.assertEqual(st_body["sessions"][0]["status"], "WORKING")

            resp = self.client.post("/api/v1/bot/whatsapp/send-test")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["provider"], "wasenderapi")
            self.assertEqual(mock_post.call_args[0][0], "https://www.wasenderapi.com/api/send-message")
            self.assertEqual(mock_post.call_args[1]["headers"]["Authorization"], "Bearer ws-test-token-1234")
            self.assertEqual(mock_post.call_args[1]["json"]["to"], "+917001687569")

            # WaSenderAPI webhook payload with matching signature
            wh_resp = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                headers={"X-Webhook-Signature": "ws-hook-secret"},
                json={
                    "event": "messages.upsert",
                    "data": {
                        "key": {"remoteJid": "919876543210@s.whatsapp.net", "fromMe": False, "id": "msg1"},
                        "message": {"conversation": "hi"},
                    },
                },
            )
            self.assertEqual(wh_resp.status_code, 200)
            self.assertEqual(wh_resp.json()["provider"], "wasenderapi")
            self.assertEqual(wh_resp.json()["status"], "queued")

            # Nested WaSenderAPI messages.received payload (`data.messages` + `messageBody` + `cleanedSenderPn`)
            wh_nested = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                headers={"X-Webhook-Signature": "ws-hook-secret"},
                json={
                    "event": "messages.received",
                    "data": {
                        "messages": {
                            "key": {
                                "remoteJid": "123456789@lid",
                                "cleanedSenderPn": "919876543210",
                                "fromMe": False,
                                "id": "msg2",
                            },
                            "messageBody": "hi REG-WA-0C1602",
                            "message": {"conversation": "hi REG-WA-0C1602"},
                        }
                    },
                },
            )
            self.assertEqual(wh_nested.status_code, 200)
            self.assertEqual(wh_nested.json()["provider"], "wasenderapi")
            self.assertEqual(wh_nested.json()["status"], "queued")
            self.assertEqual(wh_nested.json()["chat_id"], "919876543210")
        finally:
            if wp_file.exists():
                wp_file.unlink()

    @patch("app.services.whatsapp_service.requests.post")
    def test_wasenderapi_file_upload_and_dispatch(self, mock_post):
        import json as _json

        up_resp = MagicMock()
        up_resp.ok = True
        up_resp.status_code = 200
        up_resp.headers = {"content-type": "application/json"}
        up_resp.json.return_value = {"success": True, "publicUrl": "https://www.wasenderapi.com/api/temp/test.pdf"}

        send_resp = MagicMock()
        send_resp.ok = True
        send_resp.status_code = 200
        send_resp.headers = {"content-type": "application/json"}
        send_resp.json.return_value = {"success": True, "data": {"msgId": 99}}
        mock_post.side_effect = [up_resp, send_resp]

        wp_file = Path(os.environ["WP_CONFIG_FILE"])
        tmp_pdf = Path(_TMP_DIR.name) / "receipt_ws.pdf"
        tmp_pdf.write_bytes(b"%PDF-1.4\n%test\n")
        try:
            wp_file.write_text(
                _json.dumps({
                    "provider": "wasenderapi",
                    "default_country_code": "91",
                    "wasenderapi": {
                        "enabled": True,
                        "base_url": "https://www.wasenderapi.com",
                        "api_key": "ws-test-token-1234",
                    },
                }),
                encoding="utf-8",
            )
            res = whatsapp_service.send_whatsapp_file("7001687569", str(tmp_pdf), caption="Receipt PDF")
            self.assertTrue(res["ok"])
            self.assertEqual(res["provider"], "wasenderapi")
            self.assertEqual(mock_post.call_count, 2)
            self.assertEqual(mock_post.call_args_list[0][0][0], "https://www.wasenderapi.com/api/upload")
            self.assertEqual(mock_post.call_args_list[1][0][0], "https://www.wasenderapi.com/api/send-message")
            self.assertEqual(mock_post.call_args_list[1][1]["json"]["documentUrl"], "https://www.wasenderapi.com/api/temp/test.pdf")
        finally:
            tmp_pdf.unlink(missing_ok=True)
            if wp_file.exists():
                wp_file.unlink()

    @patch("app.services.whatsapp_service.requests.get")
    def test_whatsapp_bot_info_uses_configured_phone_and_recovers_from_timeout(self, mock_get):
        import json as _json

        wp_file = Path(os.environ["WP_CONFIG_FILE"])
        cache_file = Path(whatsapp_service._BACKEND_DIR) / "data" / "whatsapp_manager" / "bot_phone.txt"
        old_cache_text = cache_file.read_text(encoding="utf-8") if cache_file.is_file() else None
        whatsapp_service._WA_BOT_INFO_CACHE["ts"] = 0.0
        whatsapp_service._WA_BOT_INFO_CACHE["data"] = None
        if cache_file.is_file():
            cache_file.unlink()
        try:
            wp_file.write_text(
                _json.dumps({
                    "provider": "wasenderapi",
                    "wasenderapi": {
                        "enabled": True,
                        "base_url": "https://www.wasenderapi.com",
                        "api_key": "ws-test-token-1234",
                        "bot_phone": "639301038751",
                    },
                }),
                encoding="utf-8",
            )
            info = whatsapp_service.get_whatsapp_bot_info(refresh=True)
            self.assertEqual(info["bot_phone"], "639301038751")
            self.assertEqual(info["wa_link"], "https://wa.me/639301038751")
            mock_get.assert_not_called()

            # Simulate transient timeout when bot_phone isn't configured in wp.json, then recovery after >3s
            wp_file.write_text(
                _json.dumps({
                    "provider": "wasenderapi",
                    "wasenderapi": {
                        "enabled": True,
                        "base_url": "https://www.wasenderapi.com",
                        "api_key": "ws-test-token-1234",
                    },
                }),
                encoding="utf-8",
            )
            if cache_file.is_file():
                cache_file.unlink()
            mock_get.side_effect = TimeoutError("slow wasenderapi")
            miss = whatsapp_service.get_whatsapp_bot_info(refresh=True)
            self.assertEqual(miss["bot_phone"], "")

            ok_resp = MagicMock()
            ok_resp.ok = True
            ok_resp.headers = {"content-type": "application/json"}
            ok_resp.json.return_value = {"success": True, "data": {"id": "639301038751:1@s.whatsapp.net"}}
            mock_get.side_effect = None
            mock_get.return_value = ok_resp
            whatsapp_service._WA_BOT_INFO_CACHE["ts"] -= 5.0
            recovered = whatsapp_service.get_whatsapp_bot_info()
            self.assertEqual(recovered["bot_phone"], "639301038751")
        finally:
            whatsapp_service._WA_BOT_INFO_CACHE["ts"] = 0.0
            whatsapp_service._WA_BOT_INFO_CACHE["data"] = None
            if wp_file.exists():
                wp_file.unlink()
            if old_cache_text is not None:
                cache_file.parent.mkdir(parents=True, exist_ok=True)
                cache_file.write_text(old_cache_text, encoding="utf-8")

    @patch("app.services.whatsapp_service.requests.post")
    @patch("app.services.whatsapp_service.requests.get")
    def test_wasenderapi_daily_cap_429_no_double_retry_and_status(self, mock_get, mock_post):
        import json as _json

        status_resp = MagicMock()
        status_resp.ok = True
        status_resp.status_code = 200
        status_resp.headers = {"content-type": "application/json"}
        status_resp.json.return_value = {"status": "connected"}
        mock_get.return_value = status_resp

        cap_resp = MagicMock()
        cap_resp.ok = False
        cap_resp.status_code = 429
        cap_resp.headers = {"content-type": "application/json"}
        cap_resp.json.return_value = {
            "message": "You have reached your daily trial cap of 50 messages.",
            "retry_after": 74000,
        }
        mock_post.return_value = cap_resp

        wp_file = Path(os.environ["WP_CONFIG_FILE"])
        try:
            whatsapp_service._record_wasender_send_outcome(200, {})
            wp_file.write_text(
                _json.dumps({
                    "provider": "wasenderapi",
                    "default_country_code": "91",
                    "wasenderapi": {
                        "enabled": True,
                        "base_url": "https://www.wasenderapi.com",
                        "api_key": "ws-test-token-1234",
                    },
                }),
                encoding="utf-8",
            )
            res = whatsapp_service.send_whatsapp_dm("9476495496", "Hello")
            self.assertFalse(res["ok"])
            self.assertEqual(res["status_code"], 429)
            self.assertIn("daily trial cap of 50 messages", res["error"])
            # Must NOT burn a second retry when retry_after > 30s daily cap
            mock_post.assert_called_once()

            st = self.client.get("/api/v1/bot/whatsapp/status")
            self.assertEqual(st.status_code, 200)
            st_body = st.json()
            self.assertTrue(st_body["outbound_blocked"])
            self.assertIn("daily trial cap", st_body["outbound_error"])
            self.assertGreater(st_body["retry_after"], 1000)

            # Successful 200 clears outbound_blocked state
            ok_resp = MagicMock()
            ok_resp.ok = True
            ok_resp.status_code = 200
            ok_resp.headers = {"content-type": "application/json"}
            ok_resp.json.return_value = {"success": True, "data": {"msgId": 500}}
            mock_post.return_value = ok_resp
            res2 = whatsapp_service.send_whatsapp_dm("9476495496", "Recovered")
            self.assertTrue(res2["ok"])
            st2 = self.client.get("/api/v1/bot/whatsapp/status").json()
            self.assertFalse(st2["outbound_blocked"])
        finally:
            whatsapp_service._record_wasender_send_outcome(200, {})
            if wp_file.exists():
                wp_file.unlink()

    @patch("app.services.whatsapp_service.requests.post")
    def test_wasenderapi_singular_events_remote_jid_alt_and_simulate(self, mock_post):
        import json as _json

        mock_post.side_effect = _mock_waha_ok
        wp_file = Path(os.environ["WP_CONFIG_FILE"])
        try:
            wp_file.write_text(
                _json.dumps({
                    "provider": "wasenderapi",
                    "default_country_code": "91",
                    "wasenderapi": {
                        "enabled": True,
                        "base_url": "https://www.wasenderapi.com",
                        "api_key": "ws-test-token-1234",
                        "webhook_secret": "ws-hook-secret",
                    },
                }),
                encoding="utf-8",
            )
            # Singular `message.received` event + `@lid` with `remoteJidAlt` phone
            wh_sing = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                headers={"X-Webhook-Signature": "ws-hook-secret"},
                json={
                    "event": "message.received",
                    "data": {
                        "messages": {
                            "key": {
                                "remoteJid": "29468374630423@lid",
                                "remoteJidAlt": "919476495496@s.whatsapp.net",
                                "fromMe": False,
                                "id": "msg-sing-1",
                            },
                            "messageBody": "hi REG-WA-SING01",
                        }
                    },
                },
            )
            self.assertEqual(wh_sing.status_code, 200)
            self.assertEqual(wh_sing.json()["status"], "queued")
            self.assertEqual(wh_sing.json()["chat_id"], "919476495496@s.whatsapp.net")

            # Echo/status events must be ignored
            wh_sent = self.client.post(
                "/api/v1/bot/whatsapp/webhook",
                headers={"X-Webhook-Signature": "ws-hook-secret"},
                json={"event": "message.sent", "data": {"id": "out1"}},
            )
            self.assertEqual(wh_sent.status_code, 200)
            self.assertEqual(wh_sent.json()["status"], "ignored")

            # `/simulate` must complete full flow locally without external HTTP sends or "Is that correct?"
            mock_post.reset_mock()
            sim_phone = "919476495488"
            turns = [
                ("hi REG-WA-SIM01", "ASK_LANGUAGE"),
                ("English", "MAIN_MENU"),
                ("1", "ASK_NAME"),
                ("Rohan Sharma", "ASK_AGE"),
                ("23", "WA_PHONE_CHOICE"),
                ("Keep 9476495488", "ASK_GENDER"),
                ("1", "CHOOSE_DOCTOR"),
                ("1", "ASK_UPLOAD_DOCS"),
                ("Skip Documents", "ASK_EXTRA_NOTES"),
                ("No extra allergies", "REVIEW_DETAILS"),
                ("Edit Details", "CHANGE_FIELD_PICK"),
                ("Back to Summary", "REVIEW_DETAILS"),
            ]
            for txt, expected_stage in turns:
                r = self.client.post(
                    "/api/v1/bot/whatsapp/simulate",
                    json={"phone_number": sim_phone, "message": txt},
                )
                self.assertEqual(r.status_code, 200)
                body = r.json()
                self.assertEqual(body["intake_stage"], expected_stage, msg=f"Turn {txt!r} returned {body}")
                self.assertNotIn("Is that correct?", body["reply"])
            mock_post.assert_not_called()
        finally:
            if wp_file.exists():
                wp_file.unlink()


if __name__ == "__main__":
    unittest.main()
