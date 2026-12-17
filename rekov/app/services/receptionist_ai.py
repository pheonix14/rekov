import sys
from pathlib import Path

_ROOT_DIR = str(Path(__file__).resolve().parents[3])
if _ROOT_DIR not in sys.path:
    sys.path.append(_ROOT_DIR)

from rekovMD.receptionist.receptionist_ai import *  # noqa: E402, F401, F403
from rekovMD.receptionist.receptionist_ai import (  # noqa: E402, F401
    _build_full_db_context,
    _build_patient_clinical_profile,
    _compute_db_metrics,
    _deterministic_db_answer,
    _fast_factual_db_answer,
    _load_all_tickets_resilient,
    _load_combos_resilient,
    _load_departments_resilient,
    _load_doctors_resilient,
    _load_extra_db_snapshot,
    _lookup_internet_clinical_context,
    _match_doctors,
    _match_tickets,
    _strip_emojis,
    handle_doctor_db_copilot_query,
    handle_receptionist_ai_query,
    resolve_hf_token,
    run_qwen_chat,
)
