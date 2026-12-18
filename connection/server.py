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

for _stream in (sys.stdout, sys.stderr):
    if _stream is not None and hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
import atexit
import subprocess
import shutil
import faulthandler
import threading
import traceback
from datetime import datetime

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

ROOT_DIR     = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND_DIR  = os.path.join(ROOT_DIR, "rekov")
FRONTEND_DIR = os.path.join(ROOT_DIR, "rekoviu")

sys.path.insert(0, ROOT_DIR)
sys.path.insert(0, BACKEND_DIR)

# Enable native crash / C-extension fault logging BEFORE importing Vosk / PortAudio
os.makedirs(BACKEND_DIR, exist_ok=True)
_FAULT_LOG_PATH = os.path.join(BACKEND_DIR, "server_fault.log")
_fault_fh = None
_server_lifecycle_logged = False
_TUNNEL_PROC = None
try:
    _fault_fh = open(_FAULT_LOG_PATH, "a", encoding="utf-8", buffering=1)
    faulthandler.enable(file=_fault_fh, all_threads=True)
except Exception:
    _fault_fh = None


def _write_fault_marker(marker: str) -> None:
    if _fault_fh is not None:
        try:
            _fault_fh.write(f"\n=== {marker} {datetime.now().isoformat()} (PID={os.getpid()}) ===\n")
            _fault_fh.flush()
        except Exception:
            pass


def _on_process_exit() -> None:
    global _TUNNEL_PROC
    if _TUNNEL_PROC is not None:
        try:
            _TUNNEL_PROC.terminate()
            _TUNNEL_PROC.wait(timeout=3)
        except Exception:
            try:
                _TUNNEL_PROC.kill()
            except Exception:
                pass
        _TUNNEL_PROC = None
    try:
        from app.services.ai_voice.stt_service import _mark_vosk_shutdown
        _mark_vosk_shutdown()
    except Exception:
        pass
    try:
        from app.services.storage_service import close_supabase_clients
        close_supabase_clients()
    except Exception:
        pass
    if _server_lifecycle_logged:
        _write_fault_marker("SERVER EXIT")


atexit.register(_on_process_exit)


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
                tg_cfg = cfg.get("telegram", {}) if isinstance(cfg.get("telegram"), dict) else {}
                tg_tok = str(tg_cfg.get("bot_token") or cfg.get("TELEGRAM_BOT_TOKEN") or "").strip()
                if tg_tok and "YOUR_TELEGRAM" not in tg_tok.upper() and "PLACEHOLDER" not in tg_tok.upper():
                    os.environ.setdefault("TELEGRAM_BOT_TOKEN", tg_tok)
                if tg_cfg.get("mode") or cfg.get("TELEGRAM_MODE"):
                    os.environ.setdefault("TELEGRAM_MODE", str(tg_cfg.get("mode") or cfg.get("TELEGRAM_MODE")))
                if tg_cfg.get("public_url") or cfg.get("TELEGRAM_PUBLIC_URL"):
                    os.environ.setdefault("TELEGRAM_PUBLIC_URL", str(tg_cfg.get("public_url") or cfg.get("TELEGRAM_PUBLIC_URL")))
                if tg_cfg.get("webhook_secret") or cfg.get("TELEGRAM_WEBHOOK_SECRET"):
                    os.environ.setdefault("TELEGRAM_WEBHOOK_SECRET", str(tg_cfg.get("webhook_secret") or cfg.get("TELEGRAM_WEBHOOK_SECRET")))
                if "enabled" in tg_cfg or "TELEGRAM_ENABLED" in cfg:
                    tg_en = tg_cfg.get("enabled", cfg.get("TELEGRAM_ENABLED", True))
                    os.environ.setdefault("TELEGRAM_ENABLED", "true" if tg_en else "false")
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

# Import backend routers & lifecycle services independently so one optional module never disables /health or core APIs
import importlib

os.chdir(BACKEND_DIR)

def _import_attr(module_name: str, attr_name: str):
    try:
        mod = importlib.import_module(module_name)
        return getattr(mod, attr_name)
    except Exception as exc:
        print(f"[WRN] Optional import {module_name}.{attr_name} skipped: {exc}")
        return None


try:
    from awake.keeper import AwakeKeeper
    _awake_keeper = AwakeKeeper(verbose=True)
except Exception as _awake_exc:
    print(f"[WRN] AwakeKeeper unavailable: {_awake_exc}")
    _awake_keeper = None

init_db = _import_attr("app.core.database", "init_db")
start_sync_service = _import_attr("app.services.sync_service", "start_sync_service")
start_backup_verifier = _import_attr("app.services.backupverifier", "start_backup_verifier")
start_rss_scheduler = _import_attr("rss", "start_rss_scheduler")

_ROUTER_SPECS = [
    ("app.routers.health", "router", "", ["health"]),
    ("app.routers.kiosk", "router", "", ["kiosk"]),
    ("app.routers.queue", "router", "", ["queue"]),
    ("app.routers.ai", "router", "", ["ai_summary"]),
    ("app.routers.ai_voice", "router", "", ["ai"]),
    ("app.routers.auth", "router", "", ["auth"]),
    ("app.routers.doctor", "router", "", ["doctor"]),
    ("app.routers.receptionist", "router", "/receptionist", ["receptionist"]),
    ("app.routers.receptionist", "router", "", ["receptionist_compat"]),
    ("app.routers.session_log", "router", "", ["session"]),
    ("app.routers.mobile_session", "router", "", ["mobile_session"]),
    ("app.routers.settings", "router", "/settings", ["settings"]),
    ("app.routers.sync", "router", "", ["sync"]),
    ("app.routers.awake", "router", "", ["awake"]),
    ("app.routers.rss", "router", "", ["rss"]),
    ("rekovbot.whatsapp.router", "router", "/bot", ["whatsapp"]),
    ("rekovbot.telegram.router", "router", "/bot", ["telegram"]),
    ("rekovbot.hub_router", "router", "/bot", ["bot_hub"]),
]

health_mod = importlib.import_module("app.routers.health") if _import_attr("app.routers.health", "router") is not None else None


@asynccontextmanager
async def _lifespan(app_instance: FastAPI):
    global _server_lifecycle_logged
    _server_lifecycle_logged = True
    _write_fault_marker("SERVER START")
    for label, fn in (
        ("Database", init_db),
        ("Sync service", start_sync_service),
        ("BackupVerifier", start_backup_verifier),
        ("RSS scheduler", start_rss_scheduler),
    ):
        if callable(fn):
            try:
                fn()
            except Exception as exc:
                print(f"[WRN] {label} startup skipped: {exc}")
    if _awake_keeper is not None:
        try:
            _awake_keeper.start()
            print("[OK]  AwakeKeeper started (Render + Supabase keep-alive).")
        except Exception as exc:
            print(f"[WRN] AwakeKeeper startup skipped: {exc}")
    try:
        from app.services.ai_voice.stt_service import get_vosk_model
        threading.Thread(target=get_vosk_model, name="VoskWarm", daemon=True).start()
    except Exception:
        pass
    try:
        os.environ.setdefault("REKOV_NONBLOCKING_COLD_LLM", "1")
        from app.services.ai_voice.llm_brain import warm_llm_async
        warm_llm_async(delay_s=1.0)
    except Exception:
        pass
    try:
        from tgbot import start_telegram_bot_if_configured
        start_telegram_bot_if_configured()
    except Exception as exc:
        print(f"[WRN] Telegram bot startup skipped: {exc}")
    yield
    if _awake_keeper is not None:
        try:
            _awake_keeper.stop()
        except Exception:
            pass
    try:
        from app.services.ai_voice.stt_service import _mark_vosk_shutdown
        _mark_vosk_shutdown()
    except Exception:
        pass
    try:
        from app.services.storage_service import close_supabase_clients
        close_supabase_clients()
    except Exception:
        pass
    try:
        from tgbot import stop_telegram_bot
        stop_telegram_bot()
    except Exception:
        pass


app = FastAPI(title="REKOV", version="21.8.0", docs_url="/api/docs", lifespan=_lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount root /health + isolated /api/v1 routers
API_PREFIX = "/api/v1"
if health_mod is not None:
    app.add_api_route("/health", health_mod.health_check, methods=["GET", "HEAD"], tags=["health"])

_mounted_routers = 0
for _mod_name, _attr_name, _sub_prefix, _tags in _ROUTER_SPECS:
    _r = _import_attr(_mod_name, _attr_name)
    if _r is not None:
        app.include_router(_r, prefix=f"{API_PREFIX}{_sub_prefix}", tags=_tags)
        _mounted_routers += 1
print(f"[OK]  Mounted {_mounted_routers}/{len(_ROUTER_SPECS)} API routers under {API_PREFIX}")

# Mount Next.js static export & standalone rekovMD staff portal
NEXT_EXPORT  = os.path.join(FRONTEND_DIR, "out")
NEXT_DOT     = os.path.join(FRONTEND_DIR, ".next")
REKOVMD_DIR  = os.path.join(ROOT_DIR, "rekovMD")
REKOVMD_DIST = os.environ.get("REKOVMD_DIST") or os.path.join(REKOVMD_DIR, "dist")

_REKOVMD_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".map": "application/json",
}


def _resolve_rekovmd_asset(asset_path: str) -> str | None:
    """Resolve an asset inside REKOVMD_DIST while blocking path traversal."""
    dist_root = os.path.realpath(REKOVMD_DIST)
    if not os.path.isdir(dist_root):
        return None
    rel = (asset_path or "").replace("\\", "/").lstrip("/")
    if not rel:
        rel = "index.html"
    if "\x00" in rel or any(part == ".." for part in rel.split("/")):
        return None
    candidate = os.path.realpath(os.path.join(dist_root, rel))
    try:
        if os.path.commonpath([dist_root, candidate]) != dist_root:
            return None
    except ValueError:
        return None
    return candidate if os.path.isfile(candidate) else None


def _serve_rekovmd_response(asset_path: str = ""):
    from fastapi import HTTPException
    from fastapi.responses import FileResponse, HTMLResponse

    dist_root = os.path.realpath(REKOVMD_DIST)
    if not os.path.isdir(dist_root) or not os.path.isfile(os.path.join(dist_root, "index.html")):
        return HTMLResponse(
            content="<html><body style='background:#000;color:#86EFAC;font-family:sans-serif;padding:40px;'><h2>rekovMD bundle not built</h2><p>Run <code>npm run build</code> in <code>rekovMD/</code> and refresh.</p></body></html>",
            status_code=503,
        )
    resolved = _resolve_rekovmd_asset(asset_path)
    if resolved is None:
        raise HTTPException(status_code=404, detail="rekovMD asset not found")
    ext = os.path.splitext(resolved)[1].lower()
    return FileResponse(resolved, media_type=_REKOVMD_MIME_TYPES.get(ext))


@app.api_route("/rekovmd", methods=["GET", "HEAD"], include_in_schema=False)
async def _rekovmd_redirect():
    from fastapi.responses import RedirectResponse

    return RedirectResponse(url="/rekovmd/", status_code=307)


REKOVMD_UI_ACTIVE = "react"
if os.environ.get("REKOVMD_UI_MODE", "react").strip().lower() == "gradio":
    try:
        import gradio as gr
        from rekovMD_gradio.app import build_rekovmd_gradio, get_gradio_mount_kwargs

        _gradio_blocks = build_rekovmd_gradio()
        gr.mount_gradio_app(
            app,
            _gradio_blocks,
            path="/rekovmd",
            blocked_paths=[
                os.path.join(ROOT_DIR, ".env"),
                os.path.join(ROOT_DIR, "config.json"),
                os.path.join(ROOT_DIR, "package.json"),
                os.path.join(ROOT_DIR, "rekov", ".env"),
                os.path.join(ROOT_DIR, "rekov", "config.json"),
                os.path.join(ROOT_DIR, "rekovMD", "package.json"),
            ],
            **get_gradio_mount_kwargs(),
        )
        REKOVMD_UI_ACTIVE = "gradio"
        print("[OK]  Mounted rekovMD Gradio UI at /rekovmd/")
    except Exception as _gradio_exc:
        print(f"[WRN] rekovMD Gradio UI unavailable ({_gradio_exc}); falling back to static bundle.")

if REKOVMD_UI_ACTIVE != "gradio":
    @app.api_route("/rekovmd/", methods=["GET", "HEAD"], include_in_schema=False)
    async def _rekovmd_index():
        return _serve_rekovmd_response("index.html")

    @app.api_route("/rekovmd/{asset_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def _rekovmd_asset(asset_path: str):
        return _serve_rekovmd_response(asset_path)


# Clean URL & SPA Fallback Middleware
@app.middleware("http")
async def static_clean_urls_middleware(request, call_next):
    if request.url.path == "/rekovmd" or request.url.path.startswith("/rekovmd/"):
        from urllib.parse import unquote
        from fastapi.responses import JSONResponse

        decoded_path = unquote(request.url.path).replace("\\", "/")
        if any(seg == ".." for seg in decoded_path.split("/")):
            return JSONResponse({"detail": "Not found"}, status_code=404)
        return await call_next(request)

    if (
        request.url.path.startswith("/api")
        or request.url.path.rstrip("/") == "/health"
    ):
        return await call_next(request)

    if request.method in ("GET", "HEAD") and os.path.isdir(NEXT_EXPORT):
        path_clean = request.url.path.strip("/")
        if path_clean and "." not in os.path.basename(path_clean):
            # Serve Next.js exported folder index.html directly so query params (?session=...) never redirect away
            candidate1 = os.path.join(NEXT_EXPORT, path_clean, "index.html")
            if os.path.isfile(candidate1):
                return FileResponse(candidate1)
            candidate2 = os.path.join(NEXT_EXPORT, f"{path_clean}.html")
            if os.path.isfile(candidate2):
                return FileResponse(candidate2)
        elif not path_clean:
            root_index = os.path.join(NEXT_EXPORT, "index.html")
            if os.path.isfile(root_index):
                return FileResponse(root_index)
        else:
            asset_file = os.path.join(NEXT_EXPORT, path_clean)
            if os.path.isfile(asset_file):
                return FileResponse(asset_file)
            if path_clean.endswith(".txt"):
                rsc_fallback = os.path.join(NEXT_EXPORT, path_clean[:-4], "index.txt")
                if os.path.isfile(rsc_fallback):
                    return FileResponse(rsc_fallback)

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
    if REKOVMD_UI_ACTIVE == "gradio":
        print("[OK]  Serving rekovMD Gradio portal at /rekovmd/")
    elif os.path.isfile(os.path.join(os.path.realpath(REKOVMD_DIST), "index.html")):
        print(f"[OK]  Serving rekovMD static bundle at /rekovmd/ from {REKOVMD_DIST}")
    else:
        print(f"[WRN] rekovMD bundle not built yet ({REKOVMD_DIST}). Run 'npm run build' in rekovMD/.")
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


def _ensure_whatsapp_cloudflared_tunnel() -> None:
    """Auto-start Cloudflare quick tunnel for :3000 with the normal app when using push-webhook WhatsApp gateways."""
    global _TUNNEL_PROC
    if os.getenv("REKOV_AUTO_TUNNEL", "1").strip() == "0":
        return
    if os.getenv("RENDER") or os.getenv("RENDER_SERVICE_ID") or os.getenv("RENDER_EXTERNAL_URL"):
        return
    try:
        from app.services.whatsapp_service import get_active_whatsapp_provider, load_wp_config
        provider = get_active_whatsapp_provider(load_wp_config())
        if provider not in {"wasenderapi", "meta_cloud", "twilio"}:
            return
    except Exception:
        return

    import time as _time
    import urllib.request as _urlreq

    out_dir = os.path.join(ROOT_DIR, "data", "whatsapp_manager")
    os.makedirs(out_dir, exist_ok=True)
    tunnel_file = os.path.join(out_dir, "tunnel_url.txt")
    log_path = os.path.join(out_dir, "cloudflared.log")

    def _read_quicktunnel() -> str:
        try:
            with _urlreq.urlopen("http://127.0.0.1:20241/quicktunnel", timeout=0.6) as r:
                qt = json.loads(r.read().decode("utf-8"))
                host = str(qt.get("hostname") or "").strip()
                return f"https://{host}".rstrip("/") if host else ""
        except Exception:
            return ""

    existing = _read_quicktunnel()
    if existing:
        try:
            with open(tunnel_file, "w", encoding="utf-8") as tf:
                tf.write(existing)
        except Exception:
            pass
        print(f"[TUNNEL] Reusing HTTPS tunnel: {existing}/api/v1/bot/whatsapp/webhook")
        return

    cf_exe = shutil.which("cloudflared")
    if not cf_exe:
        for cand in (
            os.path.join(out_dir, "cloudflared.exe"),
            r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
            r"C:\Program Files\cloudflared\cloudflared.exe",
        ):
            if os.path.isfile(cand):
                cf_exe = cand
                break
    if not cf_exe:
        print("[WRN] cloudflared.exe not found; WhatsApp webhook tunnel not started.")
        return

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    for attempt in range(2):
        try:
            try:
                if os.path.isfile(log_path):
                    open(log_path, "w", encoding="utf-8").close()
            except Exception:
                pass
            _TUNNEL_PROC = subprocess.Popen(
                [
                    cf_exe,
                    "tunnel",
                    "--url",
                    "http://127.0.0.1:3000",
                    "--metrics",
                    "127.0.0.1:20241",
                    "--logfile",
                    log_path,
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
            rate_limited = False
            for _ in range(25):
                _time.sleep(1.0)
                url = _read_quicktunnel()
                if url:
                    with open(tunnel_file, "w", encoding="utf-8") as tf:
                        tf.write(url)
                    print(f"[TUNNEL] Cloudflare HTTPS active: {url}")
                    print(f"[TUNNEL] WaSenderAPI Webhook : {url}/api/v1/bot/whatsapp/webhook")
                    return
                if os.path.isfile(log_path):
                    try:
                        raw_cf = open(log_path, "r", encoding="utf-8", errors="ignore").read()
                        if "429" in raw_cf or "Tunnelstore request failed" in raw_cf:
                            rate_limited = True
                            break
                    except Exception:
                        pass
                if _TUNNEL_PROC.poll() is not None:
                    break
            if rate_limited and attempt == 0:
                print("[TUNNEL] Cloudflare Quick Tunnel rate-limited (429); retrying in 65s...")
                try:
                    _TUNNEL_PROC.terminate()
                except Exception:
                    pass
                _TUNNEL_PROC = None
                _time.sleep(65.0)
                continue
            break
        except Exception as exc:
            print(f"[WRN] Could not start cloudflared tunnel: {exc}")
            break


# ---------------------------------------------------------------------------
#  Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT") or 3000)
    threading.Thread(target=_ensure_whatsapp_cloudflared_tunnel, name="CloudflaredTunnel", daemon=True).start()
    print()
    print(f"[REKOV] Unified server starting on http://0.0.0.0:{port}")
    print(f"        API:      http://localhost:{port}/api/v1")
    print(f"        API docs: http://localhost:{port}/api/docs")
    print(f"        App:      http://localhost:{port}/")
    print()
    uvicorn.run(app, host="0.0.0.0", port=port, reload=False, timeout_graceful_shutdown=5)
