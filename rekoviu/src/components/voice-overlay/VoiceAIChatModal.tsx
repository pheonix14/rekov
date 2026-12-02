'use client';

import React, { useState, useRef, useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { buildReceiptUrl } from '@/components/kiosk/DigitalTicketCard';
import { useVoiceCall } from '@/contexts/VoiceCallContext';
import { FloatingBoard } from '../floating-board';

interface UploadDocsInlineCardProps {
  sessionId: string;
  initialDocs?: any[];
  active: boolean;
  onAction: (msg: string) => void;
}

const UploadDocsInlineCard: React.FC<UploadDocsInlineCardProps> = ({
  sessionId,
  initialDocs = [],
  active,
  onAction,
}) => {
  const [docs, setDocs] = useState<any[]>(initialDocs);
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
    micMode,
    micError,
    activeModel,
    liveTranscript,
    messages,
    startCall,
    endCall,
    toggleCall,
    toggleMute,
    switchMicMode,
    sendTextMessage,
    teachSttCorrection,
    speechLang,
    setSpeechLang,
    interruptAI,
    clearChat,
    phraseGatePending,
    phrasePromptReason,
    confirmPhrase,
    confirmPhraseGate,
    dismissPhraseGate,
  } = useVoiceCall();

  const [inputVal, setInputVal] = useState('');
  const [teachingIdx, setTeachingIdx] = useState<number | null>(null);
  const [teachVal, setTeachVal] = useState('');
  const [showFloatingBoard, setShowFloatingBoard] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-scroll chat to bottom
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveTranscript]);

  const submitInputText = () => {
    if (!inputVal.trim()) return;
    const txt = inputVal.trim();
    setInputVal('');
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

  const isSpeaking = isCallActive && callStatus === 'AI_SPEAKING';
  const isThinking = isCallActive && callStatus === 'AI_THINKING';

  // ── Status Color: GREEN ONLY WHEN IT CAN HEAR ME ──
  let statusColor = '#94a3b8'; // Neutral slate default
  let statusText = 'tap mic to speak';
  let modalBorder = 'rgba(255, 255, 255, 0.15)';
  let modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9)';

  if (isMuted) {
    statusColor = '#ff3b30';
    statusText = 'mic muted';
    modalBorder = 'rgba(255, 59, 48, 0.4)';
    modalGlow = '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 25px rgba(255, 59, 48, 0.2)';
  } else if (!isCallActive) {
    statusColor = '#94a3b8';
    statusText = 'standby · say "start chat"';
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
      onKeyDown={handleModalKeyDown}
      onKeyUp={e => e.stopPropagation()}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {/* Minimize Button */}
          <button
            type="button"
            onClick={() => {
              setShowFloatingBoard(false);
              onMinimize();
            }}
            title="Minimize to floating button (keeps call active)"
            style={{
              width: 42,
              height: 42,
              borderRadius: 21,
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
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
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
              width: 42,
              height: 42,
              borderRadius: 21,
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
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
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
            {phraseGatePending
              ? `say "${confirmPhrase}" · or "stop stop stop"`
              : isHearingUser
              ? liveTranscript
                ? `"${liveTranscript}"`
                : 'hearing you . (say "stop stop stop" to stop)'
              : statusText}
          </span>
        </button>

        {/* Live RMS Audio Level Bar, Active Qwen Engine & Mic Error Feedback */}
        <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, height: 4, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
            <div
              style={{
                width: `${isMuted ? 0 : Math.min(100, micLevel)}%`,
                height: '100%',
                background: isHearingUser ? '#30d158' : '#64d2ff',
                transition: 'width 0.1s linear',
              }}
            />
          </div>
          <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.45)', minWidth: 32, textAlign: 'right' }}>
            {isMuted ? '0%' : `${Math.round(micLevel)}%`}
          </span>
          <span
            title="Active Qwen AI Runtime (best available online or offline)"
            style={{
              fontSize: 9,
              color: '#64d2ff',
              background: 'rgba(100,210,255,0.1)',
              border: '1px solid rgba(100,210,255,0.28)',
              borderRadius: 6,
              padding: '1px 6px',
              maxWidth: 130,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {activeModel.replace('offline:', '').replace('online:', '')}
          </span>
        </div>
        {micError && (
          <div style={{ marginTop: 6, fontSize: 11, color: '#ff9f0a', textAlign: 'center' }}>
            {micError}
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
              maxWidth: 250,
              lineHeight: 1.5,
            }}
          >
            Ask about symptoms, doctors, fees, or simply say <span style={{ color: '#30d158' }}>&quot;Hello&quot;</span>.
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

                {m.role === 'assistant' && m.action === 'SHOW_DOCUMENT_UPLOAD' && m.actionData?.session_id && (
                  <UploadDocsInlineCard
                    sessionId={m.actionData.session_id}
                    initialDocs={m.actionData.docs || []}
                    active={idx === messages.length - 1}
                    onAction={sendTextMessage}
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
                          {m.actionData.available.slice(0, 6).map((d: any) => (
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
                          {m.actionData.busy.slice(0, 6).map((d: any) => (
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

                {m.role === 'assistant' && m.action === 'CONFIRM_REGISTRATION' && (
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

                {m.role === 'assistant' && m.action === 'BOOK_TICKET' && m.actionData?.ticket_id && (() => {
                  const qrVal = buildReceiptUrl(m.actionData);
                  const waInfo = m.actionData.whatsapp_dispatch || {};
                  const waStatus = String(waInfo.status || 'QUEUED');
                  const uploadedDocs = Array.isArray(m.actionData.uploaded_docs) ? m.actionData.uploaded_docs : [];
                  return (
                    <div
                      style={{
                        marginTop: 10,
                        padding: 10,
                        borderRadius: 10,
                        background: 'rgba(0,0,0,0.42)',
                        border: '1px solid rgba(48,209,88,0.45)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <div style={{ background: '#ffffff', padding: 8, borderRadius: 8 }}>
                        <QRCodeSVG value={qrVal} size={120} />
                      </div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#63e6be', textAlign: 'center' }}>
                        Receipt QR — Reg #{m.actionData.reg_number || ''} | {m.actionData.token_number}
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
                      <a
                        href={qrVal}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#64d2ff', fontSize: 11, fontWeight: 700, textDecoration: 'underline' }}
                      >
                        Open Digital Receipt
                      </a>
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
                {m.role === 'user' && (
                  <button
                    type="button"
                    onClick={() => {
                      setTeachingIdx(teachingIdx === idx ? null : idx);
                      setTeachVal('');
                    }}
                    title="Teach AI what you actually said so it learns your accent"
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#64d2ff',
                      fontSize: 10,
                      fontWeight: 700,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    Teach
                  </button>
                )}
              </div>
              {m.role === 'user' && teachingIdx === idx && (
                <form
                  onSubmit={async e => {
                    e.preventDefault();
                    const corr = teachVal.trim();
                    if (!corr) return;
                    setTeachingIdx(null);
                    setTeachVal('');
                    await teachSttCorrection(m.content, corr);
                  }}
                  style={{ display: 'flex', gap: 4, marginTop: 4 }}
                >
                  <input
                    type="text"
                    value={teachVal}
                    onChange={e => setTeachVal(e.target.value)}
                    placeholder="What did you say? (e.g. cancel chat)"
                    style={{
                      flex: 1,
                      minWidth: 165,
                      background: 'rgba(0,0,0,0.6)',
                      border: '1px solid #64d2ff',
                      borderRadius: 8,
                      padding: '4px 8px',
                      color: '#fff',
                      fontSize: 11,
                      outline: 'none',
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      background: '#64d2ff',
                      color: '#000',
                      border: 'none',
                      borderRadius: 8,
                      padding: '4px 8px',
                      fontSize: 10,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Learn
                  </button>
                </form>
              )}
            </div>
          ))
        )}
        {isThinking && (
          <div
            style={{
              alignSelf: 'flex-start',
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 159, 10, 0.35)',
              borderRadius: 14,
              padding: '8px 14px',
              color: '#ff9f0a',
              fontSize: 12,
              fontFamily: "'Space Grotesk', sans-serif",
              fontWeight: 600,
            }}
          >
            thinking...
          </div>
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
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            {/* Start/Cancel Chat quick button */}
            <button
              type="button"
              onClick={() => (isCallActive ? endCall() : startCall())}
              style={{
                background: isCallActive ? 'rgba(255, 59, 48, 0.16)' : 'rgba(48, 209, 88, 0.18)',
                border: `1px solid ${isCallActive ? '#ff3b30' : '#30d158'}`,
                color: isCallActive ? '#ff6b6b' : '#30d158',
                borderRadius: 12,
                padding: '4px 10px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                fontFamily: "'Space Grotesk', sans-serif",
              }}
            >
              {isCallActive ? 'Cancel Chat' : 'Start Chat'}
            </button>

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

          {/* Language Switcher (IN+HI Auto / English IN / Hindi) + Clear + Mic */}
          <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
            {([
              { id: 'auto', label: 'IN+HI' },
              { id: 'en-IN', label: 'EN-IN' },
              { id: 'hi-IN', label: 'HI' },
            ] as const).map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSpeechLang(opt.id)}
                title={`Speech Language: ${opt.label}`}
                style={{
                  background: speechLang === opt.id ? 'rgba(48, 209, 88, 0.2)' : 'rgba(255,255,255,0.05)',
                  border: `1px solid ${speechLang === opt.id ? '#30d158' : 'rgba(255,255,255,0.12)'}`,
                  color: speechLang === opt.id ? '#30d158' : 'var(--text-muted)',
                  borderRadius: 8,
                  padding: '2px 6px',
                  fontSize: 9,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={clearChat}
              title="Reset conversation history"
              style={{
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                color: 'var(--text-muted)',
                borderRadius: 10,
                padding: '3px 8px',
                fontSize: 10,
                fontWeight: 600,
                cursor: 'pointer',
                fontFamily: "'Space Grotesk', sans-serif",
              }}
            >
              Clear
            </button>
            <button
              type="button"
              onClick={switchMicMode}
              title="Switch between Browser Microphone and Host Kiosk Microphone"
              style={{
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.14)',
                color: micMode === 'host_mic_ws' ? '#64d2ff' : 'var(--text-muted)',
                borderRadius: 10,
                padding: '3px 8px',
                fontSize: 10,
                fontWeight: 600,
                cursor: 'pointer',
                fontFamily: "'Space Grotesk', sans-serif",
              }}
            >
              {micMode === 'host_mic_ws' ? 'Mic: Host' : 'Mic: Browser'}
            </button>
          </div>
        </div>

        {/* Text Input (physical keyboard always works directly; KB button toggles FloatingBoard) */}
        <form onSubmit={handleSendText} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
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
            placeholder="Type symptoms or question..."
            style={{
              flex: 1,
              background: showFloatingBoard ? 'rgba(48, 209, 88, 0.08)' : 'rgba(255, 255, 255, 0.05)',
              border: `1px solid ${showFloatingBoard ? 'rgba(48, 209, 88, 0.6)' : 'rgba(255, 255, 255, 0.15)'}`,
              borderRadius: 14,
              padding: '8px 12px',
              color: '#fff',
              fontSize: 12,
              fontFamily: "'Space Grotesk', sans-serif",
              outline: 'none',
              cursor: 'text',
              userSelect: 'text',
              WebkitUserSelect: 'text',
              pointerEvents: 'auto',
              transition: 'border-color 0.2s, background 0.2s',
            }}
          />
          <button
            type="button"
            onClick={() => {
              setShowFloatingBoard(prev => !prev);
              setTimeout(() => inputRef.current?.focus(), 0);
            }}
            title={showFloatingBoard ? 'Hide floating keyboard' : 'Open floating keyboard on left'}
            style={{
              background: showFloatingBoard ? 'rgba(48, 209, 88, 0.2)' : 'rgba(255, 255, 255, 0.07)',
              border: `1px solid ${showFloatingBoard ? '#30d158' : 'rgba(255, 255, 255, 0.16)'}`,
              borderRadius: 12,
              padding: '7px 9px',
              color: showFloatingBoard ? '#30d158' : 'rgba(255, 255, 255, 0.75)',
              fontWeight: 700,
              fontSize: 11,
              cursor: 'pointer',
              fontFamily: "'Space Grotesk', sans-serif",
            }}
          >
            KB
          </button>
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

      <FloatingBoard
        isOpen={showFloatingBoard}
        value={inputVal}
        onChange={setInputVal}
        onSubmit={submitInputText}
        onClose={() => setShowFloatingBoard(false)}
        inputRef={inputRef}
      />
    </div>
  );
};
