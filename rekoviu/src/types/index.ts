export interface Department {
  id: string;
  name: string;
  code: string;
  description: string;
  active_doctors_count: number;
  wait_time_minutes: number;
}

export interface Doctor {
  id: string;
  name: string;
  department_id: string;
  specialty: string;
  room_number: string;
  is_available: boolean;
  estimated_wait_minutes: number;
  consultation_fee: number;
  rating: number;
  experience_years: number;
  arrival_time?: string | null;
  shift_schedule?: string;
}

export interface HealthComboPackage {
  id: string;
  title: string;
  category: string;
  description: string;
  included_tests: string[];
  price: number;
  priority_bump: number;
}

export interface VitalsInput {
  systolic_bp: number;
  diastolic_bp: number;
  heart_rate: number;
  temperature_c: number;
  pain_score: number;
  symptoms: string[];
}

export interface AttachedDocument {
  name: string;
  url: string;
  download_url?: string;
  type: string;
  scan_meta?: {
    document_type?: string;
    category?: string;
    clinic_name?: string;
    doctor_name?: string;
    department_name?: string;
    doc_patient_name?: string;
    doc_age?: number;
    doc_gender?: string;
    vitals?: Record<string, any>;
    medications?: string[];
    symptoms?: string[];
    needs_review?: boolean;
    ocr_engine?: string;
    confidence?: number;
    ocr_excerpt?: string;
  };
}

export interface PatientRegistration {
  national_id: string;
  full_name: string;
  phone: string;
  age: number;
  gender: string;
  insurance_member: boolean;
  insurance_id?: string;
}

export interface TicketCreateRequest {
  department_id: string;
  doctor_id?: string;
  combo_package_ids: string[];
  vitals?: VitalsInput;
  patient: PatientRegistration;
  payment_method: string;
  session_id?: string;
  attached_docs?: AttachedDocument[];
  extra_notes?: string | null;
}

export interface QueueTicket {
  ticket_id: string;
  token_number: string;
  department_id: string;
  department_name: string;
  doctor_id?: string;
  doctor_name: string;
  room_number: string;
  patient_name: string;
  patient_phone?: string;
  patient_age?: number | null;
  patient_gender?: string | null;
  session_id?: string | null;
  attached_docs?: AttachedDocument[];
  extra_notes?: string | null;
  status: 'WAITING' | 'NOW_CALLING' | 'IN_CONSULTATION' | 'COMPLETED' | 'CANCELLED' | 'SKIPPED' | 'REJECTED';
  priority_level: 'EMERGENCY' | 'URGENT' | 'STANDARD';
  triage_score: number;
  combos_selected: string[];
  total_fee: number;
  created_at: string;
  estimated_call_time: string;
  receipt_pdf_url?: string;
  call_attempts?: number;
  max_calls?: number;
  call_interval_seconds?: number;
  next_call_in_seconds?: number | null;
  last_called_at?: string | null;
  rss_score?: number;
  rss_rank?: number;
  no_show_count?: number;
  promotion_note?: string | null;
  synced?: boolean;
  visit_verified?: boolean;
  verified_at?: string | null;
  verified_by?: string | null;
  verified_doctor_id?: string | null;
  receipt_version?: number;
  diagnosis?: string | null;
  prescription?: string | null;
  doctor_notes?: string | null;
  extra_items?: Array<{ label: string; amount: number }>;
  base_fee?: number | null;
  upgraded_at?: string | null;
}

export interface RSSMeta {
  model_name: string;
  max_calls: number;
  call_interval_seconds: number;
  active_waiting_count: number;
  skipped_no_show_count: number;
  last_promotion_event?: string | null;
}

export interface QueueBoardResponse {
  now_calling: QueueTicket | null;
  active_calls?: QueueTicket[];
  recently_called: QueueTicket[];
  waiting_queue: QueueTicket[];
  skipped_no_shows?: QueueTicket[];
  completed_today: number;
  average_wait_minutes: number;
  rss_meta?: RSSMeta;
}
