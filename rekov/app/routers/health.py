import os
import socket
import time
from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter(tags=["Health"])

_LOCAL_NODE_STATE = {"url": "", "last_seen": 0.0}


class LocalNodeHeartbeat(BaseModel):
    url: str = ""
    active: bool = True


@router.post("/local-node")
def register_local_node(payload: LocalNodeHeartbeat):
    if payload.active and payload.url:
        _LOCAL_NODE_STATE["url"] = payload.url.strip().rstrip("/")
        _LOCAL_NODE_STATE["last_seen"] = time.time()
    else:
        _LOCAL_NODE_STATE["url"] = ""
        _LOCAL_NODE_STATE["last_seen"] = 0.0
    return {"ok": True, **_LOCAL_NODE_STATE}


@router.get("/local-node")
def get_local_node():
    age = time.time() - float(_LOCAL_NODE_STATE["last_seen"] or 0.0)
    is_active = bool(_LOCAL_NODE_STATE["url"]) and age < 180.0
    url = _LOCAL_NODE_STATE["url"] if is_active else ""
    if not url and not os.getenv("RENDER"):
        try:
            from urllib.parse import urlparse
            from app.services.tunnel_service import get_public_origin
            cand = get_public_origin(fallback="")
            host = (urlparse(cand).hostname or "").lower()
            if cand.startswith("https://") and host and not host.endswith(".onrender.com"):
                url = cand
                is_active = True
        except Exception:
            pass
    return {
        "active": is_active,
        "url": url,
        "age_seconds": round(age, 1) if _LOCAL_NODE_STATE["last_seen"] else None,
    }


def _detect_lan_ip() -> str:
    """Detect the machine's active LAN IPv4 address without sending network traffic."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except Exception:
            pass
    try:
        host_ip = socket.gethostbyname(socket.gethostname())
        if host_ip and not host_ip.startswith("127."):
            return host_ip
    except Exception:
        pass
    return "localhost"


@router.api_route("/health", methods=["GET", "HEAD"])
def health_check():
    lan_ip = _detect_lan_ip()
    port = os.getenv("PORT", "3000").strip() or "3000"
    awake_meta = {
        "running": False,
        "interval_s": 300,
        "uptime_seconds": 0,
        "total_packets": 0,
    }
    try:
        from awake.stats import get_stats as _get_awake_stats

        snap = _get_awake_stats()
        awake_meta = {
            "running": bool(snap.get("running", False)),
            "interval_s": int(snap.get("interval_s", 300)),
            "uptime_seconds": int(snap.get("uptime_seconds", 0)),
            "total_packets": int(snap.get("total_packets", 0)),
        }
    except Exception:
        pass
    return {
        "status": "online",
        "service": "rekov-backend",
        "version": "21.8.0",
        "release": "FLARE PHEONIX RISER",
        "lan_ip": lan_ip,
        "network_origin": f"http://{lan_ip}:{port}",
        "server_time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "awake": awake_meta,
    }
