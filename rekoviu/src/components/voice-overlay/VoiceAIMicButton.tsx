'use client';

import React from 'react';
import { useVoiceCall, CallStatus } from '@/contexts/VoiceCallContext';

interface VoiceAIMicButtonProps {
  onExpand: () => void;
}

export const VoiceAIMicButton: React.FC<VoiceAIMicButtonProps> = ({ onExpand }) => {
  const {
    isCallActive,
    callStatus,
    isMuted,
    isRecordingNote,
    isDecodingNote,
    startCall,
  } = useVoiceCall();

  // Status configuration
  const isSpeaking = isCallActive && callStatus === 'AI_SPEAKING';
  const isThinking = isCallActive && callStatus === 'AI_THINKING';

  let labelText = 'tap to voice chat';
  let dotColor = '#94a3b8';
  let badgeBorder = 'rgba(255, 255, 255, 0.15)';
  let badgeBg = 'rgba(16, 18, 22, 0.94)';

  if (isDecodingNote) {
    labelText = 'decoding note';
    dotColor = '#38bdf8';
    badgeBorder = 'rgba(56, 189, 248, 0.65)';
    badgeBg = 'rgba(10, 24, 34, 0.95)';
  } else if (isRecordingNote) {
    labelText = 'recording note';
    dotColor = '#ff453a';
    badgeBorder = 'rgba(255, 69, 58, 0.7)';
    badgeBg = 'rgba(30, 12, 12, 0.95)';
  } else if (isMuted) {
    labelText = 'audio muted';
    dotColor = '#ff3b30';
    badgeBorder = 'rgba(255, 59, 48, 0.5)';
    badgeBg = 'rgba(25, 12, 12, 0.94)';
  } else if (isCallActive) {
    if (isSpeaking) {
      labelText = 'speaking .';
      dotColor = '#bf5af2';
      badgeBorder = 'rgba(191, 90, 242, 0.6)';
      badgeBg = 'rgba(25, 14, 30, 0.94)';
    } else if (isThinking) {
      labelText = 'thinking .';
      dotColor = '#ff9f0a';
      badgeBorder = 'rgba(255, 159, 10, 0.6)';
      badgeBg = 'rgba(30, 20, 10, 0.94)';
    } else {
      labelText = 'notes ready';
      dotColor = '#38bdf8';
      badgeBorder = 'rgba(56, 189, 248, 0.45)';
      badgeBg = 'rgba(12, 20, 28, 0.95)';
    }
  }

  const handleMicClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isCallActive) {
      startCall();
      onExpand();
    } else {
      onExpand();
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        filter: 'drop-shadow(0 8px 24px rgba(0, 0, 0, 0.65))',
        position: 'relative',
      }}
    >
      {/* Compact Top-Right Status Pill Badge */}
      <button
        type="button"
        onClick={() => {
          if (!isCallActive && !isMuted) startCall();
          onExpand();
        }}
        title='Click to open Voice AI Notes & Chat'
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: badgeBg,
          border: `1.5px solid ${badgeBorder}`,
          boxShadow: isRecordingNote ? '0 0 20px rgba(255, 69, 58, 0.45)' : '0 4px 16px rgba(0,0,0,0.5)',
          backdropFilter: 'blur(16px)',
          padding: '8px 14px 8px 12px',
          borderRadius: 28,
          cursor: 'pointer',
          color: '#fff',
          fontFamily: "'Space Grotesk', sans-serif",
          transition: 'all 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
        onMouseEnter={e => (e.currentTarget.style.transform = 'scale(1.04)')}
        onMouseLeave={e => (e.currentTarget.style.transform = 'scale(1)')}
      >
        {/* Pulsing indicator dot */}
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: dotColor,
            boxShadow: `0 0 10px ${dotColor}`,
            animation: isRecordingNote || isSpeaking ? 'pulse 1.2s infinite ease-in-out' : 'none',
          }}
        />

        <span
          style={{
            fontSize: 13,
            fontWeight: 700,
            letterSpacing: '0.04em',
            color: dotColor,
            textTransform: 'lowercase',
          }}
        >
          {labelText}
        </span>

        {/* Expand downward chevron hint */}
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="rgba(255,255,255,0.7)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ marginLeft: 2 }}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {/* Compact Circular Glowing Mic Button aligned in top-right navbar */}
      <div
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 54,
          height: 54,
        }}
      >
        {/* Outer glowing pulsing halo */}
        <div
          style={{
            position: 'absolute',
            width: 52,
            height: 52,
            borderRadius: '50%',
            background: isRecordingNote ? 'rgba(255, 69, 58, 0.35)' : 'rgba(148, 163, 184, 0.1)',
            border: `2px solid ${isRecordingNote ? '#ff453a' : 'rgba(148, 163, 184, 0.3)'}`,
            boxShadow: isRecordingNote
              ? '0 0 24px rgba(255, 69, 58, 0.85), inset 0 0 12px rgba(255, 69, 58, 0.5)'
              : 'none',
            animation: isRecordingNote ? 'pulse 1.4s infinite ease-in-out' : 'none',
            pointerEvents: 'none',
          }}
        />

        {/* Central AI Avatar + Notes Chat action button */}
        <button
          type="button"
          data-testid="voice-ai-avatar-btn"
          onClick={handleMicClick}
          title={isCallActive ? 'Open Voice AI Notes & Chat' : 'Tap to open Voice AI'}
          style={{
            position: 'relative',
            zIndex: 2,
            width: 44,
            height: 44,
            borderRadius: '50%',
            padding: 0,
            overflow: 'hidden',
            background: isCallActive && isMuted
              ? 'linear-gradient(135deg, #ff3b30, #ff9f0a)'
              : isRecordingNote
              ? 'linear-gradient(135deg, #ff453a, #ff9f0a)'
              : 'linear-gradient(135deg, #334155, #1e293b)',
            border: `2px solid ${isRecordingNote ? '#ff453a' : isMuted ? '#ff3b30' : 'rgba(100, 210, 255, 0.72)'}`,
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            boxShadow: isRecordingNote
              ? '0 4px 18px rgba(255, 69, 58, 0.8)'
              : '0 4px 14px rgba(0, 0, 0, 0.55)',
            transition: 'transform 0.2s, box-shadow 0.2s',
          }}
          onMouseEnter={e => (e.currentTarget.style.transform = 'scale(1.08)')}
          onMouseLeave={e => (e.currentTarget.style.transform = 'scale(1)')}
        >
          <img
            src="/ai-avatar.jpg"
            alt="MediVERSE AI"
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
              opacity: isMuted ? 0.35 : 1,
              filter: isMuted ? 'grayscale(0.8)' : 'none',
            }}
          />
          {isMuted && (
            <span
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'rgba(20, 8, 8, 0.5)',
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ff453a" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <line x1="1" y1="1" x2="23" y2="23" />
                <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6" />
                <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
                <line x1="12" y1="19" x2="12" y2="22" />
                <line x1="8" y1="22" x2="16" y2="22" />
              </svg>
            </span>
          )}
        </button>
      </div>
    </div>
  );
};
