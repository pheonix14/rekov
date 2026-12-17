import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import {
  type BotRegistrationItem,
  type BotRegistrationsResponse,
  getBotRegistrations,
  getDoctorReceiptPdfUrl,
  resendBotRegistrationPdf,
  resetBotRegistration,
} from '@/services/api';

export function BotRegistrationsPanel() {
  const [filter, setFilter] = useState<'all' | 'whatsapp' | 'telegram'>('all');
  const [data, setData] = useState<BotRegistrationsResponse>({
    total: 0,
    whatsapp_count: 0,
    telegram_count: 0,
    completed_count: 0,
    items: [],
  });
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string>('');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getBotRegistrations(filter);
      setData(res);
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to load chat registrations' });
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const handleResendPdf = async (item: BotRegistrationItem) => {
    const k = `pdf:${item.platform}:${item.chat_id}`;
    setBusyKey(k);
    setBanner(null);
    try {
      await resendBotRegistrationPdf(item.platform, item.chat_id, item.ticket_id || undefined);
      setBanner({
        type: 'ok',
        text: `PDF dispatched via ${item.platform.toUpperCase()} for ${item.reg_id} (${item.token_number || item.ticket_id})`,
      });
      await loadList();
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to dispatch receipt PDF' });
    } finally {
      setBusyKey('');
    }
  };

  const handleResetSession = async (item: BotRegistrationItem) => {
    const k = `reset:${item.platform}:${item.chat_id}`;
    setBusyKey(k);
    setBanner(null);
    try {
      const res = await resetBotRegistration(item.platform, item.chat_id);
      setBanner({
        type: 'ok',
        text: `Issued fresh ${item.platform.toUpperCase()} registration ID: ${res.reg_id}`,
      });
      await loadList();
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to reset chat session' });
    } finally {
      setBusyKey('');
    }
  };

  return (
    <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="rmd-page-heading">WhatsApp &amp; Telegram Chat Registrations</h2>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Manage per-chat registration IDs ({data.total} tracked), intake steps, and PDF receipt delivery.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {(['all', 'whatsapp', 'telegram'] as const).map((tab) => {
            const active = filter === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`rmd-btn rmd-btn-sm ${active ? 'rmd-btn-primary' : ''}`}
              >
                {tab === 'all'
                  ? `All (${data.total})`
                  : tab === 'whatsapp'
                  ? `WhatsApp (${data.whatsapp_count})`
                  : `Telegram (${data.telegram_count})`}
              </button>
            );
          })}
          <button type="button" onClick={loadList} disabled={loading} className="rmd-btn rmd-btn-sm">
            {loading ? <Spinner size="xs" label="Refreshing" /> : <RefreshCw size={13} strokeWidth={1.7} />}
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {banner && (
        <div className={`rmd-banner ${banner.type === 'ok' ? 'rmd-banner-ok' : 'rmd-banner-err'}`}>
          {banner.type === 'err' ? `[ERR] ${banner.text}` : banner.text}
        </div>
      )}

      {data.items.length === 0 ? (
        <div className="rmd-card-elevated" style={{ textAlign: 'center', padding: 28 }}>
          <p className="rmd-muted">
            No WhatsApp or Telegram chat registrations recorded yet. Scan the kiosk QR codes or send <code>/start</code> to register.
          </p>
        </div>
      ) : (
        <div className="rmd-table-wrap">
          <table className="rmd-table">
            <thead>
              <tr>
                <th>Channel</th>
                <th>Managed ID</th>
                <th>Patient</th>
                <th>Phone</th>
                <th>Stage / Token</th>
                <th>Receipt PDF</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => {
                const isWa = item.platform === 'whatsapp';
                return (
                  <tr key={`${item.platform}-${item.session_id}-${item.chat_id}`}>
                    <td>
                      <span className={`rmd-badge ${isWa ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                        {item.platform.toUpperCase()}
                      </span>
                    </td>
                    <td>
                      <div className="rmd-mono" style={{ fontWeight: 600 }}>{item.reg_id}</div>
                      <div className="rmd-muted rmd-mono" style={{ fontSize: 11 }} title={item.session_id}>
                        {item.chat_id}{item.username ? ` (@${item.username})` : ''}
                      </div>
                    </td>
                    <td style={{ fontWeight: 500 }}>
                      {item.patient_name || <span className="rmd-muted">Pending name</span>}
                    </td>
                    <td className="rmd-mono rmd-muted">{item.patient_phone || '—'}</td>
                    <td>
                      <span className={`rmd-badge ${item.token_number ? 'rmd-badge-green' : 'rmd-badge-muted'} rmd-mono`}>
                        {item.token_number || item.stage}
                      </span>
                      {item.reg_number && <div className="rmd-muted" style={{ fontSize: 11 }}>Reg #{item.reg_number}</div>}
                    </td>
                    <td>
                      <span className={`rmd-badge ${item.pdf_sent ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                        {item.pdf_sent ? 'Sent in chat' : item.pdf_exists ? 'PDF ready' : 'Not booked'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        {item.ticket_id && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleResendPdf(item)}
                              disabled={busyKey === `pdf:${item.platform}:${item.chat_id}`}
                              className="rmd-btn rmd-btn-sm rmd-btn-primary"
                            >
                              {busyKey === `pdf:${item.platform}:${item.chat_id}` && <Spinner size="xs" />}
                              <span>{busyKey === `pdf:${item.platform}:${item.chat_id}` ? 'Sending...' : 'Send PDF'}</span>
                            </button>
                            <a
                              href={getDoctorReceiptPdfUrl(item.ticket_id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="rmd-btn rmd-btn-sm"
                              style={{ textDecoration: 'none' }}
                            >
                              Open PDF
                            </a>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => handleResetSession(item)}
                          disabled={busyKey === `reset:${item.platform}:${item.chat_id}`}
                          className="rmd-btn rmd-btn-sm"
                        >
                          New ID
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
