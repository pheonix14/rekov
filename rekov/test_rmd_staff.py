"""Tests for rmd_doctor and rmd_receptionist Pure-CSV tables, migrations, and auth integration."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

_TMP_DIR = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["DATA_DIR"] = _TMP_DIR.name
os.environ["WP_CONFIG_FILE"] = str(Path(_TMP_DIR.name) / "wp.json")
os.environ["REKOV_DISABLE_TUNNEL"] = "1"
os.environ["REKOV_AUTO_TUNNEL"] = "0"

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.append(str(ROOT_DIR))
if str(BACKEND_DIR) in sys.path:
    sys.path.remove(str(BACKEND_DIR))
sys.path.insert(0, str(BACKEND_DIR))


def tearDownModule():
    try:
        from app.core.database import engine
        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


class TestRmdStaffTables(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if str(BACKEND_DIR) in sys.path:
            sys.path.remove(str(BACKEND_DIR))
        sys.path.insert(0, str(BACKEND_DIR))
        from fastapi.testclient import TestClient
        from main import app

        cls.client = TestClient(app)

    def test_models_and_seeded_csv_tables_exist(self):
        from app.core.database import DATA_DIR, RmdDoctor, RmdReceptionist, SessionLocal, init_db

        init_db()
        data_dir = Path(DATA_DIR)
        self.assertTrue((data_dir / "rmd_doctor.csv").is_file())
        self.assertTrue((data_dir / "rmd_receptionist.csv").is_file())

        db = SessionLocal()
        try:
            docs = db.query(RmdDoctor).all()
            recs = db.query(RmdReceptionist).all()
            self.assertGreaterEqual(len(docs), 6)
            self.assertGreaterEqual(len(recs), 5)
            for d in docs:
                self.assertTrue(d.username)
                self.assertTrue(d.name)
                self.assertTrue(d.password_hash.startswith("pbkdf2_sha256$"))
            for r in recs:
                self.assertTrue(r.username)
                self.assertTrue(r.name)
                self.assertTrue(r.password_hash.startswith("pbkdf2_sha256$"))
        finally:
            db.close()

    def test_password_hashing_and_verification(self):
        from app.core.database import hash_rmd_password, verify_rmd_password

        h = hash_rmd_password("ClinicPass!2026")
        self.assertTrue(h.startswith("pbkdf2_sha256$600000$"))
        self.assertTrue(verify_rmd_password("ClinicPass!2026", h))
        self.assertFalse(verify_rmd_password("wrong-password", h))
        self.assertFalse(verify_rmd_password("", h))
        self.assertFalse(verify_rmd_password("ClinicPass!2026", "malformed-hash"))

    def test_rmd_doctor_login_and_fail_closed(self):
        from app.core.database import RmdDoctor, SessionLocal, hash_rmd_password

        db = SessionLocal()
        try:
            db.add(
                RmdDoctor(
                    doctor_id="doc_test_99",
                    name="Dr. Kavita Test",
                    department_id="dep_gen",
                    specialty="General Medicine",
                    room_number="Room 199",
                    username="dr.kavita.test",
                    password_hash=hash_rmd_password("KavitaTest#99"),
                    role="DOCTOR",
                    is_active=True,
                )
            )
            db.commit()
        finally:
            db.close()

        ok = self.client.post("/api/v1/auth/login", json={"username": "dr.kavita.test", "pin": "KavitaTest#99"})
        self.assertEqual(ok.status_code, 200, ok.text)
        body = ok.json()
        self.assertEqual(body["role"], "DOCTOR")
        self.assertEqual(body["user_id"], "doc_test_99")
        self.assertIn("Dr. Kavita Test", body["name"])

        bad = self.client.post("/api/v1/auth/login", json={"username": "dr.kavita.test", "pin": "1234"})
        self.assertEqual(bad.status_code, 401)

    def test_rmd_receptionist_login_and_staff_token_access(self):
        from app.core.database import RmdReceptionist, SessionLocal, hash_rmd_password

        db = SessionLocal()
        try:
            db.add(
                RmdReceptionist(
                    receptionist_id="rec_test_99",
                    name="Meera Test Desk",
                    desk_label="Desk Z",
                    username="rec.meera.test",
                    password_hash=hash_rmd_password("MeeraDesk#99"),
                    role="RECEPTIONIST",
                    is_active=True,
                )
            )
            db.commit()
        finally:
            db.close()

        ok = self.client.post("/api/v1/auth/login", json={"username": "rec.meera.test", "pin": "MeeraDesk#99"})
        self.assertEqual(ok.status_code, 200, ok.text)
        body = ok.json()
        self.assertEqual(body["role"], "RECEPTIONIST")
        self.assertEqual(body["user_id"], "rec_test_99")
        self.assertEqual(body["name"], "Meera Test Desk")

        # Verify token authorizes receptionist settings routes (including api-vault)
        cfg = self.client.get(
            "/api/v1/settings/hf_token",
            headers={"Authorization": f"Bearer {body['token']}", "X-Staff-Role": "RECEPTIONIST"},
        )
        self.assertEqual(cfg.status_code, 200, cfg.text)

        vault = self.client.get(
            "/api/v1/settings/api-vault",
            headers={"Authorization": f"Bearer {body['token']}", "X-Staff-Role": "RECEPTIONIST"},
        )
        self.assertEqual(vault.status_code, 200, vault.text)
        vault_data = vault.json()
        self.assertIn("entries", vault_data)
        self.assertIn("cloud_url", vault_data["entries"])

        bad = self.client.post("/api/v1/auth/login", json={"username": "rec.meera.test", "pin": "reception"})
        self.assertEqual(bad.status_code, 401)

    def test_rmd_staff_directory_omits_password_hashes(self):
        res = self.client.get("/api/v1/auth/rmd-staff")
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertGreaterEqual(len(data.get("doctors", [])), 6)
        self.assertGreaterEqual(len(data.get("receptionists", [])), 5)
        for item in data["doctors"] + data["receptionists"]:
            self.assertNotIn("password_hash", item)
            self.assertNotIn("password", item)

    def test_seeded_tester_credentials_rekovd_and_rekovm(self):
        doc_ok = self.client.post("/api/v1/auth/login", json={"username": "rekovd", "pin": "rekovd"})
        self.assertEqual(doc_ok.status_code, 200, doc_ok.text)
        doc_body = doc_ok.json()
        self.assertEqual(doc_body["role"], "DOCTOR")
        self.assertEqual(doc_body["user_id"], "doc_5")

        doc_bad = self.client.post("/api/v1/auth/login", json={"username": "rekovd", "pin": "wrong"})
        self.assertEqual(doc_bad.status_code, 401)

        rec_ok = self.client.post("/api/v1/auth/login", json={"username": "rekovm", "pin": "rekovm"})
        self.assertEqual(rec_ok.status_code, 200, rec_ok.text)
        rec_body = rec_ok.json()
        self.assertEqual(rec_body["role"], "RECEPTIONIST")
        self.assertEqual(rec_body["user_id"], "rec_5")

        rec_bad = self.client.post("/api/v1/auth/login", json={"username": "rekovm", "pin": "wrong"})
        self.assertEqual(rec_bad.status_code, 401)

    def test_backup_and_migration_files_include_rmd_tables(self):
        from app.services.csv_backup_service import _discover_backup_sources

        keys = {tbl for tbl, _, _ in _discover_backup_sources()}
        self.assertIn("rmd_doctor", keys)
        self.assertIn("rmd_receptionist", keys)
        mig = ROOT_DIR / "base" / "migrations" / "003_rmd_staff_tables.sql"
        self.assertTrue(mig.is_file())
        sql = mig.read_text(encoding="utf-8")
        self.assertIn("public.rmd_doctor", sql)
        self.assertIn("public.rmd_receptionist", sql)

    def test_receptionist_routes_reject_arbitrary_32_hex_bearer_token(self):
        forged_headers = {
            "Authorization": "Bearer 0123456789abcdef0123456789abcdef",
            "X-Staff-Role": "RECEPTIONIST",
        }
        vault = self.client.get("/api/v1/settings/api-vault", headers=forged_headers)
        self.assertEqual(vault.status_code, 403, f"Expected 403 for forged 32-hex token, got {vault.status_code}")

        hf = self.client.get("/api/v1/settings/hf_token", headers=forged_headers)
        self.assertEqual(hf.status_code, 403, f"Expected 403 for forged 32-hex token, got {hf.status_code}")

    def test_login_rejects_hardcoded_fallback_passwords(self):
        for username, pin in (
            ("reception", "12345"),
            ("admin", "1234"),
            ("doctor", "doctor"),
            ("gen", "12345"),
            ("rec_1", "reception"),
        ):
            res = self.client.post("/api/v1/auth/login", json={"username": username, "pin": pin})
            self.assertEqual(res.status_code, 401, f"Backdoor pair {username}/{pin} must be rejected")


if __name__ == "__main__":
    unittest.main()
