'use client';

import React, { useState, useRef, useEffect } from 'react';
import { api } from '@/services/api';

interface MiniMessage {
  role: 'user' | 'assistant';
  content: string;
  source?: string;
  tickets?: any[];
  doctors?: any[];
  timestamp: string;
}

interface ReceptionistMiniQwenChatProps {
  inline?: boolean;
  onMutated?: () => void;
  onSignOut?: () => void;
}

const MINI_PROMPTS = [
  'Summarize whole database & queue',
  'Total revenue and fees billed',
  'Which doctors are absent or available?',
  'Show all waiting patients',
];

export const ReceptionistMiniQwenChat: React.FC<ReceptionistMiniQwenChatProps> = ({
  inline = false,
  onMutated,
  onSignOut,
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(inline);
  const [input, setInput] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [messages, setMessages] = useState<MiniMessage[]>([
    {
      role: 'assistant',
      content:
        'Qwen Receptionist DB Assistant active. I read the full hospital database (tickets, doctors, departments, combos, backups, fees). Ask anything.',
      source: 'qwen:ready',
      timestamp: 'Now',
    },
  ]);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading, isOpen]);

  useEffect(() => {
    const onOpen = () => {
      setIsOpen(true);
      setTimeout(() => inputRef.current?.focus(), 60);
    };
    window.addEventListener('open-qwen-mini-chat', onOpen);
    return () => window.removeEventListener('open-qwen-mini-chat', onOpen);
  }, []);

  useEffect(() => {
    if (inline || typeof document === 'undefined') return;
    document.body.classList.toggle('ai-mini-chat-open', isOpen);
    return () => {
      document.body.classList.remove('ai-mini-chat-open');
    };
  }, [isOpen, inline]);

  const handleSignOutClick = () => {
    if (onSignOut) {
      onSignOut();
      return;
    }
    try {
      localStorage.removeItem('auth_token');
      localStorage.removeItem('user_role');
      localStorage.removeItem('user_id');
      localStorage.removeItem('user_name');
    } catch {}
    window.dispatchEvent(new Event('rekov-role-change'));
    window.location.href = '/';
  };

  const sendQuery = async (customText?: string) => {
    const text = (customText !== undefined ? customText : input).trim();
    if (!text || loading) return;

    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const historyPayload = messages
      .filter(m => m.source !== 'qwen:ready')
      .slice(-6)
      .map(m => ({ role: m.role, content: m.content }));

    setMessages(prev => [...prev, { role: 'user', content: text, timestamp: now }]);
    if (customText === undefined) setInput('');
    setLoading(true);

    try {
      const res = await api.post('/receptionist/ai-helper', {
        query: text,
        history: historyPayload,
        use_qwen: true,
      });

      const replyTs = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: res?.reply || 'No database response returned.',
          source: res?.source || 'qwen',
          tickets: Array.isArray(res?.tickets) ? res.tickets : [],
          doctors: Array.isArray(res?.doctors) ? res.doctors : [],
          timestamp: replyTs,
        },
      ]);

      if (res?.mutated) {
        onMutated?.();
        window.dispatchEvent(new CustomEvent('receptionist-db-mutated'));
      }
    } catch (err: any) {
      const errTs = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: err?.response?.data?.detail || err?.message || 'Could not reach Qwen database endpoint.',
          source: 'error',
          timestamp: errTs,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) {
    return (
      <aside
        aria-label="Receptionist Qwen Mini DB Chat"
        style={
          inline
            ? { width: '100%' }
            : {
                position: 'fixed',
                right: 20,
                bottom: 20,
                zIndex: 99990,
                pointerEvents: 'auto',
              }
        }
      >
        <button
          type="button"
          onClick={() => {
            setIsOpen(true);
            setTimeout(() => inputRef.current?.focus(), 60);
          }}
          style={{
            width: inline ? '100%' : 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '11px 16px',
            borderRadius: inline ? 12 : 999,
            background: 'rgba(13, 14, 18, 0.94)',
            border: '1.5px solid #D91636',
            color: '#fff',
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 12,
            fontWeight: 800,
            letterSpacing: '0.04em',
            cursor: 'pointer',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
            backdropFilter: 'blur(12px)',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: '#34c759',
                boxShadow: '0 0 8px #34c759',
                display: 'inline-block',
              }}
            />
            <span>QWEN DB POPUP</span>
          </span>
          <span style={{ color: '#ff6b81', fontSize: 10, fontWeight: 700 }}>OPEN</span>
        </button>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Receptionist Qwen Mini DB Chat"
      style={
        inline
          ? {
              width: '100%',
              height: 540,
              display: 'flex',
              flexDirection: 'column',
              background: 'var(--bg-card)',
              border: '1.5px solid rgba(217, 22, 54, 0.65)',
              borderRadius: 14,
              boxShadow: '0 10px 30px rgba(0, 0, 0, 0.45)',
              overflow: 'hidden',
              fontFamily: "'Space Grotesk', sans-serif",
            }
          : {
              position: 'fixed',
              right: 20,
              bottom: 20,
              width: 396,
              maxWidth: 'calc(100vw - 28px)',
              height: 510,
              maxHeight: 'calc(100vh - 96px)',
              zIndex: 99990,
              display: 'flex',
              flexDirection: 'column',
              background: 'rgba(13, 14, 18, 0.96)',
              border: '1.5px solid rgba(217, 22, 54, 0.78)',
              borderRadius: 16,
              boxShadow: '0 22px 60px rgba(0, 0, 0, 0.85)',
              backdropFilter: 'blur(20px)',
              overflow: 'hidden',
              pointerEvents: 'auto',
              fontFamily: "'Space Grotesk', sans-serif",
            }
      }
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          background: 'linear-gradient(90deg, rgba(217, 22, 54, 0.22), rgba(20, 22, 28, 0.95))',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: '#34c759',
                boxShadow: '0 0 6px #34c759',
              }}
            />
            <span style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 19, letterSpacing: '0.06em', color: '#fff' }}>
              QWEN DB MINI CHAT
            </span>
          </div>
          <div style={{ fontSize: 10, color: '#a1a1aa', fontWeight: 600 }}>
            Full Database Q&amp;A (SQLite + CSV + Backups)
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            title="Sign out Receptionist and return AI chat to normal user mode"
            onClick={handleSignOutClick}
            style={{
              padding: '4px 8px',
              borderRadius: 6,
              border: '1px solid rgba(217, 22, 54, 0.65)',
              background: 'rgba(217, 22, 54, 0.16)',
              color: '#ff6b81',
              fontSize: 10,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Sign Out
          </button>
          <button
            type="button"
            title="Reset chat"
            onClick={() =>
              setMessages([
                {
                  role: 'assistant',
                  content: 'Chat cleared. Ask Qwen any question about the hospital database.',
                  source: 'qwen:ready',
                  timestamp: 'Now',
                },
              ])
            }
            style={{
              padding: '4px 8px',
              borderRadius: 6,
              border: '1px solid rgba(255,255,255,0.14)',
              background: 'rgba(255,255,255,0.04)',
              color: '#d4d4d8',
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Clear
          </button>
          <button
            type="button"
            title="Minimize Qwen Mini Chat"
            onClick={() => setIsOpen(false)}
            style={{
              width: 26,
              height: 26,
              borderRadius: 6,
              border: '1px solid rgba(255,255,255,0.16)',
              background: 'rgba(255,255,255,0.06)',
              color: '#fff',
              fontSize: 15,
              fontWeight: 800,
              cursor: 'pointer',
              lineHeight: 1,
            }}
          >
            -
          </button>
        </div>
      </div>

      {/* Quick Prompts */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          padding: '8px 12px',
          overflowX: 'auto',
          borderBottom: '1px solid rgba(255,255,255,0.06)',
          flexShrink: 0,
        }}
      >
        {MINI_PROMPTS.map(p => (
          <button
            key={p}
            type="button"
            onClick={() => sendQuery(p)}
            disabled={loading}
            style={{
              padding: '4px 9px',
              borderRadius: 999,
              border: '1px solid rgba(255,255,255,0.14)',
              background: 'rgba(255,255,255,0.04)',
              color: '#e4e4e7',
              fontSize: 10,
              fontWeight: 700,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            {p}
          </button>
        ))}
      </div>

      {/* Message List */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        {messages.map((m, idx) => (
          <div
            key={idx}
            style={{
              alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
              maxWidth: '92%',
              background:
                m.role === 'user'
                  ? 'linear-gradient(135deg, rgba(217, 22, 54, 0.28), rgba(160, 14, 38, 0.36))'
                  : 'rgba(255, 255, 255, 0.05)',
              border:
                m.role === 'user'
                  ? '1px solid rgba(217, 22, 54, 0.55)'
                  : '1px solid rgba(255, 255, 255, 0.09)',
              borderRadius: 11,
              padding: '8px 10px',
            }}
          >
            <div style={{ fontSize: 12.5, lineHeight: 1.45, color: '#f4f4f5', whiteSpace: 'pre-wrap' }}>
              {m.content}
            </div>

            {m.tickets && m.tickets.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {m.tickets.slice(0, 4).map((t, tidx) => (
                  <div
                    key={t.ticket_id || tidx}
                    style={{
                      fontSize: 11,
                      padding: '4px 7px',
                      borderRadius: 6,
                      background: 'rgba(0,0,0,0.35)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      color: '#d4d4d8',
                    }}
                  >
                    <strong style={{ color: '#fff' }}>{t.token_number}</strong> • {t.patient_name || 'Walk-in'} •{' '}
                    <span style={{ color: '#3897ff' }}>{t.status}</span> • Rs.{t.total_fee ?? 0}
                  </div>
                ))}
              </div>
            )}

            {m.doctors && m.doctors.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {m.doctors.slice(0, 4).map((d, didx) => (
                  <div
                    key={d.id || didx}
                    style={{
                      fontSize: 11,
                      padding: '4px 7px',
                      borderRadius: 6,
                      background: 'rgba(0,0,0,0.35)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      color: '#d4d4d8',
                    }}
                  >
                    <strong style={{ color: '#fff' }}>{d.name}</strong> • {d.room_number} •{' '}
                    <span style={{ color: d.is_available ? '#34c759' : '#ff453a' }}>
                      {d.is_available ? 'AVAILABLE' : 'ABSENT'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                marginTop: 4,
                fontSize: 9.5,
                color: '#71717a',
              }}
            >
              <span>{m.timestamp}</span>
              {m.source && <span>{m.source}</span>}
            </div>
          </div>
        ))}

        {loading && (
          <div
            style={{
              alignSelf: 'flex-start',
              fontSize: 11.5,
              color: '#ff9f0a',
              padding: '6px 10px',
              borderRadius: 10,
              background: 'rgba(255, 159, 10, 0.1)',
              border: '1px solid rgba(255, 159, 10, 0.25)',
            }}
          >
            Qwen is reading database records...
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {/* Input Bar */}
      <form
        onSubmit={e => {
          e.preventDefault();
          sendQuery();
        }}
        style={{
          display: 'flex',
          gap: 7,
          padding: '10px 12px',
          borderTop: '1px solid rgba(255,255,255,0.08)',
          background: 'rgba(0,0,0,0.35)',
        }}
      >
        <input
          ref={inputRef}
          type="text"
          autoComplete="off"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.stopPropagation()}
          onKeyUp={e => e.stopPropagation()}
          placeholder="Ask Qwen about whole database..."
          style={{
            flex: 1,
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid rgba(255,255,255,0.16)',
            background: '#16181f',
            color: '#fff',
            fontSize: 12,
            outline: 'none',
            cursor: 'text',
            userSelect: 'text',
            WebkitUserSelect: 'text',
            fontFamily: "'Space Grotesk', sans-serif",
          }}
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          style={{
            padding: '8px 13px',
            borderRadius: 8,
            border: 'none',
            background: loading || !input.trim() ? '#3f3f46' : '#D91636',
            color: '#fff',
            fontSize: 12,
            fontWeight: 800,
            cursor: loading || !input.trim() ? 'not-allowed' : 'pointer',
          }}
        >
          Ask
        </button>
      </form>
    </aside>
  );
};
