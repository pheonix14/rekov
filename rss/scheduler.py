"""
rss/scheduler.py
================
Real-time RSS daemon & Server-Sent Events (SSE) broadcaster.

- Runs a background daemon ticking every 1 second to evaluate the RSS ranking model
  (5 calls x 1.5-minute / 90s interval, auto-skip & #2 -> #1 promotion).
- Pushes instant real-time updates to connected `/api/v1/queue/stream` SSE clients
  whenever a ticket is created, recalled, promoted, marked present, or updated.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

from .ranking_model import rss_model


class RSSBroadcaster:
    """Thread-safe pub/sub hub bridging sync RSS updates to async SSE streams."""

    def __init__(self):
        self._lock = threading.Lock()
        self._subscribers: List[Tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []

    def subscribe(self) -> Tuple[asyncio.AbstractEventLoop, asyncio.Queue]:
        loop = asyncio.get_running_loop()
        q: asyncio.Queue = asyncio.Queue(maxsize=32)
        with self._lock:
            self._subscribers.append((loop, q))
        return loop, q

    def unsubscribe(self, entry: Tuple[asyncio.AbstractEventLoop, asyncio.Queue]) -> None:
        with self._lock:
            self._subscribers = [s for s in self._subscribers if s is not entry]

    def broadcast(self, event_type: str = "board_update", meta: Optional[Dict[str, Any]] = None) -> None:
        payload = json.dumps({"event": event_type, "meta": meta or {}, "ts": time.time()})
        with self._lock:
            subs = list(self._subscribers)

        stale = []
        for entry in subs:
            loop, q = entry
            try:
                if loop.is_closed():
                    stale.append(entry)
                    continue

                def _push(target_q=q, data=payload):
                    if target_q.full():
                        try:
                            target_q.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    try:
                        target_q.put_nowait(data)
                    except asyncio.QueueFull:
                        pass

                loop.call_soon_threadsafe(_push)
            except Exception:
                stale.append(entry)

        if stale:
            with self._lock:
                self._subscribers = [s for s in self._subscribers if s not in stale]


rss_broadcaster = RSSBroadcaster()


class RSSScheduler:
    """Background 1-second evaluator loop for RSS call cycles & promotions."""

    def __init__(self, tick_seconds: float = 1.0):
        self.tick_seconds = tick_seconds
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self._started = False
        self._start_lock = threading.Lock()

    def notify_change(self, reason: str = "queue_changed", evaluate: bool = True) -> Dict[str, Any]:
        """Run an immediate RSS pass (optional) and wake all real-time SSE listeners."""
        result: Dict[str, Any] = {}
        if evaluate:
            result = rss_model.evaluate_cycle()
        rss_broadcaster.broadcast(
            event_type="board_update",
            meta={"reason": reason, "events": result.get("events", [])},
        )
        return result

    def _run_loop(self) -> None:
        print(
            f"[RSS] Real-time scheduler active "
            f"(max_calls={rss_model.config.max_calls}, "
            f"gap={rss_model.config.call_interval_seconds}s / 1.5m)"
        )
        while not self._stop_event.is_set():
            try:
                res = rss_model.evaluate_cycle()
                if res.get("changed"):
                    rss_broadcaster.broadcast(
                        event_type="board_update",
                        meta={
                            "reason": "rss_cycle",
                            "events": res.get("events", []),
                            "now_calling_token": res.get("now_calling_token"),
                        },
                    )
            except Exception as exc:
                print(f"[RSS] Loop error: {exc}")
            self._stop_event.wait(self.tick_seconds)

    def start(self) -> None:
        with self._start_lock:
            if self._started and self._thread and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._run_loop,
                name="RSS-Queue-Scheduler",
                daemon=True,
            )
            self._thread.start()
            self._started = True

    def stop(self) -> None:
        self._stop_event.set()
        self._started = False


rss_scheduler = RSSScheduler(tick_seconds=1.0)


def start_rss_scheduler() -> None:
    """Convenience starter invoked during server startup."""
    rss_scheduler.start()
