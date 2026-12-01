'use client';

import React, { Suspense } from 'react';
import { KioskProvider } from '@/contexts/KioskContext';
import { KioskTransitionOverlay } from '@/components/kiosk/KioskTransitionOverlay';

export default function KioskLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense
      fallback={
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
            fontFamily: "'Space Grotesk', sans-serif",
          }}
        >
          Loading Kiosk Session...
        </div>
      }
    >
      <KioskProvider>
        <KioskTransitionOverlay />
        {children}
      </KioskProvider>
    </Suspense>
  );
}
