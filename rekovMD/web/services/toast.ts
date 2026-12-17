export interface ToastPayload {
  id: string;
  text: string;
  kind?: 'ok' | 'info' | 'err';
}

const TOAST_EVENT = 'rekovmd-toast';

export function emitToast(text: string, kind: 'ok' | 'info' | 'err' = 'ok'): void {
  if (typeof window === 'undefined') return;
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  window.dispatchEvent(new CustomEvent<ToastPayload>(TOAST_EVENT, { detail: { id, text, kind } }));
}

export function subscribeToasts(handler: (toast: ToastPayload) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const detail = (ev as CustomEvent<ToastPayload>).detail;
    if (detail?.text) handler(detail);
  };
  window.addEventListener(TOAST_EVENT, listener);
  return () => window.removeEventListener(TOAST_EVENT, listener);
}

export async function copyToClipboardWithToast(value: string, label = 'Value'): Promise<boolean> {
  if (!value || typeof navigator === 'undefined' || !navigator.clipboard) {
    emitToast(`Clipboard unavailable for ${label}`, 'err');
    return false;
  }
  try {
    await navigator.clipboard.writeText(value);
    emitToast(`Copied ${label}: ${value}`, 'ok');
    return true;
  } catch {
    emitToast(`Failed to copy ${label}`, 'err');
    return false;
  }
}
