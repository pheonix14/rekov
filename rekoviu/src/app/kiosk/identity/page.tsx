'use client';

import React from 'react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { PatientIdentity } from '@/components/kiosk/PatientIdentity';
import { useKiosk } from '@/contexts/KioskContext';

export default function KioskIdentityPage() {
  const {
    patientName,
    patientPhone,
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

  return (
    <KioskShell
      activeStep="identity"
      maxWidth="100%"
      backLabel="<- HOME"
      nextLabel="CONTINUE ->"
      nextDisabled={!isIdentityComplete}
      onBack={goHomeAndReset}
      onNext={handleNext}
    >
      <div style={{ width: '100%' }}>
        <PatientIdentity
          name={patientName}
          phone={patientPhone}
          onChange={updateIdentity}
        />
      </div>
    </KioskShell>
  );
}
