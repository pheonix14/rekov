# FLARE PHEONIX RISER (v21.8) Implementation Plan

> For the executing agent: use `godmode:inline-execution` to run this plan task by task. Steps use checkboxes for tracking.

**Goal:** Fix Render's broken API router loading (`paths: {}` / `404` / `405 Method Not Allowed`), wire `AwakeKeeper` and root `/health` into the unified server and Docker image, add the 2-minute backup wake link (`https://rekov-1yeg.onrender.com`) to REKOV bot welcome messages, add an external 5-minute `/health` keep-alive GitHub Actions workflow, verify in real time locally and on live Render, and ship release `v21.8` (`FLARE PHEONIX RISER (v21.8)`).
**Design:** `docs/plans/2026-12-14-flare-pheonix-riser-design.md`
**Architecture:** Monolithic FastAPI + Next.js static export served from `connection/server.py` (`Dockerfile`), with resilient per-router mounting and graceful fallbacks for optional C/ML libraries so core routes always load. Keep-awake combines in-process `AwakeKeeper` (Render self/Supabase telemetry) with external 5-minute GitHub Actions inbound HTTP probes hitting `/health` and `/api/v1/health`.
**Stack:** Python 3.11+ (Docker) / 3.13 (local), FastAPI, Pydantic v2, Uvicorn, Next.js 14 static export, GitHub Actions (`ubuntu-latest` + `curl`).

## Global Constraints
- Render Free Web Services (source: Render docs, checked 2026-12-14): 512 MB RAM, 0.1 CPU, spin-down after 15 min without inbound traffic, 750 free instance-hours/month/workspace, auto-injects `RENDER=true` and `RENDER_EXTERNAL_URL`.
- GitHub Actions `schedule` (source: GitHub Actions docs, checked 2026-12-14): minimum `*/5 * * * *`, runs only on default branch (`master`), pauses after 60 days of repo inactivity on public repos.
- Never commit secrets (`secret.txt`, `.env`, `config.json`, `wp.json`) or dirty runtime CSVs (`data/`, `rekov/data/`).
- Preserve `GET /api/v1/health` compatibility for `rekov/test_bug_fixes.py` (`status == "online"`, `network_origin` starts with `"http://"`).
- Baseline on `master` (`cc33714`): `rekov/test_bug_fixes.py` passes 7/7; `rekov/test_omnichannel_flows.py` (3F/1E), `rekov/test_rss_5call_swap.py` (1F/1E), `rekov/test_whatsapp_waha.py` (11F) have pre-existing drift recorded in the run ledger.

## Review Focus
1. **HTML 404 masquerading as healthy:** Render's static fallback serves `404.html` or SPA `200` on unknown paths; `_ping_render` and `.github/workflows/keep-awake.yml` must require JSON `"status": "online"` on `/health` and `/api/v1/health` (pinned to Tasks 3 and 6).
2. **Next.js static middleware intercepting `/health`:** `connection/server.py` `static_clean_urls_middleware` must bypass static export lookup for `/health` just like `/api` (pinned to Task 2).
3. **Shared `.env` overriding `RENDER_EXTERNAL_URL`:** If `RENDER_URL=https://rekov-6klc.onrender.com` is imported on `rekov-1yeg.onrender.com`, Render's `RENDER_EXTERNAL_URL` must win inside Render containers so each service reports/pings its own host (pinned to Task 3).
4. **Unsafe or malformed URL injection in env vars:** `RENDER_URL`, `RENDER_EXTERNAL_URL`, `REKOV_BACKUP_WAKE_URL`, `SUPABASE_URL` must reject `file://`, `javascript:`, or empty netloc values (pinned to Tasks 3 and 4).
5. **Double-appended bot welcome notice:** Repeated calls to `ensure_welcome_greeting_text` or `_telegram_main_menu_reply` must append the backup URL at most once (pinned to Task 4).

## Sources
- Render Free Web Services & Environment Variables docs (`RENDER_EXTERNAL_URL`, 15-min inbound idle timeout, 750h/mo, 512 MB RAM) — checked 2026-12-14 via `search_web`.
- GitHub Actions Scheduled Workflows docs (`*/5 * * * *`, default branch, 60-day pause) — checked 2026-12-14 via `search_web`.
- Live Render & Supabase checks (2026-12-14): `rekov-6klc.onrender.com`, `rekov-1yeg.onrender.com`, `tqokmuqqxypatwhmgzgx.supabase.co`.

## File Map
| File | Action | Responsibility |
|---|---|---|
| `rekov/test_flare_pheonix_riser.py` | Create | Automated regression & unit test suite for FLARE PHEONIX RISER |
| `rekov/requirements.txt` | Modify | Add `numpy>=1.26.0`, `pillow>=10.0.0`, `qrcode>=7.4.2` |
| `Dockerfile` | Modify | Copy `awake/` into production image |
| `rekov/app/routers/ai_voice.py` | Modify | Guard `numpy` import gracefully if missing |
| `rekov/app/services/ai_voice/stt_service.py` | Modify | Guard `numpy` import gracefully if missing |
| `rekov/app/services/document_scanner.py` | Modify | Guard `cv2` and `numpy` imports gracefully if missing |
| `connection/server.py` | Modify | Isolated per-router mounting, `/health` static bypass, root `/health`, `AwakeKeeper` lifespan |
| `rekov/main.py` | Modify | Mount root `/health` route alongside `/api/v1/health` |
| `rekov/app/routers/health.py` | Modify | Zero-DB `GET`/`HEAD` `/health` with release + live awake state |
| `awake/keeper.py` | Modify | URL validation, `RENDER_EXTERNAL_URL` Render precedence, interval clamp `30..840`, JSON `/health` validation, `backup_url` support |
| `awake/stats.py` | Modify | Expose `interval_s` / metadata in snapshot safely |
| `rekov/app/routers/awake.py` | Modify | Return `running`, `interval_s`, `render_url`, `backup_url`, and backup ping status |
| `rekov/rekovbot/brand_assets.py` | Modify | Add idempotent `append_backup_wake_notice(...)` and wire into `ensure_welcome_greeting_text` |
| `tgbot/handler.py` | Modify | Ensure Telegram welcome messages carry the 2-min backup wake notice |
| `rekov/app/services/whatsapp_manager/bot.py` | Modify | Ensure WhatsApp welcome/reset greetings carry the 2-min backup wake notice |
| `rekov/rekovbot/whatsapp/router.py` | Modify | Include backup wake notice on fallback welcome greeting |
| `rekoviu/src/app/awake/page.tsx` | Modify | Show `FLARE PHEONIX RISER (v21.8)` status, interval, and backup wake metadata |
| `.github/workflows/keep-awake.yml` | Create | 5-minute external `/health` & `/api/v1/health` probe workflow |

---

### Task 1: Guard Optional C/ML Imports & Fix Docker Packaging

**Files:**
- Modify: `rekov/requirements.txt:1-11`
- Modify: `Dockerfile:38-46`
- Modify: `rekov/app/routers/ai_voice.py:1-15,449-465`
- Modify: `rekov/app/services/ai_voice/stt_service.py:24-30,795-815,865-930,1155-1168`
- Modify: `rekov/app/services/document_scanner.py:18-45,103-116,194-256`
- Create/Test: `rekov/test_flare_pheonix_riser.py`

**Covers:** Design §1.2 (Docker packaging & graceful fallback when optional `cv2`/`numpy` are absent).

**Interfaces:**
- Produces: safe optional imports (`np = None`, `cv2 = None`) in `ai_voice.py`, `stt_service.py`, `document_scanner.py` so importing any router succeeds without `cv2` or `numpy`; Docker image copies `awake/`.

- [ ] **Step 1: Write the failing test**

Add `TestOptionalImportsAndPackaging` in `rekov/test_flare_pheonix_riser.py`:
```python
class TestOptionalImportsAndPackaging(unittest.TestCase):
    def test_routers_import_when_cv2_and_numpy_missing(self):
        saved = {m: sys.modules.get(m) for m in ("cv2", "numpy", "app.routers.ai_voice", "app.services.ai_voice.stt_service", "app.services.document_scanner")}
        try:
            sys.modules["cv2"] = None
            sys.modules["numpy"] = None
            for mod in ("app.routers.ai_voice", "app.services.ai_voice.stt_service", "app.services.document_scanner"):
                sys.modules.pop(mod, None)
            import importlib
            ai_voice_mod = importlib.import_module("app.routers.ai_voice")
            doc_mod = importlib.import_module("app.services.document_scanner")
            self.assertTrue(hasattr(ai_voice_mod, "router"))
            self.assertIsNone(doc_mod.cv2)
        finally:
            for m, v in saved.items():
                if v is None:
                    sys.modules.pop(m, None)
                else:
                    sys.modules[m] = v

    def test_dockerfile_copies_awake_and_requirements_has_runtime_deps(self):
        df = (ROOT_DIR / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("COPY awake/ ./awake/", df)
        reqs = (BACKEND_DIR / "requirements.txt").read_text(encoding="utf-8").lower()
        self.assertIn("numpy", reqs)
        self.assertIn("qrcode", reqs)
        self.assertIn("pillow", reqs)
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `python rekov/test_flare_pheonix_riser.py`
Expected: FAIL (`ModuleNotFoundError: import of numpy halted; None in sys.modules` and `AssertionError: 'COPY awake/ ./awake/' not found`).

- [ ] **Step 3: Implement guards and Docker/requirements updates**

- In `rekov/requirements.txt`: add `numpy>=1.26.0`, `pillow>=10.0.0`, `qrcode>=7.4.2`.
- In `Dockerfile:38-45`: add `COPY awake/ ./awake/`.
- In `rekov/app/routers/ai_voice.py`, `rekov/app/services/ai_voice/stt_service.py`, `rekov/app/services/document_scanner.py`: guard `import numpy as np` / `import cv2` with `try ... except ImportError: np = None` / `cv2 = None`, and add clean early `if np is None:` / `if cv2 is None or np is None:` guards inside functions that call them so no `AttributeError` occurs at call time.

- [ ] **Step 4: Run it and confirm it passes**

Run: `python rekov/test_flare_pheonix_riser.py`
Expected: PASS (`Ran 2 tests ... OK`).

- [ ] **Step 5: Commit**

```bash
git add Dockerfile rekov/requirements.txt rekov/app/routers/ai_voice.py rekov/app/services/ai_voice/stt_service.py rekov/app/services/document_scanner.py rekov/test_flare_pheonix_riser.py
git commit -m "fix: guard optional numpy/cv2 imports and copy awake package in Dockerfile"
```

---

### Task 2: Resilient Per-Router Mounting, Root `/health`, and `AwakeKeeper` Lifespan

**Files:**
- Modify: `rekov/app/routers/health.py:1-83`
- Modify: `connection/server.py:189-355`
- Modify: `rekov/main.py:155-184`
- Test: `rekov/test_flare_pheonix_riser.py`

**Covers:** Design §1.2, §1.3, Review Focus #2 (static middleware bypass), and `404`/`405` router isolation fix.

**Interfaces:**
- Consumes: `AwakeKeeper` and `get_stats` from `awake/`.
- Produces:
  - `health.health_check()` returning `status="online"`, `version="21.8.0"`, `release="FLARE PHEONIX RISER"`, `lan_ip`, `network_origin`, `awake` (`running`, `interval_s`, `uptime_seconds`, `total_packets`), `server_time`.
  - Root `GET /health` and `HEAD /health` on both `connection.server.app` and `rekov.main.app`, plus `/api/v1/health`.
  - `_mount_optional_router(...)` helper in `connection/server.py` so one failing router import never disables `/health`, `/api/v1/health`, `/api/v1/kiosk/*`, `/api/v1/awake/*`, or `/api/v1/bot/*`.

- [ ] **Step 1: Write the failing test**

Add `TestHealthAndUnifiedServer` in `rekov/test_flare_pheonix_riser.py`:
```python
class TestHealthAndUnifiedServer(unittest.TestCase):
    def test_root_and_api_health_get_head_and_departments_mounted(self):
        import connection.server as srv
        client = TestClient(srv.app)
        for path in ("/health", "/api/v1/health"):
            r_get = client.get(path)
            self.assertEqual(r_get.status_code, 200)
            body = r_get.json()
            self.assertEqual(body["status"], "online")
            self.assertEqual(body["release"], "FLARE PHEONIX RISER")
            self.assertIn("awake", body)
            self.assertTrue(body["network_origin"].startswith("http://"))
            r_head = client.head(path)
            self.assertEqual(r_head.status_code, 200)
        depts = client.get("/api/v1/kiosk/departments")
        self.assertEqual(depts.status_code, 200)
        self.assertGreaterEqual(len(depts.json()), 1)

    def test_connection_server_starts_awake_keeper_in_lifespan(self):
        import connection.server as srv
        self.assertIsNotNone(getattr(srv, "_awake_keeper", None))
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `python rekov/test_flare_pheonix_riser.py`
Expected: FAIL (`r_get.status_code` on `/health` is `404` or HTML instead of `200` JSON, `"release"` key missing, and `_awake_keeper` missing on `connection.server`).

- [ ] **Step 3: Implement `/health`, per-router mounting, and `AwakeKeeper` lifespan**

- In `rekov/app/routers/health.py`:
  - Support `GET` and `HEAD` on `/health` (`@router.api_route("/health", methods=["GET", "HEAD"])`).
  - Include `"version": "21.8.0"`, `"release": "FLARE PHEONIX RISER"`, `"awake"` snapshot (`running`, `interval_s`, `uptime_seconds`, `total_packets`), and `"server_time"` UTC ISO string while keeping `"status": "online"`, `"service": "rekov-backend"`, `"lan_ip"`, `"network_origin"`.
- In `connection/server.py`:
  - Import & mount each router independently (`health`, `kiosk`, `queue`, `ai`, `ai_voice`, `auth`, `doctor`, `receptionist`, `session_log`, `mobile_session`, `settings`, `sync`, `awake`, `rss`, `whatsapp`, `telegram`, `bot_hub`) via a shared helper so any single router import error logs a warning without aborting other routers.
  - Mount `health.router` both at root (`app.include_router(health.router, tags=["health"])`, excluding `/local-node` or only adding root `/health` alias? Mount `health.health_check` cleanly at `/health` for `GET`/`HEAD` via `app.add_api_route("/health", health.health_check, methods=["GET", "HEAD"], tags=["health"])` so `/local-node` remains strictly under `/api/v1/local-node`!).
  - In `static_clean_urls_middleware`: bypass `/api` AND `/health` (`if request.url.path.startswith("/api") or request.url.path.rstrip("/") == "/health": return await call_next(request)`).
  - Initialize `_awake_keeper = AwakeKeeper(verbose=True)` (with `try/except ImportError`), start it in `_lifespan`, and stop it on shutdown.
- In `rekov/main.py`: add `app.add_api_route("/health", health.health_check, methods=["GET", "HEAD"], tags=["Health"])` alongside `app.include_router(health.router, prefix=settings.API_V1_STR)`.

- [ ] **Step 4: Run it and confirm it passes**

Run: `python rekov/test_flare_pheonix_riser.py` and `python rekov/test_bug_fixes.py`
Expected: PASS on both suites (exit 0).

- [ ] **Step 5: Commit**

```bash
git add rekov/app/routers/health.py connection/server.py rekov/main.py rekov/test_flare_pheonix_riser.py
git commit -m "feat: mount root /health, isolate server routers, and start AwakeKeeper in unified server"
```

---

### Task 3: Harden `AwakeKeeper`, URL Validation, and `/api/v1/awake/*` Telemetry

**Files:**
- Modify: `awake/keeper.py:45-254`
- Modify: `awake/stats.py:20-118`
- Modify: `rekov/app/routers/awake.py:14-83`
- Test: `rekov/test_flare_pheonix_riser.py`

**Covers:** Design §1.4, Review Focus #1 (reject HTML 404), #3 (`RENDER_EXTERNAL_URL` precedence on Render), #4 (URL scheme validation & interval clamping).

**Interfaces:**
- Produces:
  - `_validate_http_url(raw: str) -> str` in `awake/keeper.py` (only `http`/`https` with non-empty `netloc`, else `""`).
  - `_resolve_render(cfg: dict) -> str` prioritizing `RENDER_EXTERNAL_URL` when `os.environ.get("RENDER")` is truthy, else `RENDER_URL` -> `RENDER_EXTERNAL_URL` -> `BACKEND_URL` -> `cfg` -> `https://rekov-6klc.onrender.com`.
  - `_resolve_backup_render(cfg: dict) -> str` returning validated `REKOV_BACKUP_WAKE_URL` (default `https://rekov-1yeg.onrender.com`).
  - `_ping_render(render_url: str) -> tuple[bool, int, str]` checking `/health` -> `/api/v1/health` -> `/` and verifying JSON `"status": "online"` on health paths (rejecting `404` or HTML).
  - `AwakeStats.set_runtime_meta(running: bool, interval_s: int, render_url: str, backup_url: str)` + `get_stats()` including `running`, `interval_s`, `render_url`, `backup_url`.

- [ ] **Step 1: Write the failing test**

Add `TestAwakeKeeperHardening` in `rekov/test_flare_pheonix_riser.py`:
```python
class TestAwakeKeeperHardening(unittest.TestCase):
    def test_render_external_url_precedence_and_url_validation(self):
        from awake.keeper import _resolve_render, _validate_http_url, _clamp_interval_s
        self.assertEqual(_validate_http_url("file:///etc/passwd"), "")
        self.assertEqual(_validate_http_url("javascript:alert(1)"), "")
        self.assertEqual(_validate_http_url("https://rekov-1yeg.onrender.com/"), "https://rekov-1yeg.onrender.com")
        self.assertEqual(_clamp_interval_s(10), 30)
        self.assertEqual(_clamp_interval_s(1200), 840)
        with patch.dict(os.environ, {"RENDER": "true", "RENDER_EXTERNAL_URL": "https://rekov-1yeg.onrender.com", "RENDER_URL": "https://rekov-6klc.onrender.com"}, clear=False):
            self.assertEqual(_resolve_render({}), "https://rekov-1yeg.onrender.com")

    def test_ping_render_rejects_html_404_and_accepts_json_online(self):
        from awake.keeper import _ping_render
        class _FakeResp:
            def __init__(self, status, body, ctype="application/json"):
                self.status = status
                self._body = body.encode("utf-8")
                self.headers = {"Content-Type": ctype}
            def read(self): return self._body
            def __enter__(self): return self
            def __exit__(self, *a): return False

        with patch("awake.keeper.urllib.request.urlopen", return_value=_FakeResp(200, "<html>404</html>", "text/html")):
            ok, _, msg = _ping_render("https://rekov-6klc.onrender.com")
            self.assertFalse(ok)
        with patch("awake.keeper.urllib.request.urlopen", return_value=_FakeResp(200, '{"status":"online"}', "application/json")):
            ok, _, msg = _ping_render("https://rekov-6klc.onrender.com")
            self.assertTrue(ok)
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `python rekov/test_flare_pheonix_riser.py`
Expected: FAIL (`ImportError: cannot import name '_validate_http_url'`).

- [ ] **Step 3: Implement `awake/keeper.py`, `awake/stats.py`, and `rekov/app/routers/awake.py`**

- Implement `_validate_http_url`, `_clamp_interval_s`, `_resolve_render`, `_resolve_backup_render`, and fail-closed `_ping_render` in `awake/keeper.py` (plus clamp `AWAKE_INTERVAL_S` and update runtime metadata in `AwakeStats`).
- Extend `AwakeStats` in `awake/stats.py` with `set_runtime_meta` and expose `running`, `interval_s`, `render_url`, `backup_url` in `snapshot()`.
- Update `rekov/app/routers/awake.py` `/stats`, `/ping`, `/health` to return live `running`, `interval_s`, `render_url`, `backup_url` and check backup URL on manual `/ping` when `check_backup=true` (optional query param, default `false` or quick check — let's support `backup` field in `/ping` safely without failing primary).

- [ ] **Step 4: Run it and confirm it passes**

Run: `python rekov/test_flare_pheonix_riser.py` and `python awake/cli.py --json`
Expected: PASS on tests; `awake/cli.py --json` outputs valid JSON with `render_url`, `backup_url`, `interval_s`.

- [ ] **Step 5: Commit**

```bash
git add awake/keeper.py awake/stats.py rekov/app/routers/awake.py rekov/test_flare_pheonix_riser.py
git commit -m "feat: harden AwakeKeeper URL validation, Render auto-detection, and /health verification"
```

---

### Task 4: Add 2-Minute Backup Wake-Up Notice to REKOV Bot Welcome Messages

**Files:**
- Modify: `rekov/rekovbot/brand_assets.py:125-145`
- Modify: `tgbot/handler.py:140-155,368-378`
- Modify: `rekov/app/services/whatsapp_manager/bot.py:220-233,300-316,352-358`
- Modify: `rekov/rekovbot/whatsapp/router.py:185-190,231-235`
- Test: `rekov/test_flare_pheonix_riser.py`

**Covers:** User requirement ("in rekov bot welcome msg add if i dont reply in 2 minutes clcik toawake me up https://rekov-1yeg.onrender.com thisurl , as bakcup ok") and Review Focus #5 (idempotency).

**Interfaces:**
- Produces: `append_backup_wake_notice(reply_text: str, lang: str = "en", backup_url: Optional[str] = None) -> str` in `rekov/rekovbot/brand_assets.py`.
- Consumes: called inside `ensure_welcome_greeting_text` and WhatsApp router fallback greetings.

- [ ] **Step 1: Write the failing test**

Add `TestBotWelcomeBackupNotice` in `rekov/test_flare_pheonix_riser.py`:
```python
class TestBotWelcomeBackupNotice(unittest.TestCase):
    def test_append_backup_wake_notice_en_hi_and_idempotent(self):
        from rekovbot.brand_assets import append_backup_wake_notice, ensure_welcome_greeting_text
        msg = ensure_welcome_greeting_text("Welcome to MediVERSE", lang="en")
        self.assertIn("If I don't reply in 2 minutes, click to awake me up: https://rekov-1yeg.onrender.com", msg)
        msg_twice = append_backup_wake_notice(msg, lang="en")
        self.assertEqual(msg_twice.count("https://rekov-1yeg.onrender.com"), 1)
        msg_hi = ensure_welcome_greeting_text("MediVERSE में आपका स्वागत है", lang="hi")
        self.assertIn("https://rekov-1yeg.onrender.com", msg_hi)
        self.assertIn("2 मिनट", msg_hi)

    def test_telegram_and_whatsapp_start_replies_contain_backup_url(self):
        from tgbot.handler import handle_telegram_update
        from app.services.whatsapp_manager.bot import reset_whatsapp_bot_session
        tg_res = handle_telegram_update({"update_id": 1, "message": {"message_id": 1, "chat": {"id": 555001}, "from": {"id": 555001, "first_name": "Test"}, "text": "/start"}}, send_reply=False)
        self.assertIn("https://rekov-1yeg.onrender.com", tg_res["reply"])
        wa_res = reset_whatsapp_bot_session("919999000011", lang="en")
        self.assertIn("https://rekov-1yeg.onrender.com", wa_res["reply"])
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `python rekov/test_flare_pheonix_riser.py`
Expected: FAIL (`ImportError: cannot import name 'append_backup_wake_notice'`).

- [ ] **Step 3: Implement shared `append_backup_wake_notice` and integrate across bot welcomes**

- In `rekov/rekovbot/brand_assets.py`: implement `get_backup_wake_url()` (reads `REKOV_BACKUP_WAKE_URL`, validates `https://` URL, falls back to `https://rekov-1yeg.onrender.com`) and `append_backup_wake_notice(reply_text, lang="en", backup_url=None)`, then invoke it inside `ensure_welcome_greeting_text` before returning.
- Verify `tgbot/handler.py` (`should_send_welcome_photo` / `/start` / `/register` / `/menu` / `hi`), `whatsapp_manager/bot.py`, and `rekovbot/whatsapp/router.py` fallback greetings pass through `ensure_welcome_greeting_text` or `append_backup_wake_notice`. Note: `tgbot/handler.py` line 426 passes `caption=reply_text` to `send_photo` — keep welcome caption well under Telegram's 1024-char photo caption limit!

- [ ] **Step 4: Run it and confirm it passes**

Run: `python rekov/test_flare_pheonix_riser.py`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add rekov/rekovbot/brand_assets.py tgbot/handler.py rekov/app/services/whatsapp_manager/bot.py rekov/rekovbot/whatsapp/router.py rekov/test_flare_pheonix_riser.py
git commit -m "feat: add 2-minute backup wake link to Telegram and WhatsApp welcome messages"
```

---

### Task 5: Update `/awake` UI (`FLARE PHEONIX RISER`) & Rebuild Frontend Static Export

**Files:**
- Modify: `rekoviu/src/app/awake/page.tsx:17-420`
- Build: `rekoviu/out` (gitignored static export verified locally)

**Covers:** Design §1.4 (UI shows live `running`, `interval_s`, `render_url`, `backup_url`, and `FLARE PHEONIX RISER (v21.8)`).

- [ ] **Step 1: Verify TypeScript/Next.js lint & build baseline**

Run: `npm --prefix rekoviu run lint` (or `npx tsc --noEmit` in `rekoviu/`).
Expected: exits 0 (baseline check).

- [ ] **Step 2: Update `rekoviu/src/app/awake/page.tsx`**

Extend `AwakeStats` TypeScript interface with optional `running?: boolean`, `interval_s?: number`, `render_url?: string`, `backup_url?: string`, display a live status badge + interval + primary/backup Render target readout + `/health` cron note, and update footer badge to `Awake System v21.8 · FLARE PHEONIX RISER`.

- [ ] **Step 3: Build `rekoviu` static export and run type/lint checks**

Run: `npm --prefix rekoviu exec tsc -- --noEmit; npm --prefix rekoviu run build`
Expected: Exit 0, `rekoviu/out/awake/index.html` generated cleanly with zero errors.

- [ ] **Step 4: Commit**

```bash
git add rekoviu/src/app/awake/page.tsx
git commit -m "feat: update /awake monitor UI for FLARE PHEONIX RISER (v21.8)"
```

---

### Task 6: Add External Keep-Awake Workflow, Real-Time End-to-End Tests, Push, and Publish Release

**Files:**
- Create: `.github/workflows/keep-awake.yml`
- Modify: `README.md` (optional release badge/version note if desired — wait: only touch what's needed; keep minimal!)
- Test: `rekov/test_flare_pheonix_riser.py` (workflow YAML syntax check) + Real-time local unified server HTTP smoke test + Real-time live Render & GitHub Actions checks.

**Covers:** Design §1.1, Acceptance Criteria 5 & 6, Review Focus #1.

- [ ] **Step 1: Write the failing test for `.github/workflows/keep-awake.yml`**

Add `TestKeepAwakeWorkflow` in `rekov/test_flare_pheonix_riser.py`:
```python
class TestKeepAwakeWorkflow(unittest.TestCase):
    def test_keep_awake_workflow_exists_and_probes_health(self):
        wf = ROOT_DIR / ".github" / "workflows" / "keep-awake.yml"
        self.assertTrue(wf.is_file(), "keep-awake.yml workflow missing")
        text = wf.read_text(encoding="utf-8")
        self.assertIn("cron: '*/5 * * * *'", text)
        self.assertIn("workflow_dispatch:", text)
        self.assertIn("/health", text)
        self.assertIn("/api/v1/health", text)
        self.assertIn("https://rekov-6klc.onrender.com", text)
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `python rekov/test_flare_pheonix_riser.py`
Expected: FAIL (`AssertionError: keep-awake.yml workflow missing`).

- [ ] **Step 3: Create `.github/workflows/keep-awake.yml`**

Configure `schedule` (`cron: '*/5 * * * *'`) + `workflow_dispatch`, read `vars.RENDER_WAKE_URLS` defaulting to `https://rekov-6klc.onrender.com`, probe `/health` and `/api/v1/health` with retries + HTTP `200` + JSON `"status": "online"` validation via `curl` + `python3`.

- [ ] **Step 4: Run full local automated + real-time server verification**

1. Run `python rekov/test_flare_pheonix_riser.py` and `python rekov/test_bug_fixes.py` — both must pass 100%.
2. Boot `python connection/server.py` on port `3099` (`PORT=3099`, `REKOV_AUTO_TUNNEL=0`, `REKOV_DISABLE_TUNNEL=1`) in a real subprocess, probe live HTTP:
   - `GET http://127.0.0.1:3099/health` & `HEAD /health` -> `200`, JSON `status="online"`, `awake.running=True`
   - `GET http://127.0.0.1:3099/api/v1/health` -> `200`, JSON `status="online"`
   - `GET http://127.0.0.1:3099/api/v1/kiosk/departments` -> `200`, 16 departments
   - `GET http://127.0.0.1:3099/api/v1/kiosk/doctors` -> `200`, 50 doctors
   - `GET http://127.0.0.1:3099/api/v1/awake/stats` -> `200`, `running=True`
   - `GET http://127.0.0.1:3099/api/v1/awake/ping` -> `200`
   - `GET http://127.0.0.1:3099/openapi.json` -> `200`, non-empty `paths`
   - Cleanly terminate test server process.

- [ ] **Step 5: Commit, code review, push to `origin/master`, verify live Render + GitHub Actions, and publish Release `v21.8`**

1. Run fresh `code-reviewer` subagent review (`godmode:code-review`) on branch diff before pushing.
2. Push clean commits (no dirty runtime CSVs, no secrets) to `origin/master`.
3. Trigger/verify `.github/workflows/keep-awake.yml` via `gh workflow run`, monitor Render live deploy on `https://rekov-6klc.onrender.com` (and check `https://rekov-1yeg.onrender.com`), verify live `/health`, `/api/v1/health`, `/api/v1/kiosk/departments`, `/api/v1/kiosk/doctors`, `/api/v1/awake/stats`, `/openapi.json`.
4. Tag `v21.8` (`FLARE PHEONIX RISER (v21.8)`) and create GitHub Release via `gh release create v21.8`.
