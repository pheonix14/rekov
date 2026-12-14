"""Automated tests for FLARE PHEONIX RISER (v21.8)."""

from __future__ import annotations

import importlib
import os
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

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
for _p in (str(ROOT_DIR), str(BACKEND_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)


def tearDownModule():
    try:
        from app.core.database import engine
        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


class TestOptionalImportsAndPackaging(unittest.TestCase):
    def test_routers_import_when_cv2_and_numpy_missing(self):
        targets = (
            "cv2",
            "numpy",
            "app.routers.ai_voice",
            "app.services.ai_voice.stt_service",
            "app.services.document_scanner",
        )
        saved = {m: sys.modules.get(m) for m in targets}
        try:
            sys.modules["cv2"] = None
            sys.modules["numpy"] = None
            for mod in ("app.routers.ai_voice", "app.services.ai_voice.stt_service", "app.services.document_scanner"):
                sys.modules.pop(mod, None)
            ai_voice_mod = importlib.import_module("app.routers.ai_voice")
            doc_mod = importlib.import_module("app.services.document_scanner")
            self.assertTrue(hasattr(ai_voice_mod, "router"))
            self.assertIsNone(doc_mod.cv2)
        finally:
            for m, v in saved.items():
                if v is None:
                    sys.modules.pop(m, None)
                else:
                    sys.modules[m] = v

    def test_dockerfile_copies_awake_and_requirements_has_runtime_deps(self):
        df = (ROOT_DIR / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("COPY awake/ ./awake/", df)
        reqs = (BACKEND_DIR / "requirements.txt").read_text(encoding="utf-8").lower()
        self.assertIn("numpy", reqs)
        self.assertIn("qrcode", reqs)
        self.assertIn("pillow", reqs)


class TestHealthAndUnifiedServer(unittest.TestCase):
    def test_root_and_api_health_get_head_and_kiosk_mounted(self):
        from fastapi.testclient import TestClient
        import connection.server as srv

        with tempfile.TemporaryDirectory() as fake_out:
            (Path(fake_out) / "index.html").write_text("<html>SPA</html>", encoding="utf-8")
            with patch.object(srv, "NEXT_EXPORT", fake_out):
                client = TestClient(srv.app)
                for path in ("/health", "/api/v1/health"):
                    r_get = client.get(path)
                    self.assertEqual(r_get.status_code, 200, f"{path} returned {r_get.status_code}: {r_get.text[:120]}")
                    body = r_get.json()
                    self.assertEqual(body["status"], "online")
                    self.assertEqual(body["release"], "FLARE PHEONIX RISER")
                    self.assertIn("awake", body)
                    self.assertTrue(body["network_origin"].startswith("http://"))
                    r_head = client.head(path)
                    self.assertEqual(r_head.status_code, 200)

                depts = client.get("/api/v1/kiosk/departments")
                self.assertEqual(depts.status_code, 200)
                self.assertGreaterEqual(len(depts.json()), 1)

                # Mounted API validation (422), never StaticFiles 405 Method Not Allowed
                bad_post = client.post("/api/v1/kiosk/ticket", json={})
                self.assertEqual(bad_post.status_code, 422)

    def test_rekov_main_also_exposes_root_health_and_connection_server_has_awake_keeper(self):
        from fastapi.testclient import TestClient
        import importlib.util
        import connection.server as srv

        self.assertIsNotNone(getattr(srv, "_awake_keeper", None))
        spec = importlib.util.spec_from_file_location("rekov_backend_main", str(BACKEND_DIR / "main.py"))
        backend_main = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(backend_main)
        client = TestClient(backend_main.app)
        res = client.get("/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["status"], "online")
        self.assertEqual(res.json()["release"], "FLARE PHEONIX RISER")


class TestAwakeKeeperHardening(unittest.TestCase):
    def test_render_external_url_precedence_validation_and_clamp(self):
        from awake.keeper import (
            _clamp_interval_s,
            _resolve_backup_render,
            _resolve_render,
            _validate_http_url,
        )

        self.assertEqual(_validate_http_url("file:///etc/passwd"), "")
        self.assertEqual(_validate_http_url("javascript:alert(1)"), "")
        self.assertEqual(_validate_http_url("not-a-url"), "")
        self.assertEqual(_validate_http_url("https://rekov-1yeg.onrender.com/"), "https://rekov-1yeg.onrender.com")
        self.assertEqual(_clamp_interval_s(10), 30)
        self.assertEqual(_clamp_interval_s(1200), 840)
        self.assertEqual(_clamp_interval_s("bad"), 300)

        with patch.dict(
            os.environ,
            {
                "RENDER": "true",
                "RENDER_EXTERNAL_URL": "https://rekov-1yeg.onrender.com",
                "RENDER_URL": "https://rekov-6klc.onrender.com",
            },
            clear=False,
        ):
            self.assertEqual(_resolve_render({}), "https://rekov-1yeg.onrender.com")

        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(_resolve_render({}), "https://rekov-6klc.onrender.com")
            self.assertEqual(_resolve_backup_render({}), "https://rekov-1yeg.onrender.com")

    def test_ping_render_rejects_html_404_and_accepts_json_online(self):
        from awake.keeper import _ping_render

        class _FakeResp:
            def __init__(self, status, body, ctype="application/json"):
                self.status = status
                self._body = body.encode("utf-8")
                self.headers = {"Content-Type": ctype}

            def read(self, n=-1):
                return self._body if n < 0 else self._body[:n]

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        with patch("awake.keeper.urllib.request.urlopen", return_value=_FakeResp(200, "<html>404 Not Found</html>", "text/html")):
            ok, _, msg = _ping_render("https://rekov-6klc.onrender.com")
            self.assertFalse(ok)
            self.assertIn("unreachable", msg.lower())

        with patch("awake.keeper.urllib.request.urlopen", return_value=_FakeResp(200, '{"status":"online"}', "application/json")):
            ok, _, msg = _ping_render("https://rekov-6klc.onrender.com")
            self.assertTrue(ok)
            self.assertIn("/health", msg)

    def test_awake_router_exposes_runtime_meta_without_secrets(self):
        from fastapi.testclient import TestClient
        import connection.server as srv

        client = TestClient(srv.app)
        res = client.get("/api/v1/awake/stats")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("interval_s", data)
        self.assertIn("running", data)
        self.assertIn("render_url", data)
        self.assertIn("backup_url", data)
        self.assertTrue(data["render_url"].startswith("http"))
        self.assertEqual(data["backup_url"], "https://rekov-1yeg.onrender.com")


class TestBotWelcomeBackupNotice(unittest.TestCase):
    def test_append_backup_wake_notice_en_hi_and_idempotent(self):
        from rekovbot.brand_assets import append_backup_wake_notice, ensure_welcome_greeting_text

        msg = ensure_welcome_greeting_text("Welcome to MediVERSE", lang="en")
        self.assertIn("If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com", msg)
        msg_twice = append_backup_wake_notice(msg, lang="en")
        self.assertEqual(msg_twice.count("https://rekov-1yeg.onrender.com"), 1)

        msg_hi = ensure_welcome_greeting_text("MediVERSE में आपका स्वागत है", lang="hi")
        self.assertIn("https://rekov-1yeg.onrender.com", msg_hi)
        self.assertIn("2 मिनट", msg_hi)

        # Reject unsafe backup URL overrides
        with patch.dict(os.environ, {"REKOV_BACKUP_WAKE_URL": "javascript:alert(1)"}, clear=False):
            safe_msg = append_backup_wake_notice("Welcome!", lang="en")
            self.assertIn("https://rekov-1yeg.onrender.com", safe_msg)
            self.assertNotIn("javascript:", safe_msg)

    def test_telegram_and_whatsapp_welcome_replies_include_backup_url(self):
        from tgbot.handler import handle_telegram_update
        from app.services.whatsapp_manager.bot import handle_whatsapp_bot_message, reset_whatsapp_bot_session

        tg_res = handle_telegram_update(
            {
                "update_id": 9101,
                "message": {
                    "message_id": 1,
                    "chat": {"id": 555001},
                    "from": {"id": 555001, "first_name": "Test"},
                    "text": "/start",
                },
            },
            send_reply=False,
        )
        self.assertIn("If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com", tg_res["reply"])

        wa_reset = reset_whatsapp_bot_session("919999000011", lang="en")
        self.assertIn("If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com", wa_reset["reply"])

        wa_hi = handle_whatsapp_bot_message("919999000022", "hi", sender_name="Test")
        self.assertIn("https://rekov-1yeg.onrender.com", wa_hi["reply"])


class TestKeepAwakeWorkflow(unittest.TestCase):
    def test_keep_awake_workflow_exists_and_probes_health(self):
        wf = ROOT_DIR / ".github" / "workflows" / "keep-awake.yml"
        self.assertTrue(wf.is_file(), "keep-awake.yml workflow missing")
        text = wf.read_text(encoding="utf-8")
        self.assertIn("cron: '*/5 * * * *'", text)
        self.assertIn("workflow_dispatch:", text)
        self.assertIn("/health", text)
        self.assertIn("/api/v1/health", text)
        self.assertIn("https://rekov-6klc.onrender.com", text)


if __name__ == "__main__":
    unittest.main()
