'use client';

import React, { useState, useRef, useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { DigitalTicketCard, buildReceiptUrl } from '@/components/kiosk/DigitalTicketCard';
import { useVoiceCall } from '@/contexts/VoiceCallContext';
import { FloatingBoard } from '../floating-board';

interface UploadDocsInlineCardProps {
  sessionId: string;
  initialDocs?: any[];
  active: boolean;
  onAction: (msg: string) => void;
  onUploadFile?: (file: File) => void;
}

const UploadDocsInlineCard: React.FC<UploadDocsInlineCardProps> = ({
  sessionId,
  initialDocs = [],
  active,
  onAction,
  onUploadFile,
}) => {
  const [docs, setDocs] = useState<any[]>(initialDocs);
  const inlineFileRef = useRef<HTMLInputElement>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
  const uploadUrl = `${origin}/mobile-form/upload?session=${encodeURIComponent(sessionId)}`;

  useEffect(() => {
    let cancelled = false;
    const fetchDocs = async () => {
      try {
        const res = await fetch(`${apiUrl}/sessions/${encodeURIComponent(sessionId)}/documents`);
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data.documents)) {
          setDocs(data.documents);
        }
      } catch {}
    };
    fetchDocs();
    if (!active) return () => { cancelled = true; };
    const timer = setInterval(fetchDocs, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [apiUrl, sessionId, active]);

  return (
    <div
      style={{
        marginTop: 10,
        padding: 10,
        borderRadius: 10,
        background: 'rgba(0,0,0,0.4)',
        border: '1px solid rgba(100,210,255,0.35)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <div style={{ background: '#ffffff', padding: 8, borderRadius: 8 }}>
        <QRCodeSVG value={uploadUrl} size={118} />
      </div>
      <a
        href={uploadUrl}
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: '#64d2ff', fontSize: 11, fontWeight: 700, textDecoration: 'underline' }}
      >
        Open Document Upload Page
      </a>
      {docs.length > 0 && (
        <div
          style={{
            width: '100%',
            padding: '6px 8px',
            borderRadius: 8,
            background: 'rgba(48,209,88,0.1)',
            border: '1px solid rgba(48,209,88,0.3)',
            fontSize: 10,
            color: '#a3f7bf',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 3 }}>Uploaded Files ({docs.length}):</div>
          {docs.map((d: any, i: number) => (
            <div key={i} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <a
                href={d.download_url || d.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#64d2ff', textDecoration: 'underline' }}
              >
                {d.name || 'Document'}
              </a>{' '}
              ({d.type || 'doc'})
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
        {onUploadFile && (
          <>
            <input
              ref={inlineFileRef}
              type="file"
              accept=".pdf,image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadFile(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => inlineFileRef.current?.click()}
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                border: '1px solid rgba(100,210,255,0.6)',
                background: 'rgba(100,210,255,0.2)',
                color: '#7dd3fc',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              + Upload PDF / Photo
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => onAction('Done uploading')}
          style={{
            padding: '5px 10px',
            borderRadius: 8,
            border: '1px solid rgba(48,209,88,0.5)',
            background: 'rgba(48,209,88,0.2)',
            color: '#63e6be',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {docs.length > 0 ? `Done (${docs.length} Uploaded)` : 'Done / Uploaded'}
        </button>
        <button
          type="button"
          onClick={() => onAction('Skip')}
          style={{
            padding: '5px 10px',
            borderRadius: 8,
            border: '1px solid rgba(255,255,255,0.2)',
            background: 'rgba(255,255,255,0.08)',
            color: '#ccc',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Skip Upload
        </button>
      </div>
    </div>
  );
};

interface VoiceAIChatModalProps {
  onMinimize: () => void;
}

export const VoiceAIChatModal: React.FC<VoiceAIChatModalProps> = ({ onMinimize }) => {
  const {
    isCallActive,
    callStatus,
    isMuted,
    isHearingUser,
    micLevel,
    micError,
    activeModel,
    liveTranscript,
    latestUserQuery,
    messages,
    startCall,
    endCall,
    toggleCall,
    toggleMute,
    sendTextMessage,
    sendFileInChat,
    speechLang,
    setSpeechLang,
    intakeStage,
    flushSpeech,
    processingText,
    processingElapsed,
    clearChat,
    phraseGatePending,
    phrasePromptReason,
    confirmPhrase,
    confirmPhraseGate,
    dismissPhraseGate,
    listen247,
    aiMode,
    isRecordingNote,
    isDecodingNote,
    noteDurationSec,
    noteError,
    lastDecodedNote,
    clearNoteFeedback,
    startNoteRecording,
    stopNoteRecording,
    cancelNoteRecording,
  } = useVoiceCall();

  const [inputVal, setInputVal] = useState('');
  const [showFloatingBoard, setShowFloatingBoard] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const pendingUploadPurposeRef = useRef<string>('auto');

  const formatNoteTimer = (secs: number) => {
    const s = Math.max(0, Math.floor(secs));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem < 10 ? '0' : ''}${rem}`;
  };

  const handleStopNote = async (sendToChat: boolean) => {
    const res = await stopNoteRecording({ sendToChat });
    if (res && !sendToChat && res.text) {
      setInputVal(prev => (prev.trim() ? `${prev.trim()} ${res.text}` : res.text));
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  // Auto-scroll chat to bottom
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveTranscript]);

  const isSpeaking = isCallActive && callStatus === 'AI_SPEAKING';
  const isThinking = isCallActive && callStatus === 'AI_THINKING';
  const isAiBusy = isSpeaking || isThinking || isDecodingNote;

  const submitInputText = () => {
    if (isAiBusy || !inputVal.trim()) return;
    const txt = inputVal.trim();
    setInputVal('');
    clearNoteFeedback();
    sendTextMessage(txt);
    inputRef.current?.focus();
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    submitInputText();
  };

  const handleModalKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    ) {
      return;
    }
    if (e.key === 'Escape' && showFloatingBoard) {
      e.preventDefault();
      setShowFloatingBoard(false);
      return;
    }
    if (isAiBusy) return;
    if (e.target !== inputRef.current) {
      if (e.key === 'Enter' && inputVal.trim()) {
        e.preventDefault();
        submitInputText();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setInputVal(prev => prev.slice(0, -1));
        inputRef.current?.focus();
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setInputVal(prev => prev + e.key);
        inputRef.current?.focus();
      }
    }
  };

  // ── Status Color: GREEN ONLY WHEN IT CAN HEAR ME ──
  let statusColor = '#94a3b8'; // Neutral slate default
  let statusText = 'tap mic to speak';
  let modalBorder = 'rgba(255, 255, 255, 0.15)';
  let modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9)';

  if (isDecodingNote) {
    statusColor = '#38bdf8';
    statusText = 'decoding voice note...';
    modalBorder = 'rgba(56, 189, 248, 0.55)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 32px rgba(56, 189, 248, 0.32)';
  } else if (isRecordingNote) {
    statusColor = '#ff453a';
    statusText = `recording note (${formatNoteTimer(noteDurationSec)}) · real-time paused`;
    modalBorder = 'rgba(255, 69, 58, 0.6)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 34px rgba(255, 69, 58, 0.32)';
  } else if (isMuted) {
    statusColor = '#ff3b30';
    statusText = 'mic muted';
    modalBorder = 'rgba(255, 59, 48, 0.4)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 25px rgba(255, 59, 48, 0.2)';
  } else if (!isCallActive) {
    statusColor = '#94a3b8';
    statusText = 'standby · say "start chat"';
  } else if (isSpeaking) {
    statusColor = '#bf5af2';
    statusText = 'ai speaking · please wait...';
    modalBorder = 'rgba(191, 90, 242, 0.45)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 30px rgba(191, 90, 242, 0.25)';
  } else if (isThinking) {
    statusColor = '#ff9f0a';
    statusText = processingElapsed > 0 ? `processing (${processingElapsed}s)...` : 'processing query...';
    modalBorder = 'rgba(255, 159, 10, 0.55)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 32px rgba(255, 159, 10, 0.28)';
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

  const actionCircleStyle = (accent: string, active: boolean, disabled = false): React.CSSProperties => ({
    width: 72,
    height: 72,
    borderRadius: '50%',
    background: active
      ? accent.startsWith('rgba')
        ? accent
        : `${accent}2b`
      : 'rgba(13, 14, 18, 0.88)',
    border: `2px solid ${active ? accent : 'rgba(255, 255, 255, 0.22)'}`,
    color: disabled ? 'rgba(255,255,255,0.3)' : active ? '#ffffff' : 'rgba(255,255,255,0.84)',
    boxShadow: active
      ? `0 10px 26px rgba(0,0,0,0.65), 0 0 18px ${accent}55`
      : '0 10px 24px rgba(0,0,0,0.65)',
    backdropFilter: 'blur(14px)',
    WebkitBackdropFilter: 'blur(14px)',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    cursor: disabled ? 'not-allowed' : 'pointer',
    transition: 'transform 0.15s ease, background 0.2s ease, border-color 0.2s ease',
    opacity: disabled ? 0.52 : 1,
    padding: 0,
  });

  return (
    <div
      onKeyDown={handleModalKeyDown}
      onKeyUp={e => e.stopPropagation()}
      style={{
        position: 'relative',
        overflow: 'visible',
      }}
    >
      {/* ── Big Circular Action Dock bordering the Left Outer Edge (50% larger; Qwen & Mic removed) ── */}
      <div
        aria-label="Voice assistant quick controls"
        style={{
          position: 'absolute',
          right: 'calc(100% + 14px)',
          bottom: 8,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 13,
          zIndex: 5,
        }}
      >
        {/* Start / Cancel Chat */}
        <button
          type="button"
          onClick={() => (isCallActive ? endCall() : startCall())}
          title={isCallActive ? 'Cancel Chat' : 'Start Chat'}
          aria-label={isCallActive ? 'Cancel Chat' : 'Start Chat'}
          style={actionCircleStyle(isCallActive ? '#ff3b30' : '#30d158', true)}
        >
          {isCallActive ? (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#ff6b6b" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#30d158" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
          )}
          <span style={{ fontSize: 13, fontWeight: 700, fontFamily: "'Space Grotesk', sans-serif", color: isCallActive ? '#ff8a80' : '#63e6be', lineHeight: 1.05 }}>
            {isCallActive ? 'End' : 'Start'}
          </span>
        </button>

        {/* Mute / Unmute Mic */}
        <button
          type="button"
          onClick={toggleMute}
          title={isMuted ? 'Unmute Mic' : 'Mute Mic'}
          aria-label={isMuted ? 'Unmute Mic' : 'Mute Mic'}
          style={actionCircleStyle('#ff3b30', isMuted)}
        >
          {isMuted ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#ff6b6b" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="1" y1="1" x2="23" y2="23" />
              <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6" />
              <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
            </svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            </svg>
          )}
          <span style={{ fontSize: 13, fontWeight: 700, fontFamily: "'Space Grotesk', sans-serif", lineHeight: 1.05 }}>
            {isMuted ? 'Muted' : 'Mute'}
          </span>
        </button>

        {/* Floating Keyboard Toggle (KB) */}
        <button
          type="button"
          onClick={() => {
            setShowFloatingBoard(prev => !prev);
            setTimeout(() => inputRef.current?.focus(), 0);
          }}
          title={showFloatingBoard ? 'Hide floating keyboard' : 'Open floating keyboard'}
          aria-label="Toggle floating keyboard"
          style={actionCircleStyle('#30d158', showFloatingBoard)}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={showFloatingBoard ? '#30d158' : 'currentColor'} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="6" width="20" height="12" rx="2" />
            <line x1="6" y1="10" x2="6" y2="10" />
            <line x1="10" y1="10" x2="10" y2="10" />
            <line x1="14" y1="10" x2="14" y2="10" />
            <line x1="18" y1="10" x2="18" y2="10" />
            <line x1="7" y1="14" x2="17" y2="14" />
          </svg>
          <span style={{ fontSize: 13, fontWeight: 700, fontFamily: "'Space Grotesk', sans-serif", color: showFloatingBoard ? '#30d158' : undefined, lineHeight: 1.05 }}>
            KB
          </span>
        </button>

        {/* Clear Chat */}
        <button
          type="button"
          onClick={clearChat}
          title="Reset conversation history"
          aria-label="Clear Chat"
          style={actionCircleStyle('#94a3b8', false)}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
          </svg>
          <span style={{ fontSize: 13, fontWeight: 700, fontFamily: "'Space Grotesk', sans-serif", lineHeight: 1.05 }}>
            Clear
          </span>
        </button>
      </div>

      {/* ── Main Glassmorphic Voice Modal Card (+50% width/height/chat scale) ── */}
      <div
        data-testid="voice-ai-chat-card"
        style={{
          width: 'min(558px, calc(100vw - 114px))',
          height: 'min(786px, calc(100vh - 114px))',
          maxHeight: 'calc(100vh - 114px)',
          background: 'rgba(13, 14, 18, 0.78)',
          border: `1.5px solid ${modalBorder}`,
          borderRadius: 28,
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
          padding: '16px 22px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'rgba(20, 24, 28, 0.45)',
        }}
      >
        {/* AI Identity & Status Indicator */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, overflow: 'hidden' }}>
          <img
            src="/ai-avatar.jpg"
            alt="MediVERSE AI"
            data-testid="voice-modal-ai-avatar"
            style={{
              width: 44,
              height: 44,
              borderRadius: '50%',
              objectFit: 'cover',
              border: `2px solid ${statusColor}`,
              flexShrink: 0,
            }}
          />
          <div
            style={{
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: statusColor,
              boxShadow: isHearingUser ? `0 0 12px ${statusColor}` : 'none',
              animation: isHearingUser ? 'pulse 0.9s infinite ease-in-out' : 'none',
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontSize: 16,
              fontFamily: "'Space Grotesk', sans-serif",
              color: statusColor,
              fontWeight: 600,
              textTransform: 'lowercase',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: 300,
            }}
          >
            {statusText}
          </span>
        </div>

        {/* Header Action Icons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {/* Minimize Button */}
          <button
            type="button"
            onClick={() => {
              setShowFloatingBoard(false);
              onMinimize();
            }}
            title="Minimize to floating button (keeps call active)"
            style={{
              width: 54,
              height: 54,
              borderRadius: '50%',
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
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="18 15 12 9 6 15" />
            </svg>
          </button>

          {/* End Call / Close Button */}
          <button
            type="button"
            onClick={() => {
              setShowFloatingBoard(false);
              if (isCallActive) endCall();
              onMinimize();
            }}
            title="End Call and Close"
            style={{
              width: 54,
              height: 54,
              borderRadius: '50%',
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
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {/* ── Compact Clickable Mic / Notes Recorder Bar ── */}
      <div
        style={{
          padding: '13px 18px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          background: isRecordingNote
            ? 'linear-gradient(180deg, rgba(255, 69, 58, 0.1) 0%, transparent 100%)'
            : isDecodingNote
            ? 'linear-gradient(180deg, rgba(56, 189, 248, 0.1) 0%, transparent 100%)'
            : isHearingUser
            ? 'linear-gradient(180deg, rgba(48, 209, 88, 0.08) 0%, transparent 100%)'
            : 'linear-gradient(180deg, rgba(255, 255, 255, 0.02) 0%, transparent 100%)',
          transition: 'background 0.3s ease',
        }}
      >
        <style>{`@keyframes ritualSpin { to { transform: rotate(360deg); } } @keyframes ritualSweep { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } } @keyframes notePulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.85); } }`}</style>
        {isRecordingNote ? (
          <div
            data-testid="voice-notes-recorder-panel"
            style={{
              background: 'rgba(255, 69, 58, 0.12)',
              border: '1px solid rgba(255, 69, 58, 0.6)',
              borderRadius: 14,
              padding: '10px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    background: '#ff453a',
                    boxShadow: '0 0 10px #ff453a',
                    animation: 'notePulse 1s infinite ease-in-out',
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    color: '#ffb4ae',
                    fontFamily: "'Space Grotesk', sans-serif",
                    fontSize: 15,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  REC {formatNoteTimer(noteDurationSec)} · Real-time listening paused
                </span>
              </div>
              <span style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.65)', flexShrink: 0 }}>
                Speak clearly at your own pace
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="voice-notes-decode-btn"
                onClick={() => { void handleStopNote(false); }}
                title="Stop recording and decode text into the input box so you can review or edit"
                style={{
                  flex: 1,
                  minWidth: 130,
                  padding: '8px 12px',
                  borderRadius: 10,
                  border: '1px solid rgba(56, 189, 248, 0.65)',
                  background: 'rgba(56, 189, 248, 0.2)',
                  color: '#bae6fd',
                  fontSize: 13.5,
                  fontWeight: 700,
                  fontFamily: "'Space Grotesk', sans-serif",
                  cursor: 'pointer',
                }}
              >
                Stop &amp; Decode
              </button>
              <button
                type="button"
                data-testid="voice-notes-send-btn"
                onClick={() => { void handleStopNote(true); }}
                title="Stop recording, decode full audio, and send directly to MediVERSE AI"
                style={{
                  flex: 1,
                  minWidth: 130,
                  padding: '8px 12px',
                  borderRadius: 10,
                  border: 'none',
                  background: '#30d158',
                  color: '#031d0b',
                  fontSize: 13.5,
                  fontWeight: 800,
                  fontFamily: "'Space Grotesk', sans-serif",
                  cursor: 'pointer',
                }}
              >
                Decode &amp; Send
              </button>
              <button
                type="button"
                data-testid="voice-notes-cancel-btn"
                onClick={() => { void cancelNoteRecording(); }}
                title="Discard recording"
                style={{
                  padding: '8px 12px',
                  borderRadius: 10,
                  border: '1px solid rgba(255, 255, 255, 0.22)',
                  background: 'rgba(255, 255, 255, 0.08)',
                  color: '#f4f4f5',
                  fontSize: 13,
                  fontWeight: 600,
                  fontFamily: "'Space Grotesk', sans-serif",
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : isDecodingNote ? (
          <div
            data-testid="voice-notes-decoding-panel"
            style={{
              background: 'rgba(56, 189, 248, 0.14)',
              border: '1px solid rgba(56, 189, 248, 0.55)',
              borderRadius: 14,
              padding: '12px 16px',
              minHeight: 50,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              color: '#7dd3fc',
              fontFamily: "'Space Grotesk', sans-serif",
              fontSize: 15.5,
              fontWeight: 700,
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" style={{ animation: 'ritualSpin 0.9s linear infinite', flexShrink: 0 }}>
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            <span>Decoding recorded voice note...</span>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'stretch', gap: 10 }}>
            <button
              type="button"
              onClick={() => { if (!isAiBusy) toggleCall(); }}
              disabled={isAiBusy}
              title={isAiBusy ? 'Please wait until AI finishes' : isCallActive ? (isMuted ? 'Mic is muted' : 'Tap to mute or disconnect') : 'Tap to speak in real time'}
              style={{
                flex: 1,
                minWidth: 0,
                background: isThinking
                  ? 'rgba(255, 159, 10, 0.14)'
                  : isSpeaking
                  ? 'rgba(191, 90, 242, 0.14)'
                  : isHearingUser
                  ? 'rgba(48, 209, 88, 0.12)'
                  : 'rgba(0, 0, 0, 0.45)',
                border: `1px solid ${isThinking ? '#ff9f0a' : isSpeaking ? '#bf5af2' : isHearingUser ? '#30d158' : 'rgba(148, 163, 184, 0.3)'}`,
                borderRadius: 14,
                padding: '11px 14px',
                minHeight: 50,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                color: statusColor,
                fontFamily: "'Space Grotesk', sans-serif",
                fontSize: 15.5,
                fontWeight: isHearingUser || isAiBusy ? 700 : 500,
                cursor: isAiBusy ? 'wait' : 'pointer',
                transition: 'all 0.2s',
              }}
            >
              {isThinking ? (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" style={{ animation: 'ritualSpin 0.9s linear infinite', flexShrink: 0 }}>
                  <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                </svg>
              ) : isMuted ? (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="1" y1="1" x2="23" y2="23" />
                  <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6" />
                  <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
                  <line x1="12" y1="19" x2="12" y2="22" />
                </svg>
              ) : (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="22" />
                </svg>
              )}
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {phraseGatePending
                  ? `say "${confirmPhrase}" · or "stop stop stop"`
                  : isThinking
                  ? `Processing${processingText ? ` "${processingText}"` : ''}${processingElapsed > 0 ? ` (${processingElapsed}s)` : ''}...`
                  : isSpeaking
                  ? 'AI speaking — please wait to finish...'
                  : isHearingUser
                  ? liveTranscript
                    ? `"${liveTranscript}"`
                    : intakeStage === 'ASK_NAME'
                    ? 'listening patiently — speak slowly or spell (D A L...)'
                    : 'hearing you . (speak clearly)'
                  : statusText}
              </span>
            </button>

            <button
              type="button"
              data-testid="voice-notes-btn"
              onClick={() => { void startNoteRecording(); }}
              disabled={isDecodingNote || isThinking}
              title="Notes: pause real-time listening, record your full voice note, then decode"
              style={{
                minHeight: 50,
                padding: '0 15px',
                borderRadius: 14,
                background: 'rgba(56, 189, 248, 0.14)',
                border: '1px solid rgba(56, 189, 248, 0.52)',
                color: '#7dd3fc',
                fontFamily: "'Space Grotesk', sans-serif",
                fontSize: 15,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 7,
                cursor: isDecodingNote || isThinking ? 'wait' : 'pointer',
                opacity: isDecodingNote || isThinking ? 0.5 : 1,
                flexShrink: 0,
                transition: 'all 0.2s',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="3.5" fill="currentColor" />
              </svg>
              <span>Notes</span>
            </button>
          </div>
        )}

        {isHearingUser && !isRecordingNote && ['ASK_NAME', 'ASK_PHONE', 'ASK_AGE'].includes(intakeStage) && (
          <div style={{ marginTop: 6, display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={flushSpeech}
              style={{
                background: 'rgba(48, 209, 88, 0.2)',
                border: '1px solid rgba(48, 209, 88, 0.65)',
                color: '#86efac',
                borderRadius: 8,
                padding: '3px 10px',
                fontSize: 10,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Done Speaking ✓
            </button>
          </div>
        )}

        {/* Live RMS Audio Level Bar / Animated Processing Progress + Active Engine */}
        <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, height: 6, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden', position: 'relative' }}>
            {isThinking || isDecodingNote ? (
              <div
                style={{
                  width: '35%',
                  height: '100%',
                  background: isDecodingNote
                    ? 'linear-gradient(90deg, #38bdf8, #63e6be)'
                    : 'linear-gradient(90deg, #ff9f0a, #ffd60a)',
                  animation: 'ritualSweep 1.1s ease-in-out infinite',
                }}
              />
            ) : (
              <div
                style={{
                  width: `${isMuted && !isRecordingNote ? 0 : Math.min(100, micLevel)}%`,
                  height: '100%',
                  background: isRecordingNote ? '#ff453a' : isSpeaking ? '#bf5af2' : isHearingUser ? '#30d158' : '#64d2ff',
                  transition: 'width 0.1s linear',
                }}
              />
            )}
          </div>
          <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', minWidth: 38, textAlign: 'right' }}>
            {isMuted && !isRecordingNote ? '0%' : `${Math.round(micLevel)}%`}
          </span>
          <span
            title="Active Qwen AI Runtime (best available online or offline)"
            style={{
              fontSize: 12,
              color: '#64d2ff',
              background: 'rgba(100,210,255,0.1)',
              border: '1px solid rgba(100,210,255,0.28)',
              borderRadius: 8,
              padding: '2px 8px',
              maxWidth: 180,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {isRecordingNote
              ? 'notes · recording'
              : isDecodingNote
              ? 'notes · decoding'
              : aiMode === 'simple' && (activeModel.includes('standby') || activeModel.includes('scripted'))
              ? 'simple · ask qwen'
              : activeModel.replace('offline:', '').replace('online:', '')}
          </span>
        </div>
        {(noteError || micError) && (
          <div style={{ marginTop: 8, fontSize: 13.5, color: '#ff9f0a', textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <span>{noteError || micError}</span>
            {noteError && (
              <button
                type="button"
                onClick={clearNoteFeedback}
                style={{
                  background: 'rgba(255, 159, 10, 0.16)',
                  border: '1px solid rgba(255, 159, 10, 0.4)',
                  color: '#ffd166',
                  borderRadius: 6,
                  padding: '1px 7px',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Dismiss
              </button>
            )}
          </div>
        )}
        {!noteError && lastDecodedNote && !lastDecodedNote.sent && !isRecordingNote && !isDecodingNote && (
          <div
            data-testid="voice-notes-decoded-banner"
            style={{
              marginTop: 8,
              padding: '6px 10px',
              borderRadius: 9,
              background: 'rgba(48, 209, 88, 0.12)',
              border: '1px solid rgba(48, 209, 88, 0.42)',
              fontSize: 12,
              color: '#a3f7bf',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span>
              Decoded ({lastDecodedNote.durationSec}s · {lastDecodedNote.engine}) into input box — edit or tap Send
            </span>
            <button
              type="button"
              onClick={clearNoteFeedback}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#86efac',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              OK
            </button>
          </div>
        )}
      </div>

      {/* ── Voice Gate Verification Banner (3-word confirmation phrase / face prompt) ── */}
      {phraseGatePending && (
        <div
          style={{
            margin: '10px 14px 0',
            padding: '10px 12px',
            borderRadius: 12,
            background: 'linear-gradient(135deg, rgba(255, 159, 10, 0.16), rgba(217, 22, 54, 0.16))',
            border: '1px solid rgba(255, 159, 10, 0.55)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 11.5, fontWeight: 800, color: '#ffd166', fontFamily: "'Space Grotesk', sans-serif" }}>
            {phrasePromptReason === 'face'
              ? 'FACE DETECTED • SHOULD I HELP YOU REGISTER?'
              : 'DID YOU SAY SOMETHING? SHOULD WE CONTINUE?'}
          </div>
          <div style={{ fontSize: 11.5, color: '#f4f4f5', lineHeight: 1.4, fontFamily: "'Space Grotesk', sans-serif" }}>
            Repeat 3-word phrase: <strong style={{ color: '#30d158' }}>&ldquo;{confirmPhrase}&rdquo;</strong> to start, or say{' '}
            <strong style={{ color: '#ff6b81' }}>&ldquo;stop stop stop&rdquo;</strong> to cancel &amp; close.
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
            <button
              type="button"
              onClick={confirmPhraseGate}
              style={{
                flex: 1,
                padding: '6px 10px',
                borderRadius: 8,
                border: 'none',
                background: '#30d158',
                color: '#041b0b',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Repeat &amp; Start
            </button>
            <button
              type="button"
              onClick={dismissPhraseGate}
              style={{
                flex: 1,
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid rgba(255, 59, 48, 0.55)',
                background: 'rgba(255, 59, 48, 0.18)',
                color: '#ff6b81',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Stop Stop Stop
            </button>
          </div>
        </div>
      )}

      {/* ── Scrollable Chat Messages Feed ── */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '18px 22px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {messages.length === 0 ? (
          <div
            style={{
              margin: 'auto',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 16.5,
              fontFamily: "'Space Grotesk', sans-serif",
              maxWidth: 360,
              lineHeight: 1.5,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 14,
            }}
          >
            <img
              src="/ai-avatar.jpg"
              alt="MediVERSE AI"
              style={{
                width: 92,
                height: 92,
                borderRadius: '50%',
                objectFit: 'cover',
                border: '2.5px solid rgba(100, 210, 255, 0.55)',
                boxShadow: '0 8px 28px rgba(0, 0, 0, 0.48)',
              }}
            />
            <div style={{ color: '#e2e8f0', fontWeight: 700, fontSize: 20 }}>
              Hello! Welcome to MediVERSE Hospital.
            </div>
            <div>
              Ask about symptoms, doctors, fees, or simply say <span style={{ color: '#30d158' }}>&quot;Hello&quot;</span>.
            </div>
          </div>
        ) : (
          messages.map((m, idx) => (
            <div
              key={idx}
              style={{
                alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: m.role === 'user' ? '85%' : '92%',
                display: 'flex',
                flexDirection: m.role === 'assistant' ? 'row' : 'column',
                alignItems: m.role === 'assistant' ? 'flex-start' : 'stretch',
                gap: m.role === 'assistant' ? 11 : 4,
              }}
            >
              {m.role === 'assistant' && (
                <img
                  src="/ai-avatar.jpg"
                  alt="AI"
                  style={{
                    width: 39,
                    height: 39,
                    borderRadius: '50%',
                    objectFit: 'cover',
                    border: '1.5px solid rgba(100, 210, 255, 0.45)',
                    marginTop: 4,
                    flexShrink: 0,
                  }}
                />
              )}
              <div
                style={{
                  background: m.role === 'user' ? 'rgba(48, 209, 88, 0.2)' : 'rgba(255, 255, 255, 0.06)',
                  border: `1px solid ${m.role === 'user' ? 'rgba(48, 209, 88, 0.5)' : 'rgba(255, 255, 255, 0.12)'}`,
                  borderRadius: 18,
                  padding: '12px 17px',
                  color: 'var(--text-primary)',
                  fontSize: 18,
                  fontFamily: "'Space Grotesk', sans-serif",
                  lineHeight: 1.45,
                  wordBreak: 'break-word',
                  flex: 1,
                }}
              >
                {m.content.split(/(\[.*?\]\(.*?\)|\*\*.*?\*\*)/g).map((part, pIdx) => {
                  const linkMatch = part.match(/^\[(.*?)\]\((.*?)\)$/);
                  if (linkMatch) {
                    return (
                      <a
                        key={pIdx}
                        href={linkMatch[2]}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#64d2ff', textDecoration: 'underline', fontWeight: 700 }}
                      >
                        {linkMatch[1]}
                      </a>
                    );
                  }
                  const boldMatch = part.match(/^\*\*(.*?)\*\*$/);
                  if (boldMatch) {
                    return <strong key={pIdx}>{boldMatch[1]}</strong>;
                  }
                  return <span key={pIdx} style={{ whiteSpace: 'pre-wrap' }}>{part}</span>;
                })}

                {m.role === 'assistant' && m.action === 'PROBLEM_CLASSIFIED' && (
                  <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => sendTextMessage('Yes')}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 8,
                        border: '1px solid rgba(48,209,88,0.55)',
                        background: 'rgba(48,209,88,0.18)',
                        color: '#63e6be',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Yes, Continue
                    </button>
                    <button
                      type="button"
                      onClick={() => sendTextMessage('Ask to Qwen using the hospital database to explain options and precautions')}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 8,
                        border: '1px solid rgba(100,210,255,0.6)',
                        background: 'rgba(100,210,255,0.18)',
                        color: '#7dd3fc',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Ask to Qwen
                    </button>
                    <button
                      type="button"
                      onClick={() => sendTextMessage('No')}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 8,
                        border: '1px solid rgba(255,105,97,0.45)',
                        background: 'rgba(255,105,97,0.14)',
                        color: '#ff8a80',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      No, Change
                    </button>
                  </div>
                )}

                {m.role === 'assistant' && m.action === 'SHOW_DOCUMENT_UPLOAD' && m.actionData?.session_id && (
                  <UploadDocsInlineCard
                    sessionId={m.actionData.session_id}
                    initialDocs={m.actionData.docs || []}
                    active={idx === messages.length - 1}
                    onAction={sendTextMessage}
                    onUploadFile={(f) => sendFileInChat(f, 'auto')}
                  />
                )}

                {m.role === 'assistant' && m.action === 'SHOW_DOCTORS_LIST' && m.actionData && (
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {Array.isArray(m.actionData.available) && m.actionData.available.length > 0 && (
                      <div>
                        <div style={{ fontSize: 10, fontWeight: 700, color: '#30d158', letterSpacing: '0.06em', marginBottom: 4 }}>
                          AVAILABLE NOW
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {m.actionData.available.slice(0, 8).map((d: any) => (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() => sendTextMessage(String(d.option_index || d.name))}
                              style={{
                                textAlign: 'left',
                                padding: '6px 8px',
                                borderRadius: 8,
                                border: '1px solid rgba(48,209,88,0.35)',
                                background: 'rgba(48,209,88,0.1)',
                                color: '#fff',
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              <strong>#{d.option_index} {d.name}</strong> — {d.room_number} | ~{d.wait_minutes}m | Rs. {d.fee_display}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {Array.isArray(m.actionData.busy) && m.actionData.busy.length > 0 && (
                      <div>
                        <div style={{ fontSize: 10, fontWeight: 700, color: '#ffd60a', letterSpacing: '0.06em', marginBottom: 4 }}>
                          BUSY (ACTIVE QUEUE)
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {m.actionData.busy.slice(0, 8).map((d: any) => (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() => sendTextMessage(String(d.option_index || d.name))}
                              style={{
                                textAlign: 'left',
                                padding: '6px 8px',
                                borderRadius: 8,
                                border: '1px solid rgba(255,214,10,0.35)',
                                background: 'rgba(255,214,10,0.1)',
                                color: '#fff',
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              <strong>#{d.option_index} {d.name}</strong> — Queue: {d.active_queue} | ~{d.wait_minutes}m | Rs. {d.fee_display}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {Array.isArray(m.actionData.unavailable) && m.actionData.unavailable.length > 0 && (
                      <div>
                        <div style={{ fontSize: 10, fontWeight: 700, color: '#ff6961', letterSpacing: '0.06em', marginBottom: 4 }}>
                          OTHERS / OFF-DUTY
                        </div>
                        <div style={{ fontSize: 11, color: '#aaa', display: 'flex', flexDirection: 'column', gap: 2 }}>
                          {m.actionData.unavailable.slice(0, 5).map((d: any) => (
                            <div key={d.id}>
                              #{d.option_index} {d.name} ({d.department_name}) — Unavailable
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {!m.actionData.showing_all && (
                      <button
                        type="button"
                        onClick={() => sendTextMessage('Show all doctors')}
                        style={{
                          alignSelf: 'flex-start',
                          padding: '4px 9px',
                          borderRadius: 6,
                          border: '1px solid rgba(100,210,255,0.4)',
                          background: 'rgba(100,210,255,0.12)',
                          color: '#64d2ff',
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Show All Doctors (All Departments)
                      </button>
                    )}
                  </div>
                )}

                {m.role === 'assistant' && m.action === 'CONFIRM_REGISTRATION' && (!m.quickReplies || m.quickReplies.length === 0) && (
                  <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => sendTextMessage('Yes')}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 8,
                        border: '1px solid rgba(48,209,88,0.55)',
                        background: 'rgba(48,209,88,0.2)',
                        color: '#63e6be',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Yes, Confirm Registration
                    </button>
                    <button
                      type="button"
                      onClick={() => sendTextMessage('No')}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 8,
                        border: '1px solid rgba(255,105,97,0.5)',
                        background: 'rgba(255,105,97,0.15)',
                        color: '#ff8a80',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      No, Change
                    </button>
                  </div>
                )}

                {m.role === 'assistant' && Array.isArray(m.quickReplies) && m.quickReplies.length > 0 && idx === messages.length - 1 && (
                  <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {m.quickReplies.map((qr, qIdx) => {
                      const variant = qr.variant || 'secondary';
                      const palette =
                        variant === 'primary'
                          ? { bg: 'rgba(48,209,88,0.2)', border: 'rgba(48,209,88,0.6)', color: '#63e6be' }
                          : variant === 'danger'
                          ? { bg: 'rgba(255,105,97,0.16)', border: 'rgba(255,105,97,0.55)', color: '#ff8a80' }
                          : variant === 'accent'
                          ? { bg: 'rgba(100,210,255,0.16)', border: 'rgba(100,210,255,0.55)', color: '#7dd3fc' }
                          : { bg: 'rgba(255,255,255,0.08)', border: 'rgba(255,255,255,0.24)', color: '#f4f4f5' };
                      return (
                        <button
                          key={`${qr.value}-${qIdx}`}
                          type="button"
                          disabled={isAiBusy}
                          onClick={() => {
                            if (isAiBusy) return;
                            if (qr.value === '__UPLOAD_RECEIPT__' || qr.value === '__UPLOAD_DOC__') {
                              pendingUploadPurposeRef.current = qr.value === '__UPLOAD_RECEIPT__' ? 'status_receipt' : 'auto';
                              chatFileInputRef.current?.click();
                              return;
                            }
                            sendTextMessage(qr.value);
                          }}
                          style={{
                            padding: '9px 16px',
                            borderRadius: 12,
                            border: `1px solid ${palette.border}`,
                            background: palette.bg,
                            color: palette.color,
                            fontSize: 16,
                            fontWeight: 700,
                            cursor: isAiBusy ? 'wait' : 'pointer',
                            opacity: isAiBusy ? 0.55 : 1,
                            fontFamily: "'Space Grotesk', sans-serif",
                          }}
                        >
                          {qr.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {m.role === 'assistant' && m.action === 'BOOK_TICKET' && m.actionData?.ticket_id && (() => {
                  const qrVal = buildReceiptUrl(m.actionData);
                  const waInfo = m.actionData.whatsapp_dispatch || {};
                  const waStatus = String(waInfo.status || 'QUEUED');
                  const uploadedDocs = Array.isArray(m.actionData.uploaded_docs) ? m.actionData.uploaded_docs : [];
                  const cardTicket = {
                    ticket_id: String(m.actionData.ticket_id || ''),
                    token_number: String(m.actionData.token_number || ''),
                    department_id: String(m.actionData.department_id || ''),
                    department_name: String(m.actionData.department_name || 'General Medicine'),
                    doctor_name: String(m.actionData.doctor_name || 'Duty Specialist'),
                    room_number: String(m.actionData.room_number || 'Room 101'),
                    patient_name: String(m.actionData.patient_name || 'Patient'),
                    status: (m.actionData.status || 'WAITING') as any,
                    priority_level: (m.actionData.priority_level || 'STANDARD') as any,
                    triage_score: Number(m.actionData.triage_score || 1),
                    combos_selected: Array.isArray(m.actionData.combos_selected) ? m.actionData.combos_selected : [],
                    total_fee: Number(m.actionData.total_fee || 0),
                    created_at: String(m.actionData.created_at || ''),
                    estimated_call_time: String(m.actionData.estimated_call_time || '~5-10 mins'),
                    visit_verified: Boolean(m.actionData.visit_verified),
                    receipt_version: Number(m.actionData.receipt_version || 1),
                    verified_by: m.actionData.verified_by,
                    verified_at: m.actionData.verified_at,
                    diagnosis: m.actionData.diagnosis,
                    prescription: m.actionData.prescription,
                    doctor_notes: m.actionData.doctor_notes,
                    extra_items: Array.isArray(m.actionData.extra_items) ? m.actionData.extra_items : [],
                    base_fee: m.actionData.base_fee,
                  };
                  return (
                    <div
                      style={{
                        marginTop: 10,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 8,
                        width: '100%',
                      }}
                    >
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 310,
                          borderRadius: 12,
                          overflow: 'hidden',
                          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                          background: '#ffffff',
                        }}
                      >
                        <DigitalTicketCard
                          ticket={cardTicket}
                          qrUrl={qrVal}
                          qrCaption="SCAN QR TO OPEN THIS DIGITAL RECEIPT"
                        />
                      </div>
                      <div style={{ fontSize: 10, color: waStatus === 'SENT' ? '#63e6be' : '#ffd60a', textAlign: 'center' }}>
                        WhatsApp ({m.actionData.patient_phone}):{' '}
                        {waStatus === 'SENT'
                          ? 'Delivered via WAHA + whatsapp_manager'
                          : `${waStatus} via ${waInfo.manager_folder || 'whatsapp_manager'}`}
                        {uploadedDocs.length > 0 ? ` (${uploadedDocs.length} doc(s))` : ''}
                      </div>
                      {uploadedDocs.length > 0 && (
                        <div style={{ fontSize: 10, color: '#ccc', textAlign: 'center' }}>
                          {uploadedDocs.map((d: any, i: number) => (
                            <span key={i} style={{ marginRight: 6 }}>
                              <a
                                href={d.download_url || d.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ color: '#64d2ff', textDecoration: 'underline' }}
                              >
                                {d.name || `Doc ${i + 1}`}
                              </a>
                            </span>
                          ))}
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'center' }}>
                        <a
                          href={qrVal}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ color: '#64d2ff', fontSize: 11, fontWeight: 700, textDecoration: 'underline' }}
                        >
                          Open Digital Receipt
                        </a>
                        <a
                          href={`${typeof window !== 'undefined' ? window.location.origin : ''}/api/v1/queue/ticket/${encodeURIComponent(m.actionData.ticket_id)}/pdf`}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ color: '#63e6be', fontSize: 11, fontWeight: 700, textDecoration: 'underline' }}
                        >
                          Download PDF Receipt
                        </a>
                      </div>
                    </div>
                  );
                })()}
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                  paddingLeft: 4,
                  paddingRight: 4,
                }}
              >
                <span style={{ fontSize: 10, color: 'rgba(255, 255, 255, 0.4)' }}>
                  {m.timestamp}
                </span>
              </div>
            </div>
          ))
        )}
        {isThinking && (
          <div
            style={{
              alignSelf: 'flex-start',
              maxWidth: '88%',
              background: 'rgba(255, 159, 10, 0.12)',
              border: '1px solid rgba(255, 159, 10, 0.45)',
              borderRadius: 14,
              padding: '10px 14px',
              color: '#ffd166',
              fontSize: 12,
              fontFamily: "'Space Grotesk', sans-serif",
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: '#ff9f0a' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ animation: 'ritualSpin 0.9s linear infinite', flexShrink: 0 }}>
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
              <span>Processing{processingElapsed > 0 ? ` (${processingElapsed}s)` : ''}...</span>
            </div>
            {(processingText || latestUserQuery) && (
              <div style={{ fontSize: 11, color: '#f4f4f5', opacity: 0.9 }}>
                Detected: &ldquo;{processingText || latestUserQuery}&rdquo;
              </div>
            )}
            <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.65)' }}>
              Analyzing request &amp; checking hospital doctors — please wait...
            </div>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      {/* ── Text Input Footer (Clean bottom bar inside modal) ── */}
      <div
        style={{
          padding: '10px 14px 12px 14px',
          borderTop: '1px solid rgba(255, 255, 255, 0.1)',
          background: 'rgba(15, 18, 22, 0.55)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {/* Text Input (physical keyboard always works directly; KB button toggles FloatingBoard; PDF button uploads receipts/docs) */}
        <input
          ref={chatFileInputRef}
          type="file"
          accept=".pdf,image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            const purpose = pendingUploadPurposeRef.current || 'auto';
            pendingUploadPurposeRef.current = 'auto';
            if (file) {
              void sendFileInChat(file, purpose);
            }
            e.target.value = '';
          }}
        />
        <form onSubmit={handleSendText} style={{ display: 'flex', gap: 9, alignItems: 'center' }}>
          <button
            type="button"
            disabled={isAiBusy}
            onClick={() => {
              if (isAiBusy) return;
              pendingUploadPurposeRef.current = 'auto';
              chatFileInputRef.current?.click();
            }}
            title="Upload PDF document or QR receipt photo in chat"
            style={{
              background: 'rgba(100, 210, 255, 0.14)',
              border: '1px solid rgba(100, 210, 255, 0.45)',
              borderRadius: 14,
              padding: '11px 14px',
              color: '#7dd3fc',
              fontWeight: 700,
              fontSize: 15,
              cursor: isAiBusy ? 'not-allowed' : 'pointer',
              opacity: isAiBusy ? 0.5 : 1,
              fontFamily: "'Space Grotesk', sans-serif",
              flexShrink: 0,
            }}
          >
            + PDF
          </button>
          <input
            ref={inputRef}
            type="text"
            value={inputVal}
            autoComplete="off"
            onChange={e => setInputVal(e.target.value)}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                if (showFloatingBoard) setShowFloatingBoard(false);
                else inputRef.current?.blur();
              }
            }}
            onKeyUp={e => e.stopPropagation()}
            placeholder={isDecodingNote ? 'Decoding voice note — please wait...' : isThinking ? 'Processing — please wait...' : isSpeaking ? 'AI speaking — let AI finish...' : isRecordingNote ? 'Recording voice note (or type here)...' : 'Type symptoms or question...'}
            disabled={isAiBusy}
            style={{
              flex: 1,
              background: showFloatingBoard ? 'rgba(48, 209, 88, 0.08)' : 'rgba(255, 255, 255, 0.05)',
              border: `1px solid ${showFloatingBoard ? 'rgba(48, 209, 88, 0.6)' : 'rgba(255, 255, 255, 0.15)'}`,
              borderRadius: 16,
              padding: '12px 16px',
              color: '#fff',
              fontSize: 16,
              fontFamily: "'Space Grotesk', sans-serif",
              outline: 'none',
              cursor: isAiBusy ? 'not-allowed' : 'text',
              opacity: isAiBusy ? 0.55 : 1,
              userSelect: 'text',
              WebkitUserSelect: 'text',
              pointerEvents: 'auto',
              transition: 'border-color 0.2s, background 0.2s',
            }}
          />
          <button
            type="button"
            disabled={isAiBusy}
            onClick={() => {
              if (isAiBusy) return;
              setShowFloatingBoard(prev => !prev);
              setTimeout(() => inputRef.current?.focus(), 0);
            }}
            title={showFloatingBoard ? 'Hide floating keyboard' : 'Open floating keyboard on left'}
            style={{
              background: showFloatingBoard ? 'rgba(48, 209, 88, 0.2)' : 'rgba(255, 255, 255, 0.07)',
              border: `1px solid ${showFloatingBoard ? '#30d158' : 'rgba(255, 255, 255, 0.16)'}`,
              borderRadius: 14,
              padding: '11px 14px',
              color: showFloatingBoard ? '#30d158' : 'rgba(255, 255, 255, 0.75)',
              fontWeight: 700,
              fontSize: 15,
              cursor: isAiBusy ? 'not-allowed' : 'pointer',
              opacity: isAiBusy ? 0.5 : 1,
              fontFamily: "'Space Grotesk', sans-serif",
            }}
          >
            KB
          </button>
          <button
            type="submit"
            disabled={isAiBusy}
            style={{
              background: isAiBusy ? 'rgba(255, 159, 10, 0.35)' : '#30d158',
              border: 'none',
              borderRadius: 16,
              padding: '12px 20px',
              color: isAiBusy ? '#ffd166' : '#000',
              fontWeight: 700,
              fontSize: 16,
              cursor: isAiBusy ? 'wait' : 'pointer',
              fontFamily: "'Space Grotesk', sans-serif",
            }}
          >
            {isDecodingNote ? 'Decoding...' : isThinking ? 'Wait...' : isSpeaking ? 'Speaking' : 'Send'}
          </button>
        </form>
      </div>

      <FloatingBoard
        isOpen={showFloatingBoard}
        value={inputVal}
        onChange={setInputVal}
        onSubmit={submitInputText}
        onClose={() => setShowFloatingBoard(false)}
        inputRef={inputRef}
      />
      </div>

      {/* ── Corner Bot Profile Picture Circle (Intersection of Left & Bottom Docks) ── */}
      <button
        type="button"
        data-testid="voice-modal-corner-avatar"
        aria-label="MediVERSE AI Bot Profile"
        title={isCallActive ? 'MediVERSE AI Assistant active' : 'Tap to start Voice AI Assistant'}
        onClick={() => {
          if (!isCallActive && !isMuted) startCall();
          inputRef.current?.focus();
        }}
        style={{
          position: 'absolute',
          right: 'calc(100% + 14px)',
          top: 'calc(100% + 14px)',
          width: 72,
          height: 72,
          borderRadius: '50%',
          padding: 0,
          overflow: 'hidden',
          border: `2.5px solid ${statusColor}`,
          background: '#0d0e12',
          boxShadow: `0 10px 26px rgba(0, 0, 0, 0.75), 0 0 18px ${statusColor}66`,
          cursor: 'pointer',
          zIndex: 6,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transition: 'transform 0.15s ease, border-color 0.25s ease, box-shadow 0.25s ease',
        }}
        onMouseEnter={e => (e.currentTarget.style.transform = 'scale(1.05)')}
        onMouseLeave={e => (e.currentTarget.style.transform = 'scale(1)')}
      >
        <img
          src="/ai-avatar.jpg"
          alt="MediVERSE AI Bot"
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      </button>

      {/* ── Big Circular Language Dock bordering the Bottom Outer Edge (+50% larger) ── */}
      <div
        aria-label="Speech language circular controls"
        style={{
          position: 'absolute',
          top: 'calc(100% + 14px)',
          left: 0,
          right: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 18,
          zIndex: 5,
        }}
      >
        {([
          { id: 'auto', label: 'IN+HI', title: 'Bilingual Auto (English + Hindi)' },
          { id: 'en-IN', label: 'EN-IN', title: 'English (India)' },
          { id: 'hi-IN', label: 'HI', title: 'Hindi' },
        ] as const).map(opt => {
          const active = speechLang === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSpeechLang(opt.id)}
              title={`Speech Language: ${opt.title}`}
              aria-label={`Speech Language: ${opt.label}`}
              style={{
                width: 69,
                height: 69,
                borderRadius: '50%',
                background: active ? 'rgba(48, 209, 88, 0.24)' : 'rgba(13, 14, 18, 0.88)',
                border: `2px solid ${active ? '#30d158' : 'rgba(255, 255, 255, 0.22)'}`,
                color: active ? '#63e6be' : 'rgba(255, 255, 255, 0.82)',
                boxShadow: active
                  ? '0 10px 26px rgba(0,0,0,0.65), 0 0 18px rgba(48, 209, 88, 0.35)'
                  : '0 10px 24px rgba(0,0,0,0.65)',
                backdropFilter: 'blur(14px)',
                WebkitBackdropFilter: 'blur(14px)',
                fontSize: 16,
                fontWeight: 800,
                fontFamily: "'Space Grotesk', sans-serif",
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 0,
              }}
            >
              {opt.label}
            </button>
          );
        })}
        {speechLang !== 'en-IN' && speechLang !== 'hi-IN' && speechLang !== 'auto' && (
          <div
            title={`Active Language: ${speechLang}`}
            style={{
              width: 69,
              height: 69,
              borderRadius: '50%',
              background: 'rgba(48, 209, 88, 0.24)',
              border: '2px solid #30d158',
              color: '#63e6be',
              boxShadow: '0 10px 26px rgba(0,0,0,0.65), 0 0 18px rgba(48, 209, 88, 0.35)',
              backdropFilter: 'blur(14px)',
              WebkitBackdropFilter: 'blur(14px)',
              fontSize: 16,
              fontWeight: 800,
              fontFamily: "'Space Grotesk', sans-serif",
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {speechLang.split('-')[0].toUpperCase()}
          </div>
        )}
      </div>
    </div>
  );
};
