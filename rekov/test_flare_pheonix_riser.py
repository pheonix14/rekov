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


if __name__ == "__main__":
    unittest.main()
