'use client';

import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/services/api';
import { ReceptionistTicketDocsModal } from './ReceptionistTicketDocsModal';

interface ReceptionistHistoryAuditProps {
  autosaveEnabled: boolean;
  onAutosaveStatus: (status: string) => void;
  onStatusChange: (ticketId: string, status: 'SUCCESS' | 'FAILED') => Promise<void>;
  onSendWhatsApp: (ticket: any) => Promise<void>;
}

export const ReceptionistHistoryAudit: React.FC<ReceptionistHistoryAuditProps> = ({
  autosaveEnabled,
  onAutosaveStatus,
  onStatusChange,
  onSendWhatsApp,
}) => {
  const [subView, setSubView] = useState<'history' | 'audit'>('history');

  // Patient History State
  const [tickets, setTickets] = useState<any[]>([]);
  const [ticketSource, setTicketSource] = useState('LOADING');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [historySearch, setHistorySearch] = useState('');
  const [drafts, setDrafts] = useState<
    Record<string, { patient_name: string; patient_phone: string; patient_age: string; patient_gender: string }>
  >({});
  const [docsModalTicket, setDocsModalTicket] = useState<any>(null);
  const autosaveTimersRef = useRef<Record<string, any>>({});

  // Audit Logger State
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditActionFilter, setAuditActionFilter] = useState('ALL');
  const [auditSearch, setAuditSearch] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);

  const loadHistoryTickets = async () => {
    try {
      const res = await api.get('/receptionist/tickets/all');
      const list = Array.isArray(res?.tickets) ? res.tickets : [];
      setTickets(list);
      setTicketSource(String(res?.source || 'SQLITE').toUpperCase());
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
    } catch (e) {
      console.error('Audit logs load error:', e);
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    loadHistoryTickets();
    loadAuditLogs();
  }, []);

  const commitPatientSave = async (
    ticket: any,
    name: string,
    phone: string,
    ageStr?: string,
    genderStr?: string
  ) => {
    const cleanPhone = phone.replace(/\D/g, '').slice(0, 10);
    if (cleanPhone.length !== 10) {
      onAutosaveStatus('PHONE MUST BE 10 DIGITS');
      return;
    }
    const rawAge = (ageStr ?? '').trim();
    const parsedAge = rawAge ? parseInt(rawAge, 10) : null;
    if (parsedAge !== null && (Number.isNaN(parsedAge) || parsedAge < 1 || parsedAge > 120)) {
      onAutosaveStatus('AGE MUST BE 1–120');
      return;
    }
    const cleanGender = (genderStr ?? '').trim();
    onAutosaveStatus('AUTOSAVING...');
    try {
      await api.put(`/receptionist/patients/${ticket.ticket_id}`, {
        patient_name: name,
        patient_phone: cleanPhone,
        ...(parsedAge !== null ? { patient_age: parsedAge } : {}),
        ...(cleanGender ? { patient_gender: cleanGender } : {}),
      });
      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      onAutosaveStatus(`AUTOSAVED ${ts}`);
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
            : t
        )
      );
      if (subView === 'audit') loadAuditLogs();
    } catch {
      try {
        localStorage.setItem(
          `rec_draft_${ticket.ticket_id}`,
          JSON.stringify({
            patient_name: name,
            patient_phone: cleanPhone,
            patient_age: parsedAge,
            patient_gender: cleanGender,
          })
        );
      } catch {}
      onAutosaveStatus('SAVED LOCALLY (FALLBACK)');
    }
  };

  const handleDraftChange = (
    ticket: any,
    field: 'patient_name' | 'patient_phone' | 'patient_age' | 'patient_gender',
    value: string
  ) => {
    const current = drafts[ticket.ticket_id] || {
      patient_name: ticket.patient_name || '',
      patient_phone: ticket.patient_phone || '',
      patient_age:
        ticket.patient_age !== null && ticket.patient_age !== undefined ? String(ticket.patient_age) : '',
      patient_gender: ticket.patient_gender || '',
    };
    const nextValue =
      field === 'patient_phone'
        ? value.replace(/\D/g, '').slice(0, 10)
        : field === 'patient_age'
        ? value.replace(/\D/g, '').slice(0, 3)
        : value;
    const next = { ...current, [field]: nextValue };
    setDrafts((prev) => ({ ...prev, [ticket.ticket_id]: next }));

    if (!autosaveEnabled) return;
    if (autosaveTimersRef.current[ticket.ticket_id]) {
      clearTimeout(autosaveTimersRef.current[ticket.ticket_id]);
    }
    onAutosaveStatus('EDITING...');
    autosaveTimersRef.current[ticket.ticket_id] = setTimeout(() => {
      commitPatientSave(ticket, next.patient_name, next.patient_phone, next.patient_age, next.patient_gender);
    }, 650);
  };

  const handleAddAuditNote = async (e: React.FormEvent) => {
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
    } catch (err) {
      console.error('Failed to add audit note:', err);
    }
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
    const csvContent =
      [headers, ...rows]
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
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 14, padding: 26 }}>
      {/* Header + Subview Switch */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 14, marginBottom: 20 }}>
        <div>
          <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, margin: 0, letterSpacing: '0.04em' }}>
            HISTORY &amp; AUDIT LOGGER
          </h2>
          <p style={{ color: 'var(--text-secondary)', margin: '4px 0 0 0', fontSize: 13 }}>
            Editable Visit History ({ticketSource}) with Live Autosave + Chronological Audit Trail
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => { setSubView('history'); loadHistoryTickets(); }}
            style={{
              padding: '9px 16px',
              borderRadius: 8,
              border: `1px solid ${subView === 'history' ? '#D91636' : 'var(--border-color)'}`,
              background: subView === 'history' ? '#D91636' : 'var(--bg-main)',
              color: '#fff',
              fontSize: 12,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            PATIENT HISTORY ({tickets.length})
          </button>
          <button
            type="button"
            onClick={() => { setSubView('audit'); loadAuditLogs(); }}
            style={{
              padding: '9px 16px',
              borderRadius: 8,
              border: `1px solid ${subView === 'audit' ? '#007aff' : 'var(--border-color)'}`,
              background: subView === 'audit' ? '#007aff' : 'var(--bg-main)',
              color: '#fff',
              fontSize: 12,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            SYSTEM AUDIT LOGGER ({auditLogs.length})
          </button>
        </div>
      </div>

      {/* SUBVIEW A: EDITABLE PATIENT HISTORY WITH AUTOSAVE */}
      {subView === 'history' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['ALL', 'WAITING', 'SUCCESS', 'COMPLETED', 'FAILED', 'ARCHIVED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                    border: `1px solid ${statusFilter === st ? '#D91636' : 'var(--border-color)'}`,
                    background: statusFilter === st ? 'rgba(217,22,54,0.2)' : 'var(--bg-main)',
                    color: statusFilter === st ? '#fff' : 'var(--text-secondary)',
                  }}
                >
                  {st}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                placeholder="Search history by token, name, phone..."
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                style={{
                  padding: '8px 12px',
                  background: 'var(--bg-main)',
                  border: '1px solid var(--border-color)',
                  borderRadius: 6,
                  color: '#fff',
                  fontSize: 13,
                  width: 260,
                }}
              />
              <button
                type="button"
                onClick={loadHistoryTickets}
                style={{
                  padding: '8px 14px',
                  background: 'var(--bg-main)',
                  border: '1px solid var(--border-color)',
                  color: '#fff',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Refresh
              </button>
            </div>
          </div>

          <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-main)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                  <th style={{ padding: '12px 14px' }}>Token &amp; Time</th>
                  <th style={{ padding: '12px 14px' }}>Patient Name (Autosave)</th>
                  <th style={{ padding: '12px 14px' }}>Phone (Autosave)</th>
                  <th style={{ padding: '12px 14px' }}>Age</th>
                  <th style={{ padding: '12px 14px' }}>Gender</th>
                  <th style={{ padding: '12px 14px' }}>Docs</th>
                  <th style={{ padding: '12px 14px' }}>Dept / Doctor</th>
                  <th style={{ padding: '12px 14px' }}>Status</th>
                  <th style={{ padding: '12px 14px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredTickets.slice(0, 80).map((t, i) => {
                  const d = drafts[t.ticket_id] || {
                    patient_name: t.patient_name || '',
                    patient_phone: t.patient_phone || '',
                    patient_age:
                      t.patient_age !== null && t.patient_age !== undefined ? String(t.patient_age) : '',
                    patient_gender: t.patient_gender || '',
                  };
                  const docList = Array.isArray(t.attached_docs) ? t.attached_docs : [];
                  return (
                    <tr key={t.ticket_id || i} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                      <td style={{ padding: '10px 14px' }}>
                        <div style={{ fontWeight: 800, color: '#D91636' }}>{t.token_number}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{t.created_at || '—'}</div>
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <input
                          type="text"
                          value={d.patient_name}
                          onChange={(e) => handleDraftChange(t, 'patient_name', e.target.value)}
                          style={{
                            width: '100%',
                            minWidth: 140,
                            padding: '6px 8px',
                            background: 'rgba(255,255,255,0.04)',
                            border: '1px solid rgba(255,255,255,0.12)',
                            borderRadius: 5,
                            color: '#fff',
                            fontSize: 12,
                            fontWeight: 600,
                          }}
                        />
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <input
                          type="tel"
                          inputMode="numeric"
                          pattern="[0-9]{10}"
                          maxLength={10}
                          value={d.patient_phone}
                          onChange={(e) => handleDraftChange(t, 'patient_phone', e.target.value)}
                          style={{
                            width: '100%',
                            minWidth: 115,
                            padding: '6px 8px',
                            background: 'rgba(255,255,255,0.04)',
                            border: '1px solid rgba(255,255,255,0.12)',
                            borderRadius: 5,
                            color: '#fff',
                            fontSize: 12,
                          }}
                        />
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <input
                          type="number"
                          min={1}
                          max={120}
                          placeholder="—"
                          value={d.patient_age}
                          onChange={(e) => handleDraftChange(t, 'patient_age', e.target.value)}
                          style={{
                            width: 64,
                            padding: '6px 8px',
                            background: 'rgba(255,255,255,0.04)',
                            border: '1px solid rgba(255,255,255,0.12)',
                            borderRadius: 5,
                            color: '#fff',
                            fontSize: 12,
                          }}
                        />
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <select
                          value={d.patient_gender}
                          onChange={(e) => handleDraftChange(t, 'patient_gender', e.target.value)}
                          style={{
                            padding: '6px 8px',
                            background: '#0f1218',
                            border: '1px solid rgba(255,255,255,0.12)',
                            borderRadius: 5,
                            color: '#fff',
                            fontSize: 12,
                          }}
                        >
                          <option value="">—</option>
                          <option value="Male">Male</option>
                          <option value="Female">Female</option>
                          <option value="Other">Other</option>
                        </select>
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          {docList.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setDocsModalTicket(t)}
                              style={{
                                padding: '3px 7px',
                                borderRadius: 5,
                                border: '1px solid rgba(100,210,255,0.45)',
                                background: 'rgba(100,210,255,0.14)',
                                color: '#7dd3fc',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              {docList.length}
                            </button>
                          )}
                          <button
                            type="button"
                            title="Show Documents or QR Upload with Phone"
                            onClick={() => setDocsModalTicket(t)}
                            style={{
                              width: 26,
                              height: 26,
                              borderRadius: 6,
                              border: '1px solid rgba(48,209,88,0.55)',
                              background: 'rgba(48,209,88,0.16)',
                              color: '#63e6be',
                              fontSize: 15,
                              fontWeight: 800,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            +
                          </button>
                        </div>
                      </td>
                      <td style={{ padding: '10px 14px', fontSize: 12 }}>
                        <div>{t.department_name || t.department_id || 'GEN'}</div>
                        <div style={{ color: 'var(--text-secondary)' }}>{t.doctor_name || 'Duty'}</div>
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: 4,
                            fontSize: 11,
                            fontWeight: 700,
                            background: t.status === 'SUCCESS' || t.status === 'COMPLETED' ? 'rgba(52,199,89,0.15)' : t.status === 'FAILED' ? 'rgba(255,59,48,0.15)' : 'rgba(255,214,10,0.15)',
                            color: t.status === 'SUCCESS' || t.status === 'COMPLETED' ? '#34c759' : t.status === 'FAILED' ? '#ff3b30' : '#ffd60a',
                          }}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          {!autosaveEnabled && (
                            <button
                              type="button"
                              onClick={() =>
                                commitPatientSave(t, d.patient_name, d.patient_phone, d.patient_age, d.patient_gender)
                              }
                              style={{ padding: '5px 8px', borderRadius: 4, border: '1px solid #007aff', background: 'rgba(0,122,255,0.14)', color: '#3897ff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                            >
                              Save
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => { await onStatusChange(t.ticket_id, 'SUCCESS'); loadHistoryTickets(); }}
                            style={{ padding: '5px 8px', borderRadius: 4, border: '1px solid #34c759', background: 'rgba(52,199,89,0.12)', color: '#34c759', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                          >
                            Success
                          </button>
                          {t.patient_phone && (
                            <button
                              type="button"
                              onClick={() => onSendWhatsApp(t)}
                              style={{ padding: '5px 8px', borderRadius: 4, border: '1px solid #25D366', background: 'rgba(37,211,102,0.12)', color: '#25D366', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                            >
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

      {/* SUBVIEW B: CHRONOLOGICAL SYSTEM AUDIT LOGGER */}
      {subView === 'audit' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                value={auditActionFilter}
                onChange={(e) => { setAuditActionFilter(e.target.value); loadAuditLogs(e.target.value, auditSearch); }}
                style={{ padding: '8px 12px', background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 6, color: '#fff', fontSize: 12 }}
              >
                <option value="ALL">All Audit Actions</option>
                <option value="PATIENT_AUTOSAVE">Patient Autosaves</option>
                <option value="TICKET_STATUS_CHANGE">Status Changes</option>
                <option value="MENU_CONFIG_AUTOSAVE">Burger Menu Edits</option>
                <option value="RDB_">RDB / CSV Changes</option>
                <option value="RECEPTIONIST_NOTE">Manual Desk Notes</option>
              </select>
              <input
                type="text"
                placeholder="Search audit logs..."
                value={auditSearch}
                onChange={(e) => { setAuditSearch(e.target.value); loadAuditLogs(auditActionFilter, e.target.value); }}
                style={{ padding: '8px 12px', background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 6, color: '#fff', fontSize: 12, width: 220 }}
              />
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => loadAuditLogs()}
                disabled={loadingAudit}
                style={{ padding: '8px 14px', background: 'var(--bg-main)', border: '1px solid var(--border-color)', color: '#fff', borderRadius: 6, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
              >
                {loadingAudit ? 'Refreshing...' : 'Refresh Logs'}
              </button>
              <button
                type="button"
                onClick={handleExportAuditCsv}
                style={{ padding: '8px 14px', background: '#34c759', border: 'none', color: '#000', borderRadius: 6, fontWeight: 800, fontSize: 12, cursor: 'pointer' }}
              >
                Export Audit CSV
              </button>
            </div>
          </div>

          <form onSubmit={handleAddAuditNote} style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Add shift handover note or manual audit entry..."
              style={{ flex: 1, padding: '9px 12px', background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 6, color: '#fff', fontSize: 13 }}
            />
            <button
              type="submit"
              style={{ padding: '9px 18px', background: '#007aff', border: 'none', borderRadius: 6, color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}
            >
              + Log Entry
            </button>
          </form>

          <div style={{ overflowX: 'auto', maxHeight: 460, border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-main)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12 }}>
              <thead style={{ position: 'sticky', top: 0, background: '#111218', zIndex: 2 }}>
                <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                  <th style={{ padding: '10px 12px' }}>Timestamp</th>
                  <th style={{ padding: '10px 12px' }}>Action</th>
                  <th style={{ padding: '10px 12px' }}>Entity</th>
                  <th style={{ padding: '10px 12px' }}>Change (Before -&gt; After)</th>
                  <th style={{ padding: '10px 12px' }}>Details</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 28, textAlign: 'center', color: 'var(--text-secondary)' }}>
                      No audit entries match this filter.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((l, idx) => (
                    <tr key={l.id || idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                      <td style={{ padding: '9px 12px', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>{l.timestamp}</td>
                      <td style={{ padding: '9px 12px' }}>
                        <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 10, fontWeight: 800, background: 'rgba(0,122,255,0.16)', color: '#3897ff' }}>
                          {l.action}
                        </span>
                      </td>
                      <td style={{ padding: '9px 12px', fontWeight: 700, color: '#fff' }}>{l.entity || '—'}</td>
                      <td style={{ padding: '9px 12px', color: '#ffd60a' }}>
                        {l.before || l.after ? `${l.before || '(empty)'} -> ${l.after || '(empty)'}` : '—'}
                      </td>
                      <td style={{ padding: '9px 12px', color: 'var(--text-primary)' }}>{l.details}</td>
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
            prev.map((row) =>
              row.ticket_id === tid ? { ...row, attached_docs: nextDocs, session_id: sid } : row
            )
          );
        }}
      />
    </div>
  );
};
