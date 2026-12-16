# Release v22.0 Design — Render Cloud LLM Architecture + Voice Notes Bottom Dock

Date: 2026-12-16
Branch: `cloud-llm-notes` (branched from `966c7ac`, tag `v21.9`)

## 1. Research Summary: Running an LLM on Render Free Cloud (512 MB RAM)
- **Constraint Measured:** Render Free Tier enforces a 512 MB RAM limit (`OOMKilled` on overrun). `Qwen/Qwen2.5-0.5B-Instruct-GGUF` weighs ~415 MB (`Q2_K`) to ~491 MB (`Q4_K_M`) before KV cache (~60-100 MB) and the FastAPI + Next.js static server (~150-200 MB). Loading weights in-process causes OOM crashes.
- **Live Cloud Probe Findings:**
  - `HF_TOKEN` on `router.huggingface.co` currently returns `HTTP 402` when free monthly Inference Provider credits are exhausted.
  - Keyless `https://text.pollinations.ai/openai` is capped at 1 reply per 45s per shared IP (`HTTP 402 FREE_LIMIT`).
- **Chosen Architecture (Zero Render RAM + Real-Time Full-DB Replies):**
  1. **Zero-RAM Multi-Provider Cloud + Free 16GB HF Space Cascade (`llm_brain.py`, `keys_vault.py`, `settings.py`, `CloudApiKeysPanel.tsx`):**
     - Supports custom OpenAI-compatible remote Qwen servers (`REMOTE_LLM_URL` / `REMOTE_LLM_MODEL` / `REMOTE_LLM_API_KEY`, plus ready-to-deploy `hf_qwen_space/Dockerfile` + `README.md` for a free 16GB Hugging Face Space running `Qwen2.5-3B-Instruct` on `llama.cpp`, kept awake via `awake/keeper.py`).
     - Supports card-free OpenAI-compatible cloud APIs stored in Supabase `public.rekov_keys`: **Groq** (`llama-3.1-8b-instant` / `llama-3.3-70b-versatile`), **Google Gemini** (`gemini-2.5-flash` / `gemini-2.0-flash`), **NVIDIA NIM** (`qwen/qwen2.5-7b-instruct`), **SambaNova** (`Meta-Llama-3.3-70B-Instruct`), **Cloudflare Workers AI** (`@cf/qwen/qwen2.5-7b-instruct-fp8`), **Cohere** (`command-r-08-2024`), **OpenRouter** (`openrouter/free`, `meta-llama/llama-3.3-70b-instruct:free`), OpenAI, and Hugging Face Router, with `timeout=(3.5, 9.0)` and `401/402/403/429` auto-cooldown.
  2. **Shared Real-Time Full-DB Grounded QA Engine (`rekov/app/services/ai_voice/db_qa_engine.py`):**
     - Answers live DB questions (lowest/highest fee, fastest wait, doctor room/fee/wait lookup, health combos/packages, department doctor counts, live queue waiting counts) directly from live `queue_service` / CSV / Supabase data — feeding computed facts to the LLM when active and serving accurate EN/HI deterministic answers whenever cloud quotas are exhausted.
     - Fixes `CHECK_DOCTORS_AI` question hijacking (`Dr. Priya Patel` in a question no longer forces booking `ASK_NAME`) and prevents `ASK_NAME` from swallowing DB questions as patient names.

## 2. Voice AI Chat Bottom Dock Rework (`VoiceAIChatModal.tsx`)
- Remove the large `Notes · Tap to record & decode` bar from under the header (keeping only the slim audio level bar + active runtime badge).
- Keep `[+ PDF]`, text input (`#rekov-voice-chat-form`), and `[KB]` inside the bottom input row.
- Move the 3 language circles (`IN+HI`, `EN-IN`, `HI`) to the left side of the outer bottom dock, place the `Notes` recorder button beside them (`flex: 1`), and place the `Send` button (`type="submit" form="rekov-voice-chat-form"`) on the right side of `Notes`.
