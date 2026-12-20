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
-- Idempotent Dynamic Backfill from Legacy Unprefixed Tables (if present)
-- Uses information_schema.columns intersection + safe type casts so older schemas
-- (e.g. missing columns, arrays, or TEXT priority_level/JSON) migrate cleanly.
-- ============================================================================
CREATE OR REPLACE FUNCTION pg_temp.rekov_safe_jsonb(raw_txt TEXT)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    trimmed TEXT;
BEGIN
    IF raw_txt IS NULL THEN
        RETURN NULL;
    END IF;
    trimmed := BTRIM(raw_txt);
    IF trimmed = '' THEN
        RETURN NULL;
    END IF;
    RETURN trimmed::JSONB;
EXCEPTION WHEN OTHERS THEN
    RETURN to_jsonb(trimmed);
END $$;

DO $$
DECLARE
    spec RECORD;
    col RECORD;
    col_names TEXT[];
    insert_cols TEXT[];
    select_exprs TEXT[];
    expr TEXT;
    has_always_identity BOOLEAN;
    override_clause TEXT;
    sql_stmt TEXT;
BEGIN
    FOR spec IN
        SELECT * FROM (VALUES
            ('departments',       'rekov_departments',       'id'),
            ('doctors',           'rekov_doctors',           'id'),
            ('combos',            'rekov_combos',            'id'),
            ('patients',          'rekov_patients',          'id'),
            ('schedules',         'rekov_schedules',         'id'),
            ('receptionists',     'rekov_receptionists',     'id'),
            ('tickets',           'rekov_tickets',           'ticket_id'),
            ('receipts',          'rekov_receipts',          'ticket_id'),
            ('upgraded_receipts', 'rekov_upgraded_receipts', 'ticket_id'),
            ('document_scans',    'rekov_document_scans',    'cache_key'),
            ('ai_sessions',       'rekov_ai_sessions',       'session_id'),
            ('bot_sessions',      'rekov_bot_sessions',      'session_id'),
            ('mobile_sessions',   'rekov_mobile_sessions',   'session_id'),
            ('whatsapp_sessions', 'rekov_whatsapp_sessions', 'id'),
            ('session_events',    'rekov_session_events',    'id'),
            ('ritmohis',          'rekov_ritmohis',          'session_id')
        ) AS t(src_tbl, dst_tbl, pk_col)
    LOOP
        IF to_regclass(format('public.%I', spec.src_tbl)) IS NULL THEN
            CONTINUE;
        END IF;

        col_names := ARRAY[]::TEXT[];
        insert_cols := ARRAY[]::TEXT[];
        select_exprs := ARRAY[]::TEXT[];

        FOR col IN
            SELECT
                dst.column_name,
                dst.udt_name AS dst_udt,
                src.udt_name AS src_udt
            FROM information_schema.columns dst
            JOIN information_schema.columns src
              ON src.table_schema = 'public'
             AND src.table_name = spec.src_tbl
             AND src.column_name = dst.column_name
            WHERE dst.table_schema = 'public'
              AND dst.table_name = spec.dst_tbl
            ORDER BY dst.ordinal_position
        LOOP
            col_names := array_append(col_names, col.column_name);
            insert_cols := array_append(insert_cols, format('%I', col.column_name));

            IF spec.dst_tbl IN ('rekov_doctors', 'rekov_schedules', 'rekov_tickets')
               AND col.column_name = 'department_id' THEN
                expr := 'CASE WHEN s.department_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.rekov_departments dep WHERE dep.id = s.department_id::TEXT) THEN s.department_id::TEXT ELSE NULL END';
            ELSIF spec.dst_tbl IN ('rekov_schedules', 'rekov_tickets')
               AND col.column_name = 'doctor_id' THEN
                expr := 'CASE WHEN s.doctor_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.rekov_doctors doc WHERE doc.id = s.doctor_id::TEXT) THEN s.doctor_id::TEXT ELSE NULL END';
            ELSIF spec.dst_tbl = 'rekov_tickets'
               AND col.column_name = 'priority_level'
               AND col.dst_udt IN ('int2', 'int4', 'int8')
               AND col.src_udt NOT IN ('int2', 'int4', 'int8') THEN
                expr := 'CASE WHEN s.priority_level IS NULL THEN 1 WHEN BTRIM(s.priority_level::TEXT) ~ ''^-?[0-9]+$'' THEN BTRIM(s.priority_level::TEXT)::INTEGER WHEN UPPER(BTRIM(s.priority_level::TEXT)) IN (''EMERGENCY'', ''CRITICAL'') THEN 4 WHEN UPPER(BTRIM(s.priority_level::TEXT)) IN (''HIGH'', ''URGENT'') THEN 3 WHEN UPPER(BTRIM(s.priority_level::TEXT)) = ''MEDIUM'' THEN 2 ELSE 1 END';
            ELSIF col.dst_udt = 'jsonb' AND col.src_udt <> 'jsonb' THEN
                IF col.src_udt = 'json' THEN
                    expr := format('s.%I::JSONB', col.column_name);
                ELSIF LEFT(col.src_udt, 1) = '_' THEN
                    expr := format('to_jsonb(s.%I)', col.column_name);
                ELSE
                    expr := format('pg_temp.rekov_safe_jsonb(s.%I::TEXT)', col.column_name);
                END IF;
            ELSIF col.dst_udt = 'bool' AND col.src_udt <> 'bool' THEN
                expr := format('LOWER(BTRIM(COALESCE(s.%I::TEXT, ''false''))) IN (''true'', ''t'', ''1'', ''yes'', ''on'')', col.column_name);
            ELSIF col.dst_udt IN ('int2', 'int4', 'int8') AND col.src_udt NOT IN ('int2', 'int4', 'int8') THEN
                expr := format('CASE WHEN BTRIM(s.%I::TEXT) ~ ''^-?[0-9]+$'' THEN BTRIM(s.%I::TEXT)::INTEGER ELSE NULL END', col.column_name, col.column_name);
            ELSIF col.dst_udt IN ('float4', 'float8', 'numeric') AND col.src_udt NOT IN ('int2', 'int4', 'int8', 'float4', 'float8', 'numeric') THEN
                expr := format('CASE WHEN BTRIM(s.%I::TEXT) ~ ''^-?[0-9]+(\.[0-9]+)?$'' THEN BTRIM(s.%I::TEXT)::DOUBLE PRECISION ELSE NULL END', col.column_name, col.column_name);
            ELSIF col.dst_udt = 'timestamptz' AND col.src_udt NOT IN ('timestamptz', 'timestamp') THEN
                expr := format('NULLIF(BTRIM(s.%I::TEXT), '''')::TIMESTAMP WITH TIME ZONE', col.column_name);
            ELSIF col.dst_udt <> col.src_udt AND col.dst_udt IN ('text', 'varchar') THEN
                expr := format('s.%I::TEXT', col.column_name);
            ELSE
                expr := format('s.%I', col.column_name);
            END IF;

            select_exprs := array_append(select_exprs, expr);
        END LOOP;

        IF NOT (spec.pk_col = ANY(col_names)) THEN
            CONTINUE;
        END IF;

        SELECT EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = spec.dst_tbl
              AND is_identity = 'YES'
              AND identity_generation = 'ALWAYS'
        ) INTO has_always_identity;

        override_clause := CASE WHEN has_always_identity THEN ' OVERRIDING SYSTEM VALUE' ELSE '' END;

        sql_stmt := format(
            'INSERT INTO public.%I (%s)%s SELECT %s FROM public.%I s ON CONFLICT (%I) DO NOTHING',
            spec.dst_tbl,
            array_to_string(insert_cols, ', '),
            override_clause,
            array_to_string(select_exprs, ', '),
            spec.src_tbl,
            spec.pk_col
        );
        EXECUTE sql_stmt;
    END LOOP;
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
