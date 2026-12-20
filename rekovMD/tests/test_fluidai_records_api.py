import os
import sys
import unittest

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
REKOV_DIR = os.path.join(ROOT_DIR, "rekov")
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)
if REKOV_DIR not in sys.path:
    sys.path.insert(0, REKOV_DIR)


class FluidAiAndAllRecordsTest(unittest.TestCase):
    def test_classify_record_channel(self):
        from rekovMD.receptionist.receptionist_router import classify_record_channel

        self.assertEqual(classify_record_channel("wa_9876543210_abc"), "whatsapp")
        self.assertEqual(classify_record_channel("WA-123456"), "whatsapp")
        self.assertEqual(classify_record_channel("tg_8239658554_tg947315"), "telegram")
        self.assertEqual(classify_record_channel("TG-530B36"), "telegram")
        self.assertEqual(classify_record_channel("call-session-mxa04nwg-eqqyqp"), "phone")
        self.assertEqual(classify_record_channel("phone_9988"), "phone")
        self.assertEqual(classify_record_channel("11321ae3-fac5-4a95-9c35-d09340e56372"), "kiosk")
        self.assertEqual(classify_record_channel(""), "kiosk")

    def test_unified_channel_records_counts_and_filters(self):
        from rekovMD.receptionist.receptionist_router import get_all_channel_records

        all_res = get_all_channel_records(channel="all", search="", limit=300)
        counts = all_res["counts"]
        self.assertEqual(
            counts["all"],
            counts["whatsapp"] + counts["telegram"] + counts["kiosk"] + counts["phone"],
        )
        self.assertGreater(counts["telegram"], 0)
        self.assertGreater(counts["kiosk"], 0)
        self.assertGreater(counts["phone"], 0)

        for ch in ("whatsapp", "telegram", "kiosk", "phone"):
            filtered = get_all_channel_records(channel=ch, search="", limit=300)
            self.assertEqual(filtered["filtered_count"], counts[ch])
            self.assertTrue(all(item["channel"] == ch for item in filtered["items"]))

    def test_fluid_models_and_selection(self):
        from app.routers.ai import get_fluid_models, select_fluid_model, FluidModelSelectRequest
        from app.services.ai_voice import llm_brain

        prev = llm_brain.get_runtime_model_selection()
        try:
            res = get_fluid_models()
            ids = [m["id"] for m in res["models"]]
            self.assertIn("auto", ids)
            self.assertIn("simple:deterministic", ids)
            self.assertTrue(any(m.startswith("hf:") for m in ids))

            sel = select_fluid_model(FluidModelSelectRequest(model_id="simple:deterministic"))
            self.assertTrue(sel["ok"])
            self.assertEqual(sel["active_model"], "simple:deterministic")

            txt, backend = llm_brain.generate_llm_reply(
                system_prompt="test",
                history=[],
                user_message="hello",
                model_override="simple:deterministic",
            )
            self.assertIsNone(txt)
            self.assertEqual(backend, "simple:deterministic")
        finally:
            llm_brain.set_runtime_model_selection(prev)

    def test_fluid_state_roundtrip(self):
        from app.routers.ai import get_fluid_ai_state, put_fluid_ai_state, FluidStateSyncRequest

        orig = get_fluid_ai_state()
        try:
            payload = FluidStateSyncRequest(
                activeSessionId="fl_test_1",
                selectedModelId="auto",
                sessions=[
                    {
                        "id": "fl_test_1",
                        "title": "Test Cross Domain",
                        "domain": "receptionist",
                        "modelId": "auto",
                        "updatedAt": 1797690000000,
                        "messages": [
                            {
                                "id": "m1",
                                "role": "user",
                                "content": "Total billed?",
                                "timestamp": "12:00",
                            }
                        ],
                    }
                ],
                updatedAt=1797690000000,
            )
            saved = put_fluid_ai_state(payload)
            self.assertTrue(saved["ok"])
            reloaded = get_fluid_ai_state()
            self.assertEqual(reloaded["activeSessionId"], "fl_test_1")
            self.assertEqual(len(reloaded["sessions"]), 1)
        finally:
            put_fluid_ai_state(
                FluidStateSyncRequest(
                    activeSessionId=str(orig.get("activeSessionId") or ""),
                    selectedModelId=str(orig.get("selectedModelId") or "auto"),
                    sessions=list(orig.get("sessions") or []),
                    updatedAt=orig.get("updatedAt") or 0,
                )
            )

    def test_greetings_and_hindi_hinglish_chat(self):
        from rekovMD.receptionist.receptionist_ai import handle_receptionist_ai_query

        en_greet = handle_receptionist_ai_query("hi", prefer_qwen=True)
        self.assertEqual(en_greet["intent"], "GREETING")
        self.assertIn("Qwen", en_greet["reply"])
        self.assertEqual(en_greet["tickets"], [])

        hi_greet = handle_receptionist_ai_query("namaste kaise ho", prefer_qwen=True)
        self.assertEqual(hi_greet["intent"], "GREETING_HI")
        self.assertIn("Namaste", hi_greet["reply"])

        hinglish_q = handle_receptionist_ai_query("kitne doctor available hain", prefer_qwen=False)
        self.assertTrue(hinglish_q["reply"])
        self.assertNotEqual(hinglish_q["intent"], "GREETING")

    def test_page2_clinical_notes_and_digital_signature(self):
        from types import SimpleNamespace
        from rekovMD.doctor.receipt_upgrade_service import (
            build_default_doctor_signature_svg,
            ensure_assumed_page2_payload,
        )
        from app.routers.queue import get_single_ticket_page2
        from rekovMD.doctor.doctor_router import get_doctor_page2

        # 1. Synthetic untouched ticket -> assumed completed Page 2 + SVG digital signature
        fake_ticket = SimpleNamespace(
            ticket_id="__TEST_PAGE2_UNTOUCHED__",
            doctor_name="Dr. Priya Patel",
            department_name="Cardiology",
            created_at="2026-12-19 10:00:00",
        )
        assumed = ensure_assumed_page2_payload(fake_ticket)
        self.assertEqual(assumed["ticket_id"], "__TEST_PAGE2_UNTOUCHED__")
        self.assertTrue(assumed["visit_verified"])
        self.assertTrue(assumed["assumed_complete"])
        self.assertGreaterEqual(assumed["receipt_version"], 2)
        self.assertTrue(assumed["digital_signature"].startswith("data:image/svg+xml"))
        self.assertIn("Priya%20Patel", assumed["digital_signature"])
        self.assertTrue(assumed["diagnosis"])
        self.assertTrue(assumed["prescription"])
        self.assertTrue(assumed["doctor_notes"])
        self.assertTrue(assumed["follow_up_advice"])

        # 2. Signed ticket with explicit clinical notes & digital signature -> assumed_complete False
        signed_sig = build_default_doctor_signature_svg("Dr. Priya Patel", "2026-12-19 11:00")
        signed_ticket = SimpleNamespace(
            ticket_id="__TEST_PAGE2_SIGNED__",
            doctor_name="Dr. Priya Patel",
            department_name="Cardiology",
            diagnosis="Mild Sinus Tachycardia",
            prescription="Tab. Propranolol 10mg OD",
            doctor_notes="Resting ECG reviewed; stay hydrated.",
            follow_up_advice="Review in 7 days.",
            digital_signature=signed_sig,
        )
        signed_payload = ensure_assumed_page2_payload(signed_ticket)
        self.assertFalse(signed_payload["assumed_complete"])
        self.assertEqual(signed_payload["diagnosis"], "Mild Sinus Tachycardia")
        self.assertEqual(signed_payload["prescription"], "Tab. Propranolol 10mg OD")
        self.assertEqual(signed_payload["doctor_notes"], "Resting ECG reviewed; stay hydrated.")
        self.assertEqual(signed_payload["follow_up_advice"], "Review in 7 days.")
        self.assertEqual(signed_payload["digital_signature"], signed_sig)

        # 3. Queue /page2 router resolves token_number PSYC-101 and matches Doctor /page2 router
        q_p2 = get_single_ticket_page2("PSYC-101")
        d_p2 = get_doctor_page2("PSYC-101")
        self.assertEqual(q_p2["ticket"].token_number, "PSYC-101")
        self.assertEqual(q_p2["page2"]["ticket_id"], q_p2["ticket"].ticket_id)
        self.assertEqual(q_p2["page2"]["digital_signature"], d_p2["page2"]["digital_signature"])


if __name__ == "__main__":
    unittest.main()
