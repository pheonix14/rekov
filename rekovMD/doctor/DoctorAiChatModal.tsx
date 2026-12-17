import { type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Copy, FilePlus2, Mic, RefreshCw, Send, Trash2, X } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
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
  const [isListening, setIsListening] = useState<boolean>(false);
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const loadedTicketKeyRef = useRef<string>('');
  const recognitionRef = useRef<any>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isLoading && !isUploading) {
      setElapsedMs(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 200);
    return () => window.clearInterval(timer);
  }, [isLoading, isUploading]);

  const activeTicketId = currentPatient?.ticket_id || '';
  const patientDocsSignature = [
    activeTicketId,
    currentPatient?.status || '',
    currentPatient?.attached_docs?.length || 0,
    currentPatient?.extra_notes || '',
    currentPatient?.diagnosis || '',
    currentPatient?.prescription || '',
    currentPatient?.doctor_notes || '',
    currentPatient?.triage_score ?? '',
    Array.isArray(currentPatient?.combos_selected) ? currentPatient.combos_selected.join(',') : '',
  ].join('::');

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (typeof document !== 'undefined' && document.querySelector("[data-testid='doctor-doc-preview-modal']")) {
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {}
        recognitionRef.current = null;
      }
      setIsListening(false);
    };
  }, [isOpen]);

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
      setErrorMsg(err?.message || 'Unable to reach clinical AI copilot.');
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

  const handleUploadAttachment = async (e: ChangeEvent<HTMLInputElement>) => {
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
          content: `Attach and analyze clinical file: ${file.name}`,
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
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {}
  };

  const toggleVoiceInput = () => {
    if (isListening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
      setIsListening(false);
      return;
    }
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setErrorMsg('Voice input is not supported in this browser.');
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = 'en-IN';
      rec.interimResults = true;
      rec.continuous = false;
      rec.onstart = () => setIsListening(true);
      rec.onresult = (event: any) => {
        let transcript = '';
        let isFinal = false;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          transcript += event.results[i][0].transcript;
          if (event.results[i].isFinal) isFinal = true;
        }
        setInputText(transcript);
        if (isFinal && transcript.trim()) {
          setIsListening(false);
          sendQuestion(transcript.trim());
        }
      };
      rec.onerror = () => setIsListening(false);
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      rec.start();
    } catch {
      setIsListening(false);
    }
  };

  if (!isOpen || disabled) return null;

  const alerts = ticketMeta?.alerts || [];
  const thinking = isLoading || isUploading;

  return (
    <div onClick={onClose} className="rmd-popup-backdrop">
      <aside
        data-testid="doctor-ai-chat-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Ask Assistant"
        onClick={(e) => e.stopPropagation()}
        className="rmd-copilot-popup"
      >
        <div
          style={{
            padding: '13px 16px',
            borderBottom: '1px solid var(--md-outline)',
            background: 'var(--md-surface-rail)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0, flex: 1 }}>
            <span className={`rmd-copilot-halo ${thinking ? 'is-thinking' : ''}`} aria-hidden="true">
              <Bot size={16} strokeWidth={1.7} />
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h3 className="rmd-section-heading">Ask Assistant</h3>
                <span className="rmd-badge rmd-badge-green rmd-num">
                  {attachedDocs.length} doc{attachedDocs.length === 1 ? '' : 's'}
                </span>
                <span className="rmd-badge rmd-badge-muted rmd-mono">
                  {thinking ? `thinking ${(elapsedMs / 1000).toFixed(1)}s` : activeBackend}
                </span>
              </div>
              <p className="rmd-muted" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 2 }}>
                {currentPatient
                  ? `${currentPatient.patient_name} (${currentPatient.token_number}) · ${currentPatient.priority_level || 'STANDARD'}`
                  : `${doctor.name} · Patient docs, queue & DB assistant`}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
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
                  className="rmd-btn rmd-btn-sm"
                  title="Attach file to ticket & analyze"
                >
                  {isUploading ? <Spinner size="xs" label="Uploading file" /> : <FilePlus2 size={13} strokeWidth={1.7} />}
                  <span>{isUploading ? 'Uploading' : 'Attach'}</span>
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
                    content: 'Chat cleared. Ask Assistant about this patient, attached documents, or queue.',
                    backend: activeBackend,
                    timestamp: nowTimeLabel(),
                  },
                ])
              }
              className="rmd-icon-btn"
              title="Clear chat"
            >
              <Trash2 size={14} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              disabled={isLoading}
              onClick={loadInitialBrief}
              className="rmd-icon-btn"
              title="Re-analyze patient"
            >
              {isLoading ? <Spinner size="xs" label="Refreshing" /> : <RefreshCw size={14} strokeWidth={1.6} />}
            </button>
            <button type="button" onClick={onClose} className="rmd-icon-btn" aria-label="Close Ask Assistant">
              <X size={16} strokeWidth={1.7} />
            </button>
          </div>
        </div>

        {thinking && (
          <div className="rmd-copilot-sweep-track" aria-hidden="true">
            <div className="rmd-copilot-sweep-bar" />
          </div>
        )}

        {alerts.length > 0 && (
          <div style={{ padding: '8px 16px', background: 'var(--md-muted-badge-bg)', borderBottom: '1px solid var(--md-outline)', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {alerts.map((al, i) => (
              <span key={i} className="rmd-badge rmd-badge-muted">
                [ALERT] {al}
              </span>
            ))}
          </div>
        )}

        {attachedDocs.length > 0 && (
          <div style={{ padding: '10px 16px', background: 'var(--md-bg-canvas)', borderBottom: '1px solid var(--md-outline)' }}>
            <div className="rmd-label" style={{ marginBottom: 6 }}>
              Attached Documents ({attachedDocs.length})
            </div>
            <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 2 }}>
              {attachedDocs.map((doc, idx) => {
                const docUrl = resolveDocUrl(doc);
                const isPdf = /\.pdf(\?|$)/i.test(doc.name) || String(doc.type).toLowerCase().includes('pdf');
                return (
                  <div
                    key={`${doc.name}_${idx}`}
                    className="rmd-card-elevated"
                    style={{ minWidth: 220, maxWidth: 260, padding: '8px 10px', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 6 }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="rmd-badge rmd-badge-green rmd-mono" style={{ fontSize: 10 }}>
                        {isPdf ? 'PDF' : 'DOC'}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {doc.name}
                      </span>
                    </div>
                    {Array.isArray(doc.highlights) && doc.highlights.length > 0 && (
                      <div className="rmd-muted" style={{ fontSize: 11 }}>{doc.highlights.slice(0, 2).join(' · ')}</div>
                    )}
                    {docUrl && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="rmd-btn rmd-btn-sm"
                          onClick={() => onInspectDoc({ name: doc.name, src: docUrl, meta: doc.scan_meta || undefined })}
                        >
                          Inspect
                        </button>
                        <a href={docUrl} target="_blank" rel="noopener noreferrer" className="rmd-btn rmd-btn-sm" style={{ textDecoration: 'none' }}>
                          Open
                        </a>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div
          ref={chatScrollRef}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className="rmd-msg-enter"
                style={{
                  alignSelf: isUser ? 'flex-end' : 'flex-start',
                  maxWidth: isUser ? '82%' : '96%',
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: isUser ? 'var(--md-primary-container)' : 'var(--md-surface-elevated)',
                  border: `1px solid ${isUser ? 'var(--md-primary-border)' : 'var(--md-outline-strong)'}`,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 6 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: isUser ? 'var(--md-on-primary-container)' : 'var(--md-text-secondary)' }}>
                    {isUser ? 'Doctor' : `Qwen${msg.backend ? ` (${msg.backend})` : ''}`}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {!isUser && (
                      <button
                        type="button"
                        className="rmd-btn rmd-btn-sm rmd-btn-subtle"
                        onClick={() => handleCopyReply(msg.id, msg.content)}
                      >
                        <Copy size={12} strokeWidth={1.6} />
                        <span>{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                      </button>
                    )}
                    <span className="rmd-muted rmd-mono" style={{ fontSize: 11 }}>{msg.timestamp}</span>
                  </div>
                </div>
                <div style={{ fontSize: 13.5, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {msg.content}
                </div>
                {msg.tickets && msg.tickets.length > 0 && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {msg.tickets.slice(0, 4).map((t, tidx) => (
                      <div key={t.ticket_id || tidx} className="rmd-card" style={{ padding: '6px 10px', fontSize: 12 }}>
                        <strong className="rmd-mono">{t.token_number}</strong> · {t.patient_name || 'Walk-in'} · {t.status}
                      </div>
                    ))}
                  </div>
                )}
                {msg.doctors && msg.doctors.length > 0 && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {msg.doctors.slice(0, 4).map((d, didx) => (
                      <div key={d.id || didx} className="rmd-card" style={{ padding: '6px 10px', fontSize: 12 }}>
                        <strong>{d.name}</strong> · {d.room_number} · {d.is_available ? 'AVAILABLE' : 'ABSENT'}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {isLoading && (
            <div className="rmd-card-elevated rmd-msg-enter" style={{ alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px' }}>
              <Spinner size="md" label="Analyzing patient dossier and clinical queue" />
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                  Analyzing patient dossier &amp; clinical queue...
                </div>
                <div className="rmd-muted rmd-mono" style={{ fontSize: 11 }}>
                  Running clinical assistant ({(elapsedMs / 1000).toFixed(1)}s)
                </div>
              </div>
            </div>
          )}

          {errorMsg && <div className="rmd-banner rmd-banner-err">[ERR] {errorMsg}</div>}
        </div>

        <div style={{ padding: '12px 16px 14px', borderTop: '1px solid var(--md-outline)', background: 'var(--md-surface-rail)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {quickPrompts.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {quickPrompts.map((qp) => (
                <button key={qp} type="button" disabled={isLoading} onClick={() => sendQuestion(qp)} className="rmd-btn rmd-btn-sm">
                  {qp}
                </button>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <textarea
              className="rmd-textarea"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendQuestion();
                }
              }}
              placeholder={
                currentPatient
                  ? `Ask Assistant about ${currentPatient.patient_name}, vitals, meds, or labs...`
                  : 'Ask Assistant about queue, attached files, or doctors...'
              }
              rows={2}
              style={{ flex: 1, resize: 'none' }}
            />
            <button
              type="button"
              onClick={toggleVoiceInput}
              disabled={isLoading || disabled}
              className={`rmd-btn ${isListening ? 'rmd-btn-primary' : ''}`}
              title={isListening ? 'Stop listening' : 'Voice dictation'}
              style={{ minHeight: 54 }}
            >
              <Mic size={16} strokeWidth={1.7} />
            </button>
            <button
              type="button"
              disabled={isLoading || !inputText.trim()}
              onClick={() => sendQuestion()}
              className="rmd-btn rmd-btn-primary"
              style={{ minHeight: 54 }}
            >
              {isLoading ? <Spinner size="xs" label="Sending" /> : <Send size={15} strokeWidth={1.7} />}
              <span>{isLoading ? 'Thinking' : 'Ask'}</span>
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
