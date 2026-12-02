"""
tgbot/client.py
===============
Synchronous thread-safe Telegram Bot API client over HTTPS REST endpoints.

Supports `getMe`, `getUpdates` long-polling, webhook setup/removal,
HTML-safe message chunking with automatic plain-text fallback, inline keyboards,
QR/photo uploads, PDF/document uploads, callback query acks, and file downloads.
"""

from __future__ import annotations

import json
import mimetypes
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests

from tgbot.config import get_telegram_config
from tgbot.formatter import markdown_to_telegram_html, split_telegram_text

TELEGRAM_API_BASE = "https://api.telegram.org"


class TelegramBotClient:
    """HTTP client for Telegram Bot API operations."""

    def __init__(self, token: Optional[str] = None, timeout: float = 12.0):
        cfg = get_telegram_config()
        self.token = (token if token is not None else cfg.get("bot_token") or "").strip()
        self.timeout = timeout
        self._session = requests.Session()

    @property
    def is_configured(self) -> bool:
        return bool(self.token and ":" in self.token)

    def _endpoint(self, method: str) -> str:
        return f"{TELEGRAM_API_BASE}/bot{self.token}/{method}"

    def _request(
        self,
        method: str,
        *,
        json_payload: Optional[Dict[str, Any]] = None,
        data: Optional[Dict[str, Any]] = None,
        files: Optional[Dict[str, Any]] = None,
        timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        if not self.is_configured:
            return {"ok": False, "skipped": True, "reason": "TELEGRAM_BOT_TOKEN not configured"}
        try:
            resp = self._session.post(
                self._endpoint(method),
                json=json_payload,
                data=data,
                files=files,
                timeout=timeout or self.timeout,
            )
            payload = resp.json() if resp.content else {}
            if not isinstance(payload, dict):
                payload = {"ok": False, "description": resp.text[:300]}
            if not payload.get("ok"):
                payload.setdefault("error_code", resp.status_code)
            return payload
        except requests.RequestException as exc:
            return {"ok": False, "reason": "network_error", "description": str(exc)}
        except Exception as exc:
            return {"ok": False, "reason": "unexpected_error", "description": str(exc)}

    def get_me(self) -> Dict[str, Any]:
        return self._request("getMe", timeout=8.0)

    def delete_webhook(self, drop_pending_updates: bool = False) -> Dict[str, Any]:
        return self._request(
            "deleteWebhook",
            json_payload={"drop_pending_updates": bool(drop_pending_updates)},
            timeout=8.0,
        )

    def set_webhook(
        self,
        url: str,
        secret_token: Optional[str] = None,
        allowed_updates: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "url": url,
            "allowed_updates": allowed_updates or ["message", "callback_query"],
        }
        if secret_token:
            payload["secret_token"] = secret_token
        return self._request("setWebhook", json_payload=payload, timeout=10.0)

    def get_webhook_info(self) -> Dict[str, Any]:
        return self._request("getWebhookInfo", timeout=8.0)

    def set_my_commands(self, commands: List[Dict[str, str]]) -> Dict[str, Any]:
        return self._request("setMyCommands", json_payload={"commands": commands}, timeout=8.0)

    def set_my_profile_photo(self, photo_path: str | Path) -> Dict[str, Any]:
        """Set the bot's own Telegram profile photo via Bot API `setMyProfilePhoto` static upload."""
        path = Path(photo_path)
        if not path.is_file():
            return {"ok": False, "reason": "file_not_found", "path": str(path)}
        mime, _ = mimetypes.guess_type(path.name)
        if not mime or not mime.startswith("image/"):
            mime = "image/jpeg" if path.suffix.lower() in (".jpg", ".jpeg") else "image/png"
        photo_descriptor = json.dumps({"type": "static", "photo": "attach://avatar"})
        with path.open("rb") as fh:
            return self._request(
                "setMyProfilePhoto",
                data={"photo": photo_descriptor},
                files={"avatar": (path.name, fh, mime)},
                timeout=20.0,
            )

    def get_updates(
        self,
        *,
        offset: Optional[int] = None,
        timeout: int = 25,
        allowed_updates: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "timeout": timeout,
            "allowed_updates": allowed_updates or ["message", "callback_query"],
        }
        if offset is not None:
            payload["offset"] = offset
        return self._request("getUpdates", json_payload=payload, timeout=float(timeout) + 8.0)

    def send_chat_action(self, chat_id: str | int, action: str = "typing") -> Dict[str, Any]:
        return self._request(
            "sendChatAction",
            json_payload={"chat_id": str(chat_id), "action": action},
            timeout=4.0,
        )

    def answer_callback_query(
        self,
        callback_query_id: str,
        text: str = "",
        show_alert: bool = False,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"callback_query_id": callback_query_id, "show_alert": show_alert}
        if text:
            payload["text"] = text[:180]
        return self._request("answerCallbackQuery", json_payload=payload, timeout=5.0)

    def send_message(
        self,
        chat_id: str | int,
        text: str,
        *,
        reply_markup: Optional[Dict[str, Any]] = None,
        disable_web_page_preview: bool = True,
    ) -> Dict[str, Any]:
        """
        Send text converted safely to Telegram HTML across chunk boundaries.
        Automatically retries a chunk without `parse_mode` if entity parsing fails.
        """
        chunks = split_telegram_text(text)
        last_res: Dict[str, Any] = {"ok": False, "description": "Empty message"}

        for idx, chunk in enumerate(chunks):
            is_last = idx == len(chunks) - 1
            html_chunk = markdown_to_telegram_html(chunk)
            payload: Dict[str, Any] = {
                "chat_id": str(chat_id),
                "text": html_chunk,
                "parse_mode": "HTML",
                "disable_web_page_preview": disable_web_page_preview,
            }
            if is_last and reply_markup is not None:
                payload["reply_markup"] = reply_markup

            res = self._request("sendMessage", json_payload=payload, timeout=10.0)
            if not res.get("ok") and res.get("error_code") == 400:
                plain_payload: Dict[str, Any] = {
                    "chat_id": str(chat_id),
                    "text": chunk.replace("**", ""),
                    "disable_web_page_preview": disable_web_page_preview,
                }
                if is_last and reply_markup is not None:
                    plain_payload["reply_markup"] = reply_markup
                res = self._request("sendMessage", json_payload=plain_payload, timeout=10.0)
            last_res = res
        return last_res

    def send_photo(
        self,
        chat_id: str | int,
        photo_path: str | Path,
        *,
        caption: str = "",
        reply_markup: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        path = Path(photo_path)
        if not path.is_file():
            return {"ok": False, "reason": "file_not_found", "path": str(path)}

        data: Dict[str, Any] = {"chat_id": str(chat_id)}
        if caption:
            data["caption"] = markdown_to_telegram_html(caption[:950])
            data["parse_mode"] = "HTML"
        if reply_markup is not None:
            data["reply_markup"] = json.dumps(reply_markup)

        mime, _ = mimetypes.guess_type(path.name)
        if not mime or not mime.startswith("image/"):
            mime = "image/jpeg" if path.suffix.lower() in (".jpg", ".jpeg") else "image/png"

        with path.open("rb") as fh:
            res = self._request(
                "sendPhoto",
                data=data,
                files={"photo": (path.name, fh, mime)},
                timeout=20.0,
            )
        if not res.get("ok") and res.get("error_code") == 400 and "parse_mode" in data:
            data.pop("parse_mode", None)
            data["caption"] = caption.replace("**", "")[:950]
            with path.open("rb") as fh:
                res = self._request(
                    "sendPhoto",
                    data=data,
                    files={"photo": (path.name, fh, mime)},
                    timeout=20.0,
                )
        return res

    def send_document(
        self,
        chat_id: str | int,
        file_path: str | Path,
        *,
        caption: str = "",
        filename: Optional[str] = None,
        reply_markup: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        path = Path(file_path)
        if not path.is_file():
            return {"ok": False, "reason": "file_not_found", "path": str(path)}

        send_name = filename or path.name
        data: Dict[str, Any] = {"chat_id": str(chat_id)}
        if caption:
            data["caption"] = markdown_to_telegram_html(caption[:950])
            data["parse_mode"] = "HTML"
        if reply_markup is not None:
            data["reply_markup"] = json.dumps(reply_markup)

        with path.open("rb") as fh:
            res = self._request(
                "sendDocument",
                data=data,
                files={"document": (send_name, fh)},
                timeout=25.0,
            )
        if not res.get("ok") and res.get("error_code") == 400 and "parse_mode" in data:
            data.pop("parse_mode", None)
            data["caption"] = caption.replace("**", "")[:950]
            with path.open("rb") as fh:
                res = self._request(
                    "sendDocument",
                    data=data,
                    files={"document": (send_name, fh)},
                    timeout=25.0,
                )
        return res

    def download_file_by_id(self, file_id: str) -> Tuple[Optional[bytes], str]:
        """Resolve Telegram `file_id` via `getFile` and download its raw bytes."""
        info = self._request("getFile", json_payload={"file_id": file_id}, timeout=10.0)
        if not info.get("ok"):
            return None, ""
        result = info.get("result") or {}
        file_path = str(result.get("file_path") or "")
        if not file_path:
            return None, ""
        dl_url = f"{TELEGRAM_API_BASE}/file/bot{self.token}/{file_path}"
        try:
            resp = self._session.get(dl_url, timeout=25.0)
            if resp.status_code == 200:
                return resp.content, Path(file_path).name
        except Exception:
            pass
        return None, Path(file_path).name
