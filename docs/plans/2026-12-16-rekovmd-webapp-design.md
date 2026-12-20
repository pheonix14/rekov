# Standalone `rekovMD` React WebApp Design

Date: 2026-12-16. Status: Approved by user (2026-12-16); all Builder Check items resolved.

## Intent

Separate all clinical and operational staff interfaces (Staff Sign-In, Doctor Desk, Receptionist Control Desk, and Manager tools) out of the patient-facing `rekoviu` Next.js kiosk app into a standalone, production-grade **React 18** web application inside `rekovMD/` named **`rekovMD`**.

Who it serves:
- **Doctors:** manage live queue calling, patient clinical dossier + OCR attachments, Qwen AI clinical copilot, QR receipt verification/upgrades, duty presence (`PRESENT`/`ABSENT`), and doctor switcher.
- **Receptionists & Hospital Managers:** manage live queue & cloud/CSV sync, WhatsApp/Telegram bot registrations, RDB CSV tables & catalog CRUD, Cloud API & Secrets Vault, Receptionist File Manager, QR check-in scanner, doctor timetables, department logins, offline backups, audit logs, and Qwen DB assistant.
- **Patients:** continue using the stripped-down `rekoviu` kiosk app at `/` without seeing prototype staff/manager/doctor/receptionist routes or controls.

What success looks like:
- `rekovMD/` builds cleanly as a pure React 18 webapp using `esbuild` (no Next.js, no Vite) and is served at `/rekovmd` by `connection/server.py` on port 3000 (and runnable standalone on its own port via `npm run dev` / `npm start` inside `rekovMD/`).
- `rekoviu/` contains zero staff/manager/doctor/receptionist pages, nav links, or imports from `rekovMD/`.
- Visual design follows **Google Material Design 3 Navigation Rail + card workspace** using strictly a **Green & Black** palette, **Google-style typography (`Roboto` + `Roboto Mono`)**, crisp 1px borders, zero neon glows/watermarks/grain, and minimal transitions (`<= 120ms`).

## Goals, non-goals, anti-goals

### Goals
1. Standalone React 18 + TypeScript + `esbuild` web application in `rekovMD/` with zero dependency on `rekoviu/`.
2. Pure Material Design 3 Navigation Rail (collapsible `80px` <-> `228px` on desktop, drawer on `< 768px`) + 56px top app bar branded **`rekovMD`** + card-based workspace.
3. Strict Green & Black semantic token system (`tokens.css`), Google-style typography (`Roboto` + `Roboto Mono`, sentence-case headings, `tabular-nums`), and minimal motion (`120ms ease-out`, `prefers-reduced-motion`).
4. Full functional parity against all existing `/api/v1/auth/login`, `/api/v1/doctors/*`, `/api/v1/receptionist/*`, `/api/v1/queue/*`, `/api/v1/settings/*`, `/api/v1/sync/*`, and `/api/v1/ai/doctor-copilot*` endpoints.
5. Clean removal of `/doctor-desk`, `/receptionist`, `/login`, `staffAuth`, `MediVERSENav` / `RekovNav` staff links, and `VoiceAIOverlay` Receptionist Qwen mini-chat from `rekoviu/`.
6. Unified port 3000 serving (`/` -> `rekoviu/out`, `/rekovmd/` -> `rekovMD/dist`) in `connection/server.py`, plus `interface.py` and `Dockerfile` build integration.

### Non-goals
- Rewriting FastAPI backend endpoint URLs or CSV/SQLite/Supabase schemas.
- Migrating patient-facing kiosk routes (`/`, `/kiosk/*`, `/queue-board`, `/receipt`, `/status`, `/schedules`, `/history`, `/mobile-form`, `/voice-assistant`, `/awake`) out of `rekoviu/`.
- Adding Vite, Next.js, Tailwind CSS runtime, or a multi-theme switcher to `rekovMD`.

### Anti-goals (what makes this a failure even if it compiles)
- "Vibe-coded" UI artifacts: neon `box-shadow` glows, rainbow status dots (`#D91636` red, `#007aff` blue, `#ffd60a` yellow), condensed all-caps `Bebas Neue`/`Orbitron` headers, pulsing animations, SVG noise grain, `RITMO` watermark, or custom cursor trails.
- Coupling `rekovMD` back into `rekoviu/` via `@rekovmd` aliases or shared React contexts.
- Breaking `rekoviu` static export build, `connection/server.py`, or backend unit tests.

## Constraints

- **Runtime & Toolchain (verified 2026-12-16):**
  - Node `v24.18.0`, npm `11.16.0`.
  - React `18.3.1` + `react-dom@18.3.1` (`rekoviu` compatibility baseline).
  - `esbuild@0.28.2` (native `.tsx`/`.ts`/`.css` bundling, `--jsx=automatic`, `--target=es2020`, paired with `tsc --noEmit` via `typescript@5.5.3` since `esbuild` strips types without type-checking). <!-- https://esbuild.github.io/api/ -->
  - `lucide-react@0.417.0` (consistent 1.5px stroke icons compatible with React 18), `qrcode.react@4.2.0`, `@yudiel/react-qr-scanner@2.6.0`.
  - Python `3.13`, FastAPI (`rekov/` + `rekovMD/` routers), single-port container deployment (`EXPOSE 3000` in `Dockerfile`).
- **Accessibility & Contrast (WCAG 2.2 AA):**
  - Text contrast >= 4.5:1 (`#EDF4EF` and `#9EB0A4` on `#0A0D0B` / `#101512`), large text >= 3:1, interactive borders >= 3:1, pointer targets >= 24x24 CSS px (`>= 36px` comfortable buttons), keyboard Tab/Escape paths for rail, tabs, and modal dialogs, and status never conveyed by color alone. <!-- https://www.w3.org/TR/WCAG22/ -->

## Approach

### Chosen: Standalone React 18 + `esbuild` SPA in `rekovMD/` mounted at `/rekovmd`
- `rekovMD/` owns its own `package.json`, `tsconfig.json`, `build.mjs`, and `web/` source directory alongside existing `doctor/` and `receptionist/` backend+UI modules, compiling into `rekovMD/dist/`.
- `connection/server.py` mounts `rekovMD/dist/` under `/rekovmd` (serving `rekovMD/dist/index.html` for `/rekovmd` and `/rekovmd/` and assets cleanly) alongside `rekoviu/out/` at `/`.
- `rekovMD` also includes `npm run dev` (standalone static + `/api` proxy dev server on port `3005` via Node/esbuild) and `npm run build` (`tsc --noEmit && node build.mjs`).

### Rejected alternatives
- **Option A (Dedicated App Shell inside Next.js `rekoviu/`):** Rejected by user because prototype staff desks should be fully separated from `rekoviu/`.
- **Vite SPA:** Rejected by user (`NOT NEXT.JS AND VITE`).
- **Plain HTML/JS rewrite:** Rejected by user (`KEEP THESE IN REACT ONLY`).
- **Separate port only:** Rejected by user in favor of unified port 3000 at `/rekovmd` + standalone dev support.

## Design

### 1. Directory & Module Architecture

```text
rekovMD/
├── __init__.py                   # Lazy PEP 562 Python package exports
├── index.ts                      # Frontend TypeScript barrel exports
├── package.json                  # React 18, esbuild, tsc, lucide-react, qrcode.react, @yudiel/react-qr-scanner
├── tsconfig.json                 # Standalone strict TS config for rekovMD only
├── build.mjs                     # esbuild bundler -> dist/ (app.js, app.css, index.html) + standalone dev server
├── dist/                         # Built static webapp output (gitignored)
├── doctor/                       # Doctor Desk backend + React views
│   ├── __init__.py
│   ├── doctor_router.py
│   ├── receipt_upgrade_service.py
│   ├── index.ts
│   ├── DoctorDeskView.tsx
│   ├── DoctorAiChatModal.tsx
│   ├── DoctorProfileModal.tsx
│   ├── DoctorReceiptScannerPanel.tsx
│   └── DoctorStarMenu.tsx
├── receptionist/                 # Receptionist & Manager backend + React views
│   ├── __init__.py
│   ├── receptionist_router.py
│   ├── receptionist_ai.py
│   ├── index.ts
│   ├── ReceptionistDeskView.tsx
│   ├── BotRegistrationsPanel.tsx
│   ├── CloudApiKeysPanel.tsx
│   ├── RdbManagerPanel.tsx
│   ├── ReceptionistBurgerMenu.tsx
│   ├── ReceptionistHistoryAudit.tsx
│   ├── ReceptionistMiniQwenChat.tsx
│   └── ReceptionistTicketDocsModal.tsx
└── web/                          # Standalone rekovMD React WebApp shell & self-contained services
    ├── index.html                # Google Fonts (Roboto, Roboto Mono) + <div id="root">
    ├── main.tsx                  # React 18 createRoot entrypoint
    ├── App.tsx                   # Hash router (#/login, #/doctor-desk, #/receptionist) + auth guard
    ├── styles/
    │   ├── tokens.css            # Strict Green & Black semantic CSS custom properties
    │   └── app.css               # Material 3 rail, top bar, cards, tables, modals, reduced-motion
    ├── components/
    │   ├── AppShell.tsx          # 56px Top Bar + M3 Navigation Rail (80px/228px) + mobile drawer
    │   ├── LoginView.tsx         # Single-column staff sign-in (doctor / receptionist)
    │   ├── DigitalTicketCard.tsx # Self-contained upgraded receipt preview (green & black)
    │   └── QrScannerBox.tsx      # Wrapper around @yudiel/react-qr-scanner
    ├── services/
    │   ├── api.ts                # API base detection (window.location.origin/api/v1) + typed calls
    │   ├── auth.ts               # Staff localStorage session + role helpers
    │   └── currency.tsx          # CurrencyContext + INR default + /settings/currency sync
    └── types/
        └── index.ts              # Shared Doctor, Department, QueueTicket, AttachedDocument types
```

### 2. Visual Design System (Material Design 3 Navigation Rail + Strict Green & Black)

**Token Palette (`web/styles/tokens.css`):**
- Surfaces (Black tonal steps, no neon shadows):
  - `--md-bg-canvas: #000000` (main viewport canvas)
  - `--md-surface-rail: #090C0A` (M3 Navigation Rail & Top Bar)
  - `--md-surface-card: #101512` (card workspace containers)
  - `--md-surface-elevated: #171E1A` (inputs, table headers, modals, dropdowns)
  - `--md-surface-hover: #1E2722` (8% state layer hover)
- Borders & Dividers:
  - `--md-outline: #222D26`
  - `--md-outline-strong: #324338`
  - `--md-focus-ring: #22C55E`
- Green Accent Scale (only accent color):
  - `--md-primary: #22C55E` (primary CTA & active accents)
  - `--md-primary-hover: #16A34A`
  - `--md-on-primary: #03150B`
  - `--md-primary-container: #0D2918` (M3 active indicator pill background)
  - `--md-on-primary-container: #86EFAC` (M3 active pill icon & text)
- Neutral Typography Colors:
  - `--md-text-primary: #EDF4EF`
  - `--md-text-secondary: #9EB0A4`
  - `--md-text-muted: #728478`
- Inactive / Offline / Alert / Absent Tokens (strictly monochrome within black/green system; always paired with explicit text label + icon):
  - `--md-muted-badge-bg: #151A17`
  - `--md-muted-badge-border: #4A5950`
  - `--md-muted-badge-text: #D7E0DA`

**Typography & Motion:**
- `--md-font-sans: 'Roboto', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
- `--md-font-mono: 'Roboto Mono', ui-monospace, SFMono-Regular, monospace`
- Sentence-case headings (`20px`/`600` page title, `15px`/`600` section header, `13.5px`/`400` body, `12px`/`500` label), `font-variant-numeric: tabular-nums` for numbers/fees/tokens.
- Motion: `--md-transition: 120ms ease-out` on button/nav hover and focus outline only; zero `animation: pulse`, zero sliding drawer curves, zero glowing shadows, `@media (prefers-reduced-motion: reduce)` sets `transition-duration: 0ms`.

### 3. Material 3 Navigation Rail & Routing Flow

- **Routing inside `rekovMD` (Hash routing `#/...`):**
  - Why hash routing: `/rekovmd/` serves a single static `index.html` cleanly from both FastAPI (`/rekovmd/`, `/rekovmd`) and standalone static dev server (`http://localhost:3005/`) without needing server rewrite rules for deep routes.
  - Routes:
    - `#/login`: Staff Sign-In card (username + PIN against `rmd_doctor` / `rmd_receptionist`, plus 1-click quick tester fills **`rekovm` / `rekovm`** for Receptionist/Manager Desk and **`rekovd` / `rekovd`** for Doctor Desk). Redirects already-authenticated staff to `#/doctor-desk` or `#/receptionist`.
    - `#/doctor-desk` (requires `user_role === 'DOCTOR'`): Left M3 Navigation Rail links to Doctor sections (*Queue Workspace*, *QR Receipt Scanner*, *AI Clinical Copilot*, *Doctor Profile*, plus *Receptionist Desk* switch link if switching roles via login, and *Sign Out* pinned to rail footer).
    - `#/receptionist` (requires `user_role === 'RECEPTIONIST'`): Left M3 Navigation Rail switches cleanly across grouped Receptionist/Manager sections (*Live Queue*, *Chat Bots*, *RDB Manager*, *API Vault*, *File Manager*, *QR Scanner*, *Timetables*, *Dept Staff*, *Offline Backup*, *Audit & History*, *Qwen DB Chat*), replacing the cramped 10-button wrap row with the M3 Rail + top view title!
    - Note on Doctor/Receptionist cross-view: Each role sees its workspace destinations clearly in the M3 Rail (`80px` icon+short-label rail by default per M3 spec, expandable via menu toggle button at rail top to `228px` labeled drawer; collapses to a slide-over drawer on `< 768px`).

### 4. `rekoviu/` Decoupling Plan

Files removed from `rekoviu/`:
- `rekoviu/src/app/doctor-desk/page.tsx` (and directory)
- `rekoviu/src/app/receptionist/page.tsx` (and directory)
- `rekoviu/src/app/login/page.tsx` (and directory)
- `rekoviu/src/services/staffAuth.ts`

Files updated in `rekoviu/`:
- `rekoviu/src/components/common/MediVERSENav.tsx`: remove `/doctor-desk` and `/receptionist` from `NAV_ITEMS`, remove staff sign-out and receptionist-only API token reveal UI (keep patient-safe settings: Language, Theme, Currency, AI Mode, Gesture Toggle; tokens stay hidden/managed solely in `rekovMD`).
- `rekoviu/src/components/common/RekovNav.tsx`: remove `/doctor-desk` and `/receptionist` links and staff-role props.
- `rekoviu/src/components/voice-overlay/VoiceAIOverlay.tsx`: remove `ReceptionistMiniQwenChat` import and staff-role hiding so `rekoviu` has zero imports from `rekovMD`.
- `rekoviu/src/components/common/GestureCursor.tsx` & `rekoviu/src/contexts/VoiceCallContext.tsx`: remove unused `staffAuth` / `/receptionist` route checks.
- `rekoviu/src/app/page.tsx`: in `LOCAL KIOSK ACTIVE` banner, remove `OPEN USER MANAGEMENT` `/receptionist` button (patient kiosk home stays strictly patient-facing).
- `rekoviu/src/app/status/page.tsx`: remove `router.push('/doctor-desk')` redirect when entering `DOC...`.
- `rekoviu/src/app/receipt/page.tsx` and `rekoviu/src/components/` receipt PDF links: switch to `/queue/ticket/{id}/pdf` (already exposed by `rekov/app/routers/queue.py`) instead of `/doctors/receipt/{id}/pdf`. Patient status archived/ticket-ID lookup continues using the existing backend `/api/v1/receptionist/tickets/search` & `/rdb/overview` fallback via `rekoviu/src/services/api.ts` unless moved under `/kiosk/*`.
- `rekoviu/tsconfig.json`, `rekoviu/next.config.mjs`, `rekoviu/tailwind.config.ts`, `rekoviu/test-ts.js`: remove all `@rekovmd` aliases, `externalDir`, and `../rekovMD` paths.

### 5. Backend Server, Launcher & Docker Integration

- **`connection/server.py`:**
  - Mount `REKOVMD_DIST = os.path.join(ROOT_DIR, "rekovMD", "dist")` at `/rekovmd`:
    - Middleware / routes handle `GET /rekovmd` (serve `index.html` or redirect to `/rekovmd/`), `GET /rekovmd/` -> `FileResponse(REKOVMD_DIST/index.html)`, and `GET /rekovmd/{asset}` -> static files in `REKOVMD_DIST`.
    - Clean URL middleware skips `/rekovmd` before falling back to `rekoviu/out`.
    - Dev fallback when `rekovMD/dist` is absent shows an informative 503 HTML page telling the user to run `npm run build` in `rekovMD/`.
- **`interface.py`:**
  - In `launch_webui` (Mode 2) & `launch_setup_resources` (Mode 3): ensure `rekovMD/node_modules` is installed and `rekovMD/dist/index.html` is built if missing.
- **`Dockerfile` & `.gitignore`:**
  - `.gitignore`: ignore `rekovMD/node_modules/` and `rekovMD/dist/`.
  - `Dockerfile`: add a builder step (`WORKDIR /app/rekovMD && npm ci && npm run build`) and copy `rekovMD/dist` into runtime stage alongside `rekovMD/` backend files.

## Specification

### Inputs & Client Navigation
| Route / Input | Type | Required | Constraints | Default |
|---|---|---|---|---|
| `/rekovmd/` URL + Hash | `#/login`, `#/doctor-desk`, `#/receptionist` | No | Hash routes validated against `user_role` in `localStorage` | `#/login` (or active role desk) |
| Staff Login (`username`, `pin`) | `string`, `string` | Yes | Submitted to `POST /api/v1/auth/login` | Empty |
| Doctor Desk controls | Queue actions, Presence toggle, Doctor switcher, QR input/image, AI chat message/upload | Per action | Disabled when `isPresent === false`; validated before submit | `isPresent = true` |
| Receptionist Desk controls | Tab selection, Search/filters, Ticket edits, RDB CRUD/CSV upload, API Vault save/test, File preview/download, Qwen DB chat | Per action | Auth headers `Authorization: Bearer <token>` and `X-Staff-Role: RECEPTIONIST` for `/settings/*` | `queue` tab |

### Outputs & States
| Case | Result | Shape / UI |
|---|---|---|
| Authenticated Doctor | `#/doctor-desk` rendered in `rekovMD` M3 Rail + card workspace | Split patient dossier card + active call & waiting queue cards + modals |
| Authenticated Receptionist | `#/receptionist` rendered in `rekovMD` M3 Rail + card workspace | Active rail section rendered with live status strip + data tables/cards |
| Unauthenticated / wrong role | Redirects to `#/login` | Single-column sign-in card, inline error banner on 401 |
| API / network failure | Inline alert banner (monochrome border + `[ERR]` text) | Never crashes whole workspace; retry action available |
| Empty queue / search / files | Explicit empty-state card explaining why empty + reset/refresh action | Matches card surface |

### Edge Cases
| Case | Input | Expected behaviour |
|---|---|---|
| Deep link `/rekovmd` without trailing slash | `GET /rekovmd` | Redirects `307`/`308` to `/rekovmd/` or serves `index.html` with working `./app.js` resolution (prefer redirect `/rekovmd` -> `/rekovmd/` so relative `./app.js` always resolves under `/rekovmd/`) |
| Standalone dev server (`npm run dev` in `rekovMD/`) | `http://127.0.0.1:3005/` | Serves `dist/index.html` at `/` and proxies `/api/*`, `/receipt*`, and `/mobile-form*` to `http://127.0.0.1:3000` so QR upload/receipt links work on both ports |
| Doctor marked `ABSENT` | Duty toggle off | Workspace disables interactive controls (`pointer-events: none`, dimmed monochrome surface, explicit `DOCTOR ABSENT` status banner); top bar toggle remains active |
| Missing `esbuild` build (`rekovMD/dist` absent) | `GET /rekovmd/` | `connection/server.py` returns helpful 503 message (`Run npm run build in rekovMD`) rather than falling back to `rekoviu` home |
| Patient opens `rekoviu` (`/` or `/status`) | Enters `DOC1` on `/status` or visits `/` | Zero staff/manager/doctor/receptionist routes or links exist in `rekoviu`; `/status` performs normal lookup/message without redirecting to `/doctor-desk` |
| Reduced motion OS setting | `prefers-reduced-motion: reduce` | All CSS transitions reduced to `0ms` |

### Acceptance Criteria
- [ ] `cd rekovMD && npm run build` (`tsc --noEmit && node build.mjs`) exits 0 and emits `rekovMD/dist/index.html`, `rekovMD/dist/app.js`, and `rekovMD/dist/app.css`.
- [ ] `cd rekoviu && npx tsc --noEmit && npm run build` exits 0 with zero references to `@rekovmd`, `doctor-desk`, `receptionist` UI pages/links, or `/login` (with `/receipt` pointing to `/queue/ticket/{id}/pdf`).
- [ ] `CloudApiKeysPanel.tsx` contains zero hardcoded secret literals (`wasender_api_key_backup` removed) and `GET /api/v1/settings/api-vault` works without `ImportError`.
- [ ] Python test suite (`test_rmd_staff`, `test_bug_fixes`, `test_flare_pheonix_riser`, Doctor Copilot test) and `rekovMD` backend import/isolation checks exit 0.
- [ ] `GET /rekovmd` redirects to `/rekovmd/`, and `GET /rekovmd/` + `GET /rekovmd/app.js` + `GET /rekovmd/app.css` return HTTP 200 on `connection/server.py`.
- [ ] Headless Playwright walkthrough on `connection/server.py` confirms:
  - `/` loads patient kiosk cleanly with zero `Desk`/`Receptionist` nav links and 0 console/5xx errors.
  - `/rekovmd/` shows `rekovMD` Staff Sign-In (`Roboto` font, green/black palette), logs in as `rekovd / rekovd` -> renders Doctor Desk M3 Rail + cards (desktop `1440x900` & mobile `390x844`) with 0 console/5xx errors.
  - Signs out -> logs in as `rekovm / rekovm` -> switches across all Receptionist/Manager rail views with 0 console/5xx errors.
  - Computed CSS check verifies zero red (`#D91636`), blue (`#007aff`), yellow (`#ffd60a`), `Bebas Neue`, or neon `box-shadow` glows in `rekovMD`.

### Out of scope
- Redesigning `rekoviu` patient kiosk colors/fonts (patient kiosk remains as-is minus staff prototype pages).
- Changing FastAPI router URLs or Supabase/CSV table schemas.

## Decisions

- **Bundler:** `esbuild@0.28.2` + `tsc --noEmit` (`typescript@5.5.3`) — avoids both Next.js and Vite while natively bundling React 18 TSX + CSS fast (agent's call, grounded in user constraint "React only, not Next.js and Vite").
- **Routing inside `rekovMD`:** Hash routing (`#/login`, `#/doctor-desk`, `#/receptionist`) so a single static `rekovMD/dist/index.html` works identically at `/rekovmd/` under FastAPI and `/` in standalone dev server (agent's call).
- **Color compliance for error/absent/offline states:** Strict monochrome black/white/outlined badges with explicit `[ERR]` / `ABSENT` / `OFFLINE` text & Lucide icons rather than introducing red/amber (agent's call to honor "only green and black").
- **Font family:** Google Fonts `Roboto` + `Roboto Mono` (`font-variant-numeric: tabular-nums`) with system sans fallback so offline mode never blocks rendering (user requirement: "font like google use").
- **Layout:** Pure Material Design 3 Navigation Rail + card workspace, collapsible desktop rail (`80px` / `228px`) and mobile drawer (user choice: Option A).
- **Dept Staff (`departments` tab):** Display `departments.csv`/`doctors.csv` + read-only `GET /api/v1/auth/rmd-staff` account directory (approved choice 1A; zero new write endpoints).
- **Doctor Desk overlays & `History`:** Keep QR Scanner, AI Copilot, and Profile as slide-over/modals over the persistent Queue Workspace (accessible from the M3 Rail & header so active patient dossier state stays preserved); drop `History` link from `DoctorStarMenu` (approved choice 2A).
- **Receptionist Rail & `Qwen DB Chat`:** Fixed clean 11-item Material 3 Navigation Rail (retiring dynamic menu ordering while retaining the `Autosave` toggle) and `Qwen DB Chat` in its own dedicated rail destination (approved choice 3A).
- **API Vault keys (`CloudApiKeysPanel.tsx` & `settings.py`):** Show strictly the keys persisted by `settings.py` `_VAULT_KEY_DEFS`, strip dead placeholders and the hardcoded `wasender_api_key_backup` string literal, and fix the broken `_is_supabase_reachable` import at `settings.py:417` (approved choice 4A).

## Sources

- `esbuild` CLI & JS API documentation (checked 2026-12-16): https://esbuild.github.io/api/
- Material Design 3 Navigation Rail specification (checked 2026-12-16): https://m3.material.io/components/navigation-rail/overview
- WCAG 2.2 AA contrast & target size standards (checked 2026-12-16): https://www.w3.org/TR/WCAG22/
- Live npm package versions queried via `npm view` on 2026-12-16: `esbuild@0.28.2`, `react@18.3.1` (pinned for compatibility; latest npm `19.3.1`), `lucide-react@0.417.0` (compatible with React 18; latest npm `1.93.0`), `qrcode.react@4.2.0`, `@yudiel/react-qr-scanner@2.6.0`.
