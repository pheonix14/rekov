from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any, Optional

from fpdf import FPDF
from PIL import Image, ImageDraw, ImageFont

from app.schemas.kiosk_schemas import QueueTicket, validate_patient_identity

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "data")
USER_DIR = os.path.join(DATA_DIR, "receipts_user")
OUR_DIR = os.path.join(DATA_DIR, "receiptsour")
QR_DIR = os.path.join(DATA_DIR, "qr_codes")

os.makedirs(USER_DIR, exist_ok=True)
os.makedirs(OUR_DIR, exist_ok=True)
os.makedirs(QR_DIR, exist_ok=True)

_receipt_write_lock = threading.RLock()

_BRAND_CRIMSON = (217, 22, 54)       # #D91636
_CIRCLE_ROSE = (225, 73, 98)         # rgba(255,255,255,0.22) over #D91636
_SUBTITLE_WHITE = (249, 214, 220)    # rgba(255,255,255,0.88) over #D91636
_MUTED_GREY = (119, 119, 119)        # #777777
_FOOTER_GREY = (102, 102, 102)       # #666666
_HAIRLINE_GREY = (240, 240, 240)     # #F0F0F0
_DASHED_GREY = (221, 221, 221)       # #DDDDDD


def _latin_safe(value: Any) -> str:
    txt = str(value if value is not None else "")
    replacements = {
        "\u2014": "-",
        "\u2013": "-",
        "\u2022": "|",
        "\u20b9": "Rs.",
        "\u2713": "OK",
        "\u2705": "[OK]",
    }
    for k, v in replacements.items():
        txt = txt.replace(k, v)
    return txt.encode("latin-1", errors="replace").decode("latin-1")


def _find_font_file(*candidates: str) -> Optional[str]:
    win_fonts = Path("C:/Windows/Fonts")
    linux_dirs = [
        Path("/usr/share/fonts/truetype/dejavu"),
        Path("/usr/share/fonts/truetype/liberation"),
        Path("/usr/share/fonts/truetype"),
    ]
    for name in candidates:
        p = win_fonts / name
        if p.is_file():
            return str(p)
        for d in linux_dirs:
            lp = d / name
            if lp.is_file():
                return str(lp)
    return None


def _load_pil_font(path: Optional[str], size: int, variation: Optional[str] = None) -> ImageFont.ImageFont:
    if path:
        try:
            f = ImageFont.truetype(path, size=size)
            if variation and hasattr(f, "set_variation_by_name"):
                try:
                    f.set_variation_by_name(variation)
                except Exception:
                    pass
            return f
        except Exception:
            pass
    fallback = _find_font_file("arial.ttf", "DejaVuSans.ttf")
    if fallback:
        try:
            return ImageFont.truetype(fallback, size=size)
        except Exception:
            pass
    return ImageFont.load_default()


def _ensure_static_condensed_ttf() -> Optional[str]:
    """Instantiate Bahnschrift Bold Condensed once as a static TTF for FPDF2 vector embedding."""
    bahn = _find_font_file("bahnschrift.ttf")
    if not bahn:
        return _find_font_file("ARIALNB.TTF", "DejaVuSans-Bold.ttf")
    cache_dir = Path(DATA_DIR) / "fonts"
    cached_ttf = cache_dir / "BahnschriftBoldCondensed.ttf"
    if cached_ttf.is_file() and cached_ttf.stat().st_size > 10_000:
        return str(cached_ttf)
    try:
        from fontTools.ttLib import TTFont
        from fontTools.varLib.instancer import instantiateVariableFont

        cache_dir.mkdir(parents=True, exist_ok=True)
        vf = TTFont(bahn)
        inst = instantiateVariableFont(vf, {"wght": 700, "wdth": 75})
        inst.save(str(cached_ttf))
        vf.close()
        inst.close()
        if cached_ttf.is_file() and cached_ttf.stat().st_size > 10_000:
            return str(cached_ttf)
    except Exception:
        pass
    return _find_font_file("ARIALNB.TTF", "DejaVuSans-Bold.ttf")


def _format_doctor_display(raw_doc: Optional[str]) -> str:
    doc = str(raw_doc or "").strip()
    if not doc:
        return "Duty Specialist"
    if doc.lower().startswith("dr.") or doc.lower().startswith("dr "):
        return doc
    return f"Dr. {doc}"


def _receipt_heading(ticket: QueueTicket) -> str:
    if getattr(ticket, "visit_verified", False):
        ver = int(getattr(ticket, "receipt_version", 1) or 1)
        return f"UPGRADED RECEIPT • v{ver}" if ver > 1 else "DOCTOR VISIT VERIFIED"
    return "CHECK-IN COMPLETE"


def _build_receipt_rows(ticket: QueueTicket) -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = [
        ("Reference ID", str(ticket.ticket_id or "")),
    ]
    if getattr(ticket, "visit_verified", False):
        rows.append(("Visit Status", "Verified Consultation"))
    base_fee = getattr(ticket, "base_fee", None)
    if base_fee is not None:
        rows.append(("Consultation Fee", f"Rs {float(base_fee):.0f}"))
    extra_items = getattr(ticket, "extra_items", None) or []
    for item in extra_items:
        if isinstance(item, dict):
            lbl = str(item.get("label") or item.get("name") or "Additional Charge")
            amt = float(item.get("amount") or 0.0)
            rows.append((lbl, f"Rs {amt:.0f}"))
    ver = int(getattr(ticket, "receipt_version", 1) or 1)
    if ver > 1 or extra_items:
        rows.append(("Total Amount", f"Rs {float(ticket.total_fee or 0.0):.0f}"))

    rows.extend([
        ("Patient", str(ticket.patient_name or "Patient")),
        ("Department", str(ticket.department_name or "General Medicine")),
        ("Doctor", _format_doctor_display(ticket.doctor_name)),
        ("Room", str(ticket.room_number or "Room 101")),
        ("Est. Call Time", str(ticket.estimated_call_time or "~5-10 mins")),
    ])
    return rows


def _qr_target_url(ticket: QueueTicket) -> str:
    tid = str(getattr(ticket, "ticket_id", "") or "").strip()
    try:
        from app.services.tunnel_service import get_public_origin
        origin = get_public_origin(fallback="http://localhost:3000")
    except Exception:
        origin = "http://localhost:3000"
    qr_target = getattr(ticket, "receipt_pdf_url", None) or f"{origin}/receipt/?id={tid}"
    if "receipt" not in str(qr_target) or (tid and tid not in str(qr_target)):
        qr_target = f"{origin}/receipt/?id={tid}"
    elif str(qr_target).startswith(("http://localhost", "http://127.0.0.1")) and origin.startswith("https://"):
        qr_target = f"{origin}/receipt/?id={tid}"
    return str(qr_target)


def ensure_ticket_qr_png(ticket: QueueTicket, *, force_refresh: bool = False) -> str:
    """Create (or reuse) a high-contrast QR PNG encoding the digital receipt URL for ticket lookup."""
    tid = str(getattr(ticket, "ticket_id", "") or "").strip()
    if not tid:
        return ""
    qr_path = os.path.join(QR_DIR, f"{tid}_qr.png")
    with _receipt_write_lock:
        if not force_refresh and os.path.isfile(qr_path) and os.path.getsize(qr_path) > 0:
            return qr_path
        try:
            import qrcode

            parent_dir = os.path.dirname(qr_path)
            if parent_dir:
                os.makedirs(parent_dir, exist_ok=True)
            qr = qrcode.QRCode(
                version=None,
                error_correction=qrcode.constants.ERROR_CORRECT_M,
                box_size=12,
                border=1,
            )
            qr.add_data(_qr_target_url(ticket))
            qr.make(fit=True)
            img = qr.make_image(fill_color="black", back_color="white").convert("RGB")
            tmp_qr = f"{qr_path}.tmp.{threading.get_ident()}"
            try:
                img.save(tmp_qr, format="PNG")
                os.replace(tmp_qr, qr_path)
            finally:
                if os.path.exists(tmp_qr):
                    try:
                        os.remove(tmp_qr)
                    except OSError:
                        pass
            return qr_path
        except Exception:
            return ""


def _resolve_ticket_schema(ticket: QueueTicket | dict) -> Optional[QueueTicket]:
    if isinstance(ticket, QueueTicket):
        return ticket
    tid = str(ticket.get("ticket_id") or "").strip() if isinstance(ticket, dict) else ""
    token = str(ticket.get("token_number") or "").strip() if isinstance(ticket, dict) else ""
    t_schema: Optional[QueueTicket] = None
    if tid:
        try:
            from app.services.queue_service import queue_service
            t_schema = queue_service.get_ticket(tid)
        except Exception:
            t_schema = None
    if t_schema is None and isinstance(ticket, dict) and tid:
        try:
            t_schema = QueueTicket(**{
                "ticket_id": tid,
                "token_number": token or tid,
                "department_id": str(ticket.get("department_id") or "dep_gen"),
                "department_name": str(ticket.get("department_name") or "General Medicine"),
                "doctor_id": ticket.get("doctor_id"),
                "doctor_name": str(ticket.get("doctor_name") or "Duty Specialist"),
                "room_number": str(ticket.get("room_number") or "Room 101"),
                "patient_name": str(ticket.get("patient_name") or "Patient"),
                "patient_phone": ticket.get("patient_phone"),
                "patient_age": ticket.get("patient_age"),
                "patient_gender": ticket.get("patient_gender"),
                "session_id": ticket.get("session_id"),
                "attached_docs": ticket.get("attached_docs") or [],
                "status": str(ticket.get("status") or "WAITING"),
                "priority_level": str(ticket.get("priority_level") or "STANDARD"),
                "triage_score": int(ticket.get("triage_score") or 1),
                "combos_selected": ticket.get("combos_selected") or [],
                "total_fee": float(ticket.get("total_fee") or 0.0),
                "created_at": str(ticket.get("created_at") or ""),
                "estimated_call_time": str(ticket.get("estimated_call_time") or "~5-10 mins"),
                "receipt_pdf_url": ticket.get("receipt_pdf_url"),
                "visit_verified": bool(ticket.get("visit_verified", False)),
                "verified_at": ticket.get("verified_at"),
                "verified_by": ticket.get("verified_by"),
                "receipt_version": int(ticket.get("receipt_version") or 1),
                "diagnosis": ticket.get("diagnosis"),
                "prescription": ticket.get("prescription"),
                "doctor_notes": ticket.get("doctor_notes"),
                "extra_items": ticket.get("extra_items") or [],
                "base_fee": ticket.get("base_fee"),
            })
        except Exception:
            t_schema = None
    return t_schema


def _draw_tracked_centered(
    draw: ImageDraw.ImageDraw,
    center_x: float,
    top_y: float,
    text: str,
    font: ImageFont.ImageFont,
    fill: tuple[int, int, int],
    tracking: float = 0.0,
) -> float:
    """Draw uppercase/tracked text cleanly centered around `center_x`; returns rendered width."""
    if not text:
        return 0.0
    if tracking <= 0:
        bbox = draw.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        draw.text((center_x - tw / 2.0 - bbox[0], top_y - bbox[1]), text, font=font, fill=fill)
        return float(tw)

    advances: list[float] = []
    for ch in text:
        adv = float(draw.textlength(ch, font=font))
        advances.append(adv)
    total_w = sum(advances) + tracking * max(0, len(text) - 1)
    x = center_x - total_w / 2.0
    # Compute consistent baseline offset across string
    full_bbox = draw.textbbox((0, 0), text, font=font)
    y_draw = top_y - full_bbox[1]
    for idx, ch in enumerate(text):
        draw.text((x, y_draw), ch, font=font, fill=fill)
        x += advances[idx] + tracking
    return total_w


def _fit_font_size(
    draw: ImageDraw.ImageDraw,
    text: str,
    font_path: Optional[str],
    max_width: float,
    start_size: int,
    min_size: int = 22,
    variation: Optional[str] = None,
) -> ImageFont.ImageFont:
    sz = start_size
    while sz > min_size:
        f = _load_pil_font(font_path, sz, variation=variation)
        if draw.textlength(text, font=f) <= max_width:
            return f
        sz -= 2
    return _load_pil_font(font_path, min_size, variation=variation)


def render_receipt_card_png(ticket: QueueTicket, filepath: Optional[str] = None) -> str:
    """
    Render the exact Kiosk DigitalTicketCard design ('CHECK-IN COMPLETE' red header +
    'YOUR TOKEN NUMBER' + bold condensed token + 2-column rows + dashed
    divider + crisp QR + 'SCAN QR TO OPEN THIS DIGITAL RECEIPT') to a retina PNG card.
    """
    tid = str(getattr(ticket, "ticket_id", "") or "").strip()
    out_path = filepath or os.path.join(USER_DIR, f"{tid}_card.png")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    qr_path = ensure_ticket_qr_png(ticket)

    bahn_path = _find_font_file("bahnschrift.ttf")
    font_cond_path = bahn_path or _find_font_file("ARIALNB.TTF", "arialbd.ttf", "DejaVuSans-Bold.ttf")
    cond_var = "Bold Condensed" if bahn_path else None
    font_bold_path = _find_font_file("segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf")
    font_reg_path = _find_font_file("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf")

    W = 1080
    PAD_X = 72
    INNER_W = W - PAD_X * 2
    H_HDR = 590

    rows = _build_receipt_rows(ticket)
    heading = _receipt_heading(ticket)
    token_str = str(ticket.token_number or tid or "")

    verified = bool(getattr(ticket, "visit_verified", False))
    verified_h = 126 if verified else 0

    diag = str(getattr(ticket, "diagnosis", None) or "").strip()
    rx = str(getattr(ticket, "prescription", None) or "").strip()
    notes = str(getattr(ticket, "doctor_notes", None) or "").strip()
    clinical_lines = []
    if diag:
        clinical_lines.append(("DIAGNOSIS", diag))
    if rx:
        clinical_lines.append(("PRESCRIPTION (Rx)", rx))
    if notes:
        clinical_lines.append(("DOCTOR ADVICE / NOTES", notes))
    clinical_h = (64 + sum(62 + 34 * max(1, (len(v) // 46) + 1) for _, v in clinical_lines)) if clinical_lines else 0

    ROW_H = 114
    TOKEN_TOP_PAD = 88
    TOKEN_BLOCK_H = 290
    ROWS_TOP_GAP = 42
    DASH_GAP_TOP = 18
    QR_SIZE = 328
    QR_TOP_GAP = 54
    CAPTION_TOP_GAP = 44
    BOTTOM_PAD = 82

    total_h = (
        H_HDR
        + TOKEN_TOP_PAD
        + TOKEN_BLOCK_H
        + (verified_h + 24 if verified else 0)
        + ROWS_TOP_GAP
        + len(rows) * ROW_H
        + (clinical_h + 28 if clinical_lines else 0)
        + DASH_GAP_TOP
        + QR_TOP_GAP
        + QR_SIZE
        + CAPTION_TOP_GAP
        + 36
        + BOTTOM_PAD
    )

    img = Image.new("RGB", (W, total_h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    # 1. Crimson top header + crisp white zig-zag serrated bottom edge (matches Kiosk DigitalTicketCard)
    tooth_h = 24
    draw.rectangle([0, 0, W, H_HDR - tooth_h], fill=_BRAND_CRIMSON)
    num_teeth = 16
    tooth_w = W / float(num_teeth)
    for ti in range(num_teeth):
        x0 = ti * tooth_w
        xm = x0 + tooth_w / 2.0
        x1 = x0 + tooth_w
        draw.polygon([(x0, H_HDR - tooth_h), (xm, H_HDR), (x1, H_HDR - tooth_h)], fill=_BRAND_CRIMSON)

    # Smooth 4x supersampled checkmark circle matching reference card
    c_r = 80
    c_scale = 4
    c_dim = c_r * 2 * c_scale
    circle_hi = Image.new("RGB", (c_dim, c_dim), _BRAND_CRIMSON)
    cd = ImageDraw.Draw(circle_hi)
    cd.ellipse([0, 0, c_dim - 1, c_dim - 1], fill=_CIRCLE_ROSE)
    cx0, cy0 = c_dim * 0.5, c_dim * 0.5 + 4 * c_scale
    p1 = (cx0 - 20 * c_scale, cy0 + 8 * c_scale)
    p2 = (cx0 - 6 * c_scale, cy0 + 25 * c_scale)
    p3 = (cx0 + 22 * c_scale, cy0 - 20 * c_scale)
    sw = int(5.5 * c_scale)
    cd.line([p1, p2, p3], fill=(255, 255, 255), width=sw)
    for px, py in (p1, p2, p3):
        er = sw / 2.0 - 0.5
        cd.ellipse([px - er, py - er, px + er, py + er], fill=(255, 255, 255))
    circle_lo = circle_hi.resize((c_r * 2, c_r * 2), Image.Resampling.LANCZOS)
    img.paste(circle_lo, (W // 2 - c_r, 88))

    f_hdr = _fit_font_size(draw, heading, font_cond_path, W - 120, 108, 52, variation=cond_var)
    _draw_tracked_centered(draw, W / 2.0, 316, heading, f_hdr, (255, 255, 255), tracking=2.0)

    f_sub = _load_pil_font(font_reg_path, 40)
    _draw_tracked_centered(draw, W / 2.0, 446, "Please take your ticket", f_sub, _SUBTITLE_WHITE, tracking=0.4)

    # 2. Token Number block
    y = H_HDR + TOKEN_TOP_PAD
    f_tok_lbl = _load_pil_font(font_bold_path, 28)
    _draw_tracked_centered(draw, W / 2.0, y, "YOUR TOKEN NUMBER", f_tok_lbl, _MUTED_GREY, tracking=6.5)

    y += 96
    f_tok = _fit_font_size(draw, token_str, font_cond_path, INNER_W, 186, 84, variation=cond_var)
    _draw_tracked_centered(draw, W / 2.0, y, token_str, f_tok, (0, 0, 0), tracking=1.5)
    y += TOKEN_BLOCK_H - 96

    # Optional verified doctor banner
    if verified:
        y += 8
        draw.rounded_rectangle([PAD_X, y, W - PAD_X, y + verified_h], radius=16, fill=(236, 253, 245), outline=(16, 185, 129), width=3)
        f_vb = _load_pil_font(font_bold_path, 28)
        f_vs = _load_pil_font(font_reg_path, 24)
        ver_no = int(getattr(ticket, "receipt_version", 1) or 1)
        draw.text((PAD_X + 24, y + 20), "VISIT VERIFIED BY DOCTOR", font=f_vb, fill=(6, 95, 70))
        vtxt = f"v{ver_no}"
        draw.text((W - PAD_X - 24 - draw.textlength(vtxt, font=f_vb), y + 20), vtxt, font=f_vb, fill=(6, 95, 70))
        vby = str(getattr(ticket, "verified_by", None) or _format_doctor_display(ticket.doctor_name))
        vat = str(getattr(ticket, "verified_at", None) or "").strip()
        sub_v = f"{vby} | {vat}" if vat else vby
        draw.text((PAD_X + 24, y + 66), sub_v, font=f_vs, fill=(4, 120, 87))
        y += verified_h + 16

    y += ROWS_TOP_GAP

    # 3. Clean 2-column rows
    f_lbl_row = _load_pil_font(font_reg_path, 35)
    for idx_r, (label, value) in enumerate(rows):
        lbl_txt = str(label)
        val_txt = str(value or "")
        lbl_w = draw.textlength(lbl_txt, font=f_lbl_row)
        max_val_w = INNER_W - lbl_w - 36
        f_val_row = _fit_font_size(draw, val_txt, font_bold_path, max_val_w, 35, 24)

        lbl_bbox = draw.textbbox((0, 0), lbl_txt, font=f_lbl_row)
        val_bbox = draw.textbbox((0, 0), val_txt, font=f_val_row)
        text_y_lbl = y + (ROW_H - (lbl_bbox[3] - lbl_bbox[1])) / 2.0 - lbl_bbox[1]
        text_y_val = y + (ROW_H - (val_bbox[3] - val_bbox[1])) / 2.0 - val_bbox[1]

        draw.text((PAD_X, text_y_lbl), lbl_txt, font=f_lbl_row, fill=_MUTED_GREY)
        val_w = draw.textlength(val_txt, font=f_val_row)
        draw.text((W - PAD_X - val_w, text_y_val), val_txt, font=f_val_row, fill=(0, 0, 0))

        if idx_r < len(rows) - 1 or clinical_lines:
            draw.rectangle([PAD_X, y + ROW_H - 2, W - PAD_X, y + ROW_H], fill=_HAIRLINE_GREY)
        y += ROW_H

    # Optional Clinical Consultation Record
    if clinical_lines:
        y += 28
        draw.rounded_rectangle([PAD_X, y, W - PAD_X, y + clinical_h], radius=16, fill=(248, 250, 252), outline=(203, 213, 225), width=2)
        cy = y + 22
        f_chdr = _load_pil_font(font_bold_path, 23)
        f_csub = _load_pil_font(font_bold_path, 24)
        f_cbody = _load_pil_font(font_reg_path, 26)
        draw.text((PAD_X + 24, cy), "CLINICAL CONSULTATION RECORD", font=f_chdr, fill=(71, 85, 105))
        cy += 40
        for heading_c, val_c in clinical_lines:
            draw.text((PAD_X + 24, cy), heading_c, font=f_csub, fill=(51, 65, 85))
            cy += 34
            draw.text((PAD_X + 24, cy), val_c[:120], font=f_cbody, fill=(15, 23, 42))
            cy += 48
        y += clinical_h

    # 4. Dashed separator line
    y += DASH_GAP_TOP
    dash_w = 22
    gap_w = 15
    dx = float(PAD_X)
    while dx < W - PAD_X:
        end_x = min(dx + dash_w, float(W - PAD_X))
        draw.rectangle([int(dx), int(y), int(end_x), int(y + 4)], fill=_DASHED_GREY)
        dx += dash_w + gap_w

    # 5. Crisp QR code + Footer caption
    y += QR_TOP_GAP
    if qr_path and os.path.isfile(qr_path):
        try:
            with Image.open(qr_path) as qim:
                q_rgb = qim.convert("RGB").resize((QR_SIZE, QR_SIZE), Image.Resampling.NEAREST)
                img.paste(q_rgb, ((W - QR_SIZE) // 2, int(y)))
        except Exception:
            pass

    y += QR_SIZE + CAPTION_TOP_GAP
    f_cap = _load_pil_font(font_bold_path, 27)
    _draw_tracked_centered(draw, W / 2.0, y, "SCAN QR TO OPEN THIS DIGITAL RECEIPT", f_cap, _FOOTER_GREY, tracking=2.4)

    parent_dir = os.path.dirname(out_path)
    if parent_dir:
        os.makedirs(parent_dir, exist_ok=True)
    tmp_out = f"{out_path}.tmp.{threading.get_ident()}"
    with _receipt_write_lock:
        try:
            img.save(tmp_out, format="PNG", optimize=True)
            os.replace(tmp_out, out_path)
        finally:
            if os.path.exists(tmp_out):
                try:
                    os.remove(tmp_out)
                except OSError:
                    pass
    return out_path


def _register_pdf_fonts(pdf: FPDF) -> tuple[str, str, str]:
    """Register matching TrueType fonts on FPDF when available, returning (cond, reg, bold)."""
    cond_p = _ensure_static_condensed_ttf()
    reg_p = _find_font_file("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf")
    bold_p = _find_font_file("segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf")
    cond_f = "helvetica"
    reg_f = "helvetica"
    bold_f = "helvetica"
    try:
        if cond_p:
            pdf.add_font("CardCond", "", cond_p)
            cond_f = "CardCond"
        if reg_p:
            pdf.add_font("CardReg", "", reg_p)
            reg_f = "CardReg"
        if bold_p:
            pdf.add_font("CardBold", "", bold_p)
            bold_f = "CardBold"
    except Exception:
        return "helvetica", "helvetica", "helvetica"
    return cond_f, reg_f, bold_f


def _generate_customer_card_pdf(ticket: QueueTicket, filepath: str) -> None:
    """
    Generate the Customer PDF receipt matching DigitalTicketCard ('CHECK-IN COMPLETE'
    crimson banner, vector checkmark, giant token, key-value rows, dashed line,
    and large sharp QR) at crisp portrait receipt dimensions.
    """
    qr_path = ensure_ticket_qr_png(ticket)
    rows = _build_receipt_rows(ticket)
    heading = _receipt_heading(ticket)
    token_str = str(ticket.token_number or ticket.ticket_id or "")

    verified = bool(getattr(ticket, "visit_verified", False))
    diag = str(getattr(ticket, "diagnosis", None) or "").strip()
    rx = str(getattr(ticket, "prescription", None) or "").strip()
    notes = str(getattr(ticket, "doctor_notes", None) or "").strip()
    clinical_lines = [p for p in [("DIAGNOSIS", diag), ("PRESCRIPTION (Rx)", rx), ("DOCTOR ADVICE / NOTES", notes)] if p[1]]

    W_MM = 116.0
    PAD_X = 8.2
    HDR_H = 62.5
    ROW_H = 11.8
    VER_H = 14.5 if verified else 0.0
    CLIN_H = (12.0 + 13.0 * len(clinical_lines)) if clinical_lines else 0.0
    QR_MM = 36.5

    PAGE_H = (
        HDR_H
        + 9.5
        + 30.5
        + (VER_H + 3.0 if verified else 0.0)
        + 3.5
        + len(rows) * ROW_H
        + (CLIN_H + 3.5 if clinical_lines else 0.0)
        + 2.5
        + 6.0
        + QR_MM
        + 5.5
        + 6.0
        + 9.5
    )

    pdf = FPDF(unit="mm", format=(W_MM, PAGE_H))
    pdf.set_auto_page_break(False)
    pdf.set_margins(0, 0, 0)
    pdf.add_page()

    cond_f, reg_f, bold_f = _register_pdf_fonts(pdf)

    # 1. Crimson header + circle + vector checkmark + serrated zig-zag bottom edge
    tooth_h_mm = 2.6
    pdf.set_fill_color(*_BRAND_CRIMSON)
    pdf.rect(0, 0, W_MM, HDR_H - tooth_h_mm, style="F")
    num_teeth = 16
    tooth_w_mm = W_MM / float(num_teeth)
    for ti in range(num_teeth):
        x0 = ti * tooth_w_mm
        xm = x0 + tooth_w_mm / 2.0
        x1 = x0 + tooth_w_mm
        if hasattr(pdf, "polygon"):
            pdf.polygon([(x0, HDR_H - tooth_h_mm), (xm, HDR_H), (x1, HDR_H - tooth_h_mm)], style="F")

    cx = W_MM / 2.0
    cy = 18.2
    cr = 8.6
    pdf.set_fill_color(*_CIRCLE_ROSE)
    pdf.ellipse(cx - cr, cy - cr, cr * 2, cr * 2, style="F")

    pdf.set_draw_color(255, 255, 255)
    pdf.set_line_width(0.75)
    pdf.line(cx - 2.2, cy + 1.0, cx - 0.6, cy + 2.8)
    pdf.line(cx - 0.6, cy + 2.8, cx + 2.4, cy - 2.0)

    pdf.set_text_color(255, 255, 255)
    pdf.set_font(cond_f, "" if cond_f != "helvetica" else "B", 29)
    pdf.set_xy(0, 32.5)
    txt_hdr = heading if cond_f != "helvetica" else _latin_safe(heading)
    pdf.cell(W_MM, 11.5, txt_hdr, align="C")

    pdf.set_text_color(*_SUBTITLE_WHITE)
    pdf.set_font(reg_f, "", 11.5)
    pdf.set_xy(0, 46.8)
    pdf.cell(W_MM, 7.0, "Please take your ticket", align="C")

    # 2. YOUR TOKEN NUMBER + large condensed token
    y = HDR_H + 9.5
    pdf.set_text_color(*_MUTED_GREY)
    pdf.set_font(bold_f, "" if bold_f != "helvetica" else "B", 8.5)
    pdf.set_xy(0, y)
    pdf.cell(W_MM, 5.5, "Y O U R   T O K E N   N U M B E R", align="C")

    y += 9.0
    pdf.set_text_color(0, 0, 0)
    pdf.set_font(cond_f, "" if cond_f != "helvetica" else "B", 49)
    pdf.set_xy(0, y)
    pdf.cell(W_MM, 18.0, _latin_safe(token_str), align="C")
    y += 22.0

    if verified:
        y += 1.5
        pdf.set_fill_color(236, 253, 245)
        pdf.set_draw_color(16, 185, 129)
        pdf.set_line_width(0.35)
        pdf.rect(PAD_X, y, W_MM - PAD_X * 2, VER_H, style="DF")
        pdf.set_text_color(6, 95, 70)
        pdf.set_font(bold_f, "" if bold_f != "helvetica" else "B", 8.5)
        pdf.set_xy(PAD_X + 2.8, y + 2.5)
        pdf.cell(W_MM - PAD_X * 2 - 5.6, 5.0, f"VISIT VERIFIED BY DOCTOR (v{int(getattr(ticket, 'receipt_version', 1) or 1)})")
        pdf.set_text_color(4, 120, 87)
        pdf.set_font(reg_f, "", 7.8)
        pdf.set_xy(PAD_X + 2.8, y + 8.0)
        vby = str(getattr(ticket, "verified_by", None) or _format_doctor_display(ticket.doctor_name))
        pdf.cell(W_MM - PAD_X * 2 - 5.6, 4.5, _latin_safe(vby))
        y += VER_H + 2.5

    y += 3.5

    # 3. Clean 2-column rows
    inner_w = W_MM - PAD_X * 2
    for idx_r, (label, value) in enumerate(rows):
        pdf.set_text_color(*_MUTED_GREY)
        pdf.set_font(reg_f, "", 10.2)
        pdf.set_xy(PAD_X, y + 2.8)
        lbl_str = str(label) if reg_f != "helvetica" else _latin_safe(label)
        pdf.cell(inner_w * 0.44, 6.2, lbl_str, align="L")

        val_str = str(value or "")
        val_draw = val_str if bold_f != "helvetica" else _latin_safe(val_str)
        val_sz = 10.2
        while val_sz > 7.4:
            pdf.set_font(bold_f, "" if bold_f != "helvetica" else "B", val_sz)
            if pdf.get_string_width(val_draw) <= inner_w * 0.58:
                break
            val_sz -= 0.4
        pdf.set_text_color(0, 0, 0)
        pdf.set_xy(PAD_X + inner_w * 0.40, y + 2.8)
        pdf.cell(inner_w * 0.60, 6.2, val_draw, align="R")

        if idx_r < len(rows) - 1 or clinical_lines:
            pdf.set_draw_color(*_HAIRLINE_GREY)
            pdf.set_line_width(0.25)
            pdf.line(PAD_X, y + ROW_H - 0.3, W_MM - PAD_X, y + ROW_H - 0.3)
        y += ROW_H

    if clinical_lines:
        y += 3.0
        pdf.set_fill_color(248, 250, 252)
        pdf.set_draw_color(203, 213, 225)
        pdf.rect(PAD_X, y, inner_w, CLIN_H, style="DF")
        cy = y + 2.5
        pdf.set_text_color(71, 85, 105)
        pdf.set_font(bold_f, "" if bold_f != "helvetica" else "B", 7.5)
        pdf.set_xy(PAD_X + 2.8, cy)
        pdf.cell(inner_w - 5.6, 4.5, "CLINICAL CONSULTATION RECORD")
        cy += 5.8
        for chdr, cval in clinical_lines:
            pdf.set_text_color(51, 65, 85)
            pdf.set_font(bold_f, "" if bold_f != "helvetica" else "B", 7.8)
            pdf.set_xy(PAD_X + 2.8, cy)
            pdf.cell(inner_w - 5.6, 4.2, _latin_safe(chdr))
            cy += 4.6
            pdf.set_text_color(15, 23, 42)
            pdf.set_font(reg_f, "", 8.2)
            pdf.set_xy(PAD_X + 2.8, cy)
            pdf.cell(inner_w - 5.6, 4.8, _latin_safe(cval[:72]))
            cy += 7.5
        y += CLIN_H

    # 4. Dashed horizontal divider
    y += 2.5
    pdf.set_draw_color(*_DASHED_GREY)
    pdf.set_line_width(0.5)
    if hasattr(pdf, "set_dash_pattern"):
        pdf.set_dash_pattern(dash=2.2, gap=1.6)
    pdf.line(PAD_X, y, W_MM - PAD_X, y)
    if hasattr(pdf, "set_dash_pattern"):
        pdf.set_dash_pattern(dash=0, gap=0)

    # 5. Centered crisp QR code + footer caption
    y += 5.8
    if qr_path and os.path.isfile(qr_path):
        pdf.image(qr_path, x=(W_MM - QR_MM) / 2.0, y=y, w=QR_MM, h=QR_MM)

    y += QR_MM + 4.8
    pdf.set_text_color(*_FOOTER_GREY)
    pdf.set_font(bold_f, "" if bold_f != "helvetica" else "B", 7.8)
    pdf.set_xy(0, y)
    pdf.cell(W_MM, 5.5, "SCAN QR TO OPEN THIS DIGITAL RECEIPT", align="C")

    pdf.output(filepath)


def _generate_staff_desk_pdf(ticket: QueueTicket, title: str, filepath: str) -> None:
    """Comprehensive A4 copy for hospital clinic desk / staff archiving."""
    pdf = FPDF()
    pdf.add_page()

    pdf.set_fill_color(*_BRAND_CRIMSON)
    pdf.rect(0, 0, 210, 28, style="F")
    pdf.set_text_color(255, 255, 255)
    pdf.set_font("helvetica", "B", 16)
    heading = title if int(getattr(ticket, "receipt_version", 1) or 1) <= 1 else f"{title} (UPGRADED v{ticket.receipt_version})"
    pdf.set_xy(10, 6)
    pdf.cell(0, 8, _latin_safe(heading), align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("helvetica", "", 11)
    pdf.cell(0, 7, "REKOV Hospital Desk & Kiosk Copy", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_y(34)

    qr_path = ensure_ticket_qr_png(ticket)
    start_y = pdf.get_y()
    if qr_path and os.path.isfile(qr_path):
        pdf.image(qr_path, x=152, y=start_y, w=42)

    pdf.set_text_color(0, 0, 0)
    pdf.set_font("helvetica", size=11)
    detail_lines = [
        f"Ticket Reference ID: {ticket.ticket_id}",
        f"Token Number: {ticket.token_number}",
        f"Patient Name: {ticket.patient_name}",
    ]
    if getattr(ticket, "patient_phone", None):
        detail_lines.append(f"Phone: {ticket.patient_phone}")
    if getattr(ticket, "patient_age", None) is not None or getattr(ticket, "patient_gender", None):
        age_s = f"{ticket.patient_age} yrs" if getattr(ticket, "patient_age", None) is not None else "-"
        gen_s = str(getattr(ticket, "patient_gender", None) or "-")
        detail_lines.append(f"Age / Gender: {age_s} / {gen_s}")
    detail_lines.extend([
        f"Department: {ticket.department_name}",
        f"Doctor: {_format_doctor_display(ticket.doctor_name)}",
        f"Room: {ticket.room_number}",
        f"Visit Status: {ticket.status}",
    ])
    for line in detail_lines:
        pdf.cell(135, 8, _latin_safe(line), new_x="LMARGIN", new_y="NEXT")

    if pdf.get_y() < start_y + 46 and qr_path:
        pdf.set_y(start_y + 46)

    pdf.ln(3)
    pdf.set_font("helvetica", "B", 12)
    pdf.cell(0, 9, _latin_safe(f"Total Bill Amount: Rs. {float(ticket.total_fee):.2f}"), new_x="LMARGIN", new_y="NEXT")

    diag = getattr(ticket, "diagnosis", None) or ""
    rx = getattr(ticket, "prescription", None) or ""
    notes = getattr(ticket, "doctor_notes", None) or ""
    if diag or rx or notes:
        pdf.ln(3)
        pdf.set_font("helvetica", "B", 11)
        pdf.cell(0, 8, "DOCTOR CLINICAL NOTES & PRESCRIPTION", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("helvetica", size=10)
        for lbl, val in [("Diagnosis", diag), ("Prescription", rx), ("Doctor Advice", notes)]:
            if val:
                pdf.multi_cell(0, 6, _latin_safe(f"{lbl}: {val}"), new_x="LMARGIN", new_y="NEXT")

    pdf.output(filepath)


def _generate_pdf(ticket: QueueTicket, title: str, filepath: str):
    if "staff" in str(title or "").lower() or "desk" in str(title or "").lower():
        _generate_staff_desk_pdf(ticket, title, filepath)
    else:
        _generate_customer_card_pdf(ticket, filepath)


def generate_receipts(ticket: QueueTicket) -> tuple[str, str]:
    clean_name, phone_val = validate_patient_identity(ticket.patient_name, ticket.patient_phone)
    ticket.patient_name = clean_name
    ticket.patient_phone = phone_val

    with _receipt_write_lock:
        os.makedirs(USER_DIR, exist_ok=True)
        os.makedirs(OUR_DIR, exist_ok=True)
        ensure_ticket_qr_png(ticket)
        user_path = os.path.join(USER_DIR, f"{ticket.ticket_id}_user.pdf")
        our_path = os.path.join(OUR_DIR, f"{ticket.ticket_id}_our.pdf")
        card_path = os.path.join(USER_DIR, f"{ticket.ticket_id}_card.png")

        _generate_customer_card_pdf(ticket, user_path)
        render_receipt_card_png(ticket, card_path)
        _generate_staff_desk_pdf(ticket, "REKOV Receipt - Staff / Desk Copy", our_path)

    return user_path, our_path


def ensure_receipt_card_png(ticket: QueueTicket | dict, *, force_refresh: bool = False) -> tuple[str, str]:
    """
    Ensure `data/receipts_user/{ticket_id}_card.png` exists matching DigitalTicketCard.
    Returns `(local_card_path, safe_download_filename)`.
    """
    t_schema = _resolve_ticket_schema(ticket)
    if t_schema is None:
        return "", ""
    tid = str(t_schema.ticket_id or "").strip()
    token = str(t_schema.token_number or tid).strip()
    safe_token = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in (token or tid))
    filename = f"REKOV_Receipt_{safe_token}.png"
    card_path = os.path.join(USER_DIR, f"{tid}_card.png")

    if not force_refresh and os.path.isfile(card_path) and os.path.getsize(card_path) > 0:
        return card_path, filename

    try:
        rendered = render_receipt_card_png(t_schema, card_path)
        if rendered and os.path.isfile(rendered) and os.path.getsize(rendered) > 0:
            return rendered, filename
    except Exception:
        pass
    return "", ""


def ensure_user_receipt_pdf(ticket: QueueTicket | dict, *, force_refresh: bool = False) -> tuple[str, str]:
    """
    Ensure `data/receipts_user/{ticket_id}_user.pdf` exists and is non-empty.
    Returns `(local_pdf_path, safe_download_filename)`.
    """
    t_schema = _resolve_ticket_schema(ticket)
    if t_schema is None:
        return "", ""
    tid = str(t_schema.ticket_id or "").strip()
    token = str(t_schema.token_number or tid).strip()
    user_path = os.path.join(USER_DIR, f"{tid}_user.pdf")
    safe_token = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in (token or tid))
    filename = f"REKOV_Receipt_{safe_token}.pdf"

    if not force_refresh and os.path.isfile(user_path) and os.path.getsize(user_path) > 0:
        return user_path, filename

    try:
        generated_path, _ = generate_receipts(t_schema)
        if generated_path and os.path.isfile(generated_path) and os.path.getsize(generated_path) > 0:
            return generated_path, filename
    except Exception:
        pass
    return "", ""
