'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '@/services/api';

const DOC_TYPES = [
  { id: 'prescription', label: 'Prescription' },
  { id: 'lab_report', label: 'Lab Report' },
  { id: 'xray', label: 'X-Ray / Scan' },
  { id: 'insurance', label: 'Insurance' },
  { id: 'id_proof', label: 'ID Proof' },
  { id: 'other', label: 'Other' },
];

export interface TicketDocItem {
  name?: string;
  url?: string;
  download_url?: string;
  type?: string;
}

interface ReceptionistTicketDocsModalProps {
  ticket: any | null;
  onClose: () => void;
  onDocsUpdated?: (ticketId: string, docs: TicketDocItem[], sessionId: string) => void;
}

function getOrigin(): string {
  if (typeof window !== 'undefined') return window.location.origin;
  return 'http://localhost:3000';
}

function resolveDocHref(doc: TicketDocItem): string {
  const raw = doc.download_url || doc.url || '';
  if (!raw) return '#';
  if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('data:')) {
    return raw;
  }
  return `${getOrigin()}${raw.startsWith('/') ? '' : '/'}${raw}`;
}

function isImageDoc(doc: TicketDocItem): boolean {
  const n = String(doc.name || doc.url || doc.download_url || '').toLowerCase();
  return /\.(png|jpe?g|webp|gif|bmp|svg)(\?|$)/.test(n);
}

export const ReceptionistTicketDocsModal: React.FC<ReceptionistTicketDocsModalProps> = ({
  ticket,
  onClose,
  onDocsUpdated,
}) => {
  const [docs, setDocs] = useState<TicketDocItem[]>([]);
  const [sessionId, setSessionId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [docType, setDocType] = useState('prescription');
  const [selectedDoc, setSelectedDoc] = useState<TicketDocItem | null>(null);
  const [showQrPanel, setShowQrPanel] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const onDocsUpdatedRef = useRef(onDocsUpdated);
  const ticketRef = useRef(ticket);
  const lastSigRef = useRef<string>('');

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    onDocsUpdatedRef.current = onDocsUpdated;
  }, [onDocsUpdated]);

  useEffect(() => {
    ticketRef.current = ticket;
  }, [ticket]);

  const ticketId = ticket?.ticket_id || '';

  const fetchTicketDocs = useCallback(async (quiet = false) => {
    const activeTicket = ticketRef.current;
    const tid = activeTicket?.ticket_id;
    if (!tid) return;
    if (!quiet) setLoading(true);
    try {
      const res = await api.get(`/receptionist/tickets/${encodeURIComponent(tid)}/documents`);
      const nextDocs: TicketDocItem[] = Array.isArray(res?.documents) ? res.documents : [];
      const nextSid: string = res?.session_id || activeTicket?.session_id || `rec-${tid}`;
      const sig = `${nextSid}::${nextDocs.map((d) => `${d.name}:${d.download_url || d.url}`).join('|')}`;
      if (sig !== lastSigRef.current) {
        lastSigRef.current = sig;
        setDocs(nextDocs);
        setSessionId(nextSid);
        setSelectedDoc((curr) => curr || (nextDocs.length > 0 ? nextDocs[0] : null));
        onDocsUpdatedRef.current?.(tid, nextDocs, nextSid);
      }
    } catch {
      if (!lastSigRef.current) {
        const fbDocs: TicketDocItem[] = Array.isArray(activeTicket?.attached_docs) ? activeTicket.attached_docs : [];
        const fbSid = activeTicket?.session_id || `rec-${tid}`;
        lastSigRef.current = `fb::${fbSid}`;
        setDocs(fbDocs);
        setSessionId(fbSid);
        setSelectedDoc((curr) => curr || (fbDocs.length > 0 ? fbDocs[0] : null));
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!ticketId) {
      lastSigRef.current = '';
      setDocs([]);
      setSelectedDoc(null);
      return;
    }
    lastSigRef.current = '';
    setSelectedDoc(null);
    setErrorMsg(null);
    setShowQrPanel(true);
    void fetchTicketDocs(false);
    const poll = setInterval(() => {
      void fetchTicketDocs(true);
    }, 3500);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(poll);
      window.removeEventListener('keydown', onKey);
    };
  }, [ticketId, fetchTicketDocs]);

  if (!ticket) return null;

  const uploadUrl = sessionId
    ? `${getOrigin()}/mobile-form/upload?session=${encodeURIComponent(sessionId)}`
    : '';

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !ticket?.ticket_id) return;
    setUploading(true);
    setErrorMsg(null);
    try {
      let latestDocs: TicketDocItem[] = docs;
      let latestSid = sessionId;
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('doc_type', docType);
        const res = await api.upload(`/receptionist/tickets/${encodeURIComponent(ticket.ticket_id)}/documents/upload`, fd);
        if (Array.isArray(res?.documents)) {
          latestDocs = res.documents;
        }
        if (res?.session_id) {
          latestSid = res.session_id;
        }
        if (res?.document) {
          setSelectedDoc(res.document);
        }
      }
      lastSigRef.current = `${latestSid}::${latestDocs.map((d) => `${d.name}:${d.download_url || d.url}`).join('|')}`;
      setDocs(latestDocs);
      setSessionId(latestSid);
      onDocsUpdatedRef.current?.(ticket.ticket_id, latestDocs, latestSid);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Document upload failed');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Patient Documents Manager"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100000,
        background: 'rgba(0, 0, 0, 0.78)',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(880px, 96vw)',
          maxHeight: '90vh',
          background: '#0d0f15',
          border: '1.5px solid rgba(217, 22, 54, 0.45)',
          borderRadius: 18,
          boxShadow: '0 24px 72px rgba(0, 0, 0, 0.9)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#fff',
          fontFamily: "'Space Grotesk', sans-serif",
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid rgba(255,255,255,0.1)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            background: 'rgba(217, 22, 54, 0.08)',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: "'Bebas Neue'", fontSize: 28, letterSpacing: '.06em', color: '#fff' }}>
                PATIENT DOCUMENTS &amp; QR UPLOAD
              </span>
              <span
                style={{
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: 'rgba(217,22,54,0.2)',
                  border: '1px solid #D91636',
                  color: '#ff8a9e',
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                {ticket.token_number}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.7)', marginTop: 2 }}>
              {ticket.patient_name || 'Patient'} • {ticket.patient_phone || '—'} • Age:{' '}
              {ticket.patient_age ?? '—'} • Gender: {ticket.patient_gender || '—'}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              style={{
                padding: '9px 14px',
                borderRadius: 10,
                border: '1px solid #30d158',
                background: 'rgba(48, 209, 88, 0.18)',
                color: '#63e6be',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {uploading ? 'Uploading...' : '+ Add Document'}
            </button>
            <button
              type="button"
              onClick={() => setShowQrPanel((v) => !v)}
              style={{
                padding: '9px 14px',
                borderRadius: 10,
                border: `1px solid ${showQrPanel ? '#64d2ff' : 'rgba(255,255,255,0.2)'}`,
                background: showQrPanel ? 'rgba(100,210,255,0.16)' : 'rgba(255,255,255,0.06)',
                color: showQrPanel ? '#7dd3fc' : '#d4d4d8',
                fontWeight: 700,
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              {showQrPanel ? 'Hide Phone QR' : 'Phone QR Upload'}
            </button>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '9px 14px',
                borderRadius: 10,
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontWeight: 700,
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              Skip / Close
            </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.pdf,.txt,.doc,.docx"
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleUploadFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Body */}
        <div
          style={{
            padding: 20,
            overflowY: 'auto',
            display: 'grid',
            gridTemplateColumns: showQrPanel ? 'minmax(0, 1.35fr) minmax(240px, 0.9fr)' : 'minmax(0, 1fr)',
            gap: 18,
          }}
        >
          {/* Left: Upload Type Strip + Attached Documents + Live Preview */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', fontWeight: 700, textTransform: 'uppercase' }}>
                Upload Type:
              </span>
              {DOC_TYPES.map((dt) => {
                const active = docType === dt.id;
                return (
                  <button
                    key={dt.id}
                    type="button"
                    onClick={() => setDocType(dt.id)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 999,
                      border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.16)'}`,
                      background: active ? 'rgba(217,22,54,0.22)' : 'rgba(255,255,255,0.04)',
                      color: active ? '#fff' : 'rgba(255,255,255,0.72)',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {dt.label}
                  </button>
                );
              })}
            </div>

            {errorMsg && (
              <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(255,59,48,0.14)', border: '1px solid rgba(255,59,48,0.4)', color: '#ff8a9e', fontSize: 12 }}>
                {errorMsg}
              </div>
            )}

            {/* Attached Documents List */}
            <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'rgba(255,255,255,0.65)', textTransform: 'uppercase' }}>
                  Attached Documents ({docs.length})
                </span>
                {loading && <span style={{ fontSize: 11, color: '#64d2ff' }}>Syncing...</span>}
              </div>

              {docs.length === 0 ? (
                <div style={{ padding: '14px 6px', fontSize: 12.5, color: 'rgba(255,255,255,0.5)' }}>
                  No documents uploaded yet. Click <strong>+ Add Document</strong> above or scan the Phone QR to attach files.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 170, overflowY: 'auto' }}>
                  {docs.map((doc, idx) => {
                    const href = resolveDocHref(doc);
                    const isSel = selectedDoc && resolveDocHref(selectedDoc) === href && selectedDoc.name === doc.name;
                    return (
                      <div
                        key={`${doc.name || 'doc'}-${idx}`}
                        onClick={() => setSelectedDoc(doc)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '8px 12px',
                          borderRadius: 9,
                          background: isSel ? 'rgba(100,210,255,0.12)' : 'rgba(255,255,255,0.04)',
                          border: `1px solid ${isSel ? '#64d2ff' : 'rgba(255,255,255,0.1)'}`,
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {doc.name || `Document ${idx + 1}`}
                          </div>
                          <div style={{ fontSize: 10.5, color: '#30d158', textTransform: 'uppercase' }}>
                            {String(doc.type || 'document').replace(/_/g, ' ')}
                          </div>
                        </div>
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            padding: '4px 10px',
                            borderRadius: 6,
                            border: '1px solid rgba(100,210,255,0.45)',
                            background: 'rgba(100,210,255,0.14)',
                            color: '#7dd3fc',
                            fontSize: 11,
                            fontWeight: 700,
                            textDecoration: 'none',
                            flexShrink: 0,
                          }}
                        >
                          Open
                        </a>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Selected Document Preview */}
            {selectedDoc && (
              <div style={{ background: '#07090d', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 12, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#7dd3fc' }}>
                    Preview: {selectedDoc.name || 'Document'}
                  </span>
                  <a
                    href={resolveDocHref(selectedDoc)}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontSize: 11.5, color: '#64d2ff', textDecoration: 'underline', fontWeight: 700 }}
                  >
                    Open Full File
                  </a>
                </div>
                {isImageDoc(selectedDoc) ? (
                  <img
                    src={resolveDocHref(selectedDoc)}
                    alt={selectedDoc.name || 'Patient document'}
                    style={{ width: '100%', maxHeight: 260, objectFit: 'contain', borderRadius: 8, background: '#000' }}
                  />
                ) : (
                  <iframe
                    src={resolveDocHref(selectedDoc)}
                    title={selectedDoc.name || 'Document preview'}
                    style={{ width: '100%', height: 240, border: 'none', borderRadius: 8, background: '#ffffff' }}
                  />
                )}
              </div>
            )}
          </div>

          {/* Right: Live Phone QR Upload Panel */}
          {showQrPanel && (
            <div
              style={{
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(100,210,255,0.28)',
                borderRadius: 14,
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                gap: 12,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 800, color: '#7dd3fc', letterSpacing: '.06em', textTransform: 'uppercase' }}>
                QR Upload With Phone
              </div>
              {uploadUrl && (
                <div style={{ background: '#fff', padding: 12, borderRadius: 12 }}>
                  <QRCodeSVG value={uploadUrl} size={172} />
                </div>
              )}
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.72)', lineHeight: 1.45 }}>
                Ask the patient to scan this QR with their phone camera to upload prescriptions, lab reports, or ID proof. Files appear here live automatically.
              </div>
              {uploadUrl && (
                <a
                  href={uploadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontSize: 11.5, color: '#64d2ff', textDecoration: 'underline', fontWeight: 700 }}
                >
                  Open Mobile Upload Page
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
