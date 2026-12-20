"""
Unit & API regression tests for Release v22.0 (CLOUD LLM + NOTES BAR):
1) Zero-Render-RAM external & free-tier cloud LLM cascade (`REMOTE_LLM_URL`, Groq,
   Gemini, NVIDIA NIM, SambaNova, Cloudflare Workers AI, Cohere, OpenRouter `:free`,
   OpenAI, HF) + 402/429 cooldown failover + HF Space Docker template + `keys_vault`.
2) `db_qa_engine` & full-DB real-time Q&A fixes across Voice AI, `CHECK_DOCTORS_AI`,
   `ASK_NAME` question guard, `receipt_qr_service`, and `receptionist_ai` (EN + HI).
"""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

_TMP_DIR = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["DATA_DIR"] = _TMP_DIR.name
os.environ["WP_CONFIG_FILE"] = str(Path(_TMP_DIR.name) / "wp.json")
os.environ.setdefault("REKOV_NONBLOCKING_COLD_LLM", "1")

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
for _p in (str(ROOT_DIR), str(BACKEND_DIR)):
    while _p in sys.path:
        sys.path.remove(_p)
    sys.path.insert(0, _p)

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.database import engine  # noqa: E402
from app.services import keys_vault  # noqa: E402
from app.services.ai_voice import db_qa_engine, llm_brain  # noqa: E402
from app.services.ai_voice import voice_service as voice_service_module  # noqa: E402
from app.services.queue_service import queue_service  # noqa: E402
from app.services.receipt_qr_service import answer_doctors_with_qwen  # noqa: E402
from app.services.receptionist_ai import handle_receptionist_ai_query  # noqa: E402


def tearDownModule():
    try:
        engine.dispose()
    except Exception:
        pass
    _TMP_DIR.cleanup()


_SAMPLE_DEPTS = [
    {"id": "dep_card", "name": "Cardiology", "code": "CAR", "description": "Heart care"},
    {"id": "dep_gen", "name": "General Medicine", "code": "GEN", "description": "Primary care"},
    {"id": "dep_ent", "name": "ENT Care", "code": "ENT", "description": "Ear, Nose & Throat"},
    {"id": "dep_emg", "name": "Emergency Triage", "code": "EMG", "description": "Critical care"},
]

_SAMPLE_DOCS = [
    {
        "id": "doc_koushik",
        "name": "Dr. Koushik Das",
        "department_id": "dep_card",
        "specialty": "Cardiologist",
        "room_number": "Room 202",
        "consultation_fee": 60,
        "estimated_wait_minutes": 15,
        "shift_schedule": "09:00 AM - 03:00 PM",
        "is_available": True,
        "rating": 4.9,
    },
    {
        "id": "doc_priya",
        "name": "Dr. Priya Patel",
        "department_id": "dep_card",
        "specialty": "Senior Cardiologist",
        "room_number": "Room 201",
        "consultation_fee": 120,
        "estimated_wait_minutes": 5,
        "shift_schedule": "10:00 AM - 06:00 PM",
        "is_available": True,
        "rating": 4.8,
    },
    {
        "id": "doc_vikram",
        "name": "Dr. Vikram Malhotra",
        "department_id": "dep_gen",
        "specialty": "General Physician",
        "room_number": "Room 104",
        "consultation_fee": 35,
        "estimated_wait_minutes": 5,
        "shift_schedule": "08:00 AM - 04:00 PM",
        "is_available": True,
        "rating": 4.7,
    },
    {
        "id": "doc_ent",
        "name": "Dr. Meera Iyer",
        "department_id": "dep_ent",
        "specialty": "ENT Surgeon",
        "room_number": "Room 112",
        "consultation_fee": 50,
        "estimated_wait_minutes": 10,
        "shift_schedule": "09:00 AM - 05:00 PM",
        "is_available": True,
        "rating": 4.8,
    },
    {
        "id": "doc_emg",
        "name": "Dr. Kabir Rao",
        "department_id": "dep_emg",
        "specialty": "Emergency Trauma",
        "room_number": "ER Bay 1",
        "consultation_fee": 80,
        "estimated_wait_minutes": 0,
        "shift_schedule": "24/7 Duty",
        "is_available": True,
        "rating": 4.9,
    },
]

_SAMPLE_COMBOS = [
    {"id": "pkg_heart", "title": "Complete Heart Checkup", "price": 999, "description": "ECG + Echo + Lipid"},
    {"id": "pkg_full", "title": "Full Body Wellness", "price": 1499, "description": "65 Blood + Organ Tests"},
]

_SAMPLE_QUEUE = [
    {"ticket_id": "t1", "status": "WAITING", "patient_name": "PII Hidden One"},
    {"ticket_id": "t2", "status": "WAITING", "patient_name": "PII Hidden Two"},
    {"ticket_id": "t3", "status": "NOW_CALLING", "patient_name": "PII Hidden Three"},
]


class TestCloudLlmAndDbQa(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def _clean_provider_state(self):
        llm_brain._provider_cooldowns.clear()
        clean_cfg = {
            k: v
            for k, v in settings.CONFIG.items()
            if k
            not in {
                "remote_llm_url", "REMOTE_LLM_URL", "REKOV_REMOTE_LLM_URL",
                "remote_llm_model", "REMOTE_LLM_MODEL", "remote_llm_api_key", "REMOTE_LLM_API_KEY",
                "groq_api_key", "GROQ_API_KEY", "groq_model", "GROQ_MODEL",
                "gemini_api_key", "GEMINI_API_KEY", "gemini_model", "GEMINI_MODEL",
                "nvidia_api_key", "NVIDIA_API_KEY", "nvidia_model", "NVIDIA_MODEL",
                "sambanova_api_key", "SAMBANOVA_API_KEY", "sambanova_model", "SAMBANOVA_MODEL",
                "cloudflare_api_token", "CLOUDFLARE_API_TOKEN", "cloudflare_account_id", "CLOUDFLARE_ACCOUNT_ID",
                "cohere_api_key", "COHERE_API_KEY", "cohere_model", "COHERE_MODEL",
                "openrouter_api_key", "OPENROUTER_API_KEY", "openrouter_model", "OPENROUTER_MODEL",
                "openai_api_key", "OPENAI_API_KEY", "hf_token", "HF_TOKEN", "HF_API_TOKEN", "HUGGINGFACE_API_KEY",
            }
        }
        return clean_cfg

    def test_01_hf_space_template_and_vault_keys_present(self):
        dockerfile = ROOT_DIR / "hf_qwen_space" / "Dockerfile"
        readme = ROOT_DIR / "hf_qwen_space" / "README.md"
        self.assertTrue(dockerfile.exists(), "hf_qwen_space/Dockerfile must exist")
        self.assertTrue(readme.exists(), "hf_qwen_space/README.md must exist")

        df_text = dockerfile.read_text(encoding="utf-8")
        rm_text = readme.read_text(encoding="utf-8")
        self.assertIn("llama.cpp", df_text)
        self.assertIn("Qwen2.5-3B-Instruct", df_text)
        self.assertIn("7860", df_text)
        self.assertIn("/health", df_text)
        self.assertIn("sdk: docker", rm_text)

        for key in (
            "REMOTE_LLM_URL",
            "REMOTE_LLM_MODEL",
            "REMOTE_LLM_API_KEY",
            "NVIDIA_API_KEY",
            "NVIDIA_MODEL",
            "SAMBANOVA_API_KEY",
            "CLOUDFLARE_API_TOKEN",
            "CLOUDFLARE_ACCOUNT_ID",
            "COHERE_API_KEY",
            "GEMINI_MODEL",
        ):
            self.assertIn(key, keys_vault.MANAGED_KEY_META)
            self.assertNotIn(key, keys_vault.SUPABASE_SECRET_NAMES)

    def test_02_cloud_provider_discovery_status_and_402_failover(self):
        clean_cfg = self._clean_provider_state()
        empty_env = {
            k: ""
            for k in (
                "REMOTE_LLM_URL", "REKOV_REMOTE_LLM_URL", "GROQ_API_KEY", "GEMINI_API_KEY",
                "NVIDIA_API_KEY", "SAMBANOVA_API_KEY", "CLOUDFLARE_API_TOKEN",
                "CLOUDFLARE_ACCOUNT_ID", "COHERE_API_KEY", "OPENROUTER_API_KEY",
                "OPENAI_API_KEY", "HF_TOKEN", "HF_API_TOKEN", "HUGGINGFACE_API_KEY",
            )
        }

        with (
            patch.dict(settings.CONFIG, clean_cfg, clear=True),
            patch.dict(os.environ, empty_env, clear=False),
            patch.object(llm_brain, "_local_model", None),
            patch.object(llm_brain, "_warm_in_progress", False),
        ):
            self.assertEqual(llm_brain.get_configured_cloud_providers(), [])
            self.assertFalse(llm_brain.has_configured_cloud_or_remote_llm())
            status = llm_brain.get_llm_status()
            self.assertEqual(status["active_backend"], "db-rag:deterministic")
            self.assertFalse(status["cloud_ready"])

        # Configure Remote Qwen + NVIDIA + Cloudflare + OpenRouter and verify 402 cooldown failover
        cloud_env = {
            **empty_env,
            "REMOTE_LLM_URL": "https://pheonix14-rekov-qwen.hf.space",
            "NVIDIA_API_KEY": "nvapi-test-token",
            "CLOUDFLARE_API_TOKEN": "cf-test-token",
            "CLOUDFLARE_ACCOUNT_ID": "cf-acc-123456",
            "OPENROUTER_API_KEY": "or-test-token",
        }
        calls = []

        def _fake_post(url, headers=None, json=None, timeout=None):
            calls.append((url, (json or {}).get("model")))
            resp = MagicMock()
            if "hf.space" in url:
                resp.status_code = 402
                return resp
            resp.status_code = 200
            resp.json.return_value = {"choices": [{"message": {"content": "Dr. Koushik Das has Rs. 60 fee."}}]}
            return resp

        with (
            patch.dict(settings.CONFIG, clean_cfg, clear=True),
            patch.dict(os.environ, cloud_env, clear=False),
            patch.object(llm_brain, "_local_model", None),
            patch("requests.post", side_effect=_fake_post),
        ):
            provs = llm_brain.get_configured_cloud_providers()
            self.assertEqual(provs, ["remote_llm", "nvidia", "cloudflare", "openrouter"])
            self.assertTrue(llm_brain.has_configured_cloud_or_remote_llm())

            ans, backend = llm_brain._call_cloud_openai_compatible(
                [{"role": "user", "content": "Lowest fee in cardiology?"}]
            )
            self.assertIn("Dr. Koushik Das", ans)
            self.assertEqual(backend, "online:nvidia:qwen/qwen2.5-7b-instruct")
            self.assertEqual(calls[0][0], "https://pheonix14-rekov-qwen.hf.space/v1/chat/completions")
            self.assertEqual(calls[1][0], "https://integrate.api.nvidia.com/v1/chat/completions")
            self.assertTrue(llm_brain._in_cooldown("remote_llm"))

    def test_03_db_qa_engine_bilingual_and_aggregates(self):
        agg = db_qa_engine.compute_catalog_aggregates(
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, matched_dept_id="dep_card"
        )
        self.assertIn("Lowest fee=Dr. Koushik Das", agg)
        self.assertIn("Rs.60", agg)
        self.assertIn("Shortest wait=Dr. Priya Patel", agg)

        # English inquiries
        ans_low = db_qa_engine.answer_public_db_question(
            "Which cardiology doctor has the lowest fee?",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="en"
        )
        self.assertIn("Dr. Koushik Das", ans_low)
        self.assertIn("Rs. 60", ans_low)

        ans_doc = db_qa_engine.answer_public_db_question(
            "What is the room and wait time of Dr. Priya Patel?",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="en"
        )
        self.assertIn("Dr. Priya Patel", ans_doc)
        self.assertIn("Room 201", ans_doc)
        self.assertIn("~5m", ans_doc)

        ans_pkg = db_qa_engine.answer_public_db_question(
            "What health packages do you have?",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="en"
        )
        self.assertIn("Complete Heart Checkup", ans_pkg)
        self.assertIn("999", ans_pkg)

        ans_q = db_qa_engine.answer_public_db_question(
            "How many patients are waiting in queue right now?",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="en"
        )
        self.assertIn("2 patient(s) currently WAITING", ans_q)
        self.assertNotIn("PII Hidden", ans_q)

        # Hindi inquiries
        ans_hi = db_qa_engine.answer_public_db_question(
            "कार्डियोलॉजी में सबसे कम फीस किस डॉक्टर की है?",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="hi"
        )
        self.assertIn("Dr. Koushik Das", ans_hi)
        self.assertIn("Rs. 60", ans_hi)

        # Regression: "departments" / "patient" must NOT match ENT substring, and 0-min wait must win shortest wait
        ans_all_low = db_qa_engine.answer_public_db_question(
            "Which doctor has the lowest fee across all departments?",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="en"
        )
        self.assertIn("Dr. Vikram Malhotra", ans_all_low)
        self.assertIn("Rs. 35", ans_all_low)

        ans_depts = db_qa_engine.answer_public_db_question(
            "List all departments",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="en"
        )
        self.assertIsNotNone(ans_depts)
        self.assertIn("4 departments", ans_depts)

        ans_fast = db_qa_engine.answer_public_db_question(
            "Which doctor has the shortest wait?",
            _SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS, _SAMPLE_QUEUE, lang="en"
        )
        self.assertIn("Dr. Kabir Rao", ans_fast)
        self.assertIn("~0m", ans_fast)

        # Classification guard checks
        self.assertTrue(db_qa_engine.looks_like_informational_question("What is the room of Dr. Priya Patel?"))
        self.assertTrue(db_qa_engine.looks_like_informational_question("How many patients are waiting in queue right now?"))
        self.assertFalse(db_qa_engine.looks_like_informational_question("Hi my full name is Rajesh Kumar Sharma"))
        self.assertFalse(db_qa_engine.looks_like_informational_question("book Dr. Priya Patel"))
        self.assertFalse(db_qa_engine.looks_like_informational_question("1"))
        self.assertFalse(db_qa_engine.looks_like_informational_question("W I N D E R"))
        self.assertFalse(db_qa_engine.looks_like_informational_question("D A L W I N D E R"))

    def test_04_live_chat_regressions_check_doctors_ai_and_ask_name_guard(self):
        tmp_sess = Path(_TMP_DIR.name) / "ai_sessions_dbqa"
        tmp_sess.mkdir(parents=True, exist_ok=True)
        sid = "test-db-qa-flow-01"

        clean_cfg = self._clean_provider_state()
        mock_catalog = (_SAMPLE_DEPTS, _SAMPLE_DOCS, _SAMPLE_COMBOS)
        mock_combos_map = {c["id"]: SimpleNamespace(**c) for c in _SAMPLE_COMBOS}
        with (
            patch.object(voice_service_module, "AI_SESSIONS_DIR", tmp_sess),
            patch.dict(voice_service_module._sessions, {}, clear=True),
            patch.dict(settings.CONFIG, {**clean_cfg, "ai_mode": "huggingface"}, clear=True),
            patch.dict(queue_service.health_combos, mock_combos_map, clear=True),
            patch("app.routers.mobile_session.get_supabase_client", return_value=None),
            patch("app.services.ai_voice.voice_service._get_live_catalog", return_value=mock_catalog),
            patch("app.services.receipt_qr_service.generate_llm_reply", return_value=(None, "offline:fallback")),
            patch.object(queue_service, "get_all_tickets", return_value=_SAMPLE_QUEUE),
        ):
            self.client.post("/api/v1/ai_voice/greet", json={"session_id": sid, "lang": "en-IN", "reset": True})
            self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "English"})

            # Enter Check Doctors mode ("3")
            r_menu = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "3"}).json()
            self.assertEqual(r_menu["intake_stage"], "CHECK_DOCTORS_AI")

            # Bug 1: Lowest cardiology fee must return Dr. Koushik Das (Rs. 60), not fallback
            r_low = self.client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "Which cardiology doctor has the lowest fee?"},
            ).json()
            self.assertEqual(r_low["intake_stage"], "CHECK_DOCTORS_AI")
            self.assertIn("Dr. Koushik Das", r_low["reply"])
            self.assertIn("60", r_low["reply"])

            # Bug 2: Specific doctor question must answer room & wait, NOT hijack into ASK_NAME
            r_doc = self.client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "What is the room and wait time of Dr. Priya Patel?"},
            ).json()
            self.assertEqual(r_doc["intake_stage"], "CHECK_DOCTORS_AI")
            self.assertIn("Room 201", r_doc["reply"])

            # Bug 3: Health packages question must list packages, NOT doctor list
            r_pkg = self.client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "What health packages do you have?"},
            ).json()
            self.assertEqual(r_pkg["intake_stage"], "CHECK_DOCTORS_AI")
            self.assertIn("Complete Heart Checkup", r_pkg["reply"])

            # Bug 4: Asking live queue at ASK_NAME must answer count and stay in ASK_NAME
            r_book = self.client.post("/api/v1/ai_voice/chat", json={"session_id": sid, "message": "1"}).json()
            self.assertEqual(r_book["intake_stage"], "ASK_NAME")
            r_ask_q = self.client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "How many patients are waiting in queue right now?"},
            ).json()
            self.assertEqual(r_ask_q["intake_stage"], "ASK_NAME")
            self.assertIn("2 patient(s) currently WAITING", r_ask_q["reply"])

            # Bug 5: Natural-language full name introduction at ASK_NAME must advance to ASK_AGE
            r_intro_nm = self.client.post(
                "/api/v1/ai_voice/chat",
                json={"session_id": sid, "message": "Hi my full name is Rajesh Kumar Sharma"},
            ).json()
            self.assertEqual(r_intro_nm["intake_stage"], "ASK_AGE")
            self.assertIn("Rajesh Kumar Sharma", r_intro_nm["reply"])

            # Direct receipt_qr_service fallback check
            doc_ans, _, _ = answer_doctors_with_qwen(
                user_query="Which cardiology doctor has the lowest fee?",
                depts=_SAMPLE_DEPTS,
                docs=_SAMPLE_DOCS,
                lang="en",
            )
            self.assertIn("Dr. Koushik Das", doc_ans)

            # Receptionist handle_receptionist_ai_query verified DB Q&A (0 MB local weights)
            with (
                patch("app.services.receptionist_ai._load_all_tickets_resilient", return_value=(_SAMPLE_QUEUE, "csv")),
                patch("app.services.receptionist_ai._load_doctors_resilient", return_value=(_SAMPLE_DOCS, "live_queue_service")),
                patch("app.services.receptionist_ai._load_departments_resilient", return_value=_SAMPLE_DEPTS),
                patch("app.services.receptionist_ai._load_combos_resilient", return_value=_SAMPLE_COMBOS),
            ):
                rec_res = handle_receptionist_ai_query(
                    query="Which cardiology doctor has the lowest fee?",
                    prefer_qwen=True,
                )
                self.assertIn("Dr. Koushik Das", rec_res["reply"])
                self.assertEqual(rec_res["intent"], "VERIFIED_DB_QA")


if __name__ == "__main__":
    unittest.main()
