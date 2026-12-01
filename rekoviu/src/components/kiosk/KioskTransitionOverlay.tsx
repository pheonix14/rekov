'use client';

import React from 'react';
import { useKiosk } from '@/contexts/KioskContext';

export function KioskTransitionOverlay() {
  const { transition } = useKiosk();

  if (!transition.active) return null;

  const isServerMode = transition.mode === 'server';
  const accentColor = isServerMode ? '#30d158' : '#D91636';
  const accentGlow = isServerMode
    ? 'rgba(48, 209, 88, 0.35)'
    : 'rgba(217, 22, 54, 0.38)';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9500,
        background: 'rgba(8, 9, 14, 0.92)',
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        animation: 'fadeInOut 0.22s ease forwards',
      }}
    >
      <style>{`
        @keyframes kioskSweepBar {
          0%   { width: 0%; }
          55%  { width: 78%; }
          100% { width: 100%; }
        }
        @keyframes kioskOrbit {
          0%   { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>

      {/* Dual-ring animated medical loader */}
      <div
        style={{
          position: 'relative',
          width: 96,
          height: 96,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 28,
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            border: '3px solid rgba(255,255,255,0.08)',
            borderTopColor: accentColor,
            borderRightColor: accentColor,
            boxShadow: `0 0 28px ${accentGlow}`,
            animation: 'kioskOrbit 0.85s linear infinite',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 12,
            borderRadius: '50%',
            border: '2px dashed rgba(255,255,255,0.2)',
            animation: 'kioskOrbit 1.8s linear infinite reverse',
          }}
        />
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: '50%',
            background: isServerMode
              ? 'rgba(48, 209, 88, 0.16)'
              : 'rgba(217, 22, 54, 0.16)',
            border: `1.5px solid ${accentColor}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
            fontSize: 22,
            fontWeight: 700,
          }}
        >
          {isServerMode ? '✓' : '✚'}
        </div>
      </div>

      {/* From -> To Pill */}
      {(transition.fromStep || transition.toStep) && (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            padding: '6px 16px',
            borderRadius: 20,
            background: 'rgba(255,255,255,0.05)',
            border: '1px solid rgba(255,255,255,0.14)',
            marginBottom: 14,
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: '.08em',
            textTransform: 'uppercase',
            color: 'rgba(255,255,255,0.85)',
          }}
        >
          {transition.fromStep && <span>{transition.fromStep}</span>}
          {transition.fromStep && transition.toStep && (
            <span style={{ color: accentColor }}>→</span>
          )}
          {transition.toStep && (
            <span style={{ color: accentColor }}>{transition.toStep}</span>
          )}
        </div>
      )}

      {/* Title */}
      <h2
        style={{
          fontFamily: "'Bebas Neue', sans-serif",
          fontSize: 'clamp(28px, 4vw, 40px)',
          letterSpacing: '.1em',
          color: '#ffffff',
          margin: '0 0 8px 0',
          textAlign: 'center',
        }}
      >
        {transition.title}
      </h2>

      {/* Subtitle */}
      <p
        style={{
          fontFamily: "'Space Grotesk', sans-serif",
          fontSize: 14,
          color: 'rgba(255,255,255,0.72)',
          margin: '0 0 24px 0',
          textAlign: 'center',
          maxWidth: 420,
        }}
      >
        {transition.subtitle}
      </p>

      {/* Progress Bar */}
      <div
        style={{
          width: 'min(320px, 80vw)',
          height: 4,
          borderRadius: 4,
          background: 'rgba(255,255,255,0.1)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            borderRadius: 4,
            background: `linear-gradient(90deg, ${accentColor}, #ffffff)`,
            boxShadow: `0 0 12px ${accentGlow}`,
            animation: 'kioskSweepBar 0.65s ease-out forwards',
          }}
        />
      </div>
    </div>
  );
}
