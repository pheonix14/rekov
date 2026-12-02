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
    listen247,
    isHearingUser,
    liveTranscript,
    startCall,
    toggleMute,
    toggleCall,
  } = useVoiceCall();

  // Status configuration
  const isSpeaking = isCallActive && callStatus === 'AI_SPEAKING';
  const isThinking = isCallActive && callStatus === 'AI_THINKING';

  // State label: GREEN ONLY WHEN ACTIVE AND HEARING USER; STANDBY only when Listen 24/7 is ON
  let labelText = listen247 ? 'say "yes yes yes"' : 'tap to voice chat';
  let dotColor = '#94a3b8';
  let badgeBorder = 'rgba(255, 255, 255, 0.15)';
  let badgeBg = 'rgba(16, 18, 22, 0.94)';

  if (isMuted) {
    labelText = 'mic muted';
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
    } else if (isHearingUser) {
      labelText = 'hearing you .';
      dotColor = '#30d158';
      badgeBorder = 'rgba(48, 209, 88, 0.7)';
      badgeBg = 'rgba(8, 26, 14, 0.96)';
    } else {
      labelText = 'listening .';
      dotColor = '#94a3b8';
      badgeBorder = 'rgba(148, 163, 184, 0.35)';
      badgeBg = 'rgba(16, 20, 24, 0.95)';
    }
  }

  const handleMicClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isMuted) {
      toggleMute();
    } else if (!isCallActive) {
      startCall();
      onExpand();
    } else {
      toggleMute();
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
      {/* Live transcript preview floating below pill when positioned top-right */}
      {liveTranscript && isCallActive && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            right: 0,
            marginTop: 8,
            maxWidth: 340,
            background: 'rgba(10, 12, 18, 0.96)',
            border: '1.5px solid rgba(100, 210, 255, 0.6)',
            boxShadow: '0 6px 28px rgba(0, 0, 0, 0.8), 0 0 20px rgba(100, 210, 255, 0.3)',
            backdropFilter: 'blur(14px)',
            borderRadius: 16,
            padding: '6px 14px',
            color: '#64d2ff',
            fontSize: '12px',
            fontFamily: "'Space Grotesk', sans-serif",
            fontWeight: 600,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            pointerEvents: 'none',
          }}
        >
          <span style={{ color: 'rgba(255,255,255,0.5)', marginRight: 6, fontSize: '11px' }}>Listening:</span>
          "{liveTranscript}"
        </div>
      )}

      {/* Compact Top-Right Status Pill Badge: standby say "start chat" or active state */}
      <button
        type="button"
        onClick={() => {
          if (!isCallActive && !isMuted) startCall();
          onExpand();
        }}
        title='Say "start chat" or click to open Voice AI Chat'
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: badgeBg,
          border: `1.5px solid ${badgeBorder}`,
          boxShadow: isHearingUser ? '0 0 20px rgba(48, 209, 88, 0.45)' : '0 4px 16px rgba(0,0,0,0.5)',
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
            animation: isHearingUser || isSpeaking ? 'pulse 1.2s infinite ease-in-out' : 'none',
          }}
        />

        {/* Text requested by user: "- tap tap." or "listening ." */}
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

        {/* Sound wave bars when active and hearing sound */}
        {isHearingUser && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 2.5, height: 13, marginLeft: 1 }}>
            <span style={{ width: 2.5, height: '100%', background: dotColor, borderRadius: 2, animation: 'pulse 0.6s infinite alternate' }} />
            <span style={{ width: 2.5, height: '60%', background: dotColor, borderRadius: 2, animation: 'pulse 0.4s infinite alternate 0.1s' }} />
            <span style={{ width: 2.5, height: '80%', background: dotColor, borderRadius: 2, animation: 'pulse 0.5s infinite alternate 0.2s' }} />
          </div>
        )}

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
            background: isHearingUser ? 'rgba(48, 209, 88, 0.35)' : 'rgba(148, 163, 184, 0.1)',
            border: `2px solid ${isHearingUser ? '#30d158' : 'rgba(148, 163, 184, 0.3)'}`,
            boxShadow: isHearingUser
              ? '0 0 24px rgba(48, 209, 88, 0.85), inset 0 0 12px rgba(48, 209, 88, 0.5)'
              : 'none',
            animation: isHearingUser ? 'pulse 1.4s infinite ease-in-out' : 'none',
            pointerEvents: 'none',
          }}
        />

        {/* Central AI Avatar + Mic action button */}
        <button
          type="button"
          data-testid="voice-ai-avatar-btn"
          onClick={handleMicClick}
          title={isCallActive ? (isMuted ? 'Unmute Mic' : 'End / Pause Voice') : 'Tap to start Voice AI'}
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
              : isHearingUser
              ? 'linear-gradient(135deg, #30d158, #00b0ff)'
              : 'linear-gradient(135deg, #334155, #1e293b)',
            border: `2px solid ${isHearingUser ? '#30d158' : isMuted ? '#ff3b30' : 'rgba(100, 210, 255, 0.72)'}`,
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            boxShadow: isHearingUser
              ? '0 4px 18px rgba(48, 209, 88, 0.8)'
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
