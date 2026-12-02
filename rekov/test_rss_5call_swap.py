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
        tokens = ["T-1", "T-2", "T-3", "T-4"]
        ids = []
        for idx, tok in enumerate(tokens):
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
                    patient_name=f"Patient {idx + 1}",
                    patient_phone=f"987654321{idx}",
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
            self.assertEqual(res["now_calling_token"], "T-1")
            self.assertEqual(res["events"][0]["call_attempt"], expected_attempt)

        # After Call 5 expires without arrival -> swap T-1 and T-2: 2 1 3 4
        swap_res = model.evaluate_cycle(now_utc=t0 + timedelta(seconds=90 * 5))
        self.assertEqual(swap_res["now_calling_token"], "T-2")
        self.assertEqual(swap_res["stepped_back_token"], "T-1")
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
            self.assertEqual(order, ["T-2", "T-1", "T-3", "T-4"])
            self.assertEqual(waiting[0].no_show_count, 1)
            self.assertEqual(waiting[0].rss_rank, 2)
        finally:
            db.close()

        self.assertGreaterEqual(mock_call_dm.call_count, 1)
        mock_step_dm.assert_called_once()
        self.assertEqual(mock_step_dm.call_args[0][0].token_number, "T-1")
        self.assertEqual(mock_step_dm.call_args[0][1], "T-2")

    @patch("app.services.whatsapp_service.send_stepped_back_dm_async")
    @patch("app.services.whatsapp_service.send_now_calling_dm_async")
    def test_api_demo_1234_recall_5_times_swaps_to_2134(self, mock_call_dm, mock_step_dm):
        seeded = self.client.post("/api/v1/rss/demo-1234", json={"clear_existing": True})
        self.assertEqual(seeded.status_code, 200)
        board = seeded.json()["board"]
        self.assertEqual(board["now_calling"]["token_number"], "DEMO-1")
        self.assertEqual([t["token_number"] for t in board["waiting_queue"]], ["DEMO-2", "DEMO-3", "DEMO-4"])

        demo1_id = board["now_calling"]["ticket_id"]

        # Call 2/5 -> 5/5
        for attempt in range(2, 6):
            rec = self.client.post(f"/api/v1/rss/recall/{demo1_id}")
            self.assertEqual(rec.status_code, 200)
            self.assertEqual(rec.json()["call_attempt"], attempt)

        # Next recall after 5/5 promotes #2 (DEMO-2) -> #1 and moves DEMO-1 -> #2
        rot = self.client.post(f"/api/v1/rss/recall/{demo1_id}")
        self.assertEqual(rot.status_code, 200)
        self.assertEqual(rot.json()["status"], "swapped")
        self.assertEqual(rot.json()["promoted_to_now_calling"], "DEMO-2")
        self.assertEqual(rot.json()["stepped_back_token"], "DEMO-1")

        board_after = self.client.get("/api/v1/queue/board").json()
        order = [board_after["now_calling"]["token_number"]] + [
            t["token_number"] for t in board_after["waiting_queue"]
        ]
        self.assertEqual(order, ["DEMO-2", "DEMO-1", "DEMO-3", "DEMO-4"])


if __name__ == "__main__":
    unittest.main()
