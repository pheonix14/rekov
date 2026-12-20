import { type FC, useEffect, useState } from 'react';
import { Download, Eye, Lock, RefreshCw } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api } from '@/services/api';
import { FLUID_DATA_MUTATED_EVENT } from '@fluidai/fluidAiStore';
import { ReceptionistTicketDocsModal } from './ReceptionistTicketDocsModal';

interface ReceptionistHistoryAuditProps {
  autosaveEnabled?: boolean;
  onAutosaveStatus?: (status: string) => void;
  onStatusChange?: (ticketId: string, status: 'SUCCESS' | 'FAILED') => Promise<void>;
  onSendWhatsApp?: (ticket: any) => Promise<void>;
}

export const ReceptionistHistoryAudit: FC<ReceptionistHistoryAuditProps> = () => {
  const [subView, setSubView] = useState<'history' | 'audit'>('history');
  const [tickets, setTickets] = useState<any[]>([]);
  const [ticketSource, setTicketSource] = useState('LOADING');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [historySearch, setHistorySearch] = useState('');
  const [docsModalTicket, setDocsModalTicket] = useState<any>(null);

  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditActionFilter, setAuditActionFilter] = useState('ALL');
  const [auditSearch, setAuditSearch] = useState('');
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
    const onMutated = () => {
      loadHistoryTickets();
      loadAuditLogs();
    };
    window.addEventListener(FLUID_DATA_MUTATED_EVENT, onMutated);
    return () => window.removeEventListener(FLUID_DATA_MUTATED_EVENT, onMutated);
  }, []);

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
    <section className="rmd-card" data-testid="receptionist-audit-history-locked" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="rmd-page-heading">Audit &amp; History</h2>
            <span className="rmd-badge rmd-badge-muted rmd-mono" data-testid="audit-locked-badge">
              <Lock size={11} />
              <span>LOCKED · READ-ONLY</span>
            </span>
          </div>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Immutable chronological archive (<span className="rmd-mono">{ticketSource}</span>) &amp; audit trail. To edit patient details, use All Records.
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
                placeholder="Filter archive (read-only)..."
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
                  <th>Age / Gender</th>
                  <th>Dept / Doctor</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Archive State</th>
                </tr>
              </thead>
              <tbody>
                {filteredTickets.slice(0, 80).map((t, i) => {
                  const docList = Array.isArray(t.attached_docs) ? t.attached_docs : [];
                  const isOkStatus = t.status === 'SUCCESS' || t.status === 'COMPLETED';
                  return (
                    <tr key={t.ticket_id || i}>
                      <td>
                        <div className="rmd-mono" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                          {t.token_number}
                        </div>
                        <div className="rmd-muted" style={{ fontSize: 11 }}>{t.created_at || '—'}</div>
                      </td>
                      <td style={{ fontWeight: 500 }}>{t.patient_name || '—'}</td>
                      <td className="rmd-mono rmd-muted">{t.patient_phone || '—'}</td>
                      <td className="rmd-muted">
                        {t.patient_age || '—'} · {t.patient_gender || '—'}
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
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {docList.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setDocsModalTicket(t)}
                              className="rmd-btn rmd-btn-sm"
                              title="Inspect archived docs"
                            >
                              <Eye size={12} />
                              <span>{docList.length}</span>
                            </button>
                          )}
                          <span className="rmd-badge rmd-badge-muted rmd-mono" style={{ fontSize: 10 }}>
                            <Lock size={10} />
                            <span>Locked</span>
                          </span>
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
                <option value="PATIENT_AUTOSAVE">Patient Edits</option>
                <option value="TICKET_STATUS_CHANGE">Status Changes</option>
                <option value="RDB_">RDB / CSV Changes</option>
              </select>
              <input
                type="text"
                className="rmd-input"
                style={{ width: 220 }}
                placeholder="Search immutable logs..."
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

          <div className="rmd-table-wrap" style={{ maxHeight: 480 }}>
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
        onDocsUpdated={() => {}}
      />
    </section>
  );
};
