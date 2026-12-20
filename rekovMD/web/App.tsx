import React, { useEffect, useState } from 'react';
import { CurrencyProvider } from './services/currency';
import {
  clearStaffSession,
  readStaffSession,
  resolveHashRoute,
  type RekovmdHashRoute,
  type StaffSession,
} from './services/auth';
import { LoginView } from './components/LoginView';
import DoctorDeskView from '../doctor/DoctorDeskView';
import ReceptionistDeskView from '../receptionist/ReceptionistDeskView';
import { FluidAiDock } from '@fluidai/FluidAiDock';

function syncRoute(session: StaffSession | null): RekovmdHashRoute {
  const rawHash = typeof window !== 'undefined' ? window.location.hash : '#/login';
  const nextRoute = resolveHashRoute(rawHash, session);
  if (typeof window !== 'undefined' && window.location.hash !== nextRoute) {
    window.location.hash = nextRoute;
  }
  return nextRoute;
}

export const App: React.FC = () => {
  const [session, setSession] = useState<StaffSession | null>(() => readStaffSession());
  const [route, setRoute] = useState<RekovmdHashRoute>(() => syncRoute(readStaffSession()));

  useEffect(() => {
    const refresh = () => {
      const current = readStaffSession();
      setSession(current);
      setRoute(syncRoute(current));
    };
    refresh();
    window.addEventListener('hashchange', refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('rekovmd-session-change', refresh);
    return () => {
      window.removeEventListener('hashchange', refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('rekovmd-session-change', refresh);
    };
  }, []);

  const handleSignOut = () => {
    clearStaffSession();
    setSession(null);
    window.location.hash = '#/login';
    setRoute('#/login');
  };

  return (
    <CurrencyProvider>
      <FluidAiDock showBackground={true} showFolders={Boolean(session && route !== '#/login')} />
      {(route === '#/doctor-desk' || route === '#/doctor-desk/page2') && session?.role === 'DOCTOR' ? (
        <DoctorDeskView
          onSignOut={handleSignOut}
          initialSection={route === '#/doctor-desk/page2' ? 'page2' : 'queue'}
        />
      ) : route === '#/receptionist' && session?.role === 'RECEPTIONIST' ? (
        <ReceptionistDeskView onSignOut={handleSignOut} />
      ) : (
        <LoginView
          onSuccess={() => {
            const current = readStaffSession();
            setSession(current);
            const target = resolveHashRoute('', current);
            window.location.hash = target;
            setRoute(target);
          }}
        />
      )}
    </CurrencyProvider>
  );
};

export default App;
