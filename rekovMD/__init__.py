"""
rekovMD — Unified Doctor Desk & Receptionist Desk workspace module.
Organizes Doctor Desk (`rekovMD.doctor`) and Receptionist Desk (`rekovMD.receptionist`)
backend routers/services and frontend React/Next.js modules in one directory.
"""

from importlib import import_module
from typing import Any

__all__ = [
    "doctor",
    "receptionist",
]


def __getattr__(name: str) -> Any:
    """Lazily load subpackages so importing one submodule preserves router isolation."""
    if name in __all__:
        return import_module(f"rekovMD.{name}")
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
