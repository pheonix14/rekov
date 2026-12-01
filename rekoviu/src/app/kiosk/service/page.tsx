'use client';

import React from 'react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { CategoryNav } from '@/components/kiosk/CategoryNav';
import { useKiosk } from '@/contexts/KioskContext';

export default function KioskServicePage() {
  const {
    departments,
    selectedDepId,
    selectDepartment,
    getSelectedDepartment,
    isIdentityComplete,
    isServiceComplete,
    navigateWithTransition,
  } = useKiosk();

  const selectedDept = getSelectedDepartment();

  const handleBack = () => {
    navigateWithTransition('/kiosk/identity', {
      title: 'RETURNING TO IDENTITY...',
      subtitle: 'Preserving your entered information',
      fromStep: 'Service',
      toStep: 'Identity',
      delayMs: 420,
    });
  };

  const handleNext = () => {
    if (!isServiceComplete) return;
    navigateWithTransition('/kiosk/doctor', {
      title: 'RECORDING DEPARTMENT...',
      subtitle: `Locking ${selectedDept?.name || 'selected department'} and loading specialists`,
      fromStep: 'Service',
      toStep: 'Doctor',
      recordStep: 'service',
    });
  };

  return (
    <KioskShell
      activeStep="service"
      maxWidth="min(1300px, 95vw)"
      backLabel="<- BACK"
      nextLabel="CONTINUE ->"
      nextDisabled={!isServiceComplete}
      onBack={handleBack}
      onNext={handleNext}
    >
      {!isIdentityComplete && (
        <div
          style={{
            marginBottom: 20,
            padding: '12px 18px',
            borderRadius: 12,
            background: 'rgba(255, 152, 0, 0.12)',
            border: '1px solid rgba(255, 152, 0, 0.5)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 14, color: '#ffcc80' }}>
            Patient name &amp; phone have not been recorded yet.
          </span>
          <button
            onClick={handleBack}
            style={{
              padding: '6px 14px',
              background: '#FF9800',
              color: '#000',
              border: 'none',
              borderRadius: 8,
              fontFamily: "'Space Grotesk'",
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            FILL IDENTITY FIRST
          </button>
        </div>
      )}

      <div>
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <h1
            style={{
              fontFamily: "'Bebas Neue'",
              fontSize: 40,
              color: '#ffffff',
              letterSpacing: '.06em',
              textShadow: '0 2px 12px rgba(0,0,0,0.9)',
            }}
          >
            SELECT A SERVICE
          </h1>
          <p
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(15px, 1.6vw, 19px)',
              color: 'rgba(255, 255, 255, 0.88)',
              marginTop: 8,
              textShadow: '0 1px 6px rgba(0,0,0,0.8)',
            }}
          >
            Choose the medical department you need today.
          </p>
        </div>
        <CategoryNav
          departments={departments}
          selectedId={selectedDepId}
          onSelect={selectDepartment}
        />
      </div>
    </KioskShell>
  );
}
