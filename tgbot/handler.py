"""
tgbot/handler.py
================
Full conversational & multimedia Telegram update handler for MediVERSE Hospital.

Routes incoming Telegram messages (`text`, slash commands, `contact`, `photo`,
`document`, `voice`, `audio`) and `callback_query` inline button taps cleanly
through the shared MediVERSE guided intake & triage engine, Qwen clinical AI,
document scanner/storage, and instant QR/PDF receipt dispatcher.
"""

from __future__ import annotations

import asyncio
import datetime
import re
import threading
from typing import Any, Dict, Optional

from tgbot.client import TelegramBotClient
from tgbot.config import get_telegram_config
from tgbot.formatter import (
    build_reply_markup,
    format_departments_message,
    format_ticket_status_message,
)
from tgbot.storage import (
    build_telegram_session_id,
    get_or_create_active_telegram_session,
    get_user_profile,
    ingest_telegram_document,
    lookup_ticket_for_telegram,
    send_telegram_registration_package,
    sync_bot_session_db,
    upsert_user_profile,
)

_CALLBACK_TO_INPUT = {
    "intake:yes": "yes",
    "intake:no": "no",
    "intake:qwen": "ask qwen please give clinical advice and precautions",
    "intake:done": "done",
    "intake:skip": "skip",
    "intake:all_docs": "show all doctors",
    "intake:restart": "new registration",
}

_HELP_TEXT = (
    "**MediVERSE Telegram Assistant Guide**\n\n"
    "**Available Commands:**\n"
    "- `/start` or `/register` — Start or restart patient check-in\n"
    "- `/status [TOKEN or REG#]` — Track queue token or ticket status\n"
    "- `/doctors [department]` — View Available, Busy & Off-Duty doctors\n"
    "- `/departments` — Browse hospital departments\n"
    "- `/qwen <question>` — Ask Qwen AI for immediate clinical guidance\n"
    "- `/lang en` or `/lang hi` — Switch English / Hindi language preference\n"
    "- `/cancel` — Reset the current draft registration\n"
    "- `/help` — Show this command reference\n\n"
    "**Multimedia Supported:**\n"
    "- Send a **voice message** in English or Hindi anytime\n"
    "- Send a **photo or PDF** of any lab report, prescription, or ID card to attach it to your hospital visit\n"
    "- Tap inline buttons or share your phone contact directly when prompted."
)


def _run_coro_sync(coro):
    """Run an async coroutine cleanly whether or not the caller thread has an active event loop."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)

    box: Dict[str, Any] = {}

    def _runner():
        try:
            box["result"] = asyncio.run(coro)
        except Exception as exc:
            box["error"] = exc

    t = threading.Thread(target=_runner, daemon=True)
    t.start()
    t.join(timeout=15.0)
    if "error" in box:
        raise box["error"]
    return box.get("result")


def _extract_sender_name(user_obj: Dict[str, Any]) -> str:
    first = str(user_obj.get("first_name") or "").strip()
    last = str(user_obj.get("last_name") or "").strip()
    full = " ".join(p for p in (first, last) if p).strip()
    if full:
        return full
    uname = str(user_obj.get("username") or "").strip()
    return uname


def _sync_state_from_session(chat_id: str, sid: str, *, pdf_sent: Optional[bool] = None) -> None:
    try:
        from app.services.ai_voice.voice_service import get_session_data

        sdata = get_session_data(sid)
        intake = sdata.get("intake") or {}
        last_t = sdata.get("last_ticket") or {}
        stage = str(intake.get("stage") or "START")
        step = "done" if stage == "COMPLETED" else stage.lower()
        prof = get_user_profile(chat_id)
        reg_id = str(prof.get("reg_id") or "")
        upsert_user_profile(
            chat_id,
            active_session_id=sid,
            session_id=sid,
            reg_id=reg_id or None,
            patient_name=intake.get("patient_name"),
            phone=intake.get("patient_phone"),
            intake_stage=stage,
            last_ticket_id=last_t.get("ticket_id"),
            last_token=last_t.get("token_number"),
            last_reg_number=last_t.get("reg_number") or intake.get("reg_number"),
            pdf_sent=pdf_sent,
        )
        sync_bot_session_db(
            chat_id,
            session_id=sid,
            reg_id=reg_id or None,
            step=step,
            name=intake.get("patient_name"),
            phone=intake.get("patient_phone"),
            symptoms=intake.get("problem_text"),
            ticket_id=last_t.get("ticket_id"),
            token_number=last_t.get("token_number"),
            reg_number=last_t.get("reg_number") or intake.get("reg_number"),
            pdf_sent=pdf_sent,
        )
    except Exception:
        pass


def _telegram_main_menu_reply(reg_id: str, prefix: str = "", lang: str = "en", stage: str = "MAIN_MENU") -> str:
    id_banner = f"**Chat Reg ID:** `{reg_id}`\n" if reg_id else ""
    hi = str(lang or "").lower().startswith("hi")
    if stage == "ASK_LANGUAGE":
        return (
            f"{id_banner}{prefix}Welcome to **MediVERSE** — Developed by **pheonix14**\n\n"
            "Please choose your language / कृपया अपनी भाषा चुनें:"
        )
    if hi:
        return f"{id_banner}{prefix}**MediVERSE** में आपका स्वागत है — **pheonix14** द्वारा विकसित"
    return f"{id_banner}{prefix}Welcome to **MediVERSE** — Developed by **pheonix14**"


def _handle_command(
    *,
    chat_id: str,
    sid: str,
    command_raw: str,
    sender_name: str,
    profile: Dict[str, Any],
    origin: str,
) -> Dict[str, Any]:
    from app.services.ai_voice.intake_flow import _format_roster_reply, build_doctor_roster
    from app.services.ai_voice.voice_service import (
        _get_live_catalog,
        get_session_data,
        start_guided_greeting,
    )

    parts = command_raw.strip().split(maxsplit=1)
    cmd = parts[0].split("@", 1)[0].lower()
    arg = parts[1].strip() if len(parts) > 1 else ""
    lang = str(profile.get("lang") or "en")

    if cmd in ("/start", "/register", "/menu", "/reset", "/cancel"):
        cur_intake = get_session_data(sid).get("intake") or {}
        cur_stage = str(cur_intake.get("stage") or "START")
        # Guard: never destroy an active running session when user accidentally sends /start
        if cmd in ("/start", "/register") and cur_stage not in ("START", "MAIN_MENU", "COMPLETED", "ASK_LANGUAGE"):
            return {
                "reply": "Your session is already running — continuing right where you left off! Send your current reply or type `main menu` to exit.",
                "intake_stage": cur_stage,
                "reg_id": str(profile.get("reg_id") or ""),
                "session_id": sid,
                "backend": "scripted:session-preserved",
                "quick_replies": [{"label": "Main Menu", "value": "main menu", "variant": "secondary"}],
            }
        res = start_guided_greeting(session_id=sid, lang=lang, reset=True)
        reg_id = str(profile.get("reg_id") or "")
        prefix = "Session reset cleanly.\n\n" if cmd in ("/cancel", "/reset") else ""
        st = str(res.get("intake_stage") or "ASK_LANGUAGE")
        reply_text = _telegram_main_menu_reply(reg_id, prefix=prefix, lang=lang, stage=st)
        _sync_state_from_session(chat_id, sid)
        return {
            "reply": reply_text,
            "intake_stage": res.get("intake_stage") or "MAIN_MENU",
            "reg_id": reg_id,
            "session_id": sid,
            "action": res.get("action"),
            "action_data": res.get("action_data"),
            "quick_replies": res.get("quick_replies"),
            "backend": res.get("backend", "scripted:main-menu"),
            "is_welcome": cmd in ("/start", "/register", "/menu"),
        }

    if cmd == "/help":
        return {"reply": _HELP_TEXT, "intake_stage": profile.get("intake_stage"), "backend": "tgbot:help"}

    if cmd == "/lang":
        new_lang = "hi" if arg.lower().startswith(("hi", "hin")) else "en"
        upsert_user_profile(chat_id, lang=new_lang)
        msg = (
            "Language updated to **Hindi / Hinglish**. Send `/register` or continue your message!"
            if new_lang == "hi"
            else "Language updated to **English**. Send `/register` or continue chatting!"
        )
        return {"reply": msg, "intake_stage": profile.get("intake_stage"), "backend": "tgbot:lang"}

    if cmd == "/departments":
        depts, _, _ = _get_live_catalog()
        return {
            "reply": format_departments_message(depts),
            "intake_stage": profile.get("intake_stage"),
            "backend": "tgbot:departments",
        }

    if cmd == "/doctors":
        from app.services.ai_voice.voice_service import generate_voice_response
        sdata = get_session_data(sid)
        sdata["intake"] = {**(sdata.get("intake") or {}), "stage": "MAIN_MENU"}
        res = generate_voice_response(
            sid,
            f"check doctors {arg}".strip() if arg else "3",
            screen_context={"page": "telegram_bot", "channel": "telegram", "origin": origin},
        )
        return res

    if cmd == "/status":
        from app.services.ai_voice.voice_service import generate_voice_response
        sdata = get_session_data(sid)
        sdata["intake"] = {**(sdata.get("intake") or {}), "stage": "MAIN_MENU"}
        res = generate_voice_response(
            sid,
            f"status {arg}".strip() if arg else "2",
            screen_context={"page": "telegram_bot", "channel": "telegram", "origin": origin, "patient_phone": profile.get("phone") or ""},
        )
        return res

    if cmd in ("/pdf", "/receipt"):
        ticket = lookup_ticket_for_telegram(chat_id, arg)
        if not ticket:
            return {
                "reply": "No completed ticket found yet to generate your PDF receipt. Send `/register` to book one!",
                "intake_stage": profile.get("intake_stage"),
                "backend": "tgbot:pdf-missing",
            }
        t_dict = ticket.model_dump() if hasattr(ticket, "model_dump") else dict(ticket.__dict__)
        promo = str(t_dict.get("promotion_note") or "")
        reg_no = promo.split("REG#", 1)[1].strip()[:4] if "REG#" in promo else ""
        t_dict["reg_number"] = reg_no
        return {
            "reply": f"Sending your official User PDF Receipt for token **{t_dict.get('token_number')}**...",
            "action": "SEND_PDF",
            "action_data": t_dict,
            "intake_stage": profile.get("intake_stage") or "COMPLETED",
            "backend": "tgbot:pdf",
        }

    if cmd == "/qwen":
        if not arg:
            return {
                "reply": "Please write your health question after `/qwen` (e.g. `/qwen high fever precautions`).",
                "intake_stage": profile.get("intake_stage"),
                "backend": "tgbot:qwen-prompt",
            }
        from app.services.ai_voice.intake_flow import _invoke_qwen_solution
        from app.services.ai_voice.medical_classifier import classify as medical_classify

        sdata = get_session_data(sid)
        intake = sdata.get("intake") or {}
        depts, docs, _ = _get_live_catalog()
        cls = medical_classify(arg)
        dept_id = cls.get("dept_id") or intake.get("dept_id") or "dep_gen"
        dept_name = cls.get("department") or intake.get("department") or "General Medicine"
        sol, btag = _invoke_qwen_solution(
            problem_text=intake.get("problem_text") or arg,
            user_query=arg,
            dept_id=dept_id,
            department=dept_name,
            patient_name=intake.get("patient_name") or sender_name or "Patient",
            depts=depts,
            docs=docs,
            history=[],
            lang=lang,
        )
        return {
            "reply": sol,
            "intake_stage": intake.get("stage"),
            "backend": btag,
        }

    return {"reply": _HELP_TEXT, "intake_stage": profile.get("intake_stage"), "backend": "tgbot:unknown-cmd"}


def _run_text_through_assistant(
    *,
    chat_id: str,
    sid: str,
    text: str,
    sender_name: str,
    profile: Dict[str, Any],
    origin: str,
    tg: TelegramBotClient,
    send_reply: bool,
) -> Dict[str, Any]:
    from app.services.ai_voice.voice_service import get_session_data, generate_voice_response, start_guided_greeting
    from rekovbot.brand_assets import (
        ensure_welcome_greeting_text,
        get_ai_avatar_path,
        is_welcome_or_start_message,
    )

    before_intake = get_session_data(sid).get("intake") or {}
    before_stage = str(before_intake.get("stage") or "START")
    lang = str(profile.get("lang") or "en")
    is_greet_or_start = is_welcome_or_start_message(text)

    if text.startswith("/"):
        res = _handle_command(
            chat_id=chat_id,
            sid=sid,
            command_raw=text,
            sender_name=sender_name,
            profile=profile,
            origin=origin,
        )
    elif is_greet_or_start and (
        before_stage in ("START", "MAIN_MENU", "COMPLETED", "ASK_LANGUAGE")
        or (before_stage == "ASK_NAME" and not before_intake.get("patient_name"))
    ):
        res = start_guided_greeting(session_id=sid, lang=lang, reset=True)
        reg_id = str(profile.get("reg_id") or "")
        st = str(res.get("intake_stage") or "ASK_LANGUAGE")
        res = {**res, "reply": _telegram_main_menu_reply(reg_id, lang=lang, stage=st), "is_welcome": True}
        _sync_state_from_session(chat_id, sid)
    else:
        screen_ctx = {
            "page": "telegram_bot",
            "channel": "telegram",
            "origin": origin,
            "patient_phone": profile.get("phone") or "",
            "patient_name": profile.get("patient_name") or sender_name or "",
        }
        res = generate_voice_response(sid, text, screen_context=screen_ctx)
        _sync_state_from_session(chat_id, sid)

    intake_stage = res.get("intake_stage")
    action = res.get("action")
    action_data = res.get("action_data")
    reply_text = str(res.get("reply") or "").strip()
    try:
        from app.services.ai_voice.voice_service import get_session_data
        cur_lang = str((get_session_data(sid).get("intake") or {}).get("lang") or lang or "en")
        if cur_lang in ("en", "hi") and cur_lang != lang:
            lang = cur_lang
            upsert_user_profile(chat_id, lang=lang)
    except Exception:
        pass
    if intake_stage in ("MAIN_MENU", "ASK_LANGUAGE") and ("1." in reply_text or "choose your language" in reply_text.lower()):
        reply_text = _telegram_main_menu_reply(str(profile.get("reg_id") or ""), lang=lang, stage=str(intake_stage))

    should_send_welcome_photo = bool(
        res.get("is_welcome")
        or (
            is_greet_or_start
            and res.get("backend") != "scripted:session-preserved"
            and str(intake_stage or "") in ("MAIN_MENU", "START", "ASK_NAME", "ASK_LANGUAGE")
        )
    )
    if should_send_welcome_photo:
        reply_text = ensure_welcome_greeting_text(reply_text, lang=lang)
    avatar_path = get_ai_avatar_path() if should_send_welcome_photo else None

    if intake_stage == "UPLOAD_DOCS_QR" and "right here in Telegram" not in reply_text:
        reply_text += "\n\nTip: You can reply right here in Telegram with a **photo or PDF** of your report, then tap **Done Uploading**."

    dispatch_res: Optional[Dict[str, Any]] = None
    if action == "TICKET_CANCELLED":
        try:
            from tgbot.storage import clear_ticket_from_telegram_user
            purged_id = str((action_data or {}).get("ticket_id") or "") if isinstance(action_data, dict) else ""
            clear_ticket_from_telegram_user(chat_id, purged_id)
        except Exception:
            pass
    if action in ("BOOK_TICKET", "SEND_PDF") and isinstance(action_data, dict):
        dispatch_res = send_telegram_registration_package(
            chat_id=chat_id,
            ticket=action_data,
            session_id=sid,
            reg_number=str(action_data.get("reg_number") or ""),
            client=tg if send_reply else TelegramBotClient(token=""),
        )
        res["telegram_dispatch"] = dispatch_res
        pdf_ok = any(
            isinstance(r, dict) and r.get("type") == "receipt_pdf" and r.get("ok")
            for r in (dispatch_res.get("attachment_results") or [])
        )
        _sync_state_from_session(chat_id, sid, pdf_sent=pdf_ok)

    markup = build_reply_markup(
        intake_stage=intake_stage,
        action=action,
        action_data=action_data if isinstance(action_data, dict) else None,
        quick_replies=res.get("quick_replies") if isinstance(res.get("quick_replies"), list) else None,
        public_url=origin,
        lang=lang,
    )

    welcome_photo_res: Optional[Dict[str, Any]] = None
    if send_reply and tg.is_configured and reply_text:
        # Clear sticky Contact reply keyboard when leaving ASK_PHONE toward non-inline text turns
        if before_stage == "ASK_PHONE" and intake_stage != "ASK_PHONE" and markup is None:
            markup = {"remove_keyboard": True}
        elif before_stage == "ASK_PHONE" and intake_stage != "ASK_PHONE" and isinstance(markup, dict) and "inline_keyboard" in markup:
            note = "Phone number saved." if intake_stage in ("ASK_GENDER", "REVIEW_DETAILS") else "Returning..."
            tg.send_message(chat_id, note, reply_markup={"remove_keyboard": True})

        sent_photo_ok = False
        if should_send_welcome_photo and avatar_path is not None and avatar_path.is_file():
            photo_markup = None if (isinstance(markup, dict) and markup.get("remove_keyboard")) else markup
            welcome_photo_res = tg.send_photo(chat_id, avatar_path, caption=reply_text, reply_markup=photo_markup)
            sent_photo_ok = bool(isinstance(welcome_photo_res, dict) and welcome_photo_res.get("ok"))
        if not sent_photo_ok:
            tg.send_message(chat_id, reply_text, reply_markup=markup)

    return {
        "handled": True,
        "chat_id": chat_id,
        "session_id": sid,
        "reg_id": profile.get("reg_id"),
        "reply": reply_text,
        "intake_stage": intake_stage,
        "action": action,
        "action_data": action_data,
        "quick_replies": res.get("quick_replies"),
        "backend": res.get("backend"),
        "telegram_dispatch": dispatch_res,
        "reply_markup": markup,
        "welcome_photo_sent": bool(should_send_welcome_photo and avatar_path is not None),
        "welcome_photo_path": str(avatar_path) if (should_send_welcome_photo and avatar_path is not None) else None,
        "welcome_photo_dispatch": welcome_photo_res,
    }


def _handle_media_message(
    *,
    message: Dict[str, Any],
    chat_id: str,
    sid: str,
    sender_name: str,
    profile: Dict[str, Any],
    origin: str,
    tg: TelegramBotClient,
    send_reply: bool,
) -> Dict[str, Any]:
    from app.services.ai_voice.voice_service import get_session_data

    sdata = get_session_data(sid)
    intake = sdata.setdefault("intake", {})
    curr_stage = str(intake.get("stage") or "START")

    # 1. Shared Telegram Contact -> feed phone digits directly
    if message.get("contact"):
        raw_phone = str((message["contact"] or {}).get("phone_number") or "")
        digits = re.sub(r"\D", "", raw_phone)
        last10 = digits[-10:] if len(digits) >= 10 else digits
        if last10:
            upsert_user_profile(chat_id, phone=last10)
            return _run_text_through_assistant(
                chat_id=chat_id,
                sid=sid,
                text=last10,
                sender_name=sender_name,
                profile=get_user_profile(chat_id),
                origin=origin,
                tg=tg,
                send_reply=send_reply,
            )

    # 2. Voice / Audio note -> STT -> intake flow
    voice_obj = message.get("voice") or message.get("audio")
    if isinstance(voice_obj, dict) and voice_obj.get("file_id"):
        if not tg.is_configured:
            reply = "Voice message received, but TELEGRAM_BOT_TOKEN is not configured to download audio."
            return {"handled": True, "chat_id": chat_id, "session_id": sid, "reply": reply}

        raw_bytes, dl_name = tg.download_file_by_id(str(voice_obj["file_id"]))
        if not raw_bytes:
            reply = "I couldn't download that voice message. Could you try sending it again or typing?"
            if send_reply:
                tg.send_message(chat_id, reply)
            return {"handled": True, "chat_id": chat_id, "session_id": sid, "reply": reply}

        try:
            from app.services.ai_voice.stt_service import decode_audio_to_pcm16k, transcribe_pcm_hybrid

            pcm = decode_audio_to_pcm16k(raw_bytes, dl_name or "voice.ogg")
            transcript, engine = _run_coro_sync(
                transcribe_pcm_hybrid(pcm, lang=str(profile.get("lang") or "auto"), use_google=True)
            )
            clean_txt = (transcript or "").strip()
        except Exception as exc:
            clean_txt = ""
            engine = f"error:{exc}"

        if not clean_txt:
            reply = "I couldn't hear clear words in that voice note. Please speak clearly or type your message."
            if send_reply:
                tg.send_message(chat_id, reply)
            return {"handled": True, "chat_id": chat_id, "session_id": sid, "reply": reply, "stt_engine": engine}

        if send_reply and tg.is_configured:
            tg.send_message(chat_id, f"Heard ({engine}): `{clean_txt}`")
        res = _run_text_through_assistant(
            chat_id=chat_id,
            sid=sid,
            text=clean_txt,
            sender_name=sender_name,
            profile=profile,
            origin=origin,
            tg=tg,
            send_reply=send_reply,
        )
        res["voice_transcript"] = clean_txt
        res["stt_engine"] = engine
        return res

    # 3. Photo / Document (PDF or image) -> Receipt QR status decoder OR server document store
    doc_obj = message.get("document")
    photo_list = message.get("photo")
    file_id = ""
    filename = ""
    mime_type = ""

    if isinstance(doc_obj, dict) and doc_obj.get("file_id"):
        file_id = str(doc_obj["file_id"])
        filename = str(doc_obj.get("file_name") or f"telegram_doc_{datetime.datetime.now().strftime('%H%M%S')}.pdf")
        mime_type = str(doc_obj.get("mime_type") or "")
    elif isinstance(photo_list, list) and photo_list:
        largest = photo_list[-1]
        file_id = str(largest.get("file_id") or "")
        filename = f"telegram_photo_{datetime.datetime.now().strftime('%H%M%S')}.jpg"
        mime_type = "image/jpeg"

    if file_id:
        if not tg.is_configured:
            return {
                "handled": True,
                "chat_id": chat_id,
                "session_id": sid,
                "reply": "Cannot download Telegram media while TELEGRAM_BOT_TOKEN is unset.",
            }
        raw_bytes, dl_name = tg.download_file_by_id(file_id)
        if not raw_bytes:
            reply = "Failed to download that file from Telegram. Please try sending it again."
            if send_reply:
                tg.send_message(chat_id, reply)
            return {"handled": True, "chat_id": chat_id, "session_id": sid, "reply": reply}

        if not filename and dl_name:
            filename = dl_name

        from app.services.ai_voice.voice_service import handle_chat_file_upload

        upload_res = handle_chat_file_upload(
            session_id=sid,
            file_bytes=raw_bytes,
            filename=filename,
            content_type=mime_type,
            purpose="status_receipt" if curr_stage in ("STATUS_WAIT_RECEIPT", "STATUS_ACTIVE") else "auto",
            screen_context={
                "page": "telegram_bot",
                "channel": "telegram",
                "patient_phone": profile.get("phone") or "",
                "patient_name": intake.get("patient_name") or sender_name or "",
            },
        )
        _sync_state_from_session(chat_id, sid)
        reply = str(upload_res.get("reply") or "File received!")
        next_stage = str(upload_res.get("intake_stage") or curr_stage)
        markup = build_reply_markup(
            intake_stage=next_stage,
            action=upload_res.get("action"),
            action_data=upload_res.get("action_data") if isinstance(upload_res.get("action_data"), dict) else None,
            quick_replies=upload_res.get("quick_replies") if isinstance(upload_res.get("quick_replies"), list) else None,
            public_url=origin,
            lang=str(profile.get("lang") or "en"),
        )
        if send_reply and tg.is_configured:
            tg.send_message(chat_id, reply, reply_markup=markup)

        caption = str(message.get("caption") or "").strip()
        if caption and next_stage not in ("STATUS_WAIT_RECEIPT", "STATUS_ACTIVE"):
            _run_text_through_assistant(
                chat_id=chat_id,
                sid=sid,
                text=caption,
                sender_name=sender_name,
                profile=profile,
                origin=origin,
                tg=tg,
                send_reply=send_reply,
            )

        return {
            "handled": True,
            "chat_id": chat_id,
            "session_id": sid,
            "reply": reply,
            "action": upload_res.get("action"),
            "action_data": upload_res.get("action_data"),
            "uploaded_document": upload_res.get("uploaded_document"),
            "quick_replies": upload_res.get("quick_replies"),
            "intake_stage": next_stage,
            "reply_markup": markup,
        }

    return {"handled": False, "reason": "no_supported_content", "chat_id": chat_id}


def handle_telegram_update(
    update: Dict[str, Any],
    *,
    client: Optional[TelegramBotClient] = None,
    origin_override: Optional[str] = None,
    send_reply: bool = True,
) -> Dict[str, Any]:
    """
    Process a single Telegram Bot API `Update` object (`message` or `callback_query`).
    """
    if not isinstance(update, dict):
        return {"handled": False, "reason": "invalid_update"}

    cfg = get_telegram_config()
    tg = client or TelegramBotClient(token=cfg.get("bot_token") or "")
    origin = (origin_override or cfg.get("public_url") or "http://localhost:3000").rstrip("/")

    # Handle inline keyboard callbacks cleanly
    if isinstance(update.get("callback_query"), dict):
        cq = update["callback_query"]
        cq_id = str(cq.get("id") or "")
        data = str(cq.get("data") or "").strip()
        msg = cq.get("message") or {}
        chat = msg.get("chat") or {}
        chat_id = str(chat.get("id") or "").strip()
        from_user = cq.get("from") or {}
        sender_name = _extract_sender_name(from_user)

        if send_reply and tg.is_configured and cq_id:
            tg.answer_callback_query(cq_id)

        if not chat_id or not data:
            return {"handled": False, "reason": "empty_callback"}

        sid, _, profile = get_or_create_active_telegram_session(
            chat_id,
            force_new=(data == "intake:restart"),
            username=from_user.get("username"),
            telegram_name=sender_name,
        )

        if data.startswith("intake:val:"):
            mapped_text = data.split("intake:val:", 1)[1].strip()
        elif data.startswith("intake:pick:"):
            mapped_text = data.split("intake:pick:", 1)[1].strip()
        elif data.startswith("intake:gender:"):
            mapped_text = data.split("intake:gender:", 1)[1].strip()
        elif data.startswith("cmd:cancel:"):
            mapped_text = f"cancel {data.split('cmd:cancel:', 1)[1].strip()}"
        elif data == "cmd:menu":
            mapped_text = "main menu"
        elif data == "cmd:status":
            mapped_text = "/status"
        elif data == "cmd:pdf":
            mapped_text = "/pdf"
        elif data == "cmd:doctors":
            mapped_text = "/doctors"
        elif data == "cmd:lang:hi":
            mapped_text = "/lang hi"
        elif data == "cmd:lang:en":
            mapped_text = "/lang en"
        elif data == "intake:restart":
            mapped_text = "/register"
        else:
            mapped_text = _CALLBACK_TO_INPUT.get(data, data)

        if send_reply and tg.is_configured:
            tg.send_chat_action(chat_id, "typing")

        return _run_text_through_assistant(
            chat_id=chat_id,
            sid=sid,
            text=mapped_text,
            sender_name=sender_name,
            profile=profile,
            origin=origin,
            tg=tg,
            send_reply=send_reply,
        )

    message = update.get("message")
    if not isinstance(message, dict):
        return {"handled": False, "reason": "non_message_update"}

    chat = message.get("chat") or {}
    chat_id = str(chat.get("id") or "").strip()
    if not chat_id:
        return {"handled": False, "reason": "missing_chat_id"}

    chat_type = str(chat.get("type") or "private").lower()
    if chat_type not in ("private", ""):
        if send_reply and tg.is_configured:
            tg.send_message(chat_id, "For patient privacy, please start a private chat with me directly to register.")
        return {"handled": False, "reason": f"group_chat_ignored:{chat_type}"}

    from_user = message.get("from") or {}
    if from_user.get("is_bot"):
        return {"handled": False, "reason": "ignore_bot_sender"}

    sender_name = _extract_sender_name(from_user)
    text = str(message.get("text") or "").strip()

    start_param: Optional[str] = None
    wants_fresh = False
    existing_prof = get_user_profile(chat_id)
    existing_stage = str(existing_prof.get("intake_stage") or "START")
    has_active_session = existing_stage not in ("", "START", "MAIN_MENU", "COMPLETED", "ASK_LANGUAGE")
    if text.startswith("/"):
        parts = text.split(maxsplit=1)
        cmd_head = parts[0].split("@", 1)[0].lower()
        start_param = parts[1].strip() if len(parts) > 1 else None
        if cmd_head in ("/reset", "/cancel") or start_param:
            wants_fresh = True
        elif cmd_head in ("/start", "/register") and not has_active_session:
            wants_fresh = True
    elif text.lower() in ("new registration", "start over") or (text.lower() in ("start", "restart") and not has_active_session):
        wants_fresh = True

    sid, _, profile = get_or_create_active_telegram_session(
        chat_id,
        force_new=wants_fresh,
        start_param=start_param,
        username=from_user.get("username"),
        telegram_name=sender_name,
    )

    if send_reply and tg.is_configured:
        tg.send_chat_action(chat_id, "typing")

    if text:
        return _run_text_through_assistant(
            chat_id=chat_id,
            sid=sid,
            text=text,
            sender_name=sender_name,
            profile=profile,
            origin=origin,
            tg=tg,
            send_reply=send_reply,
        )

    return _handle_media_message(
        message=message,
        chat_id=chat_id,
        sid=sid,
        sender_name=sender_name,
        profile=profile,
        origin=origin,
        tg=tg,
        send_reply=send_reply,
    )
