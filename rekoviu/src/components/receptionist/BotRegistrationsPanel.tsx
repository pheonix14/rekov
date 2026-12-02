'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  BotRegistrationItem,
  BotRegistrationsResponse,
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
        text: `User PDF dispatched via ${item.platform.toUpperCase()} for ${item.reg_id} (${item.token_number || item.ticket_id})`,
      });
      await loadList();
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to dispatch User PDF' });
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
        text: `Minted fresh ${item.platform.toUpperCase()} ID: ${res.reg_id}`,
      });
      await loadList();
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to reset chat session' });
    } finally {
      setBusyKey('');
    }
  };

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 26, borderRadius: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 14, marginBottom: 18 }}>
        <div>
          <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 30, margin: 0 }}>
            WHATSAPP &amp; TELEGRAM CHAT REGISTRATIONS
          </h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: '4px 0 0' }}>
            Manage per-chat Registration IDs ({data.total} tracked), live intake steps, and User PDF receipt delivery.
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
                style={{
                  padding: '8px 14px',
                  borderRadius: 6,
                  border: `1px solid ${active ? '#D91636' : 'var(--border-color)'}`,
                  background: active ? '#D91636' : 'var(--bg-main)',
                  color: active ? '#fff' : 'var(--text-secondary)',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  textTransform: 'uppercase',
                }}
              >
                {tab === 'all'
                  ? `All (${data.total})`
                  : tab === 'whatsapp'
                  ? `WhatsApp (${data.whatsapp_count})`
                  : `Telegram (${data.telegram_count})`}
              </button>
            );
          })}
          <button
            type="button"
            onClick={loadList}
            disabled={loading}
            style={{
              padding: '8px 14px',
              borderRadius: 6,
              border: '1px solid var(--border-color)',
              background: 'var(--bg-input)',
              color: 'var(--text-primary)',
              fontFamily: "'Space Grotesk'",
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {banner && (
        <div
          style={{
            marginBottom: 16,
            padding: '10px 14px',
            borderRadius: 8,
            fontSize: 13,
            fontWeight: 700,
            background: banner.type === 'ok' ? 'rgba(52, 199, 89, 0.14)' : 'rgba(255, 59, 48, 0.14)',
            border: `1px solid ${banner.type === 'ok' ? '#34c759' : '#ff3b30'}`,
            color: banner.type === 'ok' ? '#34c759' : '#ff6b6b',
          }}
        >
          {banner.text}
        </div>
      )}

      {data.items.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 36, color: 'var(--text-secondary)', fontSize: 14 }}>
          No WhatsApp or Telegram chat registrations recorded yet. Scan the Home QR codes or send <code>/start</code> to register through chat.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontFamily: "'Space Grotesk'" }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                <th style={{ padding: '10px 12px' }}>Channel</th>
                <th style={{ padding: '10px 12px' }}>Managed ID</th>
                <th style={{ padding: '10px 12px' }}>Patient</th>
                <th style={{ padding: '10px 12px' }}>Phone</th>
                <th style={{ padding: '10px 12px' }}>Stage / Token</th>
                <th style={{ padding: '10px 12px' }}>User PDF</th>
                <th style={{ padding: '10px 12px', textAlign: 'right' }}>Manage</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => {
                const isWa = item.platform === 'whatsapp';
                const accent = isWa ? '#25D366' : '#2AABEE';
                return (
                  <tr key={`${item.platform}-${item.session_id}-${item.chat_id}`} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: '12px' }}>
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 800,
                          background: isWa ? 'rgba(37, 211, 102, 0.14)' : 'rgba(42, 171, 238, 0.14)',
                          color: accent,
                          border: `1px solid ${accent}`,
                          textTransform: 'uppercase',
                        }}
                      >
                        {item.platform}
                      </span>
                    </td>
                    <td style={{ padding: '12px' }}>
                      <div style={{ fontWeight: 800, fontSize: 13, color: '#fff' }}>{item.reg_id}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }} title={item.session_id}>
                        chat: {item.chat_id}{item.username ? ` (@${item.username})` : ''}
                      </div>
                    </td>
                    <td style={{ padding: '12px', fontWeight: 700, fontSize: 13 }}>
                      {item.patient_name || <span style={{ color: 'var(--text-secondary)' }}>Pending name</span>}
                    </td>
                    <td style={{ padding: '12px', fontSize: 13, color: 'var(--text-secondary)' }}>
                      {item.patient_phone || '--'}
                    </td>
                    <td style={{ padding: '12px', fontSize: 12 }}>
                      <span style={{ fontWeight: 700, color: item.token_number ? '#34c759' : '#ffd60a' }}>
                        {item.token_number || item.stage}
                      </span>
                      {item.reg_number && (
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Reg #{item.reg_number}</div>
                      )}
                    </td>
                    <td style={{ padding: '12px', fontSize: 11, fontWeight: 700 }}>
                      {item.pdf_sent ? (
                        <span style={{ color: '#34c759' }}>SENT IN CHAT</span>
                      ) : item.pdf_exists ? (
                        <span style={{ color: '#3897ff' }}>PDF READY</span>
                      ) : (
                        <span style={{ color: 'var(--text-secondary)' }}>NOT BOOKED</span>
                      )}
                    </td>
                    <td style={{ padding: '12px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        {item.ticket_id && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleResendPdf(item)}
                              disabled={busyKey === `pdf:${item.platform}:${item.chat_id}`}
                              style={{
                                padding: '5px 10px',
                                borderRadius: 6,
                                border: `1px solid ${accent}`,
                                background: isWa ? 'rgba(37, 211, 102, 0.12)' : 'rgba(42, 171, 238, 0.12)',
                                color: accent,
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              {busyKey === `pdf:${item.platform}:${item.chat_id}` ? 'Sending...' : 'Send User PDF'}
                            </button>
                            <a
                              href={getDoctorReceiptPdfUrl(item.ticket_id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                padding: '5px 10px',
                                borderRadius: 6,
                                border: '1px solid var(--border-color)',
                                background: 'rgba(255,255,255,0.06)',
                                color: '#fff',
                                fontSize: 11,
                                fontWeight: 700,
                                textDecoration: 'none',
                              }}
                            >
                              Open PDF
                            </a>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => handleResetSession(item)}
                          disabled={busyKey === `reset:${item.platform}:${item.chat_id}`}
                          style={{
                            padding: '5px 10px',
                            borderRadius: 6,
                            border: '1px solid rgba(255,214,10,0.45)',
                            background: 'rgba(255,214,10,0.1)',
                            color: '#ffd60a',
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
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
    </div>
  );
}
