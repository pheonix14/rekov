'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  doctorCopilotChat,
  doctorCopilotUpload,
  type DoctorCopilotAttachment,
  type DoctorCopilotResponse,
  type DoctorCopilotTicketSummary,
} from '@/services/api';
import type { AttachedDocument, Doctor, QueueTicket } from '@/types';

interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  backend?: string;
  tickets?: any[];
  doctors?: any[];
  timestamp: string;
}

interface DoctorAiChatModalProps {
  isOpen: boolean;
  disabled?: boolean;
  onClose: () => void;
  doctor: Doctor;
  currentPatient: QueueTicket | null;
  resolveDocUrl: (doc: AttachedDocument | DoctorCopilotAttachment) => string;
  onInspectDoc: (doc: { name: string; src: string; meta?: AttachedDocument['scan_meta'] }) => void;
  onTicketDocsUpdated?: () => void;
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function DoctorAiChatModal({
  isOpen,
  disabled = false,
  onClose,
  doctor,
  currentPatient,
  resolveDocUrl,
  onInspectDoc,
  onTicketDocsUpdated,
}: DoctorAiChatModalProps) {
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [attachedDocs, setAttachedDocs] = useState<DoctorCopilotAttachment[]>([]);
  const [ticketMeta, setTicketMeta] = useState<DoctorCopilotTicketSummary | null>(null);
  const [quickPrompts, setQuickPrompts] = useState<string[]>([]);
  const [activeBackend, setActiveBackend] = useState<string>('qwen');
  const [inputText, setInputText] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const loadedTicketKeyRef = useRef<string>('');

  const activeTicketId = currentPatient?.ticket_id || '';
  const patientDocsSignature = `${activeTicketId}::${currentPatient?.attached_docs?.length || 0}`;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  const applyCopilotPayload = useCallback((res: DoctorCopilotResponse, appendReply: boolean) => {
    setAttachedDocs(Array.isArray(res.attached_docs) ? res.attached_docs : []);
    setTicketMeta(res.ticket || null);
    setQuickPrompts(Array.isArray(res.quick_prompts) ? res.quick_prompts : []);
    if (res.backend) setActiveBackend(res.backend);

    if (appendReply && res.reply) {
      const assistantMsg: ChatMessageItem = {
        id: `ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: res.reply,
        backend: res.backend,
        tickets: Array.isArray(res.tickets) ? res.tickets : [],
        doctors: Array.isArray(res.doctors) ? res.doctors : [],
        timestamp: nowTimeLabel(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    }
  }, []);

  const loadInitialBrief = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    setMessages([]);
    try {
      const res = await doctorCopilotChat({
        ticket_id: activeTicketId || undefined,
        doctor_id: doctor.id,
        doctor_name: doctor.name,
        mode: 'brief',
      });
      loadedTicketKeyRef.current = patientDocsSignature;
      applyCopilotPayload(res, true);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load Qwen right now.');
    } finally {
      setIsLoading(false);
    }
  }, [activeTicketId, doctor.id, doctor.name, patientDocsSignature, applyCopilotPayload]);

  useEffect(() => {
    if (!isOpen || disabled) return;
    if (loadedTicketKeyRef.current !== patientDocsSignature || messages.length === 0) {
      loadInitialBrief();
    }
  }, [isOpen, disabled, patientDocsSignature, messages.length, loadInitialBrief]);

  const sendQuestion = async (questionText?: string) => {
    const clean = (questionText ?? inputText).trim();
    if (!clean || isLoading || disabled) return;
    if (!questionText) setInputText('');

    const userMsg: ChatMessageItem = {
      id: `usr_${Date.now()}`,
      role: 'user',
      content: clean,
      timestamp: nowTimeLabel(),
    };
    const nextHistory = [...messages, userMsg]
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);
    setErrorMsg(null);

    try {
      const res = await doctorCopilotChat({
        ticket_id: activeTicketId || undefined,
        doctor_id: doctor.id,
        doctor_name: doctor.name,
        message: clean,
        mode: 'chat',
        history: nextHistory,
      });
      applyCopilotPayload(res, true);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to get AI response.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleUploadAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeTicketId || disabled) return;
    setIsUploading(true);
    setErrorMsg(null);
    try {
      const res = await doctorCopilotUpload(activeTicketId, file, {
        doctor_id: doctor.id,
        doc_type: file.name.toLowerCase().endsWith('.pdf') ? 'lab_pdf' : 'clinical_image',
      });
      loadedTicketKeyRef.current = `${activeTicketId}::uploaded_${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: `usr_up_${Date.now()}`,
          role: 'user',
          content: `Attached & analyze new document: ${file.name}`,
          timestamp: nowTimeLabel(),
        },
      ]);
      applyCopilotPayload(res, true);
      onTicketDocsUpdated?.();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not upload clinical attachment.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleCopyReply = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  if (!isOpen || disabled) return null;

  const alerts = ticketMeta?.alerts || [];

  return (
    <div
      data-testid="doctor-ai-chat-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9998,
        background: 'rgba(6, 8, 12, 0.72)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-start',
        padding: '18px 20px',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(780px, 95vw)',
          height: 'min(88vh, 820px)',
          background: 'var(--bg-card)',
          border: '1px solid rgba(56, 151, 255, 0.45)',
          borderRadius: 14,
          boxShadow: '0 24px 70px rgba(0, 0, 0, 0.65)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: 'var(--text-primary)',
          fontFamily: "'Space Grotesk'",
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-color)',
            background: 'rgba(13, 18, 28, 0.92)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: '#34c759',
                  boxShadow: '0 0 8px rgba(52,199,89,0.8)',
                }}
              />
              <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 24, letterSpacing: '.06em', lineHeight: 1 }}>
                QWEN
              </h3>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'rgba(56, 151, 255, 0.16)',
                  border: '1px solid rgba(56, 151, 255, 0.45)',
                  color: '#7cc4ff',
                  textTransform: 'uppercase',
                }}
              >
                {attachedDocs.length} DOC{attachedDocs.length === 1 ? '' : 'S'} ATTACHED
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                Engine: {activeBackend}
              </span>
            </div>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              {currentPatient ? (
                <>
                  Patient: <strong style={{ color: 'var(--text-primary)' }}>{currentPatient.patient_name}</strong> ({currentPatient.token_number}) •{' '}
                  {currentPatient.priority_level || 'STANDARD'} • Triage {currentPatient.triage_score || 1}/10
                </>
              ) : (
                <>Signed in as {doctor.name} — ready for queue triage or patient document review</>
              )}
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {activeTicketId && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,.pdf,.txt,.md,.csv"
                  onChange={handleUploadAttachment}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    padding: '7px 12px',
                    borderRadius: 7,
                    background: 'rgba(52, 199, 89, 0.15)',
                    border: '1px solid rgba(52, 199, 89, 0.5)',
                    color: '#34c759',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: isUploading ? 'wait' : 'pointer',
                  }}
                >
                  {isUploading ? 'ATTACHING...' : '+ ATTACH FILE'}
                </button>
              </>
            )}
            <button
              type="button"
              disabled={isLoading}
              onClick={() =>
                setMessages([
                  {
                    id: `ai_clear_${Date.now()}`,
                    role: 'assistant',
                    content: 'Chat cleared. Ask Qwen about this patient, attached documents, your queue, or the whole hospital database.',
                    backend: activeBackend,
                    timestamp: nowTimeLabel(),
                  },
                ])
              }
              style={{
                padding: '7px 12px',
                borderRadius: 7,
                background: 'var(--bg-main)',
                border: '1px solid var(--border-color)',
                color: 'var(--text-secondary)',
                fontSize: 12,
                fontWeight: 700,
                cursor: isLoading ? 'wait' : 'pointer',
              }}
            >
              CLEAR
            </button>
            <button
              type="button"
              disabled={isLoading}
              onClick={loadInitialBrief}
              style={{
                padding: '7px 12px',
                borderRadius: 7,
                background: 'var(--bg-main)',
                border: '1px solid var(--border-color)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontWeight: 700,
                cursor: isLoading ? 'wait' : 'pointer',
              }}
            >
              RE-ANALYZE ALL
            </button>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '7px 12px',
                borderRadius: 7,
                background: '#D91636',
                border: 'none',
                color: '#fff',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              CLOSE
            </button>
          </div>
        </div>

        {/* Clinical Alerts Banner */}
        {alerts.length > 0 && (
          <div
            style={{
              padding: '8px 18px',
              background: 'rgba(255, 159, 10, 0.1)',
              borderBottom: '1px solid rgba(255, 159, 10, 0.35)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 6,
            }}
          >
            {alerts.map((al, i) => (
              <span
                key={i}
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: '#ffd166',
                  background: 'rgba(255, 159, 10, 0.16)',
                  border: '1px solid rgba(255, 159, 10, 0.45)',
                  borderRadius: 6,
                  padding: '3px 8px',
                }}
              >
                {al}
              </span>
            ))}
          </div>
        )}

        {/* Attached Documents Tray */}
        {attachedDocs.length > 0 && (
          <div
            style={{
              padding: '10px 18px',
              background: 'var(--bg-main)',
              borderBottom: '1px solid var(--border-color)',
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 700, color: '#7cc4ff', textTransform: 'uppercase', letterSpacing: '.08em', marginBottom: 8 }}>
              All Attached Patient Documents ({attachedDocs.length}) — Automatically Fed to AI
            </div>
            <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 4 }}>
              {attachedDocs.map((doc, idx) => {
                const docUrl = resolveDocUrl(doc);
                const isPdf = /\.pdf(\?|$)/i.test(doc.name) || String(doc.type).toLowerCase().includes('pdf');
                const meta = doc.scan_meta || undefined;
                return (
                  <div
                    key={`${doc.name}_${idx}`}
                    style={{
                      minWidth: 235,
                      maxWidth: 280,
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--bg-card)',
                      border: '1px solid var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 6,
                      flexShrink: 0,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 4,
                            background: isPdf ? 'rgba(217,22,54,0.18)' : 'rgba(56,151,255,0.18)',
                            color: isPdf ? '#ff6b81' : '#7cc4ff',
                          }}
                        >
                          {isPdf ? 'PDF' : 'FILE'}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                          {doc.name}
                        </span>
                      </div>
                      {Array.isArray(doc.highlights) && doc.highlights.length > 0 && (
                        <div style={{ marginTop: 5, fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                          {doc.highlights.slice(0, 3).join(' • ')}
                        </div>
                      )}
                    </div>
                    {docUrl && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => onInspectDoc({ name: doc.name, src: docUrl, meta: meta || undefined })}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 5,
                            background: 'rgba(56,151,255,0.16)',
                            border: '1px solid rgba(56,151,255,0.45)',
                            color: '#7cc4ff',
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          INSPECT
                        </button>
                        <a
                          href={docUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            padding: '4px 8px',
                            borderRadius: 5,
                            background: 'var(--bg-main)',
                            border: '1px solid var(--border-color)',
                            color: 'var(--text-primary)',
                            fontSize: 11,
                            fontWeight: 700,
                            textDecoration: 'none',
                          }}
                        >
                          OPEN
                        </a>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Chat Stream */}
        <div
          ref={chatScrollRef}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                style={{
                  alignSelf: isUser ? 'flex-end' : 'flex-start',
                  maxWidth: isUser ? '82%' : '96%',
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: isUser ? 'rgba(217, 22, 54, 0.16)' : 'var(--bg-main)',
                  border: isUser ? '1px solid rgba(217, 22, 54, 0.45)' : '1px solid var(--border-color)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 6 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: isUser ? '#ff8fa3' : '#7cc4ff', textTransform: 'uppercase' }}>
                    {isUser ? 'Doctor' : `Qwen${msg.backend ? ` (${msg.backend})` : ''}`}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {!isUser && (
                      <button
                        type="button"
                        onClick={() => handleCopyReply(msg.id, msg.content)}
                        style={{
                          padding: '2px 7px',
                          fontSize: 10,
                          fontWeight: 700,
                          borderRadius: 4,
                          border: '1px solid var(--border-color)',
                          background: 'var(--bg-card)',
                          color: 'var(--text-secondary)',
                          cursor: 'pointer',
                        }}
                      >
                        {copiedId === msg.id ? 'COPIED' : 'COPY NOTE'}
                      </button>
                    )}
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{msg.timestamp}</span>
                  </div>
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {msg.content}
                </div>
                {msg.tickets && msg.tickets.length > 0 && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {msg.tickets.slice(0, 4).map((t, tidx) => (
                      <div
                        key={t.ticket_id || tidx}
                        style={{
                          fontSize: 12,
                          padding: '6px 9px',
                          borderRadius: 6,
                          background: 'rgba(0,0,0,0.32)',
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
                {msg.doctors && msg.doctors.length > 0 && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {msg.doctors.slice(0, 4).map((d, didx) => (
                      <div
                        key={d.id || didx}
                        style={{
                          fontSize: 12,
                          padding: '6px 9px',
                          borderRadius: 6,
                          background: 'rgba(0,0,0,0.32)',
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
              </div>
            );
          })}

          {isLoading && (
            <div
              style={{
                alignSelf: 'flex-start',
                padding: '10px 14px',
                borderRadius: 10,
                background: 'var(--bg-main)',
                border: '1px solid rgba(56, 151, 255, 0.35)',
                color: '#7cc4ff',
                fontSize: 13,
              }}
            >
              Analyzing patient dossier, attached docs &amp; database with Qwen...
            </div>
          )}

          {errorMsg && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                background: 'rgba(217, 22, 54, 0.14)',
                border: '1px solid rgba(217, 22, 54, 0.5)',
                color: '#ff8fa3',
                fontSize: 13,
              }}
            >
              {errorMsg}
            </div>
          )}
        </div>

        {/* Quick Clinical Prompts + Input */}
        <div
          style={{
            padding: '12px 18px 16px',
            borderTop: '1px solid var(--border-color)',
            background: 'rgba(13, 18, 28, 0.92)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {quickPrompts.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {quickPrompts.map((qp) => (
                <button
                  key={qp}
                  type="button"
                  disabled={isLoading}
                  onClick={() => sendQuestion(qp)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 999,
                    background: 'rgba(56, 151, 255, 0.12)',
                    border: '1px solid rgba(56, 151, 255, 0.35)',
                    color: '#7cc4ff',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: isLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  {qp}
                </button>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}>
            <textarea
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendQuestion();
                }
              }}
              placeholder={
                currentPatient
                  ? `Ask Qwen about ${currentPatient.patient_name}, vitals, meds, labs, attached files, or DB...`
                  : 'Ask Qwen about waiting queue, attached files, doctors, or whole database...'
              }
              rows={2}
              style={{
                flex: 1,
                resize: 'none',
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--bg-main)',
                border: '1px solid var(--border-color)',
                color: 'var(--text-primary)',
                fontFamily: "'Space Grotesk'",
                fontSize: 14,
                outline: 'none',
              }}
            />
            <button
              type="button"
              disabled={isLoading || !inputText.trim()}
              onClick={() => sendQuestion()}
              style={{
                padding: '14px 20px',
                borderRadius: 8,
                background: '#3897ff',
                border: 'none',
                color: '#fff',
                fontFamily: "'Space Grotesk'",
                fontSize: 13,
                fontWeight: 800,
                letterSpacing: '.06em',
                cursor: isLoading || !inputText.trim() ? 'not-allowed' : 'pointer',
                opacity: isLoading || !inputText.trim() ? 0.45 : 1,
              }}
            >
              ASK QWEN
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
