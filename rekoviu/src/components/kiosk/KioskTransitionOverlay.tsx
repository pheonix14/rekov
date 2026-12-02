'use client';

import React from 'react';
import { useKiosk } from '@/contexts/KioskContext';

export function KioskTransitionOverlay() {
  const { transition } = useKiosk();

  if (!transition.active) return null;

  const isServerMode = transition.mode === 'server';
  const accentColor = '#D91636';
  const accentGlow = 'rgba(217, 22, 54, 0.45)';
  const pct = Math.min(100, Math.max(8, Math.round(transition.progress || 0)));

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10020,
        background: 'rgba(6, 7, 11, 0.90)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <style>{`
        @keyframes kioskStripesMove {
          0% { background-position: 0 0; }
          100% { background-position: 36px 0; }
        }
        @keyframes kioskOrbit {
          0%   { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>

      <div
        style={{
          width: 'min(480px, 92vw)',
          background: 'rgba(12, 13, 18, 0.98)',
          border: '1.5px solid rgba(217, 22, 54, 0.45)',
          borderRadius: 18,
          padding: '28px 28px 24px',
          boxShadow: '0 22px 64px rgba(0,0,0,0.85), 0 0 32px rgba(217,22,54,0.18)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* Top Glow Edge */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: '15%',
            right: '15%',
            height: 2,
            background: `linear-gradient(90deg, transparent, ${accentColor}, transparent)`,
          }}
        />

        {/* Compact Spinner Badge */}
        <div
          style={{
            position: 'relative',
            width: 58,
            height: 58,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 16,
          }}
        >
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '50%',
              border: '3px solid rgba(255,255,255,0.1)',
              borderTopColor: accentColor,
              borderRightColor: accentColor,
              boxShadow: `0 0 20px ${accentGlow}`,
              animation: 'kioskOrbit 0.7s linear infinite',
            }}
          />
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              background: 'rgba(217, 22, 54, 0.16)',
              border: `1.5px solid ${accentColor}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              fontSize: 16,
              fontWeight: 700,
            }}
          >
            {isServerMode ? '✓' : '→'}
          </div>
        </div>

        {/* From -> To Step Pill */}
        {(transition.fromStep || transition.toStep) && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '5px 14px',
              borderRadius: 20,
              background: 'rgba(255,255,255,0.05)',
              border: '1px solid rgba(255,255,255,0.14)',
              marginBottom: 12,
              fontFamily: "'Space Grotesk', sans-serif",
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '.1em',
              textTransform: 'uppercase',
              color: 'rgba(255,255,255,0.88)',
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
            fontSize: 'clamp(26px, 3.2vw, 34px)',
            letterSpacing: '.08em',
            color: '#ffffff',
            margin: '0 0 6px 0',
            textAlign: 'center',
            lineHeight: 1.05,
          }}
        >
          {transition.title}
        </h2>

        {/* Subtitle */}
        <p
          style={{
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 13,
            color: 'rgba(255,255,255,0.74)',
            margin: '0 0 20px 0',
            textAlign: 'center',
            maxWidth: 400,
            lineHeight: 1.35,
          }}
        >
          {transition.subtitle}
        </p>

        {/* Proper Real-Time Progress Bar Track */}
        <div style={{ width: '100%' }}>
          <div
            style={{
              width: '100%',
              height: 16,
              borderRadius: 10,
              background: 'rgba(0,0,0,0.72)',
              border: '1px solid rgba(255,255,255,0.16)',
              padding: 2,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${pct}%`,
                height: '100%',
                borderRadius: 8,
                backgroundColor: accentColor,
                backgroundImage:
                  pct >= 100
                    ? 'linear-gradient(90deg, #D91636, #ff4757)'
                    : 'repeating-linear-gradient(45deg, rgba(255,255,255,0.18), rgba(255,255,255,0.18) 9px, transparent 9px, transparent 18px)',
                backgroundSize: '36px 36px',
                animation: pct >= 100 ? 'none' : 'kioskStripesMove 0.7s linear infinite',
                transition: 'width 0.12s cubic-bezier(0.16, 1, 0.3, 1)',
                boxShadow: `0 0 14px ${accentGlow}`,
              }}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginTop: 9,
              fontFamily: "'Space Grotesk', sans-serif",
            }}
          >
            <span
              style={{
                fontSize: 12,
                color: 'rgba(255,255,255,0.82)',
                fontWeight: 600,
              }}
            >
              {transition.stageText || 'Loading next step...'}
            </span>
            <span
              style={{
                fontFamily: "'Bebas Neue', sans-serif",
                fontSize: 22,
                letterSpacing: '.06em',
                color: pct >= 100 ? '#ffffff' : '#ff6b81',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {pct}%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
