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
    navigateWithTransition('/kiosk/details', {
      title: 'RETURNING TO DETAILS...',
      subtitle: 'Preserving your selected department',
      fromStep: 'Service',
      toStep: 'Details',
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
      maxWidth="min(1560px, 96vw)"
      backLabel="<- BACK"
      nextLabel="CONTINUE ->"
      nextDisabled={!isServiceComplete}
      onBack={handleBack}
      onNext={handleNext}
    >
      {!isIdentityComplete && (
        <div
          style={{
            marginBottom: 10,
            padding: '8px 14px',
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
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: '#ffcc80' }}>
            Patient name &amp; phone have not been recorded yet.
          </span>
          <button
            onClick={() =>
              navigateWithTransition('/kiosk/identity', {
                title: 'RETURNING TO IDENTITY...',
                subtitle: 'Enter patient name and phone',
                fromStep: 'Service',
                toStep: 'Identity',
              })
            }
            style={{
              padding: '5px 12px',
              background: '#FF9800',
              color: '#000',
              border: 'none',
              borderRadius: 8,
              fontFamily: "'Space Grotesk'",
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            FILL IDENTITY FIRST
          </button>
        </div>
      )}

      <div>
        <div style={{ textAlign: 'center', marginBottom: 6 }}>
          <h1
            style={{
              fontFamily: "'Bebas Neue'",
              fontSize: 28,
              color: '#ffffff',
              letterSpacing: '.06em',
              margin: 0,
              lineHeight: 1.02,
              textShadow: '0 2px 12px rgba(0,0,0,0.9)',
            }}
          >
            SELECT A SERVICE
          </h1>
          <p
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(12px, 1.15vw, 14px)',
              color: 'rgba(255, 255, 255, 0.85)',
              marginTop: 2,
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
