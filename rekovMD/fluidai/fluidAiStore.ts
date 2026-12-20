import { getApiBase } from '@/services/api';

export interface FluidAiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source?: string;
  timestamp: string;
  domain?: string;
  tickets?: Array<Record<string, any>>;
  doctors?: Array<Record<string, any>>;
}

export interface FluidAiThread {
  id: string;
  title: string;
  domain: string;
  modelId: string;
  updatedAt: number;
  messages: FluidAiMessage[];
}

export interface FluidAiModelOption {
  id: string;
  label: string;
  provider: string;
  tier: string;
  configured: boolean;
  available: boolean;
  warm: boolean;
  selected: boolean;
}

export interface FluidAiStoreState {
  activeSessionId: string;
  selectedModelId: string;
  sessions: FluidAiThread[];
  updatedAt: number;
}

export type FluidFolderId = 'files' | 'scanner';

export const FLUID_OPEN_AGENT_EVENT = 'rekovmd:fluidai-open-agent';
export const FLUID_OPEN_FOLDER_EVENT = 'rekovmd:fluidai-open-folder';
export const FLUID_DATA_MUTATED_EVENT = 'rekovmd:fluidai-data-mutated';
export const FLUID_PRINT_BILL_EVENT = 'rekovmd:fluidai-print-bill';
export const FLUID_NAVIGATE_HOME_EVENT = 'rekovmd:fluidai-go-home';

const STORAGE_KEY = 'rekovmd_fluidai_state_v1';
const CHANNEL_NAME = 'rekovmd_fluidai_v1';

export function detectActiveDomain(): 'doctor-desk' | 'receptionist' | 'portal' {
  if (typeof window === 'undefined') return 'portal';
  const hash = window.location.hash || '';
  if (hash.startsWith('#/doctor')) return 'doctor-desk';
  if (hash.startsWith('#/receptionist')) return 'receptionist';
  return 'portal';
}

export function nowClockLabel(): string {
  try {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'Now';
  }
}

export function createThread(domain = detectActiveDomain(), modelId = 'auto'): FluidAiThread {
  const id = `fl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    title: domain === 'doctor-desk' ? 'Doctor Consult Thread' : 'Hospital Query Thread',
    domain,
    modelId,
    updatedAt: Date.now(),
    messages: [
      {
        id: `msg_init_${Date.now()}`,
        role: 'assistant',
        content:
          domain === 'doctor-desk'
            ? 'Ask Agent is ready. Ask about active patients, attached docs, waiting queues, or live rosters.'
            : 'Ask Agent is ready across all clinic records, CSV backups, doctor schedules, and queues.',
        source: 'fluidai:ready',
        timestamp: nowClockLabel(),
        domain,
      },
    ],
  };
}

export function readLocalFluidState(): FluidAiStoreState {
  const fallbackThread = createThread();
  if (typeof window === 'undefined') {
    return {
      activeSessionId: fallbackThread.id,
      selectedModelId: 'auto',
      sessions: [fallbackThread],
      updatedAt: fallbackThread.updatedAt,
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.sessions) && parsed.sessions.length > 0) {
        return {
          activeSessionId: String(parsed.activeSessionId || parsed.sessions[0].id),
          selectedModelId: String(parsed.selectedModelId || 'auto'),
          sessions: parsed.sessions,
          updatedAt: Number(parsed.updatedAt || Date.now()),
        };
      }
    }
  } catch {}
  return {
    activeSessionId: fallbackThread.id,
    selectedModelId: 'auto',
    sessions: [fallbackThread],
    updatedAt: 0,
  };
}

let sharedChannel: BroadcastChannel | null = null;
function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

export function broadcastFluidState(next: FluidAiStoreState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  const ch = getBroadcastChannel();
  if (ch) {
    try {
      ch.postMessage({ type: 'FLUIDAI_STATE_SYNC', payload: next });
    } catch {}
  }
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'FLUIDAI_STATE_SYNC', payload: next }, '*');
    }
  } catch {}
}

export function subscribeFluidBroadcast(onState: (next: FluidAiStoreState) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handleStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue);
        if (parsed && Array.isArray(parsed.sessions)) onState(parsed);
      } catch {}
    }
  };
  const handleMessage = (ev: MessageEvent) => {
    if (ev?.data?.type === 'FLUIDAI_STATE_SYNC' && ev.data?.payload?.sessions) {
      onState(ev.data.payload);
    }
  };
  window.addEventListener('storage', handleStorage);
  window.addEventListener('message', handleMessage);
  const ch = getBroadcastChannel();
  if (ch) {
    ch.addEventListener('message', handleMessage as EventListener);
  }
  return () => {
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('message', handleMessage);
    if (ch) ch.removeEventListener('message', handleMessage as EventListener);
  };
}

export async function fetchFluidRemoteState(): Promise<FluidAiStoreState | null> {
  try {
    const res = await fetch(`${getApiBase()}/ai/fluid-state`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && Array.isArray(data.sessions) && data.sessions.length > 0) {
      return {
        activeSessionId: String(data.activeSessionId || data.sessions[0].id),
        selectedModelId: String(data.selectedModelId || 'auto'),
        sessions: data.sessions,
        updatedAt: Number(data.updatedAt || 0),
      };
    }
  } catch {}
  return null;
}

export async function pushFluidRemoteState(state: FluidAiStoreState): Promise<void> {
  try {
    await fetch(`${getApiBase()}/ai/fluid-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
  } catch {}
}

export async function fetchFluidModels(): Promise<{
  active_model: string;
  ai_mode: string;
  models: FluidAiModelOption[];
}> {
  const res = await fetch(`${getApiBase()}/ai/models`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Model catalog failed (${res.status})`);
  return await res.json();
}

export async function selectFluidModelRemote(modelId: string): Promise<{
  active_model: string;
  ai_mode: string;
  models: FluidAiModelOption[];
}> {
  const res = await fetch(`${getApiBase()}/ai/models/select`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model_id: modelId }),
  });
  if (!res.ok) throw new Error(`Failed to select model (${res.status})`);
  return await res.json();
}

export function openFluidAskAgent(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FLUID_OPEN_AGENT_EVENT));
  }
}

export function openFluidFolderManager(folder: FluidFolderId): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FLUID_OPEN_FOLDER_EVENT, { detail: { folder } }));
  }
}

export function dispatchFluidDataMutated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FLUID_DATA_MUTATED_EVENT));
  }
}

export function openPrintableFinalBill(billData: Record<string, any>): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FLUID_PRINT_BILL_EVENT, { detail: billData }));
  }
}

export function navigateToEmptyHomeView(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FLUID_NAVIGATE_HOME_EVENT));
  }
}
