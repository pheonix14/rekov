import { type FC, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Check, Copy, Database, Send, Sparkles, Table2, Trash2 } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api, fetchSyncStatus } from '@/services/api';
import { useCurrency } from '@/services/currency';
import { copyToClipboardWithToast } from '@/services/toast';

interface MiniMessage {
  role: 'user' | 'assistant';
  content: string;
  source?: string;
  tickets?: any[];
  doctors?: any[];
  timestamp: string;
}

interface BackupTableInfo {
  name: string;
  rows?: number;
  size_bytes?: number;
}

interface ReceptionistMiniQwenChatProps {
  inline?: boolean;
  backupTables?: BackupTableInfo[];
  onMutated?: () => void;
}

const MINI_PROMPTS = [
  'Summarize whole database & queue',
  'Total revenue and fees billed',
  'Which doctors are absent or available?',
  'Show all waiting patients',
];

export const ReceptionistMiniQwenChat: FC<ReceptionistMiniQwenChatProps> = ({
  inline = true,
  backupTables,
  onMutated,
}) => {
  const { formatPrice } = useCurrency();
  const [input, setInput] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [copiedMsgIdx, setCopiedMsgIdx] = useState<number | null>(null);
  const [tableFilter, setTableFilter] = useState<string>('');
  const [tables, setTables] = useState<BackupTableInfo[]>(backupTables || []);
  const [tablesLoading, setTablesLoading] = useState<boolean>(backupTables === undefined);
  const [messages, setMessages] = useState<MiniMessage[]>([
    {
      role: 'assistant',
      content:
        'Ask Assistant ready. Query live hospital CSVs, revenue, doctor rosters, or click any table in the Schema Inspector.',
      source: 'assistant:ready',
      timestamp: 'Now',
    },
  ]);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  useEffect(() => {
    if (!loading) {
      setElapsedMs(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => setElapsedMs(Date.now() - started), 200);
    return () => window.clearInterval(timer);
  }, [loading]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (backupTables !== undefined) {
      setTables(backupTables);
      setTablesLoading(false);
    }
  }, [backupTables]);

  useEffect(() => {
    if (!inline || backupTables !== undefined) return;
    let active = true;
    fetchSyncStatus()
      .then((res) => {
        if (active && Array.isArray(res?.backup_tables)) {
          setTables(res.backup_tables);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setTablesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [inline, backupTables]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [messages, loading]);

  const filteredTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter((t) => (t.name || '').toLowerCase().includes(q));
  }, [tables, tableFilter]);

  const sendQuery = async (customText?: string) => {
    const text = (customText !== undefined ? customText : input).trim();
    if (!text || loading) return;

    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const historyPayload = messages
      .filter((m) => m.source !== 'assistant:ready')
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, { role: 'user', content: text, timestamp: now }]);
    if (customText === undefined) setInput('');
    setLoading(true);

    try {
      const res = await api.post('/receptionist/ai-helper', {
        query: text,
        history: historyPayload,
        use_qwen: true,
      });

      const replyTs = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages((prev) => [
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
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: err?.message || 'Could not reach Qwen database endpoint.',
          source: 'error',
          timestamp: errTs,
        },
      ]);
    } finally {
      setLoading(false);
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  };

  const handleCopyReply = async (content: string, idx: number) => {
    const ok = await copyToClipboardWithToast(content, 'Qwen response');
    if (ok) {
      setCopiedMsgIdx(idx);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedMsgIdx((curr) => (curr === idx ? null : curr));
      }, 1600);
    }
  };

  return (
    <section
      aria-label="Ask Assistant"
      className={`rmd-card ${inline ? 'rmd-split-workbench' : 'rmd-view-enter'}`}
      style={
        inline
          ? undefined
          : {
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              height: 520,
              overflow: 'hidden',
            }
      }
    >
      {/* Left: Ask Assistant Console & Output */}
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            background: 'var(--md-surface-rail)',
            borderBottom: '1px solid var(--md-border-subtle)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className={`rmd-copilot-halo ${loading ? 'is-thinking' : ''}`} aria-hidden="true">
              <Bot size={15} strokeWidth={1.7} />
            </span>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h2 className="rmd-section-heading">Ask Assistant</h2>
                <span className="rmd-badge rmd-badge-green rmd-mono">
                  {loading ? <Spinner size="xs" label="Querying database" /> : <span className="rmd-dot-live" aria-hidden="true" />}
                  <span>{loading ? `Running ${(elapsedMs / 1000).toFixed(1)}s` : 'Live CSV Index'}</span>
                </span>
              </div>
              <p className="rmd-muted" style={{ fontSize: 11.5 }}>
                Natural-language query workbench across Pure-CSV tables &amp; backups
              </p>
            </div>
          </div>

          <button
            type="button"
            className="rmd-btn rmd-btn-sm"
            onClick={() =>
              setMessages([
                {
                  role: 'assistant',
                  content: 'Workspace log cleared. Ask Assistant about hospital tables, tickets, or rosters.',
                  source: 'assistant:ready',
                  timestamp: 'Now',
                },
              ])
            }
          >
            <Trash2 size={13} strokeWidth={1.6} />
            <span>Clear log</span>
          </button>
        </div>

        {loading && (
          <div className="rmd-copilot-sweep-track" aria-hidden="true">
            <div className="rmd-copilot-sweep-bar" />
          </div>
        )}

        <div
          style={{
            display: 'flex',
            gap: 8,
            padding: '9px 16px',
            overflowX: 'auto',
            borderBottom: '1px solid var(--md-border-subtle)',
            background: '#060B08',
            flexShrink: 0,
          }}
        >
          {MINI_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => sendQuery(p)}
              disabled={loading}
              className="rmd-btn rmd-btn-sm"
            >
              <Sparkles size={11} style={{ color: 'var(--md-on-primary-container)' }} />
              <span>{p}</span>
            </button>
          ))}
        </div>

        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {messages.map((m, idx) => (
            <div
              key={idx}
              className="rmd-msg-enter"
              style={{
                alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '90%',
                background: m.role === 'user' ? 'var(--md-primary-container)' : 'var(--md-surface-elevated)',
                border: `1px solid ${m.role === 'user' ? 'var(--md-primary-border)' : 'var(--md-outline-strong)'}`,
                boxShadow: 'var(--md-highlight-top)',
                borderRadius: 10,
                padding: '10px 14px',
              }}
            >
              <div style={{ fontSize: 13.5, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{m.content}</div>

              {m.tickets && m.tickets.length > 0 && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {m.tickets.slice(0, 5).map((t, tidx) => (
                    <div
                      key={t.ticket_id || tidx}
                      className="rmd-card rmd-mono"
                      style={{ padding: '6px 10px', fontSize: 11.5, display: 'flex', justifyContent: 'space-between', gap: 8 }}
                    >
                      <span>
                        <button
                          type="button"
                          className="rmd-copy-pill"
                          onClick={() => copyToClipboardWithToast(t.token_number || t.ticket_id, 'Token')}
                          title="Copy token"
                        >
                          <strong>{t.token_number || t.ticket_id}</strong>
                        </button>{' '}
                        · {t.patient_name || 'Walk-in'} · {t.status}
                      </span>
                      <span style={{ color: 'var(--md-on-primary-container)' }}>{formatPrice(t.total_fee ?? 0)}</span>
                    </div>
                  ))}
                </div>
              )}

              {m.doctors && m.doctors.length > 0 && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {m.doctors.slice(0, 5).map((d, didx) => (
                    <div key={d.id || didx} className="rmd-card" style={{ padding: '6px 10px', fontSize: 11.5, display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                      <span>
                        <strong>{d.name}</strong> · {d.room_number}
                      </span>
                      <span className={`rmd-badge ${d.is_available ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                        {d.is_available ? 'AVAILABLE' : 'ABSENT'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div
                className="rmd-muted rmd-mono"
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 8, fontSize: 10.5 }}
              >
                <span>
                  {m.timestamp}
                  {m.source ? ` · ${m.source}` : ''}
                </span>
                {m.role === 'assistant' && m.source !== 'assistant:ready' && (
                  <button
                    type="button"
                    className="rmd-copy-pill"
                    style={{ fontSize: 10.5 }}
                    onClick={() => handleCopyReply(m.content, idx)}
                    aria-label="Copy response"
                  >
                    {copiedMsgIdx === idx ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedMsgIdx === idx ? 'Copied' : 'Copy'}</span>
                  </button>
                )}
              </div>
            </div>
          ))}

          {loading && (
            <div className="rmd-card-elevated rmd-msg-enter" style={{ alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px' }}>
              <Spinner size="md" label="Scanning hospital CSV tables" />
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                  Scanning CSV tables &amp; generating answer...
                </div>
                <div className="rmd-muted rmd-mono" style={{ fontSize: 11 }}>
                  Elapsed {(elapsedMs / 1000).toFixed(1)}s
                </div>
              </div>
            </div>
          )}
          <div ref={listEndRef} />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendQuery();
          }}
          style={{
            display: 'flex',
            gap: 8,
            padding: '12px 16px',
            borderTop: '1px solid var(--md-border-subtle)',
            background: 'var(--md-surface-rail)',
            alignItems: 'center',
          }}
        >
          <input
            ref={inputRef}
            type="text"
            className="rmd-input"
            autoComplete="off"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Assistant about hospital tickets, doctors, or CSV backups..."
          />
          <button type="submit" disabled={loading || !input.trim()} className="rmd-btn rmd-btn-primary">
            {loading ? <Spinner size="xs" label="Sending" /> : <Send size={14} strokeWidth={1.7} />}
            <span>{loading ? 'Thinking' : 'Ask'}</span>
          </button>
        </form>
      </div>

      {/* Right: Live Database Schema & Row Inspector (eliminates dead empty space) */}
      {inline && (
        <aside className="rmd-inspector-pane" aria-label="Database Schema Inspector">
          <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--md-border-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600 }}>
                <Database size={14} style={{ color: 'var(--md-on-primary-container)' }} />
                <span>Schema Inspector</span>
              </span>
              <span className="rmd-badge rmd-badge-green rmd-mono">{tables.length} tables</span>
            </div>
            <input
              type="text"
              className="rmd-input"
              style={{ padding: '6px 9px', fontSize: 12 }}
              placeholder="Filter CSV tables..."
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
            />
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {tablesLoading ? (
              Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="rmd-card-elevated" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="rmd-skeleton" style={{ width: '58%' }} />
                  <div className="rmd-skeleton" style={{ width: '36%', height: 10 }} />
                </div>
              ))
            ) : filteredTables.length === 0 ? (
              <div className="rmd-empty" style={{ padding: 18 }}>
                <div className="rmd-muted">
                  {tables.length === 0 ? 'No CSV tables loaded yet.' : 'No CSV tables match filter.'}
                </div>
              </div>
            ) : (
              filteredTables.map((tbl) => (
                <button
                  key={tbl.name}
                  type="button"
                  disabled={loading}
                  onClick={() => sendQuery(`Summarize ${tbl.name} table rows and status breakdown`)}
                  className="rmd-card-elevated"
                  style={{
                    textAlign: 'left',
                    cursor: 'pointer',
                    padding: '9px 11px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    width: '100%',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Table2 size={13} style={{ color: 'var(--md-on-primary-container)', flexShrink: 0 }} />
                      <span className="rmd-mono" style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {tbl.name}
                      </span>
                    </div>
                    <div className="rmd-muted rmd-mono" style={{ fontSize: 10.5, marginTop: 2 }}>
                      Click to query table
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }} className="rmd-mono">
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                      {tbl.rows ?? 0} rows
                    </div>
                    <div className="rmd-muted" style={{ fontSize: 10.5 }}>
                      {(Number(tbl.size_bytes || 0) / 1024).toFixed(1)} KB
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>
      )}
    </section>
  );
};

export default ReceptionistMiniQwenChat;
