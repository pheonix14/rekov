'use client';

import React, { useRef, useState, useCallback } from 'react';
import { useKiosk } from '@/contexts/KioskContext';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { TicketModal } from '@/components/kiosk/TicketModal';
import { DatabaseUploadModal } from '@/components/kiosk/DatabaseUploadModal';

export type KioskStepId = 'identity' | 'details' | 'service' | 'doctor' | 'vitals' | 'map';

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
  bottomPanel?: React.ReactNode;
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
  bottomPanel,
  children,
}: KioskShellProps) {
  const {
    sessionId,
    loadingCatalog,
    patientName,
    patientAge,
    patientGender,
    selectedCombos,
    getSelectedDepartment,
    getSelectedDoctor,
    isIdentityComplete,
    isDetailsComplete,
    isServiceComplete,
    isDoctorComplete,
    isVitalsComplete,
    transition,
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
  const isIdentity = activeStep === 'identity';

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
      id: 'details',
      num: '2',
      label: 'Details',
      path: '/kiosk/details',
      complete: isDetailsComplete,
      unlocked: isIdentityComplete,
      preview: isDetailsComplete && patientAge ? `${patientAge}y · ${patientGender}` : undefined,
    },
    {
      id: 'service',
      num: '3',
      label: 'Service',
      path: '/kiosk/service',
      complete: isServiceComplete,
      unlocked: isIdentityComplete && isDetailsComplete,
      preview: selectedDept ? selectedDept.code : undefined,
    },
    {
      id: 'doctor',
      num: '4',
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
      num: '5',
      label: 'Vitals',
      path: '/kiosk/vitals',
      complete: isVitalsComplete,
      unlocked: isIdentityComplete && isServiceComplete,
      preview: isVitalsComplete ? 'Recorded' : undefined,
    },
  ];

  const isBusy = submitting || transition.active;
  const topBarPct = uploadState.isOpen
    ? uploadState.progress
    : transition.active
    ? transition.progress
    : 0;
  const cleanBackText = backLabel.replace(/^<-\s*/, '').trim() || 'BACK';
  const cleanNextText = nextLabel.replace(/\s*->$/, '').trim() || 'CONTINUE';

  return (
    <>
      <style dangerouslySetInnerHTML={{__html: `
        .kiosk-side-nav-btn { display: none !important; }
        .kiosk-footer-nav-btn { display: inline-flex; }
        .kiosk-footer-bar { justify-content: space-between; }
        .kiosk-shell-scroll { padding: 2px 28px 6px; }
        .kiosk-shell-bottom { padding: 8px 28px 12px; }
        @media (min-width: 900px) {
          .kiosk-side-nav-btn { display: flex !important; }
          .kiosk-footer-nav-btn { display: none !important; }
          .kiosk-footer-bar { justify-content: center !important; gap: 18px !important; }
          .kiosk-shell-scroll { padding: 4px clamp(132px, 10.5vw, 172px) 8px; }
          .kiosk-shell-bottom { padding: 8px clamp(132px, 10.5vw, 172px) 12px; }
        }
      `}} />
      {(transition.active || uploadState.isOpen) && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            height: 4,
            zIndex: 10050,
            background: 'rgba(255,255,255,0.08)',
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${Math.min(100, Math.max(10, topBarPct))}%`,
              background: 'linear-gradient(90deg, #D91636, #ff4757)',
              boxShadow: '0 0 12px rgba(217, 22, 54, 0.9)',
              transition: 'width 0.12s ease-out',
            }}
          />
        </div>
      )}
      <MediVERSENav currentModule={activeStep === 'map' ? 'kiosk/map' : 'kiosk'} />
      <main
        style={{
          position: 'relative',
          zIndex: 10,
          height: '100vh',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          paddingTop: 58,
        }}
      >
        <div
          ref={scrollRef}
          data-gesture-scroll="true"
          className="kiosk-shell-scroll"
          style={{
            flex: '0 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            touchAction: 'pan-y pinch-zoom',
          }}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          <div
            style={{
              maxWidth: (activeStep === 'vitals' || isIdentity || activeStep === 'details') ? '100%' : maxWidth,
              width: '100%',
              margin: '0 auto',
              paddingBottom: activeStep === 'vitals' ? 4 : 6,
              transform: `scale(${scale})`,
              transformOrigin: 'top center',
              transition: pinchRef.current
                ? 'none'
                : 'transform 0.2s ease, max-width 0.3s ease',
            }}
          >
            {sessionId && (
              <div style={{ marginBottom: 4 }}>
                <div
                  className="kiosk-session-pill"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    fontFamily: "'Space Grotesk', monospace",
                    fontSize: 10.5,
                    color: 'rgba(255,255,255,0.75)',
                    background: 'rgba(0,0,0,0.65)',
                    border: '1px solid rgba(255,255,255,0.18)',
                    borderRadius: 20,
                    padding: '3px 10px',
                    letterSpacing: '.04em',
                  }}
                >
                  SESSION: {sessionId.slice(0, 8).toUpperCase()}
                </div>
              </div>
            )}

            {children}
          </div>
        </div>

        {/* Big Side-Margin Back & Continue Buttons (Desktop / Kiosk >= 900px) */}
        {!hideFooter && !ticket && onBack && (
          <button
            type="button"
            className="kiosk-side-nav-btn"
            onClick={onBack}
            disabled={isBusy}
            aria-label={backLabel}
            style={{
              position: 'fixed',
              left: 16,
              top: '50%',
              transform: 'translateY(-50%)',
              zIndex: 90,
              width: 'clamp(104px, 8.2vw, 136px)',
              minHeight: 'clamp(136px, 20vh, 190px)',
              padding: '18px 10px',
              borderRadius: 22,
              background: 'rgba(15, 17, 24, 0.9)',
              border: '2px solid rgba(255, 255, 255, 0.22)',
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.6)',
              backdropFilter: 'blur(14px)',
              WebkitBackdropFilter: 'blur(14px)',
              color: 'var(--text-primary)',
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(14px, 1.15vw, 17px)',
              fontWeight: 800,
              letterSpacing: '.08em',
              textTransform: 'uppercase',
              lineHeight: 1.2,
              textAlign: 'center',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              cursor: isBusy ? 'not-allowed' : 'pointer',
              opacity: isBusy ? 0.4 : 1,
              transition: 'all 0.2s ease',
            }}
            onMouseEnter={(e) => {
              if (!isBusy) {
                e.currentTarget.style.borderColor = '#D91636';
                e.currentTarget.style.color = '#ffffff';
                e.currentTarget.style.background = 'rgba(217, 22, 54, 0.22)';
                e.currentTarget.style.boxShadow = '0 14px 36px rgba(217, 22, 54, 0.35)';
              }
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.22)';
              e.currentTarget.style.color = 'var(--text-primary)';
              e.currentTarget.style.background = 'rgba(15, 17, 24, 0.9)';
              e.currentTarget.style.boxShadow = '0 12px 32px rgba(0, 0, 0, 0.6)';
            }}
          >
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <line x1="19" y1="12" x2="5" y2="12" />
              <polyline points="12 19 5 12 12 5" />
            </svg>
            <span>{cleanBackText}</span>
          </button>
        )}

        {!hideFooter && !ticket && onNext && (
          <button
            type="button"
            className="kiosk-side-nav-btn"
            onClick={onNext}
            disabled={nextDisabled || isBusy}
            aria-label={nextLabel}
            style={{
              position: 'fixed',
              right: 16,
              top: '50%',
              transform: 'translateY(-50%)',
              zIndex: 90,
              width: 'clamp(104px, 8.2vw, 136px)',
              minHeight: 'clamp(136px, 20vh, 190px)',
              padding: '18px 10px',
              borderRadius: 22,
              background: isBusy ? 'rgba(180,10,35,0.88)' : '#D91636',
              border: '2px solid rgba(255, 138, 158, 0.45)',
              boxShadow: nextDisabled ? '0 8px 20px rgba(0,0,0,0.45)' : '0 14px 38px rgba(217, 22, 54, 0.5)',
              color: '#fff',
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(14px, 1.15vw, 17px)',
              fontWeight: 800,
              letterSpacing: '.08em',
              textTransform: 'uppercase',
              lineHeight: 1.2,
              textAlign: 'center',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              cursor: nextDisabled || isBusy ? 'not-allowed' : 'pointer',
              opacity: nextDisabled ? 0.38 : 1,
              transition: 'all 0.18s ease',
            }}
            onMouseEnter={(e) => {
              if (!nextDisabled && !isBusy) {
                e.currentTarget.style.background = '#e81e40';
                e.currentTarget.style.boxShadow = '0 18px 44px rgba(217, 22, 54, 0.68)';
              }
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = isBusy ? 'rgba(180,10,35,0.88)' : '#D91636';
              e.currentTarget.style.boxShadow = nextDisabled ? '0 8px 20px rgba(0,0,0,0.45)' : '0 14px 38px rgba(217, 22, 54, 0.5)';
            }}
          >
            {isBusy ? (
              <>
                <span
                  style={{
                    width: 28,
                    height: 28,
                    border: '3px solid rgba(255,255,255,0.3)',
                    borderTopColor: '#fff',
                    borderRadius: '50%',
                    display: 'inline-block',
                    animation: 'spin 0.8s linear infinite',
                    flexShrink: 0,
                  }}
                />
                <span>{submitting ? 'TICKET...' : 'LOADING...'}</span>
              </>
            ) : (
              <>
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
                <span>{cleanNextText}</span>
              </>
            )}
          </button>
        )}

        {/* Unified Bottom Action + 5-Step Progress Dock (hugs directly below step content) */}
        {!hideFooter && !ticket && (
          <div
            className="kiosk-footer-bar"
            style={{
              padding: '10px 28px',
              marginTop: 4,
              borderTop: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              background: 'var(--bg-main)',
              backdropFilter: 'blur(12px)',
              flexShrink: 0,
            }}
          >
            <button
              className="kiosk-footer-nav-btn"
              onClick={onBack}
              disabled={isBusy}
              style={{
                padding: '9px 18px',
                background: 'none',
                border: '1px solid var(--border-color)',
                color: 'var(--text-primary)',
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(13px, 1.2vw, 16px)',
                fontWeight: 700,
                letterSpacing: '.1em',
                textTransform: 'uppercase',
                cursor: isBusy ? 'not-allowed' : 'pointer',
                opacity: isBusy ? 0.4 : 1,
                transition: 'all 0.2s',
                flexShrink: 0,
              }}
              onMouseEnter={(e) => {
                if (!isBusy) {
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

            {/* Interactive 5-Step Progress Map */}
            <nav
              aria-label="Kiosk steps"
              style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                gap: 4,
                flexWrap: 'wrap',
              }}
            >
              {steps.map((s, idx) => {
                const isActive = activeStep === s.id;
                const isClickable = s.unlocked && !isActive && !isBusy;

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
                            ? 'rgba(217, 22, 54, 0.06)'
                            : 'rgba(255,255,255,0.03)',
                        border: `1.5px solid ${
                          isActive
                            ? '#D91636'
                            : s.complete
                              ? 'rgba(217, 22, 54, 0.5)'
                              : 'rgba(255,255,255,0.12)'
                        }`,
                        borderRadius: 10,
                        padding: '4px 9px',
                        minWidth: 92,
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 7,
                        cursor: isClickable ? 'pointer' : isActive ? 'default' : 'not-allowed',
                        opacity: s.unlocked || isActive ? 1 : 0.45,
                        transition: 'all 0.2s ease',
                        boxShadow: isActive ? '0 0 16px rgba(217, 22, 54, 0.28)' : 'none',
                      }}
                    >
                      <div
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: '50%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontFamily: "'Space Grotesk'",
                          fontSize: 11,
                          fontWeight: 700,
                          background: isActive
                            ? '#D91636'
                            : s.complete
                              ? 'rgba(217, 22, 54, 0.78)'
                              : 'rgba(255,255,255,0.08)',
                          color: '#fff',
                          flexShrink: 0,
                        }}
                      >
                        {s.complete && !isActive ? '\u2713' : s.num}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', minWidth: 0 }}>
                        <span
                          style={{
                            fontFamily: "'Space Grotesk'",
                            fontSize: 11.5,
                            fontWeight: 700,
                            lineHeight: 1.1,
                            color: isActive || s.complete ? '#ffffff' : 'var(--text-secondary)',
                            letterSpacing: '.04em',
                          }}
                        >
                          {s.label}
                        </span>
                        <span
                          style={{
                            fontFamily: "'Space Grotesk'",
                            fontSize: 9,
                            lineHeight: 1.15,
                            color: s.preview
                              ? s.complete
                                ? 'rgba(255,255,255,0.8)'
                                : '#ff8a9e'
                              : 'rgba(255,255,255,0.4)',
                            marginTop: 1,
                            maxWidth: 68,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {s.preview || (isActive ? 'Current' : s.path.replace('/kiosk', ''))}
                        </span>
                      </div>
                    </button>

                    {idx < steps.length - 1 && (
                      <div
                        className="mobile-hidden"
                        style={{
                          width: 10,
                          height: 2,
                          background: s.complete
                            ? '#D91636'
                            : 'rgba(255,255,255,0.14)',
                        }}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </nav>

            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexShrink: 0 }}>
              {extraFooterActions}

              {onNext && (
                <button
                  className="kiosk-footer-nav-btn"
                  onClick={onNext}
                  disabled={nextDisabled || isBusy}
                  style={{
                    padding: '10px 26px',
                    background: isBusy ? 'rgba(180,10,35,0.85)' : '#D91636',
                    border: 'none',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 'clamp(14px, 1.4vw, 18px)',
                    fontWeight: 700,
                    letterSpacing: '.1em',
                    textTransform: 'uppercase',
                    cursor: nextDisabled || isBusy ? 'not-allowed' : 'pointer',
                    opacity: nextDisabled ? 0.4 : 1,
                    transition: 'all 0.15s',
                    alignItems: 'center',
                    gap: 10,
                    minWidth: 160,
                    justifyContent: 'center',
                  }}
                >
                  {isBusy ? (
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
                      {submitting ? 'GENERATING TICKET...' : 'LOADING NEXT STEP...'}
                    </>
                  ) : (
                    nextLabel
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Optional Bottom Dock Below Footer (e.g. Attached Documents Tray) */}
        {bottomPanel && !ticket && (
          <div
            className="kiosk-shell-bottom"
            style={{
              flex: '1 0 auto',
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
            }}
          >
            <div style={{ maxWidth: activeStep === 'details' ? '100%' : maxWidth, width: '100%', margin: '0 auto' }}>
              {bottomPanel}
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
