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

    @patch("app.services.whatsapp_service.send_stepped_back_dm_async")
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    def test_auto_timer_5_calls_rotates_1234_to_2134(self, mock_call_dm, mock_step_dm):
        model = RSSRankingModel(RSSConfig(max_calls=5, call_interval_seconds=90))
        t0 = datetime.utcnow()
        _seed_four_tickets(t0)

        # Calls 2, 3, 4, 5 as each 90s interval expires
        for expected_attempt in range(2, 6):
            res = model.evaluate_cycle(now_utc=t0 + timedelta(seconds=90 * (expected_attempt - 1)))
            self.assertTrue(res["changed"])
            self.assertEqual(res["now_calling_token"], "GEN-101")
            self.assertEqual(res["events"][0]["call_attempt"], expected_attempt)

        # After Call 5 expires without arrival -> swap GEN-101 and GEN-102: 2 1 3 4
        swap_res = model.evaluate_cycle(now_utc=t0 + timedelta(seconds=90 * 5))
        self.assertEqual(swap_res["now_calling_token"], "GEN-102")
        self.assertEqual(swap_res["stepped_back_token"], "GEN-101")
        self.assertIsNone(swap_res["skipped_token"])

        # Subsequent ticks must preserve 2 1 3 4 order
        model.evaluate_cycle(now_utc=t0 + timedelta(seconds=90 * 5 + 15))
        db = SessionLocal()
        try:
            now_calling = db.query(TicketModel).filter(TicketModel.status == "NOW_CALLING").one()
            waiting = (
                db.query(TicketModel)
                .filter(TicketModel.status == "WAITING")
                .order_by(TicketModel.rss_rank.asc())
                .all()
            )
            order = [now_calling.token_number] + [w.token_number for w in waiting]
            self.assertEqual(order, ["GEN-102", "GEN-101", "GEN-103", "GEN-104"])
            self.assertEqual(waiting[0].no_show_count, 1)
            self.assertEqual(waiting[0].rss_rank, 2)
        finally:
            db.close()

        self.assertGreaterEqual(mock_call_dm.call_count, 1)
        mock_step_dm.assert_called_once()
        self.assertEqual(mock_step_dm.call_args[0][0].token_number, "GEN-101")
        self.assertEqual(mock_step_dm.call_args[0][1], "GEN-102")

    @patch("app.services.whatsapp_service.send_stepped_back_dm_async")
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    def test_api_real_queue_recall_5_times_swaps_to_2134(self, mock_call_dm, mock_step_dm):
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

        # Call 2/5 -> 5/5
        for attempt in range(2, 6):
            rec = self.client.post(f"/api/v1/rss/recall/{t1_id}")
            self.assertEqual(rec.status_code, 200)
            self.assertEqual(rec.json()["call_attempt"], attempt)

        # Next recall after 5/5 promotes #2 (Asha Devi / GEN-102) -> #1 and moves #1 (Raju Verma / GEN-101) -> #2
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


if __name__ == "__main__":
    unittest.main()
