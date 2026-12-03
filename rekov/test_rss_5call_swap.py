"""
Tests for RSS 5-call no-show rotation (`1 2 3 4` -> `2 1 3 4`) across both
automatic timer expiration (`evaluate_cycle`) and API recall/skip endpoints.
"""

import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

_TMP_DIR = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["DATA_DIR"] = _TMP_DIR.name
os.environ["WP_CONFIG_FILE"] = str(Path(_TMP_DIR.name) / "wp.json")

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
sys.path.insert(0, str(BACKEND_DIR))
if str(ROOT_DIR) not in sys.path:
    sys.path.append(str(ROOT_DIR))

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402
from app.core.database import SessionLocal, TicketModel, engine  # noqa: E402
from rss.ranking_model import RSSConfig, RSSRankingModel  # noqa: E402


def tearDownModule():
    try:
        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


def _seed_four_tickets(base_time: datetime) -> list[str]:
    db = SessionLocal()
    try:
        db.query(TicketModel).delete()
        patients = [
            ("GEN-101", "Raju Verma", "9876543210"),
            ("GEN-102", "Asha Devi", "9876543211"),
            ("GEN-103", "Karan Singh", "9876543212"),
            ("GEN-104", "Meera Nair", "9876543213"),
        ]
        ids = []
        for idx, (tok, name, phone) in enumerate(patients):
            tid = f"tck-seq-{idx + 1}"
            ids.append(tid)
            db.add(
                TicketModel(
                    ticket_id=tid,
                    token_number=tok,
                    department_id="dep_gen",
                    department_name="General Medicine",
                    doctor_id="doc_1",
                    doctor_name="Dr. Amit Sharma",
                    room_number="Room 101",
                    patient_name=name,
                    patient_phone=phone,
                    status="NOW_CALLING" if idx == 0 else "WAITING",
                    priority_level="STANDARD",
                    triage_score=1,
                    combos_selected="[]",
                    total_fee=35.0,
                    created_at=base_time + timedelta(seconds=idx),
                    estimated_call_time="~5 mins",
                    call_attempts=1 if idx == 0 else 0,
                    last_called_at=base_time if idx == 0 else None,
                    next_call_at=(base_time + timedelta(seconds=90)) if idx == 0 else None,
                    rss_score=25.0,
                    rss_rank=idx + 1,
                    no_show_count=0,
                )
            )
        db.commit()
        return ids
    finally:
        db.close()


class TestRss5CallSwap(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    @patch("app.services.whatsapp_service.send_rejected_no_reply_dm_async")
    @patch("app.services.whatsapp_service.send_stepped_back_dm_async")
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    def test_auto_timer_50_calls_without_reply_rejects_and_promotes(
        self, mock_call_dm, mock_step_dm, mock_reject_dm
    ):
        self.assertEqual(RSSConfig().max_calls, 50)
        model = RSSRankingModel(RSSConfig(max_calls=50, call_interval_seconds=90))
        t0 = datetime.utcnow()
        _seed_four_tickets(t0)

        # Calls 2..50 as each 90s interval expires
        for expected_attempt in range(2, 51):
            res = model.evaluate_cycle(now_utc=t0 + timedelta(seconds=90 * (expected_attempt - 1)))
            self.assertTrue(res["changed"])
            self.assertEqual(res["now_calling_token"], "GEN-101")
            self.assertEqual(res["events"][0]["call_attempt"], expected_attempt)

        # After Call 50 expires without reply -> auto-reject GEN-101 and promote GEN-102
        reject_res = model.evaluate_cycle(now_utc=t0 + timedelta(seconds=90 * 50))
        self.assertEqual(reject_res["now_calling_token"], "GEN-102")
        self.assertEqual(reject_res["skipped_token"], "GEN-101")
        self.assertIsNone(reject_res["stepped_back_token"])

        db = SessionLocal()
        try:
            rejected = db.query(TicketModel).filter(TicketModel.token_number == "GEN-101").one()
            now_calling = db.query(TicketModel).filter(TicketModel.status == "NOW_CALLING").one()
            self.assertEqual(rejected.status, "REJECTED")
            self.assertIsNone(rejected.next_call_at)
            self.assertEqual(rejected.rss_rank, 0)
            self.assertIn("Auto-rejected", rejected.promotion_note or "")
            self.assertEqual(now_calling.token_number, "GEN-102")
        finally:
            db.close()

        self.assertGreaterEqual(mock_call_dm.call_count, 1)
        mock_step_dm.assert_not_called()
        mock_reject_dm.assert_called_once()
        self.assertEqual(mock_reject_dm.call_args[0][0].token_number, "GEN-101")

    @patch("rekovbot.whatsapp.router.send_whatsapp_dm")
    @patch("app.services.whatsapp_service.send_rejected_no_reply_dm_async")
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    def test_whatsapp_reply_stops_50_call_auto_reject_timer(
        self, mock_call_dm, mock_reject_dm, mock_wa_dm
    ):
        from rss import rss_model
        from rekovbot.whatsapp.router import process_whatsapp_message

        t0 = datetime.utcnow()
        _seed_four_tickets(t0)

        # Simulate WhatsApp reply from GEN-101 (9876543210)
        reply = process_whatsapp_message("919876543210@s.whatsapp.net", "ok")
        self.assertIn("Confirmed!", reply)
        self.assertIn("GEN-101", reply)
        mock_wa_dm.assert_called_once()

        # Advance far past 50 * 90s; patient must stay NOW_CALLING and NOT be recalled or rejected
        tick = rss_model.evaluate_cycle(now_utc=t0 + timedelta(seconds=90 * 60))
        self.assertEqual(tick.get("events"), [])
        mock_reject_dm.assert_not_called()

        db = SessionLocal()
        try:
            t1 = db.query(TicketModel).filter(TicketModel.token_number == "GEN-101").one()
            self.assertEqual(t1.status, "NOW_CALLING")
            self.assertEqual(t1.call_attempts, 1)
            self.assertIsNone(t1.next_call_at)
            self.assertTrue((t1.promotion_note or "").startswith("Patient replied"))
        finally:
            db.close()

    @patch("app.services.whatsapp_service.send_stepped_back_dm_async")
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    def test_api_real_queue_recall_50_times_swaps_to_2134(self, mock_call_dm, mock_step_dm):
        # Demo route must be removed
        demo_res = self.client.post("/api/v1/rss/demo-1234", json={"clear_existing": True})
        self.assertEqual(demo_res.status_code, 404)

        ids = _seed_four_tickets(datetime.utcnow())
        board = self.client.get("/api/v1/queue/board").json()
        self.assertEqual(board["now_calling"]["patient_name"], "Raju Verma")
        self.assertEqual(
            [t["patient_name"] for t in board["waiting_queue"]],
            ["Asha Devi", "Karan Singh", "Meera Nair"],
        )

        t1_id = ids[0]

        # Call 2/50 -> 50/50
        for attempt in range(2, 51):
            rec = self.client.post(f"/api/v1/rss/recall/{t1_id}")
            self.assertEqual(rec.status_code, 200)
            self.assertEqual(rec.json()["call_attempt"], attempt)

        # Manual recall past 50/50 triggers skip_and_promote (forced miss): #2 -> #1 and #1 -> #2
        rot = self.client.post(f"/api/v1/rss/recall/{t1_id}")
        self.assertEqual(rot.status_code, 200)
        self.assertEqual(rot.json()["status"], "swapped")
        self.assertEqual(rot.json()["promoted_to_now_calling"], "GEN-102")
        self.assertEqual(rot.json()["stepped_back_token"], "GEN-101")

        board_after = self.client.get("/api/v1/queue/board").json()
        order = [board_after["now_calling"]["token_number"]] + [
            t["token_number"] for t in board_after["waiting_queue"]
        ]
        names_after = [board_after["now_calling"]["patient_name"]] + [
            t["patient_name"] for t in board_after["waiting_queue"]
        ]
        self.assertEqual(order, ["GEN-102", "GEN-101", "GEN-103", "GEN-104"])
        self.assertEqual(names_after, ["Asha Devi", "Raju Verma", "Karan Singh", "Meera Nair"])

    @patch("app.services.whatsapp_service.send_stepped_back_dm_async")
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    def test_multi_doctor_call_next_never_evicts_other_doctors(self, mock_call_dm, mock_step_dm):
        t0 = datetime.utcnow() - timedelta(minutes=20)
        db = SessionLocal()
        try:
            db.query(TicketModel).delete()
            # High-score NOW_CALLING patient for doc_19 (ENT)
            db.add(
                TicketModel(
                    ticket_id="tck-doc19-1",
                    token_number="ENT-101",
                    department_id="dep_ent",
                    department_name="ENT Care",
                    doctor_id="doc_19",
                    doctor_name="Dr. Bhavna Deshmukh",
                    room_number="Room 205",
                    patient_name="Asha Sharma",
                    patient_phone="9876500019",
                    status="NOW_CALLING",
                    priority_level="EMERGENCY",
                    triage_score=5,
                    combos_selected="[]",
                    total_fee=50.0,
                    created_at=t0,
                    call_attempts=1,
                    last_called_at=datetime.utcnow(),
                    next_call_at=datetime.utcnow() + timedelta(seconds=90),
                    rss_score=153.13,
                    rss_rank=1,
                    no_show_count=0,
                )
            )
            # Waiting + prior IN_CONSULTATION patient for doc_1 (General Medicine)
            db.add(
                TicketModel(
                    ticket_id="tck-doc1-prev",
                    token_number="GEN-099",
                    department_id="dep_gen",
                    department_name="General Medicine",
                    doctor_id="doc_1",
                    doctor_name="Dr. Amit Sharma",
                    room_number="Room 101",
                    patient_name="Old Consult",
                    patient_phone="9876500099",
                    status="IN_CONSULTATION",
                    priority_level="STANDARD",
                    triage_score=1,
                    combos_selected="[]",
                    total_fee=35.0,
                    created_at=t0,
                )
            )
            db.add(
                TicketModel(
                    ticket_id="tck-doc1-1",
                    token_number="GEN-101",
                    department_id="dep_gen",
                    department_name="General Medicine",
                    doctor_id="doc_1",
                    doctor_name="Dr. Amit Sharma",
                    room_number="Room 101",
                    patient_name="Raju Verma",
                    patient_phone="9876543210",
                    status="WAITING",
                    priority_level="STANDARD",
                    triage_score=1,
                    combos_selected="[]",
                    total_fee=35.0,
                    created_at=datetime.utcnow(),
                )
            )
            db.commit()
        finally:
            db.close()

        # Calling next for doc_1 must NOT be evicted by doc_19's higher-scoring ENT-101
        call_res = self.client.post("/api/v1/queue/call-next", json={"doctor_id": "doc_1", "room_number": "Room 101"})
        self.assertEqual(call_res.status_code, 200)
        self.assertEqual(call_res.json()["token_number"], "GEN-101")
        self.assertEqual(call_res.json()["status"], "NOW_CALLING")

        b1 = self.client.get("/api/v1/queue/board?doctor_id=doc_1").json()
        self.assertIsNotNone(b1["now_calling"])
        self.assertEqual(b1["now_calling"]["token_number"], "GEN-101")

        b19 = self.client.get("/api/v1/queue/board?doctor_id=doc_19").json()
        self.assertIsNotNone(b19["now_calling"])
        self.assertEqual(b19["now_calling"]["token_number"], "ENT-101")

    @patch("app.services.whatsapp_manager.send_registration_package_whatsapp", return_value={"ok": True, "status": "MOCKED"})
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    @patch("app.services.queue_service.upload_receipt", return_value="")
    def test_extra_notes_chat_flow_db_and_show_all_patients(self, _mock_up, _mock_call, _mock_wa):
        from app.services.queue_service import queue_service

        sid = "test-extra-notes-sess"
        def chat(msg: str):
            r = self.client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": msg, "screen_context": {"lang": "en"}},
            )
            self.assertEqual(r.status_code, 200)
            return r.json()

        r_hi = chat("hi")
        if r_hi["intake_stage"] == "ASK_LANGUAGE":
            r_menu = chat("1")
            self.assertEqual(r_menu["intake_stage"], "MAIN_MENU")
        else:
            self.assertEqual(r_hi["intake_stage"], "MAIN_MENU")
        self.assertEqual(chat("1")["intake_stage"], "ASK_NAME")
        self.assertEqual(chat("Meera Joshi")["intake_stage"], "ASK_AGE")
        self.assertEqual(chat("34")["intake_stage"], "ASK_PHONE")
        self.assertEqual(chat("9876543210")["intake_stage"], "ASK_GENDER")
        self.assertEqual(chat("Female")["intake_stage"], "CHOOSE_DOCTOR")
        self.assertEqual(chat("1")["intake_stage"], "ASK_UPLOAD_DOCS")

        r_notes = chat("Skip")
        self.assertEqual(r_notes["intake_stage"], "ASK_EXTRA_NOTES")
        self.assertEqual(r_notes["action"], "ASK_EXTRA_NOTES")

        r_rev = chat("Allergic to sulfa drugs")
        self.assertEqual(r_rev["intake_stage"], "REVIEW_DETAILS")
        self.assertIn("Allergic to sulfa drugs", r_rev["reply"])
        self.assertEqual(r_rev["action_data"]["extra_notes"], "Allergic to sulfa drugs")

        r_done = chat("Confirm")
        self.assertEqual(r_done["intake_stage"], "COMPLETED")
        self.assertEqual(r_done["action"], "BOOK_TICKET")
        tid = r_done["action_data"]["ticket_id"]

        tck = queue_service.get_ticket(tid)
        self.assertIsNotNone(tck)
        self.assertEqual(tck.extra_notes, "Allergic to sulfa drugs")

        # Show All Patients board (no doctor_id filter) must include ticket across all doctors
        all_board = self.client.get("/api/v1/queue/board").json()
        pool = (
            ([all_board["now_calling"]] if all_board.get("now_calling") else [])
            + all_board.get("active_calls", [])
            + all_board.get("waiting_queue", [])
        )
        matched = next((x for x in pool if x["ticket_id"] == tid), None)
        self.assertIsNotNone(matched)
        self.assertEqual(matched["extra_notes"], "Allergic to sulfa drugs")

        # Receptionist edit updates extra_notes + doctor_id
        upd = self.client.put(
            f"/api/v1/receptionist/patients/{tid}",
            json={"extra_notes": "Diabetic + Sulfa allergy", "doctor_id": "doc_2"},
        )
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.json()["extra_notes"], "Diabetic + Sulfa allergy")
        self.assertEqual(upd.json()["doctor_id"], "doc_2")

        # Doctor Copilot brief includes Patient Extra Notes
        brief = self.client.post("/api/v1/ai/doctor-copilot", json={"ticket_id": tid, "mode": "brief"})
        self.assertEqual(brief.status_code, 200)
        self.assertIn("Diabetic + Sulfa allergy", brief.json()["reply"])


if __name__ == "__main__":
    unittest.main()
