---
title: REKOV Qwen Cloud Engine
emoji: 🩺
colorFrom: emerald
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# REKOV Remote Qwen LLM (Free 16GB CPU Hugging Face Space)

Deploy this folder directly to a **Hugging Face Space (Docker SDK, CPU Basic 16GB RAM — Free)** to run `Qwen2.5-3B-Instruct` with an OpenAI-compatible `/v1/chat/completions` API and `/health` endpoint.

Then set **`REMOTE_LLM_URL`** = `https://<your-hf-username>-rekov-qwen.hf.space` inside REKOV **API Vault (`rekov_keys`)** so Render uses 0 MB extra RAM while running real-time Qwen across the full hospital database, and REKOV Awake keeps the Space warm 24/7.
