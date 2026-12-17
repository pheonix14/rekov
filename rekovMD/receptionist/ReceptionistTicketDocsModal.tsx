import { type FC, useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { FilePlus2, QrCode, X } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api } from '@/services/api';
import { isImageDoc, resolveDocUrl as resolveDocHref } from '@/services/docs';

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

export const ReceptionistTicketDocsModal: FC<ReceptionistTicketDocsModalProps> = ({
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
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearInterval(poll);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [ticketId, fetchTicketDocs]);

  if (!ticket) return null;

  const uploadUrl = sessionId ? `${getOrigin()}/mobile-form/upload?session=${encodeURIComponent(sessionId)}` : '';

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
        if (Array.isArray(res?.documents)) latestDocs = res.documents;
        if (res?.session_id) latestSid = res.session_id;
        if (res?.document) setSelectedDoc(res.document);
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
    <div role="dialog" aria-modal="true" aria-label="Patient Documents Manager" onClick={onClose} className="rmd-modal-backdrop">
      <div onClick={(e) => e.stopPropagation()} className="rmd-modal-card" style={{ maxWidth: 880, padding: 0, overflow: 'hidden' }}>
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--md-outline)',
            background: 'var(--md-surface-rail)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h2 className="rmd-section-heading">Patient Documents &amp; QR Upload</h2>
              <span className="rmd-badge rmd-badge-green rmd-mono">{ticket.token_number}</span>
            </div>
            <p className="rmd-muted" style={{ marginTop: 2 }}>
              {ticket.patient_name || 'Patient'} · {ticket.patient_phone || '—'} · Age {ticket.patient_age ?? '—'} · {ticket.patient_gender || '—'}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="rmd-btn rmd-btn-sm rmd-btn-primary"
            >
              {uploading ? <Spinner size="xs" label="Uploading document" /> : <FilePlus2 size={14} strokeWidth={1.7} />}
              <span>{uploading ? 'Uploading...' : 'Add Document'}</span>
            </button>
            <button type="button" onClick={() => setShowQrPanel((v) => !v)} className="rmd-btn rmd-btn-sm">
              <QrCode size={14} strokeWidth={1.7} />
              <span>{showQrPanel ? 'Hide Phone QR' : 'Show Phone QR'}</span>
            </button>
            <button type="button" onClick={onClose} className="rmd-icon-btn" aria-label="Close modal">
              <X size={16} strokeWidth={1.7} />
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

        <div
          style={{
            padding: 18,
            overflowY: 'auto',
            display: 'grid',
            gridTemplateColumns: showQrPanel ? 'minmax(0, 1.35fr) minmax(240px, 0.9fr)' : 'minmax(0, 1fr)',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="rmd-label" style={{ marginBottom: 0 }}>Document Type:</span>
              {DOC_TYPES.map((dt) => (
                <button
                  key={dt.id}
                  type="button"
                  onClick={() => setDocType(dt.id)}
                  className={`rmd-btn rmd-btn-sm ${docType === dt.id ? 'rmd-btn-primary' : ''}`}
                >
                  {dt.label}
                </button>
              ))}
            </div>

            {errorMsg && <div className="rmd-banner rmd-banner-err">[ERR] {errorMsg}</div>}

            <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5 }}>Attached Documents ({docs.length})</strong>
                {loading && (
                  <span className="rmd-muted" style={{ fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Spinner size="xs" label="Syncing documents" />
                    <span>Syncing...</span>
                  </span>
                )}
              </div>

              {docs.length === 0 ? (
                <p className="rmd-muted">No documents uploaded yet. Use Add Document or scan the phone QR code.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 170, overflowY: 'auto' }}>
                  {docs.map((doc, idx) => {
                    const href = resolveDocHref(doc);
                    const isSel = selectedDoc && resolveDocHref(selectedDoc) === href && selectedDoc.name === doc.name;
                    return (
                      <div
                        key={`${doc.name || 'doc'}-${idx}`}
                        onClick={() => setSelectedDoc(doc)}
                        className="rmd-card"
                        style={{
                          padding: '8px 10px',
                          cursor: 'pointer',
                          borderColor: isSel ? 'var(--md-primary)' : undefined,
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {doc.name || `Document ${idx + 1}`}
                          </div>
                          <div className="rmd-muted" style={{ fontSize: 11 }}>
                            {String(doc.type || 'document').replace(/_/g, ' ')}
                          </div>
                        </div>
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="rmd-btn rmd-btn-sm"
                          style={{ textDecoration: 'none' }}
                        >
                          Open
                        </a>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {selectedDoc && (
              <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 500 }}>Preview: {selectedDoc.name || 'Document'}</span>
                  <a href={resolveDocHref(selectedDoc)} target="_blank" rel="noopener noreferrer" className="rmd-btn rmd-btn-sm" style={{ textDecoration: 'none' }}>
                    Open full file
                  </a>
                </div>
                {isImageDoc(selectedDoc) ? (
                  <img src={resolveDocHref(selectedDoc)} alt={selectedDoc.name || 'Document'} style={{ width: '100%', maxHeight: 240, objectFit: 'contain', borderRadius: 8 }} />
                ) : (
                  <iframe src={resolveDocHref(selectedDoc)} title={selectedDoc.name || 'Document preview'} style={{ width: '100%', height: 220, border: 'none', borderRadius: 8 }} />
                )}
              </div>
            )}
          </div>

          {showQrPanel && (
            <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 12 }}>
              <div className="rmd-badge rmd-badge-green">Phone QR Upload</div>
              {uploadUrl && (
                <div style={{ background: '#EDF4EF', padding: 12, borderRadius: 10 }}>
                  <QRCodeSVG value={uploadUrl} size={164} fgColor="#000000" bgColor="#EDF4EF" />
                </div>
              )}
              <p className="rmd-muted" style={{ fontSize: 12 }}>
                Scan with mobile camera to upload prescriptions, lab reports, or ID proof directly into this ticket.
              </p>
              {uploadUrl && (
                <a href={uploadUrl} target="_blank" rel="noopener noreferrer" className="rmd-btn rmd-btn-sm" style={{ textDecoration: 'none' }}>
                  Open mobile upload
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
