'use client';

import React, { useState } from 'react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { useKiosk } from '@/contexts/KioskContext';
import { useCurrency } from '@/contexts/CurrencyContext';

const HOSPITAL_ZONES = [
  { id: 'lobby', code: 'KIOSK', title: 'Main Lobby & Check-In', room: 'Ground Hall', x: 8, y: 66, w: 26, h: 26, depId: null },
  { id: 'gen', code: 'GEN', title: 'General Medicine', room: 'Room 101', x: 8, y: 12, w: 26, h: 36, depId: 'dep_gen' },
  { id: 'card', code: 'CARD', title: 'Cardiology Wing', room: 'Room 204', x: 38, y: 12, w: 26, h: 36, depId: 'dep_card' },
  { id: 'ortho', code: 'ORTH', title: 'Orthopedics Wing', room: 'Room 108', x: 68, y: 12, w: 24, h: 36, depId: 'dep_ortho' },
  { id: 'ped', code: 'PED', title: 'Pediatrics Zone', room: 'Room 112', x: 38, y: 66, w: 26, h: 26, depId: 'dep_ped' },
  { id: 'lab', code: 'LAB', title: 'Diagnostics & Vitals Lab', room: 'Lab Bay A', x: 68, y: 66, w: 24, h: 26, depId: 'lab' },
];

export default function KioskMapPage() {
  const {
    sessionId,
    patientName,
    patientPhone,
    patientAge,
    patientGender,
    attachedDocs,
    selectedDepId,
    selectedCombos,
    combos,
    vitals,
    savedAt,
    getSelectedDepartment,
    getSelectedDoctor,
    getTotalFee,
    isIdentityComplete,
    isDetailsComplete,
    isServiceComplete,
    isDoctorComplete,
    isVitalsComplete,
    isServerReady,
    buildServerPayload,
    navigateWithTransition,
    submitToServer,
    submitting,
  } = useKiosk();
  const { formatPrice } = useCurrency();
  const [showJson, setShowJson] = useState(false);

  const selectedDept = getSelectedDepartment();
  const selectedDoc = getSelectedDoctor();
  const selectedComboNames = combos
    .filter((c) => selectedCombos.includes(c.id))
    .map((c) => c.title);

  const journeyNodes = [
    {
      num: '01',
      title: 'Identity Page',
      route: '/kiosk/identity',
      status: isIdentityComplete ? 'RECORDED' : 'REQUIRED',
      unlocked: true,
      color: isIdentityComplete ? '#30d158' : '#D91636',
      details: isIdentityComplete
        ? `${patientName} · ${patientPhone}`
        : 'Enter Full Name & Phone Number',
      timestamp: savedAt.identity,
    },
    {
      num: '02',
      title: 'Details & Docs Page',
      route: '/kiosk/details',
      status: isDetailsComplete ? 'RECORDED' : isIdentityComplete ? 'REQUIRED' : 'LOCKED',
      unlocked: isIdentityComplete,
      color: isDetailsComplete ? '#30d158' : '#D91636',
      details: isDetailsComplete
        ? `${patientAge} yrs · ${patientGender} · ${attachedDocs.length} doc(s)`
        : 'Enter Age, Gender & Optional Docs',
      timestamp: savedAt.details,
    },
    {
      num: '03',
      title: 'Service Page',
      route: '/kiosk/service',
      status: isServiceComplete ? 'RECORDED' : isDetailsComplete ? 'NEXT' : 'LOCKED',
      unlocked: isIdentityComplete && isDetailsComplete,
      color: isServiceComplete ? '#30d158' : '#FF9800',
      details: selectedDept
        ? `${selectedDept.name} (${selectedDept.code})`
        : 'Choose Medical Department',
      timestamp: savedAt.service,
    },
    {
      num: '04',
      title: 'Doctor & Labs Page',
      route: '/kiosk/doctor',
      status: isDoctorComplete ? 'RECORDED' : isServiceComplete ? 'OPTIONAL' : 'LOCKED',
      unlocked: isIdentityComplete && isServiceComplete,
      color: isDoctorComplete ? '#30d158' : '#00b0ff',
      details: `${selectedDoc ? selectedDoc.name : 'Duty Specialist'} · ${selectedComboNames.length} Add-on(s) · ${formatPrice(getTotalFee())}`,
      timestamp: savedAt.doctor,
    },
    {
      num: '05',
      title: 'Vitals Page',
      route: '/kiosk/vitals',
      status: isVitalsComplete ? 'RECORDED' : isServiceComplete ? 'OPTIONAL' : 'LOCKED',
      unlocked: isIdentityComplete && isServiceComplete,
      color: isVitalsComplete ? '#30d158' : '#00b0ff',
      details: `BP ${vitals.systolic_bp}/${vitals.diastolic_bp} · HR ${vitals.heart_rate} · Pain ${vitals.pain_score}/10`,
      timestamp: savedAt.vitals,
    },
  ];

  const resumePath = isServiceComplete
    ? '/kiosk/vitals'
    : isDetailsComplete
      ? '/kiosk/service'
      : isIdentityComplete
        ? '/kiosk/details'
        : '/kiosk/identity';

  return (
    <KioskShell
      activeStep="map"
      maxWidth="min(1520px, 96vw)"
      backLabel="<- RESUME CHECK-IN"
      nextLabel={isServerReady ? 'SEND TO SERVER ->' : 'START IDENTITY ->'}
      onBack={() =>
        navigateWithTransition(resumePath, {
          title: 'RESUMING CHECK-IN...',
          subtitle: `Opening ${resumePath}`,
          fromStep: 'Map',
          toStep: 'Check-In',
          delayMs: 420,
        })
      }
      onNext={() => {
        if (isServerReady) {
          submitToServer(false);
        } else {
          navigateWithTransition('/kiosk/identity', {
            title: 'OPENING IDENTITY...',
            subtitle: 'Start check-in on Page 1',
            fromStep: 'Map',
            toStep: 'Identity',
            delayMs: 420,
          });
        }
      }}
    >
      <div style={{ textAlign: 'center', marginBottom: 28 }}>
        <h1
          style={{
            fontFamily: "'Bebas Neue'",
            fontSize: 'clamp(32px, 4vw, 44px)',
            color: '#ffffff',
            letterSpacing: '.08em',
            margin: 0,
            textShadow: '0 2px 12px rgba(0,0,0,0.9)',
          }}
        >
          PATIENT JOURNEY &amp; HOSPITAL ROUTE MAP
        </h1>
        <p
          style={{
            fontFamily: "'Space Grotesk'",
            fontSize: 15,
            color: 'rgba(255,255,255,0.75)',
            marginTop: 6,
          }}
        >
          Tap any unlocked page node to jump directly · All recorded inputs stay synced for the server
        </p>
      </div>

      {/* SECTION 1: LIVE PAGE-TO-SERVER FLOW MAP */}
      <div
        style={{
          background: 'rgba(12, 13, 18, 0.95)',
          border: '1px solid rgba(255,255,255,0.16)',
          borderRadius: 18,
          padding: 24,
          marginBottom: 28,
          boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            marginBottom: 20,
          }}
        >
          <div>
            <h2
              style={{
                fontFamily: "'Bebas Neue'",
                fontSize: 24,
                letterSpacing: '.06em',
                color: '#fff',
                margin: 0,
              }}
            >
              1. KIOSK REAL-PAGE DATA MAP
            </h2>
            <span
              style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                color: 'rgba(255,255,255,0.6)',
              }}
            >
              Session {sessionId ? sessionId.slice(0, 8).toUpperCase() : 'NEW'} · Click any unlocked card to navigate
            </span>
          </div>

          <button
            onClick={() => setShowJson((v) => !v)}
            style={{
              padding: '8px 16px',
              borderRadius: 10,
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.2)',
              color: '#fff',
              fontFamily: "'Space Grotesk'",
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {showJson ? 'HIDE SERVER PAYLOAD' : 'VIEW SERVER PAYLOAD JSON'}
          </button>
        </div>

        {/* Connected Pipeline Grid */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 16,
            alignItems: 'stretch',
          }}
        >
          {journeyNodes.map((node) => (
            <button
              key={node.route}
              onClick={() => {
                if (!node.unlocked || submitting) return;
                navigateWithTransition(node.route, {
                  title: `LOADING ${node.title.toUpperCase()}...`,
                  subtitle: `Navigating to ${node.route}`,
                  fromStep: 'Map',
                  toStep: node.title,
                  delayMs: 480,
                });
              }}
              disabled={!node.unlocked || submitting}
              style={{
                textAlign: 'left',
                padding: 18,
                borderRadius: 14,
                background: node.unlocked
                  ? 'rgba(255,255,255,0.04)'
                  : 'rgba(255,255,255,0.015)',
                border: `1.5px solid ${
                  node.status === 'RECORDED'
                    ? 'rgba(48, 209, 88, 0.55)'
                    : node.unlocked
                      ? 'rgba(217, 22, 54, 0.5)'
                      : 'rgba(255,255,255,0.1)'
                }`,
                opacity: node.unlocked ? 1 : 0.48,
                cursor: node.unlocked ? 'pointer' : 'not-allowed',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 10,
                transition: 'all 0.2s',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  width: '100%',
                }}
              >
                <span
                  style={{
                    fontFamily: "'Bebas Neue'",
                    fontSize: 22,
                    color: node.color,
                    letterSpacing: '.06em',
                  }}
                >
                  PAGE {node.num}
                </span>
                <span
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '3px 8px',
                    borderRadius: 12,
                    background: 'rgba(255,255,255,0.06)',
                    border: `1px solid ${node.color}`,
                    color: node.color,
                  }}
                >
                  {node.status}
                </span>
              </div>

              <div>
                <div
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 16,
                    fontWeight: 700,
                    color: '#ffffff',
                  }}
                >
                  {node.title}
                </div>
                <div
                  style={{
                    fontFamily: "'Space Grotesk', monospace",
                    fontSize: 11,
                    color: '#ff8a9e',
                    marginTop: 2,
                  }}
                >
                  {node.route}
                </div>
              </div>

              <div
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                  color: 'rgba(255,255,255,0.75)',
                  lineHeight: 1.4,
                  paddingTop: 8,
                  borderTop: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                {node.details}
              </div>
            </button>
          ))}

          {/* Server Destination Node */}
          <div
            style={{
              padding: 18,
              borderRadius: 14,
              background: isServerReady
                ? 'rgba(48, 209, 88, 0.1)'
                : 'rgba(255,255,255,0.02)',
              border: `2px solid ${
                isServerReady ? '#30d158' : 'rgba(255,255,255,0.12)'
              }`,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span
                style={{
                  fontFamily: "'Bebas Neue'",
                  fontSize: 22,
                  color: isServerReady ? '#30d158' : 'rgba(255,255,255,0.5)',
                  letterSpacing: '.06em',
                }}
              >
                SERVER API
              </span>
              <span
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '3px 8px',
                  borderRadius: 12,
                  background: isServerReady
                    ? 'rgba(48, 209, 88, 0.2)'
                    : 'rgba(255,255,255,0.05)',
                  color: isServerReady ? '#30d158' : 'rgba(255,255,255,0.5)',
                }}
              >
                {isServerReady ? 'READY' : 'WAITING'}
              </span>
            </div>

            <div>
              <div
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 16,
                  fontWeight: 700,
                  color: '#ffffff',
                }}
              >
                FastAPI Queue Engine
              </div>
              <div
                style={{
                  fontFamily: "'Space Grotesk', monospace",
                  fontSize: 11,
                  color: '#30d158',
                  marginTop: 2,
                }}
              >
                POST /api/v1/kiosk/ticket
              </div>
            </div>

            <button
              onClick={() => isServerReady && submitToServer(false)}
              disabled={!isServerReady || submitting}
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: 10,
                border: 'none',
                background: isServerReady ? '#30d158' : 'rgba(255,255,255,0.08)',
                color: isServerReady ? '#051a0d' : 'rgba(255,255,255,0.4)',
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                fontWeight: 700,
                cursor: isServerReady ? 'pointer' : 'not-allowed',
              }}
            >
              {isServerReady ? 'DISPATCH TO SERVER NOW' : 'COMPLETE PAGES 1 & 2 FIRST'}
            </button>
          </div>
        </div>

        {showJson && (
          <pre
            style={{
              marginTop: 18,
              padding: 16,
              borderRadius: 12,
              background: '#050608',
              border: '1px solid rgba(48, 209, 88, 0.35)',
              color: '#80ffab',
              fontSize: 12,
              overflowX: 'auto',
              fontFamily: 'monospace',
              lineHeight: 1.5,
            }}
          >
            {JSON.stringify(buildServerPayload(false), null, 2)}
          </pre>
        )}
      </div>

      {/* SECTION 2: HOSPITAL CLINIC WAYFINDING FLOOR MAP */}
      <div
        style={{
          background: 'rgba(12, 13, 18, 0.95)',
          border: '1px solid rgba(255,255,255,0.16)',
          borderRadius: 18,
          padding: 24,
          boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            marginBottom: 18,
          }}
        >
          <div>
            <h2
              style={{
                fontFamily: "'Bebas Neue'",
                fontSize: 24,
                letterSpacing: '.06em',
                color: '#fff',
                margin: 0,
              }}
            >
              2. HOSPITAL CLINIC FLOOR MAP
            </h2>
            <span
              style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                color: 'rgba(255,255,255,0.6)',
              }}
            >
              {selectedDept
                ? `Highlighted Route: Main Lobby → ${selectedDept.name}${selectedCombos.length ? ' → Diagnostics Lab' : ''}`
                : 'Select a department on Service Page to highlight your clinic room'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 14, fontFamily: "'Space Grotesk'", fontSize: 11 }}>
            <span style={{ color: '#D91636' }}>● Selected Clinic</span>
            <span style={{ color: '#30d158' }}>● Kiosk / Diagnostics</span>
          </div>
        </div>

        {/* Visual Floor Grid */}
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: 320,
            borderRadius: 14,
            background:
              'radial-gradient(circle at 50% 50%, rgba(217,22,54,0.06), rgba(5,6,9,0.95))',
            border: '1px solid rgba(255,255,255,0.12)',
            overflow: 'hidden',
          }}
        >
          {/* Central Corridor Line */}
          <div
            style={{
              position: 'absolute',
              left: '6%',
              right: '6%',
              top: '55%',
              height: 18,
              borderRadius: 9,
              background: 'rgba(255,255,255,0.04)',
              borderTop: '1px dashed rgba(255,255,255,0.16)',
              borderBottom: '1px dashed rgba(255,255,255,0.16)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontFamily: "'Space Grotesk'",
              fontSize: 10,
              letterSpacing: '.25em',
              color: 'rgba(255,255,255,0.35)',
            }}
          >
            MAIN HOSPITAL CORRIDOR
          </div>

          {HOSPITAL_ZONES.map((zone) => {
            const isTargetDept = selectedDepId && zone.depId === selectedDepId;
            const isLabActive = zone.id === 'lab' && selectedCombos.length > 0;
            const isLobby = zone.id === 'lobby';
            const highlight = isTargetDept || isLabActive;

            return (
              <div
                key={zone.id}
                style={{
                  position: 'absolute',
                  left: `${zone.x}%`,
                  top: `${zone.y}%`,
                  width: `${zone.w}%`,
                  height: `${zone.h}%`,
                  borderRadius: 12,
                  padding: '10px 12px',
                  background: isTargetDept
                    ? 'rgba(217, 22, 54, 0.24)'
                    : isLabActive || isLobby
                      ? 'rgba(48, 209, 88, 0.14)'
                      : 'rgba(255,255,255,0.04)',
                  border: `2px solid ${
                    isTargetDept
                      ? '#D91636'
                      : isLabActive || isLobby
                        ? '#30d158'
                        : 'rgba(255,255,255,0.14)'
                  }`,
                  boxShadow: highlight
                    ? `0 0 22px ${isTargetDept ? 'rgba(217,22,54,0.4)' : 'rgba(48,209,88,0.3)'}`
                    : 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <span
                    style={{
                      fontFamily: "'Bebas Neue'",
                      fontSize: 15,
                      letterSpacing: '.06em',
                      color: isTargetDept
                        ? '#ff5c77'
                        : isLabActive || isLobby
                          ? '#30d158'
                          : 'rgba(255,255,255,0.65)',
                    }}
                  >
                    {zone.code}
                  </span>
                  <span
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 10,
                      color: 'rgba(255,255,255,0.65)',
                    }}
                  >
                    {zone.room}
                  </span>
                </div>

                <div
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 'clamp(11px, 1.1vw, 14px)',
                    fontWeight: 700,
                    color: '#ffffff',
                  }}
                >
                  {zone.title}
                </div>

                {isTargetDept && (
                  <span
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 10,
                      fontWeight: 700,
                      color: '#fff',
                      background: '#D91636',
                      padding: '2px 8px',
                      borderRadius: 8,
                      alignSelf: 'flex-start',
                    }}
                  >
                    YOUR CLINIC
                  </span>
                )}
                {isLobby && (
                  <span
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 10,
                      fontWeight: 700,
                      color: '#051a0d',
                      background: '#30d158',
                      padding: '2px 8px',
                      borderRadius: 8,
                      alignSelf: 'flex-start',
                    }}
                  >
                    YOU ARE HERE
                  </span>
                )}
                {isLabActive && (
                  <span
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 10,
                      fontWeight: 700,
                      color: '#051a0d',
                      background: '#30d158',
                      padding: '2px 8px',
                      borderRadius: 8,
                      alignSelf: 'flex-start',
                    }}
                  >
                    {selectedCombos.length} TEST(S) BOOKED
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </KioskShell>
  );
}
