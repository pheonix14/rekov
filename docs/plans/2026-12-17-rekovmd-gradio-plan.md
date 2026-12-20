# rekovMD Gradio UI (`rekovMD_gradio`) Implementation Plan

Goal: Build the complete standalone Gradio `6.28.0` **rekovMD** portal in `rekovMD_gradio/`, mount it at `/rekovmd/` in `connection/server.py`, verify end-to-end with unit tests + Playwright, and publish GitHub release `rekovmd-gradio-v1.0.0`.

### Tasks & Test-First Sequence

1. **Task 1 — Test scaffolding & theme/Bento helpers (`rekovMD_gradio/tests/test_gradio_app.py`, `theme.py`, `bento_html.py`)**
   - Write failing tests (`RED`) verifying `rekovMD_gradio` dark-green palette tokens (`#000000`, `#146C38`, `#6EE7B7`), Roboto font load, absence of `#22C55E`/forbidden fonts, valid Bento HTML/SVG output from empty and populated ticket dicts, and `services` auth/vault masking invariants.
   - Implement `rekovMD_gradio/__init__.py`, `theme.py`, and `bento_html.py`; confirm Bento/theme unit tests pass (`GREEN`).

2. **Task 2 — Backend service adapter (`rekovMD_gradio/services.py`)**
   - Implement clean Python wrappers calling `auth.login`, `auth.list_rmd_staff`, `queue`, `doctor_router`, `receptionist_router`, `ai`, `sync_service`, `rekovbot.hub_router`, and masked `settings` Vault read/write/verify helpers.
   - Ensure safe exception handling (returning readable user error banners, never crashing callbacks) and strict secret masking + `password_hash` exclusion.

3. **Task 3 — Role-isolated Doctor & Receptionist views (`views/doctor_view.py`, `views/receptionist_view.py`, `app.py`)**
   - Build Doctor Consultation Desk (Presence lock, Call Next / Queue actions, Dossier + downloadable PDF URL, QR image/webcam/text scanner + Upgraded Receipt builder, Ask Assistant `gr.Chatbot` + document upload).
   - Build Receptionist Control Desk (Bento Overview + 10 operational tabs: Queue/Edit/Sync, Ask Assistant + Schema Inspector, editable `gr.Dataframe` RDB CSV Manager, Masked API Vault, Dept Staff & Departments, Timetables, Chat Bots, QR Scanner, File Manager, Offline Backup & Audit Log).
   - Wire `app.py` (`gr.Blocks`, `gr.Sidebar`, Role Login screen with `rekovd`/`rekovm` quick fill, session `gr.State`, timer refresh, standalone `:7860` runner) and confirm full `rekovMD_gradio/tests/test_gradio_app.py` passes (`GREEN`).

4. **Task 4 — Mount at `/rekovmd/` & packaging updates (`connection/server.py`, `rekov/requirements.txt`, `Dockerfile`, `interface.py`, `rekov/test_rekovmd_webapp.py`)**
   - Mount `build_rekovmd_gradio()` at `/rekovmd` in `connection/server.py` cleanly before `/` `StaticFiles` (preserving `/rekovmd -> 307 /rekovmd/` redirect, middleware pass-through, and clean fallback if `gradio` absent).
   - Update `rekov/test_rekovmd_webapp.py`, `rekov/requirements.txt`, `interface.py`, `Dockerfile`, and `rekovMD_gradio/README.md`.

5. **Task 5 — Full End-to-End Verification, Code Review & GitHub Release (`rekovmd-gradio-v1.0.0`)**
   - Run full `rekovMD_gradio` + `rekov` Python tests (`test_rekovmd_webapp`, `test_rmd_staff`, `test_bug_fixes`, `test_flare_pheonix_riser`, `test_omnichannel_flows`) + `rekoviu` checks.
   - Start live server on port `3000` and run headless Playwright against `/rekovmd/` verifying rendered Gradio dark-green UI, `rekovd` Doctor login + ABSENT lock + Ask Assistant, `rekovm` Receptionist login + Bento Overview + API Vault masking + RDB dataframe, plus `/` patient kiosk Voice AI modal without circular language dock, and inspect screenshots.
   - Run final read-only code review subagent, resolve any findings, re-verify, branch `rekovmd-gradio`, commit cleanly (zero runtime CSV churn), tag `rekovmd-gradio-v1.0.0`, attach `rekovMD_gradio.zip`, and publish GitHub Release.
