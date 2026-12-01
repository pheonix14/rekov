'use client';

import React from 'react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { VitalsPicker } from '@/components/kiosk/VitalsPicker';
import { useKiosk } from '@/contexts/KioskContext';

export default function KioskVitalsPage() {
  const {
    vitals,
    updateVitals,
    submitting,
    isServerReady,
    submitToServer,
    navigateWithTransition,
  } = useKiosk();

  const handleBack = () => {
    navigateWithTransition('/kiosk/doctor', {
      title: 'RETURNING TO DOCTOR SELECTION...',
      subtitle: 'Keeping your triage vitals saved',
      fromStep: 'Vitals',
      toStep: 'Doctor',
      delayMs: 420,
    });
  };

  const skipButton = (
    <button
      onClick={() => submitToServer(true)}
      disabled={submitting || !isServerReady}
      style={{
        padding: '12px 24px',
        background: submitting ? 'rgba(255,255,255,0.03)' : 'transparent',
        border: '1px solid rgba(255,255,255,0.2)',
        color: submitting ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.65)',
        fontFamily: "'Space Grotesk'",
        fontSize: 'clamp(12px, 1.2vw, 15px)',
        fontWeight: 700,
        letterSpacing: '.08em',
        textTransform: 'uppercase',
        cursor: submitting || !isServerReady ? 'not-allowed' : 'pointer',
        transition: 'all 0.15s',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}
    >
      SKIP VITALS
    </button>
  );

  return (
    <KioskShell
      activeStep="vitals"
      maxWidth="100%"
      backLabel="<- BACK"
      nextLabel="COMPLETE CHECK-IN"
      nextDisabled={!isServerReady}
      onBack={handleBack}
      onNext={() => submitToServer(false)}
      extraFooterActions={skipButton}
    >
      <div style={{ textAlign: 'center', marginBottom: 10 }}>
        <h1
          style={{
            fontFamily: "'Bebas Neue'",
            fontSize: 30,
            color: '#ffffff',
            letterSpacing: '.06em',
            margin: 0,
            lineHeight: 1,
            textShadow: '0 2px 12px rgba(0,0,0,0.9)',
          }}
        >
          EXPRESS TRIAGE
        </h1>
        <p
          style={{
            fontFamily: "'Space Grotesk'",
            fontSize: 12,
            color: 'rgba(255, 255, 255, 0.75)',
            margin: '3px 0 0',
          }}
        >
          Tap a vital on the left and enter values using the numpad.
        </p>
      </div>

      <div style={{ width: '100%' }}>
        <VitalsPicker vitals={vitals} onChange={updateVitals} />
      </div>
    </KioskShell>
  );
}
