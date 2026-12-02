-- ====================================================================
-- MediVERSE / REKOV Supabase Schema, Storage Buckets & RLS Policies
-- Idempotent setup script — safe to paste & run in Supabase SQL Editor
-- ====================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. DEPARTMENTS TABLE
CREATE TABLE IF NOT EXISTS public.departments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    description TEXT,
    active_doctors_count INT DEFAULT 0,
    wait_time_minutes INT DEFAULT 5,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 2. DOCTORS TABLE
CREATE TABLE IF NOT EXISTS public.doctors (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    department_id TEXT REFERENCES public.departments(id) ON DELETE SET NULL,
    specialty TEXT NOT NULL,
    room_number TEXT NOT NULL,
    is_available BOOLEAN DEFAULT TRUE,
    estimated_wait_minutes INT DEFAULT 10,
    consultation_fee NUMERIC(10,2) DEFAULT 35.00,
    rating NUMERIC(3,2) DEFAULT 4.90,
    experience_years INT DEFAULT 10,
    arrival_time TEXT DEFAULT '08:00',
    pin TEXT DEFAULT '1234',
    shift_schedule TEXT DEFAULT '08:00 AM - 04:00 PM',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 3. SCHEDULES TABLE
CREATE TABLE IF NOT EXISTS public.schedules (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::text,
    doctor_id TEXT REFERENCES public.doctors(id) ON DELETE CASCADE,
    department_id TEXT REFERENCES public.departments(id) ON DELETE CASCADE,
    days_of_week TEXT DEFAULT 'Mon,Tue,Wed,Thu,Fri,Sat',
    shift_start TEXT DEFAULT '08:00 AM',
    shift_end TEXT DEFAULT '04:00 PM',
    room_number TEXT NOT NULL,
    max_daily_patients INT DEFAULT 40,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 4. PATIENTS TABLE
CREATE TABLE IF NOT EXISTS public.patients (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::text,
    national_id TEXT UNIQUE,
    name TEXT NOT NULL,
    phone TEXT,
    age INT,
    gender TEXT,
    blood_group TEXT,
    medical_history TEXT,
    abha_id TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 5. TICKETS TABLE
CREATE TABLE IF NOT EXISTS public.tickets (
    ticket_id TEXT PRIMARY KEY,
    token_number TEXT NOT NULL,
    department_id TEXT REFERENCES public.departments(id) ON DELETE SET NULL,
    department_name TEXT,
    doctor_id TEXT REFERENCES public.doctors(id) ON DELETE SET NULL,
    doctor_name TEXT,
    room_number TEXT,
    patient_name TEXT NOT NULL,
    patient_phone TEXT,
    status TEXT DEFAULT 'WAITING',
    priority_level INT DEFAULT 1,
    triage_score FLOAT DEFAULT 0.0,
    total_fee NUMERIC(10,2) DEFAULT 0.00,
    receipt_pdf_url TEXT,
    synced BOOLEAN DEFAULT TRUE,
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Ensure additional columns exist if upgrading an older table
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS department_name TEXT;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS doctor_name TEXT;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS room_number TEXT;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS receipt_pdf_url TEXT;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE;

-- 6. RITMO CHAT HISTORY TABLE
CREATE TABLE IF NOT EXISTS public.ritmohis (
    session_id TEXT PRIMARY KEY,
    mode TEXT,
    model TEXT,
    started_at TIMESTAMP WITH TIME ZONE,
    ended_at TIMESTAMP WITH TIME ZONE,
    outcome TEXT,
    turn_count INT DEFAULT 0,
    messages JSONB DEFAULT '[]'::JSONB,
    actions JSONB DEFAULT '[]'::JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- ====================================================================
-- ROW LEVEL SECURITY (RLS) POLICIES — IDEMPOTENT
-- ====================================================================

ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ritmohis ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='departments' AND policyname='Public Read Departments') THEN
    CREATE POLICY "Public Read Departments" ON public.departments FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='departments' AND policyname='Public Insert Departments') THEN
    CREATE POLICY "Public Insert Departments" ON public.departments FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='departments' AND policyname='Public Update Departments') THEN
    CREATE POLICY "Public Update Departments" ON public.departments FOR UPDATE USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='doctors' AND policyname='Public Read Doctors') THEN
    CREATE POLICY "Public Read Doctors" ON public.doctors FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='doctors' AND policyname='Public Insert Doctors') THEN
    CREATE POLICY "Public Insert Doctors" ON public.doctors FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='doctors' AND policyname='Public Update Doctors') THEN
    CREATE POLICY "Public Update Doctors" ON public.doctors FOR UPDATE USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='schedules' AND policyname='Public Read Schedules') THEN
    CREATE POLICY "Public Read Schedules" ON public.schedules FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='schedules' AND policyname='Public Insert Schedules') THEN
    CREATE POLICY "Public Insert Schedules" ON public.schedules FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='schedules' AND policyname='Public Update Schedules') THEN
    CREATE POLICY "Public Update Schedules" ON public.schedules FOR UPDATE USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='patients' AND policyname='Public Read Patients') THEN
    CREATE POLICY "Public Read Patients" ON public.patients FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='patients' AND policyname='Public Insert Patients') THEN
    CREATE POLICY "Public Insert Patients" ON public.patients FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='patients' AND policyname='Public Update Patients') THEN
    CREATE POLICY "Public Update Patients" ON public.patients FOR UPDATE USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tickets' AND policyname='Public Read Tickets') THEN
    CREATE POLICY "Public Read Tickets" ON public.tickets FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tickets' AND policyname='Public Insert Tickets') THEN
    CREATE POLICY "Public Insert Tickets" ON public.tickets FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tickets' AND policyname='Public Update Tickets') THEN
    CREATE POLICY "Public Update Tickets" ON public.tickets FOR UPDATE USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tickets' AND policyname='Public Delete Tickets') THEN
    CREATE POLICY "Public Delete Tickets" ON public.tickets FOR DELETE USING (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='ritmohis' AND policyname='Public Access Ritmohis') THEN
    CREATE POLICY "Public Access Ritmohis" ON public.ritmohis FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

-- ====================================================================
-- STORAGE BUCKETS: patient-documents & receipts
-- ====================================================================

INSERT INTO storage.buckets (id, name, public)
VALUES ('patient-documents', 'patient-documents', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, avif_autodetection, allowed_mime_types)
VALUES (
  'receipts',
  'receipts',
  true,
  false,
  ARRAY['application/pdf', 'image/png', 'image/jpeg']
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Public Read Patient Documents') THEN
    CREATE POLICY "Public Read Patient Documents" ON storage.objects FOR SELECT USING (bucket_id = 'patient-documents');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Public Upload Patient Documents') THEN
    CREATE POLICY "Public Upload Patient Documents" ON storage.objects FOR INSERT WITH CHECK (bucket_id = 'patient-documents');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Public Update Patient Documents') THEN
    CREATE POLICY "Public Update Patient Documents" ON storage.objects FOR UPDATE USING (bucket_id = 'patient-documents');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Public Read Receipts') THEN
    CREATE POLICY "Public Read Receipts" ON storage.objects FOR SELECT USING (bucket_id = 'receipts');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Public Upload Receipts') THEN
    CREATE POLICY "Public Upload Receipts" ON storage.objects FOR INSERT WITH CHECK (bucket_id = 'receipts');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Public Update Receipts') THEN
    CREATE POLICY "Public Update Receipts" ON storage.objects FOR UPDATE USING (bucket_id = 'receipts');
  END IF;
END $$;
