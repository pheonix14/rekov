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
                    if "." in m:
                        parent_name, child_attr = m.rsplit(".", 1)
                        parent_mod = sys.modules.get(parent_name)
                        if parent_mod is not None and hasattr(parent_mod, child_attr):
                            delattr(parent_mod, child_attr)
                else:
                    sys.modules[m] = v
                    if "." in m:
                        parent_name, child_attr = m.rsplit(".", 1)
                        parent_mod = sys.modules.get(parent_name)
                        if parent_mod is not None:
                            setattr(parent_mod, child_attr, v)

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
            with (
                patch.object(srv, "NEXT_EXPORT", fake_out),
                patch.object(srv, "start_sync_service", lambda: None),
                patch.object(srv, "start_backup_verifier", lambda: None),
                patch.object(srv, "start_rss_scheduler", lambda: None),
                patch("app.services.ai_voice.stt_service.get_vosk_model", lambda: None),
                patch("app.services.ai_voice.stt_service._mark_vosk_shutdown", lambda: None),
                patch("app.services.ai_voice.llm_brain.warm_llm_async", lambda delay_s=1.0: None),
                patch("awake.keeper._ping_supabase", return_value=(True, 12, "HTTP 200 (12ms)")),
                patch("awake.keeper._ping_render", return_value=(True, 18, "HTTP 200 /health (18ms)")),
            ):
                with TestClient(srv.app) as client:
                    for path in ("/health", "/api/v1/health"):
                        r_get = client.get(path)
                        self.assertEqual(r_get.status_code, 200, f"{path} returned {r_get.status_code}: {r_get.text[:120]}")
                        body = r_get.json()
                        self.assertEqual(body["status"], "online")
                        self.assertEqual(body["release"], "FLARE PHEONIX RISER")
                        self.assertIn("awake", body)
                        self.assertTrue(body["awake"]["running"], f"{path} expected awake.running=True inside lifespan")
                        self.assertTrue(body["network_origin"].startswith("http://"))
                        r_head = client.head(path)
                        self.assertEqual(r_head.status_code, 200)

                    depts = client.get("/api/v1/kiosk/departments")
                    self.assertEqual(depts.status_code, 200)
                    self.assertGreaterEqual(len(depts.json()), 1)

                    doctors = client.get("/api/v1/kiosk/doctors")
                    self.assertEqual(doctors.status_code, 200)
                    self.assertGreaterEqual(len(doctors.json()), 1)

                    # Mounted API validation (422), never StaticFiles 405 Method Not Allowed
                    bad_post = client.post("/api/v1/kiosk/ticket", json={})
                    self.assertEqual(bad_post.status_code, 422)

                self.assertFalse(srv._awake_keeper.is_running())

    def test_router_isolation_mounts_core_routes_when_optional_router_fails(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import connection.server as srv

        real_import = importlib.import_module

        def fake_import(name, package=None):
            if name == "app.routers.rss":
                raise ImportError("simulated optional dependency missing")
            return real_import(name, package)

        isolated = FastAPI()
        mounted = 0
        with patch.object(srv.importlib, "import_module", side_effect=fake_import):
            self.assertIsNone(srv._import_attr("app.routers.rss", "router"))
            for mod_name, attr_name, sub_prefix, tags in srv._ROUTER_SPECS:
                rtr = srv._import_attr(mod_name, attr_name)
                if rtr is not None:
                    isolated.include_router(rtr, prefix=f"/api/v1{sub_prefix}", tags=tags)
                    mounted += 1

        self.assertEqual(mounted, len(srv._ROUTER_SPECS) - 1)
        client = TestClient(isolated)
        self.assertEqual(client.get("/api/v1/health").status_code, 200)
        self.assertEqual(client.get("/api/v1/kiosk/departments").status_code, 200)

    def test_local_node_ignores_render_self_origin_and_accepts_tunnel_heartbeat(self):
        from fastapi.testclient import TestClient
        import app.routers.health as health_mod
        import connection.server as srv

        health_mod._LOCAL_NODE_STATE["url"] = ""
        health_mod._LOCAL_NODE_STATE["last_seen"] = 0.0
        client = TestClient(srv.app)

        with patch.dict(
            os.environ,
            {"RENDER": "true", "WHATSAPP_PUBLIC_URL": "https://rekov-6klc.onrender.com"},
            clear=False,
        ):
            r_self = client.get("/api/v1/local-node")
            self.assertEqual(r_self.status_code, 200)
            self.assertFalse(r_self.json()["active"])
            self.assertEqual(r_self.json()["url"], "")

        client.post("/api/v1/local-node", json={"url": "https://demo-kiosk.trycloudflare.com", "active": True})
        r_live = client.get("/api/v1/local-node")
        self.assertEqual(r_live.status_code, 200)
        self.assertTrue(r_live.json()["active"])
        self.assertEqual(r_live.json()["url"], "https://demo-kiosk.trycloudflare.com")
        client.post("/api/v1/local-node", json={"url": "", "active": False})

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
        with patch.dict(
            os.environ,
            {"RENDER": "true", "RENDER_EXTERNAL_URL": "https://rekov-1yeg.onrender.com"},
            clear=False,
        ):
            res = client.get("/api/v1/awake/stats")
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertIn("interval_s", data)
            self.assertIn("running", data)
            self.assertEqual(data["render_url"], "https://rekov-1yeg.onrender.com")
            self.assertEqual(data["backup_url"], "https://rekov-1yeg.onrender.com")

        with (
            patch("app.routers.awake._ping_supabase", return_value=(True, 15, "HTTP 200 (15ms)")),
            patch("app.routers.awake._ping_render", return_value=(True, 22, "HTTP 200 /health (22ms)")),
        ):
            ping_res = client.get("/api/v1/awake/ping?check_backup=true")
            self.assertEqual(ping_res.status_code, 200)
            pdata = ping_res.json()
            self.assertTrue(pdata["supabase"]["ok"])
            self.assertTrue(pdata["render"]["ok"])
            self.assertTrue(pdata["backup"]["ok"])


class TestBotWelcomeBackupNotice(unittest.TestCase):
    def test_append_backup_wake_notice_en_hi_and_idempotent(self):
        from rekovbot.brand_assets import append_backup_wake_notice, ensure_welcome_greeting_text

        msg = ensure_welcome_greeting_text("Welcome to REKOV", lang="en")
        self.assertIn("If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com", msg)
        msg_twice = append_backup_wake_notice(msg, lang="en")
        self.assertEqual(msg_twice.count("https://rekov-1yeg.onrender.com"), 1)

        msg_hi = ensure_welcome_greeting_text("REKOV में आपका स्वागत है", lang="hi")
        self.assertIn("https://rekov-1yeg.onrender.com", msg_hi)
        self.assertIn("2 मिनट", msg_hi)

        # Reject unsafe or non-HTTPS backup URL overrides
        for bad_url in ("javascript:alert(1)", "http://insecure.example.com"):
            with patch.dict(os.environ, {"REKOV_BACKUP_WAKE_URL": bad_url}, clear=False):
                safe_msg = append_backup_wake_notice("Welcome!", lang="en")
                self.assertIn("https://rekov-1yeg.onrender.com", safe_msg)
                self.assertNotIn(bad_url, safe_msg)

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

        # Choose English -> advance active session to ASK_NAME -> verify /start preserves session without re-greeting
        for msg_id, txt in ((2, "English"), (3, "1")):
            handle_telegram_update(
                {
                    "update_id": 9100 + msg_id,
                    "message": {
                        "message_id": msg_id,
                        "chat": {"id": 555001},
                        "from": {"id": 555001, "first_name": "Test"},
                        "text": txt,
                    },
                },
                send_reply=False,
            )
        tg_preserved = handle_telegram_update(
            {
                "update_id": 9104,
                "message": {
                    "message_id": 4,
                    "chat": {"id": 555001},
                    "from": {"id": 555001, "first_name": "Test"},
                    "text": "/start",
                },
            },
            send_reply=False,
        )
        self.assertEqual(tg_preserved.get("backend"), "scripted:session-preserved")
        self.assertNotIn("Welcome to REKOV", tg_preserved["reply"])

        wa_reset = reset_whatsapp_bot_session("919999000011", lang="en")
        self.assertIn("If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com", wa_reset["reply"])

        wa_deva = handle_whatsapp_bot_message("919999000033", "नमस्ते", sender_name="Test")
        self.assertIn("https://rekov-1yeg.onrender.com", wa_deva["reply"])
        self.assertIn("2 मिनट", wa_deva["reply"])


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
        self.assertIn("v.strip()", text)


class TestVoiceManualModeFallback(unittest.TestCase):
    def test_offline_qwen_fallback_offers_try_manual_mode_and_manual_skips_qwen(self):
        from fastapi.testclient import TestClient
        import connection.server as srv

        client = TestClient(srv.app)
        sid = "test-manual-fallback-01"

        # 1. When Qwen fails (llm returns empty -> offline fallback), response includes Try Manual Mode quick reply
        with (
            patch("app.services.ai_voice.voice_service.classify_speech_intent", return_value={"intent": "MEDICAL", "is_nonsense": False, "lang": "en"}),
            patch("app.services.ai_voice.voice_service.generate_llm_reply", return_value=(None, "offline")),
        ):
            r_fail = client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "I need help choosing a specialist"},
            )
            self.assertEqual(r_fail.status_code, 200)
            body_fail = r_fail.json()
            qrs = body_fail.get("quick_replies") or []
            self.assertTrue(
                any(q.get("value") == "__MANUAL_MODE__" and "manual" in str(q.get("label", "")).lower() for q in qrs),
                f"Expected Try Manual Mode option in quick_replies, got: {qrs}",
            )

        # 2. Switching to Manual Mode starts exact Telegram guided process with ZERO Qwen calls
        def _forbid_qwen(*args, **kwargs):
            raise AssertionError("Qwen must not be called during Manual Mode")

        with (
            patch("app.services.ai_voice.voice_service.generate_llm_reply", side_effect=_forbid_qwen),
            patch("app.services.ai_voice.intake_flow.generate_llm_reply", side_effect=_forbid_qwen),
            patch("app.services.receipt_qr_service.generate_llm_reply", side_effect=_forbid_qwen),
            patch("app.services.ai_voice.voice_service.classify_speech_intent", side_effect=_forbid_qwen),
        ):
            r_start = client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "__MANUAL_MODE__"},
            )
            self.assertEqual(r_start.status_code, 200)
            b_start = r_start.json()
            self.assertEqual(b_start["intake_stage"], "ASK_LANGUAGE")
            self.assertTrue(str(b_start.get("backend") or "").startswith("manual"))

            r_lang = client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "English"})
            self.assertEqual(r_lang.status_code, 200)
            self.assertEqual(r_lang.json()["intake_stage"], "MAIN_MENU")

            r_docs = client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "3"})
            self.assertEqual(r_docs.status_code, 200)
            self.assertEqual(r_docs.json()["intake_stage"], "CHECK_DOCTORS_AI")
            self.assertNotIn("trouble connecting", r_docs.json()["reply"].lower())

            # Greet endpoint also supports manual_mode=True
            r_greet = client.post(
                "/api/v1/ai_voice/greet",
                json={"session_id": sid + "-greet", "lang": "en-IN", "reset": True, "manual_mode": True},
            )
            self.assertEqual(r_greet.status_code, 200)
            self.assertEqual(r_greet.json()["backend"], "manual:ask-language")

            # Disk persistence survives in-memory eviction (_sessions.clear()) without calling Qwen
            import app.services.ai_voice.voice_service as vs

            vs._sessions.clear()
            r_after_reload = client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "main menu"},
            )
            self.assertEqual(r_after_reload.status_code, 200)
            self.assertEqual(r_after_reload.json()["intake_stage"], "MAIN_MENU")
            self.assertTrue(vs.get_session_data(sid).get("manual_mode"))

            # Receipt QR upload in Manual Mode must stay deterministic and never call Qwen
            from app.core.database import TicketModel
            fake_ticket = TicketModel(
                ticket_id="tck-manual-01",
                token_number="GEN-777",
                department_id="dep_gen",
                department_name="General Medicine",
                doctor_id="doc_1",
                doctor_name="Dr. Amit Sharma",
                room_number="Room 101",
                patient_name="Asha Verma",
                patient_phone="9876543210",
                status="WAITING",
                priority_level="STANDARD",
                triage_score=1.0,
                total_fee=35.0,
            )
            client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "2"})
            with (
                patch("app.services.receipt_qr_service.decode_qr_payload_from_bytes", return_value=("GEN-777", "qr-mock")),
                patch("app.services.receipt_qr_service.lookup_ticket_and_queue_info", return_value=(fake_ticket, {"waiting_position": 1, "ahead_count": 0})),
            ):
                up = client.post(
                    "/api/v1/ai_voice/upload-chat-file",
                    data={"session_id": sid, "purpose": "status_receipt"},
                    files={"file": ("receipt.png", b"\x89PNG\r\n\x1a\n", "image/png")},
                )
            self.assertEqual(up.status_code, 200)
            self.assertEqual(up.json()["backend"], "status:deterministic")


if __name__ == "__main__":
    unittest.main()
