"""
rekovMD.receptionist — Receptionist Desk backend module.
Holds Receptionist Control Desk API routes and the shared Qwen DB AI engine,
re-exported into rekov/app/routers/receptionist.py and rekov/app/services/receptionist_ai.py.
"""

from importlib import import_module
from typing import Any

_AI_EXPORTS = {
    "handle_doctor_db_copilot_query",
    "handle_receptionist_ai_query",
    "resolve_hf_token",
    "run_qwen_chat",
}
_ROUTER_EXPORTS = {
    "DEFAULT_RECEPTIONIST_MENU",
    "_merge_ticket_and_session_docs",
    "router",
}

__all__ = sorted(_AI_EXPORTS | _ROUTER_EXPORTS)


def __getattr__(name: str) -> Any:
    """Lazily expose receptionist_ai / receptionist_router symbols without coupling them."""
    if name in _AI_EXPORTS:
        mod = import_module("rekovMD.receptionist.receptionist_ai")
        return getattr(mod, name)
    if name in _ROUTER_EXPORTS:
        mod = import_module("rekovMD.receptionist.receptionist_router")
        return getattr(mod, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
