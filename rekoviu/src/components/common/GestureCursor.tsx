'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { estimateDistanceCm, useGesture } from '@/contexts/GestureContext';
import { AdvanceGesturePreviewModal } from './AdvanceGesturePreviewModal';
import { readStaffRole, StaffRole } from '@/services/staffAuth';

export function GestureCursor() {
  const pathname = usePathname();
  const [staffRole, setStaffRole] = useState<StaffRole>(null);
  const {
    enabled,
    setEnabled,
    pointerVisible,
    subscribePointer,
    getPointerFrame,
    isPinching,
    isClutching,
    status,
    advanceGesture,
    proximityThreshold,
    telemetry,
  } = useGesture();

  const outerRingRef = useRef<HTMLDivElement | null>(null);
  const innerDotRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const syncRole = () => setStaffRole(readStaffRole(pathname));
    syncRole();
    window.addEventListener('storage', syncRole);
    window.addEventListener('mediverse-role-change', syncRole);
    window.addEventListener('focus', syncRole);
    return () => {
      window.removeEventListener('storage', syncRole);
      window.removeEventListener('mediverse-role-change', syncRole);
      window.removeEventListener('focus', syncRole);
    };
  }, [pathname]);

  useEffect(() => {
    const applyFrame = (frame: { x: number; y: number; pinching: boolean } | null) => {
      const ring = outerRingRef.current;
      const dot = innerDotRef.current;
      if (!ring || !dot) return;
      if (!frame) {
        ring.style.opacity = '0';
        dot.style.opacity = '0';
        return;
      }
      ring.style.opacity = '1';
      dot.style.opacity = '1';
      ring.style.transform = `translate3d(${frame.x - 20}px, ${frame.y - 20}px, 0) scale(${frame.pinching ? 0.85 : 1})`;
      const dotScale = frame.pinching ? 0.72 : 1;
      dot.style.transform = `translate3d(${frame.x - 7}px, ${frame.y - 7}px, 0) scale(${dotScale})`;
    };

    applyFrame(getPointerFrame());
    return subscribePointer(applyFrame);
  }, [getPointerFrame, subscribePointer, pointerVisible, enabled, status, staffRole]);

  if (staffRole === 'DOCTOR') {
    return null;
  }

  const targetCm = estimateDistanceCm(proximityThreshold) ?? 73;

  // Only show modal guidance if tracking explicitly requests face alignment or proximity
  const showBanner =
    enabled &&
    status !== 'off' &&
    (status === 'no_face' || status === 'face_too_far' || (status === 'face_detected' && !advanceGesture));
  const bannerMap: Record<string, { text: string; color: string }> = {
    no_face:       { text: '[!] Face not detected -- Show your face to unlock gestures', color: '#D91636' },
    face_too_far:  { text: `[!] Step closer (~${telemetry.estimatedCm ?? '?'} cm detected, need <= ~${targetCm} cm)`, color: '#f59e0b' },
    face_detected: { text: '[*] Face detected -- Now show your hand', color: '#ff8a9e' },
  };

  const bannerInfo = bannerMap[status];
  const isTrackingActive = enabled && status !== 'off';
  const toggleLabel = !enabled || status === 'off'
    ? 'TRACKING OFF'
    : status === 'tracking'
    ? isClutching
      ? 'CLUTCH PAUSED'
      : advanceGesture ? 'ADV TRACKING' : 'TRACKING'
    : status === 'face_too_far'
    ? 'STEP CLOSER'
    : status === 'face_detected'
    ? 'SHOW HAND'
    : status === 'no_face'
    ? 'NO FACE'
    : status === 'loading'
    ? 'TRACKING...'
    : 'TRACKING';

  return (
    <>
      <style dangerouslySetInnerHTML={{__html: `
        @keyframes gesture_pulse { 0%,100%{opacity:1} 50%{opacity:0.45} }
        @keyframes cursor_ring { 0%{box-shadow:0 0 0 0 rgba(255,45,85,0.6)} 70%{box-shadow:0 0 0 12px rgba(255,45,85,0)} 100%{box-shadow:0 0 0 0 rgba(255,45,85,0)} }
      `}} />

      {/* Bottom-left persistent toggle pill: tap to turn tracking OFF / tap again to turn back ON */}
      <button
        type="button"
        onClick={() => setEnabled(!enabled)}
        aria-pressed={enabled}
        aria-label={enabled ? 'Turn hand tracking off' : 'Turn hand tracking on'}
        title={enabled ? 'Tap to turn tracking OFF' : 'Tap to turn tracking ON'}
        style={{
          position: 'fixed',
          bottom: 16,
          left: 16,
          zIndex: 99990,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          padding: '7px 14px',
          borderRadius: 999,
          background: isTrackingActive ? 'rgba(12, 13, 18, 0.88)' : 'rgba(12, 13, 18, 0.72)',
          border: `1px solid ${isTrackingActive ? 'rgba(217, 22, 54, 0.55)' : 'rgba(255, 255, 255, 0.18)'}`,
          boxShadow: isTrackingActive ? '0 4px 18px rgba(217, 22, 54, 0.28)' : '0 2px 10px rgba(0, 0, 0, 0.45)',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          cursor: 'pointer',
          transition: 'all 0.18s ease',
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: !enabled || status === 'off'
              ? 'rgba(255, 255, 255, 0.35)'
              : status === 'tracking'
              ? isClutching ? '#f59e0b' : '#D91636'
              : '#ff8a9e',
            boxShadow: isTrackingActive && status === 'tracking' ? `0 0 8px ${isClutching ? '#f59e0b' : '#D91636'}` : 'none',
            animation: status === 'loading' ? 'gesture_pulse 1.2s infinite' : 'none',
          }}
        />
        <span
          style={{
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: '.06em',
            color: isTrackingActive ? '#ffffff' : 'rgba(255, 255, 255, 0.55)',
          }}
        >
          {toggleLabel}
        </span>
      </button>

      {/* Status Banner */}
      {showBanner && bannerInfo && (
        <div style={{
          position: 'fixed',
          bottom: 80,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 999998,
          background: 'rgba(0,0,0,0.9)',
          color: bannerInfo.color,
          padding: '14px 28px',
          borderRadius: 12,
          fontFamily: "'Space Grotesk', sans-serif",
          fontSize: 'clamp(15px, 1.6vw, 19px)',
          fontWeight: 600,
          letterSpacing: '.03em',
          border: `1px solid ${bannerInfo.color}33`,
          backdropFilter: 'blur(12px)',
          animation: status === 'no_face' ? 'gesture_pulse 2s infinite' : 'none',
          pointerEvents: 'none',
          textAlign: 'center',
          maxWidth: '90vw',
          lineHeight: 1.6
        }}>
          {bannerInfo.text}
          {status === 'no_face' && (
            <div style={{ fontSize: 'clamp(12px, 1.2vw, 16px)', color: 'var(--text-muted)', marginTop: 6 }}>
              Gesture mode requires your face to be visible for security and accuracy.
            </div>
          )}
        </div>
      )}

      {/* Cursor Dot (GPU-composited 60fps direct transform updates, zero React re-renders) */}
      {isTrackingActive && pointerVisible && status === 'tracking' && (
        <>
          {/* Outer ring */}
          <div
            ref={outerRingRef}
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              width: 40,
              height: 40,
              borderRadius: '50%',
              border: isClutching
                ? '2px dashed rgba(245, 158, 11, 0.8)'
                : `2px solid ${isPinching ? '#D91636' : 'rgba(255,45,85,0.45)'}`,
              transform: 'translate3d(-100px, -100px, 0)',
              willChange: 'transform, opacity',
              transition: 'border-color 0.12s ease',
              pointerEvents: 'none',
              zIndex: 999999,
              opacity: 0,
              animation: isPinching ? 'cursor_ring 0.6s ease-out' : 'none',
            }}
          />
          {/* Inner dot */}
          <div
            ref={innerDotRef}
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              width: 14,
              height: 14,
              borderRadius: '50%',
              backgroundColor: isClutching ? '#f59e0b' : isPinching ? '#fff' : '#D91636',
              transform: 'translate3d(-100px, -100px, 0)',
              willChange: 'transform, opacity',
              transition: 'background-color 0.1s ease',
              pointerEvents: 'none',
              zIndex: 1000000,
              opacity: 0,
              boxShadow: isClutching
                ? '0 0 12px rgba(245,158,11,0.75)'
                : isPinching
                ? '0 0 16px rgba(255,255,255,0.85)'
                : '0 0 12px rgba(255,45,85,0.6)',
            }}
          />
        </>
      )}
      {/* Live Advance Gesture Distance & Calibration Preview */}
      <AdvanceGesturePreviewModal />
    </>
  );
}
