"""Tests for rekovMD_gradio UI theme, Bento SVG/HTML helpers, services, and role isolation."""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_TMP_DIR = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["DATA_DIR"] = _TMP_DIR.name
os.environ["WP_CONFIG_FILE"] = str(Path(_TMP_DIR.name) / "wp.json")
os.environ["REKOV_DISABLE_TUNNEL"] = "1"
os.environ["REKOV_AUTO_TUNNEL"] = "0"

ROOT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT_DIR / "rekov"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

_MODULE_PATCHES = []


def setUpModule():
    import app.core.config as cfg_mod
    from app.services.queue_service import queue_service

    iso_cfg = Path(_TMP_DIR.name) / "module_isolated_config.json"
    if not iso_cfg.exists():
        iso_cfg.write_text("{}", encoding="utf-8")

    # Patch queue_service.save_data and config paths BEFORE importing receptionist_router
    p_cfg = patch.object(cfg_mod, "_get_config_candidates", return_value=[iso_cfg])
    p_save = patch.object(queue_service, "save_data", return_value=None)
    p_cfg.start()
    p_save.start()
    _MODULE_PATCHES.extend([p_cfg, p_save])

    from rekovMD.receptionist import receptionist_router

    iso_rdb = Path(_TMP_DIR.name) / "rdb_iso"
    iso_rdb.mkdir(parents=True, exist_ok=True)
    real_rdb = Path(receptionist_router.RDB_MANAGER_DIR)
    for csv_file in real_rdb.glob("*.csv"):
        shutil.copy2(csv_file, iso_rdb / csv_file.name)

    iso_logs = Path(_TMP_DIR.name) / "rec_logs_iso"
    iso_logs.mkdir(parents=True, exist_ok=True)
    for attr, val in (
        ("RDB_MANAGER_DIR", str(iso_rdb)),
        ("LOGS_DIR", str(iso_logs)),
        ("AUDIT_CSV_FILE", str(iso_logs / "audit_history.csv")),
        ("AUDIT_JSONL_FILE", str(iso_logs / "audit_history.jsonl")),
    ):
        p = patch.object(receptionist_router, attr, val)
        p.start()
        _MODULE_PATCHES.append(p)
    p_log = patch.object(receptionist_router, "_log_receptionist_action", return_value=None)
    p_log.start()
    _MODULE_PATCHES.append(p_log)


def tearDownModule():
    for p in reversed(_MODULE_PATCHES):
        try:
            p.stop()
        except Exception:
            pass
    _MODULE_PATCHES.clear()
    try:
        from app.core.database import engine

        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


class TestRekovMdGradioThemeAndBento(unittest.TestCase):
    def test_theme_uses_strict_dark_green_black_tokens_and_roboto(self):
        from rekovMD_gradio.theme import GRADIO_CSS, GRADIO_HEAD, build_rekovmd_theme

        theme = build_rekovmd_theme()
        self.assertIsNotNone(theme)
        self.assertIn("Roboto", GRADIO_HEAD)
        self.assertIn("#000000", GRADIO_CSS)
        self.assertIn("#146C38", GRADIO_CSS)
        combined = f"{GRADIO_HEAD}\n{GRADIO_CSS}".lower()
        for forbidden in ("#22c55e", "#d91636", "#007aff", "bebas neue", "space grotesk", "orbitron"):
            self.assertNotIn(forbidden, combined, f"Forbidden token {forbidden} detected in theme")

    def test_bento_renderers_compute_metrics_and_svg_without_double_counting(self):
        from rekovMD_gradio.bento_html import (
            compute_ticket_metrics,
            render_bento_dashboard_html,
        )

        metrics = compute_ticket_metrics(
            [
                {"ticket_id": "t1", "department_name": "General Medicine", "status": "WAITING", "total_fee": 35, "synced": True},
                {"ticket_id": "t2", "department_name": "General Medicine", "status": "COMPLETED", "total_fee": 65, "synced": True},
                {"ticket_id": "t3", "department_name": "Cardiology", "status": "SKIPPED", "total_fee": 90, "synced": False},
                {"ticket_id": "t4", "department_name": "Orthopedics", "status": "IN_CONSULTATION", "total_fee": 50, "synced": True},
            ],
            {"supabase_connected": True, "offline_backups_count": 17, "total_tickets": 4, "synced_count": 3},
        )
        self.assertEqual(metrics["total_tickets"], 4)
        self.assertEqual(metrics["active_count"], 2)
        self.assertEqual(metrics["completed_count"], 1)
        self.assertEqual(metrics["skipped_count"], 1)
        self.assertEqual(metrics["total_fee"], 240.0)
        # Ensure bucket totals sum cleanly to actual ticket count (no double counting)
        gen_bucket = next(b for b in metrics["buckets"] if b["full"] == "General Medicine")
        self.assertEqual(gen_bucket["primary"] + gen_bucket["secondary"], 2)

        html_out = render_bento_dashboard_html(
            role="RECEPTIONIST",
            holder_name="Rekov Manager Tester",
            holder_id="REKOVMD-REC-01",
            status_tag="CLOUD LIVE",
            meta_right="Autosave Ready",
            tickets=[{"ticket_id": "t1", "department_name": "General Medicine", "status": "WAITING", "total_fee": 35, "synced": True}],
            sync_status={"supabase_connected": True, "offline_backups_count": 17, "total_tickets": 1, "synced_count": 1},
            headline_left_title="Hospital Registration Analytics",
            left_kpi_title="Local CSV Backups",
            left_kpi_val="17 tables",
        )
        self.assertIn("<svg", html_out)
        self.assertIn("Rekov Manager Tester", html_out)
        self.assertIn("17 tables", html_out)
        self.assertNotIn("#22c55e", html_out.lower())


class TestRekovMdGradioServicesAndApp(unittest.TestCase):
    def test_auth_accepts_rekovd_rekovm_and_rejects_backdoors(self):
        from rekovMD_gradio.services import get_staff_directory_tables, sign_in_staff

        ok_doc, doc_sess, doc_msg = sign_in_staff("rekovd", "rekovd")
        self.assertTrue(ok_doc, doc_msg)
        self.assertEqual(doc_sess["role"], "DOCTOR")
        self.assertEqual(doc_sess["user_id"], "doc_5")

        ok_rec, rec_sess, rec_msg = sign_in_staff("rekovm", "rekovm")
        self.assertTrue(ok_rec, rec_msg)
        self.assertEqual(rec_sess["role"], "RECEPTIONIST")
        self.assertEqual(rec_sess["user_id"], "rec_5")

        for bad_u, bad_p in (("doctor", "doctor"), ("reception", "12345"), ("rekovd", "wrong"), ("rekovm", "wrong")):
            bad_ok, _, _ = sign_in_staff(bad_u, bad_p)
            self.assertFalse(bad_ok, f"Expected auth failure for {bad_u}/{bad_p}")

        doc_df, rec_df, _dept_df = get_staff_directory_tables()
        doc_cols = {c.lower() for c in doc_df.columns}
        rec_cols = {c.lower() for c in rec_df.columns}
        self.assertNotIn("password_hash", doc_cols)
        self.assertNotIn("password", doc_cols)
        self.assertNotIn("password_hash", rec_cols)
        self.assertIn("rekovd", set(doc_df["Username"].astype(str)))
        self.assertIn("rekovm", set(rec_df["Username"].astype(str)))

    def test_vault_masking_never_leaks_secrets(self):
        import app.core.config as cfg_mod
        import app.routers.auth as auth_mod
        from unittest.mock import patch
        from types import SimpleNamespace
        from rekovMD_gradio import services
        from rekovMD_gradio.services import (
            get_masked_vault_rows,
            save_vault_key_action,
            sign_in_staff,
            sign_out_staff,
        )

        iso_cfg = Path(_TMP_DIR.name) / "isolated_config.json"
        iso_cfg.write_text("{}", encoding="utf-8")
        orig_cfg = dict(cfg_mod.settings.CONFIG)
        orig_env = dict(os.environ)
        scalar_attrs = (
            "SUPABASE_URL",
            "SUPABASE_KEY",
            "SUPABASE_SERVICE_KEY",
            "HF_TOKEN",
            "ELEVENLABS_API_KEY",
            "ELEVENLABS_VOICE_ID",
            "WAHA_BASE_URL",
            "WAHA_API_KEY",
            "WAHA_SESSION",
            "WAHA_DEFAULT_COUNTRY_CODE",
            "WAHA_ENABLED",
        )
        orig_scalars = {k: getattr(cfg_mod.settings, k, None) for k in scalar_attrs}

        with (
            patch.object(cfg_mod, "_get_config_candidates", return_value=[iso_cfg]),
            patch.object(services.settings, "_verify_hf_token_direct", return_value={"status": "valid", "detail": "mocked"}),
            patch.object(services.sync_service, "reload_cloud_client", return_value=None) as mock_reload,
        ):
            try:
                ok_rec, rec_sess, _ = sign_in_staff("rekovm", "rekovm")
                ok_doc, doc_sess, _ = sign_in_staff("rekovd", "rekovd")
                self.assertTrue(ok_rec and ok_doc)

                # Unauthenticated or Doctor callers get zero rows when require_auth=True
                self.assertEqual(get_masked_vault_rows(None, require_auth=True), [])
                self.assertEqual(get_masked_vault_rows(doc_sess, require_auth=True), [])
                err_msg, err_df = save_vault_key_action(doc_sess, "hf_token", "hf_test_secret_1234")
                self.assertIn("403", err_msg)
                self.assertTrue(err_df.empty)

                # Authenticated receptionist saves secret -> ALL secrets including hf_token appear masked `(hidden)`
                ok_msg, saved_df = save_vault_key_action(rec_sess, "hf_token", "hf_test_secret_1234")
                self.assertIn("hf_token", ok_msg)
                by_id_after = {row["Key ID"]: row for _, row in saved_df.iterrows()}
                self.assertEqual(by_id_after["hf_token"]["Value"], "(hidden)")
                self.assertNotIn("hf_test_secret_1234", str(saved_df))

                # Saving SUPABASE_URL / SUPABASE_KEY / SUPABASE_SERVICE_KEY triggers reload_cloud_client()
                save_vault_key_action(rec_sess, "cloud_url", "https://example.supabase.co")
                save_vault_key_action(rec_sess, "cloud_anon_key", "sb_anon_test_123")
                save_vault_key_action(rec_sess, "cloud_service_key", "sb_srv_test_123")
                self.assertEqual(mock_reload.call_count, 3)

                # Blank secret draft does not clobber existing key
                skip_msg, _ = save_vault_key_action(rec_sess, "cloud_service_key", "")
                self.assertIn("intact", skip_msg.lower())

                # Sign-out revokes token across Gradio, FastAPI auth, AND simulated server restart
                fake_req = SimpleNamespace(
                    headers={"x-staff-role": "RECEPTIONIST", "authorization": f"Bearer {rec_sess['token']}"}
                )
                self.assertTrue(auth_mod.is_receptionist_request(fake_req))
                sign_out_staff(rec_sess)
                self.assertFalse(auth_mod.is_receptionist_request(fake_req))
                # Clear in-memory caches to simulate restart; disk-backed revoked_tokens.json still rejects it
                auth_mod._REVOKED_TOKEN_HASHES.clear()
                auth_mod._REVOKED_LOADED_PATH = ""
                services._REVOKED_TOKENS.clear()
                self.assertFalse(auth_mod.is_receptionist_request(fake_req))

                revoked_msg, _ = save_vault_key_action(rec_sess, "hf_token", "hf_other")
                self.assertIn("403", revoked_msg)

                rows = get_masked_vault_rows()
                by_id = {r[0]: r for r in rows}
                self.assertIn("cloud_url", by_id)
                self.assertIn("hf_token", by_id)
                self.assertIn("cloud_service_key", by_id)
                self.assertIn(by_id["cloud_service_key"][3], ("(hidden)", "(unset)", ""))
                self.assertIn(by_id["hf_token"][3], ("(hidden)", "(unset)"))
            finally:
                cfg_mod.settings.CONFIG.clear()
                cfg_mod.settings.CONFIG.update(orig_cfg)
                for k, v in orig_scalars.items():
                    setattr(cfg_mod.settings, k, v)
                os.environ.clear()
                os.environ.update(orig_env)

    def test_blocks_app_builds_signout_clears_phi_and_absent_lock(self):
        import gradio as gr
        import pandas as pd
        from app.services.queue_service import queue_service
        from rekovMD_gradio.app import build_rekovmd_gradio
        from rekovMD_gradio.services import (
            doctor_ask_assistant_chat,
            require_doctor_session,
            sign_in_staff,
            sign_out_staff,
            toggle_doctor_presence_state,
        )

        orig_arrival = queue_service.doctors["doc_5"].arrival_time
        orig_avail = queue_service.doctors["doc_5"].is_available
        try:
            demo = build_rekovmd_gradio()
            self.assertIsInstance(demo, gr.Blocks)
            self.assertIn("rekovMD", demo.title)

            # Login as Receptionist via Blocks handler -> hydrated rdb_df & vault_df are NOT clobbered
            login_res = demo._rmd_login("rekovm", "rekovm")
            self.assertEqual(len(login_res), len(demo._rmd_auth_outputs))
            rec_logged_sess = login_res[0]
            self.assertEqual(rec_logged_sess["role"], "RECEPTIONIST")
            out_map = {comp: val for comp, val in zip(demo._rmd_auth_outputs, login_res)}
            rdb_comp = demo._rmd_rec_named["rdb_df"]
            vault_comp = demo._rmd_rec_named["vault_df"]
            self.assertIsInstance(out_map[rdb_comp], pd.DataFrame)
            self.assertFalse(out_map[rdb_comp].empty, "Expected hydrated rdb_df on receptionist login")
            self.assertIsInstance(out_map[vault_comp], pd.DataFrame)
            self.assertFalse(out_map[vault_comp].empty, "Expected hydrated vault_df on receptionist login")

            # Sign out -> every hydrated Dataframe / HTML / state containing PHI/audit/vault must be cleared
            signout_res = demo._rmd_signout(rec_logged_sess)
            self.assertEqual(len(signout_res), len(demo._rmd_auth_outputs))
            self.assertFalse(signout_res[0]["authenticated"])
            for val in signout_res[10:]:
                if isinstance(val, pd.DataFrame):
                    self.assertTrue(val.empty, f"Expected empty DataFrame on signout, got {len(val)} rows")
                elif isinstance(val, str):
                    self.assertNotIn("Rekov Manager Tester", val)
                    self.assertNotIn("REKOVMD-REC-01", val)

            ok_doc, doc_sess, _ = sign_in_staff("rekovd", "rekovd")
            self.assertTrue(ok_doc)
            self.assertTrue(require_doctor_session(doc_sess, "doc_5")[0])
            self.assertFalse(require_doctor_session(doc_sess, "doc_1")[0])

            ok_lock, present_now, banner = toggle_doctor_presence_state("doc_5", False)
            self.assertTrue(ok_lock)
            self.assertFalse(present_now)
            self.assertIn("ABSENT", banner)

            locked_hist, locked_backend = doctor_ask_assistant_chat(
                "doc_5",
                "Dr. Rekov Tester",
                "",
                [{"text": "Brief patient", "type": "text"}],
                [],
                mode="chat",
            )
            self.assertEqual(locked_backend, "assistant:locked")
            self.assertIn("ABSENT", locked_hist[-1]["content"])

            # Restore PRESENT cleanly
            ok_unlock, present_restored, banner_ok = toggle_doctor_presence_state("doc_5", True)
            self.assertTrue(ok_unlock)
            self.assertTrue(present_restored)
            self.assertIn("PRESENT", banner_ok)

            sign_out_staff(doc_sess)
            self.assertFalse(require_doctor_session(doc_sess, "doc_5")[0])
        finally:
            queue_service.doctors["doc_5"].arrival_time = orig_arrival
            queue_service.doctors["doc_5"].is_available = orig_avail

    def test_workspace_snapshots_rdb_save_nan_and_qr_safety(self):
        import math
        import pandas as pd
        from app.services.queue_service import queue_service
        from rekovMD_gradio.services import (
            _extract_chatbot_text,
            add_rdb_doctor_action,
            decode_qr_for_receptionist,
            get_audit_logs_df,
            get_doctor_workspace,
            get_rdb_csv_filenames,
            get_receptionist_workspace,
            load_rdb_csv_dataframe,
            save_rdb_csv_dataframe,
            sign_in_staff,
        )

        self.assertEqual(_extract_chatbot_text([{"text": "Hello", "type": "text"}]), "Hello")
        orig_docs = dict(queue_service.doctors)
        try:
            doc_ws = get_doctor_workspace("doc_5", False)
            self.assertEqual(doc_ws["doctor"]["name"], "Dr. Rekov Tester")
            self.assertIn("Dr. Rekov Tester", doc_ws["bento_html"])

            ok_rec, rec_sess, _ = sign_in_staff("rekovm", "rekovm")
            self.assertTrue(ok_rec)
            rec_ws = get_receptionist_workspace("", "all", "ALL", "ALL", rec_sess["user_name"])
            self.assertIn("Rekov Manager Tester", rec_ws["bento_html"])

            audit_df = get_audit_logs_df("")
            self.assertEqual(list(audit_df.columns), ["Timestamp", "Actor", "Action", "Entity", "Details"])

            csvs = get_rdb_csv_filenames()
            self.assertIn("doctors.csv", csvs)
            docs_df = load_rdb_csv_dataframe("doctors.csv")
            self.assertGreater(len(docs_df), 0)

            # NaN cells must save as empty string, never literal "nan"
            nan_df = pd.DataFrame([{"id": "t_1", "note": math.nan}])
            nan_save_msg = save_rdb_csv_dataframe("__nan_test.csv", nan_df)
            self.assertIn("Saved `__nan_test.csv`", nan_save_msg)
            loaded_nan_df = load_rdb_csv_dataframe("__nan_test.csv")
            self.assertEqual(str(loaded_nan_df.iloc[0]["note"]), "")
            real_rdb = ROOT_DIR / "data" / "receptionist" / "rdbmanager"
            self.assertFalse((real_rdb / "__nan_test.csv").exists())

            add_msg = add_rdb_doctor_action("Dr. Review Test", "dep_gen", "General Medicine", "Room 199", 550.0)
            self.assertIn("Created doctor", add_msg)
            # Missing QR payload must return friendly message instead of raising
            self.assertIn("[ERR]", decode_qr_for_receptionist("NONEXISTENT-TICKET-XYZ", None))
        finally:
            queue_service.doctors.clear()
            queue_service.doctors.update(orig_docs)


if __name__ == "__main__":
    unittest.main()
