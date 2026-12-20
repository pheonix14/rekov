"""
awake/keeper.py
================
REKOV Awake System — keep-alive engine.

Responsibilities:
  1. Ping Supabase REST API every INTERVAL seconds so the project
     never enters "paused" state (free plan auto-pauses after 1 week idle).

  2. Ping the Render backend URL every INTERVAL seconds so the dyno
     never spins down (free plan sleeps after 15 min of inactivity).

Both run in background daemon threads — zero impact on the main process.
The stats.AwakeStats object is updated on every ping for live reporting.

Usage (embedded in backend startup):
    from awake.keeper import AwakeKeeper
    keeper = AwakeKeeper(
        supabase_url="https://xxx.supabase.co",
        supabase_key="eyJ...",
        render_url="https://your-app.onrender.com",
    )
    keeper.start()

Usage (standalone):
    python awake/keeper.py
"""

import os
import sys
import time
import json
import threading
import urllib.request
import urllib.error
import urllib.parse
from pathlib import Path
from typing import Any, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent

# ── Shared stats ──────────────────────────────────────────────────────────────
from awake.stats import get_shared_stats
_stats = get_shared_stats()

# ── Defaults ──────────────────────────────────────────────────────────────────
DEFAULT_INTERVAL_S  = 300        # 5 minutes (Render sleeps after 15m / 900s)
MIN_INTERVAL_S      = 30
MAX_INTERVAL_S      = 840        # 14 minutes max so pings beat Render's 15m cutoff
DEFAULT_RENDER_URL  = "https://rekov-6klc.onrender.com"
DEFAULT_BACKUP_URL  = "https://rekov-1yeg.onrender.com"
SUPABASE_PING_TABLE = "rekov_departments"   # lightweight REKOV table for keep-alive pings
CONFIG_PATHS = [
    ROOT_DIR / "config.json",
    ROOT_DIR / "base" / "config.json",
    ROOT_DIR / "rekov" / "config.json",
]


# ═══════════════════════════════════════════════════════════════════════════════
#  Config loader
# ═══════════════════════════════════════════════════════════════════════════════

def _load_config() -> dict:
    for p in CONFIG_PATHS:
        if p.exists():
            try:
                with open(p, encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                pass
    return {}


def _validate_http_url(raw: Any) -> str:
    """Allow only valid http(s) URLs with a non-empty hostname; reject file/javascript/malformed URLs."""
    text = str(raw or "").strip().rstrip("/")
    if not text:
        return ""
    try:
        parsed = urllib.parse.urlparse(text)
    except Exception:
        return ""
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return ""
    return text


def _clamp_interval_s(raw: Any, default: int = DEFAULT_INTERVAL_S) -> int:
    try:
        val = int(raw)
    except (TypeError, ValueError):
        val = default
    return max(MIN_INTERVAL_S, min(MAX_INTERVAL_S, val))


def _resolve_supabase(cfg: dict) -> tuple[str, str]:
    """Return (url, anon_key) from config or env."""
    sb  = cfg.get("supabase", {}) if isinstance(cfg.get("supabase"), dict) else {}
    raw_url = sb.get("url") or cfg.get("SUPABASE_URL") or os.environ.get("SUPABASE_URL", "")
    url = _validate_http_url(raw_url)
    key = str(sb.get("key") or cfg.get("SUPABASE_KEY") or os.environ.get("SUPABASE_KEY", "") or "").strip()
    return url, key


def _resolve_render(cfg: dict) -> str:
    """Return the active Render app URL, prioritizing RENDER_EXTERNAL_URL inside Render containers."""
    in_render = bool(os.environ.get("RENDER") or os.environ.get("RENDER_SERVICE_ID"))
    candidates = (
        [
            os.environ.get("RENDER_EXTERNAL_URL", ""),
            os.environ.get("RENDER_URL", ""),
            os.environ.get("BACKEND_URL", ""),
            cfg.get("render_url"),
            cfg.get("RENDER_URL"),
        ]
        if in_render
        else [
            cfg.get("render_url"),
            cfg.get("RENDER_URL"),
            os.environ.get("RENDER_URL", ""),
            os.environ.get("RENDER_EXTERNAL_URL", ""),
            os.environ.get("BACKEND_URL", ""),
        ]
    )
    for cand in candidates:
        valid = _validate_http_url(cand)
        if valid:
            return valid
    return DEFAULT_RENDER_URL


def _resolve_backup_render(cfg: dict) -> str:
    """Return the validated backup Render URL used in 2-minute bot wake notices."""
    for cand in (
        os.environ.get("REKOV_BACKUP_WAKE_URL", ""),
        os.environ.get("RENDER_BACKUP_URL", ""),
        cfg.get("backup_render_url"),
        cfg.get("REKOV_BACKUP_WAKE_URL"),
    ):
        valid = _validate_http_url(cand)
        if valid:
            return valid
    return DEFAULT_BACKUP_URL


def _resolve_remote_llm_url(cfg: dict) -> str:
    """Return optional external Remote LLM URL (e.g. Free 16GB HF Space) to keep warm alongside Render."""
    for cand in (
        os.environ.get("REMOTE_LLM_URL", ""),
        os.environ.get("REKOV_REMOTE_LLM_URL", ""),
        cfg.get("REMOTE_LLM_URL"),
        cfg.get("remote_llm_url"),
    ):
        valid = _validate_http_url(cand)
        if valid:
            return valid
    return ""


# ═══════════════════════════════════════════════════════════════════════════════
#  Ping functions
# ═══════════════════════════════════════════════════════════════════════════════

def _ping_supabase(url: str, key: str) -> tuple[bool, int, str]:
    """
    Send a lightweight GET to the Supabase REST health endpoint.
    Returns (ok, latency_ms, message).
    """
    if not url or not key:
        return False, 0, "Supabase URL or key not configured"

    # Probe Supabase REST root first, then public rekov_departments table endpoint for sb_publishable_* keys
    for ping_url, ok_codes in (
        (f"{url}/rest/v1/", (200, 204, 406)),
        (f"{url}/rest/v1/{SUPABASE_PING_TABLE}?select=id&limit=1", (200, 204)),
    ):
        try:
            req = urllib.request.Request(
                ping_url,
                headers={
                    "apikey":        key,
                    "Authorization": f"Bearer {key}",
                    "User-Agent":    "REKOV-Awake/1.0",
                },
            )
            t0 = time.time()
            with urllib.request.urlopen(req, timeout=10) as r:
                ms = int((time.time() - t0) * 1000)
                return True, ms, f"HTTP {r.status}  {ms}ms"
        except urllib.error.HTTPError as e:
            if e.code in ok_codes:
                return True, 0, f"HTTP {e.code} (alive)"
            if ping_url.endswith("/rest/v1/") and e.code == 401:
                continue
            if ping_url.endswith("limit=1") and e.code == 404:
                return True, 0, "REST alive (schema tables pending SQL setup)"
            return False, 0, f"HTTP {e.code}"
        except Exception as ex:
            return False, 0, str(ex)
    return False, 0, "REST probe failed"


def _ping_render(render_url: str) -> tuple[bool, int, str]:
    """
    GET the Render app /health and /api/v1/health JSON endpoints to prevent dyno sleep.
    Rejects 404 or HTML fallback pages so a broken router state is never misreported as healthy.
    Returns (ok, latency_ms, message).
    """
    base_url = _validate_http_url(render_url)
    if not base_url:
        return False, 0, "Render URL not configured or invalid"

    for path in ["/health", "/api/v1/health"]:
        try:
            req = urllib.request.Request(
                f"{base_url}{path}",
                headers={"User-Agent": "REKOV-Awake/21.8", "Accept": "application/json"},
            )
            t0 = time.time()
            with urllib.request.urlopen(req, timeout=15) as r:
                ms = int((time.time() - t0) * 1000)
                raw = r.read(4096)
                if isinstance(raw, bytes):
                    raw_str = raw.decode("utf-8", errors="ignore")
                else:
                    raw_str = str(raw)
                if r.status != 200:
                    continue
                try:
                    body = json.loads(raw_str)
                except Exception:
                    continue
                if isinstance(body, dict) and body.get("status") in ("online", "ok"):
                    return True, ms, f"HTTP {r.status} {path}  {ms}ms"
        except Exception:
            continue
    return False, 0, "Health endpoints unreachable or returned non-JSON"


# ═══════════════════════════════════════════════════════════════════════════════
#  AwakeKeeper
# ═══════════════════════════════════════════════════════════════════════════════

class AwakeKeeper:
    """
    Background keep-alive engine for REKOV.

    Sends periodic pings to:
      - Supabase REST API  (prevents free-tier project pause)
      - Render backend URL (prevents dyno sleep)

    All results are recorded in the shared AwakeStats instance.
    Threads are daemon threads — they stop automatically when the main process exits.
    """

    def __init__(
        self,
        supabase_url: str  = "",
        supabase_key: str  = "",
        render_url: str    = "",
        backup_url: str    = "",
        interval_s: Optional[int] = None,
        verbose: bool      = False,
        log_fn             = None,
    ):
        cfg = _load_config()
        resolved_sb_url, resolved_sb_key = _resolve_supabase(cfg)

        self.supabase_url = _validate_http_url(supabase_url) or resolved_sb_url
        self.supabase_key = supabase_key or resolved_sb_key
        self.render_url   = _validate_http_url(render_url) or _resolve_render(cfg)
        self.backup_url   = _validate_http_url(backup_url) or _resolve_backup_render(cfg)
        raw_interval      = interval_s if interval_s is not None else os.environ.get("AWAKE_INTERVAL_S", DEFAULT_INTERVAL_S)
        self.interval_s   = _clamp_interval_s(raw_interval)
        self.verbose      = verbose
        self._log         = log_fn or self._default_log
        self._stop_event  = threading.Event()
        self._threads: list[threading.Thread] = []
        _stats.set_runtime_meta(
            interval_s=self.interval_s,
            render_url=self.render_url,
            backup_url=self.backup_url,
        )

    def _default_log(self, msg: str):
        ts = time.strftime("%H:%M:%S")
        print(f"  [{ts}] [AWAKE] {msg}", flush=True)

    # ── Ping loops ────────────────────────────────────────────────────────────

    def _supabase_loop(self):
        while not self._stop_event.is_set():
            ok, ms, msg = _ping_supabase(self.supabase_url, self.supabase_key)
            if ok:
                _stats.record_supabase_ok(ms)
                if self.verbose:
                    self._log(f"Supabase  OK  {msg}")
            else:
                _stats.record_supabase_err(msg)
                if self.verbose:
                    self._log(f"Supabase  FAIL  {msg}")
            self._stop_event.wait(self.interval_s)

    def _render_loop(self):
        while not self._stop_event.is_set():
            ok, ms, msg = _ping_render(self.render_url)
            if ok:
                _stats.record_render_ok(ms)
                if self.verbose:
                    self._log(f"Render    OK  {msg}")
            else:
                _stats.record_render_err(msg)
                if self.verbose:
                    self._log(f"Render    FAIL  {msg}")
            remote_llm = _resolve_remote_llm_url(_load_config())
            if remote_llm:
                _ping_render(remote_llm)
            self._stop_event.wait(self.interval_s)

    # ── Control ───────────────────────────────────────────────────────────────

    def start(self):
        """Start both ping loops in background daemon threads."""
        if self.is_running():
            return
        self._threads = []
        self._stop_event.clear()
        for name, target in [
            ("awake-supabase", self._supabase_loop),
            ("awake-render",   self._render_loop),
        ]:
            t = threading.Thread(target=target, name=name, daemon=True)
            t.start()
            self._threads.append(t)
        _stats.set_runtime_meta(
            running=True,
            interval_s=self.interval_s,
            render_url=self.render_url,
            backup_url=self.backup_url,
        )
        if self.verbose:
            self._log(f"Started — interval={self.interval_s}s  "
                      f"supabase={'OK' if self.supabase_url else 'NO URL'}  "
                      f"render={self.render_url or 'NO URL'}")

    def stop(self):
        """Signal both threads to stop and wait for them."""
        self._stop_event.set()
        for t in self._threads:
            t.join(timeout=5)
        self._threads.clear()
        _stats.set_runtime_meta(running=False)

    def is_running(self) -> bool:
        return any(t.is_alive() for t in self._threads)


# ═══════════════════════════════════════════════════════════════════════════════
#  Standalone mode  (python awake/keeper.py)
# ═══════════════════════════════════════════════════════════════════════════════

if __name__ == "__main__":
    print("  REKOV Awake System — standalone mode")
    print("  Pinging every 5 minutes. Ctrl+C to stop.")
    print()

    keeper = AwakeKeeper(verbose=True)
    keeper.start()

    try:
        while True:
            time.sleep(60)
            s = _stats.snapshot()
            print(
                f"  Uptime {s['uptime_human']} | "
                f"Supabase {s['supabase']['success']}/{s['supabase']['total']} | "
                f"Render {s['render']['success']}/{s['render']['total']} | "
                f"Total packets {s['total_packets']}"
            )
    except KeyboardInterrupt:
        print("\n  Stopped.")
        keeper.stop()
