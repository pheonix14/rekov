import type { StaffRole, StaffSession } from '../types';
export type { StaffRole, StaffSession } from '../types';

export type RekovmdHashRoute = '#/login' | '#/doctor-desk' | '#/doctor-desk/page2' | '#/receptionist';

export interface AuthLoginResult {
  token: string;
  role: string;
  user_id: string;
  name: string;
}

const VALID_ROLES = new Set<StaffRole>(['DOCTOR', 'RECEPTIONIST']);

export function isValidStaffSession(session: StaffSession | null | undefined): session is StaffSession {
  if (!session) return false;
  if (!session.token || !String(session.token).trim()) return false;
  return VALID_ROLES.has(session.role);
}

/**
 * Resolve any incoming URL hash against the active staff session,
 * failing closed to #/login when unauthenticated or corrupted,
 * and isolating roles to their own workspace desk.
 */
export function resolveHashRoute(
  hash: string,
  session: StaffSession | null | undefined,
): RekovmdHashRoute {
  if (!isValidStaffSession(session)) {
    return '#/login';
  }
  const roleRoute: RekovmdHashRoute =
    session.role === 'DOCTOR' ? '#/doctor-desk' : '#/receptionist';
  const normalized = (hash || '').trim().split('?')[0].toLowerCase();
  if (
    session.role === 'DOCTOR' &&
    (normalized === '#/doctor-desk/page2' || normalized === '#/doctor-desk/complete')
  ) {
    return '#/doctor-desk/page2';
  }
  if (normalized === '#/doctor-desk' || normalized === '#/receptionist') {
    return roleRoute;
  }
  return roleRoute;
}

export function readStaffSession(): StaffSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const token = (window.localStorage.getItem('auth_token') || '').trim();
    const role = (window.localStorage.getItem('user_role') || '').trim().toUpperCase() as StaffRole;
    const userId = (window.localStorage.getItem('user_id') || '').trim();
    const userName = (window.localStorage.getItem('user_name') || '').trim();
    if (!token || !VALID_ROLES.has(role)) return null;
    return { token, role, userId, userName };
  } catch {
    return null;
  }
}

export function saveStaffSession(res: AuthLoginResult): StaffSession {
  const normalizedRole = String(res.role || '').trim().toUpperCase();
  if (!res.token || (normalizedRole !== 'DOCTOR' && normalizedRole !== 'RECEPTIONIST')) {
    throw new Error('Invalid staff authentication response');
  }
  const session: StaffSession = {
    token: String(res.token).trim(),
    role: normalizedRole as StaffRole,
    userId: String(res.user_id || '').trim(),
    userName: String(res.name || '').trim(),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem('auth_token', session.token);
      window.localStorage.setItem('user_role', session.role);
      window.localStorage.setItem('user_id', session.userId);
      window.localStorage.setItem('user_name', session.userName);
      window.dispatchEvent(new Event('rekovmd-session-change'));
    } catch {}
  }
  return session;
}

export function clearStaffSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem('auth_token');
    window.localStorage.removeItem('user_role');
    window.localStorage.removeItem('user_id');
    window.localStorage.removeItem('user_name');
    window.dispatchEvent(new Event('rekovmd-session-change'));
  } catch {}
}

export function getStaffHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const session = readStaffSession();
  if (session) {
    headers['X-Staff-Role'] = session.role;
    headers['Authorization'] = `Bearer ${session.token}`;
  }
  return headers;
}
