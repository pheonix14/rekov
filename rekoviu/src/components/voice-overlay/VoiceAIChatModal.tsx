'use client';

import React, { useState, useRef, useEffect } from 'react';
import { useVoiceCall } from '@/contexts/VoiceCallContext';

interface VoiceAIChatModalProps {
  onMinimize: () => void;
}

export const VoiceAIChatModal: React.FC<VoiceAIChatModalProps> = ({ onMinimize }) => {
  const {
    isCallActive,
    callStatus,
    isMuted,
    isHearingUser,
    liveTranscript,
    messages,
    endCall,
    toggleCall,
    toggleMute,
    sendTextMessage,
    interruptAI,
  } = useVoiceCall();

  const [inputVal, setInputVal] = useState('');
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll chat to bottom
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveTranscript]);

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputVal.trim()) return;
    const txt = inputVal.trim();
    setInputVal('');
    sendTextMessage(txt);
  };

  const isSpeaking = isCallActive && callStatus === 'AI_SPEAKING';
  const isThinking = isCallActive && callStatus === 'AI_THINKING';

  // ── Status Color: GREEN ONLY WHEN IT CAN HEAR ME ──
  let statusColor = '#94a3b8'; // Neutral slate default
  let statusText = 'tap mic to speak';
  let modalBorder = 'rgba(255, 255, 255, 0.15)';
  let modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9)';

  if (!isCallActive) {
    statusColor = '#94a3b8';
    statusText = 'tap mic to start';
  } else if (isMuted) {
    statusColor = '#ff3b30';
    statusText = 'mic muted';
    modalBorder = 'rgba(255, 59, 48, 0.4)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 25px rgba(255, 59, 48, 0.2)';
  } else if (isSpeaking) {
    statusColor = '#bf5af2';
    statusText = 'ai speaking...';
    modalBorder = 'rgba(191, 90, 242, 0.45)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 30px rgba(191, 90, 242, 0.25)';
  } else if (isThinking) {
    statusColor = '#ff9f0a';
    statusText = 'processing query...';
    modalBorder = 'rgba(255, 159, 10, 0.45)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 30px rgba(255, 159, 10, 0.25)';
  } else if (isHearingUser) {
    // GREEN ONLY WHEN IT CAN ACTUALLY HEAR THE USER!
    statusColor = '#30d158';
    statusText = liveTranscript ? `"${liveTranscript}"` : 'listening (hearing voice)';
    modalBorder = 'rgba(48, 209, 88, 0.55)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 35px rgba(48, 209, 88, 0.35)';
  } else {
    // Active call, waiting for speech — neutral slate (NOT GREEN!)
    statusColor = '#94a3b8';
    statusText = 'listening . (speak now)';
    modalBorder = 'rgba(148, 163, 184, 0.25)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9)';
  }

  return (
    <div
      style={{
        width: 380,
        maxWidth: 'calc(100vw - 32px)',
        height: 590,
        maxHeight: 'calc(100vh - 28px)',
        background: 'rgba(13, 14, 18, 0.68)',
        border: `1.5px solid ${modalBorder}`,
        borderRadius: 24,
        boxShadow: modalGlow,
        backdropFilter: 'blur(24px)',
        WebkitBackdropFilter: 'blur(24px)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        animation: 'slideInDown 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
        position: 'relative',
        transition: 'border 0.3s ease, box-shadow 0.3s ease',
      }}
    >
      {/* ── Header ── */}
      <div
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'rgba(20, 24, 28, 0.45)',
        }}
      >
        {/* Subtle Status Indicator (no pill badge) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
          <div
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: statusColor,
              boxShadow: isHearingUser ? `0 0 10px ${statusColor}` : 'none',
              animation: isHearingUser ? 'pulse 0.9s infinite ease-in-out' : 'none',
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontSize: 12,
              fontFamily: "'Space Grotesk', sans-serif",
              color: statusColor,
              fontWeight: 600,
              textTransform: 'lowercase',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: 220,
            }}
          >
            {statusText}
          </span>
        </div>

        {/* Header Action Icons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* Minimize Button */}
          <button
            type="button"
            onClick={onMinimize}
            title="Minimize to floating button (keeps call active)"
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              background: 'rgba(255, 255, 255, 0.08)',
              border: '1px solid rgba(255, 255, 255, 0.16)',
              color: '#fff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              transition: 'background 0.2s',
            }}
            onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255, 255, 255, 0.2)')}
            onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255, 255, 255, 0.08)')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="18 15 12 9 6 15" />
            </svg>
          </button>

          {/* End Call / Close Button */}
          <button
            type="button"
            onClick={() => {
              if (isCallActive) endCall();
              onMinimize();
            }}
            title="End Call and Close"
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              background: 'rgba(255, 59, 48, 0.15)',
              border: '1px solid rgba(255, 59, 48, 0.45)',
              color: '#ff3b30',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              transition: 'background 0.2s',
            }}
            onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255, 59, 48, 0.32)')}
            onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255, 59, 48, 0.15)')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {/* ── Compact Clickable Mic / Live Transcript Bar ── */}
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          background: isHearingUser
            ? 'linear-gradient(180deg, rgba(48, 209, 88, 0.08) 0%, transparent 100%)'
            : 'linear-gradient(180deg, rgba(255, 255, 255, 0.02) 0%, transparent 100%)',
          transition: 'background 0.3s ease',
        }}
      >
        <button
          type="button"
          onClick={toggleCall}
          title={isCallActive ? (isMuted ? 'Mic is muted' : 'Tap to mute or disconnect') : 'Tap to speak'}
          style={{
            background: isHearingUser ? 'rgba(48, 209, 88, 0.12)' : 'rgba(0, 0, 0, 0.45)',
            border: `1px solid ${isHearingUser ? '#30d158' : 'rgba(148, 163, 184, 0.3)'}`,
            borderRadius: 12,
            padding: '8px 14px',
            width: '100%',
            minHeight: 36,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            color: statusColor,
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 12,
            fontWeight: isHearingUser ? 700 : 500,
            cursor: 'pointer',
            transition: 'all 0.2s',
          }}
        >
          {isMuted ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="1" y1="1" x2="23" y2="23" />
              <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6" />
              <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
              <line x1="12" y1="19" x2="12" y2="22" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="22" />
            </svg>
          )}
          <span>
            {isHearingUser ? (liveTranscript ? `"${liveTranscript}"` : 'hearing you . (speak now)') : statusText}
          </span>
        </button>
      </div>

      {/* ── Scrollable Chat Messages Feed ── */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {messages.length === 0 ? (
          <div
            style={{
              margin: 'auto',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
              fontFamily: "'Space Grotesk', sans-serif",
              maxWidth: 240,
            }}
          >
            Say <span style={{ color: '#30d158' }}>&quot;I have chest pain&quot;</span> or <span style={{ color: '#30d158' }}>&quot;Book general appointment&quot;</span> to triage.
          </div>
        ) : (
          messages.map((m, idx) => (
            <div
              key={idx}
              style={{
                alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '85%',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <div
                style={{
                  background: m.role === 'user' ? 'rgba(48, 209, 88, 0.2)' : 'rgba(255, 255, 255, 0.06)',
                  border: `1px solid ${m.role === 'user' ? 'rgba(48, 209, 88, 0.5)' : 'rgba(255, 255, 255, 0.12)'}`,
                  borderRadius: 14,
                  padding: '8px 12px',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                  fontFamily: "'Space Grotesk', sans-serif",
                  lineHeight: 1.4,
                  wordBreak: 'break-word',
                }}
              >
                {m.content.split(/(\[.*?\]\(.*?\))/g).map((part, pIdx) => {
                  const match = part.match(/\[(.*?)\]\((.*?)\)/);
                  if (match) {
                    return (
                      <a
                        key={pIdx}
                        href={match[2]}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#64d2ff', textDecoration: 'underline', fontWeight: 700 }}
                      >
                        {match[1]}
                      </a>
                    );
                  }
                  return <span key={pIdx}>{part}</span>;
                })}
              </div>
              <span
                style={{
                  fontSize: 10,
                  color: 'rgba(255, 255, 255, 0.4)',
                  alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                  paddingLeft: 4,
                  paddingRight: 4,
                }}
              >
                {m.timestamp}
              </span>
            </div>
          ))
        )}
        <div ref={chatEndRef} />
      </div>

      {/* ── Control Bar & Text Input Footer ── */}
      <div
        style={{
          padding: '10px 14px 14px 14px',
          borderTop: '1px solid rgba(255, 255, 255, 0.1)',
          background: 'rgba(15, 18, 22, 0.55)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {/* Quick Toolbar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 6 }}>
            {/* Mute button */}
            <button
              type="button"
              onClick={toggleMute}
              style={{
                background: isMuted ? 'rgba(255, 59, 48, 0.2)' : 'rgba(255, 255, 255, 0.08)',
                border: `1px solid ${isMuted ? '#ff3b30' : 'rgba(255, 255, 255, 0.15)'}`,
                color: isMuted ? '#ff3b30' : 'var(--text-secondary)',
                borderRadius: 12,
                padding: '4px 10px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                fontFamily: "'Space Grotesk', sans-serif",
              }}
            >
              {isMuted ? 'Unmute Mic' : 'Mute Mic'}
            </button>

            {/* Interrupt button (active if AI speaking) */}
            {isSpeaking && (
              <button
                type="button"
                onClick={interruptAI}
                style={{
                  background: 'rgba(255, 159, 10, 0.2)',
                  border: '1px solid #ff9f0a',
                  color: '#ff9f0a',
                  borderRadius: 12,
                  padding: '4px 10px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontFamily: "'Space Grotesk', sans-serif",
                }}
              >
                Interrupt AI
              </button>
            )}
          </div>

          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: "'Space Grotesk', sans-serif" }}>
            bilingual stt/tts
          </span>
        </div>

        {/* Text Input Fallback */}
        <form onSubmit={handleSendText} style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            value={inputVal}
            onChange={e => setInputVal(e.target.value)}
            placeholder="Type symptoms or question..."
            style={{
              flex: 1,
              background: 'rgba(255, 255, 255, 0.05)',
              border: '1px solid rgba(255, 255, 255, 0.15)',
              borderRadius: 14,
              padding: '8px 12px',
              color: '#fff',
              fontSize: 12,
              fontFamily: "'Space Grotesk', sans-serif",
              outline: 'none',
            }}
          />
          <button
            type="submit"
            style={{
              background: '#30d158',
              border: 'none',
              borderRadius: 14,
              padding: '8px 14px',
              color: '#000',
              fontWeight: 700,
              fontSize: 12,
              cursor: 'pointer',
              fontFamily: "'Space Grotesk', sans-serif",
            }}
          >
            Send
          </button>
        </form>
      </div>
    </div>
  );
};
