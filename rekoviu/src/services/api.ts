import { Department, Doctor, HealthComboPackage, TicketCreateRequest, QueueTicket, QueueBoardResponse } from '../types';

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
    const res = await fetchWithRetry(`${baseUrl}/queue/search?query=${encodeURIComponent(ticketId)}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      const tickets: QueueTicket[] = data.tickets ?? data ?? [];
      const match = tickets.find((t: QueueTicket) => t.ticket_id === ticketId || t.token_number === ticketId);
      if (match) return match;
    }
  } catch {}
  throw new Error(`Ticket ${ticketId} not found`);
}

export function getDoctorReceiptPdfUrl(ticketId: string, refresh = false): string {
  const baseUrl = getApiBase();
  return `${baseUrl}/queue/ticket/${encodeURIComponent(ticketId)}/pdf${refresh ? '?refresh=true' : ''}`;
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

export async function getBotChannels(): Promise<BotChannelsResponse> {
  const res = await fetchWithRetry(`${getApiBase()}/bot/channels`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to load chat channels (${res.status})`);
  return res.json();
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

export const api = {
  get: async (path: string) => {
    const baseUrl = getApiBase();
    const res = await fetchWithRetry(`${baseUrl}${path}`, {
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`API GET ${path} failed`);
    return await res.json();
  },
  post: async (path: string, body: any) => {
    const baseUrl = getApiBase();
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`API POST ${path} failed`);
    return await res.json();
  },
};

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

