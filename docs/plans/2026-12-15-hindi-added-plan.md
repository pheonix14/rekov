# Release v21.9 Implementation Plan — HINDI ADDED

## Task 1: Supabase `rekov_*` Prefix + Idempotent SQL Migration (`test-first`)
- Write `base/migrations/003_rekov_prefix_tables.sql` matching exact live `/rest/v1/` OpenAPI column definitions for all 16 REKOV tables (`rekov_ai_sessions` .. `rekov_whatsapp_sessions`), row copy (`INSERT ... SELECT ... ON CONFLICT DO NOTHING`), PK/indexes, RLS policies, grants, serial sequence sync, and `NOTIFY pgrst, 'reload schema'`.
- Update `rekov/app/services/storage_service.py` with `REKOV_SUPABASE_TABLES`, `rekov_table_name()`, cached OpenAPI probe `get_available_supabase_tables()`, `resolve_supabase_table()`, `invalidate_supabase_table_cache()`, and `sb_table(client, name)`.
- Replace every Supabase `.table(...)` and `/rest/v1/<name>` reference in:
  - `rekov/app/services/sync_service.py`
  - `rekov/app/services/session_sync.py`
  - `rekov/app/services/csv_backup_service.py`
  - `rekov/app/services/queue_service.py`
  - `rekov/app/routers/session_log.py`
  - `rekov/app/services/backupverifier/verifier.py`
  - `rekov/app/core/config.py` (diagnose/include `SUPABASE_SERVICE_KEY` safely without breaking existing priority)
  - `awake/keeper.py` (probe `rekov_departments` with safe legacy fallback if 404 before SQL migration)
- Write/run `rekov/test_hindi_added.py` (testing prefix mapping, fallback behavior before/after OpenAPI schema change, SQL migration completeness across all 16 tables, and `storage_service` cache invalidation).

## Task 2: AI Chat Panel Push-Left Reflow, Mobile Compact Mode & Shadows/Animations
- Update `rekoviu/src/app/layout.tsx` to wrap `{children}` in `<div className="rekov-page-shell">`.
- Update `rekoviu/src/components/voice-overlay/VoiceAIOverlay.tsx` and `rekoviu/src/components/receptionist/ReceptionistMiniQwenChat.tsx` to synchronize `body.ai-chat-open`.
- Update `rekoviu/src/app/globals.css` with `--ai-drawer-reserve`, `aiPanelReveal` keyframes, elevated drawer shadows, `.rekov-page-shell` / `.MediVERSE-nav` push-left transitions, and mobile-compact single-column overrides under `body.ai-chat-open`.
- Update `rekoviu/src/components/voice-overlay/VoiceAIChatModal.tsx` modal shadow/animation styling and width clamp.

## Task 3: Full Website Hindi Translation Activated Everywhere Hindi Is Clicked
- Update `rekoviu/src/contexts/LanguageContext.tsx` to translate `input[placeholder], textarea[placeholder], [title]` cleanly, listen for `mediverse-request-lang`, and sync Speech Language (`mediverse-sync-speech-lang`) without feedback loops.
- Update `rekoviu/src/contexts/VoiceCallContext.tsx` and `rekoviu/src/components/voice-overlay/VoiceAIChatModal.tsx` so clicking `हिंदी (Hindi)`, clicking `HI` circular pill, typing Hindi selection, or `SET_LANGUAGE` activates full-website `HI` (and `EN-IN` restores `EN`), while listening for `mediverse-sync-speech-lang`.
- Update `rekoviu/src/data/i18n.ts` with complete curated Hindi translations and dynamic pattern translators across all 25+ routes and components (including longer descriptions/banners above 140 chars).

## Task 4: Verification, Review, Merge & Release `v21.9` ("HINDI ADDED")
- Run backend tests (`test_hindi_added.py`, `test_flare_pheonix_riser.py`, `test_bug_fixes.py`), frontend `tsc --noEmit`, `npm run build`, and headless UI verification on the pushed-left layout + Hindi translation toggle.
- Perform independent branch review, merge `--no-ff` into `main`, verify cleanly on `main`, remove worktree, push `HEAD:master`, tag `v21.9`, publish GitHub Release `HINDI ADDED (v21.9)`, verify Render deployments and Keep-Awake workflow, and present SQL migration instructions to the user.
