"""
whatsapp_manager package — unified WhatsApp delivery & document dispatch adapter.
Delivers real text confirmations, generated PDF receipts, and uploaded patient
documents through WAHA and maintains a flushable outbox under `data/whatsapp_manager/`.
"""

from .bot import (
    build_whatsapp_session_id,
    format_reply_for_whatsapp,
    handle_whatsapp_bot_message,
    handle_whatsapp_media_message,
    reset_whatsapp_bot_session,
)
from .manager import (
    flush_queued_whatsapp_dispatches,
    get_session_uploaded_documents,
    get_whatsapp_manager_outbox,
    send_registration_package_whatsapp,
)

__all__ = [
    "send_registration_package_whatsapp",
    "get_session_uploaded_documents",
    "get_whatsapp_manager_outbox",
    "flush_queued_whatsapp_dispatches",
    "build_whatsapp_session_id",
    "format_reply_for_whatsapp",
    "handle_whatsapp_bot_message",
    "handle_whatsapp_media_message",
    "reset_whatsapp_bot_session",
]
