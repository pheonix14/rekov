import { type FC, type FormEvent, useEffect, useRef, useState } from 'react';
import { Download, Plus, RefreshCw } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api } from '@/services/api';
import { ReceptionistTicketDocsModal } from './ReceptionistTicketDocsModal';

interface ReceptionistHistoryAuditProps {
  autosaveEnabled: boolean;
  onAutosaveStatus: (status: string) => void;
  onStatusChange: (ticketId: string, status: 'SUCCESS' | 'FAILED') => Promise<void>;
  onSendWhatsApp: (ticket: any) => Promise<void>;
}

export const ReceptionistHistoryAudit: FC<ReceptionistHistoryAuditProps> = ({
  autosaveEnabled,
  onAutosaveStatus,
  onStatusChange,
  onSendWhatsApp,
}) => {
  const [subView, setSubView] = useState<'history' | 'audit'>('history');
  const [tickets, setTickets] = useState<any[]>([]);
  const [ticketSource, setTicketSource] = useState('LOADING');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [historySearch, setHistorySearch] = useState('');
  const [drafts, setDrafts] = useState<
    Record<string, { patient_name: string; patient_phone: string; patient_age: string; patient_gender: string }>
  >({});
  const [docsModalTicket, setDocsModalTicket] = useState<any>(null);
  const autosaveTimersRef = useRef<Record<string, any>>({});

  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditActionFilter, setAuditActionFilter] = useState('ALL');
  const [auditSearch, setAuditSearch] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);

  const loadHistoryTickets = async () => {
    try {
      const res = await api.get('/receptionist/tickets/all');
      setTickets(Array.isArray(res?.tickets) ? res.tickets : []);
      setTicketSource(String(res?.source || 'CSV').toUpperCase());
    } catch {
      try {
        const fb = await api.get('/receptionist/tickets/history');
        setTickets(Array.isArray(fb) ? fb : []);
        setTicketSource('HISTORY FALLBACK');
      } catch {
        setTicketSource('OFFLINE CACHE');
      }
    }
  };

  const loadAuditLogs = async (actOverride?: string, qOverride?: string) => {
    setLoadingAudit(true);
    try {
      const act = actOverride ?? auditActionFilter;
      const q = qOverride ?? auditSearch;
      const params = new URLSearchParams({ limit: '200' });
      if (act && act !== 'ALL') params.set('action', act);
      if (q.trim()) params.set('search', q.trim());
      const res = await api.get(`/receptionist/audit-logs?${params.toString()}`);
      setAuditLogs(Array.isArray(res?.logs) ? res.logs : []);
    } catch {} finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    loadHistoryTickets();
    loadAuditLogs();
    return () => {
      Object.values(autosaveTimersRef.current).forEach((t) => clearTimeout(t));
      autosaveTimersRef.current = {};
    };
  }, []);

  const commitPatientSave = async (
    ticket: any,
    name: string,
    phone: string,
    ageStr?: string,
    genderStr?: string,
  ) => {
    const digits = phone.replace(/\D/g, '');
    const cleanPhone = digits.length > 10 ? digits.slice(-10) : digits;
    if (cleanPhone.length !== 10) {
      onAutosaveStatus('Phone must be 10 digits');
      return;
    }
    const rawAge = (ageStr ?? '').trim();
    const parsedAge = rawAge ? parseInt(rawAge, 10) : null;
    if (parsedAge !== null && (Number.isNaN(parsedAge) || parsedAge < 1 || parsedAge > 120)) {
      onAutosaveStatus('Age must be 1–120');
      return;
    }
    const cleanGender = (genderStr ?? '').trim();
    onAutosaveStatus('Autosaving...');
    try {
      await api.put(`/receptionist/patients/${ticket.ticket_id}`, {
        patient_name: name,
        patient_phone: cleanPhone,
        ...(parsedAge !== null ? { patient_age: parsedAge } : {}),
        ...(cleanGender ? { patient_gender: cleanGender } : {}),
      });
      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      onAutosaveStatus(`Autosaved ${ts}`);
      setTickets((prev) =>
        prev.map((t) =>
          t.ticket_id === ticket.ticket_id
            ? {
                ...t,
                patient_name: name,
                patient_phone: cleanPhone,
                patient_age: parsedAge ?? t.patient_age,
                patient_gender: cleanGender || t.patient_gender,
              }
            : t,
        ),
      );
      if (subView === 'audit') loadAuditLogs();
    } catch {
      try {
        localStorage.setItem(
          `rec_draft_${ticket.ticket_id}`,
          JSON.stringify({ patient_name: name, patient_phone: cleanPhone, patient_age: parsedAge, patient_gender: cleanGender }),
        );
      } catch {}
      onAutosaveStatus('Saved locally');
    }
  };

  const handleDraftChange = (
    ticket: any,
    field: 'patient_name' | 'patient_phone' | 'patient_age' | 'patient_gender',
    value: string,
  ) => {
    const current = drafts[ticket.ticket_id] || {
      patient_name: ticket.patient_name || '',
      patient_phone: ticket.patient_phone || '',
      patient_age: ticket.patient_age !== null && ticket.patient_age !== undefined ? String(ticket.patient_age) : '',
      patient_gender: ticket.patient_gender || '',
    };
    const nextValue =
      field === 'patient_phone'
        ? value.replace(/[^\d+\s-]/g, '').slice(0, 16)
        : field === 'patient_age'
        ? value.replace(/\D/g, '').slice(0, 3)
        : value;
    const next = { ...current, [field]: nextValue };
    setDrafts((prev) => ({ ...prev, [ticket.ticket_id]: next }));

    if (!autosaveEnabled) return;
    if (autosaveTimersRef.current[ticket.ticket_id]) clearTimeout(autosaveTimersRef.current[ticket.ticket_id]);
    onAutosaveStatus('Editing...');
    autosaveTimersRef.current[ticket.ticket_id] = setTimeout(() => {
      commitPatientSave(ticket, next.patient_name, next.patient_phone, next.patient_age, next.patient_gender);
    }, 650);
  };

  const handleAddAuditNote = async (e: FormEvent) => {
    e.preventDefault();
    const note = noteInput.trim();
    if (!note) return;
    setNoteInput('');
    try {
      await api.post('/receptionist/audit-logs', {
        action: 'RECEPTIONIST_NOTE',
        details: note,
        entity: 'DESK_LOG',
      });
      loadAuditLogs();
    } catch {}
  };

  const handleExportAuditCsv = () => {
    const headers = ['Timestamp', 'Actor', 'Action', 'Entity', 'Before', 'After', 'Details'];
    const rows = auditLogs.map((l) => [
      l.timestamp || '',
      l.actor || '',
      l.action || '',
      l.entity || '',
      l.before || '',
      l.after || '',
      l.details || '',
    ]);
    const csvContent = [headers, ...rows]
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `receptionist_audit_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredTickets = tickets.filter((t) => {
    const matchesStatus = statusFilter === 'ALL' || String(t.status || '').toUpperCase() === statusFilter;
    const q = historySearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      `${t.token_number || ''} ${t.ticket_id || ''} ${t.patient_name || ''} ${t.patient_phone || ''} ${t.doctor_name || ''}`
        .toLowerCase()
        .includes(q);
    return matchesStatus && matchesSearch;
  });

  return (
    <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="rmd-page-heading">History &amp; Audit Logger</h2>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Editable visit history (<span className="rmd-mono">{ticketSource}</span>) &amp; chronological desk audit trail.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => {
              setSubView('history');
              loadHistoryTickets();
            }}
            className={`rmd-btn rmd-btn-sm ${subView === 'history' ? 'rmd-btn-primary' : ''}`}
          >
            Patient History ({tickets.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setSubView('audit');
              loadAuditLogs();
            }}
            className={`rmd-btn rmd-btn-sm ${subView === 'audit' ? 'rmd-btn-primary' : ''}`}
          >
            Audit Logs ({auditLogs.length})
          </button>
        </div>
      </div>

      {subView === 'history' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['ALL', 'WAITING', 'SUCCESS', 'COMPLETED', 'FAILED', 'ARCHIVED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rmd-btn rmd-btn-sm ${statusFilter === st ? 'rmd-btn-primary' : ''}`}
                >
                  {st}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                className="rmd-input"
                style={{ width: 240 }}
                placeholder="Search token, name, phone..."
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
              />
              <button type="button" onClick={loadHistoryTickets} className="rmd-btn rmd-btn-sm">
                <RefreshCw size={13} strokeWidth={1.7} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          <div className="rmd-table-wrap">
            <table className="rmd-table">
              <thead>
                <tr>
                  <th>Token &amp; Time</th>
                  <th>Patient Name</th>
                  <th>Phone</th>
                  <th>Age</th>
                  <th>Gender</th>
                  <th>Docs</th>
                  <th>Dept / Doctor</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredTickets.slice(0, 80).map((t, i) => {
                  const d = drafts[t.ticket_id] || {
                    patient_name: t.patient_name || '',
                    patient_phone: t.patient_phone || '',
                    patient_age: t.patient_age !== null && t.patient_age !== undefined ? String(t.patient_age) : '',
                    patient_gender: t.patient_gender || '',
                  };
                  const docList = Array.isArray(t.attached_docs) ? t.attached_docs : [];
                  const isOkStatus = t.status === 'SUCCESS' || t.status === 'COMPLETED';
                  return (
                    <tr key={t.ticket_id || i}>
                      <td>
                        <div className="rmd-mono" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>{t.token_number}</div>
                        <div className="rmd-muted" style={{ fontSize: 11 }}>{t.created_at || '—'}</div>
                      </td>
                      <td>
                        <input
                          type="text"
                          className="rmd-input"
                          style={{ minWidth: 140, padding: '6px 8px' }}
                          value={d.patient_name}
                          onChange={(e) => handleDraftChange(t, 'patient_name', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="tel"
                          inputMode="numeric"
                          maxLength={10}
                          className="rmd-input rmd-mono"
                          style={{ minWidth: 115, padding: '6px 8px' }}
                          value={d.patient_phone}
                          onChange={(e) => handleDraftChange(t, 'patient_phone', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          min={1}
                          max={120}
                          className="rmd-input rmd-mono"
                          style={{ width: 64, padding: '6px 8px' }}
                          value={d.patient_age}
                          onChange={(e) => handleDraftChange(t, 'patient_age', e.target.value)}
                        />
                      </td>
                      <td>
                        <select
                          className="rmd-select"
                          style={{ width: 92, padding: '6px 8px' }}
                          value={d.patient_gender}
                          onChange={(e) => handleDraftChange(t, 'patient_gender', e.target.value)}
                        >
                          <option value="">—</option>
                          <option value="Male">Male</option>
                          <option value="Female">Female</option>
                          <option value="Other">Other</option>
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {docList.length > 0 && (
                            <button type="button" onClick={() => setDocsModalTicket(t)} className="rmd-btn rmd-btn-sm">
                              {docList.length}
                            </button>
                          )}
                          <button type="button" onClick={() => setDocsModalTicket(t)} className="rmd-btn rmd-btn-sm" title="Manage documents & QR">
                            <Plus size={13} strokeWidth={1.8} />
                          </button>
                        </div>
                      </td>
                      <td>
                        <div>{t.department_name || t.department_id || 'GEN'}</div>
                        <div className="rmd-muted" style={{ fontSize: 11 }}>{t.doctor_name || 'Duty'}</div>
                      </td>
                      <td>
                        <span className={`rmd-badge ${isOkStatus ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                          {t.status}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          {!autosaveEnabled && (
                            <button
                              type="button"
                              onClick={() => commitPatientSave(t, d.patient_name, d.patient_phone, d.patient_age, d.patient_gender)}
                              className="rmd-btn rmd-btn-sm rmd-btn-primary"
                            >
                              Save
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              await onStatusChange(t.ticket_id, 'SUCCESS');
                              loadHistoryTickets();
                            }}
                            className="rmd-btn rmd-btn-sm"
                          >
                            Success
                          </button>
                          {t.patient_phone && (
                            <button type="button" onClick={() => onSendWhatsApp(t)} className="rmd-btn rmd-btn-sm">
                              WhatsApp
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subView === 'audit' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="rmd-select"
                style={{ width: 'auto' }}
                value={auditActionFilter}
                onChange={(e) => {
                  setAuditActionFilter(e.target.value);
                  loadAuditLogs(e.target.value, auditSearch);
                }}
              >
                <option value="ALL">All Audit Actions</option>
                <option value="PATIENT_AUTOSAVE">Patient Autosaves</option>
                <option value="TICKET_STATUS_CHANGE">Status Changes</option>
                <option value="RDB_">RDB / CSV Changes</option>
                <option value="RECEPTIONIST_NOTE">Manual Desk Notes</option>
              </select>
              <input
                type="text"
                className="rmd-input"
                style={{ width: 220 }}
                placeholder="Search audit logs..."
                value={auditSearch}
                onChange={(e) => {
                  setAuditSearch(e.target.value);
                  loadAuditLogs(auditActionFilter, e.target.value);
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => loadAuditLogs()} disabled={loadingAudit} className="rmd-btn rmd-btn-sm">
                {loadingAudit ? <Spinner size="xs" label="Refreshing audit logs" /> : <RefreshCw size={13} strokeWidth={1.7} />}
                <span>{loadingAudit ? 'Refreshing...' : 'Refresh'}</span>
              </button>
              <button type="button" onClick={handleExportAuditCsv} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                <Download size={13} strokeWidth={1.7} />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          <form onSubmit={handleAddAuditNote} style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              className="rmd-input"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Add shift handover note or manual audit entry..."
            />
            <button type="submit" className="rmd-btn rmd-btn-primary">
              + Log entry
            </button>
          </form>

          <div className="rmd-table-wrap" style={{ maxHeight: 460 }}>
            <table className="rmd-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Action</th>
                  <th>Entity</th>
                  <th>Change (Before -&gt; After)</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: 24 }}>
                      <span className="rmd-muted">No audit entries match this filter.</span>
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((l, idx) => (
                    <tr key={l.id || idx}>
                      <td className="rmd-mono rmd-muted" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{l.timestamp}</td>
                      <td>
                        <span className="rmd-badge rmd-badge-green rmd-mono" style={{ fontSize: 10.5 }}>{l.action}</span>
                      </td>
                      <td style={{ fontWeight: 500 }}>{l.entity || '—'}</td>
                      <td className="rmd-mono" style={{ fontSize: 12 }}>
                        {l.before || l.after ? `${l.before || '(empty)'} -> ${l.after || '(empty)'}` : '—'}
                      </td>
                      <td>{l.details}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ReceptionistTicketDocsModal
        ticket={docsModalTicket}
        onClose={() => setDocsModalTicket(null)}
        onDocsUpdated={(tid, nextDocs, sid) => {
          setTickets((prev) =>
            prev.map((row) => (row.ticket_id === tid ? { ...row, attached_docs: nextDocs, session_id: sid } : row)),
          );
        }}
      />
    </section>
  );
};
