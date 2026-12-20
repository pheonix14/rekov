import re
from pydantic import BaseModel, Field, field_validator
from typing import Optional, List, Tuple
from datetime import datetime

_PLACEHOLDER_NAMES = {
    "guest", "guest patient", "walk-in", "walk in", "walk-in guest", "walkin",
    "patient", "user", "unknown", "none", "na", "n/a", "anonymous", "self", "null",
}


_SKIPPED_PHONE_SENTINEL = "0000000000"


def validate_patient_identity(full_name: str, phone: str) -> Tuple[str, str]:
    """Enforce real patient name and 10-digit phone number (or explicit skip sentinel '0000000000')."""
    clean_name = re.sub(r"\s+", " ", (full_name or "").strip())
    if (
        len(clean_name) < 2
        or clean_name.lower() in _PLACEHOLDER_NAMES
        or not re.search(r"[A-Za-z\u0900-\u097F]", clean_name)
    ):
        raise ValueError("Valid patient full name is required before generating a ticket or receipt.")

    clean_phone = (phone or "").strip()
    if clean_phone == "":
        clean_phone = _SKIPPED_PHONE_SENTINEL
    if clean_phone == _SKIPPED_PHONE_SENTINEL:
        return clean_name, clean_phone
    if len(clean_phone) != 10 or not all("0" <= c <= "9" for c in clean_phone) or len(set(clean_phone)) <= 1:
        raise ValueError("Phone number must be exactly 10 valid digits (10 digits only).")
    return clean_name, clean_phone

class Department(BaseModel):
    id: str
    name: str
    code: str
    description: str
    active_doctors_count: int
    wait_time_minutes: int

class Doctor(BaseModel):
    id: str
    name: str
    department_id: str
    specialty: str
    room_number: str
    is_available: bool
    estimated_wait_minutes: int
    consultation_fee: float
    rating: float
    experience_years: int
    arrival_time: Optional[str] = None
    pin: Optional[str] = None
    shift_schedule: Optional[str] = None

class Receptionist(BaseModel):
    id: str
    name: str
    pin: str

class AuthLoginRequest(BaseModel):
    username: str
    pin: str

class AuthLoginResponse(BaseModel):
    token: str
    role: str
    user_id: str
    name: str

class HealthComboPackage(BaseModel):
    id: str
    title: str
    category: str
    description: str
    included_tests: List[str]
    price: float
    priority_bump: int

class VitalsInput(BaseModel):
    systolic_bp: int = Field(default=120, ge=60, le=240)
    diastolic_bp: int = Field(default=80, ge=40, le=140)
    heart_rate: int = Field(default=75, ge=40, le=220)
    temperature_c: float = Field(default=36.8, ge=34.0, le=42.0)
    pain_score: int = Field(default=0, ge=0, le=10)
    symptoms: List[str] = Field(default_factory=list)

class PatientRegistration(BaseModel):
    national_id: str
    full_name: str
    phone: str
    age: int
    gender: str
    insurance_member: bool = False
    insurance_id: Optional[str] = None

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, v: str) -> str:
        clean = re.sub(r"\s+", " ", (v or "").strip())
        if len(clean) < 2 or clean.lower() in _PLACEHOLDER_NAMES or not re.search(r"[A-Za-z\u0900-\u097F]", clean):
            raise ValueError("Valid patient full name is required.")
        return clean

    @field_validator("phone")
    @classmethod
    def validate_phone_10_digits(cls, v: str) -> str:
        clean = (v or "").strip()
        if clean == "":
            return _SKIPPED_PHONE_SENTINEL
        if clean == _SKIPPED_PHONE_SENTINEL:
            return clean
        if len(clean) != 10 or not all("0" <= c <= "9" for c in clean) or len(set(clean)) <= 1:
            raise ValueError("Phone number must be exactly 10 valid digits (10 digits only)")
        return clean

class TicketCreateRequest(BaseModel):
    department_id: str
    doctor_id: Optional[str] = None
    combo_package_ids: List[str] = Field(default_factory=list)
    vitals: Optional[VitalsInput] = None
    patient: PatientRegistration
    payment_method: str = "EXPRESS_CARD"
    session_id: Optional[str] = None
    attached_docs: List[dict] = Field(default_factory=list)
    extra_notes: Optional[str] = None
    skip_auto_whatsapp: bool = False

class QueueTicket(BaseModel):
    ticket_id: str
    token_number: str
    department_id: str
    department_name: str
    doctor_id: Optional[str] = None
    doctor_name: str
    room_number: str
    patient_name: str
    patient_phone: Optional[str] = None
    patient_age: Optional[int] = None
    patient_gender: Optional[str] = None
    session_id: Optional[str] = None
    attached_docs: List[dict] = Field(default_factory=list)
    extra_notes: Optional[str] = None
    status: str  # WAITING, IN_CONSULTATION, COMPLETED, CANCELLED, SKIPPED, REJECTED
    priority_level: str  # EMERGENCY, URGENT, STANDARD
    triage_score: int
    combos_selected: List[str] = Field(default_factory=list)
    total_fee: float
    created_at: str
    estimated_call_time: str
    receipt_pdf_url: Optional[str] = None
    call_attempts: int = 0
    max_calls: int = 5
    call_interval_seconds: int = 90
    next_call_in_seconds: Optional[int] = None
    last_called_at: Optional[str] = None
    rss_score: float = 0.0
    rss_rank: int = 0
    no_show_count: int = 0
    promotion_note: Optional[str] = None
    synced: bool = False
    visit_verified: bool = False
    verified_at: Optional[str] = None
    verified_by: Optional[str] = None
    verified_doctor_id: Optional[str] = None
    receipt_version: int = 1
    diagnosis: Optional[str] = None
    prescription: Optional[str] = None
    doctor_notes: Optional[str] = None
    digital_signature: Optional[str] = None
    follow_up_advice: Optional[str] = None
    extra_items: List[dict] = Field(default_factory=list)
    base_fee: Optional[float] = None
    upgraded_at: Optional[str] = None

class RSSMeta(BaseModel):
    model_name: str = "RSS (Ranking & Scheduling System)"
    max_calls: int = 5
    call_interval_seconds: int = 90
    active_waiting_count: int = 0
    skipped_no_show_count: int = 0
    last_promotion_event: Optional[str] = None

class QueueBoardResponse(BaseModel):
    now_calling: Optional[QueueTicket] = None
    active_calls: List[QueueTicket] = Field(default_factory=list)
    recently_called: List[QueueTicket] = Field(default_factory=list)
    waiting_queue: List[QueueTicket] = Field(default_factory=list)
    skipped_no_shows: List[QueueTicket] = Field(default_factory=list)
    completed_today: int = 0
    average_wait_minutes: int = 8
    rss_meta: RSSMeta = Field(default_factory=RSSMeta)

class CallNextRequest(BaseModel):
    doctor_id: str
    room_number: str

class UpdateTicketStatusRequest(BaseModel):
    ticket_id: str
    new_status: str
