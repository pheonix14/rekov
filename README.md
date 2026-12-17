<div align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=009688&height=200&section=header&text=MediVERSE&fontSize=80&fontAlignY=35&desc=The%20Next-Gen%20Hospital%20Queue%20%26%20AI%20Assistant&descAlignY=55&descAlign=50" />
  
  <p align="center">
    <strong>Revolutionizing Healthcare Management with AI, Voice, and Seamless Automation</strong>
  </p>

  <p align="center">
    <a href="https://github.com/pheonix14/rekov/releases"><img src="https://img.shields.io/github/v/tag/pheonix14/rekov?label=release&color=009688&style=for-the-badge" alt="Release"></a>
    <a href="https://www.python.org/"><img src="https://img.shields.io/badge/Python-3.10+-blue.svg?style=for-the-badge&logo=python&logoColor=white" alt="Python"></a>
    <a href="https://nextjs.org/"><img src="https://img.shields.io/badge/Next.js-Black?style=for-the-badge&logo=next.js&logoColor=white" alt="Next.js"></a>
    <a href="https://fastapi.tiangolo.com/"><img src="https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI"></a>
    <a href="https://supabase.com/"><img src="https://img.shields.io/badge/Supabase-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white" alt="Supabase"></a>
  </p>
</div>

---

## Why MediVERSE?
**Imagine a hospital where queues manage themselves and AI triages patients before they even see a doctor.**

MediVERSE (REKOV) is a full-stack, AI-powered hospital management ecosystem. It bridges physical hospital kiosks and digital AI triage across web, voice, Telegram, and WhatsApp. Whether a patient uses the Next.js touch kiosk, chats with the guided AI assistant, or records a voice note in English or Hindi, MediVERSE handles check-in, dynamic per-doctor queuing, clinical document analysis, and QR-verified digital receipts in real time.

### Key Features
- **Omnichannel Triage & Intake:**
  - **Web Kiosk UI:** Touch-friendly Next.js interface with QR ticket status and receipt cloning.
  - **AI Mode:** Understands symptoms in English, Hindi, and Hinglish using Qwen (Online) or local ONNX models (Offline).
  - **Voice Assistant & Notes:** Bilingual STT/TTS with dedicated Voice Notes recording/decoding and spoken English/Hindi age extraction.
  - **Messaging Channels:** Integrated Telegram Bot (with Hindi setup) and WhatsApp auto-tunnel support.
- **Doctor Desk & AI Copilot:**
  - Real-time Doctor AI Copilot chat drawer with automatic OCR/document context attachment, clinical red-flag extraction, and live department/doctor queue filtering.
- **Digital Receipts via QR:**
  - Generates PDF receipts synced to Supabase Storage with scannable QR codes for instant mobile status tracking.
- **Pure-CSV & Cloud-Synced Architecture:**
  - Zero-dependency Pure-CSV storage with automated consolidated offline backups and MD5-watermarked bidirectional Supabase sync.
- **Zero-Config & Cloud Launch:**
  - Run locally with `python main.py` (Web UI, RITMO Terminal, or Backend-only) or deploy directly to Render with dynamic `PORT` binding.

---

## Preview
<div align="center">
  <img src="https://via.placeholder.com/800x400/009688/FFFFFF?text=Next.js+Kiosk+UI" alt="Kiosk UI" width="48%">
  <img src="https://via.placeholder.com/800x400/121212/009688?text=RITMO+AI+Terminal" alt="RITMO AI Terminal" width="48%">
</div>

---

## Team

<div align="center">
  <table>
    <tr>
      <td align="center">
        <a href="https://github.com/pheonix14">
          <img src="https://github.com/pheonix14.png" width="120px;" alt="Phoenix 14" style="border-radius:50%"/>
          <br />
          <b>Phoenix 14</b>
        </a>
        <br />
        <span style="color: #009688">Lead Developer</span><br/>
        <i>Backend Architecture, AI Integration & RITMO Engine</i>
      </td>
      <td align="center">
        <a href="https://github.com/krishkumarcodes">
          <img src="https://github.com/krishkumarcodes.png" width="120px;" alt="Shoden (Krish Kumar)" style="border-radius:50%"/>
          <br />
          <b>Shoden (Krish Kumar)</b>
        </a>
        <br />
        <span style="color: #009688">Second Developer</span><br/>
        <i>Frontend Engineering, Web UI & UX Experience</i>
      </td>
      <td align="center">
        <a href="https://github.com/pheonix14/rekov/graphs/contributors">
          <img src="https://via.placeholder.com/120/1a1a1a/009688?text=Team" width="120px;" alt="Open Source Team" style="border-radius:50%"/>
          <br />
          <b>Contributors</b>
        </a>
        <br />
        <span style="color: #009688">Open Source Team</span><br/>
        <i>Thanks to everyone who contributed to MediVERSE.</i>
      </td>
    </tr>
  </table>
</div>

---

## Architecture

```mermaid
graph TD;
    Patient-->|Touches Screen| Kiosk[Next.js Frontend]
    Patient-->|Speaks/Chats| RITMO[RITMO Voice / Bots]
    Kiosk-->|API Calls| FastAPI[FastAPI Backend]
    RITMO-->|Direct Logic| FastAPI
    FastAPI-->|Bidirectional Sync| Supabase[(Supabase Cloud)]
    FastAPI-->|Pure-CSV + Backups| CSV[(Local CSV Store)]
    FastAPI-->|Inference| HF[HuggingFace / ONNX]
```

---

## Getting Started

### 1. Clone & Install
```bash
git clone https://github.com/pheonix14/rekov.git
cd rekov
pip install -r rekov/requirements.txt
```

### 2. Configure
Copy `config.example.json` to `config.json` and add your keys (`config.json` is gitignored so credentials are never committed):
```jsonc
{
  "supabase": {
    "url": "https://xxxx.supabase.co",
    "key": "eyJ..."
  },
  "hf_token": "hf_..."
}
```

### 3. Launch
```bash
python main.py
```
Choose between Web UI, RITMO Terminal, or Backend-only mode. On Render, Mode 2 (Web UI) auto-launches with dynamic `PORT` binding.

---

## Project Structure
```text
rekov/
├── main.py              # Unified entry point
├── interface.py         # Mode launcher & Render PORT handling
├── rekov/               # FastAPI Backend, Pure-CSV Store & AI Services
├── rekoviu/             # Next.js Frontend (Kiosk, Voice Overlay, QR Status)
├── rekovMD/             # Doctor Desk & Receptionist Desk (UI + backend)
├── ritmo/               # RITMO AI / Voice Assistant
├── tgbot/               # Telegram Bot integration
├── connection/          # Tunnel & server connectivity
└── data/                # Local data (Receipts, CSVs, Offline Backups)
```

---

<div align="center">
  <b>Built for the future of healthcare.</b><br>
  <sub>MediVERSE v14 (Dyne 4) · Hospital AI Queue Management System</sub>
</div>
