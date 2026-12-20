"""
rekov/app/services/ai_voice/llm_brain.py
========================================
Real Hybrid Neural AI Engine for RITMO (REKOV Hospital Assistant).

Inference Priority Cascade:
  1. Local Ollama server (`http://localhost:11434`) if running
  2. Cloud OpenAI-compatible API (`GROQ_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`,
     `GEMINI_API_KEY`, or `HF_TOKEN` when credits/quota are active; auto-cooldown on 401/402/403)
  3. Local Neural LLM (`Qwen/Qwen2.5-0.5B-Instruct` from local HuggingFace cache via PyTorch)
     pre-warmed in background with Targeted Hospital RAG so inference is ~1-3s on CPU.
"""

from __future__ import annotations

import json
import logging
import os
import pathlib
import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

# Cooldowns avoid burning 2-10s on unreachable/credit-exhausted endpoints every turn
_provider_cooldowns: Dict[str, float] = {}
_LOCAL_QWEN_CANDIDATES = [
    "Qwen/Qwen2.5-7B-Instruct",
    "Qwen/Qwen2.5-3B-Instruct",
    "Qwen/Qwen2.5-1.5B-Instruct",
    "Qwen/Qwen2.5-0.5B-Instruct",
]


def _snapshot_has_complete_weights(repo_id: str) -> bool:
    """Verify a cached HuggingFace Qwen snapshot has all required weights locally."""
    hub_dir = pathlib.Path.home() / ".cache" / "huggingface" / "hub"
    snap_root = hub_dir / f"models--{repo_id.replace('/', '--')}" / "snapshots"
    if not snap_root.is_dir():
        return False
    for snap in snap_root.iterdir():
        if not snap.is_dir():
            continue
        has_tok = (snap / "config.json").exists() and (
            (snap / "tokenizer.json").exists() or (snap / "vocab.json").exists()
        )
        if not has_tok:
            continue
        if (snap / "model.safetensors").exists() or (snap / "pytorch_model.bin").exists():
            return True
        idx_file = snap / "model.safetensors.index.json"
        if idx_file.exists():
            try:
                idx = json.loads(idx_file.read_text(encoding="utf-8"))
                shards = set((idx.get("weight_map") or {}).values())
                if shards and all((snap / s).exists() for s in shards):
                    return True
            except Exception:
                pass
    return False


def resolve_best_local_qwen_id() -> str:
    env_override = os.getenv("REKOV_LOCAL_LLM", "").strip()
    if env_override:
        return env_override
    for cand in _LOCAL_QWEN_CANDIDATES:
        if _snapshot_has_complete_weights(cand):
            return cand
    return "Qwen/Qwen2.5-0.5B-Instruct"


_LOCAL_MODEL_ID = resolve_best_local_qwen_id()

_PHONE_PII_RE = re.compile(r"(?<!\d)(?:\+?\d{1,3}[\s\-]?)?\d{10,12}(?!\d)")
_EMAIL_PII_RE = re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")
_AADHAAR_PII_RE = re.compile(r"\b\d{4}[\s\-]\d{4}[\s\-]\d{4}\b")
_REG_REF_PII_RE = re.compile(r"\b(?:REG#|VOICE-)[A-Za-z0-9]+\b", re.IGNORECASE)


def get_active_ai_mode() -> str:
    """Resolve runtime AI mode: 'local', 'huggingface', or 'simple'."""
    try:
        from app.core.config import settings
        cfg_mode = str(settings.CONFIG.get("ai_mode") or "").strip().lower()
    except Exception:
        cfg_mode = ""
    mode = (cfg_mode or os.getenv("REKOV_AI_MODE", "local")).strip().lower()
    return mode if mode in ("local", "huggingface", "simple") else "local"


def redact_pii(text: str, extra_names: Optional[List[str]] = None) -> str:
    """Scrub personal identifiers (phones, emails, IDs, patient names) before any LLM prompt."""
    out = str(text or "")
    if not out:
        return ""
    out = _PHONE_PII_RE.sub("[REDACTED_PHONE]", out)
    out = _EMAIL_PII_RE.sub("[REDACTED_EMAIL]", out)
    out = _AADHAAR_PII_RE.sub("[REDACTED_ID]", out)
    out = _REG_REF_PII_RE.sub("[REDACTED_REF]", out)
    if extra_names:
        for name in extra_names:
            clean_n = str(name or "").strip()
            if len(clean_n) >= 3:
                out = re.sub(r"\b" + re.escape(clean_n) + r"\b", "Patient", out, flags=re.IGNORECASE)
                for part in clean_n.split():
                    if len(part) >= 4:
                        out = re.sub(r"\b" + re.escape(part) + r"\b", "Patient", out, flags=re.IGNORECASE)
    return out


def _sanitize_messages_no_pii(messages: List[dict], extra_names: Optional[List[str]] = None) -> List[dict]:
    return [
        {"role": m.get("role", "user"), "content": redact_pii(m.get("content", ""), extra_names=extra_names)}
        for m in messages
    ]

_llm_lock = threading.Lock()
_gen_lock = threading.Lock()
_warm_guard = threading.Lock()
_warm_started = False
_warm_in_progress = False
_local_tokenizer = None
_local_model = None
_local_load_attempted = False
_local_load_error: Optional[str] = None
_active_backend_name = "warming"


def clean_room_label(room: Any) -> str:
    s = str(room or "").strip()
    if not s or s == "?":
        return "Reception Desk"
    # Collapse accidental "Room Room 103" -> "Room 103"
    s = re.sub(r"\b(room|er bay|bay)\s+\1\b", r"\1", s, flags=re.IGNORECASE)
    if re.match(r"^(room|er bay|bay|counter|ward|icu|lab)\b", s, flags=re.IGNORECASE):
        return s
    return f"Room {s}"


def clean_doctor_name(name: Any) -> str:
    """Return doctor name with a single 'Dr.' prefix (prevents 'Dr. Dr. ...')."""
    s = str(name or "").strip()
    if not s or s == "?":
        return "Duty Specialist"
    s = re.sub(r"^(?:dr\.?\s+|doctor\s+)+", "", s, flags=re.IGNORECASE).strip()
    return f"Dr. {s}" if s else "Duty Specialist"


def clean_fee_value(fee: Any) -> str:
    try:
        val = float(str(fee).replace(",", "").strip())
        return str(int(val)) if val.is_integer() else f"{val:.2f}"
    except Exception:
        return str(fee or "0").strip()


def clean_reply_text(text: str, finish_sentence: bool = False) -> str:
    """Normalize LLM / fallback output for natural voice + plain chat display."""
    if not text:
        return ""
    out = text.strip()
    # Fix duplicated room prefixes ("Room Room 103" -> "Room 103")
    out = re.sub(r"\bRoom\s+Room\b", "Room", out, flags=re.IGNORECASE)
    # Remove markdown bold/italic/heading syntax while preserving [label](url) links
    out = re.sub(r"\*\*(.*?)\*\*", r"\1", out)
    out = re.sub(r"(?<!\*)\*(?!\*)(.*?)\*", r"\1", out)
    out = re.sub(r"^#{1,6}\s*", "", out, flags=re.MULTILINE)
    out = out.replace("`", "")
    out = re.sub(r"[ \t]{2,}", " ", out)
    out = re.sub(r"\n{3,}", "\n\n", out).strip()
    # If truncated mid-sentence or ending on a dangling title like "Dr.", trim cleanly to the last complete sentence
    if finish_sentence and out and (out[-1] not in ".!?" or re.search(r"\b(?:Dr|Mr|Mrs|Ms|St|Rs)\.$", out)):
        sentence_ends = list(re.finditer(r"(?<!\bDr)(?<!\bMr)(?<!\bMs)(?<!\bRs)(?<!\bSt)[.!?](?=\s|$)", out))
        if sentence_ends:
            last_end = sentence_ends[-1].end()
            if last_end >= 20:
                out = out[:last_end].strip()
    return out


def _in_cooldown(key: str) -> bool:
    return time.monotonic() < _provider_cooldowns.get(key, 0.0)


def _set_cooldown(key: str, seconds: float) -> None:
    _provider_cooldowns[key] = time.monotonic() + seconds


def _ensure_local_qwen() -> Tuple[Any, Any]:
    """Thread-safe lazy loader for cached Qwen2.5-0.5B-Instruct on CPU."""
    global _local_tokenizer, _local_model, _local_load_attempted, _local_load_error, _active_backend_name

    if _local_model is not None and _local_tokenizer is not None:
        return _local_tokenizer, _local_model

    with _llm_lock:
        if _local_model is not None and _local_tokenizer is not None:
            return _local_tokenizer, _local_model
        if _local_load_attempted and _local_load_error:
            return None, None

        _local_load_attempted = True
        try:
            t0 = time.monotonic()
            import torch
            from transformers import AutoModelForCausalLM, AutoTokenizer

            # Keep CPU usage high enough for snappy <5s local Qwen generation without starving event loop
            cpu_cnt = os.cpu_count() or 8
            torch.set_num_threads(min(8, max(4, cpu_cnt // 2)))

            tok = AutoTokenizer.from_pretrained(_LOCAL_MODEL_ID, local_files_only=True)
            mod = AutoModelForCausalLM.from_pretrained(
                _LOCAL_MODEL_ID,
                local_files_only=True,
                dtype=torch.float32,
            )
            mod.eval()
            _local_tokenizer = tok
            _local_model = mod
            _local_load_error = None
            _active_backend_name = f"local:{_LOCAL_MODEL_ID}"
            print(f"[LLM] Local neural brain ready ({_LOCAL_MODEL_ID}) in {time.monotonic() - t0:.2f}s")
            return _local_tokenizer, _local_model
        except Exception as e:
            _local_load_error = str(e)
            print(f"[LLM] Could not load local {_LOCAL_MODEL_ID}: {e}")
            return None, None


def warm_llm_async(delay_s: float = 2.0) -> None:
    """Delay local neural warmup slightly so HTTP routes bind & respond instantly at boot."""
    global _warm_started, _warm_in_progress
    if _local_model is not None or _local_load_error is not None:
        return
    with _warm_guard:
        if _warm_started or _local_model is not None:
            return
        _warm_started = True
        _warm_in_progress = True

    def _warm():
        global _warm_in_progress
        try:
            if delay_s > 0:
                time.sleep(delay_s)
            _ensure_local_qwen()
        finally:
            _warm_in_progress = False

    threading.Thread(target=_warm, name="QwenWarm", daemon=True).start()


def get_configured_cloud_providers(hf_token: str = "") -> List[str]:
    """Return ordered list of non-empty cloud/remote LLM provider identifiers currently active & off cooldown."""
    providers: List[str] = []
    if _resolve_cfg_or_env("remote_llm_url", "REMOTE_LLM_URL", "REKOV_REMOTE_LLM_URL") and not _in_cooldown("remote_llm"):
        providers.append("remote_llm")
    if _resolve_cfg_or_env("groq_api_key", "GROQ_API_KEY") and not _in_cooldown("groq"):
        providers.append("groq")
    if _resolve_cfg_or_env("gemini_api_key", "GEMINI_API_KEY") and not _in_cooldown("gemini"):
        providers.append("gemini")
    if _resolve_cfg_or_env("nvidia_api_key", "NVIDIA_API_KEY") and not _in_cooldown("nvidia"):
        providers.append("nvidia")
    if _resolve_cfg_or_env("sambanova_api_key", "SAMBANOVA_API_KEY") and not _in_cooldown("sambanova"):
        providers.append("sambanova")
    if (
        _resolve_cfg_or_env("cloudflare_api_token", "CLOUDFLARE_API_TOKEN")
        and _resolve_cfg_or_env("cloudflare_account_id", "CLOUDFLARE_ACCOUNT_ID")
        and not _in_cooldown("cloudflare")
    ):
        providers.append("cloudflare")
    if _resolve_cfg_or_env("cohere_api_key", "COHERE_API_KEY") and not _in_cooldown("cohere"):
        providers.append("cohere")
    if _resolve_cfg_or_env("openrouter_api_key", "OPENROUTER_API_KEY") and not _in_cooldown("openrouter"):
        providers.append("openrouter")
    if _resolve_cfg_or_env("openai_api_key", "OPENAI_API_KEY") and not _in_cooldown("openai"):
        providers.append("openai")
    eff_hf = (hf_token or _resolve_cfg_or_env("hf_token", "HF_TOKEN", "HF_API_TOKEN", "HUGGINGFACE_API_KEY")).strip()
    if eff_hf and len(eff_hf) > 10 and not eff_hf.startswith("YOUR_") and not _in_cooldown("hf"):
        providers.append("hf")
    return providers


def has_configured_cloud_or_remote_llm(hf_token: str = "") -> bool:
    """Return True if at least one zero-RAM remote or free-tier cloud LLM provider is ready."""
    return bool(get_configured_cloud_providers(hf_token=hf_token) or _local_model is not None)


def get_llm_status() -> dict:
    configured_cloud = get_configured_cloud_providers()
    remote_url = _resolve_cfg_or_env("remote_llm_url", "REMOTE_LLM_URL", "REKOV_REMOTE_LLM_URL")
    return {
        "local_model_id": _LOCAL_MODEL_ID,
        "local_ready": _local_model is not None,
        "local_warming": _warm_in_progress,
        "local_error": _local_load_error,
        "cloud_ready": bool(configured_cloud),
        "cloud_providers_configured": configured_cloud,
        "remote_llm_configured": bool(remote_url),
        "active_backend": (
            _active_backend_name
            if (_local_model is not None or configured_cloud)
            else ("warming" if _warm_in_progress else "db-rag:deterministic")
        ),
    }


def _select_rag_records(
    user_message: str,
    departments: List[dict],
    doctors: List[dict],
    combos: List[dict],
    matched_dept_id: Optional[str] = None,
) -> Tuple[List[dict], List[dict], List[dict]]:
    """
    Pick only the top relevant departments, doctors, and packages for this query
    so local 0.5B context stays focused, factual, and fast (<3s).
    """
    lower = (user_message or "").lower()
    words = [w for w in re.findall(r"[a-zA-Z]{3,}", lower) if w not in {"what", "which", "when", "where", "how", "many", "much", "does", "with", "have", "need", "want", "please", "doctor", "help", "can", "you", "the", "for", "are", "is"}]

    scored_depts: List[Tuple[int, dict]] = []
    for d in departments:
        s = 0
        did = d.get("id", "")
        if matched_dept_id and did == matched_dept_id:
            s += 10
        hay = f"{d.get('name', '')} {d.get('code', '')} {d.get('description', '')}".lower()
        for w in words:
            if w in hay:
                s += 3
        if s > 0:
            scored_depts.append((s, d))
    scored_depts.sort(key=lambda x: x[0], reverse=True)
    top_depts = [d for _, d in scored_depts[:3]]
    if not top_depts:
        # Compact overview of core departments for general inquiries
        preferred = {"dep_gen", "dep_card", "dep_ortho", "dep_neuro", "dep_ped", "dep_emg"}
        top_depts = [d for d in departments if d.get("id") in preferred][:5]

    top_dept_ids = {d.get("id") for d in top_depts}

    scored_docs: List[Tuple[int, dict]] = []
    for doc in doctors:
        if str(doc.get("is_available", "")).lower() not in ("true", "1", "yes"):
            continue
        s = 0
        if matched_dept_id and doc.get("department_id") == matched_dept_id:
            s += 25
        elif doc.get("department_id") in top_dept_ids:
            s += 4
        hay = f"{doc.get('name', '')} {doc.get('specialty', '')} {doc.get('room_number', '')}".lower()
        for w in words:
            if w in hay:
                s += 6
        if s > 0:
            scored_docs.append((s, doc))
    scored_docs.sort(key=lambda x: (x[0], float(x[1].get("rating", 0) or 0)), reverse=True)
    top_docs = [doc for _, doc in scored_docs[:4]]
    if not top_docs:
        avail = [doc for doc in doctors if str(doc.get("is_available", "")).lower() in ("true", "1", "yes")]
        avail.sort(key=lambda d: float(d.get("rating", 0) or 0), reverse=True)
        top_docs = avail[:3]

    top_combos: List[dict] = []
    if combos and any(k in lower for k in ["package", "combo", "checkup", "plan", "price", "cost", "fee", "fees", "rate", "test", "health check", "kitna", "kharcha", "paisa", "daam"]):
        top_combos = combos[:4]

    return top_depts, top_docs, top_combos


def build_rag_system_prompt(
    user_message: str,
    lang: str,
    departments: List[dict],
    doctors: List[dict],
    combos: List[dict],
    recent_tickets: List[Any] | None = None,
    screen_context: Optional[dict] = None,
    matched_dept_id: Optional[str] = None,
    pending_action: Optional[dict] = None,
    last_ticket: Optional[dict] = None,
    clinical_hint: Optional[str] = None,
    include_pii: bool = False,
) -> str:
    top_depts, top_docs, top_combos = _select_rag_records(
        user_message, departments, doctors, combos, matched_dept_id=matched_dept_id
    )
    dept_lookup = {d.get("id"): d.get("name") for d in departments}

    lines = [
        "You are RITMO, REKOV Hospital's AI Receptionist.",
        "Live on-duty doctors, rooms, wait times, and fees are listed below. Answer in 1-2 short complete sentences naming the real doctor, room, wait time, and Rs fee, and ask if they want to book.",
    ]

    if clinical_hint:
        lines.append(f"Patient Symptom Meaning: {clinical_hint}.")

    if screen_context:
        step = screen_context.get("step") or ""
        sel_dept = screen_context.get("selected_department") or ""
        sel_doc = screen_context.get("selected_doctor") or ""
        sc_bits = [b for b in [f"Screen={step}" if step else "", f"Dept={sel_dept}" if sel_dept else "", f"Doc={sel_doc}" if sel_doc else ""] if b]
        if include_pii and screen_context.get("patient_name"):
            sc_bits.append(f"Name={screen_context.get('patient_name')}")
        if sc_bits:
            lines.append("Kiosk Context: " + ", ".join(sc_bits))

    if pending_action:
        lines.append(
            f"Pending Selection: {pending_action.get('doctor_name', '')} ({pending_action.get('dept_id', '')}, stage={pending_action.get('stage', '')})."
        )

    if last_ticket and isinstance(last_ticket, dict):
        t_bits = [
            f"Doctor={last_ticket.get('doctor_name', '?')}",
            f"Dept={last_ticket.get('department_name', '?')}",
            clean_room_label(last_ticket.get("room_number", "?")),
            f"Fee=Rs {clean_fee_value(last_ticket.get('total_fee', 0))}",
        ]
        if include_pii:
            t_bits.insert(0, f"Token={last_ticket.get('token_number', '?')}")
        lines.append("Current Visit Context: " + ", ".join(t_bits) + ".")

    if top_depts:
        dept_summary = "; ".join(
            f"{d.get('name', '?')} ({d.get('code', '?')}, wait ~{d.get('wait_time_minutes', '10')} min)"
            for d in top_depts[:4]
        )
        lines.append("Matching Departments: " + dept_summary)

    doc_entries = [
        f"{doc.get('name', '?')} ({dept_lookup.get(doc.get('department_id'), 'Specialist')}, {clean_room_label(doc.get('room_number'))}, Fee: Rs {clean_fee_value(doc.get('consultation_fee'))}, Wait: {doc.get('estimated_wait_minutes', '?')}m)"
        for doc in top_docs[:4]
    ]
    if matched_dept_id and doc_entries:
        b_dept = dept_lookup.get(matched_dept_id, "Specialist Care")
        lines.append(f"On-Duty {b_dept} Doctors Right Now: " + "; ".join(doc_entries) + ". Recommend the doctor, room, Consultation Fee, wait time, and help them decide.")
    elif doc_entries:
        lines.append("On-Duty Doctors Right Now: " + "; ".join(doc_entries))

    try:
        from app.services.ai_voice.db_qa_engine import compute_catalog_aggregates
        agg = compute_catalog_aggregates(departments, doctors, combos, matched_dept_id=matched_dept_id)
        if agg:
            lines.append("Verified Catalog Facts: " + agg)
    except Exception:
        pass

    if top_combos:
        lines.append("Health Packages: " + "; ".join(
            f"{c.get('title', '?')} Rs {clean_fee_value(c.get('price'))}" for c in top_combos[:4]
        ))

    if recent_tickets and not matched_dept_id and any(k in (user_message or "").lower() for k in ["ticket", "token", "queue", "status", "wait", "waiting", "patients"]):
        waiting_cnt = sum(1 for t in recent_tickets if str(getattr(t, "status", "") or "").upper() in ("WAITING", "NOW_CALLING"))
        lines.append(f"Queue Snapshot: {waiting_cnt} active/waiting among recent {len(recent_tickets)} tickets.")

    return "\n".join(lines)


def _call_ollama(messages: List[dict], model_name: Optional[str] = None) -> Optional[str]:
    if _in_cooldown("ollama"):
        return None
    base_url = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    model = (model_name or os.getenv("OLLAMA_MODEL", "qwen2.5:3b")).strip()
    try:
        r = requests.post(
            f"{base_url}/api/chat",
            json={"model": model, "messages": messages, "stream": False, "options": {"temperature": 0.4, "num_predict": 140}},
            timeout=(0.4, 8.0),
        )
        if r.status_code == 200:
            data = r.json()
            txt = (data.get("message") or {}).get("content", "").strip()
            if txt:
                return txt
        _set_cooldown("ollama", 30.0)
    except Exception:
        _set_cooldown("ollama", 30.0)
    return None


def _resolve_cfg_or_env(*names: str) -> str:
    try:
        from app.core.config import settings
        for n in names:
            v = str(settings.CONFIG.get(n) or "").strip()
            if v and not v.startswith("YOUR_"):
                return v
    except Exception:
        pass
    for n in names:
        v = os.getenv(n, "").strip()
        if v and not v.startswith("YOUR_"):
            return v
    return ""


_FLUID_CLOUD_CATALOG_DEFS = (
    ("groq", ("groq_api_key", "GROQ_API_KEY"), "GROQ_MODEL", "llama-3.1-8b-instant"),
    ("gemini", ("gemini_api_key", "GEMINI_API_KEY"), "GEMINI_MODEL", "gemini-2.5-flash"),
    ("nvidia", ("nvidia_api_key", "NVIDIA_API_KEY"), "NVIDIA_MODEL", "qwen/qwen2.5-7b-instruct"),
    ("sambanova", ("sambanova_api_key", "SAMBANOVA_API_KEY"), "SAMBANOVA_MODEL", "Meta-Llama-3.3-70B-Instruct"),
    ("openrouter", ("openrouter_api_key", "OPENROUTER_API_KEY"), "OPENROUTER_MODEL", "openrouter/free"),
    ("openai", ("openai_api_key", "OPENAI_API_KEY"), "OPENAI_MODEL", "gpt-4o-mini"),
    ("cohere", ("cohere_api_key", "COHERE_API_KEY"), "COHERE_MODEL", "command-r-08-2024"),
)
_HF_CLOUD_MODELS = (
    "Qwen/Qwen2.5-72B-Instruct",
    "meta-llama/Llama-3.1-8B-Instruct",
)
_RUNTIME_MODEL_LOCK = threading.Lock()
_RUNTIME_MODEL_ID = ""


def get_runtime_model_selection() -> str:
    """Return the active Fluid AI model selection identifier (defaults to 'auto')."""
    with _RUNTIME_MODEL_LOCK:
        if _RUNTIME_MODEL_ID:
            return _RUNTIME_MODEL_ID
    try:
        from app.core.config import settings

        cfg_val = str(settings.CONFIG.get("fluid_model_id") or "").strip()
        if cfg_val:
            return cfg_val
    except Exception:
        pass
    return "auto"


def set_runtime_model_selection(model_id: str) -> str:
    """Persist and activate the chosen Fluid AI model selection in real time."""
    global _RUNTIME_MODEL_ID
    clean = (model_id or "auto").strip() or "auto"
    with _RUNTIME_MODEL_LOCK:
        _RUNTIME_MODEL_ID = clean
    try:
        from app.core.config import save_config_key

        save_config_key("fluid_model_id", clean)
    except Exception:
        pass
    return clean


def list_available_models() -> List[Dict[str, Any]]:
    """Inspect configured cloud keys, local HF weights, and Ollama daemon to return live model choices."""
    active_mode = get_active_ai_mode()
    selected = get_runtime_model_selection()
    hf_tok = _resolve_cfg_or_env("hf_token", "HF_TOKEN", "HF_API_TOKEN", "HUGGINGFACE_API_KEY")
    models: List[Dict[str, Any]] = [
        {
            "id": "auto",
            "label": "Qwen 2.5 Core (Fluid AI Orchestrator)",
            "provider": "qwen-core",
            "tier": active_mode,
            "configured": True,
            "available": True,
            "warm": _local_model is not None,
            "selected": selected == "auto",
        }
    ]

    for cand in _LOCAL_QWEN_CANDIDATES:
        installed = _snapshot_has_complete_weights(cand)
        models.append(
            {
                "id": f"local:{cand}",
                "label": f"{cand.split('/')[-1]} (On-Device)",
                "provider": "local",
                "tier": "offline",
                "configured": installed,
                "available": installed,
                "warm": (_local_model is not None and _LOCAL_MODEL_ID == cand),
                "selected": selected == f"local:{cand}",
            }
        )

    ollama_models: List[str] = []
    try:
        base_url = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
        resp = requests.get(f"{base_url}/api/tags", timeout=0.35)
        if resp.status_code == 200:
            for item in (resp.json().get("models") or []):
                mname = str(item.get("name") or "").strip()
                if mname:
                    ollama_models.append(mname)
    except Exception:
        pass
    default_ollama = os.getenv("OLLAMA_MODEL", "qwen2.5:3b").strip()
    if default_ollama and default_ollama not in ollama_models:
        ollama_models.insert(0, default_ollama)
    for mname in ollama_models[:6]:
        live_tag = bool(not _in_cooldown("ollama"))
        models.append(
            {
                "id": f"ollama:{mname}",
                "label": f"Ollama · {mname}",
                "provider": "ollama",
                "tier": "local",
                "configured": True,
                "available": live_tag,
                "warm": False,
                "selected": selected == f"ollama:{mname}",
            }
        )

    for prov, key_names, env_model_var, default_model in _FLUID_CLOUD_CATALOG_DEFS:
        key_val = _resolve_cfg_or_env(*key_names)
        mname = _resolve_cfg_or_env(env_model_var.lower(), env_model_var) or default_model
        is_cfg = bool(key_val)
        models.append(
            {
                "id": f"{prov}:{mname}",
                "label": f"{prov.capitalize()} · {mname}",
                "provider": prov,
                "tier": "cloud",
                "configured": is_cfg,
                "available": is_cfg and not _in_cooldown(prov),
                "warm": is_cfg,
                "selected": selected == f"{prov}:{mname}",
            }
        )

    hf_ok = bool(hf_tok and len(hf_tok) > 10 and not hf_tok.startswith("YOUR_"))
    for hf_m in _HF_CLOUD_MODELS:
        models.append(
            {
                "id": f"hf:{hf_m}",
                "label": f"HF Router · {hf_m.split('/')[-1]}",
                "provider": "huggingface",
                "tier": "cloud",
                "configured": hf_ok,
                "available": hf_ok and not _in_cooldown("hf"),
                "warm": hf_ok,
                "selected": selected == f"hf:{hf_m}",
            }
        )

    models.append(
        {
            "id": "simple:deterministic",
            "label": "Verified CSV Engine (Instant)",
            "provider": "deterministic",
            "tier": "instant",
            "configured": True,
            "available": True,
            "warm": True,
            "selected": selected == "simple:deterministic",
        }
    )
    return models


def _call_cloud_openai_compatible(
    messages: List[dict],
    hf_token: str = "",
    preferred_provider: Optional[str] = None,
    preferred_model: Optional[str] = None,
) -> Optional[Tuple[str, str]]:
    candidates: List[Tuple[str, str, str, str]] = []

    remote_url = _resolve_cfg_or_env("remote_llm_url", "REMOTE_LLM_URL", "REKOV_REMOTE_LLM_URL").rstrip("/")
    if remote_url and not _in_cooldown("remote_llm"):
        rem_ep = remote_url if remote_url.endswith("/chat/completions") else (
            f"{remote_url}/chat/completions" if remote_url.endswith("/v1") else f"{remote_url}/v1/chat/completions"
        )
        rem_key = _resolve_cfg_or_env("remote_llm_api_key", "REMOTE_LLM_API_KEY") or _resolve_cfg_or_env("hf_token", "HF_TOKEN") or "rekov-remote"
        rem_model = _resolve_cfg_or_env("remote_llm_model", "REMOTE_LLM_MODEL") or "qwen2.5-3b-instruct"
        candidates.append(("remote_llm", rem_ep, rem_key, rem_model))

    groq_key = _resolve_cfg_or_env("groq_api_key", "GROQ_API_KEY")
    if groq_key and not _in_cooldown("groq"):
        g_mod = _resolve_cfg_or_env("groq_model", "GROQ_MODEL") or "llama-3.1-8b-instant"
        candidates.append(("groq", "https://api.groq.com/openai/v1/chat/completions", groq_key, g_mod))
        if g_mod != "llama-3.3-70b-versatile":
            candidates.append(("groq", "https://api.groq.com/openai/v1/chat/completions", groq_key, "llama-3.3-70b-versatile"))

    gemini_key = _resolve_cfg_or_env("gemini_api_key", "GEMINI_API_KEY")
    if gemini_key and not _in_cooldown("gemini"):
        gem_mod = _resolve_cfg_or_env("gemini_model", "GEMINI_MODEL") or "gemini-2.5-flash"
        candidates.append(("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", gemini_key, gem_mod))
        if gem_mod != "gemini-2.0-flash":
            candidates.append(("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", gemini_key, "gemini-2.0-flash"))

    nvidia_key = _resolve_cfg_or_env("nvidia_api_key", "NVIDIA_API_KEY")
    if nvidia_key and not _in_cooldown("nvidia"):
        nv_mod = _resolve_cfg_or_env("nvidia_model", "NVIDIA_MODEL") or "qwen/qwen2.5-7b-instruct"
        candidates.append(("nvidia", "https://integrate.api.nvidia.com/v1/chat/completions", nvidia_key, nv_mod))

    samba_key = _resolve_cfg_or_env("sambanova_api_key", "SAMBANOVA_API_KEY")
    if samba_key and not _in_cooldown("sambanova"):
        sb_mod = _resolve_cfg_or_env("sambanova_model", "SAMBANOVA_MODEL") or "Meta-Llama-3.3-70B-Instruct"
        candidates.append(("sambanova", "https://api.sambanova.ai/v1/chat/completions", samba_key, sb_mod))

    cf_tok = _resolve_cfg_or_env("cloudflare_api_token", "CLOUDFLARE_API_TOKEN")
    cf_acc = _resolve_cfg_or_env("cloudflare_account_id", "CLOUDFLARE_ACCOUNT_ID")
    if cf_tok and cf_acc and not _in_cooldown("cloudflare"):
        cf_mod = _resolve_cfg_or_env("cloudflare_model", "CLOUDFLARE_MODEL") or "@cf/qwen/qwen2.5-7b-instruct-fp8"
        candidates.append(("cloudflare", f"https://api.cloudflare.com/client/v4/accounts/{cf_acc}/ai/v1/chat/completions", cf_tok, cf_mod))

    cohere_key = _resolve_cfg_or_env("cohere_api_key", "COHERE_API_KEY")
    if cohere_key and not _in_cooldown("cohere"):
        co_mod = _resolve_cfg_or_env("cohere_model", "COHERE_MODEL") or "command-r-08-2024"
        candidates.append(("cohere", "https://api.cohere.ai/compatibility/v1/chat/completions", cohere_key, co_mod))

    openrouter_key = _resolve_cfg_or_env("openrouter_api_key", "OPENROUTER_API_KEY")
    if openrouter_key and not _in_cooldown("openrouter"):
        or_mod = _resolve_cfg_or_env("openrouter_model", "OPENROUTER_MODEL") or "openrouter/free"
        candidates.append(("openrouter", "https://openrouter.ai/api/v1/chat/completions", openrouter_key, or_mod))
        if or_mod != "meta-llama/llama-3.3-70b-instruct:free":
            candidates.append(("openrouter", "https://openrouter.ai/api/v1/chat/completions", openrouter_key, "meta-llama/llama-3.3-70b-instruct:free"))

    openai_key = _resolve_cfg_or_env("openai_api_key", "OPENAI_API_KEY")
    if openai_key and not _in_cooldown("openai"):
        oa_mod = _resolve_cfg_or_env("openai_model", "OPENAI_MODEL") or "gpt-4o-mini"
        candidates.append(("openai", "https://api.openai.com/v1/chat/completions", openai_key, oa_mod))

    eff_hf = (hf_token or _resolve_cfg_or_env("hf_token", "HF_TOKEN", "HF_API_TOKEN", "HUGGINGFACE_API_KEY")).strip()
    if eff_hf and len(eff_hf) > 10 and not eff_hf.startswith("YOUR_") and (not _in_cooldown("hf") or preferred_provider == "hf"):
        candidates.append(("hf", "https://router.huggingface.co/v1/chat/completions", eff_hf, "Qwen/Qwen2.5-72B-Instruct"))
        candidates.append(("hf", "https://router.huggingface.co/v1/chat/completions", eff_hf, "meta-llama/Llama-3.1-8B-Instruct"))

    if preferred_provider:
        if preferred_model:
            for idx, (prov, ep, k, m) in enumerate(list(candidates)):
                if prov == preferred_provider:
                    candidates.insert(0, (prov, ep, k, preferred_model))
                    break
        candidates.sort(key=lambda item: 0 if item[0] == preferred_provider else 1)

    for name, url, key, model in candidates:
        if _in_cooldown(name) and name != preferred_provider:
            continue
        try:
            headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": "REKOV-LLM/1.0"}
            if name == "openrouter":
                headers["HTTP-Referer"] = "https://rekov-6klc.onrender.com"
                headers["X-Title"] = "REKOV Hospital AI"
            r = requests.post(
                url,
                headers=headers,
                json={"model": model, "messages": messages, "max_tokens": 160, "temperature": 0.35},
                timeout=(3.5, 9.0),
            )
            if r.status_code == 200:
                choices = r.json().get("choices", [])
                if choices and choices[0].get("message", {}).get("content"):
                    return choices[0]["message"]["content"].strip(), f"online:{name}:{model}"
            elif r.status_code in (401, 402, 403, 429):
                cooldown_secs = 3600.0 if r.status_code == 402 else (120.0 if r.status_code == 429 else 300.0)
                reason = " (credits/quota exhausted)" if r.status_code in (402, 429) else ""
                print(f"[LLM] {name} returned {r.status_code}{reason}; cooling down provider for {int(cooldown_secs)}s.")
                _set_cooldown(name, cooldown_secs)
            elif r.status_code >= 500 or r.status_code == 400:
                print(f"[LLM] {name} model={model} returned HTTP {r.status_code}")
                if name != "groq" and name != "gemini" and name != "openrouter":
                    _set_cooldown(name, 45.0)
        except Exception as e:
            print(f"[LLM] {name} ({model}) call failed: {e}")
            _set_cooldown(name, 30.0)
    return None


def _call_local_qwen(messages: List[dict], max_new_tokens: int = 64, max_time: float = 25.0) -> Optional[str]:
    tok, mod = _ensure_local_qwen()
    if tok is None or mod is None:
        return None

    try:
        import torch

        with _gen_lock:
            prompt_text = tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
            inputs = tok([prompt_text], return_tensors="pt")
            input_len = inputs["input_ids"].shape[1]
            with torch.inference_mode():
                output_ids = mod.generate(
                    **inputs,
                    max_new_tokens=max_new_tokens,
                    max_time=max_time,
                    do_sample=False,
                    temperature=None,
                    top_p=None,
                    top_k=None,
                    repetition_penalty=1.08,
                )
            raw = tok.decode(output_ids[0][input_len:], skip_special_tokens=True).strip()
            return raw or None
    except Exception as e:
        print(f"[LLM] Local Qwen generation failed: {e}")
        return None


def generate_llm_reply(
    system_prompt: str,
    history: List[dict],
    user_message: str,
    hf_token: str = "",
    offline_only: Optional[bool] = None,
    max_new_tokens: int = 64,
    max_history: int = 2,
    force_qwen: bool = False,
    extra_pii_names: Optional[List[str]] = None,
    model_override: Optional[str] = None,
) -> Tuple[Optional[str], str]:
    """
    Run Qwen's best available online or offline model and return `(cleaned_reply, backend_name)`.
    - Always scrubs personal identifiers (`redact_pii`) before sending context to any LLM.
    - Respects `ai_mode` and optional `model_override` from Fluid AI Model Select.
    """
    global _active_backend_name

    selected_model = (model_override if model_override is not None else (get_runtime_model_selection() or "auto")).strip()
    if selected_model == "simple:deterministic":
        return None, "simple:deterministic"

    active_mode = get_active_ai_mode()
    if active_mode == "simple" and not force_qwen and selected_model == "auto":
        return None, "simple:scripted"

    raw_messages: List[dict] = [{"role": "system", "content": system_prompt}]
    prior = history[:-1] if history and history[-1].get("role") == "user" else history
    for m in prior[-max_history:]:
        role = m.get("role")
        content = (m.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            raw_messages.append({"role": role, "content": content})
    raw_messages.append({"role": "user", "content": user_message})
    messages = _sanitize_messages_no_pii(raw_messages, extra_names=extra_pii_names)

    pref_provider: Optional[str] = None
    pref_model: Optional[str] = None
    if ":" in selected_model and selected_model != "auto":
        pref_provider, pref_model = selected_model.split(":", 1)

    def _try_cloud() -> Optional[Tuple[str, str]]:
        cloud_res = _call_cloud_openai_compatible(
            messages,
            hf_token=hf_token,
            preferred_provider=pref_provider if pref_provider in ("remote_llm", "groq", "gemini", "nvidia", "sambanova", "cloudflare", "cohere", "openrouter", "openai", "hf") else None,
            preferred_model=pref_model,
        )
        if cloud_res:
            raw_txt, cloud_label = cloud_res if isinstance(cloud_res, tuple) else (cloud_res, "online:Qwen")
            return clean_reply_text(raw_txt, finish_sentence=True), cloud_label
        return None

    def _try_ollama() -> Optional[Tuple[str, str]]:
        raw = _call_ollama(messages, model_name=pref_model if pref_provider == "ollama" else None)
        if raw:
            return clean_reply_text(raw, finish_sentence=True), "offline:ollama-qwen"
        return None

    def _try_local() -> Optional[Tuple[str, str]]:
        global _LOCAL_MODEL_ID, _local_model, _local_tokenizer
        if pref_provider == "local" and pref_model and pref_model != _LOCAL_MODEL_ID:
            if _snapshot_has_complete_weights(pref_model):
                _LOCAL_MODEL_ID = pref_model
                _local_model = None
                _local_tokenizer = None
        if _local_model is None and (_warm_in_progress or os.getenv("REKOV_NONBLOCKING_COLD_LLM", "0") == "1"):
            warm_llm_async(delay_s=0.0)
            return None
        raw = _call_local_qwen(messages, max_new_tokens=max_new_tokens)
        if raw:
            return clean_reply_text(raw, finish_sentence=True), f"offline:{_LOCAL_MODEL_ID}"
        return None

    prefer_offline = (
        offline_only
        if offline_only is not None
        else os.getenv("REKOV_OFFLINE_FIRST", "0").strip().lower() in ("1", "true", "yes")
    )

    if pref_provider in ("remote_llm", "groq", "gemini", "nvidia", "sambanova", "cloudflare", "cohere", "openrouter", "openai", "hf"):
        cascade = (_try_cloud, _try_ollama, _try_local)
    elif pref_provider == "ollama":
        cascade = (_try_ollama, _try_local, _try_cloud)
    elif pref_provider == "local":
        cascade = (_try_local, _try_ollama, _try_cloud)
    elif active_mode == "local" or prefer_offline:
        cascade = (_try_ollama, _try_local) if offline_only else (_try_ollama, _try_local, _try_cloud)
    elif active_mode == "simple":
        # Mostly local-focused cascade, falling back seamlessly to pre-configured HF if local isn't cached/ready
        if _local_model is not None or _snapshot_has_complete_weights(_LOCAL_MODEL_ID):
            cascade = (_try_ollama, _try_local, _try_cloud)
        else:
            cascade = (_try_ollama, _try_cloud, _try_local)
    else:
        # huggingface mode
        cascade = (_try_cloud, _try_ollama, _try_local)

    for step_fn in cascade:
        hit = step_fn()
        if hit and hit[0]:
            _active_backend_name = hit[1]
            return hit

    return None, "offline:fallback"
