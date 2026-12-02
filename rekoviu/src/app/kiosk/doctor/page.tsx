'use client';

import React from 'react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { DoctorCard } from '@/components/kiosk/DoctorCard';
import { ComboCart } from '@/components/kiosk/ComboCart';
import { useKiosk } from '@/contexts/KioskContext';

export default function KioskDoctorPage() {
  const {
    combos,
    departments,
    selectedDepId,
    selectedDocId,
    selectDoctor,
    selectedCombos,
    toggleCombo,
    getFilteredDoctors,
    getSelectedDoctor,
    getBaseFee,
    getTotalFee,
    scanAutofillMeta,
    navigateWithTransition,
  } = useKiosk();

  const selectedDoc = getSelectedDoctor();
  const matchedDept = departments.find((d) => d.id === selectedDepId);

  const handleBack = () => {
    navigateWithTransition('/kiosk/service', {
      title: 'RETURNING TO SERVICES...',
      subtitle: 'Keeping your doctor & add-on selections saved',
      fromStep: 'Doctor',
      toStep: 'Service',
    });
  };

  const handleNext = () => {
    navigateWithTransition('/kiosk/vitals', {
      title: 'RECORDING DOCTOR & LABS...',
      subtitle: `Saved ${selectedDoc?.name || 'Duty Specialist'} (${selectedCombos.length} add-ons) · Loading triage vitals`,
      fromStep: 'Doctor',
      toStep: 'Vitals',
      recordStep: 'doctor',
    });
  };

  return (
    <KioskShell
      activeStep="doctor"
      maxWidth="min(1560px, 96vw)"
      backLabel="<- BACK"
      nextLabel="CONTINUE ->"
      onBack={handleBack}
      onNext={handleNext}
    >
      {(scanAutofillMeta?.autoFilledDoctor || scanAutofillMeta?.autoFilledDept) && (matchedDept || selectedDoc) && (
        <div
          style={{
            marginBottom: 10,
            padding: '8px 14px',
            borderRadius: 12,
            background: 'rgba(48, 209, 88, 0.12)',
            border: '1px solid rgba(48, 209, 88, 0.45)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: '#86efac', fontWeight: 700 }}>
            Matched from scanned document:
            {matchedDept ? ` ${matchedDept.name}` : ''}
            {selectedDoc ? ` • ${selectedDoc.name} (${selectedDoc.room_number})` : ''}
          </span>
        </div>
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(460px, 1fr))',
          gap: 18,
          alignItems: 'start',
          width: '100%',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <h2
            style={{
              fontFamily: "'Bebas Neue'",
              fontSize: 24,
              color: '#ffffff',
              letterSpacing: '.06em',
              margin: '0 0 2px',
              lineHeight: 1.02,
              textShadow: '0 2px 8px rgba(0,0,0,0.8)',
            }}
          >
            SELECT A DOCTOR
          </h2>
          <p
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(12px, 1.15vw, 14px)',
              color: 'rgba(255, 255, 255, 0.82)',
              marginBottom: 6,
            }}
          >
            Choose your doctor or proceed with the duty specialist for fastest triage.
          </p>

          <button
            onClick={() => selectDoctor(null)}
            style={{
              width: '100%',
              padding: '10px 16px',
              textAlign: 'left',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background:
                selectedDocId === null
                  ? 'rgba(217,22,54,.25)'
                  : 'rgba(12, 13, 18, 0.94)',
              border: `2px solid ${
                selectedDocId === null ? '#D91636' : 'rgba(255,255,255,0.18)'
              }`,
              borderRadius: 12,
              boxShadow:
                selectedDocId === null
                  ? '0 4px 20px rgba(217, 22, 54, 0.35)'
                  : '0 4px 16px rgba(0,0,0,0.6)',
              backdropFilter: 'blur(16px)',
              color: '#ffffff',
              fontFamily: "'Space Grotesk'",
              cursor: 'pointer',
              marginBottom: 10,
              transition: 'all 0.2s ease',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <div
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: '50%',
                  border: `2px solid ${
                    selectedDocId === null ? '#D91636' : 'rgba(255,255,255,0.3)'
                  }`,
                  background: selectedDocId === null ? '#D91636' : 'transparent',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#fff',
                  fontSize: 14,
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                {selectedDocId === null ? '\u2713' : ''}
              </div>
              <div>
                <div style={{ fontSize: 'clamp(16px, 1.7vw, 20px)', fontWeight: 700 }}>
                  Next Available Duty Specialist
                </div>
                <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', marginTop: 2 }}>
                  Fastest Queue · Immediate Care · Total est. ₹{getTotalFee()}
                </div>
              </div>
            </div>
            <span
              style={{
                fontSize: 13,
                fontWeight: 700,
                color: '#ff8a9e',
                background: 'rgba(217, 22, 54, 0.14)',
                border: '1px solid rgba(217, 22, 54, 0.45)',
                padding: '4px 12px',
                borderRadius: 20,
              }}
            >
              Wait: ~5m
            </span>
          </button>

          {getFilteredDoctors().map((doc) => (
            <DoctorCard
              key={doc.id}
              doctor={doc}
              isSelected={selectedDocId === doc.id}
              onSelect={selectDoctor}
            />
          ))}
        </div>

        <div style={{ width: '100%' }}>
          <ComboCart
            combos={combos}
            selectedComboIds={selectedCombos}
            onToggleCombo={toggleCombo}
            baseFee={getBaseFee()}
          />
        </div>
      </div>
    </KioskShell>
  );
}
