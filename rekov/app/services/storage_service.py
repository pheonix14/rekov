import os
import json
import socket
import threading
import time
import urllib.parse
import urllib.request
from dotenv import load_dotenv
from supabase import create_client, Client

load_dotenv()
ROOT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
load_dotenv(os.path.join(ROOT_DIR, ".env"))

from app.core.config import settings, _is_placeholder

REKOV_TABLE_PREFIX = "rekov_"
REKOV_SUPABASE_TABLES: tuple[str, ...] = (
    "ai_sessions",
    "bot_sessions",
    "combos",
    "departments",
    "doctors",
    "document_scans",
    "keys",
    "mobile_sessions",
    "patients",
    "receipts",
    "receptionists",
    "ritmohis",
    "schedules",
    "session_events",
    "tickets",
    "upgraded_receipts",
    "whatsapp_sessions",
)

_client_lock = threading.Lock()
_cached_clients: dict[tuple[str, str], Client] = {}
_reach_cache: dict = {"url": "", "ok": False, "ts": 0.0}
_schema_lock = threading.Lock()
_schema_cache: dict = {"url": "", "tables": set(), "ts": 0.0}


def rekov_table_name(logical_name: str) -> str:
    """Return canonical `rekov_<tablename>` name without double-prefixing."""
    clean = str(logical_name or "").strip()
    if not clean:
        return clean
    if clean.startswith(REKOV_TABLE_PREFIX):
        return clean
    return f"{REKOV_TABLE_PREFIX}{clean}"


def invalidate_supabase_table_cache() -> None:
    """Force fresh OpenAPI table discovery on next lookup."""
    with _schema_lock:
        _schema_cache.update({"url": "", "tables": set(), "ts": 0.0})


def get_available_supabase_tables(force: bool = False, timeout: float = 4.0) -> set[str]:
    """Query PostgREST OpenAPI definitions (cached 60s) to see which tables exist remotely."""
    url, key = resolve_supabase_credentials()
    if not (url and key):
        return set()
    now = time.monotonic()
    with _schema_lock:
        if not force and _schema_cache["url"] == url and (now - _schema_cache["ts"]) < 60.0:
            return set(_schema_cache["tables"])
    if not is_supabase_reachable(url):
        return set()

    found: set[str] = set()
    try:
        req = urllib.request.Request(
            f"{url.rstrip('/')}/rest/v1/",
            headers={
                "apikey": key,
                "Authorization": f"Bearer {key}",
                "Accept": "application/openapi+json",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            spec = json.loads(resp.read().decode("utf-8", errors="ignore"))
        defs = spec.get("definitions") if isinstance(spec, dict) else None
        if isinstance(defs, dict):
            found = {str(k).strip() for k in defs.keys() if k}
    except Exception:
        found = set()

    with _schema_lock:
        _schema_cache.update({"url": url, "tables": set(found), "ts": now})
    return found


def resolve_supabase_table(logical_name: str, force_refresh: bool = False) -> str:
    """
    Resolve a logical REKOV table (`tickets`, `departments`, etc.) to `rekov_<name>`.
    If Postgres OpenAPI confirms legacy unprefixed `<name>` exists while `rekov_<name>`
    has not been created yet via SQL migration, temporarily falls back to `<name>` so
    live operations keep running uninterrupted.
    """
    clean = str(logical_name or "").strip()
    if not clean:
        return clean
    bare = clean[len(REKOV_TABLE_PREFIX):] if clean.startswith(REKOV_TABLE_PREFIX) else clean
    prefixed = rekov_table_name(bare)

    available = get_available_supabase_tables(force=force_refresh)
    if not available:
        return prefixed
    if prefixed in available:
        return prefixed
    if bare in available:
        return bare
    return prefixed


def sb_table(client: Client, logical_name: str, force_refresh: bool = False):
    """Return PostgREST query builder targeting `rekov_<logical_name>` (or safe pre-migration fallback)."""
    return client.table(resolve_supabase_table(logical_name, force_refresh=force_refresh))


def _close_client_instance(client: object) -> None:
    """Close underlying httpx/postgrest sessions cleanly if supported."""
    if client is None:
        return
    for owner in (client, getattr(client, "postgrest", None), getattr(client, "storage", None), getattr(client, "auth", None)):
        sess = getattr(owner, "session", None) or getattr(owner, "_client", None)
        close_fn = getattr(sess, "close", None)
        if callable(close_fn):
            try:
                close_fn()
            except Exception:
                pass


def close_supabase_clients() -> None:
    """Close all cached Supabase clients on server shutdown."""
    with _client_lock:
        clients = list(_cached_clients.values())
        _cached_clients.clear()
    for c in clients:
        _close_client_instance(c)


def is_supabase_reachable(url: str | None, timeout: float = 1.5, force: bool = False) -> bool:
    """Quick cached TCP check so unreachable cloud calls never block request threads."""
    if not url or _is_placeholder(url):
        return False
    now = time.monotonic()
    if not force and _reach_cache["url"] == url and (now - _reach_cache["ts"]) < 10.0:
        return bool(_reach_cache["ok"])
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname
    port = parsed.port or (80 if parsed.scheme == "http" else 443)
    ok = False
    if host:
        try:
            with socket.create_connection((host, port), timeout=timeout):
                ok = True
        except Exception:
            ok = False
    _reach_cache.update({"url": url, "ok": ok, "ts": now})
    return ok


def resolve_supabase_credentials() -> tuple[str, str]:
    url = os.environ.get("SUPABASE_URL") or settings.SUPABASE_URL
    key = (
        os.environ.get("SUPABASE_SERVICE_KEY")
        or getattr(settings, "SUPABASE_SERVICE_KEY", "")
        or os.environ.get("SUPABASE_KEY")
        or settings.SUPABASE_KEY
    )
    if _is_placeholder(url):
        url = ""
    if _is_placeholder(key):
        key = ""
    if not (url and key):
        for cfg_path in [os.path.join(ROOT_DIR, "config.json"), os.path.join(ROOT_DIR, "rekov", "config.json")]:
            if os.path.isfile(cfg_path):
                try:
                    with open(cfg_path, "r", encoding="utf-8") as f:
                        cfg_data = json.load(f)
                        sb = cfg_data.get("supabase", {}) if isinstance(cfg_data.get("supabase"), dict) else {}
                        cand_url = sb.get("url") or cfg_data.get("SUPABASE_URL")
                        cand_key = (
                            sb.get("service_key")
                            or cfg_data.get("SUPABASE_SERVICE_KEY")
                            or sb.get("key")
                            or cfg_data.get("SUPABASE_KEY")
                        )
                        if not url and not _is_placeholder(cand_url):
                            url = str(cand_url).strip()
                        if not key and not _is_placeholder(cand_key):
                            key = str(cand_key).strip()
                        if url and key:
                            os.environ["SUPABASE_URL"] = url
                            os.environ["SUPABASE_KEY"] = str(sb.get("key") or cfg_data.get("SUPABASE_KEY") or key).strip()
                            break
                except Exception:
                    pass
    return (url or "").strip(), (key or "").strip()


def get_supabase_client(force_new: bool = False) -> Client | None:
    url, key = resolve_supabase_credentials()
    if not (url and key):
        return None
    cache_key = (url, key)
    with _client_lock:
        if force_new and cache_key in _cached_clients:
            old = _cached_clients.pop(cache_key, None)
            _close_client_instance(old)
        existing = _cached_clients.get(cache_key)
        if existing is not None:
            return existing
        try:
            cli = create_client(url, key)
            _cached_clients[cache_key] = cli
            return cli
        except Exception as e:
            print(f"Failed to init storage supabase client: {e}")
            return None


def upload_receipt(file_path: str, bucket_name: str, destination_path: str) -> str | None:
    """Uploads a PDF receipt to a Supabase bucket and returns the public URL."""
    client = get_supabase_client()
    if not client:
        print("[RECEIPT STORAGE] Supabase client not initialized — PDF saved locally only.")
        return None

    try:
        content_type = "application/pdf" if file_path.endswith(".pdf") else "image/png" if file_path.endswith(".png") else "application/octet-stream"
        with open(file_path, "rb") as f:
            client.storage.from_(bucket_name).upload(
                path=destination_path,
                file=f,
                file_options={"content-type": content_type, "upsert": "true"}
            )
        url = client.storage.from_(bucket_name).get_public_url(destination_path)
        print(f"[RECEIPT STORAGE] OK  -> {url}")
        return url
    except Exception as e:
        print(f"[RECEIPT STORAGE] FAIL: {e}")
        return None
