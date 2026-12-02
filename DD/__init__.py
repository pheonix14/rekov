"""
DD (Doctor Desk) standalone workspace module.
Holds backend Doctor Desk routing/auth helpers and frontend DoctorDeskView components,
re-exported cleanly into rekov/app/routers/doctor.py and rekoviu/src/app/doctor-desk.
"""

from DD.doctor_router import (
    DEFAULT_DOCTOR_CREDENTIALS,
    PresenceUpdateRequest,
    ScheduleUpdateRequest,
    authenticate_doctor_portal,
    list_all_doctors,
    router,
    toggle_doctor_availability,
    update_doctor_presence,
    update_doctor_schedule,
)

__all__ = [
    "DEFAULT_DOCTOR_CREDENTIALS",
    "PresenceUpdateRequest",
    "ScheduleUpdateRequest",
    "authenticate_doctor_portal",
    "list_all_doctors",
    "router",
    "toggle_doctor_availability",
    "update_doctor_presence",
    "update_doctor_schedule",
]
