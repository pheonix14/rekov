'use client';

import React from 'react';

interface DatabaseUploadModalProps {
  progress: number;
  stage: string;
  isComplete: boolean;
}

export const DatabaseUploadModal: React.FC<DatabaseUploadModalProps> = ({
  progress,
  stage,
  isComplete,
}) => {
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        background: 'rgba(0, 0, 0, 0.88)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        animation: 'fadeIn 0.25s ease-out',
      }}
    >
      <style>{`
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes progressGlow {
          0%, 100% { box-shadow: 0 0 12px rgba(217, 22, 54, 0.4); }
          50% { box-shadow: 0 0 24px rgba(217, 22, 54, 0.85); }
        }
        @keyframes stripesMove {
          0% { background-position: 0 0; }
          100% { background-position: 40px 0; }
        }
        @keyframes dbPulse {
          0%, 100% { transform: scale(1); filter: drop-shadow(0 0 6px rgba(217, 22, 54, 0.4)); }
          50% { transform: scale(1.08); filter: drop-shadow(0 0 18px rgba(217, 22, 54, 0.8)); }
        }
        @keyframes ringExpand {
          0% { transform: scale(0.8); opacity: 0.8; }
          100% { transform: scale(1.6); opacity: 0; }
        }
      `}</style>

      <div
        style={{
          width: '100%',
          maxWidth: 480,
          background: 'rgba(12, 13, 18, 0.96)',
          border: '1.5px solid rgba(255, 255, 255, 0.16)',
          borderRadius: 20,
          padding: '36px 32px',
          boxShadow: '0 20px 60px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
          textAlign: 'center',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* Top Accent Light */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: '20%',
            right: '20%',
            height: 2,
            background: isComplete
              ? 'linear-gradient(90deg, transparent, #34c759, transparent)'
              : 'linear-gradient(90deg, transparent, #D91636, transparent)',
          }}
        />

        {/* Database Icon with Pulsing Effect */}
        <div style={{ position: 'relative', width: 80, height: 80, margin: '0 auto 20px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {/* Animated pulse ring */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '50%',
              border: `2px solid ${isComplete ? '#34c759' : '#D91636'}`,
              animation: 'ringExpand 1.6s ease-out infinite',
            }}
          />
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: '50%',
              background: isComplete ? 'rgba(52, 199, 89, 0.18)' : 'rgba(217, 22, 54, 0.16)',
              border: `2px solid ${isComplete ? '#34c759' : '#D91636'}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              animation: 'dbPulse 2s ease-in-out infinite',
            }}
          >
            {isComplete ? (
              <span style={{ fontSize: 30, color: '#34c759', fontWeight: 800 }}>✓</span>
            ) : (
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#D91636" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <ellipse cx="12" cy="5" rx="9" ry="3" />
                <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
                <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
              </svg>
            )}
          </div>
        </div>

        {/* Title */}
        <h2
          style={{
            fontFamily: "'Bebas Neue', sans-serif",
            fontSize: 'clamp(28px, 3vw, 34px)',
            color: '#ffffff',
            letterSpacing: '.06em',
            margin: 0,
            textShadow: '0 2px 8px rgba(0,0,0,0.8)',
          }}
        >
          {isComplete ? 'DATABASE SYNC COMPLETE' : 'UPLOADING TO DATABASE'}
        </h2>

        <p
          style={{
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 'clamp(13px, 1.3vw, 15px)',
            color: 'rgba(255, 255, 255, 0.75)',
            marginTop: 6,
            marginBottom: 26,
          }}
        >
          {isComplete
            ? 'Encounter record confirmed. Dispensing queue ticket...'
            : 'Writing ticket record to SQLite & Cloud database cluster in real time'}
        </p>

        {/* Progress Bar Container */}
        <div style={{ marginBottom: 16 }}>
          <div
            style={{
              width: '100%',
              height: 18,
              background: 'rgba(0, 0, 0, 0.7)',
              borderRadius: 12,
              padding: 2,
              border: '1px solid rgba(255, 255, 255, 0.15)',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            {/* Inner Glowing Progress Bar */}
            <div
              style={{
                width: `${Math.min(100, Math.max(0, progress))}%`,
                height: '100%',
                borderRadius: 10,
                background: isComplete
                  ? 'linear-gradient(90deg, #34c759, #30d158)'
                  : 'linear-gradient(90deg, #D91636 0%, #ff2d55 50%, #ff4757 100%)',
                backgroundImage: isComplete
                  ? 'none'
                  : 'repeating-linear-gradient(45deg, rgba(255,255,255,0.15), rgba(255,255,255,0.15) 10px, transparent 10px, transparent 20px)',
                backgroundSize: '40px 40px',
                animation: isComplete ? 'none' : 'stripesMove 1s linear infinite',
                transition: 'width 0.18s cubic-bezier(0.16, 1, 0.3, 1)',
                boxShadow: isComplete
                  ? '0 0 16px rgba(52, 199, 89, 0.8)'
                  : '0 0 16px rgba(217, 22, 54, 0.8)',
              }}
            />
          </div>

          {/* Percentage and Live Stage */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              marginTop: 10,
              fontFamily: "'Space Grotesk', sans-serif",
            }}
          >
            <span
              style={{
                fontSize: 13,
                color: isComplete ? '#34c759' : '#ff4757',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '.04em',
              }}
            >
              {isComplete ? '100% - SYNC VERIFIED' : 'LIVE UPLOAD PROGRESS'}
            </span>
            <span
              style={{
                fontFamily: "'Bebas Neue', sans-serif",
                fontSize: 32,
                color: isComplete ? '#34c759' : '#ffffff',
                letterSpacing: '.04em',
              }}
            >
              {Math.round(progress)}%
            </span>
          </div>
        </div>

        {/* Live Stage Message Card */}
        <div
          style={{
            background: 'rgba(0, 0, 0, 0.55)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: 10,
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            textAlign: 'left',
          }}
        >
          <div
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: isComplete ? '#34c759' : '#D91636',
              boxShadow: isComplete ? '0 0 8px #34c759' : '0 0 8px #D91636',
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontFamily: "'Space Grotesk', monospace",
              fontSize: 12,
              color: 'rgba(255, 255, 255, 0.85)',
              lineHeight: 1.4,
            }}
          >
            {stage}
          </span>
        </div>
      </div>
    </div>
  );
};
