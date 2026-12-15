'use client';

import { Suspense, useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { useVoiceCall } from '@/contexts/VoiceCallContext';

function MicIcon({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2" width="6" height="11" rx="3"></rect>
      <path d="M5 10v2a7 7 0 0 0 14 0v-2"></path>
      <line x1="12" y1="19" x2="12" y2="22"></line>
      <line x1="8" y1="22" x2="16" y2="22"></line>
    </svg>
  );
}

function SpeakerIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
    </svg>
  );
}

function VoiceAssistantContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    isCallActive,
    callStatus,
    isMuted,
    messages,
    latestTicket,
    startCall,
    toggleMute,
    sendTextMessage,
    startManualMode,
    processingElapsed,
    addMessage,
    isIvrMode,
    isRecordingNote,
    isDecodingNote,
    noteDurationSec,
    noteError,
    startNoteRecording,
    stopNoteRecording,
    cancelNoteRecording,
  } = useVoiceCall();

  const [inputVal, setInputVal] = useState('');
  const chatEndRef = useRef<HTMLDivElement>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      const pdf = searchParams?.get('pdf');
      const ticketId = searchParams?.get('ticket');
      let ticketContext = '';
      
      if (typeof window !== 'undefined') {
        try {
          const stored = localStorage.getItem('current_ticket');
          if (stored) {
            const t = JSON.parse(stored);
            const docName = /^dr\.?\s/i.test(t.doctor_name || '') ? t.doctor_name : `Dr. ${t.doctor_name}`;
            ticketContext = `Token: ${t.token_number} | ${docName} | ${t.room_number}`;
          }
        } catch {}
      }

      if (pdf && ticketId) {
        addMessage({
          role: 'assistant',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          content: `Here is your digital receipt${ticketContext ? ` (${ticketContext})` : ''}. Click [DOWNLOAD PDF](${pdf}) to save it.`
        });
        
        // Clean URL after injection
        router.replace('/voice-assistant');
      }
    }
  }, [searchParams, addMessage, router]);

  // Auto-start call on mounting voice-assistant page if not active
  useEffect(() => {
    if (!isCallActive) {
      startCall();
    }
  }, []);

  // Scroll chat to bottom on new messages
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const isAISpeaking = callStatus === 'AI_SPEAKING';
  const isThinking = callStatus === 'AI_THINKING';
  const isPageAiBusy = isAISpeaking || isThinking || isDecodingNote;

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPageAiBusy || !inputVal.trim()) return;
    const txt = inputVal.trim();
    setInputVal('');
    sendTextMessage(txt);
  };

  const statusText = isDecodingNote
    ? 'DECODING VOICE NOTE...'
    : isRecordingNote
    ? `RECORDING NOTE (${noteDurationSec}s)...`
    : isMuted
    ? 'AUDIO MUTED · NOTES READY'
    : isAISpeaking
    ? (isIvrMode ? 'IVR SPEAKING — PLEASE WAIT...' : 'AI SPEAKING — PLEASE WAIT...')
    : isThinking
    ? `PROCESSING${processingElapsed > 0 ? ` (${processingElapsed}s)` : ''}...`
    : isCallActive
    ? 'NOTES MODE READY'
    : 'STANDBY';

  return (
    <>
      <MediVERSENav currentModule="voice-assistant" />
      <style dangerouslySetInnerHTML={{__html: `
        @keyframes pulse { 0%,100%{transform:scale(1)} 50%{transform:scale(1.06)} }
        @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0.3} }
      `}} />

      <div style={{
        position: 'relative', zIndex: 10,
        height: '100vh', display: 'flex', flexDirection: 'row',
        background: 'transparent', color: 'var(--text-primary)',
        overflow: 'hidden'
      }}>

        {/* LEFT: Chat History */}
        <div style={{
          flex: '1 1 60%', display: 'flex', flexDirection: 'column',
          borderRight: '1px solid var(--border-color)',
          paddingTop: 80
        }}>
          {/* Messages Container */}
          <div style={{
            flex: 1, overflowY: 'auto', padding: '16px 24px',
            display: 'flex', flexDirection: 'column', gap: 12
          }}>
            {messages.length === 0 && (
              <div style={{
                textAlign: 'center', margin: 'auto 0', color: 'var(--text-secondary)',
                fontFamily: "'Space Grotesk', sans-serif", display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10
              }}>
                <img
                  src="/ai-avatar.jpg"
                  alt="MediVERSE AI"
                  data-testid="voice-page-ai-avatar"
                  style={{
                    width: 78, height: 78, borderRadius: '50%', objectFit: 'cover',
                    border: '2px solid rgba(100, 210, 255, 0.6)', boxShadow: '0 8px 28px rgba(0, 0, 0, 0.45)'
                  }}
                />
                <h3 style={{ fontSize: 22, color: 'var(--text-primary)', margin: 0 }}>
                  MediVERSE AI
                </h3>
                <p style={{ fontSize: 14, margin: 0 }}>
                  Hello! Welcome to MediVERSE Hospital. Tap Notes to record a voice note or type below.
                </p>
              </div>
            )}

            {messages.map((msg, i) => (
              <div key={i} style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: msg.role === 'user' ? 'flex-end' : 'flex-start'
              }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  maxWidth: '84%',
                  flexDirection: msg.role === 'user' ? 'row-reverse' : 'row'
                }}>
                  {msg.role === 'assistant' && (
                    <img
                      src="/ai-avatar.jpg"
                      alt="MediVERSE AI"
                      style={{
                        width: 30, height: 30, borderRadius: '50%', objectFit: 'cover',
                        border: '1px solid rgba(100, 210, 255, 0.45)', flexShrink: 0, marginTop: 4
                      }}
                    />
                  )}
                  <div style={{
                    padding: '12px 18px',
                    borderRadius: msg.role === 'user' ? '18px 18px 4px 18px' : '18px 18px 18px 4px',
                    background: msg.role === 'user' ? 'rgba(217, 22, 54, 0.2)' : 'var(--bg-card)',
                    border: msg.role === 'user' ? '1px solid rgba(217, 22, 54, 0.5)' : '1px solid var(--border-color)',
                    color: 'var(--text-primary)',
                    fontFamily: "'Space Grotesk', sans-serif",
                    fontSize: 15,
                    lineHeight: 1.5,
                    boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
                  }}>
                    {/* Basic markdown link parser for [text](url) */}
                    {msg.content.split(/(\[.*?\]\(.*?\))/g).map((part, pIdx) => {
                      const match = part.match(/\[(.*?)\]\((.*?)\)/);
                      if (match) {
                        return <a key={pIdx} href={match[2]} target="_blank" rel="noopener noreferrer" style={{ color: '#64d2ff', textDecoration: 'underline' }}>{match[1]}</a>;
                      }
                      return <span key={pIdx} style={{ whiteSpace: 'pre-wrap' }}>{part}</span>;
                    })}
                    {msg.role === 'assistant' && Array.isArray(msg.quickReplies) && msg.quickReplies.length > 0 && i === messages.length - 1 && (
                      <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {msg.quickReplies.map((qr, qIdx) => (
                          <button
                            key={`${qr.value}-${qIdx}`}
                            type="button"
                            disabled={isPageAiBusy && qr.value !== '__MANUAL_MODE__'}
                            onClick={() => {
                              if (qr.value === '__MANUAL_MODE__') {
                                startManualMode();
                              } else {
                                if (isPageAiBusy) return;
                                sendTextMessage(qr.value);
                              }
                            }}
                            style={{
                              padding: '7px 14px',
                              borderRadius: 10,
                              border: qr.variant === 'accent'
                                ? '1px solid rgba(100,210,255,0.6)'
                                : qr.variant === 'primary'
                                ? '1px solid rgba(48,209,88,0.6)'
                                : '1px solid rgba(255,255,255,0.24)',
                              background: qr.variant === 'accent'
                                ? 'rgba(100,210,255,0.16)'
                                : qr.variant === 'primary'
                                ? 'rgba(48,209,88,0.2)'
                                : 'rgba(255,255,255,0.08)',
                              color: qr.variant === 'accent' ? '#7dd3fc' : qr.variant === 'primary' ? '#63e6be' : '#f4f4f5',
                              fontSize: 13,
                              fontWeight: 700,
                              cursor: isPageAiBusy && qr.value !== '__MANUAL_MODE__' ? 'wait' : 'pointer',
                              opacity: isPageAiBusy && qr.value !== '__MANUAL_MODE__' ? 0.55 : 1,
                            }}
                          >
                            {qr.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <span style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 4, padding: '0 4px', marginLeft: msg.role === 'assistant' ? 40 : 0 }}>
                  {msg.timestamp}
                </span>
              </div>
            ))}

            <div ref={chatEndRef} />
          </div>

          {/* Bottom Text Input Bar */}
          <form onSubmit={handleTextSubmit} style={{
            padding: '14px 24px', borderTop: '1px solid var(--border-color)',
            display: 'flex', gap: 12, background: 'rgba(0,0,0,0.4)'
          }}>
            <input
              type="text"
              value={inputVal}
              onChange={e => setInputVal(e.target.value)}
              placeholder="Type your message or record a Note..."
              style={{
                flex: 1, padding: '12px 18px', borderRadius: 24,
                background: 'var(--bg-card)', border: '1px solid var(--border-color)',
                color: 'var(--text-primary)', fontFamily: "'Space Grotesk', sans-serif",
                fontSize: 14, outline: 'none'
              }}
            />
            <button
              type="submit"
              style={{
                padding: '0 24px', borderRadius: 24, background: '#D91636', color: '#fff',
                border: 'none', fontWeight: 700, fontFamily: "'Space Grotesk', sans-serif",
                cursor: 'pointer'
              }}
            >
              SEND
            </button>
          </form>
        </div>

        {/* RIGHT: Voice Visualizer & Call Control Console */}
        <div style={{
          flex: '1 1 40%', display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', padding: 32,
          paddingTop: 90, background: 'rgba(0,0,0,0.2)'
        }}>
          {/* Main Visualizer Orb (Tap to Record / Decode Note) */}
          <div
            onClick={() => {
              if (isDecodingNote || isThinking) return;
              if (isRecordingNote) {
                void stopNoteRecording({ sendToChat: true });
              } else {
                void startNoteRecording();
              }
            }}
            style={{
              position: 'relative', width: 220, height: 220, borderRadius: '50%',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: isDecodingNote || isThinking ? 'wait' : 'pointer', marginBottom: 32
            }}
          >
            {/* Outer Pulsing Glow Ring */}
            <div style={{
              position: 'absolute', width: 220, height: 220, borderRadius: '50%',
              background: isRecordingNote ? 'rgba(255,69,58,0.2)' : isDecodingNote ? 'rgba(56,189,248,0.2)' : isMuted ? 'rgba(255,59,48,0.15)' : isAISpeaking ? (isIvrMode ? 'rgba(0,122,255,0.2)' : 'rgba(191,90,242,0.2)') : isCallActive ? 'rgba(56,189,248,0.16)' : 'rgba(217,22,54,0.15)',
              border: `2px solid ${isRecordingNote ? '#ff453a' : isDecodingNote ? '#38bdf8' : isMuted ? '#ff3b30' : isAISpeaking ? (isIvrMode ? '#007aff' : '#bf5af2') : isCallActive ? '#38bdf8' : '#D91636'}`,
              boxShadow: `0 0 40px ${isRecordingNote ? 'rgba(255,69,58,0.5)' : isDecodingNote ? 'rgba(56,189,248,0.5)' : isMuted ? 'rgba(255,59,48,0.4)' : isAISpeaking ? (isIvrMode ? 'rgba(0,122,255,0.5)' : 'rgba(191,90,242,0.5)') : isCallActive ? 'rgba(56,189,248,0.4)' : 'rgba(217,22,54,0.4)'}`,
              animation: isRecordingNote || isAISpeaking ? 'pulse 1.2s infinite ease-in-out' : 'none'
            }} />

            {/* Inner Core Button */}
            <div style={{
              position: 'relative', zIndex: 2, width: 148, height: 148, borderRadius: '50%',
              overflow: 'hidden',
              background: isRecordingNote ? '#ff453a' : isDecodingNote ? '#38bdf8' : isMuted ? '#ff3b30' : isAISpeaking ? (isIvrMode ? '#007aff' : '#bf5af2') : isCallActive ? '#38bdf8' : '#D91636',
              border: `3px solid ${isRecordingNote ? '#ff453a' : isDecodingNote ? '#38bdf8' : isMuted ? '#ff3b30' : isAISpeaking ? '#bf5af2' : isCallActive ? '#38bdf8' : '#D91636'}`,
              display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff',
              boxShadow: '0 8px 32px rgba(0,0,0,0.55)', transition: 'all 0.3s ease'
            }}>
              <img
                src="/ai-avatar.jpg"
                alt="MediVERSE AI"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', opacity: isMuted ? 0.45 : 0.96 }}
              />
              <div style={{
                position: 'absolute', bottom: 8, right: '50%', transform: 'translateX(50%)',
                width: 34, height: 34, borderRadius: '50%', background: 'rgba(10, 12, 18, 0.78)',
                border: '1px solid rgba(255,255,255,0.28)', display: 'flex', alignItems: 'center', justifyContent: 'center'
              }}>
                {isAISpeaking ? <SpeakerIcon size={18} /> : <MicIcon size={18} />}
              </div>
            </div>
          </div>

          {/* Status Label */}
          <div style={{
            fontFamily: "'Space Grotesk', sans-serif", fontSize: 16, fontWeight: 700,
            color: isRecordingNote ? '#ff453a' : isDecodingNote ? '#38bdf8' : isMuted ? '#ff3b30' : isAISpeaking ? (isIvrMode ? '#007aff' : '#bf5af2') : isCallActive ? '#38bdf8' : '#ff4757',
            letterSpacing: '0.06em', textAlign: 'center', marginBottom: 12
          }}>
            {statusText}
          </div>
          {noteError && (
            <div style={{ fontSize: 13, color: '#ff9f0a', marginBottom: 14, textAlign: 'center' }}>
              {noteError}
            </div>
          )}

          {/* Controls Bar */}
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
            {/* Mute Audio Button */}
            <button
              onClick={toggleMute}
              style={{
                padding: '12px 20px', borderRadius: 24,
                background: isMuted ? 'rgba(255, 59, 48, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                border: isMuted ? '1px solid #ff3b30' : '1px solid var(--border-color)',
                color: isMuted ? '#ff3b30' : 'var(--text-primary)',
                fontFamily: "'Space Grotesk', sans-serif", fontWeight: 700, cursor: 'pointer'
              }}
            >
              {isMuted ? 'UNMUTE AUDIO' : 'MUTE AUDIO'}
            </button>

            {isRecordingNote ? (
              <>
                <button
                  onClick={() => { void stopNoteRecording({ sendToChat: true }); }}
                  style={{
                    padding: '12px 24px', borderRadius: 24,
                    background: '#30d158',
                    color: '#031d0b', border: 'none',
                    fontFamily: "'Space Grotesk', sans-serif", fontWeight: 800, cursor: 'pointer',
                    boxShadow: '0 4px 16px rgba(0,0,0,0.3)'
                  }}
                >
                  DECODE &amp; SEND
                </button>
                <button
                  onClick={() => { void cancelNoteRecording(); }}
                  style={{
                    padding: '12px 20px', borderRadius: 24,
                    background: 'rgba(255,255,255,0.08)',
                    color: '#fff', border: '1px solid rgba(255,255,255,0.2)',
                    fontFamily: "'Space Grotesk', sans-serif", fontWeight: 700, cursor: 'pointer'
                  }}
                >
                  CANCEL
                </button>
              </>
            ) : (
              <button
                disabled={isDecodingNote || isThinking}
                onClick={() => { void startNoteRecording(); }}
                style={{
                  padding: '12px 28px', borderRadius: 24,
                  background: isDecodingNote || isThinking ? 'rgba(56,189,248,0.3)' : '#38bdf8',
                  color: '#041824', border: 'none',
                  fontFamily: "'Space Grotesk', sans-serif", fontWeight: 800,
                  cursor: isDecodingNote || isThinking ? 'wait' : 'pointer',
                  boxShadow: '0 4px 16px rgba(0,0,0,0.3)'
                }}
              >
                {isDecodingNote ? 'DECODING NOTE...' : 'NOTES · RECORD'}
              </button>
            )}
          </div>

          {/* Latest Ticket Confirmation Card if issued */}
          {latestTicket && (
            <div style={{
              marginTop: 32, width: '100%', maxWidth: 360, background: 'var(--bg-card)',
              border: '1px solid #30d158', borderRadius: 16, padding: 18,
              boxShadow: '0 4px 20px rgba(48,209,88,0.2)', textAlign: 'center'
            }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#30d158', letterSpacing: '.08em' }}>
                TICKET ISSUED SUCCESSFULLY
              </span>
              <h4 style={{ fontSize: 24, margin: '6px 0', fontFamily: "'Bebas Neue', sans-serif" }}>
                TOKEN: {latestTicket.token_number}
              </h4>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
                {latestTicket.department_name} • {latestTicket.patient_name}
              </p>
              <button
                onClick={() => router.push(`/receipt?id=${latestTicket.ticket_id}`)}
                style={{
                  marginTop: 12, padding: '8px 16px', background: '#30d158', color: '#000',
                  border: 'none', borderRadius: 12, fontWeight: 700, fontSize: 12, cursor: 'pointer'
                }}
              >
                VIEW DIGITAL RECEIPT
              </button>
            </div>
          )}
        </div>

      </div>
    </>
  );
}

export default function VoiceAssistantPage() {
  return (
    <Suspense fallback={<div style={{ padding: 40, color: 'white', textAlign: 'center' }}>Loading Voice Assistant...</div>}>
      <VoiceAssistantContent />
    </Suspense>
  );
}
