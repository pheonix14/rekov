"""
rekovMD.doctor — Doctor Desk backend module.
Holds Doctor Desk routing/auth helpers and upgraded receipt services,
re-exported into rekov/app/routers/doctor.py and the standalone rekovMD web app.
"""

from importlib import import_module
from typing import Any

_ROUTER_EXPORTS = {
    "DEFAULT_DOCTOR_CREDENTIALS",
    "PresenceUpdateRequest",
    "ScheduleUpdateRequest",
    "authenticate_doctor_portal",
    "list_all_doctors",
    "router",
    "toggle_doctor_availability",
    "update_doctor_presence",
    "update_doctor_schedule",
}

__all__ = sorted(_ROUTER_EXPORTS)


def __getattr__(name: str) -> Any:
    """Lazily expose doctor_router symbols so sibling submodules load independently."""
    if name in _ROUTER_EXPORTS:
        mod = import_module("rekovMD.doctor.doctor_router")
        return getattr(mod, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
