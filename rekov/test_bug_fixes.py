"""Regression tests for session file download race handling, Dr. prefix deduplication, and 402 cooldown."""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

_TMP_DIR = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["DATA_DIR"] = _TMP_DIR.name

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.append(str(ROOT_DIR))
if str(BACKEND_DIR) in sys.path:
    sys.path.remove(str(BACKEND_DIR))
sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402
from app.core.database import engine  # noqa: E402
from app.services.ai_voice import llm_brain  # noqa: E402
from app.services.ai_voice.llm_brain import clean_doctor_name  # noqa: E402


def tearDownModule():
    try:
        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


class TestLogBugFixes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_clean_doctor_name_no_double_prefix(self):
        self.assertEqual(clean_doctor_name("Dr. Priya Patel"), "Dr. Priya Patel")
        self.assertEqual(clean_doctor_name("Dr. Dr. Priya Patel"), "Dr. Priya Patel")
        self.assertEqual(clean_doctor_name("Priya Patel"), "Dr. Priya Patel")
        self.assertEqual(clean_doctor_name("doctor Marcus Vance"), "Dr. Marcus Vance")
        self.assertEqual(clean_doctor_name(""), "Duty Specialist")

    def test_download_session_document_handles_missing_and_raced_file_as_404(self):
        sid = "test-bugfix-sess"
        doc_dir = (BACKEND_DIR / "data" / "patient_docs" / sid).resolve()
        doc_dir.mkdir(parents=True, exist_ok=True)
        fp = doc_dir / "cbc_report.txt"
        try:
            fp.write_bytes(b"CBC Normal")
            ok_resp = self.client.get(f"/api/v1/sessions/{sid}/files/cbc_report.txt")
            self.assertEqual(ok_resp.status_code, 200)
            self.assertEqual(ok_resp.content, b"CBC Normal")

            # Simulate file disappearing between stat/is_file check and read_bytes
            with patch.object(Path, "read_bytes", side_effect=FileNotFoundError("raced")):
                raced_resp = self.client.get(f"/api/v1/sessions/{sid}/files/cbc_report.txt")
                self.assertEqual(raced_resp.status_code, 404)

            fp.unlink(missing_ok=True)
            missing_resp = self.client.get(f"/api/v1/sessions/{sid}/files/cbc_report.txt")
            self.assertEqual(missing_resp.status_code, 404)
        finally:
            try:
                fp.unlink(missing_ok=True)
                doc_dir.rmdir()
            except Exception:
                pass

    @patch("app.services.ai_voice.llm_brain.requests.post")
    def test_hf_402_sets_extended_cooldown(self, mock_post):
        mock_resp = MagicMock()
        mock_resp.status_code = 402
        mock_post.return_value = mock_resp
        llm_brain._provider_cooldowns.pop("hf", None)
        try:
            out = llm_brain._call_cloud_openai_compatible(
                [{"role": "user", "content": "hi"}],
                hf_token="hf_testtoken_1234567890",
            )
            self.assertIsNone(out)
            self.assertTrue(llm_brain._in_cooldown("hf"))
        finally:
            llm_brain._provider_cooldowns.pop("hf", None)


    def test_health_and_session_document_upload_delete_cycle(self):
        h = self.client.get("/api/v1/health")
        self.assertEqual(h.status_code, 200)
        hb = h.json()
        self.assertEqual(hb["status"], "online")
        self.assertIn("network_origin", hb)
        self.assertTrue(hb["network_origin"].startswith("http://"))

        sid = "test-upload-delete-sess"
        doc_dir = (BACKEND_DIR / "data" / "patient_docs" / sid).resolve()
        try:
            with patch("app.routers.mobile_session.get_supabase_client", return_value=None):
                up = self.client.post(
                    f"/api/v1/sessions/{sid}/upload",
                    data={"doc_type": "prescription"},
                    files={"file": ("rx_sample.txt", b"Rx Sample Content", "text/plain")},
                )
            self.assertEqual(up.status_code, 200)
            up_data = up.json()
            self.assertTrue(up_data["success"])
            fname = up_data["name"]

            listed = self.client.get(f"/api/v1/sessions/{sid}/documents")
            self.assertEqual(listed.status_code, 200)
            self.assertTrue(any(d["name"] == fname for d in listed.json()["documents"]))

            dl = self.client.get(f"/api/v1/sessions/{sid}/files/{fname}")
            self.assertEqual(dl.status_code, 200)
            self.assertEqual(dl.content, b"Rx Sample Content")

            rm = self.client.delete(f"/api/v1/sessions/{sid}/documents/{fname}")
            self.assertEqual(rm.status_code, 200)
            self.assertEqual(rm.json()["documents"], [])

            after_rm = self.client.get(f"/api/v1/sessions/{sid}/documents")
            self.assertEqual(after_rm.status_code, 200)
            self.assertEqual(after_rm.json()["documents"], [])
        finally:
            if doc_dir.is_dir():
                for item in doc_dir.iterdir():
                    item.unlink(missing_ok=True)
                try:
                    doc_dir.rmdir()
                except Exception:
                    pass

    def test_session_document_replace_slot_and_replace_all(self):
        sid = "test-replace-docs-sess"
        doc_dir = (BACKEND_DIR / "data" / "patient_docs" / sid).resolve()
        try:
            with patch("app.routers.mobile_session.get_supabase_client", return_value=None):
                r1 = self.client.post(
                    f"/api/v1/sessions/{sid}/upload",
                    data={"doc_type": "prescription"},
                    files={"file": ("slot1.txt", b"one", "text/plain")},
                ).json()
                r2 = self.client.post(
                    f"/api/v1/sessions/{sid}/upload",
                    data={"doc_type": "lab_report"},
                    files={"file": ("slot2.txt", b"two", "text/plain")},
                ).json()
                r3 = self.client.post(
                    f"/api/v1/sessions/{sid}/upload",
                    data={"doc_type": "xray"},
                    files={"file": ("slot3.txt", b"three", "text/plain")},
                ).json()
                self.assertEqual([d["name"] for d in r3["documents"]], [r1["name"], r2["name"], r3["name"]])

                # Replace slot 2 in place without changing order of 1 & 3
                rep = self.client.post(
                    f"/api/v1/sessions/{sid}/upload",
                    data={"doc_type": "insurance", "replace_filename": r2["name"]},
                    files={"file": ("slot2_new.txt", b"two-updated", "text/plain")},
                )
                self.assertEqual(rep.status_code, 200)
                rep_data = rep.json()
                self.assertEqual([d["name"] for d in rep_data["documents"]], [r1["name"], rep_data["name"], r3["name"]])
                self.assertFalse((doc_dir / r2["name"]).exists())

                # Upload new to replace all others
                rep_all = self.client.post(
                    f"/api/v1/sessions/{sid}/upload",
                    data={"doc_type": "id_proof", "replace_all": "true"},
                    files={"file": ("fresh_only.txt", b"fresh", "text/plain")},
                )
                self.assertEqual(rep_all.status_code, 200)
                rep_all_data = rep_all.json()
                self.assertEqual([d["name"] for d in rep_all_data["documents"]], [rep_all_data["name"]])
                self.assertFalse((doc_dir / r1["name"]).exists())
                self.assertFalse((doc_dir / rep_data["name"]).exists())
                self.assertFalse((doc_dir / r3["name"]).exists())
        finally:
            if doc_dir.is_dir():
                for item in doc_dir.iterdir():
                    item.unlink(missing_ok=True)
                try:
                    doc_dir.rmdir()
                except Exception:
                    pass

    def test_session_sync_payload_builders_and_sandbox_guard(self):
        from app.services import session_sync

        self.assertTrue(session_sync._is_test_sandbox())

        bot_p = session_sync.build_bot_session_payload(
            session_id="tg_12345_tg11",
            platform="telegram",
            chat_id="12345",
            state={"reg_id": "TG-11", "name": "Rohan", "phone": "9876543210", "step": "DONE", "pdf_sent": True},
        )
        self.assertEqual(bot_p["platform"], "telegram")
        self.assertEqual(bot_p["patient_name"], "Rohan")
        self.assertTrue(bot_p["pdf_sent"])

        mob_p = session_sync.build_mobile_session_payload({
            "session_id": "mob-1",
            "status": "SUBMITTED",
            "documents": '[{"name":"rx.pdf","type":"prescription"}]',
        })
        self.assertEqual(mob_p["documents"][0]["name"], "rx.pdf")

        ai_p = session_sync.build_ai_session_payload(
            "wa_9876543210",
            {"intake": {"stage": "COMPLETED", "name": "Asha", "age": "30", "gender": "F"}, "last_ticket": {"token_number": "GEN-101"}},
        )
        self.assertEqual(ai_p["channel"], "whatsapp")
        self.assertEqual(ai_p["patient_age"], 30)
        self.assertEqual(ai_p["token_number"], "GEN-101")

    def test_pure_csv_storage_and_consolidated_backups(self):
        from pathlib import Path
        from app.core.database import SessionLocal, TicketModel, init_db
        from app.services.csv_backup_service import get_backup_dir, get_data_dir, refresh_all_csv_backups, read_csv_rows
        from rekovMD.doctor.receipt_upgrade_service import load_upgraded_receipt, save_upgraded_receipt, upgraded_receipts_csv_path

        data_dir = get_data_dir()
        backup_dir = get_backup_dir()

        db = SessionLocal()
        try:
            db.add(
                TicketModel(
                    ticket_id="tck-csvonly1",
                    token_number="GEN-777",
                    department_id="dep_gen",
                    department_name="General Medicine",
                    doctor_id="doc_1",
                    doctor_name="Dr. Amit Sharma",
                    room_number="Room 101",
                    patient_name="CSV Only Patient",
                    patient_phone="9876543219",
                    status="WAITING",
                    priority_level="STANDARD",
                    triage_score=2,
                    total_fee=35.0,
                )
            )
            db.commit()
        finally:
            db.close()

        save_upgraded_receipt("tck-csvonly1", {"visit_verified": True, "diagnosis": "Viral URI", "prescription": "Tab Paracetamol 650mg"})
        self.assertEqual(load_upgraded_receipt("tck-csvonly1").get("diagnosis"), "Viral URI")
        self.assertTrue(upgraded_receipts_csv_path().is_file())

        binfo = refresh_all_csv_backups()
        self.assertGreaterEqual(binfo["backup_files_count"], 2)
        self.assertTrue((backup_dir / "tickets_backup.csv").is_file())
        self.assertTrue((backup_dir / "backup_manifest.csv").is_file())
        _, t_rows = read_csv_rows(backup_dir / "tickets_backup.csv")
        self.assertTrue(any(r.get("ticket_id") == "tck-csvonly1" for r in t_rows))

        # Strictly zero local.db or JSON backup clutter in sandbox
        self.assertFalse((data_dir / "local.db").exists())
        self.assertEqual(list(backup_dir.glob("*.json")), [])

        # Delete live tickets.csv and verify Pure-CSV archive/backup rehydration restores it losslessly
        (data_dir / "tickets.csv").unlink(missing_ok=True)
        init_db()
        db2 = SessionLocal()
        try:
            restored = db2.query(TicketModel).filter(TicketModel.ticket_id == "tck-csvonly1").first()
            self.assertIsNotNone(restored)
            self.assertEqual(restored.patient_name, "CSV Only Patient")
        finally:
            db2.query(TicketModel).filter(TicketModel.ticket_id == "tck-csvonly1").delete(synchronize_session=False)
            db2.commit()
            db2.close()


if __name__ == "__main__":
    unittest.main()
