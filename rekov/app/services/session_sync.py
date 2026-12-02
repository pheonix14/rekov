"""
Realtime & Background Supabase Session Sync
==========================================
Keeps all hospital kiosk, mobile QR upload, AI/voice conversation, WhatsApp,
and Telegram chatbot session records synchronized into Supabase Postgres
(`bot_sessions`, `mobile_sessions`, `ai_sessions`, `whatsapp_sessions`,
and `session_events`) while preserving local SQLite/CSV offline durability.
"""

from __future__ import annotations

import csv
import datetime
import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

from app.core.database import (
    BACKEND_DIR as _DB_BACKEND_DIR,
    BotSession,
    MobileSession,
    SessionLocal,
    WhatsappSession,
)
from app.services.storage_service import (
    get_supabase_client,
    is_supabase_reachable,
    resolve_supabase_credentials,
)


def _is_test_sandbox() -> bool:
    """Skip live Supabase mutations when unit tests run under an isolated temp DATA_DIR."""
    if os.getenv("FORCE_SUPABASE_SESSION_SYNC") == "1":
        return False
    data_dir = os.getenv("DATA_DIR", "").strip()
    if not data_dir:
        return False
    try:
        resolved = str(Path(data_dir).resolve()).lower()
        tmp_root = str(Path(tempfile.gettempdir()).resolve()).lower()
        return resolved.startswith(tmp_root)
    except Exception:
        return False


def _iso_utc(val: Any, *, default_now: bool = False) -> Optional[str]:
    if isinstance(val, datetime.datetime):
        dt = val
        if dt.tzinfo is None:
            return dt.isoformat() + "Z"
        return dt.astimezone(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(val, (int, float)) and val > 0:
        dt = datetime.datetime.fromtimestamp(float(val), tz=datetime.timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")
    if isinstance(val, str) and val.strip():
        txt = val.strip()
        if " " in txt and "T" not in txt:
            txt = txt.replace(" ", "T", 1)
        if txt.endswith("+00:00"):
            txt = txt[:-6] + "Z"
        if not txt.endswith("Z") and "+" not in txt:
            txt += "Z"
        return txt
    if default_now:
        return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    return None


def _get_client_if_ready():
    if _is_test_sandbox():
        return None
    url, key = resolve_supabase_credentials()
    if not (url and key and is_supabase_reachable(url)):
        return None
    return get_supabase_client()


def _spawn_bg(fn, *args, **kwargs) -> None:
    if _is_test_sandbox():
        return
    threading.Thread(target=fn, args=args, kwargs=kwargs, daemon=True).start()


def _parse_json_obj(raw: Any, fallback: Any) -> Any:
    if isinstance(raw, type(fallback)):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, type(fallback)):
                return parsed
        except Exception:
            pass
    return fallback


def build_bot_session_payload(
    *,
    session_id: str,
    platform: str,
    chat_id: str,
    state: Any,
    created_at: Any = None,
    updated_at: Any = None,
) -> Dict[str, Any]:
    state_obj = _parse_json_obj(state, {})
    return {
        "session_id": str(session_id),
        "platform": str(platform or ""),
        "chat_id": str(chat_id or ""),
        "reg_id": str(state_obj.get("reg_id") or ""),
        "patient_name": str(state_obj.get("name") or state_obj.get("patient_name") or ""),
        "patient_phone": str(state_obj.get("phone") or state_obj.get("patient_phone") or ""),
        "stage": str(state_obj.get("step") or state_obj.get("stage") or ""),
        "ticket_id": str(state_obj.get("ticket_id") or ""),
        "token_number": str(state_obj.get("token_number") or ""),
        "reg_number": str(state_obj.get("reg_number") or ""),
        "pdf_sent": bool(state_obj.get("pdf_sent", False)),
        "state": state_obj,
        "created_at": _iso_utc(created_at, default_now=True),
        "updated_at": _iso_utc(updated_at, default_now=True),
    }


def sync_bot_session_record(**kwargs: Any) -> bool:
    client = _get_client_if_ready()
    if client is None:
        return False
    try:
        payload = build_bot_session_payload(**kwargs)
        client.table("bot_sessions").upsert(payload, on_conflict="session_id").execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] bot_sessions upsert failed: {exc}")
        return False


def sync_bot_session_async(**kwargs: Any) -> None:
    _spawn_bg(sync_bot_session_record, **kwargs)


def build_mobile_session_payload(rec: Any) -> Dict[str, Any]:
    if isinstance(rec, dict):
        get_val = rec.get
    else:
        get_val = lambda k, d=None: getattr(rec, k, d)
    docs_list = _parse_json_obj(get_val("documents", []), [])
    return {
        "session_id": str(get_val("session_id") or ""),
        "status": str(get_val("status") or "PENDING"),
        "patient_name": get_val("patient_name"),
        "patient_phone": get_val("patient_phone"),
        "patient_dob": get_val("patient_dob"),
        "department_id": get_val("department_id"),
        "chief_complaint": get_val("chief_complaint"),
        "documents": docs_list,
        "created_at": _iso_utc(get_val("created_at"), default_now=True),
        "expires_at": _iso_utc(get_val("expires_at"), default_now=False),
        "updated_at": _iso_utc(get_val("updated_at"), default_now=True),
    }


def sync_mobile_session_record(rec_or_dict: Any) -> bool:
    client = _get_client_if_ready()
    if client is None:
        return False
    try:
        payload = build_mobile_session_payload(rec_or_dict)
        if not payload["session_id"]:
            return False
        client.table("mobile_sessions").upsert(payload, on_conflict="session_id").execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] mobile_sessions upsert failed: {exc}")
        return False


def sync_mobile_session_async(rec: Any) -> None:
    if isinstance(rec, dict):
        snapshot = dict(rec)
    else:
        snapshot = {
            "session_id": getattr(rec, "session_id", ""),
            "status": getattr(rec, "status", "PENDING"),
            "patient_name": getattr(rec, "patient_name", None),
            "patient_phone": getattr(rec, "patient_phone", None),
            "patient_dob": getattr(rec, "patient_dob", None),
            "department_id": getattr(rec, "department_id", None),
            "chief_complaint": getattr(rec, "chief_complaint", None),
            "documents": getattr(rec, "documents", "[]"),
            "created_at": getattr(rec, "created_at", None),
            "expires_at": getattr(rec, "expires_at", None),
        }
    _spawn_bg(sync_mobile_session_record, snapshot)


def sync_whatsapp_session_record(phone_number: str, status: str = "pending", created_at: Any = None) -> bool:
    client = _get_client_if_ready()
    if client is None or not phone_number:
        return False
    try:
        client.table("whatsapp_sessions").insert({
            "phone_number": str(phone_number),
            "status": str(status or "pending"),
            "created_at": _iso_utc(created_at, default_now=True),
        }).execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] whatsapp_sessions insert failed: {exc}")
        return False


def sync_whatsapp_session_async(phone_number: str, status: str = "pending") -> None:
    _spawn_bg(sync_whatsapp_session_record, phone_number, status)


def build_ai_session_payload(
    session_id: str,
    snapshot: Dict[str, Any],
    updated_at: Any = None,
) -> Dict[str, Any]:
    intake = snapshot.get("intake") if isinstance(snapshot.get("intake"), dict) else {}
    last_ticket = snapshot.get("last_ticket") if isinstance(snapshot.get("last_ticket"), dict) else {}
    doc_obj = snapshot.get("doctor") if isinstance(snapshot.get("doctor"), dict) else {}

    sid_lower = str(session_id or "").lower()
    if sid_lower.startswith("tg_"):
        channel = "telegram"
    elif sid_lower.startswith("wa_"):
        channel = "whatsapp"
    else:
        channel = str(intake.get("channel") or "web")

    raw_age = intake.get("age")
    try:
        age_val = int(raw_age) if raw_age not in (None, "") else None
    except (TypeError, ValueError):
        age_val = None

    return {
        "session_id": str(session_id),
        "channel": channel,
        "lang": str(snapshot.get("lang") or snapshot.get("preferred_lang") or "en"),
        "intake_stage": str(intake.get("stage") or snapshot.get("step") or ""),
        "patient_name": str(intake.get("name") or snapshot.get("patient_name") or ""),
        "patient_phone": str(intake.get("phone") or snapshot.get("patient_phone") or ""),
        "patient_age": age_val,
        "patient_gender": str(intake.get("gender") or ""),
        "department_id": str(snapshot.get("dept_id") or intake.get("dept_id") or ""),
        "doctor_id": str(doc_obj.get("id") or intake.get("doctor_id") or ""),
        "ticket_id": str(snapshot.get("last_ticket_id") or last_ticket.get("ticket_id") or ""),
        "token_number": str(last_ticket.get("token_number") or ""),
        "state": snapshot,
        "updated_at": _iso_utc(updated_at, default_now=True),
    }


def sync_ai_session_snapshot(session_id: str, snapshot: Dict[str, Any], updated_at: Any = None) -> bool:
    client = _get_client_if_ready()
    if client is None or not session_id or not isinstance(snapshot, dict):
        return False
    try:
        payload = build_ai_session_payload(session_id, snapshot, updated_at=updated_at)
        client.table("ai_sessions").upsert(payload, on_conflict="session_id").execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] ai_sessions upsert failed ({session_id}): {exc}")
        return False


def sync_ai_session_async(session_id: str, snapshot: Dict[str, Any]) -> None:
    snapshot_copy = json.loads(json.dumps(snapshot, ensure_ascii=False))
    _spawn_bg(sync_ai_session_snapshot, session_id, snapshot_copy)


def _upsert_batches(client: Any, table: str, rows: List[Dict[str, Any]], *, on_conflict: str, batch_size: int = 50) -> int:
    if not rows:
        return 0
    total = 0
    for i in range(0, len(rows), batch_size):
        batch = rows[i : i + batch_size]
        client.table(table).upsert(batch, on_conflict=on_conflict).execute()
        total += len(batch)
    return total


def sync_all_sessions_to_supabase(*, include_csv_events: bool = True) -> Dict[str, Any]:
    """
    Backfill and reconcile all local SQLite/JSON/CSV sessions into Supabase Postgres.
    Idempotent: safe to run repeatedly on server startup, sync cycles, or `/sync/trigger`.
    """
    if _is_test_sandbox():
        return {"skipped": True, "reason": "test_sandbox"}

    client = _get_client_if_ready()
    if client is None:
        return {"connected": False, "bot_sessions": 0, "mobile_sessions": 0, "ai_sessions": 0, "session_events": 0}

    summary = {"connected": True, "bot_sessions": 0, "mobile_sessions": 0, "ai_sessions": 0, "session_events": 0}

    db = SessionLocal()
    try:
        bot_rows = [
            build_bot_session_payload(
                session_id=r.session_id,
                platform=r.platform,
                chat_id=r.chat_id,
                state=r.state,
                created_at=r.created_at,
                updated_at=r.updated_at,
            )
            for r in db.query(BotSession).all()
            if r.session_id
        ]
        summary["bot_sessions"] = _upsert_batches(client, "bot_sessions", bot_rows, on_conflict="session_id")

        mobile_rows = [
            build_mobile_session_payload(r)
            for r in db.query(MobileSession).all()
            if r.session_id
        ]
        summary["mobile_sessions"] = _upsert_batches(client, "mobile_sessions", mobile_rows, on_conflict="session_id")

        # Sync WhatsappSession rows that are not yet present remotely (match on phone_number + created_at)
        wa_local = db.query(WhatsappSession).all()
        if wa_local:
            existing_wa = set()
            try:
                rem_wa = client.table("whatsapp_sessions").select("phone_number,created_at").execute().data or []
                for rw in rem_wa:
                    existing_wa.add((str(rw.get("phone_number") or ""), _iso_utc(rw.get("created_at"))))
            except Exception:
                pass
            to_insert_wa = []
            for r in wa_local:
                ts_iso = _iso_utc(r.created_at, default_now=True)
                if (str(r.phone_number), ts_iso) not in existing_wa:
                    to_insert_wa.append({
                        "phone_number": str(r.phone_number),
                        "status": str(r.status or "pending"),
                        "created_at": ts_iso,
                    })
            if to_insert_wa:
                client.table("whatsapp_sessions").insert(to_insert_wa).execute()
                summary["whatsapp_sessions"] = len(to_insert_wa)
    except Exception as exc:
        print(f"[SUPABASE SESSION] SQLite session sync error: {exc}")
    finally:
        db.close()

    # Sync local JSON AI sessions (`data/ai_sessions/*.json`)
    data_root = Path(os.getenv("DATA_DIR") or "").resolve() if os.getenv("DATA_DIR") else Path(_DB_BACKEND_DIR) / "data"
    ai_dir = data_root / "ai_sessions"
    if not ai_dir.is_dir():
        ai_dir = Path(_DB_BACKEND_DIR) / "data" / "ai_sessions"
    if ai_dir.is_dir():
        ai_rows: List[Dict[str, Any]] = []
        for fp in sorted(ai_dir.glob("*.json")):
            if fp.name.startswith("."):
                continue
            try:
                snap = json.loads(fp.read_text(encoding="utf-8"))
                if isinstance(snap, dict):
                    ai_rows.append(build_ai_session_payload(fp.stem, snap, updated_at=fp.stat().st_mtime))
            except Exception:
                continue
        if ai_rows:
            try:
                summary["ai_sessions"] = _upsert_batches(client, "ai_sessions", ai_rows, on_conflict="session_id", batch_size=25)
            except Exception as exc:
                print(f"[SUPABASE SESSION] ai_sessions batch error: {exc}")

    # Backfill session_events.csv deduplicated by (ts, session_id, event_type, page, element)
    if include_csv_events:
        csv_path = Path(os.getenv("DATA_DIR") or str(Path(_DB_BACKEND_DIR) / "data" / "database")) / "session_events.csv"
        if csv_path.is_file():
            try:
                existing_keys = set()
                offset = 0
                while True:
                    rem = client.table("session_events").select("ts,session_id,event_type,page,element").range(offset, offset + 999).execute().data or []
                    for ev in rem:
                        existing_keys.add((
                            _iso_utc(ev.get("ts")) or str(ev.get("ts") or ""),
                            str(ev.get("session_id") or ""),
                            str(ev.get("event_type") or ""),
                            str(ev.get("page") or ""),
                            str(ev.get("element") or ""),
                        ))
                    if len(rem) < 1000:
                        break
                    offset += 1000

                new_events: List[Dict[str, Any]] = []
                with open(csv_path, "r", newline="", encoding="utf-8", errors="ignore") as f:
                    for row in csv.DictReader(f):
                        sid = str(row.get("session_id") or "").strip()
                        etype = str(row.get("event_type") or "").strip()
                        if not sid or not etype:
                            continue
                        ts_iso = _iso_utc(row.get("ts"), default_now=True)
                        page = str(row.get("page") or "")
                        element = str(row.get("element") or "")
                        sig = (ts_iso or "", sid, etype, page, element)
                        if sig in existing_keys:
                            continue
                        existing_keys.add(sig)
                        new_events.append({
                            "ts": ts_iso,
                            "session_id": sid,
                            "event_type": etype,
                            "page": page,
                            "element": element,
                            "value": str(row.get("value") or ""),
                            "extra": str(row.get("extra") or ""),
                        })
                for i in range(0, len(new_events), 100):
                    client.table("session_events").insert(new_events[i : i + 100]).execute()
                    summary["session_events"] += len(new_events[i : i + 100])
            except Exception as exc:
                print(f"[SUPABASE SESSION] session_events backfill error: {exc}")

    return summary
