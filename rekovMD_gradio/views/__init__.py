"""Role-isolated Gradio workspace views for rekovMD."""

from .doctor_view import build_doctor_desk_ui
from .receptionist_view import build_receptionist_desk_ui

__all__ = ["build_doctor_desk_ui", "build_receptionist_desk_ui"]
