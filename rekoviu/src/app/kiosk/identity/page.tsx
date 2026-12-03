'use client';

import React from 'react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { PatientIdentity } from '@/components/kiosk/PatientIdentity';
import { useKiosk } from '@/contexts/KioskContext';

export default function KioskIdentityPage() {
  const {
    patientName,
    patientPhone,
    phoneSkipped,
    skipPhone,
    scanAutofillMeta,
    updateIdentity,
    isIdentityComplete,
    navigateWithTransition,
    goHomeAndReset,
  } = useKiosk();

  const handleNext = () => {
    if (!isIdentityComplete) return;
    navigateWithTransition('/kiosk/details', {
      title: 'RECORDING PATIENT IDENTITY...',
      subtitle: `Saving profile for ${patientName} and loading age, gender & documents`,
      fromStep: 'Identity',
      toStep: 'Details',
      recordStep: 'identity',
    });
  };

  const skipPhoneButton = !phoneSkipped && !patientPhone ? (
    <button
      type="button"
      onClick={() => skipPhone(true)}
      style={{
        padding: '10px 18px',
        background: 'transparent',
        border: '1px solid rgba(255,255,255,0.22)',
        color: 'rgba(255,255,255,0.75)',
        fontFamily: "'Space Grotesk'",
        fontSize: 'clamp(12px, 1.1vw, 13.5px)',
        fontWeight: 700,
        letterSpacing: '.08em',
        textTransform: 'uppercase',
        cursor: 'pointer',
        borderRadius: 6,
        whiteSpace: 'nowrap',
      }}
    >
      SKIP PHONE
    </button>
  ) : phoneSkipped ? (
    <button
      type="button"
      onClick={() => skipPhone(false)}
      style={{
        padding: '10px 18px',
        background: 'rgba(48, 209, 88, 0.12)',
        border: '1px solid rgba(48, 209, 88, 0.45)',
        color: '#86efac',
        fontFamily: "'Space Grotesk'",
        fontSize: 'clamp(12px, 1.1vw, 13.5px)',
        fontWeight: 700,
        letterSpacing: '.08em',
        textTransform: 'uppercase',
        cursor: 'pointer',
        borderRadius: 6,
        whiteSpace: 'nowrap',
      }}
    >
      PHONE SKIPPED • ENTER
    </button>
  ) : undefined;

  return (
    <KioskShell
      activeStep="identity"
      maxWidth="100%"
      backLabel="<- HOME"
      nextLabel="CONTINUE ->"
      nextDisabled={!isIdentityComplete}
      onBack={goHomeAndReset}
      onNext={handleNext}
      extraFooterActions={skipPhoneButton}
    >
      <div style={{ width: '100%' }}>
        <PatientIdentity
          name={patientName}
          phone={patientPhone}
          onChange={updateIdentity}
          phoneSkipped={phoneSkipped}
          onSkipPhone={skipPhone}
          scanAutofill={scanAutofillMeta}
          onSubmit={handleNext}
        />
      </div>
    </KioskShell>
  );
}
