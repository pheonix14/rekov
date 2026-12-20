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
import hashlib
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
    sb_table,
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
        sb_table(client, "bot_sessions").upsert(payload, on_conflict="session_id").execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] rekov_bot_sessions upsert failed: {exc}")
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
        sb_table(client, "mobile_sessions").upsert(payload, on_conflict="session_id").execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] rekov_mobile_sessions upsert failed: {exc}")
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
        sb_table(client, "whatsapp_sessions").insert({
            "phone_number": str(phone_number),
            "status": str(status or "pending"),
            "created_at": _iso_utc(created_at, default_now=True),
        }).execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] rekov_whatsapp_sessions insert failed: {exc}")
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
        sb_table(client, "ai_sessions").upsert(payload, on_conflict="session_id").execute()
        return True
    except Exception as exc:
        print(f"[SUPABASE SESSION] rekov_ai_sessions upsert failed ({session_id}): {exc}")
        return False


def sync_ai_session_async(session_id: str, snapshot: Dict[str, Any]) -> None:
    snapshot_copy = json.loads(json.dumps(snapshot, ensure_ascii=False))
    _spawn_bg(sync_ai_session_snapshot, session_id, snapshot_copy)


_SESSION_SYNC_LOCK = threading.Lock()
_SESSION_WATERMARK_HEADERS = ["source_key", "digest", "updated_at"]


def _sync_data_dir() -> Path:
    return Path(os.getenv("DATA_DIR") or str(Path(_DB_BACKEND_DIR) / "data" / "database"))


def _file_md5(path: Path) -> str:
    if not path.is_file():
        return ""
    h = hashlib.md5()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _load_sync_watermarks() -> Dict[str, str]:
    wm_path = _sync_data_dir() / "supabase_sync_watermarks.csv"
    if not wm_path.is_file():
        return {}
    try:
        from app.services.csv_backup_service import read_csv_rows

        _, rows = read_csv_rows(wm_path)
        return {
            str(r.get("source_key") or "").strip(): str(r.get("digest") or "").strip()
            for r in rows
            if str(r.get("source_key") or "").strip()
        }
    except Exception:
        return {}


def _save_sync_watermarks(watermarks: Dict[str, str]) -> None:
    wm_path = _sync_data_dir() / "supabase_sync_watermarks.csv"
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    try:
        from app.services.csv_backup_service import write_csv_rows

        rows = [
            {"source_key": k, "digest": v, "updated_at": now_iso}
            for k, v in sorted(watermarks.items())
            if k and v
        ]
        write_csv_rows(wm_path, _SESSION_WATERMARK_HEADERS, rows)
    except Exception as exc:
        print(f"[SUPABASE SESSION] watermark write note: {exc}")


def _upsert_batches(client: Any, table: str, rows: List[Dict[str, Any]], *, on_conflict: str, batch_size: int = 50) -> int:
    if not rows:
        return 0
    total = 0
    for i in range(0, len(rows), batch_size):
        batch = rows[i : i + batch_size]
        sb_table(client, table).upsert(batch, on_conflict=on_conflict).execute()
        total += len(batch)
    return total


def sync_all_sessions_to_supabase(*, include_csv_events: bool = True, force: bool = False) -> Dict[str, Any]:
    """
    Backfill and reconcile all local CSV sessions into Supabase Postgres.
    Uses MD5 watermarks (`supabase_sync_watermarks.csv`) + lightweight ID checks so
    unchanged tables complete in <1s while modified records still push & pull reliably.
    """
    if _is_test_sandbox():
        return {"skipped": True, "reason": "test_sandbox"}

    client = _get_client_if_ready()
    if client is None:
        return {"connected": False, "bot_sessions": 0, "mobile_sessions": 0, "ai_sessions": 0, "session_events": 0}

    with _SESSION_SYNC_LOCK:
        data_root = _sync_data_dir()
        watermarks = _load_sync_watermarks()
        wm_dirty = False
        summary: Dict[str, Any] = {
            "connected": True,
            "bot_sessions": 0,
            "mobile_sessions": 0,
            "ai_sessions": 0,
            "session_events": 0,
        }

        bot_csv = data_root / "bot_sessions.csv"
        mob_csv = data_root / "mobile_sessions.csv"
        wa_csv = data_root / "whatsapp_sessions.csv"

        bot_digest = _file_md5(bot_csv)
        mob_digest = _file_md5(mob_csv)
        wa_digest = _file_md5(wa_csv)

        db = SessionLocal()
        try:
            if force or (bot_digest and bot_digest != watermarks.get("bot_sessions")):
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
                watermarks["bot_sessions"] = bot_digest
                wm_dirty = True

            if force or (mob_digest and mob_digest != watermarks.get("mobile_sessions")):
                mobile_rows = [
                    build_mobile_session_payload(r)
                    for r in db.query(MobileSession).all()
                    if r.session_id
                ]
                summary["mobile_sessions"] = _upsert_batches(client, "mobile_sessions", mobile_rows, on_conflict="session_id")
                watermarks["mobile_sessions"] = mob_digest
                wm_dirty = True

            # Sync WhatsappSession rows that are not yet present remotely (only when changed)
            if force or (wa_digest and wa_digest != watermarks.get("whatsapp_sessions")):
                wa_local = db.query(WhatsappSession).all()
                if wa_local:
                    existing_wa = set()
                    try:
                        rem_wa = sb_table(client, "whatsapp_sessions").select("phone_number,created_at").execute().data or []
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
                        sb_table(client, "whatsapp_sessions").insert(to_insert_wa).execute()
                        summary["whatsapp_sessions"] = len(to_insert_wa)
                watermarks["whatsapp_sessions"] = wa_digest
                wm_dirty = True

            # Lightweight remote->local pull: fetch session_ids only, download full rows only for missing IDs
            try:
                from app.core.csv_store import _parse_dt

                rem_bot_ids = [
                    str(rb.get("session_id") or "").strip()
                    for rb in (sb_table(client, "bot_sessions").select("session_id").limit(500).execute().data or [])
                    if str(rb.get("session_id") or "").strip()
                ]
                local_bot_sids = {r.session_id for r in db.query(BotSession).all() if r.session_id}
                missing_bot_sids = [sid for sid in rem_bot_ids if sid not in local_bot_sids]
                pulled_bots = 0
                if missing_bot_sids:
                    rem_bots = sb_table(client, "bot_sessions").select("*").in_("session_id", missing_bot_sids[:100]).execute().data or []
                    for rb in rem_bots:
                        bsid = str(rb.get("session_id") or "").strip()
                        if bsid and bsid not in local_bot_sids:
                            db.add(
                                BotSession(
                                    session_id=bsid,
                                    platform=str(rb.get("platform") or ""),
                                    chat_id=str(rb.get("chat_id") or ""),
                                    state=json.dumps(rb.get("state") or {}, ensure_ascii=False)
                                    if isinstance(rb.get("state"), dict)
                                    else str(rb.get("state") or "{}"),
                                    created_at=_parse_dt(rb.get("created_at")),
                                    updated_at=_parse_dt(rb.get("updated_at")),
                                )
                            )
                            local_bot_sids.add(bsid)
                            pulled_bots += 1

                rem_mob_ids = [
                    str(rm.get("session_id") or "").strip()
                    for rm in (sb_table(client, "mobile_sessions").select("session_id").limit(500).execute().data or [])
                    if str(rm.get("session_id") or "").strip()
                ]
                local_mob_sids = {r.session_id for r in db.query(MobileSession).all() if r.session_id}
                missing_mob_sids = [sid for sid in rem_mob_ids if sid not in local_mob_sids]
                pulled_mob = 0
                if missing_mob_sids:
                    rem_mob = sb_table(client, "mobile_sessions").select("*").in_("session_id", missing_mob_sids[:100]).execute().data or []
                    for rm in rem_mob:
                        msid = str(rm.get("session_id") or "").strip()
                        if msid and msid not in local_mob_sids:
                            docs_val = rm.get("documents") or []
                            db.add(
                                MobileSession(
                                    session_id=msid,
                                    status=str(rm.get("status") or "PENDING"),
                                    patient_name=rm.get("patient_name"),
                                    patient_phone=rm.get("patient_phone"),
                                    patient_dob=rm.get("patient_dob"),
                                    department_id=rm.get("department_id"),
                                    chief_complaint=rm.get("chief_complaint"),
                                    documents=docs_val if isinstance(docs_val, str) else json.dumps(docs_val),
                                    created_at=_parse_dt(rm.get("created_at")),
                                    expires_at=_parse_dt(rm.get("expires_at")),
                                )
                            )
                            local_mob_sids.add(msid)
                            pulled_mob += 1
                if pulled_bots or pulled_mob:
                    db.commit()
                    if pulled_bots:
                        watermarks["bot_sessions"] = _file_md5(bot_csv)
                        summary["pulled_bot_sessions"] = pulled_bots
                    if pulled_mob:
                        watermarks["mobile_sessions"] = _file_md5(mob_csv)
                        summary["pulled_mobile_sessions"] = pulled_mob
                    wm_dirty = True
            except Exception as pull_exc:
                print(f"[SUPABASE SESSION] Remote session pull note: {pull_exc}")
        except Exception as exc:
            print(f"[SUPABASE SESSION] CSV session sync error: {exc}")
        finally:
            db.close()

        # Sync AI sessions from consolidated CSV store only when digest changes
        ai_csv_candidates = [
            data_root / "ai_sessions.csv",
            Path(_DB_BACKEND_DIR) / "data" / "ai_sessions" / "ai_sessions.csv",
        ]
        ai_dir = Path(_DB_BACKEND_DIR) / "data" / "ai_sessions"
        ai_digest_parts = [f"{acp.name}:{_file_md5(acp)}" for acp in ai_csv_candidates if acp.is_file()]
        if ai_dir.is_dir():
            for fp in sorted(ai_dir.glob("*.json")):
                if not fp.name.startswith("."):
                    ai_digest_parts.append(f"{fp.name}:{int(fp.stat().st_mtime)}:{fp.stat().st_size}")
        ai_digest = hashlib.md5("|".join(ai_digest_parts).encode("utf-8")).hexdigest() if ai_digest_parts else ""

        if ai_digest and (force or ai_digest != watermarks.get("ai_sessions")):
            from app.services.csv_backup_service import read_csv_rows

            ai_by_sid: Dict[str, Dict[str, Any]] = {}
            for acp in ai_csv_candidates:
                if acp.is_file():
                    _, arows = read_csv_rows(acp)
                    for row in arows:
                        sid = str(row.get("session_id") or "").strip()
                        if not sid or sid in ai_by_sid:
                            continue
                        try:
                            snap = json.loads(row.get("state_json") or "{}")
                            if isinstance(snap, dict):
                                ai_by_sid[sid] = build_ai_session_payload(sid, snap, updated_at=row.get("updated_at"))
                        except Exception:
                            continue

            if ai_dir.is_dir():
                for fp in sorted(ai_dir.glob("*.json")):
                    if fp.name.startswith(".") or fp.stem in ai_by_sid:
                        continue
                    try:
                        snap = json.loads(fp.read_text(encoding="utf-8"))
                        if isinstance(snap, dict):
                            ai_by_sid[fp.stem] = build_ai_session_payload(fp.stem, snap, updated_at=fp.stat().st_mtime)
                    except Exception:
                        continue

            if ai_by_sid:
                try:
                    summary["ai_sessions"] = _upsert_batches(client, "ai_sessions", list(ai_by_sid.values()), on_conflict="session_id", batch_size=25)
                    watermarks["ai_sessions"] = ai_digest
                    wm_dirty = True
                except Exception as exc:
                    print(f"[SUPABASE SESSION] ai_sessions batch error: {exc}")

        # Backfill session_events.csv only when digest changes
        if include_csv_events:
            csv_path = data_root / "session_events.csv"
            ev_digest = _file_md5(csv_path)
            if csv_path.is_file() and (force or ev_digest != watermarks.get("session_events")):
                try:
                    existing_keys = set()
                    offset = 0
                    while True:
                        rem = sb_table(client, "session_events").select("ts,session_id,event_type,page,element").range(offset, offset + 999).execute().data or []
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
                        sb_table(client, "session_events").insert(new_events[i : i + 100]).execute()
                        summary["session_events"] += len(new_events[i : i + 100])
                    watermarks["session_events"] = ev_digest
                    wm_dirty = True
                except Exception as exc:
                    print(f"[SUPABASE SESSION] session_events backfill error: {exc}")

        if wm_dirty:
            _save_sync_watermarks(watermarks)

        return summary
