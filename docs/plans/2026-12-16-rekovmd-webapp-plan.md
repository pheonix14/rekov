# `rekovMD` Standalone React WebApp Implementation Plan

> For the executing agent: use `godmode:inline-execution` or `godmode:delegated-execution`
> to run this plan task by task. Steps use checkboxes for tracking.

**Goal:** Build `rekovMD` as a standalone React 18 + `esbuild` web application styled with pure Google Material Design 3 Navigation Rail + strict Green & Black (`Roboto` / `Roboto Mono`) surfaces served at `/rekovmd/`, while completely removing staff/doctor/receptionist UI prototypes from `rekoviu/`.

**Design:** `docs/plans/2026-12-16-rekovmd-webapp-design.md` (Approved 2026-12-16)

**Architecture:** `rekovMD/` compiles into `rekovMD/dist/` (`index.html`, `app.js`, `app.css`) via `esbuild` + `tsc --noEmit` with self-contained auth, API, currency, hash-routing (`#/login`, `#/doctor-desk`, `#/receptionist`), and M3 Navigation Rail components in `rekovMD/web/`. `connection/server.py` mounts `rekovMD/dist/` at `/rekovmd/`, `rekoviu/` becomes strictly patient-facing, and `rekov/app/routers/settings.py` fixes `/api/v1/settings/api-vault`.

**Stack:** React `18.3.1`, ReactDOM `18.3.1`, TypeScript `5.5.3`, `esbuild` `0.28.2`, `lucide-react` `0.417.0`, `qrcode.react` `4.2.0`, `@yudiel/react-qr-scanner` `2.6.0`, Node `v24.18.0` (`node --test`), Python `3.13`, FastAPI, Playwright.

## Global Constraints
- Pure React 18 + `esbuild` (`--jsx=automatic --target=es2020 --bundle`) + `tsc --noEmit`; zero Next.js, Vite, or Tailwind CSS inside `rekovMD/`.
- Zero imports from `rekoviu/` inside `rekovMD/`, and zero `@rekovmd`, `/doctor-desk`, `/receptionist` UI pages/nav links, `/login`, or `staffAuth` imports inside `rekoviu/`.
- Visual design strictly Green & Black + Google-style typography (`Roboto` + `Roboto Mono`, `tabular-nums`, sentence-case headings); zero `Bebas Neue`, `Orbitron`, `Space Grotesk`, neon `box-shadow` glows, rainbow status dots (`#D91636`, `#007aff`, `#ffd60a`, `#ff2d55`, `#ff3b30`), SVG noise grain, or `RITMO` watermarks.
- Minimal transitions (`<= 120ms ease-out`) and full `@media (prefers-reduced-motion: reduce)` zero-motion override; WCAG 2.2 AA contrast (`>= 4.5:1` text, `>= 24px` pointer targets, `Escape` / `Tab` support).
- Confirmed Builder Check decisions: read-only `Dept Staff` combining `departments`/`doctors` + `GET /api/v1/auth/rmd-staff` (1A); Doctor Desk overlays as slide-over/modals over persistent queue state and drop `History` link (2A); fixed 11-item Receptionist M3 Rail + `Autosave` toggle + dedicated `Qwen DB Chat` rail section (3A); `API Vault` shows strictly persisted `_VAULT_KEY_DEFS` keys with hardcoded `wasender_api_key_backup` removed (4A).

## Review Focus
1. **Stale/mismatched `localStorage` session or hash route:** `#/receptionist` visited while `user_role=DOCTOR`, corrupted `user_role`, or empty `auth_token` must resolve cleanly to `#/login` or the user's active desk without crashing — pinned to **Task 3**.
2. **`/rekovmd` trailing slash, deep subpaths, and path-traversal requests:** `/rekovmd` without trailing slash must `307` redirect to `/rekovmd/`, unknown `/rekovmd/missing.js` or `/rekovmd/../secret` must return `404` (never HTML fallback), and missing `dist/` must return `503` guidance — pinned to **Task 8**.
3. **Doctor marked `ABSENT` or empty queue filters:** Queue workspace controls disable cleanly with explicit monochrome `DOCTOR ABSENT` status while keeping the top-bar presence toggle active — pinned to **Task 5**.
4. **Blank secret draft on `PUT /api/v1/settings/api-vault` & hardcoded secrets:** Empty non-HF secret drafts must not overwrite stored secrets, and zero hardcoded secret literals appear in `CloudApiKeysPanel.tsx` — pinned to **Task 6**.
5. **Standalone `:3005` patient URLs (`/receipt*`, `/mobile-form*`) & `/status` lookup:** `:3005` dev proxy forwards `/api/*`, `/receipt*`, and `/mobile-form*` to `:3000`, and `rekoviu` `/status` no longer hijacks `DOC...` lookups to `/doctor-desk` — pinned to **Tasks 2 & 7**.

## Sources
- `esbuild` bundle & JS API docs (checked 2026-12-16): https://esbuild.github.io/api/
- Material Design 3 Navigation Rail specification (checked 2026-12-16): https://m3.material.io/components/navigation-rail/overview
- WCAG 2.2 AA contrast & target size standards (checked 2026-12-16): https://www.w3.org/TR/WCAG22/
- Live npm package versions verified via `npm view` (2026-12-16) and `rekoviu/package.json`: `react@18.3.1`, `react-dom@18.3.1`, `esbuild@0.28.2`, `typescript@5.5.3`, `lucide-react@0.417.0`, `qrcode.react@4.2.0`, `@yudiel/react-qr-scanner@2.6.0`.

## File Map
| File | Action | Responsibility |
|---|---|---|
| `rekov/app/routers/settings.py` | Modify (`:417`) | Fix broken `_is_supabase_reachable` import using `app.services.storage_service.is_supabase_reachable` |
| `rekov/test_rmd_staff.py` | Modify | Assert `GET /api/v1/settings/api-vault` returns HTTP 200 with receptionist token |
| `rekovMD/package.json` | Create | Standalone React 18 + `esbuild` + `tsc` dependencies & `build`/`dev`/`test` scripts |
| `rekovMD/tsconfig.json` | Create | Strict TypeScript config scoped solely to `rekovMD/` |
| `rekovMD/build.mjs` | Create | `esbuild` bundler to `rekovMD/dist/` + `:3005` static/proxy dev server |
| `rekovMD/web/index.html` | Create | HTML shell loading `Roboto`, `Roboto Mono`, `./app.css`, `./app.js` |
| `rekovMD/web/styles/tokens.css` | Create | Strict Green & Black M3 semantic tokens & typography variables |
| `rekovMD/web/styles/app.css` | Create | M3 Navigation Rail, top bar, cards, tables, modals, badges, reduced motion |
| `rekovMD/web/types/index.ts` | Create | Self-contained TS types (`Doctor`, `Department`, `QueueTicket`, `StaffSession`, etc.) |
| `rekovMD/web/services/auth.ts` | Create | Session persistence, role headers, and deterministic hash-route guard |
| `rekovMD/web/services/api.ts` | Create | Unified HTTP + SSE helpers targeting `/api/v1` |
| `rekovMD/web/services/currency.tsx` | Create | Self-contained currency context + formatter |
| `rekovMD/web/components/AppShell.tsx` | Create | 56px M3 Top Bar branded `rekovMD` + collapsible Rail (`80px`/`228px`) + mobile drawer |
| `rekovMD/web/components/LoginView.tsx` | Create | Single-column Green/Black sign-in with `rekovd`/`rekovd` and `rekovm`/`rekovm` quick fills |
| `rekovMD/web/components/DigitalTicketCard.tsx` | Create | Green/Black upgraded digital receipt card & `buildReceiptUrl` |
| `rekovMD/web/components/QrScannerBox.tsx` | Create | `@yudiel/react-qr-scanner` wrapper for `rekovMD` |
| `rekovMD/web/App.tsx` | Create | Root hash router (`#/login`, `#/doctor-desk`, `#/receptionist`) wrapped in `CurrencyProvider` |
| `rekovMD/web/main.tsx` | Create | React 18 `createRoot` entry point |
| `rekovMD/doctor/*.tsx` & `index.ts` | Modify | Migrate imports to `@/web/*`, wrap in `AppShell`, drop `History`, restyle Green/Black |
| `rekovMD/receptionist/*.tsx` & `index.ts` | Modify | Migrate imports to `@/web/*`, M3 11-item Rail + `Autosave`, read-only `/auth/rmd-staff`, strip hardcoded secret & dead vault keys, restyle Green/Black |
| `rekovMD/tests/*.test.mjs` | Create | Node `--test` checks for build outputs, hash router/auth guard, and CSS/secret hygiene |
| `rekoviu/src/app/{doctor-desk,receptionist,login}/page.tsx` & `rekoviu/src/services/staffAuth.ts` | Delete | Remove staff/manager prototype pages & staff auth helper from `rekoviu` |
| `rekoviu/src/components/{common/MediVERSENav.tsx,common/RekovNav.tsx,common/GestureCursor.tsx,voice-overlay/VoiceAIOverlay.tsx,kiosk/DigitalTicketCard.tsx}`, `rekoviu/src/contexts/VoiceCallContext.tsx`, `rekoviu/src/app/{page.tsx,status/page.tsx}`, `rekoviu/src/services/api.ts`, `rekoviu/{tsconfig.json,next.config.mjs,tailwind.config.ts,test-ts.js}` | Modify | Remove staff routes, nav items, `OPEN USER MANAGEMENT`, `/doctor-desk` redirects, HF token reveal, and `@rekovmd` config refs; switch PDF links to `/queue/ticket/{id}/pdf` |
| `connection/server.py`, `interface.py`, `Dockerfile`, `.gitignore` | Modify | Mount `rekovMD/dist` at `/rekovmd/`, build/install `rekovMD` in launcher & Docker |
| `rekov/test_rekovmd_webapp.py` | Create | FastAPI `TestClient` suite verifying `/rekovmd/` serving, asset security, and `rekoviu` decoupling |

---

### Task 1: Fix `GET /api/v1/settings/api-vault` Broken Import

**Files:**
- Modify: `rekov/app/routers/settings.py:413-440`
- Test: `rekov/test_rmd_staff.py:130-150`

**Covers:** Design Acceptance Criterion (backend API Vault & `test_rmd_staff`).

**Interfaces:**
- Consumes: `is_supabase_reachable(url: str | None, timeout: float = 1.5, force: bool = False) -> bool` in `rekov/app/services/storage_service.py:44`
- Produces: Working `GET /api/v1/settings/api-vault` HTTP 200 response for authenticated receptionists (consumed by Task 6 `CloudApiKeysPanel`).

- [ ] **Step 1: Add `/api/v1/settings/api-vault` assertion to `rekov/test_rmd_staff.py`**

In `test_rmd_receptionist_login_and_staff_token_access` inside `rekov/test_rmd_staff.py` (lines 137-143), add a check calling `self.client.get("/api/v1/settings/api-vault", headers={"Authorization": f"Bearer {body['token']}", "X-Staff-Role": "RECEPTIONIST"})` and asserting `status_code == 200` and `"entries"` in JSON (`"cloud_url" in vault_json["entries"]`), keeping `/api/v1/settings/hf_token` as well.

- [ ] **Step 2: Run the test and confirm it fails cleanly on the existing `ImportError`**

Run (PowerShell): `Push-Location rekov; python -m unittest test_rmd_staff.TestRmdStaffTables.test_rmd_receptionist_login_and_staff_token_access; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: `ERROR` (`ImportError: cannot import name '_is_supabase_reachable' from 'app.services.sync_service'`), `EXIT=1`.

- [ ] **Step 3: Fix import in `rekov/app/routers/settings.py:417`**

Replace `from app.services.sync_service import _is_supabase_reachable` at `rekov/app/routers/settings.py:417` with `from app.services.storage_service import is_supabase_reachable as _is_supabase_reachable`.

- [ ] **Step 4: Run `test_rmd_staff` and regression suite to verify pass**

Run: `Push-Location rekov; python -m unittest test_rmd_staff test_bug_fixes test_flare_pheonix_riser; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: `Ran 27 tests` -> `OK`, `EXIT=0`.

- [ ] **Step 5: Stage & commit Task 1**

Run: `git add rekov/app/routers/settings.py rekov/test_rmd_staff.py; git commit -m "fix(settings): use storage_service.is_supabase_reachable in api-vault"`

---

### Task 2: Standalone `rekovMD` Package, TypeScript Config, `esbuild` Bundler & `:3005` Dev Proxy

**Files:**
- Create: `rekovMD/package.json`
- Create: `rekovMD/tsconfig.json`
- Create: `rekovMD/build.mjs`
- Create: `rekovMD/tests/build.test.mjs`

**Covers:** Design Goals 1 & 6, Standalone `:3005` edge case (Review Focus #5), Acceptance Criterion 1.

**Interfaces:**
- Produces: `npm run build` (`tsc --noEmit && node build.mjs`), `npm run dev` (`node build.mjs --serve`), `npm test` (`node --test tests/*.test.mjs`).

- [ ] **Step 1: Write failing build test in `rekovMD/tests/build.test.mjs`**

Create `rekovMD/tests/build.test.mjs` using `node:test` and `node:assert/strict` that verifies:
1. `rekovMD/package.json` contains `react@^18.3.1`, `esbuild`, and excludes `next`, `vite`, and `tailwindcss`.
2. `rekovMD/tsconfig.json` has zero references to `rekoviu`.
3. `rekovMD/build.mjs` defines proxy prefixes `/api/`, `/receipt`, and `/mobile-form` targeting `127.0.0.1:3000`, and running `node build.mjs` emits `dist/index.html`, `dist/app.js`, and `dist/app.css`.

- [ ] **Step 2: Run the test and confirm it fails**

Run: `Push-Location rekovMD; node --test tests/build.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: FAIL (`Cannot find package.json` / missing `build.mjs`), `EXIT=1`.

- [ ] **Step 3: Create `rekovMD/package.json`, `rekovMD/tsconfig.json`, and `rekovMD/build.mjs`, then install deps**

1. `rekovMD/package.json`: `"name": "rekovmd"`, `"private": true`, `"type": "module"`, scripts: `"build": "tsc --noEmit && node build.mjs"`, `"dev": "node build.mjs --serve"`, `"test": "node --test tests/*.test.mjs"`. `dependencies`: `"@yudiel/react-qr-scanner": "^2.6.0"`, `"lucide-react": "^0.417.0"`, `"qrcode.react": "^4.2.0"`, `"react": "^18.3.1"`, `"react-dom": "^18.3.1"`. `devDependencies`: `"@types/node": "^20.14.10"`, `"@types/react": "^18.3.3"`, `"@types/react-dom": "^18.3.0"`, `"esbuild": "^0.28.2"`, `"typescript": "^5.5.3"`.
2. `rekovMD/tsconfig.json`: strict TS config (`jsx: "react-jsx"`, `module: "ESNext"`, `moduleResolution: "bundler"`, `noEmit: true`, `baseUrl: "."`, `paths: { "@/*": ["./web/*"], "@doctor/*": ["./doctor/*"], "@receptionist/*": ["./receptionist/*"] }`, `include: ["web/**/*", "doctor/**/*", "receptionist/**/*"]`).
3. `rekovMD/build.mjs`:
   - `buildOnce()` bundles `web/main.tsx` -> `dist/app.js` (+ extracted `dist/app.css` via `entryNames: 'app'`, `bundle: true`, `format: 'esm'`, `jsx: 'automatic'`, `target: ['es2020']`, `minify: !isServe`, `sourcemap: isServe`), copies `web/index.html` -> `dist/index.html`. If `web/main.tsx` is not yet present during bootstrap before Task 4, fail clearly when `web/main.tsx` is missing.
   - Export `DEV_PROXY_PREFIXES = ['/api/', '/receipt', '/mobile-form']` and target `http://127.0.0.1:3000` for `--serve` mode listening on `127.0.0.1:3005`.
   - Also create minimal placeholder stubs `rekovMD/web/index.html` and `rekovMD/web/main.tsx` ONLY IF needed for `buildOnce()` smoke check in Task 2 — OR have `tests/build.test.mjs` verify `build.mjs` exports + config directly in Task 2 and run full `npm run build` end-to-end once `web/main.tsx` lands in Task 4 (cleaner, no dead temporary stubs!). Update `tests/build.test.mjs` cleanly to inspect `build.mjs` module exports (`DEV_PROXY_PREFIXES`, `buildBundle` option integrity) until Task 4 enables `buildBundle()`.
4. Run: `Push-Location rekovMD; npm install; $e=$LASTEXITCODE; Pop-Location; Write-Host "NPM_EXIT=$e"` -> Expected `NPM_EXIT=0`.

- [ ] **Step 4: Run `tests/build.test.mjs` and confirm it passes**

Run: `Push-Location rekovMD; node --test tests/build.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: PASS, `EXIT=0`.

- [ ] **Step 5: Stage & commit Task 2 (exclude `node_modules/` and `dist/`)**

Run: `git add rekovMD/package.json rekovMD/package-lock.json rekovMD/tsconfig.json rekovMD/build.mjs rekovMD/tests/build.test.mjs; git commit -m "build(rekovmd): initialize standalone react 18 esbuild config"`

---

### Task 3: Self-Contained Types, Auth Session Guard, Hash Router Helpers, API Client & Currency Context

**Files:**
- Create: `rekovMD/web/types/index.ts`
- Create: `rekovMD/web/services/auth.ts`
- Create: `rekovMD/web/services/api.ts`
- Create: `rekovMD/web/services/currency.tsx`
- Create: `rekovMD/tests/auth_router.test.mjs`

**Covers:** Design Hash Routing (`#/login`, `#/doctor-desk`, `#/receptionist`), Review Focus #1 (stale/corrupted role guard).

**Interfaces:**
- Produces:
  - `resolveHashRoute(hash: string, session: StaffSession | null): '#/login' | '#/doctor-desk' | '#/receptionist'` in `rekovMD/web/services/auth.ts`
  - `readStaffSession(): StaffSession | null`, `saveStaffSession(res: AuthSessionInput): StaffSession`, `clearStaffSession(): void`, `getStaffHeaders(extra?: Record<string, string>): Record<string, string>` in `rekovMD/web/services/auth.ts`
  - `api` (`get`, `post`, `put`, `delete`, `upload`), `getApiBase()`, `getPublicOrigin()`, `fetchPublicOrigin()`, `fetchQueueBoard`, `fetchDepartments`, `fetchDoctors`, `callNextPatient`, `updateTicketStatus`, `markPatientArrived`, `recallPatientNow`, `skipAndPromoteTicket`, `sendTicketWhatsApp`, `sendWhatsAppDM`, `fetchSyncStatus`, `triggerSync`, `doctorCopilotChat`, `doctorCopilotUpload`, `scanDoctorReceipt`, `scanDoctorReceiptImage`, `upgradeDoctorReceipt`, `getDoctorReceiptPdfUrl`, `getBotChannels`, `getBotRegistrations`, `resendBotRegistrationPdf`, `resetBotRegistration`, `fetchRmdStaffDirectory`, `loginStaff` in `rekovMD/web/services/api.ts`
  - `CurrencyProvider`, `useCurrency` in `rekovMD/web/services/currency.tsx`

- [ ] **Step 1: Write failing unit tests in `rekovMD/tests/auth_router.test.mjs`**

Bundle `rekovMD/web/services/auth.ts` on-the-fly in memory or temp ESM via `esbuild` inside `auth_router.test.mjs` and test:
- `resolveHashRoute('', null)` === `'#/login'`
- `resolveHashRoute('#/doctor-desk', null)` === `'#/login'`
- `resolveHashRoute('#/receptionist', { token: 'abc', role: 'DOCTOR', userId: 'doc_5', userName: 'Dr. Rekov Tester' })` === `'#/doctor-desk'` (role mismatch fails closed to own desk)
- `resolveHashRoute('#/doctor-desk', { token: 'abc', role: 'RECEPTIONIST', userId: 'rec_5', userName: 'Rekov Manager Tester' })` === `'#/receptionist'`
- `resolveHashRoute('#/login', { token: 'abc', role: 'DOCTOR', userId: 'doc_5', userName: 'Dr. Rekov Tester' })` === `'#/doctor-desk'`
- `resolveHashRoute('#/doctor-desk', { token: '', role: 'DOCTOR', userId: 'doc_5', userName: 'Dr. Rekov Tester' })` === `'#/login'` (empty token rejected)
- `resolveHashRoute('#/unknown', { token: 'abc', role: 'INVALID' as any, userId: 'x', userName: 'x' })` === `'#/login'` (corrupted role fails closed)

- [ ] **Step 2: Run the test and confirm it fails**

Run: `Push-Location rekovMD; node --test tests/auth_router.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: FAIL (`Could not resolve "../web/services/auth.ts"`), `EXIT=1`.

- [ ] **Step 3: Implement `rekovMD/web/types/index.ts`, `auth.ts`, `api.ts`, and `currency.tsx`**

Implement all interfaces preserving the exact backend payload shapes from `rekov/app/routers/{auth,doctor,queue,settings,sync,ai}.py` and `rekovMD/receptionist/receptionist_router.py`. Implement `sendWhatsAppDM` (`POST /bot/whatsapp/send`), `sendTicketWhatsApp` (`POST /bot/whatsapp/send-ticket/${encodeURIComponent(ticketId)}`), and `getWhatsAppStatus` (`GET /bot/whatsapp/status`) matching `rekoviu/src/services/whatsapp.ts`, plus `fetchRmdStaffDirectory()` (`GET /auth/rmd-staff`). Ensure `getStaffHeaders()` injects `Authorization: Bearer <token>` and `X-Staff-Role: <role>` from `localStorage`.

- [ ] **Step 4: Run `auth_router.test.mjs` and confirm all assertions pass**

Run: `Push-Location rekovMD; node --test tests/auth_router.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: PASS (7 assertions), `EXIT=0`.

- [ ] **Step 5: Stage & commit Task 3**

Run: `git add rekovMD/web/types/index.ts rekovMD/web/services/auth.ts rekovMD/web/services/api.ts rekovMD/web/services/currency.tsx rekovMD/tests/auth_router.test.mjs; git commit -m "feat(rekovmd): add self-contained types, auth guard, api client, and currency context"`

---

### Task 4: Material Design 3 Green & Black Token System, `AppShell`, `LoginView`, Receipt Card, QR Scanner & App Shell Entry

**Files:**
- Create: `rekovMD/web/index.html`
- Create: `rekovMD/web/styles/tokens.css`
- Create: `rekovMD/web/styles/app.css`
- Create: `rekovMD/web/components/AppShell.tsx`
- Create: `rekovMD/web/components/LoginView.tsx`
- Create: `rekovMD/web/components/DigitalTicketCard.tsx`
- Create: `rekovMD/web/components/QrScannerBox.tsx`
- Create: `rekovMD/web/App.tsx`
- Create: `rekovMD/web/main.tsx`
- Create: `rekovMD/tests/design_system.test.mjs`

**Covers:** Design Goals 1, 2, 3; Anti-goals (no vibe-coded styles); UI rules (M3 Rail, Green & Black, Roboto + Roboto Mono, minimal transitions); Tester login `rekovd`/`rekovd` and `rekovm`/`rekovm`.

**Interfaces:**
- Consumes: `auth.ts`, `api.ts`, `currency.tsx` from Task 3; lazily/directly mounts `DoctorDeskView` (`../doctor/DoctorDeskView`) and `ReceptionistDeskView` (`../receptionist/ReceptionistDeskView`) inside `App.tsx` (until Tasks 5-6 complete, temporary minimal compile-safe or final Tasks 5-6 completion check runs full build cleanly — execute Tasks 4 -> 5 -> 6 sequentially, running `design_system.test.mjs` cleanly on `web/` in Task 4 and extending to `doctor/` + `receptionist/` in Tasks 5-6!).
- Produces: `<AppShell navItems activeNav onSelectNav title subtitle headerRight statusChips footer onSignOut children />` consumed by Tasks 5 & 6; `DigitalTicketCard` & `buildReceiptUrl` & `QrScannerBox` consumed by Task 5.

- [ ] **Step 1: Write failing design-system test `rekovMD/tests/design_system.test.mjs`**

Check `rekovMD/web/styles/tokens.css`, `rekovMD/web/styles/app.css`, `rekovMD/web/index.html`, and `rekovMD/web/components/*.tsx`:
- Must include `Roboto` and `Roboto Mono` + `prefers-reduced-motion`.
- Must define Green/Black palette tokens (`#000000`, `#101512`, `#22C55E`, `#0D2918`, `#86EFAC`, `#EDF4EF`).
- Must NOT contain `Bebas Neue`, `Orbitron`, `Space Grotesk`, `#D91636`, `#007aff`, `#ffd60a`, `#ff2d55`, `#ff3b30`, `RITMO`, `feTurbulence`, or `0 0 1` neon glow `box-shadow`s.
- Must NOT import `next/` or `@rekovmd` or `staffAuth`.
- Must mention `rekovd` and `rekovm` quick tester fills in `LoginView.tsx`.

- [ ] **Step 2: Run test and confirm it fails**

Run: `Push-Location rekovMD; node --test tests/design_system.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: FAIL (`ENOENT: no such file or directory`), `EXIT=1`.

- [ ] **Step 3: Implement `web/index.html`, `tokens.css`, `app.css`, `AppShell.tsx`, `LoginView.tsx`, `DigitalTicketCard.tsx`, `QrScannerBox.tsx`, `App.tsx`, `main.tsx`**

Key implementation rules:
- `AppShell.tsx`: 56px M3 top app bar with hamburger toggle (collapses/expands desktop rail `80px` <-> `228px`, opens overlay drawer on `< 768px`), **`rekovMD`** brand wordmark (`16px` medium weight + subtle green indicator icon, NOT `MEDIVERSE`), page title, live status chips & right action slot; left M3 Navigation Rail using `lucide-react` 1.5px stroke icons, rounded-16px `#0D2918` active indicator pill, `#86EFAC` active label/icon, Sign Out footer action (`>= 44px` hit targets, `Escape` closes mobile drawer).
- `LoginView.tsx`: single centered `#101512` card with `1px solid #222D26`, `rekovMD` wordmark + subtitle (`Clinical & Operations Portal`), 2 compact outlined quick-fill tester chips (`Doctor Tester · rekovd / rekovd` and `Manager Tester · rekovm / rekovm`), username input, password input (with show/hide eye icon), inline monochrome `[ERR]` banner on 401/network failure, full-width primary `#22C55E` CTA button (`#03150B` dark text, high contrast `> 9:1`), and quiet secondary link back to Patient Kiosk `/`.
- `App.tsx`: tracks `window.location.hash`, enforces `resolveHashRoute`, passes active hash & session into `DoctorDeskView` (or renders `ReceptionistDeskView`), provides `role === 'DOCTOR'` `onSwitchRole` handler navigating to `#/login`.

- [ ] **Step 4: Run `design_system.test.mjs` and confirm pass on `web/`**

Run: `Push-Location rekovMD; node --test tests/design_system.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: PASS, `EXIT=0`.

- [ ] **Step 5: Stage & commit Task 4**

Run: `git add rekovMD/web rekovMD/tests/design_system.test.mjs; git commit -m "feat(rekovmd): implement M3 navigation rail shell, green-black tokens, and login view"`

---

### Task 5: Restyle & Decouple Doctor Desk Components (`rekovMD/doctor/*.tsx`)

**Files:**
- Modify: `rekovMD/doctor/DoctorDeskView.tsx`
- Modify: `rekovMD/doctor/DoctorAiChatModal.tsx`
- Modify: `rekovMD/doctor/DoctorProfileModal.tsx`
- Modify: `rekovMD/doctor/DoctorReceiptScannerPanel.tsx`
- Modify: `rekovMD/doctor/DoctorStarMenu.tsx`
- Modify: `rekovMD/doctor/index.ts`
- Modify: `rekovMD/tests/design_system.test.mjs`

**Covers:** Design Goals 1, 2, 3, 4; Doctor `ABSENT` state (Review Focus #3); Approved Choice 2A (modals/drawers over persistent Queue Workspace + drop `History`).

**Interfaces:**
- Consumes: `AppShell`, `DigitalTicketCard`, `QrScannerBox`, `auth.ts`, `api.ts`, `currency.tsx` from Tasks 3 & 4.
- Produces: Self-contained `<DoctorDeskView onSignOut onSwitchLogin />` rendered by `App.tsx` at `#/doctor-desk`.

- [ ] **Step 1: Extend `rekovMD/tests/design_system.test.mjs` to scan all files in `rekovMD/doctor/*.tsx`**

Assert zero imports from `next/`, `@/components/common/MediVERSENav`, `@/services/staffAuth`, zero `router.push('/history')`, zero `Bebas Neue` / `Space Grotesk` / `#D91636` / `#ffd60a` / `#007aff` / `#ff3b30`, zero neon `boxShadow` glows, and presence of `AppShell` usage & explicit `DOCTOR ABSENT` banner text inside `DoctorDeskView.tsx`.

- [ ] **Step 2: Run `design_system.test.mjs` and confirm it fails on existing `rekovMD/doctor/*.tsx`**

Run: `Push-Location rekovMD; node --test tests/design_system.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: FAIL (reports `DoctorDeskView.tsx` using `next/navigation`, `Bebas Neue`, `#D91636`, etc.), `EXIT=1`.

- [ ] **Step 3: Refactor & restyle all 5 `rekovMD/doctor/*.tsx` files + `rekovMD/doctor/index.ts`**

- Replace `@/services/api` -> `@/services/api` (resolves via `tsconfig.json` `@/* -> ./web/*`!) Wait: verify in `tsconfig.json`: `@/* -> ["./web/*"]`! Change `@/contexts/CurrencyContext` -> `@/services/currency`, `@/components/kiosk/DigitalTicketCard` -> `@/components/DigitalTicketCard`, `@/components/common/QrScannerBox` -> `@/components/QrScannerBox`, `clearStaffSession` -> `@/services/auth`, `useRouter` -> native `window.location.hash` / `onSignOut` / `onSwitchLogin`.
- Wrap `DoctorDeskView.tsx` in `<AppShell>` with M3 Rail destinations:
  1. `Queue Workspace` (`id: 'queue'`)
  2. `QR Receipt Scanner` (`id: 'scanner'`, opens `DoctorReceiptScannerPanel` modal/drawer over workspace)
  3. `AI Clinical Copilot` (`id: 'copilot'`, opens `DoctorAiChatModal` drawer over workspace)
  4. `Doctor Profile` (`id: 'profile'`, opens `DoctorProfileModal`)
  5. `Switch Account` (`id: 'switch'`, clears session and routes to `#/login`)
- Keep `DoctorStarMenu` quick doctor switcher in header bar (without `History` button per approved Choice 2A).
- When `isPresent === false`, render explicit `[STATUS: DOCTOR ABSENT]` monochrome banner and disable queue/scanner/copilot actions (`disabled` / `pointer-events: none` / dimmed `#101512`), keeping top-bar Duty Toggle active.
- Style every card, modal, button, badge, and timer strictly using CSS classes / semantic Green & Black CSS vars (`--md-surface-card`, `--md-primary`, `--md-primary-container`, `--md-muted-badge-*`, `--md-font-sans`, `--md-font-mono`).

- [ ] **Step 4: Run `design_system.test.mjs` and `npx tsc --noEmit` on `doctor/`**

Run: `Push-Location rekovMD; node --test tests/design_system.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: PASS for `web/` + `doctor/` assertions, `EXIT=0`.

- [ ] **Step 5: Stage & commit Task 5**

Run: `git add rekovMD/doctor rekovMD/tests/design_system.test.mjs; git commit -m "refactor(rekovmd): redesign doctor desk in M3 green-black shell and decouple from nextjs"`

---

### Task 6: Restyle, Harden & Decouple Receptionist Components (`rekovMD/receptionist/*.tsx`)

**Files:**
- Modify: `rekovMD/receptionist/ReceptionistDeskView.tsx`
- Modify: `rekovMD/receptionist/BotRegistrationsPanel.tsx`
- Modify: `rekovMD/receptionist/CloudApiKeysPanel.tsx`
- Modify: `rekovMD/receptionist/RdbManagerPanel.tsx`
- Modify: `rekovMD/receptionist/ReceptionistHistoryAudit.tsx`
- Modify: `rekovMD/receptionist/ReceptionistMiniQwenChat.tsx`
- Modify: `rekovMD/receptionist/ReceptionistTicketDocsModal.tsx`
- Modify: `rekovMD/receptionist/ReceptionistBurgerMenu.tsx` (or retire cleanly from exports & layout if replaced by fixed rail — restyle or remove cleanly without breaking barrel exports!)
- Modify: `rekovMD/receptionist/index.ts`
- Modify: `rekovMD/tests/design_system.test.mjs`

**Covers:** Design Goals 1, 2, 3, 4; Acceptance Criterion 1 & 2 (`wasender_api_key_backup` removal); Review Focus #4; Approved Choices 1A, 3A, 4A.

**Interfaces:**
- Consumes: `AppShell`, `auth.ts`, `api.ts` (including `fetchRmdStaffDirectory`), `currency.tsx` from Tasks 3 & 4.
- Produces: Self-contained `<ReceptionistDeskView onSignOut />` + verified `cd rekovMD && npm run build` emitting `rekovMD/dist/{index.html,app.js,app.css}`.

- [ ] **Step 1: Extend `rekovMD/tests/design_system.test.mjs` to scan `rekovMD/receptionist/*.tsx` & build bundle**

Assert across `rekovMD/receptionist/*.tsx`:
- Zero `b8bd874248` / `wasender_api_key_backup` / unpersisted `cloud_key` / `gemini_api_key` / `telegram_bot_token` / `wasender_api_key` / `whatsapp_token` / `whatsapp_phone_id` dead placeholders in `CloudApiKeysPanel.tsx`.
- `ReceptionistDeskView.tsx` fetches `/auth/rmd-staff` via `fetchRmdStaffDirectory` in `departments` view and renders all 11 fixed M3 Rail sections (`Live Queue`, `Chat Bots`, `RDB Manager`, `API Vault`, `File Manager`, `QR Scanner`, `Timetables`, `Dept Staff`, `Offline Backup`, `Audit & History`, `Qwen DB Chat`) plus top-bar `Autosave` toggle.
- Zero `next/`, `@/services/staffAuth`, `@/components/common/MediVERSENav`, `Bebas Neue`, `Space Grotesk`, `#D91636`, `#007aff`, `#ffd60a`, `#ff3b30`, `#ff2d55`, or neon `boxShadow` glows.
- Update `rekovMD/tests/build.test.mjs` to run actual `buildBundle()` (`node build.mjs`) and verify `dist/index.html`, `dist/app.js`, and `dist/app.css` exist cleanly.

- [ ] **Step 2: Run tests and confirm they fail cleanly on existing `receptionist/*.tsx`**

Run: `Push-Location rekovMD; node --test tests/design_system.test.mjs tests/build.test.mjs; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: FAIL (`b8bd874248` detected, `Bebas Neue` detected, `#D91636` detected), `EXIT=1`.

- [ ] **Step 3: Refactor, clean up, and restyle all `rekovMD/receptionist/*.tsx` files + `index.ts`**

- Replace `useRouter` / `MediVERSENav` in `ReceptionistDeskView.tsx` with `<AppShell>` M3 Navigation Rail containing the fixed 11 grouped destinations (`queue`, `botchats`, `rdb`, `apikeys`, `files`, `scanner`, `schedule`, `departments`, `backup`, `history`, `ai`) + top-bar `Autosave` toggle + `Sync Cloud & Backup` primary button + `Sign Out` footer.
- Mount `<ReceptionistMiniQwenChat inline={true} />` cleanly inside the `ai` (`Qwen DB Chat`) rail destination (`ReceptionistDeskView.tsx`), removing dynamic `ReceptionistBurgerMenu` UI clutter (retiring unused `ReceptionistBurgerMenu` export cleanly or leaving deprecated helper clean of forbidden fonts/hexes if unused — wait: removing dead menu editor import from `ReceptionistDeskView.tsx` & deleting or cleanly retiring unused `ReceptionistBurgerMenu.tsx` removes dead CSS/UI weight completely! Let's check whether any Python/test file imports `ReceptionistBurgerMenu`: `test-ts.js` only read `ReceptionistDeskView.tsx`, and `rekovMD/receptionist/index.ts` exported it. Removing `ReceptionistBurgerMenu` export after checking zero callers keeps the codebase concise).
- In `Dept Staff` (`departments` rail section): render the hospital departments & doctor directory alongside a read-only `rmd_doctor` & `rmd_receptionist` Staff Accounts table populated from `GET /api/v1/auth/rmd-staff` (`username`, `name`, `doctor_id`/`receptionist_id`, `role`, `is_active` — zero password fields).
- In `CloudApiKeysPanel.tsx`: strip `DEFAULT_VAULT_PLACEHOLDERS` and `wasender_api_key_backup` (`b8bd874248...`) completely so initial state starts empty until `GET /api/v1/settings/api-vault` loads live `_VAULT_KEY_DEFS` entries cleanly, and never send blank non-HF secret drafts on save.
- Migrate all `@/contexts/CurrencyContext` -> `@/services/currency` and `@/services/api` -> `@/services/api`; restyle all tables, filters, inputs, pills, badges, modals (`RdbManagerPanel`, `BotRegistrationsPanel`, `CloudApiKeysPanel`, `ReceptionistHistoryAudit`, `ReceptionistMiniQwenChat`, `ReceptionistTicketDocsModal`) strictly in Green & Black (`Roboto` + `Roboto Mono`).

- [ ] **Step 4: Run `npm test` and full `npm run build` inside `rekovMD/`**

Run: `Push-Location rekovMD; npm test; $e1=$LASTEXITCODE; npm run build; $e2=$LASTEXITCODE; Pop-Location; Write-Host "TEST_EXIT=$e1 BUILD_EXIT=$e2"`
Expected: `TEST_EXIT=0 BUILD_EXIT=0`, `dist/index.html`, `dist/app.js`, and `dist/app.css` created with zero `tsc` errors.

- [ ] **Step 5: Stage & commit Task 6**

Run: `git add rekovMD/receptionist rekovMD/tests; git commit -m "feat(rekovmd): complete M3 green-black receptionist workspace and build bundle"`

---

### Task 7: Decouple `rekoviu/` Patient App from Staff/Manager Prototypes

**Files:**
- Delete: `rekoviu/src/app/doctor-desk/page.tsx`, `rekoviu/src/app/receptionist/page.tsx`, `rekoviu/src/app/login/page.tsx`, `rekoviu/src/services/staffAuth.ts`
- Modify: `rekoviu/src/components/common/MediVERSENav.tsx`
- Modify: `rekoviu/src/components/common/RekovNav.tsx`
- Modify: `rekoviu/src/components/common/GestureCursor.tsx`
- Modify: `rekoviu/src/components/voice-overlay/VoiceAIOverlay.tsx`
- Modify: `rekoviu/src/contexts/VoiceCallContext.tsx`
- Modify: `rekoviu/src/app/page.tsx`
- Modify: `rekoviu/src/app/status/page.tsx`
- Modify: `rekoviu/src/services/api.ts`
- Modify: `rekoviu/src/components/kiosk/DigitalTicketCard.tsx`
- Modify: `rekoviu/tsconfig.json`, `rekoviu/next.config.mjs`, `rekoviu/tailwind.config.ts`, `rekoviu/test-ts.js`

**Covers:** Design Goal 5, Review Focus #5 (`/status` no longer hijacks `DOC...`), Acceptance Criterion 2.

**Interfaces:**
- Consumes: `/api/v1/queue/ticket/{ticketId}/pdf` already exposed by `rekov/app/routers/queue.py:84` and `/api/v1/receptionist/tickets/search` fallback inside `rekoviu/src/services/api.ts` (backend unchanged).
- Produces: Clean patient-only `rekoviu/` static export build (`rekoviu/out/`).

- [ ] **Step 1: Run decoupling audit check first and confirm current `rekoviu/` still has staff links (failing check)**

Run: `Get-ChildItem rekoviu\src -Recurse -File -Include *.ts,*.tsx | Select-String -Pattern "doctor-desk|staffAuth|rekovMD|/login|doctors/receipt|OPEN USER MANAGEMENT|ReceptionistMiniQwenChat"`
Expected: Matches in `doctor-desk/page.tsx`, `receptionist/page.tsx`, `login/page.tsx`, `staffAuth.ts`, `MediVERSENav.tsx`, `RekovNav.tsx`, `GestureCursor.tsx`, `VoiceAIOverlay.tsx`, `page.tsx`, `status/page.tsx`, `api.ts`, `DigitalTicketCard.tsx`.

- [ ] **Step 2: Delete staff prototype pages & `staffAuth.ts`, and update `rekoviu/` components, services, and configs**

- Delete `rekoviu/src/app/doctor-desk/page.tsx`, `rekoviu/src/app/receptionist/page.tsx`, `rekoviu/src/app/login/page.tsx`, and `rekoviu/src/services/staffAuth.ts` (and remove empty route dirs).
- `MediVERSENav.tsx` & `RekovNav.tsx`: remove `/doctor-desk` and `/receptionist` from `NAV_ITEMS` and `labelKeyMap`, remove `staffAuth` import, remove `handleSignOutStaff` / Sign Out Staff button, and remove the Receptionist `hfToken` reveal block (patient nav keeps Language, Theme, Currency, AI Mode, Gestures).
- `VoiceAIOverlay.tsx`: remove `ReceptionistMiniQwenChat` and `staffAuth` imports/branches (patient Voice AI renders cleanly without staff role conditionals).
- `GestureCursor.tsx` & `VoiceCallContext.tsx`: remove `staffAuth` and `/receptionist` checks.
- `rekoviu/src/app/page.tsx`: remove `OPEN USER MANAGEMENT` button in `LOCAL KIOSK ACTIVE` banner (`145-162`), keeping patient-safe kiosk banner/status.
- `rekoviu/src/app/status/page.tsx`: remove `if (/^DOC/i.test(q)) { router.push('/doctor-desk'); return; }` redirect (`18-22`).
- `rekoviu/src/services/api.ts:286` & `rekoviu/src/components/kiosk/DigitalTicketCard.tsx:51`: point receipt PDF download URL to `${baseUrl}/queue/ticket/${encodeURIComponent(ticketId)}/pdf` instead of `/doctors/receipt/.../pdf`.
- `rekoviu/tsconfig.json`, `rekoviu/next.config.mjs`, `rekoviu/tailwind.config.ts`: remove `@rekovmd`, `externalDir: true`, and `../rekovMD/**` entries.
- `rekoviu/test-ts.js`: update check target from `../rekovMD/receptionist/ReceptionistDeskView.tsx` to verify `src/app/status/page.tsx` and confirm `rekoviu` parses cleanly without `@rekovmd`.

- [ ] **Step 3: Verify `rekoviu/` has zero forbidden UI references and builds cleanly**

Run: `Push-Location rekoviu; node test-ts.js; $e1=$LASTEXITCODE; npx tsc --noEmit; $e2=$LASTEXITCODE; npm run build; $e3=$LASTEXITCODE; Pop-Location; Write-Host "TSJS=$e1 TSC=$e2 BUILD=$e3"`
Expected: `TSJS=0 TSC=0 BUILD=0`, zero staff pages inside `rekoviu/out/`.

- [ ] **Step 4: Verify zero staff UI references remain in `rekoviu/`**

Run: `Get-ChildItem rekoviu\src -Recurse -File -Include *.ts,*.tsx | Select-String -Pattern "@rekovmd|doctor-desk|staffAuth|/login|doctors/receipt|OPEN USER MANAGEMENT|ReceptionistMiniQwenChat|href: '/receptionist'|/receptionist'"`
Expected: Zero output matches!

- [ ] **Step 5: Stage & commit Task 7**

Run: `git add -u rekoviu; git commit -m "refactor(rekoviu): remove staff prototypes and decouple from rekovMD"`

---

### Task 8: Mount `/rekovmd/` in `connection/server.py`, Update Launcher & `Dockerfile`, Add Integration Tests & Full End-to-End Verification

**Files:**
- Modify: `connection/server.py` (around imports, `REKOVMD_DIST`, clean-URL middleware `280-376`, static mounts `377-423`)
- Modify: `interface.py` (`launch_webui` `459-468`, `launch_setup_resources` `693-708`)
- Modify: `Dockerfile` (`frontend-builder` + runtime copy `1-46`)
- Modify: `.gitignore` (ensure `rekovMD/dist/`, `rekovMD/node_modules/`, `rekovMD/*.tsbuildinfo` explicit)
- Create: `rekov/test_rekovmd_webapp.py`

**Covers:** Design Goal 6, Review Focus #2 (`/rekovmd` redirect, dotted asset 404, path traversal guard, missing `dist/` 503), Acceptance Criteria 3, 4, 5.

**Interfaces:**
- Consumes: `rekovMD/dist/{index.html,app.js,app.css}` (Task 6) and `rekoviu/out/` (Task 7).
- Produces: Unified port `3000` serving `/` (`rekoviu/out`) and `/rekovmd/` (`rekovMD/dist`).

- [ ] **Step 1: Write failing server integration tests in `rekov/test_rekovmd_webapp.py`**

Using FastAPI `TestClient` importing `app` from `connection/server.py` (with `REKOV_AUTO_TUNNEL=0`, isolated `DATA_DIR`):
1. `GET /rekovmd` (follow_redirects=False) returns `307`/`308` Location `/rekovmd/`.
2. `GET /rekovmd/` returns `200`, HTML contains `rekovMD`, `Roboto`, `./app.css`, `./app.js`, and contains NO `Bebas Neue` or `#D91636`.
3. `GET /rekovmd/app.js` and `GET /rekovmd/app.css` return `200` and `app.css` contains `--md-primary: #22C55E` and `#000000` with zero `#D91636` or `RITMO`.
4. `GET /rekovmd/nonexistent-chunk.js` and `GET /rekovmd/..%2f..%2frekov%2fmain.py` return `404`.
5. `rekoviu/out/doctor-desk/index.html`, `rekoviu/out/receptionist/index.html`, and `rekoviu/out/login/index.html` do not exist.
6. Temporary rename/override check on missing `REKOVMD_DIST` returns `503` mentioning `npm run build` cleanly.

- [ ] **Step 2: Run the test and confirm it fails**

Run: `Push-Location rekov; python -m unittest test_rekovmd_webapp; $e=$LASTEXITCODE; Pop-Location; Write-Host "EXIT=$e"`
Expected: FAIL (`404` on `/rekovmd/` because `connection/server.py` does not mount `rekovMD/dist` yet), `EXIT=1`.

- [ ] **Step 3: Implement `/rekovmd/` serving in `connection/server.py`, build hooks in `interface.py` & `Dockerfile`, and `.gitignore` rules**

- `connection/server.py`:
  - Set `REKOVMD_DIR = os.path.join(ROOT_DIR, "rekovMD")` and `REKOVMD_DIST = os.path.join(REKOVMD_DIR, "dist")`.
  - In `clean_url_routing_middleware`, skip `/rekovmd` paths before `rekoviu/out` resolution.
  - Register `/rekovmd` -> `RedirectResponse(url="/rekovmd/", status_code=307)`, `/rekovmd/` -> serve `REKOVMD_DIST/index.html` (or `503` HTML response with `Run npm run build inside rekovMD/` if missing), and `/rekovmd/{asset_path:path}` -> resolve safely inside `os.path.realpath(REKOVMD_DIST)` returning `FileResponse` if file exists, else `404` for dotted/traversal paths or `index.html` fallback for non-dotted paths.
  - Log `print(f"[OK]  Serving rekovMD React app at /rekovmd/ from {REKOVMD_DIST}")`.
- `interface.py`: ensure `rekovMD/node_modules` and `rekovMD/dist/index.html` build automatically in `launch_webui()` (`rekovMD` auto-build when `dist/index.html` missing) and `launch_setup_resources()`.
- `Dockerfile`: build `rekovMD/dist` inside `frontend-builder` stage and copy into `/app/rekovMD/dist`.

- [ ] **Step 4: Run all Python tests (`test_rekovmd_webapp`, `test_rmd_staff`, `test_bug_fixes`, `test_flare_pheonix_riser`, Doctor Copilot test) and Node tests/builds**

Run:
1. `Push-Location rekovMD; npm test; npm run build; Pop-Location`
2. `Push-Location rekoviu; node test-ts.js; npx tsc --noEmit; npm run build; Pop-Location`
3. `Push-Location rekov; python -m unittest test_rekovmd_webapp test_rmd_staff test_bug_fixes test_flare_pheonix_riser test_omnichannel_flows.TestOmnichannelFlows.test_doctor_copilot_uses_shared_receptionist_qwen_engine_and_queue_db; Pop-Location`
Expected: ALL pass cleanly (`EXIT=0`).

- [ ] **Step 5: Stop old daemon, restart `connection/server.py` on `:3000`, run live Playwright E2E walkthrough + computed style & visual screenshot inspection, and commit Task 8**

- Verify Playwright end-to-end across:
  - `http://127.0.0.1:3000/` (`rekoviu` kiosk has zero `Desk`/`Receptionist` links, zero 5xx/console errors)
  - `http://127.0.0.1:3000/rekovmd/` (`Roboto` font, green/black computed palette, zero `Bebas Neue` / `#D91636` / `RITMO` / neon shadows)
  - Sign in as `rekovd` / `rekovd` -> verify Doctor Desk Rail + queue cards + modals + `ABSENT` toggle at `1440x900` & `390x844` mobile drawer -> sign out
  - Sign in as `rekovm` / `rekovm` -> click through all 11 Receptionist Rail views (`Live Queue`, `Chat Bots`, `RDB Manager`, `API Vault`, `File Manager`, `QR Scanner`, `Timetables`, `Dept Staff` showing `rmd_doctor`/`rmd_receptionist` directory without password hashes, `Offline Backup`, `Audit & History`, `Qwen DB Chat`) -> verify 0 console errors, 0 page errors, 0 5xx responses
  - Read desktop & mobile screenshots via `read_file` to inspect actual visual rendering cleanly.
- Commit Task 8 changes:
  `git add connection/server.py interface.py Dockerfile .gitignore rekov/test_rekovmd_webapp.py docs/plans/2026-12-16-rekovmd-webapp-design.md docs/plans/2026-12-16-rekovmd-webapp-plan.md; git commit -m "feat(rekovmd): serve standalone webapp at /rekovmd and verify full suite"`
