"""
rss/ranking_model.py
====================
RSS (Ranking & Scheduling System) - Custom Queue Ranking & Auto-Call Model.

Implements:
1. Multi-factor dynamic ranking score for waiting patients:
   - Priority tier (EMERGENCY > URGENT > STANDARD)
   - Triage vital severity score
   - Health combo priority boost
   - Wait-time aging (prevents starvation)
   - No-show penalty adjustment
   - Deterministic FIFO tie-breaking

2. Automated 5-call lifecycle with 1.5-minute (90-second) intervals:
   - Rank #1 patient enters NOW_CALLING (Call 1 of 5).
   - Every 90 seconds without arrival, call_attempts increments (2/5 -> 5/5)
     and broadcasts a real-time announcement event.
   - If the patient still does not arrive 90 seconds after Call 5, they are
     marked SKIPPED (No-Show) and Rank #2 is automatically promoted to Rank #1,
     Rank #3 to #2, Rank #4 to #3, and so on.
"""

from __future__ import annotations

import json
import os
import sys
import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

# Ensure rekov backend modules are importable regardless of cwd
_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_ROOT_DIR = os.path.dirname(_THIS_DIR)
_BACKEND_DIR = os.path.join(_ROOT_DIR, "rekov")
for _p in (_ROOT_DIR, _BACKEND_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from app.core.database import SessionLocal, TicketModel  # noqa: E402


@dataclass
class RSSConfig:
    """Configuration constants for the RSS ranking & call scheduler."""

    model_name: str = "RSS (Ranking & Scheduling System)"
    max_calls: int = 5
    call_interval_seconds: int = 90  # 1.5 minutes between calls
    priority_weights: Dict[str, float] = field(
        default_factory=lambda: {
            "EMERGENCY": 1000.0,
            "URGENT": 300.0,
            "STANDARD": 0.0,
        }
    )
    triage_weight: float = 25.0
    wait_aging_per_minute: float = 1.5
    combo_weight: float = 10.0
    no_show_penalty: float = 500.0


class RSSRankingModel:
    """Core RSS ranking and auto-promotion engine."""

    def __init__(self, config: Optional[RSSConfig] = None):
        self.config = config or RSSConfig()
        self._lock = threading.RLock()
        self.last_promotion_event: Optional[str] = None
        self.last_call_event: Optional[Dict[str, Any]] = None
        self._load_state()

    @staticmethod
    def _state_file_path() -> str:
        from app.core import database as db_mod
        abs_dir = os.path.abspath(db_mod.DATA_DIR)
        data_parent = os.path.dirname(abs_dir) if os.path.basename(abs_dir).lower() == "database" else abs_dir
        return os.path.join(data_parent, "rss_state.json")

    def _load_state(self) -> None:
        try:
            fp = self._state_file_path()
            if os.path.isfile(fp):
                with open(fp, "r", encoding="utf-8") as rf:
                    state = json.load(rf)
                if isinstance(state, dict):
                    self.last_promotion_event = state.get("last_promotion_event")
                    self.last_call_event = state.get("last_call_event")
        except Exception:
            pass

    def _save_state(self) -> None:
        try:
            fp = self._state_file_path()
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            tmp_fp = f"{fp}.tmp.{os.getpid()}.{threading.get_ident()}"
            with open(tmp_fp, "w", encoding="utf-8") as wf:
                json.dump(
                    {
                        "last_promotion_event": self.last_promotion_event,
                        "last_call_event": self.last_call_event,
                    },
                    wf,
                    indent=2,
                    ensure_ascii=False,
                )
                wf.flush()
            os.replace(tmp_fp, fp)
        except Exception:
            pass

    @staticmethod
    def _sync_ticket_archives(tickets: List[TicketModel]) -> None:
        try:
            from app.services.queue_service import queue_service
            for tm in tickets:
                if tm is not None:
                    queue_service._sync_archive_snapshot(queue_service._model_to_schema(tm))
        except Exception:
            pass

    def score_ticket(self, ticket: TicketModel, now_utc: Optional[datetime] = None) -> float:
        """Compute deterministic RSS composite priority score for a ticket."""
        now = now_utc or datetime.utcnow()
        pri = str(ticket.priority_level or "STANDARD").upper()
        base_priority = self.config.priority_weights.get(pri, 0.0)
        triage_component = float(ticket.triage_score or 1) * self.config.triage_weight

        try:
            combos = json.loads(ticket.combos_selected or "[]")
            combo_count = len(combos) if isinstance(combos, list) else 0
        except Exception:
            combo_count = 0
        combo_component = combo_count * self.config.combo_weight

        if ticket.created_at:
            waited_minutes = max(0.0, (now - ticket.created_at).total_seconds() / 60.0)
        else:
            waited_minutes = 0.0
        aging_component = waited_minutes * self.config.wait_aging_per_minute

        # First miss steps back 1 slot (#1 -> #2) without dropping below #3/#4; repeat misses incur full penalty.
        effective_repeats = max(0, int(ticket.no_show_count or 0) - 1)
        penalty = effective_repeats * self.config.no_show_penalty

        score = base_priority + triage_component + combo_component + aging_component - penalty
        return round(score, 2)

    @staticmethod
    def _is_stepped_back(ticket: TicketModel) -> bool:
        return (
            ticket.status == "WAITING"
            and int(ticket.no_show_count or 0) == 1
            and str(ticket.promotion_note or "").startswith("Missed ")
        )

    def rank_waiting(
        self,
        waiting_tickets: List[TicketModel],
        start_rank: int = 1,
        now_utc: Optional[datetime] = None,
    ) -> List[Tuple[TicketModel, float, int]]:
        """Rank WAITING tickets, preserving stepped-back #1->#2 slot ahead of #3/#4."""
        now = now_utc or datetime.utcnow()
        scored = [
            (t, self.score_ticket(t, now))
            for t in waiting_tickets
        ]
        scored.sort(
            key=lambda item: (
                0 if self._is_stepped_back(item[0]) else 1,
                -item[1],
                item[0].created_at or now,
                item[0].id or 0,
            )
        )
        return [
            (t, sc, start_rank + idx)
            for idx, (t, sc) in enumerate(scored)
        ]

    def _trigger_whatsapp_async(
        self,
        ticket_model: TicketModel,
        stepped_back_promoted_token: Optional[str] = None,
    ) -> None:
        """Best-effort WhatsApp + Telegram notification when a patient is called or stepped back to #2."""
        try:
            from app.services.queue_service import queue_service
            from app.services.turn_notification_service import notify_patient_turn_async

            schema = queue_service._model_to_schema(ticket_model)
            notify_patient_turn_async(
                schema,
                event_type="now_calling",
                stepped_back_promoted_token=stepped_back_promoted_token,
            )
        except Exception:
            pass

    def _start_call_slot(
        self,
        ticket: TicketModel,
        now_utc: datetime,
        promotion_note: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Put a ticket into NOW_CALLING Rank #1 starting Call 1 of 5."""
        ticket.status = "NOW_CALLING"
        ticket.call_attempts = 1
        ticket.last_called_at = now_utc
        ticket.next_call_at = now_utc + timedelta(seconds=self.config.call_interval_seconds)
        ticket.rss_rank = 1
        ticket.synced = False
        ticket.promotion_note = promotion_note

        ev = {
            "type": "call_started",
            "ticket_id": ticket.ticket_id,
            "token_number": ticket.token_number,
            "patient_name": ticket.patient_name,
            "call_attempt": 1,
            "max_calls": self.config.max_calls,
            "promotion_note": promotion_note,
            "timestamp": now_utc.isoformat(),
        }
        self.last_call_event = ev
        return ev

    def evaluate_cycle(
        self,
        now_utc: Optional[datetime] = None,
        force_miss_ticket_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Evaluate active queue state:
        - Re-score & rank all waiting patients
        - Progress active NOW_CALLING calls every 90s up to 5 attempts
        - If #1 misses 5 calls while #2..#N wait (1 2 3 4), promote #2 -> #1 and swap #1 -> #2 (2 1 3 4)
        - Mark SKIPPED only on repeat miss or when no waiting patient can take #1's place
        - Auto-promote Rank #1 waiting patient to NOW_CALLING when slot is free
        """
        with self._lock:
            now = now_utc or datetime.utcnow()
            db = SessionLocal()
            events: List[Dict[str, Any]] = []
            changed = False
            called_tickets_to_notify: List[Tuple[TicketModel, Optional[str]]] = []

            try:
                all_active = (
                    db.query(TicketModel)
                    .filter(TicketModel.status.in_(["WAITING", "NOW_CALLING", "IN_CONSULTATION"]))
                    .order_by(TicketModel.id.asc())
                    .all()
                )

                in_consultation = [t for t in all_active if t.status == "IN_CONSULTATION"]
                busy_doctors = {(t.doctor_id or t.doctor_name) for t in in_consultation if (t.doctor_id or t.doctor_name)}

                calling_list = [t for t in all_active if t.status == "NOW_CALLING"]
                waiting_list = [t for t in all_active if t.status == "WAITING"]

                # Safety: if multiple NOW_CALLING exist, keep earliest/highest priority and return extras to WAITING
                current: Optional[TicketModel] = None
                if calling_list:
                    calling_list.sort(key=lambda t: (-self.score_ticket(t, now), t.last_called_at or now, t.id))
                    current = calling_list[0]
                    for extra in calling_list[1:]:
                        extra.status = "WAITING"
                        extra.next_call_at = None
                        extra.synced = False
                        waiting_list.append(extra)
                        changed = True

                skipped_ticket: Optional[TicketModel] = None
                stepped_back_ticket: Optional[TicketModel] = None

                # Evaluate current NOW_CALLING patient
                if current is not None:
                    current.rss_rank = 1
                    current_score = self.score_ticket(current, now)
                    if abs((current.rss_score or 0.0) - current_score) > 0.01:
                        current.rss_score = current_score
                        changed = True

                    # Backfill call metadata if ticket became NOW_CALLING outside RSS
                    if not current.call_attempts or current.call_attempts < 1 or current.next_call_at is None:
                        current.call_attempts = max(1, int(current.call_attempts or 1))
                        current.last_called_at = current.last_called_at or now
                        current.next_call_at = current.last_called_at + timedelta(
                            seconds=self.config.call_interval_seconds
                        )
                        current.synced = False
                        changed = True

                    forced_miss = bool(
                        force_miss_ticket_id
                        and force_miss_ticket_id in {current.ticket_id, current.token_number}
                    )
                    timer_elapsed = bool(current.next_call_at and now >= current.next_call_at)

                    if forced_miss or timer_elapsed:
                        attempts = int(current.call_attempts or 1)
                        if not forced_miss and attempts < self.config.max_calls:
                            attempts += 1
                            current.call_attempts = attempts
                            current.last_called_at = now
                            current.next_call_at = now + timedelta(
                                seconds=self.config.call_interval_seconds
                            )
                            current.synced = False
                            changed = True
                            ev = {
                                "type": "recall",
                                "ticket_id": current.ticket_id,
                                "token_number": current.token_number,
                                "patient_name": current.patient_name,
                                "call_attempt": attempts,
                                "max_calls": self.config.max_calls,
                                "timestamp": now.isoformat(),
                            }
                            self.last_call_event = ev
                            events.append(ev)
                            called_tickets_to_notify.append((current, None))
                            print(
                                f"[RSS] RECALL {attempts}/{self.config.max_calls} | "
                                f"{current.token_number} ({current.patient_name})"
                            )
                        else:
                            # Missed 5 calls (or manual No-Show -> Promote #2)
                            current.no_show_count = int(current.no_show_count or 0) + 1
                            current.next_call_at = None
                            current.synced = False

                            eligible_now = [
                                (t, sc, rk)
                                for (t, sc, rk) in self.rank_waiting(waiting_list, start_rank=1, now_utc=now)
                                if (t.doctor_id or t.doctor_name) not in busy_doctors
                            ]
                            if current.no_show_count == 1 and eligible_now:
                                # Swap #1 <-> #2 (1 2 3 4 -> 2 1 3 4): keep #1 in WAITING right behind #2
                                top_token = eligible_now[0][0].token_number
                                top_name = eligible_now[0][0].patient_name or top_token
                                current.status = "WAITING"
                                current.call_attempts = 0
                                current.rss_rank = 2
                                current.promotion_note = (
                                    f"Missed {self.config.max_calls} calls -> stepped to #2 behind {top_name} ({top_token})"
                                )
                                stepped_back_ticket = current
                                waiting_list.append(current)
                                print(
                                    f"[RSS] 5-CALL SWAP -> {top_name} ({top_token}) #1, "
                                    f"{current.patient_name} ({current.token_number}) #2"
                                )
                            else:
                                # Repeat miss or no waiting replacement -> mark SKIPPED
                                current.status = "SKIPPED"
                                current.rss_rank = 0
                                current.promotion_note = (
                                    f"No-show after {self.config.max_calls} calls "
                                    f"({self.config.call_interval_seconds}s interval)"
                                )
                                skipped_ticket = current
                                print(
                                    f"[RSS] NO-SHOW -> SKIPPED | {skipped_ticket.token_number} "
                                    f"({skipped_ticket.patient_name})"
                                )
                            current = None
                            changed = True

                # If NOW_CALLING slot is open, promote top eligible WAITING patient
                if current is None and waiting_list:
                    ranked = self.rank_waiting(waiting_list, start_rank=1, now_utc=now)
                    eligible = [
                        (t, sc, rk)
                        for (t, sc, rk) in ranked
                        if (t.doctor_id or t.doctor_name) not in busy_doctors
                        and (stepped_back_ticket is None or t.ticket_id != stepped_back_ticket.ticket_id)
                    ]
                    if eligible:
                        top_t, top_sc, _ = eligible[0]
                        waiting_list = [w for w in waiting_list if w.ticket_id != top_t.ticket_id]
                        promo_note = None
                        if stepped_back_ticket is not None:
                            promo_note = (
                                f"Promoted #2 -> #1: {top_t.patient_name} ({top_t.token_number}); "
                                f"{stepped_back_ticket.patient_name} ({stepped_back_ticket.token_number}) "
                                f"stepped to #2 after {self.config.max_calls} missed calls"
                            )
                            self.last_promotion_event = promo_note
                            events.append(
                                {
                                    "type": "swapped",
                                    "missed_token": stepped_back_ticket.token_number,
                                    "promoted_token": top_t.token_number,
                                    "promoted_name": top_t.patient_name,
                                    "note": promo_note,
                                    "timestamp": now.isoformat(),
                                }
                            )
                            called_tickets_to_notify.append((stepped_back_ticket, top_t.token_number))
                        elif skipped_ticket is not None:
                            promo_note = (
                                f"Promoted #2 -> #1: {top_t.patient_name} ({top_t.token_number}) "
                                f"after {skipped_ticket.patient_name} ({skipped_ticket.token_number}) marked No-Show"
                            )
                            self.last_promotion_event = promo_note
                            events.append(
                                {
                                    "type": "promoted",
                                    "skipped_token": skipped_ticket.token_number,
                                    "promoted_token": top_t.token_number,
                                    "promoted_name": top_t.patient_name,
                                    "note": promo_note,
                                    "timestamp": now.isoformat(),
                                }
                            )
                        top_t.rss_score = top_sc
                        ev = self._start_call_slot(top_t, now, promotion_note=promo_note)
                        events.append(ev)
                        current = top_t
                        called_tickets_to_notify.append((top_t, None))
                        changed = True
                        print(
                            f"[RSS] NOW CALLING 1/{self.config.max_calls} | "
                            f"{top_t.token_number} ({top_t.patient_name})"
                            + (f" [{promo_note}]" if promo_note else "")
                        )

                # Re-rank all remaining WAITING tickets sequentially (#2, #3, #4... if #1 is calling)
                start_rank = 2 if current is not None else 1
                ranked_remaining = self.rank_waiting(waiting_list, start_rank=start_rank, now_utc=now)
                for ticket, sc, rank_pos in ranked_remaining:
                    if abs((ticket.rss_score or 0.0) - sc) > 0.05 or ticket.rss_rank != rank_pos:
                        ticket.rss_score = sc
                        ticket.rss_rank = rank_pos
                        changed = True

                if changed:
                    db.commit()
                    sync_targets = [
                        t_item
                        for t_item in (current, stepped_back_ticket, skipped_ticket)
                        if t_item is not None
                    ]
                    if sync_targets:
                        self._sync_ticket_archives(sync_targets)
                    self._save_state()
                    for t_notif, swapped_to in called_tickets_to_notify:
                        self._trigger_whatsapp_async(t_notif, stepped_back_promoted_token=swapped_to)

                return {
                    "changed": changed,
                    "events": events,
                    "waiting_count": len(ranked_remaining),
                    "now_calling_token": current.token_number if current else None,
                    "stepped_back_token": stepped_back_ticket.token_number if stepped_back_ticket else None,
                    "skipped_token": skipped_ticket.token_number if skipped_ticket else None,
                }
            except Exception as exc:
                db.rollback()
                print(f"[RSS] Cycle error: {exc}")
                return {"changed": False, "events": [], "error": str(exc)}
            finally:
                db.close()

    def mark_arrived(self, ticket_id: str) -> Optional[TicketModel]:
        """Confirm patient arrival -> move to IN_CONSULTATION and stop call timer."""
        with self._lock:
            now = datetime.utcnow()
            db = SessionLocal()
            try:
                t = (
                    db.query(TicketModel)
                    .filter((TicketModel.ticket_id == ticket_id) | (TicketModel.token_number == ticket_id))
                    .first()
                )
                if not t:
                    return None
                t.status = "IN_CONSULTATION"
                t.next_call_at = None
                t.rss_rank = 0
                t.promotion_note = f"Arrived at Call {t.call_attempts or 1}/{self.config.max_calls}"
                t.synced = False
                db.add(t)
                db.commit()
                db.refresh(t)
                self.last_promotion_event = f"{t.token_number} ({t.patient_name}) arrived for consultation"
                self._sync_ticket_archives([t])
                self._save_state()
                return t
            finally:
                db.close()

    def recall_now(self, ticket_id: str) -> Dict[str, Any]:
        """Trigger an immediate next call attempt for the active NOW_CALLING patient."""
        with self._lock:
            now = datetime.utcnow()
            db = SessionLocal()
            try:
                t = (
                    db.query(TicketModel)
                    .filter((TicketModel.ticket_id == ticket_id) | (TicketModel.token_number == ticket_id))
                    .first()
                )
                if not t:
                    return {"status": "error", "detail": "Ticket not found"}
                if t.status != "NOW_CALLING":
                    return {"status": "error", "detail": "Ticket is not currently NOW_CALLING"}

                attempts = int(t.call_attempts or 1)
                if attempts < self.config.max_calls:
                    t.call_attempts = attempts + 1
                    t.last_called_at = now
                    t.next_call_at = now + timedelta(seconds=self.config.call_interval_seconds)
                    t.synced = False
                    db.add(t)
                    db.commit()
                    db.refresh(t)
                    self.last_call_event = {
                        "type": "recall",
                        "ticket_id": t.ticket_id,
                        "token_number": t.token_number,
                        "patient_name": t.patient_name,
                        "call_attempt": t.call_attempts,
                        "max_calls": self.config.max_calls,
                        "timestamp": now.isoformat(),
                    }
                    self._sync_ticket_archives([t])
                    self._save_state()
                    self._trigger_whatsapp_async(t)
                    return {
                        "status": "recalled",
                        "ticket_id": t.ticket_id,
                        "token_number": t.token_number,
                        "call_attempt": t.call_attempts,
                        "max_calls": self.config.max_calls,
                    }

                # Already at 5/5 -> skip & promote next immediately
                db.close()
                return self.skip_and_promote(ticket_id)
            finally:
                try:
                    db.close()
                except Exception:
                    pass

    def skip_and_promote(self, ticket_id: str) -> Dict[str, Any]:
        """Swap missed #1 caller behind promoted #2 (or mark SKIPPED if repeat/empty)."""
        with self._lock:
            now = datetime.utcnow()
            db = SessionLocal()
            target_status: Optional[str] = None
            target_token: Optional[str] = None
            try:
                t = (
                    db.query(TicketModel)
                    .filter((TicketModel.ticket_id == ticket_id) | (TicketModel.token_number == ticket_id))
                    .first()
                )
                if not t:
                    return {"status": "error", "detail": "Ticket not found"}
                target_status = t.status
                target_token = t.token_number
                if t.status != "NOW_CALLING":
                    t.status = "SKIPPED"
                    t.no_show_count = int(t.no_show_count or 0) + 1
                    t.next_call_at = None
                    t.rss_rank = 0
                    t.promotion_note = f"Marked No-Show at Call {t.call_attempts or 1}/{self.config.max_calls}"
                    t.synced = False
                    db.add(t)
                    db.commit()
                    db.refresh(t)
                    self._sync_ticket_archives([t])
            finally:
                db.close()

            if target_status == "NOW_CALLING":
                cycle = self.evaluate_cycle(now_utc=now, force_miss_ticket_id=ticket_id)
            else:
                cycle = self.evaluate_cycle(now_utc=now)

            if not self.last_promotion_event:
                self.last_promotion_event = f"{target_token} updated — next ranked patient promoted to #1"
            self._save_state()
            return {
                "status": "swapped" if cycle.get("stepped_back_token") else "promoted",
                "skipped_token": cycle.get("skipped_token"),
                "stepped_back_token": cycle.get("stepped_back_token"),
                "promoted_to_now_calling": cycle.get("now_calling_token"),
                "note": self.last_promotion_event,
            }


rss_model = RSSRankingModel()
