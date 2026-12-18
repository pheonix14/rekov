# rekovMD Gradio UI (`rekovMD_gradio`) Design

Date: 2026-12-17. Status: Approved for build & release (`conitnue and make a eleas` after Approach B selection).

## Intent
Build a dedicated, modular **Gradio `6.28.0`** clinical & operations portal in **`rekovMD_gradio/`** replacing the `/rekovmd/` route in [connection/server.py](file:///C:/Users/Roset/Desktop/rekov/connection/server.py), powered by the existing Pure-CSV / FastAPI clinical services (`queue_service`, `doctor_router`, `receptionist_router`, `receptionist_ai`, `auth`, `settings`, `ai`, `rekovbot.hub_router`), and cut a new **`rekovmd-gradio-v1.0.0`** GitHub release while leaving `rekovmd-v1.0.0` (React Bento) archived in git history.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Keep all Gradio UI modules cleanly inside a single top-level **`rekovMD_gradio/`** directory so it can be kept, launched standalone (`python rekovMD_gradio/app.py`), or swapped cleanly.
  - Serve **rekovMD** at `/rekovmd` (`307 -> /rekovmd/`) and `/rekovmd/` via `gr.mount_gradio_app` before the Next.js `/` catch-all `StaticFiles` mount.
  - Full clinical & operations feature parity across Authentication, Doctor Desk, and Receptionist Control Desk on a strict **Black (`#000000`) & Dark Forest Green (`#146C38`, `#198043`, `#6EE7B7`)** palette with Google **`Roboto` / `Roboto Mono`**, left `gr.Sidebar`, Bento HTML/SVG telemetry & flow charts, interactive `gr.Dataframe`, `gr.Chatbot`, and `cv2` QR receipt scanning.
  - Zero regression to patient-only `rekoviu/` or existing Python tests.
- **Non-Goals:**
  - Replacing `rekoviu/` patient kiosk pages (`/`, `/kiosk`, `/status`, `/receipt`, etc.).
  - Installing `plotly`, `matplotlib`, or `altair` (use native Gradio components + inline SVG/HTML Bento charts).
  - Re-adding insecure backdoor passwords or exposing unmasked vault keys (`password_hash`, `cloud_service_key`, etc.).
- **Anti-Goals:**
  - Naming the root directory literal `gradio/` (triggers PEP 420 `import gradio` shadowing when `ROOT_DIR` is on `sys.path`).
  - Introducing `#22C55E` neon lime, forbidden fonts (`Bebas Neue`, `Space Grotesk`, `Orbitron`), hardcoded vault secrets, or mock metrics.
  - Breaking `/api/v1/*` routes consumed by external tests or `rekovMD_gradio` services.

## Constraints (Grounded)
- Installed runtime: Python `3.13`, `gradio==6.28.0` (`gr.Blocks`, `gr.Sidebar`, `gr.Tabs`/`gr.Tab`, `gr.Dataframe(show_search='filter')`, `gr.Chatbot`, `gr.HTML`, `gr.Image(sources=['upload', 'webcam', 'clipboard'])`, `gr.mount_gradio_app`), `pandas==3.0.5`, `cv2==5.0.0`.
- `gr.mount_gradio_app(app, blocks, path='/rekovmd', theme=..., css=..., head=..., footer_links=[])`: accepts `theme`, `css`, `head` on the mount/launch call in Gradio 6. `static_clean_urls_middleware` in [connection/server.py](file:///C:/Users/Roset/Desktop/rekov/connection/server.py) must pass `/rekovmd` and `/rekovmd/*` through (including `/rekovmd/gradio_api/...`).
- `rekov/requirements.txt` updated with `gradio>=6.28.0`; `connection/server.py` retains clean fallback to `rekovMD/dist` if `gradio` cannot import.

## Architecture & Data Flow
1. **`rekovMD_gradio/theme.py`**:
   - Builds `gr.themes.Base` + Dark Green CSS (`#000000` body, `#090F0B`/`#0E1712` panels, `#146C38` buttons/highlights, `#6EE7B7` mono text, `Roboto`/`Roboto Mono` loaded via `head`), custom Bento classes, dark scrollbar, and circular loading spinner (`rmd-gr-spin`).
2. **`rekovMD_gradio/bento_html.py`**:
   - Pure-Python HTML/SVG renderers computing real metrics from live queue tickets, departments, doctors, and sync status:
     - 3-KPI card row (Waiting / Backups mini bars, Throughput donut ring SVG, Fees sparkline SVG)
     - Flow Analytics stacked pill bars (Department or Stage breakdown with CSS hover tooltip + right summary stats)
     - Featured Dark-Green Desk Identity card + 180° Sync & Desk Health radial gauge SVG + Department Volume segmented bars
3. **`rekovMD_gradio/services.py`**:
   - Thin adapter calling repo Python modules directly (single source of truth, zero duplicate business logic):
     - Auth: `auth.login(AuthLoginRequest(...))`, `auth.list_rmd_staff()`
     - Doctor: `queue.get_queue_board`, `queue.call_next_patient`, `queue.update_ticket_status`, `doctor_router.update_doctor_presence`, `doctor_router._decode_qr_from_image_bytes`, `doctor_router.scan_doctor_receipt`, `doctor_router.upgrade_doctor_receipt`, `ai._run_doctor_copilot_sync`, `ai._attach_doc_to_ticket_and_analyze_sync`
     - Receptionist: `sync_service.get_sync_status`, `sync_service.run_sync_cycle`, `receptionist_router._load_all_tickets_resilient`, `receptionist_router.search_tickets`, `receptionist_router.resolve_ticket`, `receptionist_router.update_patient_details`, `receptionist_router.update_doctor_schedule`, `receptionist_router.receptionist_ai_helper`, `receptionist_router.get_rdb_overview`, `receptionist_router.get_rdb_csv_table`, `receptionist_router.save_rdb_csv_table`, `receptionist_router.add_doctor`, `receptionist_router.update_pricing`, `receptionist_router.list_receptionist_files`, `receptionist_router.get_file_content`, `receptionist_router.export_shift_report`, `receptionist_router.get_receptionist_audit_logs`, `receptionist_router.create_receptionist_audit_log`, `rekovbot.hub_router.{list_bot_registrations,resend_bot_pdf,reset_bot_session}`, `settings._read_vault_value`, `settings._VAULT_KEY_DEFS`, `settings.save_config_key`, `settings._verify_hf_token_direct`
   - Never renders unmasked secrets except `hf_token` / non-secret keys, and omits `password_hash` from all Dataframes/HTML.
4. **`rekovMD_gradio/views/doctor_view.py`**:
   - Role-gated Doctor Desk (`gr.State` verified `role == 'DOCTOR'`), top Bento metrics + identity card, Presence toggle (`PRESENT`/`ABSENT` locking call/status/scanner/copilot actions cleanly when `ABSENT`), Doctor Switcher + `"All Patients (Hospital)"` checkbox, Live Waiting & Active Queue `gr.Dataframe`, Dossier inspector + `Call Next` / `Start Consult` / `Complete` / `Skip` / `Requeue`, QR Scanner (`gr.Image(sources=['upload', 'webcam', 'clipboard'])` + payload textbox + Upgraded Receipt diagnosis/Rx/fee builder), and **Ask Assistant** (`gr.Chatbot` + attachment upload + quick clinical prompt buttons).
5. **`rekovMD_gradio/views/receptionist_view.py`**:
   - Role-gated Receptionist Control Desk (`role == 'RECEPTIONIST'`), Bento Overview dashboard + 10 organized sub-tabs: Queue Operations (+ Patient Edit & Sync/Backup), Ask Assistant + Schema Inspector, RDB Manager (searchable/editable `gr.Dataframe` + Add Doctor / Pricing), API Vault (masked configuration editor + token check), Dept Staff (`rmd_doctor` + `rmd_receptionist` + Departments), Timetables (doctor shift editor), Chat Bots (`WA`/`TG` registrations + resend PDF/reset), QR Scanner (decode + AI clinical summary), File Manager (`data/receptionist/` preview + shift CSV export), Offline Backup & Audit Log (`data/backup_offline/*.csv` + audit note + CSV export).
6. **`rekovMD_gradio/app.py`**:
   - Assembles `build_rekovmd_gradio() -> gr.Blocks`: left `gr.Sidebar` (brand, role badge, Pure-CSV engine status, user card, Sync action, Sign Out), Login card (`rekovd` & `rekovm` quick sign-in + credential form), Role Desk containers (strictly `visible=True` only for matching `role` in `gr.State`), auto-refresh `gr.Timer` when signed in, and `if __name__ == "__main__":` standalone launcher (`port=7860`).

## Specification
### Inputs
| Input | Source | Validation / Constraint | Default |
| --- | --- | --- | --- |
| Staff credentials (`username`, `password`) | Login form / tester quick button | Non-empty; verified via PBKDF2-SHA256 `auth.login`; inactive accounts rejected | `""` |
| Presence toggle | Doctor Desk | Boolean `is_present` mapped to `update_doctor_presence`; locks consult/scanner/assistant when `False` | `True` |
| QR Payload / Image | Upload/Webcam/Text | Decoded via `_decode_qr_from_image_bytes` / `cv2.QRCodeDetector`; rejects empty payloads gracefully | `None` |
| RDB CSV dataframe edits | Receptionist RDB Manager | Non-empty allowed CSV filename from `data/receptionist/rdbmanager/`; validated columns/rows on save | Existing rows |
| API Vault updates | Receptionist API Vault | Blank secret drafts never overwrite stored secrets (`is_secret and ui_id != 'hf_token'`) | Masked |

### Outputs & Acceptance Criteria
- [ ] `rekovMD_gradio/` contains self-contained `app.py`, `theme.py`, `bento_html.py`, `services.py`, `views/doctor_view.py`, `views/receptionist_view.py`, and `README.md`.
- [ ] `GET /rekovmd` returns `307 -> /rekovmd/`; `GET /rekovmd/` returns `200` serving the mounted Gradio interface (`<gradio-app>` + `rekovMD` title config); path traversal `/rekovmd/%2e%2e/package.json` stays `404` / blocked.
- [ ] Staff auth rejects `doctor`/`doctor`, `reception`/`12345`, `rekovd`/`wrong`, and accepts `rekovd`/`rekovd` (`DOCTOR`) and `rekovm`/`rekovm` (`RECEPTIONIST`), isolating visible workspace containers strictly by `role`.
- [ ] Doctor Desk enforces `PRESENT`/`ABSENT` lock on consultation, QR scanner, and Ask Assistant controls; Receptionist API Vault never exposes `cloud_key` / `cloud_service_key` / `gemini_api_key` / `whatsapp_api_key` / `password_hash`.
- [ ] Bento HTML/SVG cards use only Black & Dark Forest Green tokens (`#000000`, `#146C38`, `#6EE7B7`), Google `Roboto` fonts, and live backend counts (zero `#22C55E`, zero forbidden fonts).
- [ ] Python unit tests (`rekovMD_gradio/tests/test_gradio_app.py`, `rekov/test_rekovmd_webapp.py`, `rekov/test_rmd_staff.py`) and live Playwright headless smoke test pass against `http://127.0.0.1:3000/rekovmd/` with zero console/page/5xx errors.

## Decisions & Sources
- **Agent's Call (`rekovMD_gradio/` naming):** Chosen over root `gradio/` to prevent Python PEP 420 namespace shadowing of external `gradio 6.28.0` when `ROOT_DIR` is in `sys.path`.
- **Agent's Call (Inline SVG Bento + `gr.HTML`):** Chosen instead of adding `plotly`/`matplotlib` (not installed locally) to keep dependencies lean and match Dark Forest Green Bento layout directly.
- **Grounded Sources:** Local Python `gradio==6.28.0` (`mount_gradio_app`, `Sidebar`, `Blocks`, `Dataframe`, `Chatbot`), [connection/server.py](file:///C:/Users/Roset/Desktop/rekov/connection/server.py), [auth.py](file:///C:/Users/Roset/Desktop/rekov/rekov/app/routers/auth.py), [doctor_router.py](file:///C:/Users/Roset/Desktop/rekov/rekovMD/doctor/doctor_router.py), [receptionist_router.py](file:///C:/Users/Roset/Desktop/rekov/rekovMD/receptionist/receptionist_router.py), [ai.py](file:///C:/Users/Roset/Desktop/rekov/rekov/app/routers/ai.py).
