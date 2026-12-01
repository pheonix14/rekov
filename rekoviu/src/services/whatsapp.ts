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

export interface WhatsAppStatusResponse {
  enabled: boolean;
  reachable: boolean;
  base_url: string;
  session: string;
  api_key_configured: boolean;
  api_key_preview?: string;
  sessions: unknown[];
  detail: string;
}

function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/api/v1`;
  }
  return 'http://localhost:3000/api/v1';
}

/**
 * Format a phone number with country code and no '+' or spaces (e.g. 919876543210).
 */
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

/**
 * Build a WAHA chatId (`<number>@c.us`).
 */
export function toWahaChatId(userPhoneNumber: string, defaultCountryCode = '91'): string {
  const normalized = formatWhatsAppNumber(userPhoneNumber, defaultCountryCode);
  return normalized ? `${normalized}@c.us` : '';
}

/**
 * Send a WhatsApp DM for Rekov MediVERSE via the FastAPI WAHA proxy
 * (`POST /api/v1/bot/whatsapp/send`), keeping the WAHA `X-Api-Key` on the server.
 */
export async function sendWhatsAppDM(
  userPhoneNumber: string,
  messageText: string,
  session?: string
): Promise<WhatsAppSendResponse> {
  const res = await fetch(`${getApiBase()}/bot/whatsapp/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      phone_number: formatWhatsAppNumber(userPhoneNumber) || userPhoneNumber,
      message: messageText,
      ...(session ? { session } : {}),
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.detail || data?.error || `WhatsApp send failed (HTTP ${res.status})`);
  }
  return data as WhatsAppSendResponse;
}

/**
 * Send (or resend) a ticket confirmation & digital receipt DM via WAHA.
 */
export async function sendTicketWhatsApp(
  ticketId: string,
  phoneNumber?: string
): Promise<WhatsAppSendResponse> {
  const query = phoneNumber ? `?phone_number=${encodeURIComponent(phoneNumber)}` : '';
  const res = await fetch(`${getApiBase()}/bot/whatsapp/send-ticket/${encodeURIComponent(ticketId)}${query}`, {
    method: 'POST',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.detail || data?.error || `Ticket WhatsApp send failed (HTTP ${res.status})`);
  }
  return data as WhatsAppSendResponse;
}

/**
 * Check WAHA Docker container & session status via the backend.
 */
export async function getWhatsAppStatus(): Promise<WhatsAppStatusResponse> {
  const res = await fetch(`${getApiBase()}/bot/whatsapp/status`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to check WAHA status (HTTP ${res.status})`);
  }
  return (await res.json()) as WhatsAppStatusResponse;
}
