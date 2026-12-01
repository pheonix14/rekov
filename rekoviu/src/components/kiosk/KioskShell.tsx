'use client';

import React, { useRef, useState, useCallback } from 'react';
import { useKiosk } from '@/contexts/KioskContext';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { TicketModal } from '@/components/kiosk/TicketModal';
import { DatabaseUploadModal } from '@/components/kiosk/DatabaseUploadModal';

export type KioskStepId = 'identity' | 'service' | 'doctor' | 'vitals' | 'map';

interface KioskShellProps {
  activeStep: KioskStepId;
  maxWidth?: string | number;
  backLabel?: string;
  nextLabel?: string;
  nextDisabled?: boolean;
  onBack?: () => void;
  onNext?: () => void;
  hideFooter?: boolean;
  extraFooterActions?: React.ReactNode;
  children: React.ReactNode;
}

export function KioskShell({
  activeStep,
  maxWidth = 1000,
  backLabel = '<- BACK',
  nextLabel = 'CONTINUE ->',
  nextDisabled = false,
  onBack,
  onNext,
  hideFooter = false,
  extraFooterActions,
  children,
}: KioskShellProps) {
  const {
    sessionId,
    loadingCatalog,
    patientName,
    selectedCombos,
    getSelectedDepartment,
    getSelectedDoctor,
    isIdentityComplete,
    isServiceComplete,
    isDoctorComplete,
    isVitalsComplete,
    lastSyncedAt,
    navigateWithTransition,
    submitting,
    uploadState,
    ticket,
    resetSession,
  } = useKiosk();

  // ── Gesture: pinch-to-zoom + touch drag scroll ─────────────────────────────
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinchRef = useRef<{ dist: number; scale: number } | null>(null);
  const [scale, setScale] = useState(1);

  const getTouchDist = (t: React.TouchList) =>
    Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length === 2) {
        pinchRef.current = { dist: getTouchDist(e.touches), scale };
      }
    },
    [scale]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchRef.current) {
      const newDist = getTouchDist(e.touches);
      const ratio = newDist / pinchRef.current.dist;
      const next = Math.min(2.5, Math.max(0.6, pinchRef.current.scale * ratio));
      setScale(next);
      e.preventDefault();
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    pinchRef.current = null;
    setScale((s) => (Math.abs(s - 1) < 0.08 ? 1 : s));
  }, []);

  const selectedDept = getSelectedDepartment();
  const selectedDoc = getSelectedDoctor();

  const steps: Array<{
    id: KioskStepId;
    num: string;
    label: string;
    path: string;
    complete: boolean;
    unlocked: boolean;
    preview?: string;
  }> = [
    {
      id: 'identity',
      num: '1',
      label: 'Identity',
      path: '/kiosk/identity',
      complete: isIdentityComplete,
      unlocked: true,
      preview: patientName ? patientName.split(' ')[0] : undefined,
    },
    {
      id: 'service',
      num: '2',
      label: 'Service',
      path: '/kiosk/service',
      complete: isServiceComplete,
      unlocked: isIdentityComplete,
      preview: selectedDept ? selectedDept.code : undefined,
    },
    {
      id: 'doctor',
      num: '3',
      label: 'Doctor',
      path: '/kiosk/doctor',
      complete: isDoctorComplete,
      unlocked: isIdentityComplete && isServiceComplete,
      preview: selectedDoc
        ? selectedDoc.name.split(' ').slice(-1)[0]
        : isDoctorComplete
          ? `Duty${selectedCombos.length ? ` +${selectedCombos.length}` : ''}`
          : undefined,
    },
    {
      id: 'vitals',
      num: '4',
      label: 'Vitals',
      path: '/kiosk/vitals',
      complete: isVitalsComplete,
      unlocked: isIdentityComplete && isServiceComplete,
      preview: isVitalsComplete ? 'Recorded' : undefined,
    },
  ];

  if (loadingCatalog && activeStep === 'identity') {
    return (
      <main
        style={{
          position: 'relative',
          zIndex: 10,
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            width: 48,
            height: 48,
            border: '3px solid var(--border-color)',
            borderTopColor: '#D91636',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite',
          }}
        />
        <p
          style={{
            fontFamily: "'Space Grotesk'",
            fontSize: 'clamp(16px, 1.7vw, 20px)',
            color: 'var(--text-secondary)',
            marginTop: 16,
          }}
        >
          Loading Kiosk System...
        </p>
      </main>
    );
  }

  return (
    <>
      <MediVERSENav currentModule={activeStep === 'map' ? 'kiosk/map' : 'kiosk'} />
      <main
        style={{
          position: 'relative',
          zIndex: 10,
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          paddingTop: 80,
        }}
      >
        <div
          ref={scrollRef}
          style={{
            flex: 1,
            overflowY: (activeStep === 'vitals' || activeStep === 'identity') ? 'hidden' : 'auto',
            padding: (activeStep === 'vitals' || activeStep === 'identity') ? '10px 32px' : '20px 32px',
            touchAction: 'pan-y pinch-zoom',
          }}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          <div
            style={{
              maxWidth: (activeStep === 'vitals' || activeStep === 'identity') ? '100%' : maxWidth,
              width: '100%',
              margin: '0 auto',
              paddingBottom: (activeStep === 'vitals' || activeStep === 'identity') ? 8 : 40,
              transform: `scale(${scale})`,
              transformOrigin: 'top center',
              transition: pinchRef.current
                ? 'none'
                : 'transform 0.2s ease, max-width 0.3s ease',
            }}
          >
            {/* Top Telemetry + Map Toggle Strip */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
                marginBottom: (activeStep === 'vitals' || activeStep === 'identity') ? 10 : 18,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {sessionId && (
                  <div
                    style={{
                      fontFamily: "'Space Grotesk', monospace",
                      fontSize: 11,
                      color: 'rgba(255,255,255,0.75)',
                      background: 'rgba(0,0,0,0.65)',
                      border: '1px solid rgba(255,255,255,0.18)',
                      borderRadius: 20,
                      padding: '4px 12px',
                      letterSpacing: '.04em',
                    }}
                  >
                    SESSION: {sessionId.slice(0, 8).toUpperCase()}
                  </div>
                )}

                {lastSyncedAt && (
                  <span
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11,
                      color: 'rgba(255,255,255,0.45)',
                    }}
                  >
                    Synced
                  </span>
                )}
              </div>
            </div>

            {/* Interactive Clickable Step Map */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'flex-start',
                gap: 6,
                flexWrap: 'wrap',
                marginBottom: 32,
              }}
            >
              {steps.map((s, idx) => {
                const isActive = activeStep === s.id;
                const isClickable = s.unlocked && !isActive && !submitting;

                return (
                  <React.Fragment key={s.id}>
                    <button
                      onClick={() => {
                        if (!isClickable) return;
                        navigateWithTransition(s.path, {
                          title: `LOADING ${s.label.toUpperCase()}...`,
                          subtitle: `Switching to ${s.path} with recorded data`,
                          fromStep: activeStep.toUpperCase(),
                          toStep: s.label,
                          delayMs: 450,
                        });
                      }}
                      disabled={!isClickable && !isActive}
                      title={
                        s.unlocked
                          ? `Open ${s.label} (${s.path})`
                          : 'Complete earlier steps first'
                      }
                      style={{
                        background: isActive
                          ? 'rgba(217, 22, 54, 0.16)'
                          : s.complete
                            ? 'rgba(48, 209, 88, 0.08)'
                            : 'rgba(255,255,255,0.03)',
                        border: `1.5px solid ${
                          isActive
                            ? '#D91636'
                            : s.complete
                              ? 'rgba(48, 209, 88, 0.45)'
                              : 'rgba(255,255,255,0.12)'
                        }`,
                        borderRadius: 14,
                        padding: '8px 14px',
                        minWidth: 108,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        cursor: isClickable ? 'pointer' : isActive ? 'default' : 'not-allowed',
                        opacity: s.unlocked || isActive ? 1 : 0.45,
                        transition: 'all 0.2s ease',
                        boxShadow: isActive ? '0 0 18px rgba(217, 22, 54, 0.28)' : 'none',
                      }}
                    >
                      <div
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: '50%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontFamily: "'Space Grotesk'",
                          fontSize: 14,
                          fontWeight: 700,
                          background: isActive
                            ? '#D91636'
                            : s.complete
                              ? '#30d158'
                              : 'rgba(255,255,255,0.08)',
                          color: '#fff',
                          marginBottom: 4,
                        }}
                      >
                        {s.complete && !isActive ? '\u2713' : s.num}
                      </div>
                      <span
                        style={{
                          fontFamily: "'Space Grotesk'",
                          fontSize: 13,
                          fontWeight: 700,
                          color: isActive || s.complete ? '#ffffff' : 'var(--text-secondary)',
                          letterSpacing: '.04em',
                        }}
                      >
                        {s.label}
                      </span>
                      <span
                        style={{
                          fontFamily: "'Space Grotesk'",
                          fontSize: 10,
                          color: s.preview
                            ? s.complete
                              ? '#30d158'
                              : '#ff8a9e'
                            : 'rgba(255,255,255,0.4)',
                          marginTop: 2,
                          maxWidth: 96,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {s.preview || (isActive ? 'Current Page' : s.path.replace('/kiosk', ''))}
                      </span>
                    </button>

                    {idx < steps.length - 1 && (
                      <div
                        className="mobile-hidden"
                        style={{
                          width: 28,
                          height: 2,
                          marginTop: 26,
                          background: s.complete
                            ? 'linear-gradient(90deg, #30d158, #D91636)'
                            : 'rgba(255,255,255,0.14)',
                        }}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {children}
          </div>
        </div>

        {/* Bottom Navigation Bar */}
        {!hideFooter && !ticket && (
          <div
            style={{
              padding: '16px 32px',
              borderTop: '1px solid var(--border-color)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: 'var(--bg-main)',
              backdropFilter: 'blur(12px)',
              flexShrink: 0,
            }}
          >
            <button
              onClick={onBack}
              disabled={submitting}
              style={{
                padding: '12px 24px',
                background: 'none',
                border: '1px solid var(--border-color)',
                color: 'var(--text-primary)',
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(14px, 1.4vw, 18px)',
                fontWeight: 700,
                letterSpacing: '.1em',
                textTransform: 'uppercase',
                cursor: submitting ? 'not-allowed' : 'pointer',
                opacity: submitting ? 0.4 : 1,
                transition: 'all 0.2s',
              }}
              onMouseEnter={(e) => {
                if (!submitting) {
                  e.currentTarget.style.borderColor = '#D91636';
                  e.currentTarget.style.color = '#D91636';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = 'var(--border-color)';
                e.currentTarget.style.color = 'var(--text-primary)';
              }}
            >
              {backLabel}
            </button>

            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              {extraFooterActions}

              {onNext && (
                <button
                  onClick={onNext}
                  disabled={nextDisabled || submitting}
                  style={{
                    padding: '14px 40px',
                    background: submitting ? 'rgba(180,10,35,0.7)' : '#D91636',
                    border: 'none',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 'clamp(16px, 1.7vw, 20px)',
                    fontWeight: 700,
                    letterSpacing: '.1em',
                    textTransform: 'uppercase',
                    cursor: nextDisabled || submitting ? 'not-allowed' : 'pointer',
                    opacity: nextDisabled ? 0.4 : 1,
                    transition: 'all 0.15s',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    minWidth: 180,
                    justifyContent: 'center',
                  }}
                >
                  {submitting ? (
                    <>
                      <span
                        style={{
                          width: 18,
                          height: 18,
                          border: '2.5px solid rgba(255,255,255,0.3)',
                          borderTopColor: '#fff',
                          borderRadius: '50%',
                          display: 'inline-block',
                          animation: 'spin 0.8s linear infinite',
                          flexShrink: 0,
                        }}
                      />
                      GENERATING TICKET...
                    </>
                  ) : (
                    nextLabel
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Real-time Database Upload Loading Modal */}
        {uploadState.isOpen && (
          <DatabaseUploadModal
            progress={uploadState.progress}
            stage={uploadState.stage}
            isComplete={uploadState.isComplete}
          />
        )}

        {/* Ticket Modal when submission completes and upload animation finishes */}
        {ticket && !uploadState.isOpen && <TicketModal ticket={ticket} onClose={resetSession} />}
      </main>
    </>
  );
}
