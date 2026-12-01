'use client';

import React, { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useKiosk } from '@/contexts/KioskContext';

export default function KioskEntryPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { sessionId } = useKiosk();

  useEffect(() => {
    if (!sessionId) return;
    const view = searchParams?.get('view');
    const target = view === 'map' ? '/kiosk/map' : '/kiosk/identity';
    router.replace(`${target}?session=${sessionId}`);
  }, [sessionId, searchParams, router]);

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 16,
      }}
    >
      <div
        style={{
          width: 52,
          height: 52,
          borderRadius: '50%',
          border: '3px solid rgba(255,255,255,0.12)',
          borderTopColor: '#D91636',
          animation: 'spin 0.8s linear infinite',
        }}
      />
      <div
        style={{
          fontFamily: "'Bebas Neue', sans-serif",
          fontSize: 28,
          letterSpacing: '.1em',
          color: '#fff',
        }}
      >
        INITIALIZING KIOSK SESSION...
      </div>
      <div
        style={{
          fontFamily: "'Space Grotesk', sans-serif",
          fontSize: 13,
          color: 'rgba(255,255,255,0.6)',
        }}
      >
        Preparing patient check-in pipeline
      </div>
    </main>
  );
}
