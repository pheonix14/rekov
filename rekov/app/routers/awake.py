"""
rekov/app/routers/awake.py
===========================
REKOV Awake System — FastAPI router.

Exposes:
  GET  /api/v1/awake/stats     — live stats JSON (used by frontend /awake page)
  GET  /api/v1/awake/ping      — manual trigger (fires one ping cycle immediately)
  GET  /api/v1/awake/health    — simple alive check for the awake system itself

The AwakeKeeper is started during backend lifespan (wired in rekov/main.py).
"""

import sys
import time
from pathlib import Path
from fastapi import APIRouter

ROOT_DIR = Path(__file__).resolve().parent.parent.parent.parent
sys.path.insert(0, str(ROOT_DIR))

try:
    from awake.stats import get_stats
    from awake.keeper import (
        _load_config,
        _ping_render,
        _ping_supabase,
        _resolve_backup_render,
        _resolve_render,
        _resolve_supabase,
    )
    _AWAKE_OK = True
except ImportError:
    _AWAKE_OK = False
    def get_stats(): return {"error": "awake package not found"}

router = APIRouter(prefix="/awake", tags=["Awake System"])


@router.get("/stats")
def awake_stats():
    """
    Return live keep-alive stats for the frontend /awake page.
    Includes: uptime, running flag, interval_s, render_url, backup_url, and ping counts.
    """
    snap = get_stats()
    if _AWAKE_OK and isinstance(snap, dict):
        if not snap.get("running"):
            cfg = _load_config()
            snap["render_url"] = _resolve_render(cfg)
            snap["backup_url"] = _resolve_backup_render(cfg)
    return snap


@router.get("/ping")
def awake_manual_ping(check_backup: bool = False):
    """
    Manually trigger one ping cycle to both Supabase and Render (/health).
    Pass `?check_backup=true` to also wake/probe the backup Render URL.
    """
    if not _AWAKE_OK:
        return {"error": "awake package not available"}

    cfg = _load_config()
    sb_url, sb_key = _resolve_supabase(cfg)
    rd_url         = _resolve_render(cfg)
    bk_url         = _resolve_backup_render(cfg)

    t0 = time.time()
    sb_ok, sb_ms, sb_msg = _ping_supabase(sb_url, sb_key)
    rd_ok, rd_ms, rd_msg = _ping_render(rd_url)
    out = {
        "triggered_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "supabase": {
            "url":    sb_url,
            "ok":     sb_ok,
            "ms":     sb_ms,
            "msg":    sb_msg,
        },
        "render": {
            "url":    rd_url,
            "ok":     rd_ok,
            "ms":     rd_ms,
            "msg":    rd_msg,
        },
        "backup_url": bk_url,
        "elapsed_ms": int((time.time() - t0) * 1000),
    }
    if check_backup and bk_url:
        bk_ok, bk_ms, bk_msg = _ping_render(bk_url)
        out["backup"] = {
            "url": bk_url,
            "ok":  bk_ok,
            "ms":  bk_ms,
            "msg": bk_msg,
        }
    return out


@router.get("/health")
def awake_health():
    """Alive check for the Awake subsystem including live running state and targets."""
    snap = get_stats() if _AWAKE_OK else {}
    return {
        "awake_module": "ok" if _AWAKE_OK else "unavailable",
        "running": bool(snap.get("running", False)) if isinstance(snap, dict) else False,
        "interval_s": snap.get("interval_s", 300) if isinstance(snap, dict) else 300,
        "render_url": snap.get("render_url", "") if isinstance(snap, dict) else "",
        "backup_url": snap.get("backup_url", "") if isinstance(snap, dict) else "",
        "server_time":  time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
