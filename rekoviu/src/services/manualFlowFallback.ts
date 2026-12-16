import { createTicket, fetchDoctors, getTicketStatus } from './api';
import type { Doctor, QueueTicket } from '../types';

export interface ManualQuickReply {
  label: string;
  value: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'accent';
}

export const MANUAL_MODE_VALUE = '__MANUAL_MODE__';

export const MANUAL_MODE_OPTION: ManualQuickReply = {
  label: 'Try Manual Mode',
  value: MANUAL_MODE_VALUE,
  variant: 'accent',
};

const PLACEHOLDER_NAMES = new Set([
  'guest', 'guest patient', 'walk-in', 'walk in', 'walk-in guest', 'walkin',
  'patient', 'user', 'unknown', 'none', 'na', 'n/a', 'anonymous', 'self', 'null',
]);

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = 12000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const callerSig = options.signal;
  if (callerSig) {
    if (callerSig.aborted) {
      controller.abort();
    } else {
      callerSig.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function isManualModeTrigger(text: string): boolean {
  const cleaned = (text || '').trim().toLowerCase().replace(/[.!?]+$/, '');
  return (
    cleaned === '__manual_mode__' ||
    cleaned === 'try manual mode' ||
    cleaned === 'manual mode' ||
    cleaned === 'start manual mode'
  );
}

export function withManualFallbackOption(
  reply: string,
  existing?: ManualQuickReply[],
  backend?: string,
  manualActive?: boolean,
): ManualQuickReply[] | undefined {
  if (manualActive) return existing;
  const bLow = (backend || '').toLowerCase();
  const rLow = (reply || '').toLowerCase();
  const shouldSuggest =
    bLow.startsWith('offline') ||
    bLow === 'fast:clarify-intent' ||
    rLow.includes('trouble connecting') ||
    rLow.includes('unavailable') ||
    rLow.includes('try speaking again');
  if (!shouldSuggest) return existing;

  const list = Array.isArray(existing) ? [...existing] : [];
  if (!list.some((q) => q.value === MANUAL_MODE_VALUE)) {
    list.push(MANUAL_MODE_OPTION);
  }
  return list;
}

export type ClientManualStage =
  | 'ASK_LANGUAGE'
  | 'MAIN_MENU'
  | 'ASK_NAME'
  | 'ASK_PHONE'
  | 'CHOOSE_DOCTOR'
  | 'CONFIRM_REGISTRATION'
  | 'STATUS_WAIT'
  | 'CHECK_DOCTORS';

export interface ClientManualState {
  stage: ClientManualStage;
  lang: 'en' | 'hi';
  name?: string;
  phone?: string;
  doctors?: Doctor[];
  selectedDoctor?: Doctor;
}

export interface ClientManualStepResult {
  reply: string;
  intake_stage: string;
  quick_replies?: ManualQuickReply[];
  action?: string;
  action_data?: any;
  state: ClientManualState;
}

export function createClientManualState(): ClientManualState {
  return { stage: 'ASK_LANGUAGE', lang: 'en' };
}

export function buildLanguagePromptStep(): ClientManualStepResult {
  return {
    reply:
      'Welcome to REKOV — Manual Mode (Guided Telegram Flow, no AI required)\n\nPlease choose your language / कृपया अपनी भाषा चुनें:\n1. English\n2. हिंदी (Hindi)',
    intake_stage: 'ASK_LANGUAGE',
    quick_replies: [
      { label: '1. English', value: 'English', variant: 'primary' },
      { label: '2. हिंदी (Hindi)', value: 'Hindi', variant: 'accent' },
    ],
    state: createClientManualState(),
  };
}

function menuReply(lang: 'en' | 'hi'): { reply: string; quick_replies: ManualQuickReply[] } {
  if (lang === 'hi') {
    return {
      reply:
        'REKOV में आपका स्वागत है — मैनुअल गाइडेड मोड\n\n1. बुकिंग (Booking)\n2. मौजूदा स्टेटस देखें (See Existing Status)\n3. डॉक्टर देखें (Check Doctors)',
      quick_replies: [
        { label: '1. बुकिंग', value: '1', variant: 'primary' },
        { label: '2. स्टेटस देखें', value: '2', variant: 'accent' },
        { label: '3. डॉक्टर देखें', value: '3', variant: 'secondary' },
      ],
    };
  }
  return {
    reply:
      'Welcome to REKOV — Manual Guided Mode\n\n1. Booking\n2. See Existing Status\n3. Check Doctors',
    quick_replies: [
      { label: '1. Booking', value: '1', variant: 'primary' },
      { label: '2. See Existing Status', value: '2', variant: 'accent' },
      { label: '3. Check Doctors', value: '3', variant: 'secondary' },
    ],
  };
}

function buildConfirmStep(state: ClientManualState, chosen: Doctor, hi: boolean): ClientManualStepResult {
  state.selectedDoctor = chosen;
  state.stage = 'CONFIRM_REGISTRATION';
  return {
    reply: hi
      ? `पुष्टि करें: नाम **${state.name}**, डॉक्टर **${chosen.name}** (${chosen.room_number}, शुल्क Rs. ${chosen.consultation_fee})। क्या मैं बुकिंग कन्फर्म करूँ?`
      : `Confirm booking for **${state.name}** with **${chosen.name}** (${chosen.room_number}, Fee Rs. ${chosen.consultation_fee})?`,
    intake_stage: 'CONFIRM_REGISTRATION',
    action: 'CONFIRM_REGISTRATION',
    quick_replies: [
      { label: hi ? 'हाँ, कन्फर्म करें' : 'Yes, Confirm', value: 'yes', variant: 'primary' },
      { label: hi ? 'रद्द करें (Main Menu)' : 'Cancel', value: 'main menu', variant: 'danger' },
    ],
    state,
  };
}

function formatRosterCards(docs: Doctor[]) {
  return docs.map((d, idx) => ({
    id: d.id,
    name: d.name,
    department_id: d.department_id,
    department_name: d.specialty || 'Hospital Desk',
    specialty: d.specialty,
    room_number: d.room_number,
    fee: d.consultation_fee,
    fee_display: String(d.consultation_fee),
    wait_minutes: d.estimated_wait_minutes,
    active_queue: 0,
    is_available: d.is_available,
    option_index: idx + 1,
  }));
}

export async function stepClientManualFlow(
  prevState: ClientManualState,
  userText: string,
  sessionId: string,
): Promise<ClientManualStepResult> {
  const txt = (userText || '').trim();
  const low = txt.toLowerCase();
  const state: ClientManualState = { ...prevState };

  if (low === 'main menu' || low === 'menu' || low === '/menu') {
    state.stage = 'MAIN_MENU';
    delete state.selectedDoctor;
    const m = menuReply(state.lang);
    return { ...m, intake_stage: 'MAIN_MENU', state };
  }

  if (state.stage === 'ASK_LANGUAGE') {
    const wantsHindi =
      low === '2' ||
      low === '2. हिंदी (hindi)' ||
      /\bhindi\b/.test(low) ||
      /[\u0900-\u097F]/.test(txt);
    state.lang = wantsHindi ? 'hi' : 'en';
    state.stage = 'MAIN_MENU';
    const m = menuReply(state.lang);
    return {
      ...m,
      action: 'SET_LANGUAGE',
      action_data: {
        speech_lang: wantsHindi ? 'hi-IN' : 'en-IN',
        lang: state.lang,
        label: wantsHindi ? 'Hindi (हिंदी)' : 'English',
      },
      intake_stage: 'MAIN_MENU',
      state,
    };
  }

  const hi = state.lang === 'hi';

  if (state.stage === 'CHECK_DOCTORS') {
    const docs = state.doctors || [];
    const idx = parseInt(txt, 10);
    const chosen =
      (!Number.isNaN(idx) && idx >= 1 && idx <= docs.length && txt === String(idx))
        ? docs[idx - 1]
        : docs.find((d) => low.length >= 3 && d.name.toLowerCase().includes(low));
    if (chosen && chosen.is_available && low !== 'book' && low !== 'booking') {
      state.selectedDoctor = chosen;
      state.stage = 'ASK_NAME';
      return {
        reply: hi
          ? `डॉक्टर **${chosen.name}** चुने गए। कृपया अपना **पूरा नाम** लिखें:`
          : `Selected **${chosen.name}**. Please enter your **full name**:`,
        intake_stage: 'ASK_NAME',
        quick_replies: [{ label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' }],
        state,
      };
    }
    if (low === '1' || low.includes('book')) {
      state.stage = 'ASK_NAME';
      return {
        reply: hi
          ? 'आइए बुकिंग शुरू करते हैं। कृपया अपना **पूरा नाम** लिखें:'
          : "Let's start your booking! Please enter your **full name**:",
        intake_stage: 'ASK_NAME',
        quick_replies: [{ label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' }],
        state,
      };
    }
    state.stage = 'MAIN_MENU';
    return { ...menuReply(state.lang), intake_stage: 'MAIN_MENU', state };
  }

  if (state.stage === 'MAIN_MENU') {
    if (low === '1' || low.includes('book')) {
      state.stage = 'ASK_NAME';
      return {
        reply: hi
          ? 'आइए बुकिंग शुरू करते हैं। कृपया अपना **पूरा नाम** लिखें:'
          : "Let's start your booking! Please enter your **full name**:",
        intake_stage: 'ASK_NAME',
        quick_replies: [{ label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' }],
        state,
      };
    }
    if (low === '2' || low.includes('status')) {
      state.stage = 'STATUS_WAIT';
      return {
        reply: hi
          ? 'कृपया अपना **टोकन नंबर** (जैसे `GEN-101`) या टिकट आईडी लिखें:'
          : 'Please enter your **Token Number** (e.g. `GEN-101`) or Ticket ID:',
        intake_stage: 'STATUS_WAIT_RECEIPT',
        quick_replies: [{ label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' }],
        state,
      };
    }
    try {
      const docs = await fetchDoctors();
      const avail = docs.filter((d) => d.is_available).slice(0, 8);
      state.doctors = avail;
      state.stage = 'CHECK_DOCTORS';
      const lines = avail.map(
        (d, idx) => `${idx + 1}. ${d.name} (${d.specialty}) - ${d.room_number} | Rs. ${d.consultation_fee} | ~${d.estimated_wait_minutes}m`,
      );
      return {
        reply: (lines.length ? lines.join('\n') : 'Doctors loaded.') + (hi ? '\n\nबुक करने के लिए "Booking" चुनें।' : '\n\nChoose "Booking" to proceed.'),
        intake_stage: 'CHECK_DOCTORS_AI',
        action: 'SHOW_DOCTORS_LIST',
        action_data: {
          available: formatRosterCards(avail),
          busy: [],
          unavailable: [],
          showing_all: true,
        },
        quick_replies: [
          { label: hi ? 'बुकिंग शुरू करें' : 'Booking', value: 'book', variant: 'primary' },
          { label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' },
        ],
        state,
      };
    } catch {
      return {
        reply: hi
          ? 'डॉक्टर सूची लोड नहीं हो सकी। कृपया कुछ क्षण बाद पुनः प्रयास करें।'
          : 'Could not reach the live doctor directory yet — server may still be waking up. Please try again in a moment.',
        intake_stage: 'MAIN_MENU',
        quick_replies: menuReply(state.lang).quick_replies,
        state,
      };
    }
  }

  if (state.stage === 'STATUS_WAIT') {
    try {
      const tck: QueueTicket = await getTicketStatus(txt);
      state.stage = 'MAIN_MENU';
      return {
        reply: `Token ${tck.token_number} | ${tck.doctor_name} | Room ${tck.room_number} | Status: ${tck.status}`,
        intake_stage: 'STATUS_ACTIVE',
        action: 'TICKET_STATUS',
        action_data: { ticket: tck },
        quick_replies: menuReply(state.lang).quick_replies,
        state,
      };
    } catch {
      return {
        reply: hi ? 'टिकट नहीं मिला। सही टोकन/आईडी लिखें।' : 'Ticket not found. Please check your Token ID or go to Main Menu.',
        intake_stage: 'STATUS_WAIT_RECEIPT',
        quick_replies: [{ label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' }],
        state,
      };
    }
  }

  if (state.stage === 'ASK_NAME') {
    const cleanName = txt.replace(/\s+/g, ' ').trim();
    const isValidName =
      cleanName.length >= 2 &&
      /[A-Za-z\u0900-\u097F]/.test(cleanName) &&
      !PLACEHOLDER_NAMES.has(cleanName.toLowerCase());
    if (!isValidName) {
      return {
        reply: hi ? 'कृपया अपना सही पूरा नाम लिखें (कम से कम 2 अक्षर)।' : 'Please enter a valid patient name (letters, min 2 characters).',
        intake_stage: 'ASK_NAME',
        quick_replies: [{ label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' }],
        state,
      };
    }
    state.name = cleanName;
    state.stage = 'ASK_PHONE';
    return {
      reply: hi
        ? `धन्यवाद, ${cleanName}! कृपया अपना **10-अंकीय फ़ोन नंबर** लिखें (या Skip करें):`
        : `Thanks, ${cleanName}! Please enter your **10-digit phone number** (or tap Skip):`,
      intake_stage: 'ASK_PHONE',
      quick_replies: [
        { label: hi ? 'छोड़ें (Skip)' : 'Skip Phone', value: 'skip', variant: 'secondary' },
        { label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' },
      ],
      state,
    };
  }

  if (state.stage === 'ASK_PHONE') {
    const digits = txt.replace(/\D/g, '');
    if (low === 'skip') {
      state.phone = '0000000000';
    } else if (digits.length === 10 && new Set(digits.split('')).size > 1) {
      state.phone = digits;
    } else {
      return {
        reply: hi ? 'कृपया सही 10-अंकीय मोबाइल नंबर लिखें या Skip चुनें।' : 'Please enter a valid 10-digit phone number or click Skip.',
        intake_stage: 'ASK_PHONE',
        quick_replies: [{ label: hi ? 'छोड़ें (Skip)' : 'Skip Phone', value: 'skip', variant: 'secondary' }],
        state,
      };
    }
    if (state.selectedDoctor) {
      return buildConfirmStep(state, state.selectedDoctor, hi);
    }
    try {
      const allDocs = await fetchDoctors();
      const avail = allDocs.filter((d) => d.is_available);
      const pool = (avail.length > 0 ? avail : allDocs).slice(0, 6);
      if (pool.length === 0) {
        state.stage = 'MAIN_MENU';
        return {
          reply: hi ? 'अभी कोई डॉक्टर उपलब्ध नहीं मिला। मुख्य मेनू से पुनः प्रयास करें।' : 'No doctors are listed right now. Please try again from Main Menu.',
          intake_stage: 'MAIN_MENU',
          quick_replies: menuReply(state.lang).quick_replies,
          state,
        };
      }
      state.doctors = pool;
      state.stage = 'CHOOSE_DOCTOR';
      const list = pool.map((d, i) => `${i + 1}. ${d.name} (${d.room_number}, Rs. ${d.consultation_fee})`).join('\n');
      return {
        reply: (hi ? 'कृपया डॉक्टर चुनें:\n\n' : 'Please pick a doctor:\n\n') + list,
        intake_stage: 'CHOOSE_DOCTOR',
        quick_replies: [
          ...pool.slice(0, 4).map((d, i) => ({
            label: `${i + 1}. ${d.name}`,
            value: String(i + 1),
            variant: (i === 0 ? 'primary' : 'secondary') as ManualQuickReply['variant'],
          })),
          { label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' },
        ],
        state,
      };
    } catch {
      return {
        reply: hi ? 'डॉक्टर सूची उपलब्ध नहीं हो पाई।' : 'Unable to fetch doctors right now. Please try again shortly.',
        intake_stage: 'MAIN_MENU',
        quick_replies: menuReply(state.lang).quick_replies,
        state,
      };
    }
  }

  if (state.stage === 'CHOOSE_DOCTOR') {
    const docs = state.doctors || [];
    const idx = parseInt(txt, 10);
    const chosen = (!Number.isNaN(idx) && idx >= 1 && idx <= docs.length)
      ? docs[idx - 1]
      : docs.find((d) => d.name.toLowerCase().includes(low));
    if (!chosen) {
      return {
        reply: hi ? 'कृपया सूची से डॉक्टर का नंबर चुनें (जैसे 1)।' : 'Please pick a doctor number from the list (e.g. 1).',
        intake_stage: 'CHOOSE_DOCTOR',
        quick_replies: [
          ...docs.slice(0, 4).map((d, i) => ({ label: `${i + 1}. ${d.name}`, value: String(i + 1), variant: 'secondary' as const })),
          { label: hi ? 'मुख्य मेनू' : 'Main Menu', value: 'main menu', variant: 'secondary' as const },
        ],
        state,
      };
    }
    return buildConfirmStep(state, chosen, hi);
  }

  if (state.stage === 'CONFIRM_REGISTRATION') {
    if (low.includes('yes') || low === 'y' || low.includes('haan') || low.includes('हाँ')) {
      const doc = state.selectedDoctor;
      if (!doc || !state.name) {
        state.stage = 'MAIN_MENU';
        return { ...menuReply(state.lang), intake_stage: 'MAIN_MENU', state };
      }
      try {
        const ticket = await createTicket({
          department_id: doc.department_id || 'dep_gen',
          doctor_id: doc.id,
          combo_package_ids: [],
          patient: {
            national_id: `MANUAL-${Date.now().toString(36).toUpperCase()}`,
            full_name: state.name,
            phone: state.phone || '0000000000',
            age: 30,
            gender: 'Other',
            insurance_member: false,
          },
          payment_method: 'Pay at Desk',
          session_id: sessionId,
        });
        state.stage = 'MAIN_MENU';
        delete state.selectedDoctor;
        return {
          reply: hi
            ? `बुकिंग कन्फर्म! टोकन नंबर: **${ticket.token_number}** | डॉक्टर: **${ticket.doctor_name}** | कमरा: ${ticket.room_number}`
            : `Booking confirmed! Token: **${ticket.token_number}** | Doctor: **${ticket.doctor_name}** | Room: ${ticket.room_number}`,
          intake_stage: 'COMPLETED',
          action: 'BOOK_TICKET',
          action_data: { ...ticket, ticket },
          quick_replies: menuReply(state.lang).quick_replies,
          state,
        };
      } catch (e: any) {
        return {
          reply: `Could not create ticket: ${e?.message || 'server busy'}.`,
          intake_stage: 'MAIN_MENU',
          quick_replies: menuReply(state.lang).quick_replies,
          state,
        };
      }
    }
    state.stage = 'MAIN_MENU';
    delete state.selectedDoctor;
    return { ...menuReply(state.lang), intake_stage: 'MAIN_MENU', state };
  }

  state.stage = 'MAIN_MENU';
  const m = menuReply(state.lang);
  return { ...m, intake_stage: 'MAIN_MENU', state };
}
