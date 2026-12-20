"""
Unit tests for Release v21.9 (HINDI ADDED):
1) Supabase `rekov_<tablename>` prefix resolution & live migration SQL completeness.
2) Backend services (`storage_service`, `sync_service`, `session_sync`, `csv_backup_service`,
   `queue_service`, `session_log`, `verifier`, `awake/keeper`, `ritmo`) use `rekov_*` tables.
"""

from __future__ import annotations

import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

_TEMP_SANDBOX = tempfile.mkdtemp(prefix="rekov_hindi_added_test_")
os.environ["DATA_DIR"] = _TEMP_SANDBOX

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
for _p in (str(ROOT_DIR), str(BACKEND_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)


EXPECTED_REKOV_TABLES = (
    "ai_sessions",
    "bot_sessions",
    "combos",
    "departments",
    "doctors",
    "document_scans",
    "keys",
    "mobile_sessions",
    "patients",
    "receipts",
    "receptionists",
    "ritmohis",
    "schedules",
    "session_events",
    "tickets",
    "upgraded_receipts",
    "whatsapp_sessions",
)


class _DummyQuery:
    def __init__(self, table_name: str, recorder: list, data=None):
        self.table_name = table_name
        self.recorder = recorder
        self._data = data if data is not None else []

    def __getattr__(self, name):
        def _chain(*args, **kwargs):
            self.recorder.append((self.table_name, name))
            return self

        return _chain

    def execute(self):
        return type("Resp", (), {"data": self._data, "count": len(self._data)})()


class _DummySupabaseClient:
    def __init__(self):
        self.calls: list[tuple[str, str]] = []

    def table(self, name: str):
        self.calls.append(("table", name))
        return _DummyQuery(name, self.calls)


class SupabasePrefixTests(unittest.TestCase):
    def test_rekov_table_constants_and_prefix_helper(self):
        from app.services import storage_service

        self.assertEqual(storage_service.REKOV_TABLE_PREFIX, "rekov_")
        self.assertEqual(set(storage_service.REKOV_SUPABASE_TABLES), set(EXPECTED_REKOV_TABLES))
        for tbl in EXPECTED_REKOV_TABLES:
            self.assertEqual(storage_service.rekov_table_name(tbl), f"rekov_{tbl}")
            # Calling twice must be idempotent
            self.assertEqual(storage_service.rekov_table_name(f"rekov_{tbl}"), f"rekov_{tbl}")

    def test_resolve_supabase_table_prefers_rekov_and_falls_back_pre_migration(self):
        from app.services import storage_service

        storage_service.invalidate_supabase_table_cache()

        # Case 1: Only legacy unprefixed tables exist yet -> falls back cleanly
        with mock.patch.object(
            storage_service,
            "get_available_supabase_tables",
            return_value={"tickets", "departments"},
        ):
            self.assertEqual(storage_service.resolve_supabase_table("tickets"), "tickets")
            self.assertEqual(storage_service.resolve_supabase_table("departments"), "departments")

        # Case 2: Migrated OpenAPI definitions include rekov_* -> switches to rekov_*
        with mock.patch.object(
            storage_service,
            "get_available_supabase_tables",
            return_value={"tickets", "rekov_tickets", "departments", "rekov_departments"},
        ):
            self.assertEqual(storage_service.resolve_supabase_table("tickets"), "rekov_tickets")
            self.assertEqual(storage_service.resolve_supabase_table("departments"), "rekov_departments")

        # Case 3: Unreachable / restricted schema listing -> defaults to prefixed name
        with mock.patch.object(
            storage_service,
            "get_available_supabase_tables",
            return_value=set(),
        ):
            self.assertEqual(storage_service.resolve_supabase_table("receipts"), "rekov_receipts")

    def test_rekov_keys_vault_loads_and_saves_only_non_supabase_secrets(self):
        from app.services import keys_vault

        # Verify SQL migration locks rekov_keys to service_role (no anon leaks)
        sql_path = ROOT_DIR / "base" / "migrations" / "003_rekov_prefix_tables.sql"
        sql = sql_path.read_text(encoding="utf-8")
        self.assertIn("CREATE TABLE IF NOT EXISTS public.rekov_keys", sql)
        self.assertIn("REVOKE ALL ON TABLE public.rekov_keys FROM anon, authenticated", sql)
        self.assertIn("GRANT ALL ON TABLE public.rekov_keys TO service_role", sql)

        # Supabase secrets are NEVER allowed into rekov_keys
        self.assertTrue(keys_vault.is_supabase_secret_name("SUPABASE_URL"))
        self.assertTrue(keys_vault.is_supabase_secret_name("SUPABASE_SERVICE_KEY"))
        self.assertFalse(keys_vault.is_supabase_secret_name("TELEGRAM_BOT_TOKEN"))
        self.assertFalse(keys_vault.upsert_key_in_supabase("SUPABASE_SERVICE_KEY", "should-not-upload"))

        class _VaultClient:
            def __init__(self, rows):
                self.rows = rows
                self.upserts = []

            def table(self, tbl_name):
                outer = self

                class _Q:
                    def select(self, *_a, **_kw):
                        return self

                    def upsert(self, payload, **_kw):
                        outer.upserts.append((tbl_name, payload))
                        return self

                    def execute(self):
                        return type("Resp", (), {"data": outer.rows})()

                return _Q()

        fake_rows = [
            {"key_name": "HF_TOKEN", "key_value": "hf_vault_test_12345"},
            {"key_name": "GROQ_API_KEY", "key_value": "gsk_vault_test_99999"},
            {"key_name": "SUPABASE_SERVICE_KEY", "key_value": "must_be_ignored"},
        ]
        vcli = _VaultClient(fake_rows)
        with (
            mock.patch.dict(os.environ, {}, clear=False),
            mock.patch("app.services.storage_service.resolve_supabase_table", return_value="rekov_keys"),
        ):
            loaded = keys_vault.load_keys_from_supabase(force=True, apply_to_runtime=True, client=vcli)
            self.assertEqual(loaded.get("HF_TOKEN"), "hf_vault_test_12345")
            self.assertEqual(loaded.get("GROQ_API_KEY"), "gsk_vault_test_99999")
            self.assertNotIn("SUPABASE_SERVICE_KEY", loaded)
            self.assertEqual(os.environ.get("HF_TOKEN"), "hf_vault_test_12345")
            self.assertEqual(os.environ.get("GROQ_API_KEY"), "gsk_vault_test_99999")

            ok = keys_vault.upsert_key_in_supabase("GEMINI_API_KEY", "AIzaTestKey123", client=vcli)
            self.assertTrue(ok)
            self.assertEqual(vcli.upserts[0][0], "rekov_keys")
            self.assertEqual(vcli.upserts[0][1]["key_name"], "GEMINI_API_KEY")
            self.assertEqual(vcli.upserts[0][1]["key_value"], "AIzaTestKey123")

    def test_rekov_rebranding_active_in_voice_bot_and_pdf(self):
        from rekovbot.brand_assets import ensure_welcome_greeting_text
        from app.services.ai_voice.intake_flow import _language_prompt_text

        legacy_brand = "Medi" + "VERSE"
        en_greet = ensure_welcome_greeting_text("Book appointment", lang="en")
        self.assertIn("REKOV", en_greet)
        self.assertNotIn(legacy_brand, en_greet)
        prompt = _language_prompt_text()
        self.assertIn("REKOV", prompt)
        self.assertNotIn(legacy_brand, prompt)

    def test_sql_migration_covers_all_16_rekov_tables(self):
        sql_path = ROOT_DIR / "base" / "migrations" / "003_rekov_prefix_tables.sql"
        self.assertTrue(sql_path.is_file(), f"Missing {sql_path}")
        sql = sql_path.read_text(encoding="utf-8")
        for tbl in EXPECTED_REKOV_TABLES:
            pref = "rekov_keys" if tbl == "keys" else f"rekov_{tbl}"
            self.assertIn(f"CREATE TABLE IF NOT EXISTS public.{pref}", sql, f"Missing CREATE TABLE for {pref}")
            self.assertIn("ENABLE ROW LEVEL SECURITY", sql)
            self.assertIn(f"public.{pref}", sql)
        self.assertIn("NOTIFY pgrst, 'reload schema'", sql)
        # Ensure live tickets primary key and columns match schema
        self.assertIn("combos_selected", sql)
        self.assertIn("visit_verified", sql)
        self.assertIn("information_schema.columns", sql)
        self.assertIn("pg_get_serial_sequence('public.rekov_session_events'", sql)
        self.assertIn("pg_get_serial_sequence('public.rekov_whatsapp_sessions'", sql)

    def test_receptionist_doc_helper_handles_strings_and_type_hints(self):
        import typing
        from app.services import receptionist_ai

        hints = typing.get_type_hints(receptionist_ai._parse_attached_docs)
        self.assertIn("raw_docs", hints)
        cnt, snippets = receptionist_ai._format_doc_snippets('["xray.png", {"name": "rx.pdf", "scan_meta": {"document_type": "Rx", "ocr_excerpt": "Fever"}}]')
        self.assertEqual(cnt, 2)
        self.assertEqual(snippets[0], "xray.png")
        self.assertIn("rx.pdf [Rx]", snippets[1])

    def test_backend_modules_use_rekov_prefixed_tables(self):
        from app.services import storage_service, session_sync, csv_backup_service
        from app.services.backupverifier import verifier

        dummy = _DummySupabaseClient()
        storage_service.invalidate_supabase_table_cache()

        with mock.patch.object(
            storage_service,
            "get_available_supabase_tables",
            return_value={f"rekov_{t}" for t in EXPECTED_REKOV_TABLES},
        ), mock.patch.object(
            session_sync,
            "_get_client_if_ready",
            return_value=dummy,
        ), mock.patch.object(
            session_sync,
            "_is_test_sandbox",
            return_value=False,
        ):
            self.assertTrue(
                session_sync.sync_bot_session_record(
                    session_id="bot-t1",
                    platform="telegram",
                    chat_id="123",
                    state={"stage": "DONE"},
                )
            )
            self.assertTrue(
                session_sync.sync_ai_session_snapshot(
                    "ai-t1",
                    {"patient_name": "Asha", "intake_stage": "GREET"},
                )
            )
            self.assertTrue(session_sync.sync_whatsapp_session_record("9999999999"))
            self.assertTrue(
                session_sync.sync_mobile_session_record(
                    {"session_id": "mob-t1", "status": "PENDING"}
                )
            )

        called_tables = [val for kind, val in dummy.calls if kind == "table"]
        self.assertIn("rekov_bot_sessions", called_tables)
        self.assertIn("rekov_ai_sessions", called_tables)
        self.assertIn("rekov_whatsapp_sessions", called_tables)
        self.assertIn("rekov_mobile_sessions", called_tables)

        # Backup manifest table mapping & Verifier CSV_TABLE_MAP
        sources = csv_backup_service._discover_backup_sources()
        src_map = {k: sb for k, _, sb in sources}
        self.assertEqual(src_map["tickets"], "rekov_tickets")
        self.assertEqual(src_map["receipts"], "rekov_receipts")
        self.assertEqual(src_map["combos"], "rekov_combos")
        self.assertEqual(src_map["receptionists"], "rekov_receptionists")

        self.assertEqual(verifier.CSV_TABLE_MAP["doctors.csv"], "rekov_doctors")
        self.assertEqual(verifier.CSV_TABLE_MAP["departments.csv"], "rekov_departments")
        self.assertEqual(verifier.CSV_TABLE_MAP["patients.csv"], "rekov_patients")
        self.assertEqual(verifier.CSV_TABLE_MAP["schedules.csv"], "rekov_schedules")

    def test_no_raw_unprefixed_supabase_table_literals_remain(self):
        # Verify keeper, sbcheck, session_log, queue_service, sync_service, and ritmo resolve prefixed names
        files_to_check = [
            ROOT_DIR / "awake" / "keeper.py",
            ROOT_DIR / "rekov" / "app" / "routers" / "session_log.py",
            ROOT_DIR / "rekov" / "app" / "services" / "queue_service.py",
            ROOT_DIR / "rekov" / "app" / "services" / "sync_service.py",
            ROOT_DIR / "rekov" / "app" / "services" / "session_sync.py",
            ROOT_DIR / "rekov" / "app" / "services" / "csv_backup_service.py",
            ROOT_DIR / "rekov" / "app" / "services" / "backupverifier" / "verifier.py",
            ROOT_DIR / "ritmo" / "ritmocli.py",
            ROOT_DIR / "ritmo" / "ritmolog.py",
            ROOT_DIR / "ritmo" / "ritmoscan.py",
            ROOT_DIR / "ritmo" / "pulldata" / "ritmoscan.py",
            ROOT_DIR / "base" / "supabase" / "sbcheck.py",
        ]
        raw_table_call = re.compile(r'\.table\(\s*["\']([a-z0-9_]+)["\']\s*\)')
        raw_rest_call = re.compile(r'/rest/v1/([a-z0-9_]+)\b')
        for fpath in files_to_check:
            txt = fpath.read_text(encoding="utf-8")
            for m in raw_table_call.finditer(txt):
                t = m.group(1)
                self.assertTrue(
                    t.startswith("rekov_"),
                    f"{fpath.name} still calls literal .table({t!r}) instead of rekov_* or sb_table()",
                )
            for m in raw_rest_call.finditer(txt):
                t = m.group(1)
                self.assertTrue(
                    t.startswith("rekov_"),
                    f"{fpath.name} still references raw /rest/v1/{t}",
                )

    def test_voice_ai_hindi_selection_emits_set_language(self):
        import importlib.util
        from fastapi.testclient import TestClient

        spec = importlib.util.spec_from_file_location("rekov_main_mod", BACKEND_DIR / "main.py")
        rekov_main = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rekov_main)
        app = rekov_main.app

        with TestClient(app) as client:
            sid = "test-hindi-lang-sync-01"
            g = client.post("/api/v1/ai_voice/greet", json={"session_id": sid, "reset": True})
            self.assertEqual(g.status_code, 200)
            self.assertEqual(g.json().get("intake_stage"), "ASK_LANGUAGE")

            r = client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "hindi"},
            )
            self.assertEqual(r.status_code, 200)
            data = r.json()
            self.assertEqual(data.get("action"), "SET_LANGUAGE")
            self.assertEqual((data.get("action_data") or {}).get("speech_lang"), "hi-IN")
            self.assertEqual(data.get("intake_stage"), "MAIN_MENU")

            # Global switch back to English
            r2 = client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "switch to english"},
            )
            self.assertEqual(r2.status_code, 200)
            data2 = r2.json()
            self.assertEqual(data2.get("action"), "SET_LANGUAGE")
            self.assertEqual((data2.get("action_data") or {}).get("speech_lang"), "en-IN")


if __name__ == "__main__":
    unittest.main(verbosity=2)
