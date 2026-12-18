# rekovMD Gradio UI (`rekovMD_gradio`)

Standalone **Gradio 6.28.0** Clinical & Operations portal for **rekovMD**, styled in Obsidian Black (`#000000`) & Rich Dark Forest Green (`#146C38`, `#6EE7B7`) with Google `Roboto` / `Roboto Mono`.

## Architecture
- `theme.py` — Dark-green `gr.themes.Base` theme tokens, Google Fonts head injection, Bento SVG/HTML CSS, and circular spinner keyframes.
- `bento_html.py` — Real-data HTML/SVG dashboard renderers (3-KPI chart strip, hover-tooltip Flow Analytics bars, Desk Identity card, 180° Sync Health radial gauge, Department Traffic breakdown, Last Activity feed).
- `services.py` — Direct adapter connecting UI actions cleanly to `auth`, `queue_service`, `sync_service`, `ai`, `settings` (masked API Vault), `doctor_router`, `receptionist_router`, and `rekovbot.hub_router`.
- `views/doctor_view.py` — Doctor Consultation Desk (`PRESENT`/`ABSENT` lock, queue controls, dossier inspector, webcam/upload QR scanner + upgraded PDF generator, `Ask Assistant` chat + doc analysis).
- `views/receptionist_view.py` — Receptionist Control Desk (`Overview & Queue`, `Ask Assistant + Schema Inspector`, editable `RDB CSV Dataframe`, `Masked API Vault`, `Dept Staff Directory`, `Timetables`, `Chat Bots`, `QR Scanner`, `File Manager`, `Offline Backup & Audit Logs`).
- `app.py` — `build_rekovmd_gradio()` + `get_gradio_mount_kwargs()` optionally mounted at `/rekovmd/` when `REKOVMD_UI_MODE=gradio` in `connection/server.py` (default `/rekovmd/` serves the React `rekovMD/dist` portal; standalone Gradio runs via `python rekovMD_gradio/app.py`).

## Run with Unified Server (Opt-In)
```bash
set REKOVMD_UI_MODE=gradio
python connection/server.py
```

## Tester Credentials
- **Doctor:** `rekovd` / `rekovd` (quick-access button included on Login screen)
- **Receptionist:** `rekovm` / `rekovm` (quick-access button included on Login screen)

## Run Standalone
```bash
python rekovMD_gradio/app.py
```

## Run Tests
```bash
python -m unittest rekovMD_gradio/tests/test_gradio_app.py -v
```
