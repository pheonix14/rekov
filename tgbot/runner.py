"""
tgbot/runner.py
===============
Background long-polling & webhook lifecycle manager for the MediVERSE
Telegram Bot (`tgbot`).

Automatically runs Telegram `getUpdates` in a resilient daemon thread when a
valid `TELEGRAM_BOT_TOKEN` is configured (no ngrok required on localhost),
or registers/serves webhook mode when `TELEGRAM_PUBLIC_URL` (`https://...`)
is configured.
"""

from __future__ import annotations

import datetime
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional

from tgbot.client import TelegramBotClient
from tgbot.config import get_telegram_config
from tgbot.handler import handle_telegram_update
from tgbot.storage import get_telegram_outbox, list_user_profiles
from rekovbot.brand_assets import sync_telegram_profile_photo_if_needed

BOT_COMMANDS: List[Dict[str, str]] = [
    {"command": "start", "description": "Start MediVERSE patient registration"},
    {"command": "register", "description": "Begin a new hospital check-in"},
    {"command": "status", "description": "Track queue token or ticket status"},
    {"command": "doctors", "description": "View Available, Busy & Off-Duty doctors"},
    {"command": "departments", "description": "List hospital departments"},
    {"command": "qwen", "description": "Ask Qwen AI for clinical precautions"},
    {"command": "lang", "description": "Switch English / Hindi (/lang hi)"},
    {"command": "cancel", "description": "Reset draft registration"},
    {"command": "help", "description": "Show commands & media instructions"},
]


class TelegramBotRunner:
    """Thread-safe singleton controller for Telegram long-polling and health telemetry."""

    def __init__(self):
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._executor: Optional[ThreadPoolExecutor] = None
        self._running = False
        self._offset: Optional[int] = None
        self._bot_info: Dict[str, Any] = {}
        self._last_error: str = ""
        self._last_update_at: str = ""
        self._processed_updates: int = 0
        self._started_at: str = ""

    def _run_loop(self, token: str, poll_timeout: int) -> None:
        tg = TelegramBotClient(token=token)
        # Clear any old webhook cleanly so getUpdates never hits 409 Conflict
        tg.delete_webhook(drop_pending_updates=False)
        tg.set_my_commands(BOT_COMMANDS)
        try:
            sync_telegram_profile_photo_if_needed(tg)
        except Exception:
            pass

        while not self._stop_event.is_set():
            if not self._bot_info:
                me = tg.get_me()
                if me.get("ok"):
                    self._bot_info = me.get("result") or {}
                    tg.delete_webhook(drop_pending_updates=False)
                    tg.set_my_commands(BOT_COMMANDS)
                    try:
                        sync_telegram_profile_photo_if_needed(tg)
                    except Exception:
                        pass
            res = tg.get_updates(offset=self._offset, timeout=poll_timeout)
            if not res.get("ok"):
                err_code = res.get("error_code")
                desc = str(res.get("description") or res.get("reason") or "Unknown polling error")
                self._last_error = f"HTTP {err_code}: {desc}" if err_code else desc
                if err_code in (401, 404):
                    print(f"[TGBOT] Fatal token error during polling: {self._last_error}")
                    break
                if err_code == 409:
                    tg.delete_webhook(drop_pending_updates=False)
                self._stop_event.wait(3.0)
                continue

            self._last_error = ""
            updates = res.get("result") or []
            for upd in updates:
                upd_id = upd.get("update_id")
                if isinstance(upd_id, int):
                    self._offset = upd_id + 1
                self._processed_updates += 1
                self._last_update_at = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                if self._executor:
                    self._executor.submit(self._safe_process_update, upd, token)
                else:
                    self._safe_process_update(upd, token)

        with self._lock:
            self._running = False

    def _safe_process_update(self, upd: Dict[str, Any], token: str) -> None:
        try:
            tg = TelegramBotClient(token=token)
            handle_telegram_update(upd, client=tg, send_reply=True)
        except Exception as exc:
            self._last_error = f"handler error: {exc}"
            print(f"[TGBOT] Update processing error: {exc}")

    def start(self) -> Dict[str, Any]:
        with self._lock:
            cfg = get_telegram_config()
            token = cfg.get("bot_token") or ""
            if not cfg.get("enabled"):
                return {"ok": False, "reason": "Telegram integration is disabled", "status": self.status()}
            if not token:
                return {"ok": False, "reason": "TELEGRAM_BOT_TOKEN not configured", "status": self.status()}
            if self._running and self._thread and self._thread.is_alive():
                return {"ok": True, "already_running": True, "status": self.status()}

            tg = TelegramBotClient(token=token)
            me: Dict[str, Any] = {}
            for attempt in range(3):
                me = tg.get_me()
                if me.get("ok") or me.get("error_code") in (401, 404):
                    break
                if attempt < 2:
                    time.sleep(1.0 * (attempt + 1))

            if not me.get("ok"):
                err = str(me.get("description") or me.get("reason") or "Failed Telegram getMe")
                self._last_error = err
                if me.get("error_code") in (401, 404):
                    return {"ok": False, "reason": err, "status": self.status()}
                print(f"[TGBOT] Transient getMe error at startup ({err}); starting poller with lazy retry...")
                self._bot_info = {}
            else:
                self._bot_info = me.get("result") or {}

            self._stop_event.clear()
            self._executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="tgbot-worker")
            self._running = True
            self._started_at = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            if me.get("ok"):
                self._last_error = ""
            self._thread = threading.Thread(
                target=self._run_loop,
                args=(token, int(cfg.get("poll_timeout") or 25)),
                daemon=True,
                name="tgbot-poller",
            )
            self._thread.start()
            uname = self._bot_info.get("username") or "bot"
            print(f"[TGBOT] Long-polling started for @{uname}")
            return {"ok": True, "started": True, "status": self.status()}

    def stop(self) -> Dict[str, Any]:
        thread_to_join: Optional[threading.Thread] = None
        exec_to_close: Optional[ThreadPoolExecutor] = None
        with self._lock:
            self._stop_event.set()
            thread_to_join = self._thread
            exec_to_close = self._executor
            self._thread = None
            self._executor = None
            self._running = False

        if thread_to_join and thread_to_join.is_alive():
            thread_to_join.join(timeout=2.0)
        if exec_to_close:
            try:
                exec_to_close.shutdown(wait=False)
            except Exception:
                pass
        return {"ok": True, "stopped": True, "status": self.status()}

    def restart(self) -> Dict[str, Any]:
        self.stop()
        return self.start()

    def status(self, verify_remote: bool = False) -> Dict[str, Any]:
        cfg = get_telegram_config()
        bot_info = dict(self._bot_info)
        webhook_info: Dict[str, Any] = {}

        if verify_remote and cfg.get("bot_token"):
            tg = TelegramBotClient(token=cfg["bot_token"])
            me = tg.get_me()
            if me.get("ok"):
                bot_info = me.get("result") or bot_info
                self._bot_info = dict(bot_info)
            elif me.get("description") or me.get("reason"):
                self._last_error = str(me.get("description") or me.get("reason"))
            wh = tg.get_webhook_info()
            if wh.get("ok"):
                webhook_info = wh.get("result") or {}

        username = str(bot_info.get("username") or "")
        return {
            "enabled": cfg["enabled"],
            "token_configured": cfg["token_configured"],
            "token_preview": cfg["token_preview"],
            "mode": cfg["mode"],
            "effective_mode": cfg["effective_mode"],
            "public_url": cfg["public_url"],
            "running": bool(self._running and self._thread and self._thread.is_alive()),
            "bot_id": bot_info.get("id"),
            "bot_username": username,
            "bot_first_name": bot_info.get("first_name") or "",
            "bot_link": f"https://t.me/{username}" if username else "",
            "webhook_url": webhook_info.get("url") or (
                f"{cfg['public_url']}/api/v1/bot/telegram/webhook" if cfg["effective_mode"] == "webhook" and cfg["public_url"] else ""
            ),
            "started_at": self._started_at,
            "processed_updates": self._processed_updates,
            "last_update_at": self._last_update_at,
            "last_error": self._last_error,
            "active_users_count": len(list_user_profiles()),
            "outbox": get_telegram_outbox(limit=5),
        }


runner = TelegramBotRunner()


def start_telegram_bot_if_configured() -> Dict[str, Any]:
    """
    Initialize Telegram bot automatically at server boot when a valid token is present:
    starts long-polling in `polling`/`auto(localhost)` mode or registers webhook if
    an HTTPS `TELEGRAM_PUBLIC_URL` is configured.
    """
    cfg = get_telegram_config()
    if not cfg["enabled"] or not cfg["token_configured"]:
        return {"ok": False, "skipped": True, "reason": "No TELEGRAM_BOT_TOKEN configured"}

    if cfg["effective_mode"] == "webhook" and cfg["public_url"].startswith("https://"):
        tg = TelegramBotClient(token=cfg["bot_token"])
        tg.set_my_commands(BOT_COMMANDS)
        try:
            sync_telegram_profile_photo_if_needed(tg)
        except Exception:
            pass
        wh_url = f"{cfg['public_url']}/api/v1/bot/telegram/webhook"
        res = tg.set_webhook(wh_url, secret_token=cfg.get("webhook_secret") or None)
        print(f"[TGBOT] Webhook registration ({wh_url}): ok={res.get('ok')}")
        return res

    return runner.start()


def stop_telegram_bot() -> Dict[str, Any]:
    return runner.stop()


def get_telegram_status(verify_remote: bool = False) -> Dict[str, Any]:
    return runner.status(verify_remote=verify_remote)


def main() -> None:
    res = start_telegram_bot_if_configured()
    if not res.get("ok"):
        print(f"[TGBOT] Cannot start polling: {res.get('reason') or res.get('description')}")
        return
    print("[TGBOT] Standalone Telegram bot active. Press Ctrl+C to stop.")
    try:
        while runner.status().get("running"):
            time.sleep(1.0)
    except KeyboardInterrupt:
        print("\n[TGBOT] Stopping...")
        stop_telegram_bot()


if __name__ == "__main__":
    main()
