import sys
from pathlib import Path

_ROOT_DIR = str(Path(__file__).resolve().parents[3])
if _ROOT_DIR not in sys.path:
    sys.path.append(_ROOT_DIR)

from rekovMD.doctor.doctor_router import (  # noqa: E402, F401
    PresenceUpdateRequest,
    ScheduleUpdateRequest,
    list_all_doctors,
    router,
    toggle_doctor_availability,
    update_doctor_presence,
    update_doctor_schedule,
)
