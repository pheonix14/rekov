import os
import socket
from fastapi import APIRouter

router = APIRouter(tags=["Health"])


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


@router.get("/health")
def health_check():
    lan_ip = _detect_lan_ip()
    port = os.getenv("PORT", "3000").strip() or "3000"
    return {
        "status": "online",
        "service": "rekov-backend",
        "version": "1.0.0",
        "lan_ip": lan_ip,
        "network_origin": f"http://{lan_ip}:{port}",
    }
