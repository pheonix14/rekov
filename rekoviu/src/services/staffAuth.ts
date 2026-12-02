export type StaffRole = 'RECEPTIONIST' | 'DOCTOR' | null;

/** Resolve active staff role from localStorage or current route pathname. */
export function readStaffRole(pathname?: string | null): StaffRole {
  try {
    const stored = typeof window !== 'undefined' ? window.localStorage.getItem('user_role') : null;
    if (stored === 'RECEPTIONIST' || (pathname && pathname.startsWith('/receptionist'))) {
      return 'RECEPTIONIST';
    }
    if (stored === 'DOCTOR' || (pathname && pathname.startsWith('/doctor-desk'))) {
      return 'DOCTOR';
    }
  } catch {
    if (pathname && pathname.startsWith('/receptionist')) return 'RECEPTIONIST';
    if (pathname && pathname.startsWith('/doctor-desk')) return 'DOCTOR';
  }
  return null;
}

/** Clear staff authentication keys and return redirect target if on a protected desk route. */
export function clearStaffSession(
  pathname?: string | null,
  previousRole?: StaffRole,
): string | null {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem('auth_token');
      window.localStorage.removeItem('user_role');
      window.localStorage.removeItem('user_id');
      window.localStorage.removeItem('user_name');
      window.dispatchEvent(new Event('mediverse-role-change'));
    }
  } catch {}
  if (pathname && pathname.startsWith('/receptionist')) return '/';
  if (previousRole === 'DOCTOR' || (pathname && pathname.startsWith('/doctor-desk'))) return '/login';
  return null;
}
