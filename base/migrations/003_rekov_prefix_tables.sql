-- ============================================================================
-- base/migrations/003_rekov_prefix_tables.sql
-- REKOV / MediVERSE — Dedicated `rekov_*` Supabase Table Namespace Migration
-- ============================================================================
-- Creates all 16 REKOV Postgres tables under `public.rekov_<tablename>`,
-- migrates existing rows idempotently (`ON CONFLICT DO NOTHING`) from any
-- legacy unprefixed REKOV tables, preserves sibling app tables (`lbjr_*`,
-- `zeus_*`) and Storage bucket `receipts`, configures RLS + grants, and
-- reloads PostgREST schema cache (`NOTIFY pgrst, 'reload schema'`).
-- Safe to run multiple times in Supabase SQL Editor.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. rekov_departments
CREATE TABLE IF NOT EXISTS public.rekov_departments (
    id                   TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    code                 TEXT NOT NULL UNIQUE,
    description          TEXT,
    active_doctors_count INTEGER DEFAULT 0,
    wait_time_minutes    INTEGER DEFAULT 5,
    created_at           TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 2. rekov_doctors
CREATE TABLE IF NOT EXISTS public.rekov_doctors (
    id                     TEXT PRIMARY KEY,
    name                   TEXT NOT NULL,
    department_id          TEXT REFERENCES public.rekov_departments(id) ON DELETE SET NULL,
    specialty              TEXT NOT NULL,
    room_number            TEXT NOT NULL,
    is_available           BOOLEAN DEFAULT TRUE,
    estimated_wait_minutes INTEGER DEFAULT 10,
    consultation_fee       NUMERIC DEFAULT 35.0,
    rating                 NUMERIC DEFAULT 4.9,
    experience_years       INTEGER DEFAULT 10,
    arrival_time           TEXT DEFAULT '08:00',
    pin                    TEXT DEFAULT '1234',
    shift_schedule         TEXT DEFAULT '08:00 AM - 04:00 PM',
    created_at             TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 3. rekov_combos
CREATE TABLE IF NOT EXISTS public.rekov_combos (
    id               TEXT PRIMARY KEY,
    title            TEXT,
    name             TEXT,
    description      TEXT,
    tests            JSONB,
    price            NUMERIC DEFAULT 0,
    original_price   NUMERIC DEFAULT 0,
    discount_percent NUMERIC DEFAULT 0,
    department_id    TEXT,
    is_active        BOOLEAN DEFAULT TRUE,
    created_at       TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    category         TEXT,
    included_tests   TEXT,
    priority_bump    INTEGER DEFAULT 0
);

-- 4. rekov_patients
CREATE TABLE IF NOT EXISTS public.rekov_patients (
    id              TEXT PRIMARY KEY DEFAULT (uuid_generate_v4())::text,
    national_id     TEXT,
    name            TEXT NOT NULL,
    phone           TEXT,
    age             INTEGER,
    gender          TEXT,
    blood_group     TEXT,
    medical_history TEXT,
    abha_id         TEXT,
    created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 5. rekov_schedules
CREATE TABLE IF NOT EXISTS public.rekov_schedules (
    id                 TEXT PRIMARY KEY DEFAULT (uuid_generate_v4())::text,
    doctor_id          TEXT REFERENCES public.rekov_doctors(id) ON DELETE SET NULL,
    department_id      TEXT REFERENCES public.rekov_departments(id) ON DELETE SET NULL,
    days_of_week       TEXT DEFAULT 'Mon,Tue,Wed,Thu,Fri,Sat',
    shift_start        TEXT DEFAULT '08:00 AM',
    shift_end          TEXT DEFAULT '04:00 PM',
    room_number        TEXT NOT NULL,
    max_daily_patients INTEGER DEFAULT 40,
    is_active          BOOLEAN DEFAULT TRUE,
    created_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 6. rekov_receptionists
CREATE TABLE IF NOT EXISTS public.rekov_receptionists (
    id         TEXT PRIMARY KEY,
    name       TEXT,
    username   TEXT,
    shift      TEXT,
    active     BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    pin        TEXT
);

-- 7. rekov_tickets
CREATE TABLE IF NOT EXISTS public.rekov_tickets (
    ticket_id       TEXT PRIMARY KEY,
    token_number    TEXT NOT NULL,
    department_id   TEXT REFERENCES public.rekov_departments(id) ON DELETE SET NULL,
    department_name TEXT,
    doctor_id       TEXT REFERENCES public.rekov_doctors(id) ON DELETE SET NULL,
    doctor_name     TEXT,
    room_number     TEXT,
    patient_name    TEXT NOT NULL,
    patient_phone   TEXT,
    status          TEXT DEFAULT 'WAITING',
    priority_level  INTEGER DEFAULT 1,
    triage_score    DOUBLE PRECISION DEFAULT 0.0,
    total_fee       NUMERIC DEFAULT 0.0,
    receipt_pdf_url TEXT,
    synced          BOOLEAN DEFAULT TRUE,
    expires_at      TIMESTAMP WITH TIME ZONE,
    created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    session_id      TEXT,
    patient_age     INTEGER,
    patient_gender  TEXT,
    attached_docs   JSONB,
    extra_notes     TEXT DEFAULT '',
    combos_selected JSONB,
    diagnosis       TEXT,
    prescription    TEXT,
    doctor_notes    TEXT,
    no_show_count   INTEGER DEFAULT 0,
    call_attempts   INTEGER DEFAULT 0,
    promotion_note  TEXT,
    receipt_version INTEGER DEFAULT 1,
    visit_verified  BOOLEAN DEFAULT FALSE
);

-- 8. rekov_receipts
CREATE TABLE IF NOT EXISTS public.rekov_receipts (
    ticket_id     TEXT PRIMARY KEY,
    token_number  TEXT,
    patient_name  TEXT,
    patient_phone TEXT,
    department    TEXT,
    doctor        TEXT,
    room          TEXT,
    total_fee     NUMERIC DEFAULT 0,
    priority      TEXT,
    triage_score  INTEGER DEFAULT 1,
    combos        TEXT,
    created_at    TEXT
);

-- 9. rekov_upgraded_receipts
CREATE TABLE IF NOT EXISTS public.rekov_upgraded_receipts (
    ticket_id          TEXT PRIMARY KEY,
    visit_verified     BOOLEAN DEFAULT FALSE,
    verified_at        TEXT,
    verified_by        TEXT,
    verified_doctor_id TEXT,
    receipt_version    INTEGER DEFAULT 2,
    diagnosis          TEXT,
    prescription       TEXT,
    doctor_notes       TEXT,
    extra_items_json   JSONB,
    base_fee           NUMERIC DEFAULT 0,
    total_fee          NUMERIC DEFAULT 0,
    upgraded_at        TEXT
);

-- 10. rekov_document_scans
CREATE TABLE IF NOT EXISTS public.rekov_document_scans (
    cache_key      TEXT PRIMARY KEY,
    session_id     TEXT,
    filename       TEXT,
    scan_meta_json JSONB,
    created_at     TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 11. rekov_ai_sessions
CREATE TABLE IF NOT EXISTS public.rekov_ai_sessions (
    session_id     TEXT PRIMARY KEY,
    channel        TEXT DEFAULT 'web',
    lang           TEXT DEFAULT 'en',
    intake_stage   TEXT DEFAULT '',
    patient_name   TEXT DEFAULT '',
    patient_phone  TEXT DEFAULT '',
    patient_age    INTEGER,
    patient_gender TEXT DEFAULT '',
    department_id  TEXT DEFAULT '',
    doctor_id      TEXT DEFAULT '',
    ticket_id      TEXT DEFAULT '',
    token_number   TEXT DEFAULT '',
    state          JSONB,
    created_at     TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- 12. rekov_bot_sessions
CREATE TABLE IF NOT EXISTS public.rekov_bot_sessions (
    session_id    TEXT PRIMARY KEY,
    platform      TEXT NOT NULL,
    chat_id       TEXT NOT NULL,
    reg_id        TEXT DEFAULT '',
    patient_name  TEXT DEFAULT '',
    patient_phone TEXT DEFAULT '',
    stage         TEXT DEFAULT '',
    ticket_id     TEXT DEFAULT '',
    token_number  TEXT DEFAULT '',
    reg_number    TEXT DEFAULT '',
    pdf_sent      BOOLEAN DEFAULT FALSE,
    state         JSONB,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- 13. rekov_mobile_sessions
CREATE TABLE IF NOT EXISTS public.rekov_mobile_sessions (
    session_id      TEXT PRIMARY KEY,
    status          TEXT NOT NULL DEFAULT 'PENDING',
    patient_name    TEXT,
    patient_phone   TEXT,
    patient_dob     TEXT,
    department_id   TEXT,
    chief_complaint TEXT,
    documents       JSONB,
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    expires_at      TIMESTAMP WITH TIME ZONE,
    updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- 14. rekov_whatsapp_sessions
CREATE TABLE IF NOT EXISTS public.rekov_whatsapp_sessions (
    id           BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    phone_number TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',
    created_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- 15. rekov_session_events
CREATE TABLE IF NOT EXISTS public.rekov_session_events (
    id         BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    ts         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    session_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    page       TEXT DEFAULT '',
    element    TEXT DEFAULT '',
    value      TEXT DEFAULT '',
    extra      TEXT DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- 16. rekov_ritmohis
CREATE TABLE IF NOT EXISTS public.rekov_ritmohis (
    session_id TEXT PRIMARY KEY,
    mode       TEXT,
    model      TEXT,
    started_at TIMESTAMP WITH TIME ZONE,
    ended_at   TIMESTAMP WITH TIME ZONE,
    outcome    TEXT,
    turn_count INTEGER DEFAULT 0,
    messages   JSONB DEFAULT '[]'::JSONB,
    actions    JSONB DEFAULT '[]'::JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- ============================================================================
-- Helpful performance indexes
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_rekov_tickets_created_at    ON public.rekov_tickets (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rekov_tickets_status        ON public.rekov_tickets (status);
CREATE INDEX IF NOT EXISTS idx_rekov_tickets_phone         ON public.rekov_tickets (patient_phone);
CREATE INDEX IF NOT EXISTS idx_rekov_doctors_dept          ON public.rekov_doctors (department_id);
CREATE INDEX IF NOT EXISTS idx_rekov_schedules_doctor      ON public.rekov_schedules (doctor_id);
CREATE INDEX IF NOT EXISTS idx_rekov_session_events_sid_ts ON public.rekov_session_events (session_id, ts);

-- ============================================================================
-- Idempotent Backfill from Legacy Unprefixed Tables (if present)
-- ============================================================================
DO $$
BEGIN
    IF to_regclass('public.departments') IS NOT NULL THEN
        INSERT INTO public.rekov_departments (id, name, code, description, active_doctors_count, wait_time_minutes, created_at)
        SELECT id, name, code, description, active_doctors_count, wait_time_minutes, created_at
        FROM public.departments
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.doctors') IS NOT NULL THEN
        INSERT INTO public.rekov_doctors (
            id, name, department_id, specialty, room_number, is_available,
            estimated_wait_minutes, consultation_fee, rating, experience_years,
            arrival_time, pin, shift_schedule, created_at
        )
        SELECT
            d.id, d.name,
            CASE WHEN d.department_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.rekov_departments dep WHERE dep.id = d.department_id)
                 THEN d.department_id ELSE NULL END,
            d.specialty, d.room_number, d.is_available,
            d.estimated_wait_minutes, d.consultation_fee, d.rating, d.experience_years,
            d.arrival_time, d.pin, d.shift_schedule, d.created_at
        FROM public.doctors d
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.combos') IS NOT NULL THEN
        INSERT INTO public.rekov_combos (
            id, title, name, description, tests, price, original_price,
            discount_percent, department_id, is_active, created_at,
            category, included_tests, priority_bump
        )
        SELECT
            id, title, name, description, tests, price, original_price,
            discount_percent, department_id, is_active, created_at,
            category, included_tests, priority_bump
        FROM public.combos
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.patients') IS NOT NULL THEN
        INSERT INTO public.rekov_patients (
            id, national_id, name, phone, age, gender, blood_group, medical_history, abha_id, created_at
        )
        SELECT id, national_id, name, phone, age, gender, blood_group, medical_history, abha_id, created_at
        FROM public.patients
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.schedules') IS NOT NULL THEN
        INSERT INTO public.rekov_schedules (
            id, doctor_id, department_id, days_of_week, shift_start, shift_end,
            room_number, max_daily_patients, is_active, created_at
        )
        SELECT
            s.id,
            CASE WHEN s.doctor_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.rekov_doctors doc WHERE doc.id = s.doctor_id)
                 THEN s.doctor_id ELSE NULL END,
            CASE WHEN s.department_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.rekov_departments dep WHERE dep.id = s.department_id)
                 THEN s.department_id ELSE NULL END,
            s.days_of_week, s.shift_start, s.shift_end,
            s.room_number, s.max_daily_patients, s.is_active, s.created_at
        FROM public.schedules s
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.receptionists') IS NOT NULL THEN
        INSERT INTO public.rekov_receptionists (id, name, username, shift, active, created_at, pin)
        SELECT id, name, username, shift, active, created_at, pin
        FROM public.receptionists
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.tickets') IS NOT NULL THEN
        INSERT INTO public.rekov_tickets (
            ticket_id, token_number, department_id, department_name, doctor_id, doctor_name,
            room_number, patient_name, patient_phone, status, priority_level, triage_score,
            total_fee, receipt_pdf_url, synced, expires_at, created_at, session_id,
            patient_age, patient_gender, attached_docs, extra_notes, combos_selected,
            diagnosis, prescription, doctor_notes, no_show_count, call_attempts,
            promotion_note, receipt_version, visit_verified
        )
        SELECT
            t.ticket_id, t.token_number,
            CASE WHEN t.department_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.rekov_departments dep WHERE dep.id = t.department_id)
                 THEN t.department_id ELSE NULL END,
            t.department_name,
            CASE WHEN t.doctor_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.rekov_doctors doc WHERE doc.id = t.doctor_id)
                 THEN t.doctor_id ELSE NULL END,
            t.doctor_name,
            t.room_number, t.patient_name, t.patient_phone, t.status, t.priority_level, t.triage_score,
            t.total_fee, t.receipt_pdf_url, t.synced, t.expires_at, t.created_at, t.session_id,
            t.patient_age, t.patient_gender, t.attached_docs, t.extra_notes, t.combos_selected,
            t.diagnosis, t.prescription, t.doctor_notes, t.no_show_count, t.call_attempts,
            t.promotion_note, t.receipt_version, t.visit_verified
        FROM public.tickets t
        ON CONFLICT (ticket_id) DO NOTHING;
    END IF;

    IF to_regclass('public.receipts') IS NOT NULL THEN
        INSERT INTO public.rekov_receipts (
            ticket_id, token_number, patient_name, patient_phone, department, doctor,
            room, total_fee, priority, triage_score, combos, created_at
        )
        SELECT
            ticket_id, token_number, patient_name, patient_phone, department, doctor,
            room, total_fee, priority, triage_score, combos, created_at
        FROM public.receipts
        ON CONFLICT (ticket_id) DO NOTHING;
    END IF;

    IF to_regclass('public.upgraded_receipts') IS NOT NULL THEN
        INSERT INTO public.rekov_upgraded_receipts (
            ticket_id, visit_verified, verified_at, verified_by, verified_doctor_id,
            receipt_version, diagnosis, prescription, doctor_notes, extra_items_json,
            base_fee, total_fee, upgraded_at
        )
        SELECT
            ticket_id, visit_verified, verified_at, verified_by, verified_doctor_id,
            receipt_version, diagnosis, prescription, doctor_notes, extra_items_json,
            base_fee, total_fee, upgraded_at
        FROM public.upgraded_receipts
        ON CONFLICT (ticket_id) DO NOTHING;
    END IF;

    IF to_regclass('public.document_scans') IS NOT NULL THEN
        INSERT INTO public.rekov_document_scans (cache_key, session_id, filename, scan_meta_json, created_at)
        SELECT cache_key, session_id, filename, scan_meta_json, created_at
        FROM public.document_scans
        ON CONFLICT (cache_key) DO NOTHING;
    END IF;

    IF to_regclass('public.ai_sessions') IS NOT NULL THEN
        INSERT INTO public.rekov_ai_sessions (
            session_id, channel, lang, intake_stage, patient_name, patient_phone,
            patient_age, patient_gender, department_id, doctor_id, ticket_id,
            token_number, state, created_at, updated_at
        )
        SELECT
            session_id, channel, lang, intake_stage, patient_name, patient_phone,
            patient_age, patient_gender, department_id, doctor_id, ticket_id,
            token_number, state, created_at, updated_at
        FROM public.ai_sessions
        ON CONFLICT (session_id) DO NOTHING;
    END IF;

    IF to_regclass('public.bot_sessions') IS NOT NULL THEN
        INSERT INTO public.rekov_bot_sessions (
            session_id, platform, chat_id, reg_id, patient_name, patient_phone,
            stage, ticket_id, token_number, reg_number, pdf_sent, state,
            created_at, updated_at
        )
        SELECT
            session_id, platform, chat_id, reg_id, patient_name, patient_phone,
            stage, ticket_id, token_number, reg_number, pdf_sent, state,
            created_at, updated_at
        FROM public.bot_sessions
        ON CONFLICT (session_id) DO NOTHING;
    END IF;

    IF to_regclass('public.mobile_sessions') IS NOT NULL THEN
        INSERT INTO public.rekov_mobile_sessions (
            session_id, status, patient_name, patient_phone, patient_dob,
            department_id, chief_complaint, documents, created_at, expires_at, updated_at
        )
        SELECT
            session_id, status, patient_name, patient_phone, patient_dob,
            department_id, chief_complaint, documents, created_at, expires_at, updated_at
        FROM public.mobile_sessions
        ON CONFLICT (session_id) DO NOTHING;
    END IF;

    IF to_regclass('public.whatsapp_sessions') IS NOT NULL THEN
        INSERT INTO public.rekov_whatsapp_sessions (id, phone_number, status, created_at)
        OVERRIDING SYSTEM VALUE
        SELECT id, phone_number, status, created_at
        FROM public.whatsapp_sessions
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.session_events') IS NOT NULL THEN
        INSERT INTO public.rekov_session_events (id, ts, session_id, event_type, page, element, value, extra, created_at)
        OVERRIDING SYSTEM VALUE
        SELECT id, ts, session_id, event_type, page, element, value, extra, created_at
        FROM public.session_events
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.ritmohis') IS NOT NULL THEN
        INSERT INTO public.rekov_ritmohis (
            session_id, mode, model, started_at, ended_at, outcome,
            turn_count, messages, actions, created_at
        )
        SELECT
            session_id, mode, model, started_at, ended_at, outcome,
            turn_count, messages, actions, created_at
        FROM public.ritmohis
        ON CONFLICT (session_id) DO NOTHING;
    END IF;
END $$;

-- Sync identity sequences after explicit ID backfill
SELECT setval(
    pg_get_serial_sequence('public.rekov_whatsapp_sessions', 'id'),
    COALESCE((SELECT MAX(id) FROM public.rekov_whatsapp_sessions), 0) + 1,
    false
);
SELECT setval(
    pg_get_serial_sequence('public.rekov_session_events', 'id'),
    COALESCE((SELECT MAX(id) FROM public.rekov_session_events), 0) + 1,
    false
);

-- ============================================================================
-- Enable Row Level Security + Public/Service Access Policies (Idempotent)
-- ============================================================================
DO $$
DECLARE
    tbl TEXT;
    pol TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'rekov_departments',
        'rekov_doctors',
        'rekov_combos',
        'rekov_patients',
        'rekov_schedules',
        'rekov_receptionists',
        'rekov_tickets',
        'rekov_receipts',
        'rekov_upgraded_receipts',
        'rekov_document_scans',
        'rekov_ai_sessions',
        'rekov_bot_sessions',
        'rekov_mobile_sessions',
        'rekov_whatsapp_sessions',
        'rekov_session_events',
        'rekov_ritmohis'
    ]
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
        pol := 'Public Access ' || tbl;
        IF NOT EXISTS (
            SELECT 1 FROM pg_policies
            WHERE schemaname = 'public' AND tablename = tbl AND policyname = pol
        ) THEN
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR ALL USING (true) WITH CHECK (true)',
                pol,
                tbl
            );
        END IF;
        EXECUTE format('GRANT ALL ON TABLE public.%I TO anon, authenticated, service_role', tbl);
    END LOOP;
END $$;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

-- 17. rekov_keys — Cloud Secrets Vault for ALL non-Supabase API Keys & Bot Tokens
-- Note: Restricted strictly to `service_role` (revoked from `anon`/`authenticated`)
-- so Render Secrets only need Supabase credentials while API keys stay private.
CREATE TABLE IF NOT EXISTS public.rekov_keys (
    key_name    TEXT PRIMARY KEY,
    key_value   TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT 'general',
    is_secret   BOOLEAN NOT NULL DEFAULT TRUE,
    description TEXT NOT NULL DEFAULT '',
    updated_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rekov_keys_category ON public.rekov_keys (category);

ALTER TABLE public.rekov_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rekov_keys FROM anon, authenticated;
GRANT ALL ON TABLE public.rekov_keys TO service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'rekov_keys' AND policyname = 'Service Role Access rekov_keys'
    ) THEN
        CREATE POLICY "Service Role Access rekov_keys"
            ON public.rekov_keys
            FOR ALL
            TO service_role
            USING (true)
            WITH CHECK (true);
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
