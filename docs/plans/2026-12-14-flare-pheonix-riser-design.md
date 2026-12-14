# FLARE PHEONIX RISER (v21.8) Design

Date: 2026-12-14. Status: approved (user authorized write start; provisional defaults documented in Decisions).

## Intent
Deliver release **`v21.8` — FLARE PHEONIX RISER** so REKOV / MediVERSE's Render deployment stays alive 24/7 with zero 15-minute sleep interruptions, mounts all backend API routers and the Awake System inside Docker (fixing the current `paths: {}` / `404` catalog / `405 Method Not Allowed` check-in errors on Render), exposes fast `/health` and `/api/v1/health` endpoints, includes the 2-minute backup wake-up link (`https://rekov-1yeg.onrender.com`) in REKOV bot welcome messages, and passes real-time local and live Render verification.

## Goals, non-goals, anti-goals
- **Goals:**
  - Fix the live Render `paths: {}` / `404` / `405 Method Not Allowed` API failure so `/health`, `/api/v1/health`, `/api/v1/kiosk/*`, `/api/v1/awake/*`, `/api/v1/bot/*`, and all core API routers mount reliably in Docker.
  - Ensure `AwakeKeeper` (`awake/`) runs inside the unified Render server (`connection/server.py`) as well as standalone (`rekov/main.py`, `awake/cli.py`), auto-detecting `RENDER_EXTERNAL_URL` (primary on whichever Render host is running) and pinging the service + Supabase while exposing `backup_url` (`https://rekov-1yeg.onrender.com`) telemetry.
  - Keep the primary Render instance continuously warm (<15-minute inbound gap) via an external 5-minute scheduled workflow (`.github/workflows/keep-awake.yml`) hitting `/health` and `/api/v1/health`.
  - Append the 2-minute backup wake-up message with `https://rekov-1yeg.onrender.com` to REKOV bot welcome greetings (Telegram & WhatsApp) without breaking existing greeting detection or double-appending.
  - Verify everything in real time (unit/integration suite, local unified server HTTP checks, live Render endpoints after deploy) and publish GitHub Release `v21.8` (`FLARE PHEONIX RISER (v21.8)`).
- **Non-goals:**
  - Bundling heavy local ML models/runtimes (`torch`, `transformers`, `vosk`) into the Render Free Docker image.
  - Guaranteeing 24/7 uptime for *two* free Render web services inside a single 750-hour/month workspace quota (though both primary and backup deployments will be fixed and `vars.RENDER_WAKE_URLS` supports multiple URLs if hosted on separate accounts).
- **Anti-goals:**
  - Committing secrets (`secret.txt`, `.env`, `config.json`, `wp.json`) or dirty runtime CSV state (`data/`, `rekov/data/`) into git.
  - Relying solely on internal self-pings to defeat Render's 15-minute inbound idle timeout.
  - Swallowing router import errors silently across *all* routers when one optional dependency is missing.

## Constraints
- **Render Free Web Services** (source: Render docs checked 2026-12-14): 512 MB RAM, 0.1 CPU, spins down after **15 minutes without inbound HTTP/WebSocket traffic**, **750 free instance-hours/month** per workspace (~720–744 h/month for one 24/7 service), and injects `RENDER=true` and `RENDER_EXTERNAL_URL` automatically.
- **GitHub Actions `schedule`** (source: GitHub Actions docs checked 2026-12-14): shortest interval `*/5 * * * *`, runs only on the repository default branch (`master` in `pheonix14/rekov`), auto-disables after 60 days without repository commits on public repos, and may experience minor queue jitter under peak load.
- **Unified Docker Runtime** (`Dockerfile` -> `python main.py` -> `interface.py` -> `connection/server.py`): serves Next.js static export (`rekoviu/out`) on `PORT` (default `3000`) and mounts FastAPI routers under `/api/v1`.
- **Live Render Verification:** Probing `https://rekov-1yeg.onrender.com/` on 2026-12-14 returned `last-modified: Mon, 14 Dec 2026 17:05:07 GMT` with the exact same `master` Next.js static bundle (`2d84227d0faae393.css`) and `paths: {}` symptom as `rekov-6klc.onrender.com`, confirming both Render deployments build from `master`.
- **Supabase Cloud State** (verified live 2026-12-14): `tqokmuqqxypatwhmgzgx.supabase.co` is online with 16 departments, 50 doctors, 3 combos, 21 tickets, and public `receipts` bucket (`HTTP 200`/`206`).
- **Existing Test Contracts:** `rekov/test_bug_fixes.py` asserts `GET /api/v1/health` returns `200` with `status == "online"` and `network_origin` starting with `http://`; `rekov/test_omnichannel_flows.py` tests Telegram/WhatsApp/Web greeting and booking flows.

## Approach
- **Chosen — Approach A: Resilient Monolith + Dual-Layer Keep-Awake (Internal `AwakeKeeper` + External GitHub Actions `/health` Cron):**
  - Repair container packaging (`Dockerfile` copies `awake/`, `rekov/requirements.txt` adds lightweight `numpy>=1.26.0`, `qrcode>=7.4.2`, `pillow>=10.0.0`), guard optional heavy imports (`cv2`, `numpy` fallbacks in `document_scanner.py`, `stt_service.py`, `ai_voice.py`), and isolate router imports in `connection/server.py` per router so `/health`, `/api/v1/health`, `/api/v1/kiosk/*`, `/api/v1/awake/*`, and bots always mount.
  - Mount zero-DB `GET /health` and `HEAD /health` at app root (plus `GET`/`HEAD` `/api/v1/health`), including lightweight `awake` running state, and start/stop `AwakeKeeper` in `connection/server.py` lifespan.
  - Run external `*/5 * * * *` HTTP probes from `.github/workflows/keep-awake.yml` against `/health` and `/api/v1/health` so Render always receives external inbound traffic under the 15-minute window.
- **Rejected — Approach B (External Cron + `/health` Only):** Leaves `AwakeKeeper` unwired in `connection/server.py`, omits Supabase 1-week pause protection, and leaves `/awake` telemetry empty.
- **Rejected — Approach C (Internal Self-Ping Only):** Render edge routing requires external inbound traffic to reset the 15-minute sleep timer, and internal threads halt once asleep.

## Design

### 1. Architecture & Data Flow
1. **External Keep-Awake (`.github/workflows/keep-awake.yml`):**
   - Triggers on `schedule: cron: '*/5 * * * *'` and `workflow_dispatch` on default branch `master`.
   - Targets configurable `vars.RENDER_WAKE_URLS` (newline/comma-separated HTTPS URLs), defaulting to `https://rekov-6klc.onrender.com` (and optionally `https://rekov-1yeg.onrender.com` when configured in `vars.RENDER_WAKE_URLS`).
   - For each URL, probes `GET <url>/health` and `GET <url>/api/v1/health` with `curl` retry (3 attempts, 25s max time per request), asserting HTTP `200` and `"status": "online"` in the JSON response.
   - Uses pure shell + `curl` + `python3` on `ubuntu-latest` without third-party marketplace actions.
2. **Docker & Resilient Router Loading (`Dockerfile`, `rekov/requirements.txt`, `connection/server.py`):**
   - `Dockerfile`: add `COPY awake/ ./awake/` alongside `DD/`, `rss/`, `tgbot/`, `connection/`.
   - `rekov/requirements.txt`: add `numpy>=1.26.0`, `pillow>=10.0.0`, `qrcode>=7.4.2`.
   - Guard top-level optional imports (`cv2` in `rekov/app/services/document_scanner.py`, `numpy` in `rekov/app/routers/ai_voice.py`, `rekov/app/services/ai_voice/stt_service.py`, `rekov/app/services/document_scanner.py`) with clean `try/except ImportError` fallbacks so missing optional C extensions degrade only that sub-feature instead of crashing server router imports.
   - Refactor `connection/server.py` router imports from one all-or-nothing `try/except` block into a helper loop that imports and mounts each router independently (`health`, `kiosk`, `queue`, `ai`, `ai_voice`, `auth`, `doctor`, `receptionist`, `session_log`, `mobile_session`, `settings`, `sync`, `awake`, `rss`, `whatsapp`, `telegram`, `bot_hub`), logging any per-router import failure without blocking core routes (`/health`, `/api/v1/health`, `/api/v1/kiosk/*`, `/api/v1/awake/*`).
   - Wire `AwakeKeeper(verbose=True)` into `connection/server.py` `_lifespan` startup and shutdown, matching `rekov/main.py`.
3. **Health Endpoints (`rekov/app/routers/health.py`, `connection/server.py`, `rekov/main.py`):**
   - Expose `GET`/`HEAD` `/health` (at root) and `GET`/`HEAD` `/api/v1/health` returning fast `200 OK` JSON without blocking on DB/Supabase/LLM:
     `{"status": "online", "service": "rekov-backend", "version": "21.8.0", "release": "FLARE PHEONIX RISER", "lan_ip": ..., "network_origin": ..., "awake": {"running": bool, "interval_s": int, "uptime_seconds": int, "total_packets": int}, "server_time": "..."}`.
   - Update `connection/server.py` `static_clean_urls_middleware` so `/health` (like `/api`) bypasses Next.js static export lookup and always hits FastAPI's JSON `/health` handler.
4. **Awake System (`awake/keeper.py`, `awake/stats.py`, `awake/cli.py`, `rekov/app/routers/awake.py`, `rekoviu/src/app/awake/page.tsx`):**
   - `_resolve_render(cfg)` checks `RENDER_EXTERNAL_URL` (when `RENDER` is set, so each Render service accurately identifies its own host even with a shared `.env`) -> `RENDER_URL` -> `RENDER_EXTERNAL_URL` (non-Render) -> `BACKEND_URL` -> `config.json` -> default `https://rekov-6klc.onrender.com`, validating `http://` or `https://` scheme and non-empty netloc via `urllib.parse.urlparse`.
   - Clamp `AWAKE_INTERVAL_S` (`30 <= interval_s <= 840`, default `300`) so keep-alive pings stay below Render's 15-minute threshold.
   - `_ping_render(render_url)` probes `/health` first, then `/api/v1/health`, then `/`, validating HTTP `200` and JSON `"status": "online"` on health endpoints (never counting a Next.js `404.html` or HTML error page as healthy).
   - `backup_url` (`REKOV_BACKUP_WAKE_URL`, default `https://rekov-1yeg.onrender.com`) is exposed as sanitized metadata in `/api/v1/awake/stats` and checked during manual `/api/v1/awake/ping` (without spawning an automatic 24/7 loop against the backup unless explicitly opted in via `AWAKE_PING_BACKUP=true`, preserving the 750-hour single-workspace budget).
   - `rekov/app/routers/awake.py` includes `running`, `interval_s`, and sanitized target host info (`render_url`, `backup_url`) in `/api/v1/awake/stats` and `/api/v1/awake/health`, while maintaining backward compatibility for `supabase`, `render`, `uptime_seconds`, `uptime_human`, `started_at`, `total_packets`.
   - `rekoviu/src/app/awake/page.tsx` updates display labels/version to `FLARE PHEONIX RISER (v21.8)`, shows live `AwakeKeeper` status badge + interval, and notes `/health` external keep-alive readiness.
5. **Bot Welcome Backup Link (`rekov/rekovbot/brand_assets.py`, `tgbot/handler.py`, `rekov/app/services/whatsapp_manager/bot.py`, `rekov/rekovbot/whatsapp/router.py`):**
   - Add shared helper `append_backup_wake_notice(reply_text: str, lang: str = "en", backup_url: Optional[str] = None) -> str` in `rekov/rekovbot/brand_assets.py`.
   - Default `backup_url`: `os.getenv("REKOV_BACKUP_WAKE_URL", "https://rekov-1yeg.onrender.com")` (validated `https://` URL).
   - Appends idempotently (if URL not already present in `reply_text`):
     - English: `If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com`
     - Hindi (`lang` starts with `hi`): `अगर मैं 2 मिनट में जवाब न दूँ, तो मुझे जगाने के लिए यहाँ क्लिक करें: https://rekov-1yeg.onrender.com`
   - Called from `ensure_welcome_greeting_text` (covering Telegram `/start`, `/register`, `/menu`, `hi` and WhatsApp welcome/reset/greeting) and WhatsApp router fallback greeting.

### 2. Error Handling & Security
- **URL Validation (`godmode:security-protocol`):** Validate every URL from env/config (`RENDER_URL`, `RENDER_EXTERNAL_URL`, `REKOV_BACKUP_WAKE_URL`, `SUPABASE_URL`) for `http`/`https` scheme and non-empty netloc before making outbound requests.
- **No Secret Leakage:** `/health` and `/api/v1/awake/*` never expose Supabase keys, tokens, or raw env vars; `secret.txt`, `.env`, `config.json`, `wp.json` stay gitignored.
- **Fail-Closed Probes:** `_ping_render` only reports `ok=True` when `/health` or `/api/v1/health` returns HTTP 2xx JSON `"status": "online"` (never treating 404 or HTML as healthy); `.github/workflows/keep-awake.yml` fails non-zero if a target returns non-200 or invalid JSON.

### 3. Testing Strategy (Real-Time + Automated)
1. **Automated Unit & Integration Tests (`rekov/test_flare_pheonix_riser.py` + existing `test_bug_fixes.py`, `test_omnichannel_flows.py`, `test_rss_5call_swap.py`, `test_whatsapp_waha.py`):**
   - `GET /health`, `HEAD /health`, `GET /api/v1/health`, `HEAD /api/v1/health` return `200`, JSON `status="online"`, `<500ms`.
   - `connection/server.py` mounts `/health`, `/api/v1/health`, `/api/v1/kiosk/departments`, `/api/v1/kiosk/doctors`, `/api/v1/awake/stats` even when `cv2`/`numpy` import raises `ImportError`.
   - `AwakeKeeper` resolves `RENDER_EXTERNAL_URL` / `RENDER_URL`, rejects non-HTTP(S) schemes, clamps interval `30..840`, and `_ping_render` rejects HTML `404.html` while accepting JSON `200` `/health`.
   - Telegram (`/start`, `hi`) & WhatsApp (`reset`, `hi`, fallback) welcome messages contain `https://rekov-1yeg.onrender.com` and the 2-minute wake notice without duplication.
2. **Real-Time Local Unified Server Verification:**
   - Build `rekoviu` static export (`npm run build`), start `python connection/server.py` locally, probe live `http://127.0.0.1:3000/health`, `/api/v1/health`, `/api/v1/kiosk/departments`, `/api/v1/kiosk/doctors`, `/api/v1/awake/stats`, `/api/v1/awake/ping`, `/awake/`, `/openapi.json`, and test `POST /api/v1/kiosk/ticket` validation/creation cleanly against isolated temp/real routes.
3. **Real-Time Cloud & Release Verification:**
   - Commit clean code/workflow/design changes (excluding dirty runtime CSVs), push to `origin/master`, trigger `.github/workflows/keep-awake.yml` via `gh workflow run`, wait for Render auto-deploy on `https://rekov-6klc.onrender.com`, probe live `/health`, `/api/v1/health`, `/api/v1/kiosk/departments`, `/api/v1/kiosk/doctors`, `/api/v1/awake/stats`, `/api/v1/awake/ping`, `/openapi.json` (and check `https://rekov-1yeg.onrender.com`), and publish GitHub Release `v21.8` (`FLARE PHEONIX RISER (v21.8)`).

## Specification

### Inputs
| Input | Type | Required | Constraints | Default |
|---|---|---|---|---|
| `GET`/`HEAD` `/health`, `/api/v1/health` | HTTP request | No body | None | — |
| `RENDER_URL` / `RENDER_EXTERNAL_URL` | Env string | No | Valid `http://` or `https://` URL with netloc | `https://rekov-6klc.onrender.com` |
| `REKOV_BACKUP_WAKE_URL` | Env string | No | Valid `https://` URL with netloc | `https://rekov-1yeg.onrender.com` |
| `AWAKE_INTERVAL_S` | Env int | No | Clamped `30 <= val <= 840` | `300` |
| `vars.RENDER_WAKE_URLS` | GitHub Repo Var | No | Comma/newline HTTPS URLs | `https://rekov-6klc.onrender.com` |

### Outputs
| Case | Result | Shape |
|---|---|---|
| `GET /health` or `/api/v1/health` | `200 OK` JSON | `{"status":"online","service":"rekov-backend","version":"21.8.0","release":"FLARE PHEONIX RISER","lan_ip":str,"network_origin":str,"awake":{...},"server_time":str}` |
| `HEAD /health` or `/api/v1/health` | `200 OK` empty body | HTTP `200` headers (`application/json`) |
| `GET /api/v1/awake/stats` | `200 OK` JSON | `{"running":bool,"interval_s":int,"render_url":str,"backup_url":str,"uptime_seconds":int,"total_packets":int,"supabase":{...},"render":{...}}` |
| `GET /api/v1/awake/ping` | `200 OK` JSON | `{"triggered_at":str,"supabase":{ok,ms,msg},"render":{ok,ms,msg},"elapsed_ms":int}` |
| Bot welcome (`Telegram` / `WhatsApp`) | Greeting text | Existing greeting + `"If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com"` (EN/HI) |

### Edge cases
| Case | Input | Expected behaviour |
|---|---|---|
| Render returns Next.js `404.html` on `/health` or `/api/v1/health` | HTTP 404 or HTML | `_ping_render` returns `False`; GitHub Actions job fails visibly |
| Missing optional `cv2` / `numpy` / `vosk` / `torch` | `ImportError` on optional module | Core routers (`/health`, `/api/v1/health`, `/api/v1/kiosk/*`, `/api/v1/awake/*`, `/api/v1/bot/*`) still mount and return `200` |
| Repeated `ensure_welcome_greeting_text` call | Text already contains backup URL | Idempotent; backup wake line appears once |
| Unsafe URL scheme (`file:///`, `javascript:`, empty) | Invalid `RENDER_URL` / `REKOV_BACKUP_WAKE_URL` | Rejected; falls back to safe default or logs failure without outbound request |
| `AWAKE_INTERVAL_S` >= 900s or < 30s | Out-of-bounds interval | Clamped to `[30, 840]` seconds |

### Acceptance criteria
- [ ] `GET /health`, `HEAD /health`, `GET /api/v1/health`, and `HEAD /api/v1/health` return `200 OK` JSON `status="online"` locally (with Next.js static export mounted) and on live `https://rekov-6klc.onrender.com` after release deploy.
- [ ] `connection/server.py` starts `AwakeKeeper` on boot and mounts core routers even when optional `cv2`/`numpy` imports fail (`sys.modules` fault-injection test).
- [ ] `Dockerfile` copies `awake/` and `rekov/requirements.txt` installs `numpy`, `pillow`, `qrcode`.
- [ ] Telegram and WhatsApp welcome messages include `"If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com"` (with Hindi variant when `lang="hi"`), idempotently.
- [ ] `.github/workflows/keep-awake.yml` runs on `*/5 * * * *` and `workflow_dispatch`, and passes a real `gh workflow run` against live Render `/health` + `/api/v1/health`.
- [ ] All backend unit/integration tests pass after final edits, local unified server passes real-time HTTP checks (including `/api/v1/kiosk/departments` & `/api/v1/kiosk/doctors` returning 16/50 items), live Render passes real-time HTTP probes, and GitHub tag/release `v21.8` (`FLARE PHEONIX RISER (v21.8)`) is published on `origin/master`.

### Out of scope
- Installing `torch`/`transformers`/`vosk` into the Render free Docker image.
- Paid Render tier upgrades or third-party SaaS uptime monitor account setup (can be added later pointing to `/health`).

## Decisions
- **Agent's call (target branch & release tag):** Land work on `master` (default branch driving Render + GitHub Actions `schedule`) and tag `v21.8` (`FLARE PHEONIX RISER (v21.8)`), leaving uncommitted dirty runtime CSVs untouched/excluded.
- **Agent's call (primary vs backup Render in 24/7 cron):** Default `.github/workflows/keep-awake.yml` pings primary `https://rekov-6klc.onrender.com` (staying inside 750 free instance-hours/month for one workspace), while `https://rekov-1yeg.onrender.com` serves as the user-clickable 2-minute backup wake link in bots (and can be added to `vars.RENDER_WAKE_URLS` if hosted on a separate Render workspace).
- **Agent's call (interval clamp):** Default `AwakeKeeper` interval `300s` (5 min), clamped to `30s..840s`.
- **Agent's call (health response shape):** Extend `/health` and `/api/v1/health` additively (`status: "online"`, `network_origin`, plus `awake` and `release`) to stay compatible with `rekov/test_bug_fixes.py` and kiosk LAN QR detection.

## Sources
- Render Free Web Services & Environment Variables docs (15-min inbound idle spin-down, 750 free hours/month, 512 MB RAM / 0.1 CPU, `RENDER_EXTERNAL_URL` env var) — fetched via `search_web` on 2026-12-14.
- GitHub Actions Scheduled Workflows docs (`*/5 * * * *` minimum interval, default branch rule, 60-day inactivity auto-disable on public repos) — fetched via `search_web` on 2026-12-14.
- Live Supabase & Render diagnostics verified on 2026-12-14 (`tqokmuqqxypatwhmgzgx.supabase.co`, `rekov-6klc.onrender.com`, `rekov-1yeg.onrender.com`).
- In-repo precedents: `connection/server.py`, `rekov/main.py`, `rekov/app/routers/health.py`, `rekov/app/routers/awake.py`, `awake/keeper.py`, `awake/stats.py`, `rekoviu/src/app/awake/page.tsx`, `rekov/rekovbot/brand_assets.py`, `tgbot/handler.py`, `rekov/app/services/whatsapp_manager/bot.py`, `rekov/test_bug_fixes.py`, `rekov/test_omnichannel_flows.py`.
