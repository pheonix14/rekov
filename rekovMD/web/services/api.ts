import type {
  AttachedDocument,
  Department,
  Doctor,
  HealthComboPackage,
  QueueBoardResponse,
  QueueTicket,
  RmdStaffDirectoryResponse,
} from '../types';
import { getStaffHeaders, type AuthLoginResult } from './auth';

export function getApiBase(): string {
  if (typeof window !== 'undefined') {
    const { origin, hostname, port, protocol } = window.location;
    if (port === '3002') {
      return `${protocol}//${hostname}:3000/api/v1`;
    }
    return `${origin}/api/v1`;
  }
  return 'http://localhost:3000/api/v1';
}

export function getPublicOrigin(): string {
  if (typeof window === 'undefined') return '';
  const cached = (window as unknown as { __REKOV_PUBLIC_ORIGIN__?: string }).__REKOV_PUBLIC_ORIGIN__;
  if (
    cached &&
    cached.startsWith('https://') &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return cached;
  }
  return `${window.location.protocol}//${window.location.host}`;
}

export async function fetchPublicOrigin(): Promise<string> {
  if (typeof window === 'undefined') return '';
  const localOrigin = `${window.location.protocol}//${window.location.host}`;
  if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return localOrigin;
  }
  const win = window as unknown as { __REKOV_PUBLIC_ORIGIN__?: string };
  if (win.__REKOV_PUBLIC_ORIGIN__?.startsWith('https://')) {
    return win.__REKOV_PUBLIC_ORIGIN__;
  }
  try {
    const res = await fetch(`${getApiBase()}/local-node`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data?.active && typeof data?.url === 'string' && data.url.startsWith('https://')) {
        const clean = data.url.replace(/\/+$/, '');
        win.__REKOV_PUBLIC_ORIGIN__ = clean;
        return clean;
      }
    }
  } catch {}
  return localOrigin;
}

async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  retries = 2,
  retryDelayMs = 700,
  forceRetry = false,
): Promise<Response> {
  const method = (options.method || 'GET').toUpperCase();
  const canRetry = forceRetry || method === 'GET' || method === 'HEAD';
  let lastErr: unknown;
  for (let attempt = 0; attempt <= (canRetry ? retries : 0); attempt++) {
    try {
      const res = await fetch(url, options);
      if (canRetry && (res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
        await new Promise((r) => setTimeout(r, retryDelayMs));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (!canRetry || attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network request failed');
}

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (HTTP ${res.status})`;
    const json = JSON.parse(text);
    if (typeof json?.detail === 'string' && json.detail.trim()) return json.detail;
    if (typeof json?.error === 'string' && json.error.trim()) return json.error;
    return `${fallback} (HTTP ${res.status})`;
  } catch {
    return `${fallback} (HTTP ${res.status})`;
  }
}

export const api = {
  get: async <T = any>(path: string): Promise<T> => {
    const res = await fetchWithRetry(`${getApiBase()}${path}`, {
      cache: 'no-store',
      headers: getStaffHeaders(),
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res, `API GET ${path} failed`));
    return await res.json();
  },
  post: async <T = any>(path: string, body: unknown): Promise<T> => {
    const res = await fetch(`${getApiBase()}${path}`, {
      method: 'POST',
      headers: getStaffHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res, `API POST ${path} failed`));
    return await res.json();
  },
  put: async <T = any>(path: string, body: unknown): Promise<T> => {
    const res = await fetch(`${getApiBase()}${path}`, {
      method: 'PUT',
      headers: getStaffHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res, `API PUT ${path} failed`));
    return await res.json();
  },
  delete: async <T = any>(path: string): Promise<T> => {
    const res = await fetch(`${getApiBase()}${path}`, {
      method: 'DELETE',
      headers: getStaffHeaders(),
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res, `API DELETE ${path} failed`));
    return await res.json();
  },
  upload: async <T = any>(path: string, formData: FormData): Promise<T> => {
    const res = await fetch(`${getApiBase()}${path}`, {
      method: 'POST',
      headers: getStaffHeaders(),
      body: formData,
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res, `API UPLOAD ${path} failed`));
    return await res.json();
  },
};

export async function loginStaff(username: string, pin: string): Promise<AuthLoginResult> {
  return api.post<AuthLoginResult>('/auth/login', { username: username.trim(), pin: pin.trim() });
}

export async function fetchRmdStaffDirectory(): Promise<RmdStaffDirectoryResponse> {
  return api.get<RmdStaffDirectoryResponse>('/auth/rmd-staff');
}

export async function fetchDepartments(): Promise<Department[]> {
  const res = await fetchWithRetry(`${getApiBase()}/kiosk/departments`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to fetch departments (${res.status})`);
  return await res.json();
}

export async function fetchDoctors(departmentId?: string): Promise<Doctor[]> {
  const qs = departmentId ? `?department_id=${encodeURIComponent(departmentId)}` : '';
  const res = await fetchWithRetry(`${getApiBase()}/kiosk/doctors${qs}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to fetch doctors (${res.status})`);
  return await res.json();
}

export async function fetchHealthCombos(): Promise<HealthComboPackage[]> {
  const res = await fetchWithRetry(`${getApiBase()}/kiosk/combos`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to fetch combos (${res.status})`);
  return await res.json();
}

export async function getTicketStatus(ticketId: string): Promise<QueueTicket> {
  const baseUrl = getApiBase();
  try {
    const directRes = await fetchWithRetry(`${baseUrl}/queue/ticket/${encodeURIComponent(ticketId)}`, { cache: 'no-store' });
    if (directRes.ok) return await directRes.json();
  } catch {}
  const res = await fetchWithRetry(`${baseUrl}/receptionist/tickets/search?query=${encodeURIComponent(ticketId)}`, {
    cache: 'no-store',
    headers: getStaffHeaders(),
  });
  if (res.ok) {
    const data = await res.json();
    const tickets: QueueTicket[] = data.tickets ?? data ?? [];
    const match = tickets.find((t) => t.ticket_id === ticketId || t.token_number === ticketId);
    if (match) return match;
  }
  throw new Error(`Ticket ${ticketId} not found`);
}

export function getQueueStreamUrl(): string {
  return `${getApiBase()}/queue/stream`;
}

export async function fetchQueueBoard(doctorId?: string): Promise<QueueBoardResponse> {
  const qs = doctorId ? `?doctor_id=${encodeURIComponent(doctorId)}` : '';
  const res = await fetchWithRetry(`${getApiBase()}/queue/board${qs}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to fetch queue board (${res.status})`);
  return await res.json();
}

export async function callNextPatient(doctorId: string, roomNumber: string): Promise<QueueTicket | null> {
  try {
    const res = await fetch(`${getApiBase()}/queue/call-next`, {
      method: 'POST',
      headers: getStaffHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ doctor_id: doctorId, room_number: roomNumber }),
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || text === 'null') return null;
    return JSON.parse(text) as QueueTicket;
  } catch {
    return null;
  }
}

export async function updateTicketStatus(ticketId: string, newStatus: string): Promise<QueueTicket | null> {
  try {
    const res = await fetch(`${getApiBase()}/queue/status`, {
      method: 'POST',
      headers: getStaffHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ ticket_id: ticketId, new_status: newStatus }),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function markPatientArrived(ticketId: string): Promise<QueueTicket | null> {
  try {
    const res = await fetch(`${getApiBase()}/rss/arrived/${encodeURIComponent(ticketId)}`, {
      method: 'POST',
      headers: getStaffHeaders(),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function recallPatientNow(ticketId: string): Promise<any> {
  try {
    const res = await fetch(`${getApiBase()}/rss/recall/${encodeURIComponent(ticketId)}`, {
      method: 'POST',
      headers: getStaffHeaders(),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function skipAndPromoteTicket(ticketId: string): Promise<any> {
  try {
    const res = await fetch(`${getApiBase()}/rss/skip/${encodeURIComponent(ticketId)}`, {
      method: 'POST',
      headers: getStaffHeaders(),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchSyncStatus(): Promise<any> {
  try {
    const res = await fetchWithRetry(`${getApiBase()}/sync/status`, { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to fetch sync status');
    return await res.json();
  } catch {
    return {
      supabase_configured: false,
      supabase_connected: false,
      total_tickets: 0,
      synced_count: 0,
      unsynced_count: 0,
      offline_backups_count: 0,
      recent_tickets: [],
    };
  }
}

export async function triggerSync(): Promise<any> {
  return api.post('/sync/trigger', {});
}

export function formatWhatsAppNumber(userPhoneNumber: string, defaultCountryCode = '91'): string {
  let digits = String(userPhoneNumber || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 && defaultCountryCode) {
    digits = `${defaultCountryCode.replace(/\D/g, '')}${digits}`;
  }
  return digits;
}

export interface WhatsAppSendResponse {
  ok: boolean;
  status_code?: number;
  chat_id?: string;
  session?: string;
  skipped?: boolean;
  reason?: string;
  error?: string;
  response?: unknown;
}

export async function sendWhatsAppDM(
  userPhoneNumber: string,
  messageText: string,
  session?: string,
): Promise<WhatsAppSendResponse> {
  return api.post<WhatsAppSendResponse>('/bot/whatsapp/send', {
    phone_number: formatWhatsAppNumber(userPhoneNumber) || userPhoneNumber,
    message: messageText,
    ...(session ? { session } : {}),
  });
}

export async function sendTicketWhatsApp(
  ticketId: string,
  phoneNumber?: string,
): Promise<WhatsAppSendResponse> {
  const query = phoneNumber ? `?phone_number=${encodeURIComponent(phoneNumber)}` : '';
  return api.post<WhatsAppSendResponse>(`/bot/whatsapp/send-ticket/${encodeURIComponent(ticketId)}${query}`, {});
}

export async function getWhatsAppStatus(): Promise<any> {
  return api.get('/bot/whatsapp/status');
}

export interface BotChannelsResponse {
  whatsapp: {
    enabled: boolean;
    provider: string;
    bot_phone: string;
    bot_display_phone: string;
    invite_id: string;
    wa_link: string;
    qr_url: string;
  };
  telegram: {
    enabled: boolean;
    bot_username: string;
    invite_id: string;
    start_param: string;
    bot_link: string;
    qr_url: string;
  };
}

export interface BotRegistrationItem {
  platform: 'whatsapp' | 'telegram' | string;
  reg_id: string;
  session_id: string;
  chat_id: string;
  username?: string;
  patient_name: string;
  patient_phone: string;
  symptoms: string;
  stage: string;
  ticket_id: string;
  token_number: string;
  reg_number: string;
  pdf_sent: boolean;
  pdf_exists: boolean;
  pdf_url: string;
  updated_at: string;
}

export interface BotRegistrationsResponse {
  total: number;
  whatsapp_count: number;
  telegram_count: number;
  completed_count: number;
  items: BotRegistrationItem[];
}

export async function getBotChannels(): Promise<BotChannelsResponse> {
  return api.get<BotChannelsResponse>('/bot/channels');
}

export async function getBotRegistrations(platform?: string): Promise<BotRegistrationsResponse> {
  const qs = platform && platform !== 'all' ? `?platform=${encodeURIComponent(platform)}` : '';
  return api.get<BotRegistrationsResponse>(`/bot/registrations${qs}`);
}

export type RecordChannelFilter = 'all' | 'whatsapp' | 'telegram' | 'kiosk' | 'phone';

export interface UnifiedChannelRecord {
  record_id: string;
  channel: 'whatsapp' | 'telegram' | 'kiosk' | 'phone' | string;
  managed_id: string;
  session_id: string;
  chat_id: string;
  username?: string;
  patient_name: string;
  patient_phone: string;
  patient_age?: number | null;
  patient_gender?: string;
  extra_notes?: string;
  doctor_id?: string;
  department_name?: string;
  doctor_name?: string;
  total_fee?: number;
  stage: string;
  status: string;
  ticket_id: string;
  token_number: string;
  reg_number?: string;
  pdf_sent: boolean;
  pdf_exists: boolean;
  pdf_url: string;
  updated_at: string;
  source?: string;
  can_reset_bot?: boolean;
}

export interface UnifiedRecordsResponse {
  total: number;
  filtered_count: number;
  counts: {
    all: number;
    whatsapp: number;
    telegram: number;
    kiosk: number;
    phone: number;
    completed: number;
  };
  source?: string;
  items: UnifiedChannelRecord[];
}

export async function fetchUnifiedChannelRecords(
  channel: RecordChannelFilter = 'all',
  search = '',
): Promise<UnifiedRecordsResponse> {
  const params = new URLSearchParams();
  if (channel && channel !== 'all') params.set('channel', channel);
  if (search.trim()) params.set('search', search.trim());
  const qs = params.toString();
  return api.get<UnifiedRecordsResponse>(`/receptionist/records${qs ? `?${qs}` : ''}`);
}

export async function updateChannelRecord(payload: {
  ticket_id?: string;
  session_id?: string;
  channel?: string;
  chat_id?: string;
  patient_name?: string;
  patient_phone?: string;
  patient_age?: number;
  patient_gender?: string;
  extra_notes?: string;
  doctor_id?: string;
}): Promise<any> {
  return api.put('/receptionist/records/edit', payload);
}

export async function resendBotRegistrationPdf(
  platform: string,
  chatId: string,
  ticketId?: string,
): Promise<any> {
  const qs = ticketId ? `?ticket_id=${encodeURIComponent(ticketId)}` : '';
  return api.post(`/bot/registrations/${encodeURIComponent(platform)}/${encodeURIComponent(chatId)}/resend-pdf${qs}`, {});
}

export async function resetBotRegistration(platform: string, chatId: string): Promise<any> {
  return api.post(`/bot/registrations/${encodeURIComponent(platform)}/${encodeURIComponent(chatId)}/reset`, {});
}

export interface ScanDoctorReceiptResponse {
  ok: boolean;
  verified: boolean;
  message: string;
  ticket: QueueTicket;
  scanned_payload?: {
    lookup?: string;
    candidates?: string[];
    decoded?: Record<string, any> | null;
  };
}

export interface UpgradeDoctorReceiptPayload {
  ticket_id: string;
  diagnosis?: string;
  prescription?: string;
  doctor_notes?: string;
  digital_signature?: string;
  follow_up_advice?: string;
  extra_items?: Array<{ label: string; amount: number }>;
  base_fee?: number;
  doctor_id?: string;
  doctor_name?: string;
  mark_status?: string;
  send_whatsapp?: boolean;
  telegram_chat_id?: string;
}

export interface UpgradeDoctorReceiptResponse {
  ok: boolean;
  message: string;
  ticket: QueueTicket;
  page2?: Record<string, any>;
  pdf_url: string;
  whatsapp_dispatch?: Record<string, any> | null;
  telegram_dispatch?: Record<string, any> | null;
}

export async function scanDoctorReceipt(
  qrData: string,
  opts?: { doctor_id?: string; doctor_name?: string; mark_status?: string },
): Promise<ScanDoctorReceiptResponse> {
  return api.post('/doctors/scan-receipt', {
    qr_data: qrData,
    doctor_id: opts?.doctor_id,
    doctor_name: opts?.doctor_name,
    mark_status: opts?.mark_status,
  });
}

export async function scanDoctorReceiptImage(
  file: File,
  opts?: { doctor_id?: string; doctor_name?: string; mark_status?: string },
): Promise<ScanDoctorReceiptResponse> {
  const formData = new FormData();
  formData.append('file', file);
  if (opts?.doctor_id) formData.append('doctor_id', opts.doctor_id);
  if (opts?.doctor_name) formData.append('doctor_name', opts.doctor_name);
  if (opts?.mark_status) formData.append('mark_status', opts.mark_status);
  return api.upload('/doctors/scan-receipt-image', formData);
}

export async function upgradeDoctorReceipt(
  payload: UpgradeDoctorReceiptPayload,
): Promise<UpgradeDoctorReceiptResponse> {
  return api.post('/doctors/receipt/upgrade', payload);
}

export async function completeDoctorPage2(
  payload: UpgradeDoctorReceiptPayload,
): Promise<UpgradeDoctorReceiptResponse> {
  return api.post('/doctors/complete-page2', payload);
}

export async function fetchDoctorPage2(ticketId: string): Promise<{ ok: boolean; ticket: QueueTicket; page2: any }> {
  return api.get(`/doctors/page2/${encodeURIComponent(ticketId)}`);
}

export function getDoctorReceiptPdfUrl(ticketId: string, refresh = false): string {
  return `${getApiBase()}/queue/ticket/${encodeURIComponent(ticketId)}/pdf${refresh ? '?refresh=true' : ''}`;
}

export interface DoctorCopilotAttachment {
  name: string;
  url: string;
  download_url?: string;
  type: string;
  scan_meta?: AttachedDocument['scan_meta'] | null;
  highlights?: string[];
  summary_line?: string;
}

export interface DoctorCopilotTicketSummary {
  ticket_id?: string;
  token_number?: string;
  patient_name?: string;
  age?: number | null;
  gender?: string | null;
  demo_str?: string;
  department_name?: string;
  doctor_id?: string;
  doctor_name?: string;
  room_number?: string;
  status?: string;
  priority_level?: string;
  triage_score?: number;
  combos?: string[];
  chief_complaint?: string;
  promotion_note?: string;
  up_diag?: string;
  up_rx?: string;
  up_notes?: string;
  alerts?: string[];
  queue_waiting_summary?: Array<{
    ticket_id: string;
    token_number: string;
    patient_name: string;
    priority_level: string;
    triage_score: number;
    docs_count: number;
  }>;
}

export interface DoctorCopilotResponse {
  ok: boolean;
  reply: string;
  backend: string;
  ticket?: DoctorCopilotTicketSummary | null;
  attached_docs: DoctorCopilotAttachment[];
  quick_prompts: string[];
  tickets?: any[];
  doctors?: any[];
}

export async function doctorCopilotChat(payload: {
  ticket_id?: string;
  doctor_id?: string;
  doctor_name?: string;
  message?: string;
  mode?: 'brief' | 'chat';
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  model?: string;
}): Promise<DoctorCopilotResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetchWithRetry(
      `${getApiBase()}/ai/doctor-copilot`,
      {
        method: 'POST',
        headers: getStaffHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
        signal: controller.signal,
      },
      1,
      600,
      true,
    );
    if (!res.ok) {
      throw new Error(await parseErrorDetail(res, 'Qwen request failed'));
    }
    return await res.json();
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('Qwen timed out after 15s. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function doctorCopilotUpload(
  ticketId: string,
  file: File,
  opts?: { doctor_id?: string; doc_type?: string },
): Promise<DoctorCopilotResponse> {
  const formData = new FormData();
  formData.append('ticket_id', ticketId);
  formData.append('file', file);
  if (opts?.doctor_id) formData.append('doctor_id', opts.doctor_id);
  if (opts?.doc_type) formData.append('doc_type', opts.doc_type);
  return api.upload('/ai/doctor-copilot/upload', formData);
}
