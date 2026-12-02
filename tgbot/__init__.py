"""
tgbot
=====
Full MediVERSE Telegram Bot package supporting guided patient check-in,
clinical triage & Qwen advice, voice transcription, medical document photo/PDF
uploads, interactive inline keyboards, and live QR/PDF receipt delivery.
"""

from tgbot.client import TelegramBotClient
from tgbot.config import get_telegram_config, save_telegram_config
from tgbot.handler import handle_telegram_update
from tgbot.runner import (
    BOT_COMMANDS,
    get_telegram_status,
    runner,
    start_telegram_bot_if_configured,
    stop_telegram_bot,
)
from tgbot.storage import (
    build_telegram_session_id,
    flush_telegram_outbox,
    get_telegram_outbox,
    get_user_profile,
    list_user_profiles,
    lookup_ticket_for_telegram,
    send_telegram_registration_package,
)

__all__ = [
    "BOT_COMMANDS",
    "TelegramBotClient",
    "build_telegram_session_id",
    "flush_telegram_outbox",
    "get_telegram_config",
    "get_telegram_outbox",
    "get_telegram_status",
    "get_user_profile",
    "handle_telegram_update",
    "list_user_profiles",
    "lookup_ticket_for_telegram",
    "runner",
    "save_telegram_config",
    "send_telegram_registration_package",
    "start_telegram_bot_if_configured",
    "stop_telegram_bot",
]
