"""
document_scanner.py
===================
Smart Document OCR, QR/Barcode Decoder, Classifier & Entity Extractor.
Extracts structured patient identity, ID/insurance numbers, vitals, symptoms,
and suggested department from camera captures, uploaded images, or PDFs.
"""

from __future__ import annotations

import base64
import json
import os
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

try:
    import cv2
except ImportError:
    cv2 = None  # Optional in minimal headless deployments
try:
    import numpy as np
except ImportError:
    np = None  # Optional in minimal headless deployments
import requests


# ── QR / Barcode Decoding ─────────────────────────────────────────────────────

def _decode_qr_from_image(img_bgr: np.ndarray) -> str:
    """Try decoding QR codes across original, upscaled, and grayscale variants."""
    if cv2 is None or img_bgr is None or img_bgr.size == 0:
        return ""
    detector = cv2.QRCodeDetector()
    candidates = [img_bgr]
    h, w = img_bgr.shape[:2]
    if max(h, w) < 1200:
        candidates.append(cv2.resize(img_bgr, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC))
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    candidates.append(gray)
    candidates.append(cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 5))

    for cand in candidates:
        try:
            data, _, _ = detector.detectAndDecode(cand)
            if data and data.strip():
                return data.strip()
        except Exception:
            continue
    return ""


def _parse_qr_payload(qr_text: str) -> Dict[str, Any]:
    """Parse structured fields if QR contains JSON, Aadhaar XML, or vCard."""
    out: Dict[str, Any] = {}
    if not qr_text:
        return out
    txt = qr_text.strip()

    # 1. JSON (ABHA QR or custom JSON)
    if txt.startswith("{"):
        try:
            obj = json.loads(txt)
            if isinstance(obj, dict):
                out["patient_name"] = obj.get("name") or obj.get("patient_name") or obj.get("full_name") or ""
                out["phone"] = str(obj.get("mobile") or obj.get("phone") or obj.get("patient_phone") or "")
                out["dob"] = str(obj.get("dob") or obj.get("dateOfBirth") or obj.get("yob") or obj.get("yearOfBirth") or "")
                out["gender"] = str(obj.get("gender") or obj.get("sex") or "")
                out["national_id"] = str(obj.get("hidn") or obj.get("hid") or obj.get("abha_number") or obj.get("uid") or "")
                if obj.get("hidn") or obj.get("hid"):
                    out["document_type_hint"] = "ABHA Health Card"
                return out
        except Exception:
            pass

    # 2. Aadhaar XML (<PrintLetterBarcodeData ... />)
    if "<PrintLetterBarcodeData" in txt or txt.startswith("<"):
        try:
            root = ET.fromstring(txt)
            attr = root.attrib
            out["patient_name"] = attr.get("name", "")
            out["dob"] = attr.get("dob") or attr.get("yob") or ""
            out["gender"] = attr.get("gender", "")
            out["national_id"] = attr.get("uid", "")
            out["document_type_hint"] = "Aadhaar / National ID"
            return out
        except Exception:
            pass

    # 3. vCard
    if "BEGIN:VCARD" in txt.upper():
        fn = re.search(r"FN:(.*)", txt, re.IGNORECASE)
        tel = re.search(r"TEL[^:]*:(.*)", txt, re.IGNORECASE)
        if fn:
            out["patient_name"] = fn.group(1).strip()
        if tel:
            out["phone"] = tel.group(1).strip()
        return out

    return out


# ── Image OCR Engines ─────────────────────────────────────────────────────────

def _preprocess_for_ocr(img_bgr: np.ndarray) -> np.ndarray:
    """Upscale and enhance contrast for crisp OCR on camera captures."""
    if cv2 is None:
        return img_bgr
    h, w = img_bgr.shape[:2]
    if max(h, w) < 1600:
        scale = min(2.5, 1600.0 / max(1, max(h, w)))
        img_bgr = cv2.resize(img_bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)

    lab = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2LAB)
    l_chan, a_chan, b_chan = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
    cl = clahe.apply(l_chan)
    enhanced = cv2.cvtColor(cv2.merge((cl, a_chan, b_chan)), cv2.COLOR_LAB2BGR)
    return enhanced


def _winrt_ocr_file(image_path: str) -> str:
    """Run Windows 10/11 built-in WinRT OCR on an image file."""
    if os.name != "nt":
        return ""
    ps_script = r"""
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:REKOV_OCR_IMG)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
    $lang = New-Object Windows.Globalization.Language("en-US")
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
}
$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = $res.Lines | ForEach-Object { $_.Text }
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Write-Output ($lines -join "`n")
"""
    env = os.environ.copy()
    env["REKOV_OCR_IMG"] = image_path
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-Command", ps_script],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            timeout=15,
        )
        if proc.returncode == 0:
            return (proc.stdout or "").strip()
    except Exception:
        pass
    return ""


def _run_ocr_on_path(tmp_path: str) -> Tuple[str, str]:
    try:
        from rapidocr_onnxruntime import RapidOCR
        ocr = RapidOCR()
        res, _ = ocr(tmp_path)
        if res:
            txt = "\n".join(line[1] for line in res if len(line) > 1)
            if txt.strip():
                return txt.strip(), "rapidocr"
    except Exception:
        pass

    txt = _winrt_ocr_file(tmp_path)
    if txt:
        return txt, "winrt_ocr"

    try:
        import pytesseract
        from PIL import Image
        txt = pytesseract.image_to_string(Image.open(tmp_path)).strip()
        if txt:
            return txt, "tesseract"
    except Exception:
        pass
    return "", "none"


def _ocr_image_bytes(img_bgr: np.ndarray) -> Tuple[str, str]:
    """Extract text via multi-pass OCR (CLAHE + top-half adaptive paper normalization)."""
    if cv2 is None:
        return "", "none"
    enhanced = _preprocess_for_ocr(img_bgr)
    tmp_files: List[str] = []
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
            tmp_main = tf.name
        tmp_files.append(tmp_main)
        cv2.imwrite(tmp_main, enhanced)
        main_txt, eng = _run_ocr_on_path(tmp_main)

        if eng == "winrt_ocr" and img_bgr is not None and img_bgr.size > 0:
            try:
                h, _ = img_bgr.shape[:2]
                top_roi = img_bgr[: int(h * 0.72), :]
                gray = cv2.cvtColor(top_roi, cv2.COLOR_BGR2GRAY)
                bg = cv2.GaussianBlur(gray, (51, 51), 0)
                norm = cv2.divide(gray, bg, scale=255)
                norm = cv2.resize(norm, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
                adap = cv2.adaptiveThreshold(norm, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 41, 12)
                with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf2:
                    tmp_roi = tf2.name
                tmp_files.append(tmp_roi)
                cv2.imwrite(tmp_roi, adap)
                roi_txt = _winrt_ocr_file(tmp_roi)
                if roi_txt:
                    existing_low = {ln.strip().lower() for ln in main_txt.splitlines() if ln.strip()}
                    extra_lines = [ln.strip() for ln in roi_txt.splitlines() if ln.strip() and ln.strip().lower() not in existing_low]
                    if extra_lines:
                        main_txt = (main_txt + "\n" + "\n".join(extra_lines)).strip()

                # Second contrast pass (CLAHE on full page) if OCR text is still sparse/short
                if len(main_txt) < 350:
                    full_gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
                    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(full_gray)
                    up_full = cv2.resize(clahe, None, fx=1.75, fy=1.75, interpolation=cv2.INTER_CUBIC)
                    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf3:
                        tmp_clahe = tf3.name
                    tmp_files.append(tmp_clahe)
                    cv2.imwrite(tmp_clahe, up_full)
                    clahe_txt = _winrt_ocr_file(tmp_clahe)
                    if clahe_txt:
                        existing_low = {ln.strip().lower() for ln in main_txt.splitlines() if ln.strip()}
                        extra_full = [ln.strip() for ln in clahe_txt.splitlines() if ln.strip() and ln.strip().lower() not in existing_low]
                        if extra_full:
                            main_txt = (main_txt + "\n" + "\n".join(extra_full)).strip()
            except Exception:
                pass

        return main_txt, eng
    finally:
        for tp in tmp_files:
            if tp and os.path.exists(tp):
                try:
                    os.remove(tp)
                except Exception:
                    pass
    return "", "none"


def _extract_with_vision_vlm(img_bgr: np.ndarray, ocr_hint: str = "") -> Tuple[Optional[dict], str]:
    """Use Vision LLM (Ollama Vision, Gemini, OpenAI, Groq, OpenRouter, or HF VLM) if configured."""
    if cv2 is None or img_bgr is None or img_bgr.size == 0:
        return None, "none"

    h, w = img_bgr.shape[:2]
    scaled = img_bgr
    if max(h, w) > 1280:
        s = 1280.0 / float(max(h, w))
        scaled = cv2.resize(img_bgr, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA)

    ok, buf = cv2.imencode(".jpg", scaled, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    if not ok:
        return None, "none"
    b64_img = base64.b64encode(buf.tobytes()).decode("ascii")
    data_uri = f"data:image/jpeg;base64,{b64_img}"

    prompt = (
        "Read this medical document/prescription/ID card carefully (including handwritten text). "
        "CRITICAL RULE: Distinguish the DOCTOR / CLINIC letterhead from the PATIENT fields. "
        "Return ONLY valid JSON with keys: "
        '{"document_type": "...", "patient_name": "", "doctor_name": "", "clinic_name": "", '
        '"patient_phone": "", "clinic_phone": "", "age": null, "dob": "", "gender": "", '
        '"national_id": "", "insurance_id": "", "symptoms": [], "department": "", '
        '"vitals": {"systolic_bp": null, "diastolic_bp": null, "heart_rate": null, "spo2": null, "temperature_f": null}}. '
        "Leave unknown fields blank/null — never guess or swap doctor into patient_name."
    )
    if ocr_hint:
        prompt += f"\nOCR hint:\n{ocr_hint[:600]}"

    def _parse_json_blob(txt: str) -> Optional[dict]:
        if not txt:
            return None
        m = re.search(r"\{.*\}", txt, re.DOTALL)
        if not m:
            return None
        try:
            obj = json.loads(m.group(0))
            return obj if isinstance(obj, dict) else None
        except Exception:
            return None

    try:
        from app.services.ai_voice.llm_brain import _in_cooldown, _set_cooldown
    except Exception:
        _in_cooldown = lambda _p: False  # noqa: E731
        _set_cooldown = lambda _p, _s=300.0: None  # noqa: E731

    try:
        ollama_url = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
        tags = requests.get(f"{ollama_url}/api/tags", timeout=0.4)
        if tags.status_code == 200:
            models = [m.get("name", "") for m in (tags.json().get("models") or [])]
            v_model = next((m for m in models if any(k in m.lower() for k in ("vl", "vision", "llava", "minicpm-v"))), "")
            if v_model:
                r = requests.post(
                    f"{ollama_url}/api/chat",
                    json={"model": v_model, "stream": False, "messages": [{"role": "user", "content": prompt, "images": [b64_img]}]},
                    timeout=18.0,
                )
                if r.status_code == 200:
                    parsed = _parse_json_blob(((r.json().get("message") or {}).get("content") or ""))
                    if parsed:
                        return parsed, f"ollama:{v_model}"
    except Exception:
        pass

    from app.core.config import settings
    cfg = getattr(settings, "CONFIG", {}) or {}

    def _cfg_or_env(*names: str) -> str:
        for n in names:
            v = cfg.get(n) or getattr(settings, n, None) or os.getenv(n)
            if v and str(v).strip() and not str(v).strip().startswith("YOUR_"):
                return str(v).strip()
        return ""

    gemini_key = _cfg_or_env("GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini_api_key", "google_api_key")
    if gemini_key and not _in_cooldown("gemini"):
        try:
            r = requests.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gemini_key}",
                json={
                    "contents": [{
                        "parts": [
                            {"text": prompt},
                            {"inline_data": {"mime_type": "image/jpeg", "data": b64_img}},
                        ]
                    }]
                },
                timeout=8.0,
            )
            if r.status_code == 200:
                cands = r.json().get("candidates") or []
                txt = (((cands[0].get("content") or {}).get("parts") or [{}])[0]).get("text", "") if cands else ""
                parsed = _parse_json_blob(txt)
                if parsed:
                    return parsed, "vision:gemini-2.0-flash"
            elif r.status_code in (401, 402, 403, 429):
                _set_cooldown("gemini", 1800.0 if r.status_code in (402, 429) else 300.0)
        except Exception:
            _set_cooldown("gemini", 60.0)

    hf_token = _cfg_or_env("hf_token", "HF_TOKEN", "HUGGINGFACE_API_KEY")
    openai_key = _cfg_or_env("OPENAI_API_KEY", "openai_api_key")
    groq_key = _cfg_or_env("GROQ_API_KEY", "groq_api_key")
    openrouter_key = _cfg_or_env("OPENROUTER_API_KEY", "openrouter_api_key")

    oai_candidates = []
    if openai_key and not _in_cooldown("openai"):
        oai_candidates.append(("openai", "https://api.openai.com/v1/chat/completions", openai_key, os.getenv("OPENAI_VISION_MODEL", "gpt-4o-mini")))
    if groq_key and not _in_cooldown("groq"):
        oai_candidates.append(("groq", "https://api.groq.com/openai/v1/chat/completions", groq_key, "meta-llama/llama-4-scout-17b-16e-instruct"))
    if openrouter_key and not _in_cooldown("openrouter"):
        oai_candidates.append(("openrouter", "https://openrouter.ai/api/v1/chat/completions", openrouter_key, "qwen/qwen2.5-vl-7b-instruct"))
    if hf_token and len(hf_token) > 10 and not _in_cooldown("hf"):
        oai_candidates.append(("hf", "https://router.huggingface.co/v1/chat/completions", hf_token, "Qwen/Qwen2.5-VL-7B-Instruct"))

    for prov, url, key, model in oai_candidates:
        try:
            r = requests.post(
                url,
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={
                    "model": model,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "text", "text": prompt},
                            {"type": "image_url", "image_url": {"url": data_uri}},
                        ],
                    }],
                    "max_tokens": 350,
                    "temperature": 0.1,
                },
                timeout=6.0,
            )
            if r.status_code == 200:
                txt = (((r.json().get("choices") or [{}])[0]).get("message") or {}).get("content", "")
                parsed = _parse_json_blob(txt)
                if parsed:
                    return parsed, f"vision:{model}"
            elif r.status_code in (401, 402, 403):
                _set_cooldown(prov, 3600.0 if r.status_code == 402 else 300.0)
                continue
            else:
                _set_cooldown(prov, 30.0)
        except Exception:
            _set_cooldown(prov, 30.0)
            continue

    return None, "none"


# ── PDF Text & Image Extraction ───────────────────────────────────────────────

def _extract_from_pdf(file_bytes: bytes) -> Tuple[str, str, str]:
    """Return (text, qr_text, engine) from PDF bytes using PyMuPDF."""
    try:
        import fitz  # PyMuPDF
        doc = fitz.open(stream=file_bytes, filetype="pdf")
        texts: List[str] = []
        for idx in range(min(3, len(doc))):
            t = doc[idx].get_text("text") or ""
            if t.strip():
                texts.append(t.strip())
        combined = "\n".join(texts).strip()
        qr_text = ""

        # If scanned PDF (no embedded text) or page 1 might have QR/card image
        if len(combined) < 25 and len(doc) > 0 and cv2 is not None and np is not None:
            pix = doc[0].get_pixmap(dpi=220)
            arr = np.frombuffer(pix.tobytes("png"), np.uint8)
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if img is not None:
                qr_text = _decode_qr_from_image(img)
                ocr_txt, eng = _ocr_image_bytes(img)
                combined = (combined + "\n" + ocr_txt).strip()
                return combined, qr_text, f"pdf+{eng}"
        return combined, qr_text, "pymupdf"
    except Exception:
        return "", "", "none"


# ── Classification & Field Extraction (Google-Card Style) ─────────────────────

def _classify_document(text: str, qr_fields: Dict[str, Any]) -> Tuple[str, str, float]:
    """Classify scanned document into a structured card category."""
    if qr_fields.get("document_type_hint"):
        hint = qr_fields["document_type_hint"]
        cat = "HEALTH_ID" if "ABHA" in hint else "GOVERNMENT_ID"
        return hint, cat, 0.96

    low = (text or "").lower()

    if any(k in low for k in ("abha", "ayushman", "ndhm", "national health authority", "health id", "@abdm", "@sbx")):
        return "ABHA Health Card", "HEALTH_ID", 0.94

    if any(k in low for k in ("aadhaar", "uidai", "unique identification", "mera aadhaar")) or re.search(r"\b\d{4}\s\d{4}\s\d{4}\b", text):
        return "Aadhaar / National ID", "GOVERNMENT_ID", 0.93

    if any(k in low for k in ("income tax", "permanent account number", "govt. of india")) or re.search(r"\b[A-Z]{5}\d{4}[A-Z]\b", text):
        return "PAN Card", "GOVERNMENT_ID", 0.92

    if any(k in low for k in ("driving licence", "driving license", "transport", "passport", "republic of india")):
        return "Driving License / Passport", "GOVERNMENT_ID", 0.9

    if any(k in low for k in ("insurance", "policy", "mediclaim", "tpa", "star health", "hdfc ergo", "icici lombard", "niva bupa", "sum insured", "member id")):
        return "Health Insurance Card", "INSURANCE", 0.91

    if any(k in low for k in ("mediverse", "rekov", "token number", "dispenser slot", "tck-")):
        return "REKOV Queue Receipt", "RECEIPT", 0.92

    if any(k in low for k in ("rx", "prescription", "diagnosis", "hemoglobin", "blood", "platelet", "ecg", "patient", "doctor", "dr.", "mg", "tablet", "syrup", "hospital", "clinic", "lab report", "discharge")):
        return "Medical Prescription / Lab Report", "CLINICAL", 0.9

    return "General Document", "DOCUMENT", 0.72


def _compute_age_from_dob(dob_str: str) -> Optional[int]:
    if not dob_str:
        return None
    s = dob_str.strip()
    now_year = datetime.now().year
    # 4-digit year only
    if re.fullmatch(r"(19\d{2}|20[0-2]\d)", s):
        age = now_year - int(s)
        return age if 0 < age <= 120 else None
    for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d", "%d.%m.%Y", "%m/%d/%Y", "%d %b %Y", "%d %B %Y"):
        try:
            dt = datetime.strptime(s, fmt)
            today = datetime.today()
            age = today.year - dt.year - ((today.month, today.day) < (dt.month, dt.day))
            return age if 0 < age <= 120 else None
        except Exception:
            continue
    m = re.search(r"(19\d{2}|20[0-2]\d)", s)
    if m:
        age = now_year - int(m.group(1))
        return age if 0 < age <= 120 else None
    return None


_DOCTOR_LINE_RE = re.compile(
    r"(?:^|\b)(?:Dr\.?|Doctor|Physician|Surgeon|Consultant|Specialist|MBBS|MD|MS|BAMS|BHMS|BDS|DNB|MCh|DM)\b",
    re.IGNORECASE,
)
_FACILITY_LINE_RE = re.compile(
    r"\b(?:Clinic|Hospital|Nursing\s*Home|Medical\s*Cent(?:re|er)|Medicals|Pharmacy|Diagnostics|Laboratory|Pathology|Health\s*Care|Home\s*Delivery|For\s*Medicine|Timing)\b",
    re.IGNORECASE,
)


def _clean_name_candidate(raw: str, allow_doctor_line: bool = False) -> str:
    if not allow_doctor_line and (_DOCTOR_LINE_RE.search(raw or "") or _FACILITY_LINE_RE.search(raw or "")):
        return ""
    s = re.sub(r"[^A-Za-z.\s']", " ", raw).strip()
    s = re.sub(r"\s+", " ", s)
    # Strip honorifics (excluding Dr. unless allow_doctor_line is True)
    if allow_doctor_line:
        s = re.sub(r"^(?:Dr\.?|Prof\.?)\s+", "", s, flags=re.IGNORECASE).strip()
    else:
        s = re.sub(r"^(?:Mr\.?|Mrs\.?|Ms\.?|Miss|Shri|Smt\.?)\s+", "", s, flags=re.IGNORECASE).strip()
    words = [w for w in s.split() if len(w) >= 2 or w.endswith(".")]
    if not words:
        return ""
    candidate = " ".join(words[:4]).title()
    bad_phrases = (
        "government of india", "unique identification", "ayushman bharat",
        "national health", "health authority", "income tax", "republic of india",
        "patient details", "hospital", "clinic", "laboratory", "prescription",
        "date of birth", "male", "female", "address", "department", "abha",
        "aadhaar", "insurance", "policy", "card", "number", "mobile", "phone",
        "consultant", "family physician", "physician", "for medicine", "free home",
        "timing", "mon to sat", "delivery", "medicals",
    )
    low = candidate.lower()
    if any(bp in low for bp in bad_phrases):
        return ""
    if len(candidate) < 3:
        return ""
    return candidate


def _extract_medications_from_text(lines: List[str], vlm_meds: Any = None) -> List[str]:
    """Extract probable prescribed medications/dosage instructions from OCR lines and VLM fields."""
    meds: List[str] = []
    seen: set[str] = set()

    def _add(item: str) -> None:
        cleaned = re.sub(r"\s+", " ", str(item or "")).strip(" -:;•*")
        if len(cleaned) < 3 or len(cleaned) > 90:
            return
        key = cleaned.lower()
        if key not in seen:
            seen.add(key)
            meds.append(cleaned)

    if isinstance(vlm_meds, list):
        for m in vlm_meds:
            _add(str(m))
    elif isinstance(vlm_meds, str):
        for part in re.split(r"[\n,;]+", vlm_meds):
            _add(part)

    med_prefix_re = re.compile(
        r"^(?:\d+[\.\)]\s*)?(?:Tab\.?|Cap\.?|Syr\.?|Syrup|Inj\.?|Drop[s]?|Oint\.?|Cream|Gel|Inhaler|Neb\.?|Tablet|Capsule|Rx\b)",
        re.IGNORECASE,
    )
    med_dose_re = re.compile(
        r"(?:\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu)\b|\b(?:OD|BD|TDS|TID|QID|HS|SOS|PRN)\b|\b[01]-[01]-[01]\b)",
        re.IGNORECASE,
    )
    skip_re = re.compile(r"clinic|hospital|pharmacy|timing|monday|sunday|phone|mob|address|reg\.?\s*no", re.IGNORECASE)

    for ln in lines:
        if skip_re.search(ln):
            continue
        if med_prefix_re.search(ln) or med_dose_re.search(ln):
            _add(ln)
            if len(meds) >= 12:
                break

    return meds[:12]


def _extract_fields(text: str, qr_fields: Dict[str, Any], doc_type: str, vlm_fields: Optional[dict] = None) -> Dict[str, Any]:
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    vlm = vlm_fields or {}

    # 0. Extract Doctor / Clinic Header Metadata separately so it NEVER pollutes Patient fields
    doctor_name = ""
    clinic_name = ""
    clinic_phone = ""
    if vlm.get("doctor_name"):
        doc_c = _clean_name_candidate(str(vlm["doctor_name"]), allow_doctor_line=True)
        doc_c = re.sub(r"^(?:dr\.?\s+|doctor\s+)+", "", doc_c, flags=re.IGNORECASE).strip()
        if doc_c:
            doctor_name = f"Dr. {doc_c}"
    if not doctor_name:
        for ln in lines[:12]:
            if _DOCTOR_LINE_RE.search(ln):
                doc_c = _clean_name_candidate(ln, allow_doctor_line=True)
                doc_c = re.sub(r"^(?:dr\.?\s+|doctor\s+)+", "", doc_c, flags=re.IGNORECASE).strip()
                if doc_c:
                    doctor_name = f"Dr. {doc_c}"
                    break

    if vlm.get("clinic_name"):
        clinic_name = str(vlm["clinic_name"]).strip()[:60]
    if not clinic_name:
        for ln in lines[:8]:
            if _FACILITY_LINE_RE.search(ln) and not re.search(r"for medicine|timing|delivery", ln, re.IGNORECASE):
                cand_c = re.sub(r"[^A-Za-z0-9\s.&'-]", " ", ln).strip()
                if len(cand_c) >= 4:
                    clinic_name = cand_c[:60]
                    break

    # 1. ID numbers (ABHA 14-digit, Aadhaar 12-digit, PAN, Insurance Policy)
    abha_id = ""
    m_abha = re.search(r"\b(\d{2}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4})\b", text)
    if m_abha:
        digits14 = re.sub(r"\D", "", m_abha.group(1))
        if len(digits14) == 14:
            abha_id = f"{digits14[:2]}-{digits14[2:6]}-{digits14[6:10]}-{digits14[10:14]}"

    aadhaar_id = ""
    if not abha_id:
        m_aad = re.search(r"\b(\d{4}[\s-]?\d{4}[\s-]?\d{4})\b", text)
        if m_aad:
            d12 = re.sub(r"\D", "", m_aad.group(1))
            if len(d12) == 12:
                aadhaar_id = f"{d12[:4]} {d12[4:8]} {d12[8:12]}"

    pan_id = ""
    m_pan = re.search(r"\b([A-Z]{5}\d{4}[A-Z])\b", text)
    if m_pan:
        pan_id = m_pan.group(1)

    insurance_id = str(vlm.get("insurance_id") or "").strip()
    if not insurance_id:
        m_ins = re.search(
            r"(?:Policy\s*(?:No|Number|#)|Member\s*ID|Insurance\s*ID|TPA\s*ID|Card\s*No)\s*[:\-]?\s*([A-Z0-9\-/]{5,24})",
            text,
            re.IGNORECASE,
        )
        if m_ins:
            insurance_id = m_ins.group(1).strip()

    national_id = str(qr_fields.get("national_id") or vlm.get("national_id") or abha_id or aadhaar_id or pan_id or insurance_id or "").strip()
    is_insurance = (doc_type == "Health Insurance Card") or bool(insurance_id)

    # 2. Phone number (strictly separate Clinic/Pharmacy header/footer phones from Patient Mobile on prescriptions!)
    phone = re.sub(r"\D", "", str(qr_fields.get("phone") or vlm.get("patient_phone") or ""))
    if len(phone) > 10:
        phone = phone[-10:]
    if len(phone) != 10:
        phone = ""

    is_clinical = (doc_type == "Medical Prescription / Lab Report")
    if is_clinical and not phone:
        # Collect header/footer clinic/pharmacy phones as clinic_phone metadata instead of patient phone
        for idx, ln in enumerate(lines):
            m_ph = re.search(r"(?:\+?91[\s-]?)?([6-9]\d{9})\b", re.sub(r"(\d)[-\s]+(?=\d)", r"\1", ln))
            if not m_ph:
                continue
            num = m_ph.group(1)
            prev_ctx = " ".join(lines[max(0, idx - 3) : min(len(lines), idx + 2)])
            if re.search(r"patient\s*(?:mob|phone|no)", ln, re.IGNORECASE):
                phone = num
                break
            elif _DOCTOR_LINE_RE.search(prev_ctx) or _FACILITY_LINE_RE.search(prev_ctx) or idx < 7 or idx >= max(0, len(lines) - 5):
                if not clinic_phone:
                    clinic_phone = num
        if vlm.get("clinic_phone") and not clinic_phone:
            cph = re.sub(r"\D", "", str(vlm["clinic_phone"]))[-10:]
            if len(cph) == 10:
                clinic_phone = cph
    elif not phone:
        m_ph_lbl = re.search(
            r"(?:Phone|Mobile|Mob|Tel|Contact|Ph\.?|WhatsApp)\s*(?:No\.?|Number)?\s*[:\-]?\s*(?:\+?91[\s-]?)?([6-9]\d{9}|\d{10})\b",
            text,
            re.IGNORECASE,
        )
        if m_ph_lbl:
            phone = m_ph_lbl.group(1)
        else:
            scrubbed = re.sub(r"\b\d{12,16}\b", " ", re.sub(r"(\d)[-\s]+(?=\d)", r"\1", text))
            m_mob = re.search(r"(?:\+?91[\s-]?)?([6-9]\d{9})\b", scrubbed)
            if m_mob:
                phone = m_mob.group(1)

    # 3. DOB & Age
    dob = str(qr_fields.get("dob") or vlm.get("dob") or "").strip()
    if not dob:
        m_dob = re.search(
            r"(?:DOB|Date\s*of\s*Birth|D\.O\.B\.?|Birth\s*Date|Year\s*of\s*Birth|YOB)\s*[:\-]?\s*([0-9]{1,2}[/\-.][0-9]{1,2}[/\-.][0-9]{2,4}|(?:19|20)\d{2})",
            text,
            re.IGNORECASE,
        )
        if m_dob:
            dob = m_dob.group(1).strip()
        else:
            m_any_date = re.search(r"\b(\d{2}[/\-]\d{2}[/\-](?:19|20)\d{2})\b", text)
            if m_any_date:
                dob = m_any_date.group(1)

    age: Optional[int] = _compute_age_from_dob(dob)
    if age is None and vlm.get("age") is not None:
        try:
            v_age = int(re.sub(r"\D", "", str(vlm["age"])))
            if 1 <= v_age <= 115:
                age = v_age
        except Exception:
            pass
    if age is None:
        m_age = re.search(r"\bAge\s*[:\-]?\s*(\d{1,3})\s*(?:yrs?|years?|y\b)?", text, re.IGNORECASE)
        if m_age:
            val = int(m_age.group(1))
            if 1 <= val <= 115:
                age = val

    # 4. Gender
    gender_raw = str(qr_fields.get("gender") or vlm.get("gender") or "").strip().lower()
    if not gender_raw:
        m_gen = re.search(r"(?:Gender|Sex)\s*[:\-.\s]*\b(Male|Female|Transgender|Other|[MFO])\b", text, re.IGNORECASE)
        if m_gen:
            gender_raw = m_gen.group(1).lower()
        elif re.search(r"\bFemale\b", text, re.IGNORECASE):
            gender_raw = "female"
        elif re.search(r"\bMale\b", text, re.IGNORECASE):
            gender_raw = "male"
    gender = "M" if gender_raw in ("m", "male") else ("F" if gender_raw in ("f", "female") else ("O" if gender_raw else ""))

    # 5. Patient Name (strictly never copy Doctor / Clinic header into patient_name!)
    doc_clean_cmp = re.sub(r"^dr\.?\s*", "", doctor_name.lower()).strip()
    patient_name = _clean_name_candidate(str(qr_fields.get("patient_name") or vlm.get("patient_name") or ""))
    if patient_name and doc_clean_cmp and patient_name.lower() == doc_clean_cmp:
        patient_name = ""

    if not patient_name:
        for ln in lines:
            m_nm = re.match(
                r"^(?:Patient\s*Name|Full\s*Name|Cardholder\s*Name|Member\s*Name|Name|Patient)\s*[:.\-]+\s*(.+)$",
                ln,
                re.IGNORECASE,
            )
            if m_nm:
                val_after = re.sub(r"^[.\s]+", "", m_nm.group(1))
                cand = _clean_name_candidate(val_after)
                if cand and cand.lower() != doc_clean_cmp:
                    patient_name = cand
                    break

    if not patient_name and not is_clinical:
        for idx, ln in enumerate(lines):
            if re.search(r"(?:DOB|Date\s*of\s*Birth|Year\s*of\s*Birth|YOB|Gender|Male|Female)", ln, re.IGNORECASE):
                for back in (1, 2):
                    if idx - back >= 0:
                        cand = _clean_name_candidate(lines[idx - back])
                        if cand and cand.lower() != doc_clean_cmp:
                            patient_name = cand
                            break
                if patient_name:
                    break

    if not patient_name and not is_clinical:
        for ln in lines[:10]:
            if re.fullmatch(r"[A-Za-z.\s]{4,35}", ln):
                cand = _clean_name_candidate(ln)
                if cand and len(cand.split()) >= 2 and cand.lower() != doc_clean_cmp:
                    patient_name = cand
                    break

    # 6. Clinical Vitals, Symptoms & Department Auto-Classification
    vitals: Dict[str, Any] = {}
    v_vit = vlm.get("vitals") if isinstance(vlm.get("vitals"), dict) else {}
    if v_vit.get("systolic_bp") and v_vit.get("diastolic_bp"):
        try:
            sbp, dbp = int(v_vit["systolic_bp"]), int(v_vit["diastolic_bp"])
            if 60 <= sbp <= 240 and 40 <= dbp <= 140:
                vitals["systolic_bp"] = sbp
                vitals["diastolic_bp"] = dbp
        except Exception:
            pass
    if v_vit.get("heart_rate"):
        try:
            hr = int(v_vit["heart_rate"])
            if 40 <= hr <= 220:
                vitals["heart_rate"] = hr
        except Exception:
            pass
    if v_vit.get("temperature_f") or v_vit.get("temperature_c"):
        try:
            if v_vit.get("temperature_c"):
                tc = float(v_vit["temperature_c"])
            else:
                tc = round((float(v_vit["temperature_f"]) - 32.0) * 5.0 / 9.0, 1)
            if 34.0 <= tc <= 42.0:
                vitals["temperature_c"] = tc
        except Exception:
            pass

    if not vitals.get("systolic_bp"):
        m_bp = re.search(r"(?:BP|B\.P\.|Blood\s*Pressure)\s*[:.\-]*\s*(\d{2,3})\s*/\s*(\d{2,3})", text, re.IGNORECASE)
        if m_bp:
            sbp, dbp = int(m_bp.group(1)), int(m_bp.group(2))
            if 60 <= sbp <= 240 and 40 <= dbp <= 140:
                vitals["systolic_bp"] = sbp
                vitals["diastolic_bp"] = dbp

    if not vitals.get("heart_rate"):
        m_hr = re.search(r"(?:HR|Heart\s*Rate|Pulse|PR)\s*[:.\-]*\s*(\d{2,3})\s*(?:bpm|/min)?", text, re.IGNORECASE)
        if m_hr:
            hr = int(m_hr.group(1))
            if 40 <= hr <= 220:
                vitals["heart_rate"] = hr

    if not vitals.get("temperature_c"):
        m_temp = re.search(r"(?:Temp|Temperature)\s*[:.\-]*\s*(\d{2,3}(?:\.\d)?)\s*[°o]?\s*([CF])?", text, re.IGNORECASE)
        if m_temp:
            tval = float(m_temp.group(1))
            unit = (m_temp.group(2) or "").upper()
            if unit == "F" or tval > 45:
                tval = round((tval - 32.0) * 5.0 / 9.0, 1)
            if 34.0 <= tval <= 42.0:
                vitals["temperature_c"] = tval

    if v_vit.get("spo2") is not None:
        try:
            sp = int(re.sub(r"\D", "", str(v_vit["spo2"])))
            if 70 <= sp <= 100:
                vitals["spo2"] = sp
        except Exception:
            pass
    if not vitals.get("spo2"):
        m_spo2 = re.search(r"(?:SpO2|Spo2|sp02|O2\s*Sat)\s*[:.\-]*\s*(\d{2,3})\s*%?", text, re.IGNORECASE)
        if m_spo2:
            sp = int(m_spo2.group(1))
            if 70 <= sp <= 100:
                vitals["spo2"] = sp

    symptoms: List[str] = [str(s).strip() for s in (vlm.get("symptoms") or []) if str(s).strip()][:5]
    if not symptoms:
        m_sym = re.search(
            r"(?:Diagnosis|Dx|Chief\s*Complaint|Complaints?|Symptoms?|Impression|C/o)\s*[:\-]\s*([^\n]{3,80})",
            text,
            re.IGNORECASE,
        )
        if m_sym:
            raw_sym = m_sym.group(1).strip()
            symptoms = [s.strip() for s in re.split(r"[,;]", raw_sym) if s.strip()][:5]

    medications = _extract_medications_from_text(lines, vlm.get("medications"))

    department_id = ""
    department_name = ""
    doctor_id = ""
    doctor_specialty = ""
    doctor_room = ""
    matched_doctor_db = False
    matched_department_db = False
    hint_text = f"{vlm.get('department', '')} {' '.join(symptoms)} {text}".strip()
    is_clinical_doc = (
        doc_type in ("Medical Prescription / Lab Report", "General Document", "REKOV Queue Receipt")
        or bool(doctor_name or symptoms or vlm.get("department"))
    )
    if is_clinical_doc:
        try:
            from app.services.ai_voice.voice_service import _get_dept_name, _match_department
            matched_dep = _match_department(hint_text, "en")
            if not matched_dep and re.search(r"family\s*physician|general\s*physician|general\s*medicine", text, re.IGNORECASE):
                matched_dep = "dep_gen"
            if matched_dep:
                department_id = matched_dep
                department_name = _get_dept_name(matched_dep)
        except Exception:
            pass
        try:
            from app.services.queue_service import queue_service
            cat_match = queue_service.match_scanned_catalog(
                raw_text=text,
                scanned_doctor=doctor_name,
                scanned_department_id=department_id,
                scanned_department_text=str(vlm.get("department") or ""),
                symptoms=symptoms,
            )
            if cat_match.get("doctor_id"):
                doctor_id = str(cat_match["doctor_id"])
                doctor_name = str(cat_match.get("doctor_name") or doctor_name)
                doctor_specialty = str(cat_match.get("doctor_specialty") or "")
                doctor_room = str(cat_match.get("doctor_room") or "")
                matched_doctor_db = bool(cat_match.get("matched_doctor_db"))
            if cat_match.get("department_id"):
                department_id = str(cat_match["department_id"])
                department_name = str(cat_match.get("department_name") or department_name)
                matched_department_db = bool(cat_match.get("matched_department_db"))
        except Exception:
            pass

    # Build Google-Card-style classified summary chips
    classified_fields: List[Dict[str, str]] = [
        {"label": "Document", "value": doc_type, "group": "classification"}
    ]
    if clinic_name:
        classified_fields.append({"label": "Clinic / Hospital", "value": clinic_name, "group": "classification"})
    if doctor_name:
        if matched_doctor_db:
            doc_val = f"{doctor_name} ({doctor_room})" if doctor_room else doctor_name
            classified_fields.append({"label": "Doctor (DB Matched)", "value": doc_val, "group": "clinical"})
        else:
            classified_fields.append({"label": "Doctor (Header)", "value": doctor_name, "group": "classification"})
    if clinic_phone:
        classified_fields.append({"label": "Clinic Phone", "value": clinic_phone, "group": "classification"})
    if patient_name:
        classified_fields.append({"label": "Patient Name", "value": patient_name, "group": "identity"})
    if phone:
        classified_fields.append({"label": "Patient Phone", "value": phone, "group": "identity"})
    if dob:
        classified_fields.append({"label": "DOB", "value": dob, "group": "identity"})
    if age is not None:
        classified_fields.append({"label": "Age", "value": f"{age} yrs", "group": "identity"})
    if gender:
        classified_fields.append({"label": "Gender", "value": gender, "group": "identity"})
    if national_id:
        id_lbl = "ABHA ID" if abha_id else ("Aadhaar" if aadhaar_id else ("PAN" if pan_id else "ID / Policy"))
        classified_fields.append({"label": id_lbl, "value": national_id, "group": "id"})
    if department_name:
        classified_fields.append({"label": "Department", "value": department_name, "group": "clinical"})
    if vitals.get("systolic_bp"):
        classified_fields.append({"label": "BP", "value": f"{vitals['systolic_bp']}/{vitals['diastolic_bp']} mmHg", "group": "clinical"})
    if vitals.get("heart_rate"):
        classified_fields.append({"label": "Pulse", "value": f"{vitals['heart_rate']} bpm", "group": "clinical"})
    if vitals.get("temperature_c"):
        classified_fields.append({"label": "Temp", "value": f"{vitals['temperature_c']}°C", "group": "clinical"})
    if vitals.get("spo2"):
        classified_fields.append({"label": "SpO2", "value": f"{vitals['spo2']}%", "group": "clinical"})
    if symptoms:
        classified_fields.append({"label": "Symptoms", "value": ", ".join(symptoms[:3]), "group": "clinical"})
    if medications:
        classified_fields.append({"label": "Medications", "value": ", ".join(medications[:3]), "group": "clinical"})

    needs_handwriting_review = bool(is_clinical and not patient_name)

    return {
        "patient_name": patient_name,
        "doctor_id": doctor_id or None,
        "doctor_name": doctor_name or None,
        "doctor_specialty": doctor_specialty or None,
        "doctor_room": doctor_room or None,
        "matched_doctor_db": matched_doctor_db,
        "clinic_name": clinic_name or None,
        "clinic_phone": clinic_phone or None,
        "phone": phone,
        "age": age,
        "dob": dob or None,
        "gender": gender or None,
        "national_id": national_id or None,
        "insurance_member": is_insurance,
        "insurance_id": insurance_id or None,
        "department_id": department_id or None,
        "department_name": department_name or None,
        "matched_department_db": matched_department_db,
        "vitals": vitals or None,
        "symptoms": symptoms,
        "medications": medications,
        "needs_review": needs_handwriting_review,
        "classified_fields": classified_fields,
    }


def scan_document_bytes(
    file_bytes: bytes,
    filename: str = "document.jpg",
    content_type: str = "",
) -> Dict[str, Any]:
    """
    Scan an uploaded image or PDF, decode any QR code, run multi-pass OCR + optional Vision VLM,
    classify document vs clinic/doctor vs patient fields safely, and return structured auto-fill data.
    """
    raw_text = ""
    qr_text = ""
    engine = "none"
    img = None

    is_pdf = filename.lower().endswith(".pdf") or content_type == "application/pdf"
    is_text = filename.lower().endswith((".txt", ".md", ".csv", ".log")) or content_type.startswith("text/")
    if is_pdf:
        raw_text, qr_text, engine = _extract_from_pdf(file_bytes)
    elif is_text:
        raw_text = file_bytes.decode("utf-8", errors="ignore").strip()
        engine = "plain_text"
    else:
        if np is not None and cv2 is not None:
            arr = np.frombuffer(file_bytes, np.uint8)
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if img is not None:
                qr_text = _decode_qr_from_image(img)
                raw_text, engine = _ocr_image_bytes(img)

    qr_fields = _parse_qr_payload(qr_text)
    vlm_fields = None
    # Try Vision VLM if image has no QR (or looks like handwritten clinic prescription)
    if img is not None and not qr_fields.get("patient_name"):
        vlm_fields, vlm_eng = _extract_with_vision_vlm(img, ocr_hint=raw_text)
        if vlm_fields:
            engine = f"{vlm_eng}+{engine}" if engine != "none" else vlm_eng

    combined_text = (raw_text + ("\n" + qr_text if qr_text and qr_text not in raw_text else "")).strip()

    doc_type, category, confidence = _classify_document(combined_text, qr_fields)
    if vlm_fields and vlm_fields.get("document_type") and doc_type == "General Document":
        doc_type = str(vlm_fields["document_type"])
    fields = _extract_fields(combined_text, qr_fields, doc_type, vlm_fields=vlm_fields)

    # Calibrate confidence honestly instead of reporting 90% when handwritten patient name wasn't read
    if fields.get("needs_review") and not vlm_fields:
        confidence = min(confidence, 0.58)
    elif vlm_fields and fields.get("patient_name"):
        confidence = max(confidence, 0.94)

    return {
        "ok": True,
        "document_type": doc_type,
        "category": category,
        "confidence": confidence,
        "ocr_engine": engine,
        "qr_detected": bool(qr_text),
        **fields,
        "raw_text": combined_text[:2000],
    }


def build_compact_scan_summary(scan: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Return a JSON-safe compact metadata summary of a scanned document for ticket/session persistence."""
    if not isinstance(scan, dict) or not scan:
        return {}
    raw_excerpt = re.sub(r"\s+", " ", str(scan.get("raw_text") or "")).strip()[:800]
    summary = {
        "document_type": scan.get("document_type"),
        "category": scan.get("category"),
        "ocr_engine": scan.get("ocr_engine"),
        "confidence": scan.get("confidence"),
        "clinic_name": scan.get("clinic_name"),
        "doctor_name": scan.get("doctor_name"),
        "department_name": scan.get("department_name"),
        "doc_patient_name": scan.get("patient_name") or None,
        "doc_age": scan.get("age"),
        "doc_gender": scan.get("gender"),
        "vitals": scan.get("vitals"),
        "symptoms": scan.get("symptoms") or [],
        "medications": scan.get("medications") or [],
        "needs_review": bool(scan.get("needs_review")),
        "ocr_excerpt": raw_excerpt or None,
    }
    return {k: v for k, v in summary.items() if v not in (None, "", [], {})}
