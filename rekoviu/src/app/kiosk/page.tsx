'use client';

import React, { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useKiosk } from '@/contexts/KioskContext';

export default function KioskEntryPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { sessionId } = useKiosk();

  useEffect(() => {
    try {
      router.prefetch('/kiosk/identity/');
      router.prefetch('/kiosk/details/');
      router.prefetch('/kiosk/service/');
      router.prefetch('/kiosk/doctor/');
      router.prefetch('/kiosk/vitals/');
      router.prefetch('/kiosk/map/');
    } catch {}
  }, [router]);

  useEffect(() => {
    if (!sessionId) return;
    const view = searchParams?.get('view');
    const target = view === 'map' ? '/kiosk/map/' : '/kiosk/identity/';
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
        padding: 20,
      }}
    >
      <style>{`
        @keyframes kioskInitBar {
          0% { width: 12%; }
          55% { width: 76%; }
          100% { width: 96%; }
        }
      `}</style>
      <div
        style={{
          width: 'min(420px, 90vw)',
          background: 'rgba(12, 13, 18, 0.96)',
          border: '1.5px solid rgba(217, 22, 54, 0.4)',
          borderRadius: 18,
          padding: '28px 26px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 14,
          boxShadow: '0 20px 56px rgba(0,0,0,0.8)',
        }}
      >
        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: '50%',
            border: '3px solid rgba(255,255,255,0.12)',
            borderTopColor: '#D91636',
            animation: 'spin 0.7s linear infinite',
          }}
        />
        <div
          style={{
            fontFamily: "'Bebas Neue', sans-serif",
            fontSize: 28,
            letterSpacing: '.1em',
            color: '#fff',
            textAlign: 'center',
          }}
        >
          INITIALIZING KIOSK SESSION...
        </div>
        <div
          style={{
            width: '100%',
            height: 12,
            borderRadius: 8,
            background: 'rgba(0,0,0,0.72)',
            border: '1px solid rgba(255,255,255,0.15)',
            padding: 2,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              height: '100%',
              borderRadius: 6,
              background: 'linear-gradient(90deg, #D91636, #ff4757)',
              boxShadow: '0 0 12px rgba(217,22,54,0.65)',
              animation: 'kioskInitBar 0.9s cubic-bezier(0.16, 1, 0.3, 1) forwards',
            }}
          />
        </div>
        <div
          style={{
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 13,
            color: 'rgba(255,255,255,0.68)',
          }}
        >
          Preparing patient check-in pipeline
        </div>
      </div>
    </main>
  );
}
