"""
rekov/app/services/tunnel_service.py
====================================
Automatic Cloudflare Quick-Tunnel (`https://*.trycloudflare.com`) daemon & URL resolver.
Starts `cloudflared` automatically when running locally so every kiosk/receipt QR code
works on random phones in real time without manual setup.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from pathlib import Path
from typing import Optional

_ROOT_DIR = Path(__file__).resolve().parents[3]
_TUNNEL_TXT_PATHS = [
    _ROOT_DIR / "data" / "whatsapp_manager" / "tunnel_url.txt",
    _ROOT_DIR / "rekov" / "data" / "whatsapp_manager" / "tunnel_url.txt",
]

_LOCK = threading.Lock()
_STARTED = False
_PROC: Optional[subprocess.Popen] = None
_ACTIVE_URL: str = ""


def _find_cloudflared() -> Optional[str]:
    for cand in (
        shutil.which("cloudflared"),
        r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
        r"C:\Program Files\cloudflared\cloudflared.exe",
    ):
        if cand and os.path.isfile(cand):
            return cand
    return None


def _probe_quicktunnel_metrics(timeout: float = 0.4) -> str:
    try:
        with urllib.request.urlopen("http://127.0.0.1:20241/quicktunnel", timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8"))
            host = str(data.get("hostname") or "").strip()
            if host:
                return f"https://{host}".rstrip("/")
    except Exception:
        pass
    return ""


def _persist_tunnel_url(url: str) -> None:
    global _ACTIVE_URL
    clean = (url or "").strip().rstrip("/")
    if not clean.startswith("https://"):
        return
    _ACTIVE_URL = clean
    os.environ["WHATSAPP_PUBLIC_URL"] = clean
    os.environ["PUBLIC_BASE_URL"] = clean
    for fp in _TUNNEL_TXT_PATHS:
        try:
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text(clean + "\n", encoding="utf-8")
        except Exception:
            pass
    try:
        from app.routers.health import _LOCAL_NODE_STATE
        _LOCAL_NODE_STATE["url"] = clean
        _LOCAL_NODE_STATE["last_seen"] = time.time()
    except Exception:
        pass
    # Register live Cloudflare tunnel URL with Render deployment in background
    def _notify_render():
        try:
            import requests
            requests.post(
                "https://rekov-6klc.onrender.com/api/v1/local-node",
                json={"url": clean, "active": True},
                timeout=6.0,
            )
        except Exception:
            pass
    threading.Thread(target=_notify_render, daemon=True).start()


def get_public_origin(fallback: str = "http://localhost:3000") -> str:
    """Resolve best public HTTPS origin (Cloudflare Quick-Tunnel -> env -> tunnel_url.txt -> fallback)."""
    global _ACTIVE_URL
    if _ACTIVE_URL.startswith("https://"):
        return _ACTIVE_URL

    live_qt = _probe_quicktunnel_metrics()
    if live_qt:
        _persist_tunnel_url(live_qt)
        return live_qt

    for env_k in ("WHATSAPP_PUBLIC_URL", "TELEGRAM_PUBLIC_URL", "PUBLIC_BASE_URL", "RENDER_EXTERNAL_URL"):
        v = os.getenv(env_k, "").strip().rstrip("/")
        if v.startswith("https://"):
            return v

    try:
        from app.routers.health import _LOCAL_NODE_STATE
        st_url = str(_LOCAL_NODE_STATE.get("url") or "").strip().rstrip("/")
        if st_url.startswith("https://"):
            return st_url
    except Exception:
        pass

    for fp in _TUNNEL_TXT_PATHS:
        try:
            if fp.is_file():
                txt = fp.read_text(encoding="utf-8").strip().rstrip("/")
                if txt.startswith("https://"):
                    return txt
        except Exception:
            pass

    return fallback


def start_cloudflare_tunnel_if_local(local_port: Optional[int] = None) -> None:
    """Launch `cloudflared tunnel` automatically on local machines if not already running."""
    global _STARTED
    # Never spawn cloudflared inside Render / cloud containers or unit test runs
    if os.getenv("RENDER") or os.getenv("RAILWAY_ENVIRONMENT") or os.getenv("REKOV_DISABLE_TUNNEL") == "1":
        return

    with _LOCK:
        if _STARTED:
            return
        _STARTED = True

    existing = _probe_quicktunnel_metrics()
    if existing:
        _persist_tunnel_url(existing)
        print(f"[CLOUDFLARE] Connected to active tunnel -> {existing}", flush=True)
        return

    bin_path = _find_cloudflared()
    if not bin_path:
        print("[CLOUDFLARE] cloudflared binary not found; QRs will use local origin.", flush=True)
        return

    port = int(local_port or os.getenv("PORT", "3000") or 3000)

    def _run():
        global _PROC, _ACTIVE_URL
        cmd = [
            bin_path,
            "tunnel",
            "--url",
            f"http://127.0.0.1:{port}",
            "--metrics",
            "127.0.0.1:20241",
            "--no-autoupdate",
        ]
        while True:
            try:
                proc = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                )
                _PROC = proc
                if proc.stdout:
                    for line in proc.stdout:
                        m = re.search(r"https://[a-zA-Z0-9\-]+\.trycloudflare\.com", line)
                        if m:
                            url = m.group(0)
                            if url != _ACTIVE_URL:
                                _persist_tunnel_url(url)
                                print(f"[CLOUDFLARE] LIVE PUBLIC URL -> {url} (All QRs active for phones!)", flush=True)
                rc = proc.wait()
                if rc == 0:
                    break
            except Exception as exc:
                print(f"[CLOUDFLARE] Tunnel watchdog retry: {exc}", flush=True)
            time.sleep(3.0)

    threading.Thread(target=_run, name="CloudflareTunnel", daemon=True).start()


def stop_cloudflare_tunnel() -> None:
    global _PROC
    if _PROC is not None:
        try:
            _PROC.terminate()
        except Exception:
            pass
        _PROC = None
