"""
connection/server.py
====================
Unified REKOV server -- everything on port 3000.

FastAPI mounts at /api/v1/...
Next.js static export is served from /

Run:
    python connection/server.py

Or via interface.py -> 2 (Web UI) which auto-detects this file.
"""

import os
import sys
import subprocess
import shutil
import faulthandler
import threading
import traceback
from datetime import datetime

ROOT_DIR     = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND_DIR  = os.path.join(ROOT_DIR, "rekov")
FRONTEND_DIR = os.path.join(ROOT_DIR, "rekoviu")

sys.path.insert(0, ROOT_DIR)
sys.path.insert(0, BACKEND_DIR)

# Enable native crash / C-extension fault logging BEFORE importing Vosk / PortAudio
os.makedirs(BACKEND_DIR, exist_ok=True)
_FAULT_LOG_PATH = os.path.join(BACKEND_DIR, "server_fault.log")
_fault_fh = None
try:
    _fault_fh = open(_FAULT_LOG_PATH, "a", encoding="utf-8", buffering=1)
    _fault_fh.write(f"\n=== SERVER START {datetime.now().isoformat()} (PID={os.getpid()}) ===\n")
    faulthandler.enable(file=_fault_fh, all_threads=True)
except Exception:
    _fault_fh = None


def _log_unhandled(kind: str, exc_type, exc_value, exc_tb):
    msg = "".join(traceback.format_exception(exc_type, exc_value, exc_tb))
    if _fault_fh is not None:
        try:
            _fault_fh.write(f"\n[{datetime.now().isoformat()}] UNHANDLED {kind}:\n{msg}\n")
            _fault_fh.flush()
        except Exception:
            pass
    sys.__excepthook__(exc_type, exc_value, exc_tb)


sys.excepthook = lambda et, ev, tb: _log_unhandled("SYS", et, ev, tb)
if hasattr(threading, "excepthook"):
    threading.excepthook = lambda args: _log_unhandled(
        f"THREAD({getattr(args.thread, 'name', '?')})",
        args.exc_type,
        args.exc_value,
        args.exc_traceback,
    )

# ---------------------------------------------------------------------------
#  Load config into env
# ---------------------------------------------------------------------------
import json

def _load_config():
    for p in [os.path.join(ROOT_DIR, "config.json"),
              os.path.join(BACKEND_DIR, "config.json")]:
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    cfg = json.load(f)
                sb = cfg.get("supabase", {}) if isinstance(cfg.get("supabase"), dict) else {}
                url = sb.get("url") or cfg.get("SUPABASE_URL", "")
                key = sb.get("key") or cfg.get("SUPABASE_KEY", "")
                if url and "YOUR_PROJECT" not in url.upper():
                    os.environ["SUPABASE_URL"]            = url
                    os.environ["NEXT_PUBLIC_SUPABASE_URL"] = url
                if key and "YOUR_SUPABASE" not in key.upper():
                    os.environ["SUPABASE_KEY"]            = key
                    os.environ["NEXT_PUBLIC_SUPABASE_KEY"] = key
                hf = cfg.get("hf_token") or cfg.get("HF_TOKEN") or ""
                if hf:
                    os.environ["HF_TOKEN"] = hf
                el_key = cfg.get("ELEVENLABS_API_KEY") or cfg.get("elevenlabs_key") or ""
                if el_key and "YOUR_ELEVENLABS" not in str(el_key).upper():
                    os.environ.setdefault("ELEVENLABS_API_KEY", str(el_key).strip())
                el_voice = cfg.get("ELEVENLABS_VOICE_ID") or cfg.get("elevenlabs_voice_id") or ""
                if el_voice:
                    os.environ.setdefault("ELEVENLABS_VOICE_ID", str(el_voice).strip())
                waha = cfg.get("waha", {}) if isinstance(cfg.get("waha"), dict) else {}
                if waha.get("base_url") or cfg.get("WAHA_BASE_URL"):
                    os.environ.setdefault("WAHA_BASE_URL", str(waha.get("base_url") or cfg.get("WAHA_BASE_URL")))
                if waha.get("api_key") or cfg.get("WAHA_API_KEY"):
                    os.environ.setdefault("WAHA_API_KEY", str(waha.get("api_key") or cfg.get("WAHA_API_KEY")))
                if waha.get("session") or cfg.get("WAHA_SESSION"):
                    os.environ.setdefault("WAHA_SESSION", str(waha.get("session") or cfg.get("WAHA_SESSION")))
                if waha.get("default_country_code") or cfg.get("WAHA_DEFAULT_COUNTRY_CODE"):
                    os.environ.setdefault("WAHA_DEFAULT_COUNTRY_CODE", str(waha.get("default_country_code") or cfg.get("WAHA_DEFAULT_COUNTRY_CODE")))
                if "enabled" in waha or "WAHA_ENABLED" in cfg:
                    en = waha.get("enabled", cfg.get("WAHA_ENABLED", True))
                    os.environ.setdefault("WAHA_ENABLED", "true" if en else "false")
                # Tell frontend/backend the API is under /api/v1 on the same origin
                os.environ["NEXT_PUBLIC_API_URL"] = "http://localhost:3000/api/v1"
                return
            except Exception:
                pass

_load_config()

# ---------------------------------------------------------------------------
#  Build the FastAPI app
# ---------------------------------------------------------------------------
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

# Import backend routers & lifecycle services
os.chdir(BACKEND_DIR)
try:
    from rekov.app.routers import (
        health, kiosk, queue, ai, ai_voice, auth,
        doctor, receptionist, session_log, mobile_session,
        settings, sync, awake, rss as rss_router,
    )
    from rekovbot.whatsapp.router import router as whatsapp_router
    from rss import start_rss_scheduler
    from app.core.database import init_db
    from app.services.sync_service import start_sync_service
    from app.services.backupverifier import start_backup_verifier
    _routers_ok = True
except Exception as e:
    print(f"[WRN] Could not import all routers: {e}")
    _routers_ok = False

try:
    from rekovbot.telegram.router import router as telegram_router
except Exception:
    telegram_router = None


@asynccontextmanager
async def _lifespan(app_instance: FastAPI):
    if _routers_ok:
        for label, fn in (
            ("Database", init_db),
            ("Sync service", start_sync_service),
            ("BackupVerifier", start_backup_verifier),
            ("RSS scheduler", start_rss_scheduler),
        ):
            try:
                fn()
            except Exception as exc:
                print(f"[WRN] {label} startup skipped: {exc}")
    yield


app = FastAPI(title="REKOV", version="10.0.0", docs_url="/api/docs", lifespan=_lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount API routers
if _routers_ok:
    API_PREFIX = "/api/v1"
    app.include_router(health.router,         prefix=API_PREFIX, tags=["health"])
    app.include_router(kiosk.router,          prefix=API_PREFIX, tags=["kiosk"])
    app.include_router(queue.router,          prefix=API_PREFIX, tags=["queue"])
    app.include_router(ai.router,             prefix=API_PREFIX, tags=["ai_summary"])
    app.include_router(ai_voice.router,       prefix=API_PREFIX, tags=["ai"])
    app.include_router(auth.router,           prefix=API_PREFIX, tags=["auth"])
    app.include_router(doctor.router,         prefix=API_PREFIX, tags=["doctor"])
    app.include_router(receptionist.router,   prefix=f"{API_PREFIX}/receptionist", tags=["receptionist"])
    app.include_router(receptionist.router,   prefix=API_PREFIX, tags=["receptionist_compat"])
    app.include_router(session_log.router,    prefix=API_PREFIX, tags=["session"])
    app.include_router(mobile_session.router, prefix=API_PREFIX, tags=["mobile_session"])
    app.include_router(settings.router,       prefix=f"{API_PREFIX}/settings", tags=["settings"])
    app.include_router(sync.router,           prefix=API_PREFIX, tags=["sync"])
    app.include_router(awake.router,          prefix=API_PREFIX, tags=["awake"])
    app.include_router(rss_router.router,     prefix=API_PREFIX, tags=["rss"])
    app.include_router(whatsapp_router,       prefix=f"{API_PREFIX}/bot", tags=["whatsapp"])
    if telegram_router is not None:
        app.include_router(telegram_router,   prefix=f"{API_PREFIX}/bot", tags=["telegram"])

# Mount Next.js static export (if available)
NEXT_EXPORT = os.path.join(FRONTEND_DIR, "out")
NEXT_DOT    = os.path.join(FRONTEND_DIR, ".next")

# Clean URL & SPA Fallback Middleware
@app.middleware("http")
async def static_clean_urls_middleware(request, call_next):
    if request.url.path.startswith("/api"):
        return await call_next(request)

    response = await call_next(request)
    if response.status_code == 404 and request.method in ("GET", "HEAD"):
        path_clean = request.url.path.strip("/")
        # 1. Check out/{path_clean}/index.html
        candidate1 = os.path.join(NEXT_EXPORT, path_clean, "index.html")
        if os.path.isfile(candidate1):
            return FileResponse(candidate1)
        # 2. Check out/{path_clean}.html
        candidate2 = os.path.join(NEXT_EXPORT, f"{path_clean}.html")
        if os.path.isfile(candidate2):
            return FileResponse(candidate2)
        # 3. SPA fallback for frontend routes without extension
        if "." not in path_clean:
            # Check if kiosk
            if "kiosk" in path_clean:
                kiosk_path = os.path.join(NEXT_EXPORT, "kiosk", "index.html")
                if os.path.isfile(kiosk_path):
                    return FileResponse(kiosk_path)
            candidate3 = os.path.join(NEXT_EXPORT, "index.html")
            if os.path.isfile(candidate3):
                return FileResponse(candidate3)
    return response

if os.path.isdir(NEXT_EXPORT):
    # Production static export
    app.mount("/", StaticFiles(directory=NEXT_EXPORT, html=True), name="frontend")
    print(f"[OK]  Serving Next.js static export from {NEXT_EXPORT}")
else:
    # Dev fallback -- proxy to Next.js dev server (npm run dev) on port 3002 (3001 is reserved for WAHA)
    import httpx
    from starlette.requests import Request
    from starlette.responses import StreamingResponse, HTMLResponse
    from fastapi.responses import FileResponse

    NEXT_DEV_URL = "http://localhost:3002"

    @app.api_route("/{path:path}", methods=["GET", "HEAD", "OPTIONS"])
    async def _next_proxy(request: Request, path: str):
        async with httpx.AsyncClient() as client:
            url = f"{NEXT_DEV_URL}/{path}"
            if request.url.query:
                url += f"?{request.url.query}"
            try:
                resp = await client.request(
                    method=request.method,
                    url=url,
                    headers=dict(request.headers),
                    timeout=60,
                )
                # Remove hop-by-hop and content-encoding headers to avoid double-encoding issues
                filtered_headers = {
                    k: v for k, v in resp.headers.items()
                    if k.lower() not in ("content-encoding", "content-length", "transfer-encoding", "connection")
                }
                return StreamingResponse(
                    content=iter([resp.content]),
                    status_code=resp.status_code,
                    headers=filtered_headers,
                )
            except Exception as e:
                if "favicon" in path:
                    return FileResponse(os.path.join(FRONTEND_DIR, "public", "favicon.ico"))
                return HTMLResponse(
                    content=f"<html><body style='background:#111;color:#fff;font-family:sans-serif;text-align:center;padding:50px;'><h2>Next.js UI is starting...</h2><p>Please wait a few seconds and refresh the page.</p><p style='color:#666;font-size:12px;'>Error: {str(e)}</p></body></html>",
                    status_code=502
                )

    print(f"[!]   No Next.js export found. Proxying /* to {NEXT_DEV_URL}")
    print(f"      Run 'npm run dev -- --port 3001' in rekoviu/ for the frontend.")


# ---------------------------------------------------------------------------
#  Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn
    print()
    print("[REKOV] Unified server starting on http://localhost:3000")
    print("        API:      http://localhost:3000/api/v1")
    print("        API docs: http://localhost:3000/api/docs")
    print("        App:      http://localhost:3000/")
    print()
    uvicorn.run(app, host="0.0.0.0", port=3000, reload=False)
