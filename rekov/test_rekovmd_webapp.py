"""Tests for dual-app static serving: /rekovmd/ (rekovMD) and / (patient rekoviu)."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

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


class TestRekovMdWebappMount(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from fastapi.testclient import TestClient
        from connection import server as conn_server

        if str(BACKEND_DIR) in sys.path:
            sys.path.remove(str(BACKEND_DIR))
        sys.path.insert(0, str(BACKEND_DIR))
        cls.conn_server = conn_server
        cls.client = TestClient(conn_server.app)

    def test_rekovmd_redirect_and_entrypoint(self):
        redir = self.client.get("/rekovmd", follow_redirects=False)
        self.assertEqual(redir.status_code, 307)
        self.assertTrue(redir.headers.get("location", "").endswith("/rekovmd/"))

        res = self.client.get("/rekovmd/")
        self.assertEqual(res.status_code, 200)
        self.assertIn("text/html", res.headers.get("content-type", ""))
        self.assertEqual(self.conn_server.REKOVMD_UI_ACTIVE, "react")
        self.assertIn("<title>rekovMD", res.text)
        self.assertIn("app.js", res.text)
        self.assertIn("app.css", res.text)

    def test_rekovmd_static_assets_and_404(self):
        js_res = self.client.get("/rekovmd/app.js")
        self.assertEqual(js_res.status_code, 200)
        self.assertIn("javascript", js_res.headers.get("content-type", "").lower())

        css_res = self.client.get("/rekovmd/app.css")
        self.assertEqual(css_res.status_code, 200)
        self.assertIn("text/css", css_res.headers.get("content-type", "").lower())

        missing_res = self.client.get("/rekovmd/missing.js")
        self.assertEqual(missing_res.status_code, 404)

    def test_rekovmd_blocks_path_traversal(self):
        for bad_path in (
            "/rekovmd/%2e%2e/package.json",
            "/rekovmd/..%2fpackage.json",
            "/rekovmd/%2e%2e%5cpackage.json",
            "/rekovmd/%2e%2e/rekoviu/out/index.html",
        ):
            res = self.client.get(bad_path, follow_redirects=False)
            self.assertEqual(res.status_code, 404, f"Expected 404 for {bad_path}, got {res.status_code}")

    def test_rekovmd_returns_503_when_dist_missing(self):
        missing_dist = Path(_TMP_DIR.name) / "nonexistent_rekovmd_dist"
        with mock.patch.object(self.conn_server, "REKOVMD_DIST", str(missing_dist)):
            res = self.conn_server._serve_rekovmd_response("index.html")
            self.assertEqual(res.status_code, 503)

    def test_rekoviu_patient_export_excludes_staff_routes(self):
        out_dir = ROOT_DIR / "rekoviu" / "out"
        self.assertTrue((out_dir / "index.html").is_file(), "rekoviu/out/index.html must exist")
        for forbidden in ("doctor-desk", "receptionist", "login"):
            self.assertFalse(
                (out_dir / forbidden / "index.html").exists(),
                f"Staff route {forbidden} should not exist in patient export",
            )


if __name__ == "__main__":
    unittest.main()
