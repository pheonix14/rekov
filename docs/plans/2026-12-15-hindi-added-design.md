# Release v21.9 Design — HINDI ADDED + AI Panel Push-Left + Supabase `rekov_` Prefix

## Summary
Three integrated upgrades shipped together in **HINDI ADDED (v21.9)**:
1. **Supabase `rekov_<tablename>` Namespace Migration & Dual-Safe Runtime Resolution**:
   - Prefix all 16 REKOV Postgres tables with `rekov_` (`rekov_ai_sessions`, `rekov_bot_sessions`, `rekov_combos`, `rekov_departments`, `rekov_doctors`, `rekov_document_scans`, `rekov_mobile_sessions`, `rekov_patients`, `rekov_receipts`, `rekov_receptionists`, `rekov_ritmohis`, `rekov_schedules`, `rekov_session_events`, `rekov_tickets`, `rekov_upgraded_receipts`, `rekov_whatsapp_sessions`).
   - Keep sibling project tables (`lbjr_*`, `zeus_*`) and the `receipts` public storage bucket untouched.
   - Provide an idempotent migration `base/migrations/003_rekov_prefix_tables.sql` matching the exact live Supabase schema, copying existing rows without overwriting, recreating indexes/RLS policies/grants/sequences, and reloading PostgREST schema cache (`NOTIFY pgrst, 'reload schema'`).
   - Add centralized `REKOV_TABLE_PREFIX = "rekov_"`, `rekov_table_name()`, `resolve_supabase_table()`, and `sb_table()` helpers in `rekov/app/services/storage_service.py` so every backend module and `awake/keeper.py` targets `rekov_<name>` automatically (while temporarily falling back to `<name>` only if OpenAPI shows `rekov_<name>` has not been created yet via SQL Editor).

2. **AI Chat Panel Push-Left Layout, Mobile-Compact Focus, Shadows & Animations**:
   - Wrap app page content in `.rekov-page-shell` in `rekoviu/src/app/layout.tsx`.
   - Toggle `body.ai-chat-open` whenever the floating Voice AI overlay (`VoiceAIOverlay.tsx`) or Receptionist Mini Qwen chat (`ReceptionistMiniQwenChat.tsx`) is expanded, cleaning up on close/unmount.
   - On desktop/tablet viewports (`>= 769px`), smoothly compress and shift `.rekov-page-shell` and `.MediVERSE-nav` to the left (`calc(100vw - var(--ai-drawer-reserve))`) using `cubic-bezier(0.16, 1, 0.3, 1)` transitions, reflow multi-column containers (`.home-three-col`, `.receipt-page-grid`, `.ticket-modal-grid`, inline responsive grids) into compact mobile-style single-column stacked views, and unlock vertical scroll in `.home-viewport` so zero buttons or cards sit behind the AI overlay.
   - Elevate the right-side AI drawer (`VoiceAIChatModal` & `ReceptionistMiniQwenChat`) with `@keyframes aiPanelReveal` animated slide+scale entry and multi-layer ambient/drop shadows.

3. **Full-Website Hindi Translation Activated Everywhere Hindi Is Clicked**:
   - Unify all Hindi activation paths (`Home` language selector `हिन्दी (Hindi)`, Navbar Settings selector, Voice Chat `हिंदी (Hindi)` quick reply or typed `"hindi"`, backend `SET_LANGUAGE`, and bottom circular `HI` pill) via `LanguageContext` <-> `VoiceCallContext` window sync events (`mediverse-request-lang` / `mediverse-sync-speech-lang`).
   - Remove the 140-character cap in `translateUiPhrase()`, expand `SITE_PHRASES` & `CORE_TRANSLATIONS` with complete Hindi coverage across all routes/components/voice modals/receipt/kiosk/staff/awake views, add dynamic badge/pattern matchers (timers, doctor rows, file counts, version tags), and ensure `placeholder`/`title` attributes on `<textarea>` and `<input>` translate cleanly and restore cleanly back to English (`EN`).
