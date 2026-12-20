import hmac
import hashlib
import json
import os
from pathlib import Path
import secrets
import threading
import time
from fastapi import APIRouter, HTTPException, Request
from app.core.config import save_config_key, settings
from app.core.database import (
    RmdDoctor,
    RmdReceptionist,
    SessionLocal,
    verify_rmd_password,
)
from app.schemas.kiosk_schemas import AuthLoginRequest, AuthLoginResponse
from app.services.queue_service import queue_service

router = APIRouter(prefix="/auth", tags=["Authentication"])

_ACTIVE_RECEPTIONIST_TOKENS: set[str] = set()
_REVOKED_TOKEN_HASHES: dict[str, int] = {}
_REVOKED_LOADED_PATH: str = ""
_REVOKED_LOCK = threading.RLock()
_EPHEMERAL_SIGNING_SECRET: str = secrets.token_hex(32)
_TOKEN_TTL_SECONDS = 86400
_WEAK_LEGACY_PINS = frozenset({"1234", "12345", "admin", "doctor", "rec", "reception", "receptionist"})


def _revoked_tokens_path() -> Path:
    base = (os.environ.get("DATA_DIR") or "").strip()
    if base:
        root = Path(base)
    else:
        root = Path(__file__).resolve().parents[2] / "data" / "database"
    return root / "revoked_tokens.json"


def _token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _load_revoked_locked() -> None:
    global _REVOKED_LOADED_PATH
    path = _revoked_tokens_path()
    path_str = str(path)
    if _REVOKED_LOADED_PATH != path_str:
        _REVOKED_TOKEN_HASHES.clear()
        _REVOKED_LOADED_PATH = path_str
        if path.is_file():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    now = int(time.time())
                    for k, v in raw.items():
                        try:
                            exp_ts = int(v)
                        except (TypeError, ValueError):
                            continue
                        if isinstance(k, str) and len(k) == 64 and exp_ts > now:
                            _REVOKED_TOKEN_HASHES[k] = exp_ts
            except Exception:
                pass


def revoke_token(token: str) -> None:
    """Revoke an issued staff session token in-memory and across server restarts."""
    clean = (token or "").strip()
    if not clean:
        return
    with _REVOKED_LOCK:
        _ACTIVE_RECEPTIONIST_TOKENS.discard(clean)
        _load_revoked_locked()
        now = int(time.time())
        exp_ts = now + _TOKEN_TTL_SECONDS
        parts = clean.split(".")
        if len(parts) == 5 and parts[0] in ("rmd1", "rmd_doc1"):
            try:
                exp_ts = max(now + 60, int(parts[2]))
            except ValueError:
                pass
        _REVOKED_TOKEN_HASHES[_token_digest(clean)] = exp_ts
        pruned = {k: v for k, v in _REVOKED_TOKEN_HASHES.items() if v > now}
        _REVOKED_TOKEN_HASHES.clear()
        _REVOKED_TOKEN_HASHES.update(pruned)
        path = _revoked_tokens_path()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(pruned), encoding="utf-8")
        except Exception:
            pass


def is_token_revoked(token: str) -> bool:
    """Return True when the given token hash appears in the active revocation store."""
    clean = (token or "").strip()
    if not clean:
        return True
    digest = _token_digest(clean)
    with _REVOKED_LOCK:
        _load_revoked_locked()
        exp_ts = _REVOKED_TOKEN_HASHES.get(digest)
        if exp_ts is None:
            return False
        if exp_ts <= int(time.time()):
            _REVOKED_TOKEN_HASHES.pop(digest, None)
            return False
        return True


def _get_signing_secret() -> str:
    env_sec = (os.environ.get("REKOV_SESSION_SECRET") or "").strip()
    if env_sec:
        return env_sec
    cfg_sec = str(settings.CONFIG.get("session_signing_secret") or "").strip()
    if cfg_sec:
        return cfg_sec
    try:
        save_config_key("session_signing_secret", _EPHEMERAL_SIGNING_SECRET)
        settings.CONFIG["session_signing_secret"] = _EPHEMERAL_SIGNING_SECRET
    except Exception:
        pass
    return _EPHEMERAL_SIGNING_SECRET


def _issue_receptionist_token(user_id: str) -> str:
    exp_ts = int(time.time()) + _TOKEN_TTL_SECONDS
    nonce = secrets.token_hex(16)
    payload = f"RECEPTIONIST:{user_id}:{exp_ts}:{nonce}"
    sig = hmac.new(_get_signing_secret().encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    tok = f"rmd1.{user_id}.{exp_ts}.{nonce}.{sig}"
    _ACTIVE_RECEPTIONIST_TOKENS.add(tok)
    return tok


def _verify_signed_receptionist_token(token: str) -> bool:
    if is_token_revoked(token):
        return False
    parts = token.split(".")
    if len(parts) != 5 or parts[0] != "rmd1":
        return False
    _, user_id, exp_str, nonce, provided_sig = parts
    try:
        exp_ts = int(exp_str)
    except ValueError:
        return False
    if exp_ts <= int(time.time()) or not user_id or not nonce or len(provided_sig) != 64:
        return False
    payload = f"RECEPTIONIST:{user_id}:{exp_ts}:{nonce}"
    expected_sig = hmac.new(_get_signing_secret().encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, provided_sig)


def is_receptionist_request(request: Request) -> bool:
    """Verify request originates from an authenticated, unrevoked Receptionist session."""
    role = (request.headers.get("x-staff-role") or "").strip().upper()
    auth_hdr = (request.headers.get("authorization") or "").strip()
    token = auth_hdr[7:].strip() if auth_hdr.lower().startswith("bearer ") else ""
    if role != "RECEPTIONIST" or not token or is_token_revoked(token):
        return False
    if token in _ACTIVE_RECEPTIONIST_TOKENS:
        return True
    return _verify_signed_receptionist_token(token)


@router.post("/login", response_model=AuthLoginResponse)
def login(req: AuthLoginRequest):
    """Authenticate a Doctor or Receptionist strictly against hashed credentials."""
    u = req.username.strip().lower()
    p = req.pin.strip()

    # 0. Check rmd_doctor and rmd_receptionist tables first (fail closed on matched username)
    db = SessionLocal()
    try:
        for doc_row in db.query(RmdDoctor).all():
            if (doc_row.username or "").strip().lower() == u:
                if not getattr(doc_row, "is_active", True) or not verify_rmd_password(p, doc_row.password_hash):
                    raise HTTPException(status_code=401, detail="Invalid credentials for doctor account.")
                display = f"{doc_row.name} ({doc_row.specialty})" if doc_row.specialty else doc_row.name
                return AuthLoginResponse(
                    token=secrets.token_hex(32),
                    role="DOCTOR",
                    user_id=doc_row.doctor_id,
                    name=display,
                )

        for rec_row in db.query(RmdReceptionist).all():
            if (rec_row.username or "").strip().lower() == u:
                if not getattr(rec_row, "is_active", True) or not verify_rmd_password(p, rec_row.password_hash):
                    raise HTTPException(status_code=401, detail="Invalid credentials for receptionist account.")
                return AuthLoginResponse(
                    token=_issue_receptionist_token(rec_row.receptionist_id),
                    role="RECEPTIONIST",
                    user_id=rec_row.receptionist_id,
                    name=rec_row.name,
                )
    finally:
        db.close()

    # 1. Optional legacy CSV accounts ONLY if an explicit non-default PIN is stored in CSV
    for rec in queue_service.receptionists.values():
        if rec.id.lower() == u or rec.name.lower() == u:
            rec_pin = (rec.pin or "").strip()
            if rec_pin and rec_pin.lower() not in _WEAK_LEGACY_PINS and hmac.compare_digest(p, rec_pin):
                return AuthLoginResponse(
                    token=_issue_receptionist_token(rec.id),
                    role="RECEPTIONIST",
                    user_id=rec.id,
                    name=rec.name,
                )

    for doc in queue_service.doctors.values():
        if doc.id.lower() == u or doc.name.lower() == u:
            doc_pin = (doc.pin or "").strip()
            if doc_pin and doc_pin.lower() not in _WEAK_LEGACY_PINS and hmac.compare_digest(p, doc_pin):
                return AuthLoginResponse(
                    token=secrets.token_hex(32),
                    role="DOCTOR",
                    user_id=doc.id,
                    name=doc.name,
                )

    raise HTTPException(status_code=401, detail="Invalid staff credentials.")

@router.get("/rmd-staff")
def list_rmd_staff():
    """Return non-sensitive rmd_doctor and rmd_receptionist directory metadata (no password hashes)."""
    db = SessionLocal()
    try:
        doctors = [
            {
                "doctor_id": d.doctor_id,
                "name": d.name,
                "department_id": d.department_id,
                "specialty": d.specialty,
                "room_number": d.room_number,
                "username": d.username,
                "is_active": bool(getattr(d, "is_active", True)),
            }
            for d in db.query(RmdDoctor).all()
        ]
        receptionists = [
            {
                "receptionist_id": r.receptionist_id,
                "name": r.name,
                "desk_label": r.desk_label,
                "username": r.username,
                "is_active": bool(getattr(r, "is_active", True)),
            }
            for r in db.query(RmdReceptionist).all()
        ]
        return {"doctors": doctors, "receptionists": receptionists}
    finally:
        db.close()


@router.get("/verify")
def verify_session():
    """Placeholder session verification endpoint."""
    return {"status": "ok", "message": "Session active"}
