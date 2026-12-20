import { Department, Doctor, HealthComboPackage, TicketCreateRequest, QueueTicket, QueueBoardResponse, AttachedDocument } from '../types';

export function getApiBase(): string {
  if (typeof window !== 'undefined') {
    const { origin, hostname, port, protocol } = window.location;
    if (port === '3002') {
      return `${protocol}//${hostname}:3000/api/v1`;
    }
    return `${origin}/api/v1`;
  }
  return process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000/api/v1';
}

export function getPublicOrigin(): string {
  if (typeof window === 'undefined') return '';
  const cached = (window as any).__REKOV_PUBLIC_ORIGIN__ as string | undefined;
  if (cached && cached.startsWith('https://') && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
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
  const existing = (window as any).__REKOV_PUBLIC_ORIGIN__ as string | undefined;
  if (existing && existing.startsWith('https://')) return existing;
  try {
    const res = await fetch(`${getApiBase()}/local-node`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data?.active && typeof data?.url === 'string' && data.url.startsWith('https://')) {
        const clean = data.url.replace(/\/+$/, '');
        (window as any).__REKOV_PUBLIC_ORIGIN__ = clean;
        return clean;
      }
    }
  } catch {}
  return localOrigin;
}

const getBaseUrl = () => getApiBase();
const API_BASE = getApiBase();

async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  retries = 2,
  retryDelayMs = 800,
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

function readCachedJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeCachedJson(key: string, data: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {}
}

export async function fetchDepartments(): Promise<Department[]> {
  const baseUrl = getApiBase();
  try {
    const res = await fetchWithRetry(`${baseUrl}/kiosk/departments`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Failed to fetch departments (${res.status})`);
    const data: Department[] = await res.json();
    if (Array.isArray(data) && data.length > 0) writeCachedJson('rekov_cached_departments', data);
    return data;
  } catch (err) {
    try {
      const ovRes = await fetch(`${baseUrl}/receptionist/rdb/overview`, { cache: 'no-store' });
      if (ovRes.ok) {
        const ov = await ovRes.json();
        if (Array.isArray(ov?.departments)) {
          writeCachedJson('rekov_cached_departments', ov.departments);
          return ov.departments;
        }
      }
    } catch {}
    const cached = readCachedJson<Department[]>('rekov_cached_departments');
    if (cached && cached.length > 0) return cached;
    throw err instanceof Error ? err : new Error('Failed to load live departments');
  }
}

export async function fetchDoctors(departmentId?: string): Promise<Doctor[]> {
  const baseUrl = getApiBase();
  const filterDocs = (docs: Doctor[]) => (departmentId ? docs.filter((d) => d.department_id === departmentId) : docs);
  try {
    const url = departmentId
      ? `${baseUrl}/kiosk/doctors?department_id=${encodeURIComponent(departmentId)}`
      : `${baseUrl}/kiosk/doctors`;
    const res = await fetchWithRetry(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Failed to fetch doctors (${res.status})`);
    const data: Doctor[] = await res.json();
    if (!departmentId && Array.isArray(data)) writeCachedJson('rekov_cached_doctors', data);
    return data;
  } catch (err) {
    try {
      const recRes = await fetch(`${baseUrl}/receptionist/rdb/overview`, { cache: 'no-store' });
      if (recRes.ok) {
        const ov = await recRes.json();
        if (Array.isArray(ov?.doctors)) {
          writeCachedJson('rekov_cached_doctors', ov.doctors);
          return filterDocs(ov.doctors);
        }
      }
    } catch {}
    const cached = readCachedJson<Doctor[]>('rekov_cached_doctors');
    if (cached && cached.length > 0) return filterDocs(cached);
    throw err instanceof Error ? err : new Error('Failed to load live doctors');
  }
}

export async function fetchHealthCombos(): Promise<HealthComboPackage[]> {
  const baseUrl = getApiBase();
  try {
    const res = await fetchWithRetry(`${baseUrl}/kiosk/combos`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Failed to fetch combos (${res.status})`);
    const data: HealthComboPackage[] = await res.json();
    if (Array.isArray(data)) writeCachedJson('rekov_cached_combos', data);
    return data;
  } catch (err) {
    const cached = readCachedJson<HealthComboPackage[]>('rekov_cached_combos');
    if (cached && cached.length > 0) return cached;
    throw err instanceof Error ? err : new Error('Failed to load health packages');
  }
}

export async function createTicket(payload: TicketCreateRequest): Promise<QueueTicket> {
  const baseUrl = getApiBase();
  const res = await fetch(`${baseUrl}/kiosk/ticket`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    let detail = `Failed to create ticket (${res.status})`;
    try {
      const errJson = await res.json();
      if (Array.isArray(errJson?.detail)) {
        detail = errJson.detail
          .map((d: { loc?: unknown[]; msg?: string }) => {
            const field = Array.isArray(d.loc) ? d.loc.slice(1).join('.') : '';
            return field ? `${field}: ${d.msg || 'invalid'}` : (d.msg || 'invalid');
          })
          .join('; ');
      } else if (errJson?.detail) {
        detail = String(errJson.detail);
      }
    } catch {}
    throw new Error(detail);
  }
  const ticket: QueueTicket = await res.json();
  writeCachedJson('current_ticket', ticket);
  return ticket;
}

export async function getTicketStatus(ticketId: string): Promise<QueueTicket> {
  const baseUrl = getApiBase();
  try {
    const directRes = await fetchWithRetry(`${baseUrl}/queue/ticket/${encodeURIComponent(ticketId)}`, { cache: 'no-store' });
    if (directRes.ok) {
      return await directRes.json();
    }
  } catch {}
  try {
    const res = await fetchWithRetry(`${baseUrl}/receptionist/tickets/search?query=${encodeURIComponent(ticketId)}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      const tickets: QueueTicket[] = data.tickets ?? data ?? [];
      const match = tickets.find((t: QueueTicket) => t.ticket_id === ticketId || t.token_number === ticketId);
      if (match) return match;
    }
  } catch {}
  throw new Error(`Ticket ${ticketId} not found`);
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
  pdf_url: string;
  whatsapp_dispatch?: Record<string, any> | null;
  telegram_dispatch?: Record<string, any> | null;
}

export async function scanDoctorReceipt(
  qrData: string,
  opts?: { doctor_id?: string; doctor_name?: string; mark_status?: string }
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
  opts?: { doctor_id?: string; doctor_name?: string; mark_status?: string }
): Promise<ScanDoctorReceiptResponse> {
  const formData = new FormData();
  formData.append('file', file);
  if (opts?.doctor_id) formData.append('doctor_id', opts.doctor_id);
  if (opts?.doctor_name) formData.append('doctor_name', opts.doctor_name);
  if (opts?.mark_status) formData.append('mark_status', opts.mark_status);

  const res = await fetch(`${getApiBase()}/doctors/scan-receipt-image`, {
    method: 'POST',
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.detail || `QR image scan failed (${res.status})`);
  }
  return data;
}

export async function upgradeDoctorReceipt(
  payload: UpgradeDoctorReceiptPayload
): Promise<UpgradeDoctorReceiptResponse> {
  return api.post('/doctors/receipt/upgrade', payload);
}

export function getDoctorReceiptPdfUrl(ticketId: string, refresh = false): string {
  const baseUrl = getApiBase();
  return `${baseUrl}/doctors/receipt/${encodeURIComponent(ticketId)}/pdf${refresh ? '?refresh=true' : ''}`;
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
  const res = await fetchWithRetry(`${getApiBase()}/bot/channels`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to load chat channels (${res.status})`);
  return res.json();
}

export async function getBotRegistrations(platform?: string): Promise<BotRegistrationsResponse> {
  const qs = platform && platform !== 'all' ? `?platform=${encodeURIComponent(platform)}` : '';
  return api.get(`/bot/registrations${qs}`);
}

export async function resendBotRegistrationPdf(
  platform: string,
  chatId: string,
  ticketId?: string
): Promise<any> {
  const qs = ticketId ? `?ticket_id=${encodeURIComponent(ticketId)}` : '';
  return api.post(`/bot/registrations/${encodeURIComponent(platform)}/${encodeURIComponent(chatId)}/resend-pdf${qs}`, {});
}

export async function resetBotRegistration(platform: string, chatId: string): Promise<any> {
  return api.post(`/bot/registrations/${encodeURIComponent(platform)}/${encodeURIComponent(chatId)}/reset`, {});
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

export async function markPatientArrived(ticketId: string): Promise<QueueTicket | null> {
  try {
    const res = await fetch(`${getApiBase()}/rss/arrived/${encodeURIComponent(ticketId)}`, {
      method: 'POST',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.error('Mark arrived error:', err);
    return null;
  }
}

export async function recallPatientNow(ticketId: string): Promise<any> {
  try {
    const res = await fetch(`${getApiBase()}/rss/recall/${encodeURIComponent(ticketId)}`, {
      method: 'POST',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.error('Recall error:', err);
    return null;
  }
}

export async function skipAndPromoteTicket(ticketId: string): Promise<any> {
  try {
    const res = await fetch(`${getApiBase()}/rss/skip/${encodeURIComponent(ticketId)}`, {
      method: 'POST',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.error('Skip & promote error:', err);
    return null;
  }
}

export async function callNextPatient(doctorId: string, roomNumber: string): Promise<QueueTicket | null> {
  try {
    const res = await fetch(`${getApiBase()}/queue/call-next`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doctor_id: doctorId, room_number: roomNumber })
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || text === 'null') return null;
    return JSON.parse(text) as QueueTicket;
  } catch (err) {
    console.error('Call next error:', err);
    return null;
  }
}

export async function updateTicketStatus(ticketId: string, newStatus: string): Promise<QueueTicket | null> {
  try {
    const res = await fetch(`${getApiBase()}/queue/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket_id: ticketId, new_status: newStatus })
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.error('Update status error:', err);
    return null;
  }
}

export async function notifyUpcoming(ticketId: string): Promise<{
  status: string;
  message: string;
  phone?: string;
  chat_id?: string;
  whatsapp_sent?: boolean;
  whatsapp_detail?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/queue/notify-upcoming/${ticketId}`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to notify patient');
    return await res.json();
  } catch (err: any) {
    return {
      status: 'failed',
      message: err?.message || 'Unable to reach notification service',
      whatsapp_sent: false,
      whatsapp_detail: err?.message || 'Backend unreachable',
    };
  }
}

export { sendWhatsAppDM, sendTicketWhatsApp, getWhatsAppStatus } from './whatsapp';

export async function chatWithVoiceAssistant(
  sessionId: string | null, 
  message: string
): Promise<{session_id: string, reply: string, action: string | null, action_data: any, audio_base64?: string}> {
  try {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}/ai_voice/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId, message })
    });
    if (!res.ok) throw new Error('Voice chat failed');
    return await res.json();
  } catch (err) {
    console.error('Voice Chat Error:', err);
    return { 
      session_id: sessionId || '', 
      reply: "I'm having trouble connecting. Please try again.", 
      action: null, 
      action_data: null 
    };
  }
}

export interface TTSMetaResponse {
  audio_base64: string | null;
  provider: string;
  elevenlabs_configured: boolean;
}

export async function synthesizeTTSWithMeta(
  text: string,
  voice?: string,
  signal?: AbortSignal,
): Promise<TTSMetaResponse> {
  try {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}/ai_voice/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice }),
      signal,
    });
    if (!res.ok) return { audio_base64: null, provider: 'http_error', elevenlabs_configured: false };
    const data = await res.json();
    return {
      audio_base64: data.audio_base64 || null,
      provider: String(data.provider || 'none'),
      elevenlabs_configured: Boolean(data.elevenlabs_configured),
    };
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      console.warn('Backend TTS fetch error:', err);
    }
    return { audio_base64: null, provider: err?.name === 'AbortError' ? 'aborted' : 'error', elevenlabs_configured: false };
  }
}

export async function synthesizeTTSAudio(
  text: string,
  voice?: string,
): Promise<string | null> {
  const res = await synthesizeTTSWithMeta(text, voice);
  return res.audio_base64;
}

export async function fetchSyncStatus(): Promise<any> {
  try {
    const baseUrl = getApiBase();
    const res = await fetchWithRetry(`${baseUrl}/sync/status`, { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to fetch sync status');
    return await res.json();
  } catch (err) {
    console.warn('Sync status fetch error:', err);
    return {
      supabase_configured: false,
      supabase_connected: false,
      total_tickets: 0,
      synced_count: 0,
      unsynced_count: 0,
      offline_backups_count: 0,
      recent_tickets: []
    };
  }
}

export async function triggerSync(): Promise<any> {
  const baseUrl = getApiBase();
  const res = await fetch(`${baseUrl}/sync/trigger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  });
  if (!res.ok) throw new Error('Trigger sync failed');
  return await res.json();
}

function getStaffHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (typeof window !== 'undefined') {
    try {
      const role = window.localStorage.getItem('user_role');
      const token = window.localStorage.getItem('auth_token');
      if (role) headers['X-Staff-Role'] = role;
      if (token) headers['Authorization'] = `Bearer ${token}`;
    } catch {}
  }
  return headers;
}

export const api = {
  get: async (path: string) => {
    const baseUrl = getApiBase();
    const res = await fetchWithRetry(`${baseUrl}${path}`, {
      cache: 'no-store',
      headers: getStaffHeaders(),
    });
    if (!res.ok) throw new Error(`API GET ${path} failed`);
    return await res.json();
  },
  post: async (path: string, body: any) => {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: getStaffHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`API POST ${path} failed`);
    return await res.json();
  },
  put: async (path: string, body: any) => {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'PUT',
      headers: getStaffHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`API PUT ${path} failed`);
    return await res.json();
  },
  delete: async (path: string) => {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'DELETE',
      headers: getStaffHeaders(),
    });
    if (!res.ok) throw new Error(`API DELETE ${path} failed`);
    return await res.json();
  },
  upload: async (path: string, formData: FormData) => {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: getStaffHeaders(),
      body: formData
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText || `API UPLOAD ${path} failed`);
    }
    return await res.json();
  }
};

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
}): Promise<DoctorCopilotResponse> {
  const baseUrl = getApiBase();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetchWithRetry(
      `${baseUrl}/ai/doctor-copilot`,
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
      const errText = await res.text().catch(() => '');
      throw new Error(errText || `Qwen request failed (${res.status})`);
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
  opts?: { doctor_id?: string; doc_type?: string }
): Promise<DoctorCopilotResponse> {
  const formData = new FormData();
  formData.append('ticket_id', ticketId);
  formData.append('file', file);
  if (opts?.doctor_id) formData.append('doctor_id', opts.doctor_id);
  if (opts?.doc_type) formData.append('doc_type', opts.doc_type);
  return api.upload('/ai/doctor-copilot/upload', formData);
}

// ── Session Event Tracking ──────────────────────────────────────────────────
export interface SessionEventPayload {
  session_id: string;
  event_type: 'click' | 'navigate' | 'input' | 'submit' | 'voice';
  page?: string;
  element?: string;
  value?: string;
  extra?: Record<string, unknown>;
}

export async function logSessionEvent(payload: SessionEventPayload): Promise<{ verified_supabase: boolean } | null> {
  try {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}/session/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    // Non-critical -- never crash the UI over a tracking failure
    return null;
  }
}

