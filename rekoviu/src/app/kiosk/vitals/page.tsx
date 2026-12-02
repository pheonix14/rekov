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
    transition,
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
    });
  };

  const skipButton = (
    <button
      onClick={() => submitToServer(true)}
      disabled={submitting || transition.active || !isServerReady}
      style={{
        padding: '10px 20px',
        background: submitting || transition.active ? 'rgba(255,255,255,0.03)' : 'transparent',
        border: '1px solid rgba(255,255,255,0.2)',
        color: submitting || transition.active ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.65)',
        fontFamily: "'Space Grotesk'",
        fontSize: 'clamp(12px, 1.15vw, 14px)',
        fontWeight: 700,
        letterSpacing: '.08em',
        textTransform: 'uppercase',
        cursor: submitting || transition.active || !isServerReady ? 'not-allowed' : 'pointer',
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
      <div style={{ textAlign: 'center', marginBottom: 4 }}>
        <h1
          style={{
            fontFamily: "'Bebas Neue'",
            fontSize: 25,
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
            fontSize: 11.5,
            color: 'rgba(255, 255, 255, 0.75)',
            margin: '1px 0 0',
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
