'use client';

import React, { useEffect, useState, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { QueueTicket } from '@/types';
import { getDoctorReceiptPdfUrl, getTicketStatus } from '@/services/api';
import {
  DigitalTicketCard,
  buildReceiptUrl,
  decodeReceiptPayload,
  downloadReceiptAsPdf,
  formatTicketReceiptMessage,
} from '@/components/kiosk/DigitalTicketCard';
import { useVoiceCall } from '@/contexts/VoiceCallContext';
import { useCurrency } from '@/contexts/CurrencyContext';

function ReceiptContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isCallActive, startCall, addMessage } = useVoiceCall();
  const { formatPrice } = useCurrency();
  const id = searchParams?.get('id') || searchParams?.get('token');
  const encodedData = searchParams?.get('d');

  const [ticket, setTicket] = useState<QueueTicket | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPdf, setSavingPdf] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionNote, setActionNote] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const receiptRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const fallbackFromUrl = decodeReceiptPayload(encodedData);

    const resolveFallback = (): QueueTicket | null => {
      if (fallbackFromUrl) return fallbackFromUrl;
      if (typeof window !== 'undefined' && id) {
        try {
          const saved = localStorage.getItem(`rekov_ticket_${id}`);
          if (saved) return JSON.parse(saved);
          const current = localStorage.getItem('current_ticket');
          if (current) {
            const parsed = JSON.parse(current) as QueueTicket;
            const norm = id.trim().toLowerCase();
            if (
              parsed?.ticket_id?.toLowerCase() === norm ||
              parsed?.token_number?.toLowerCase() === norm
            ) {
              return parsed;
            }
          }
        } catch {
          // ignore storage error
        }
      }
      return null;
    };

    if (id) {
      getTicketStatus(id)
        .then((res) => {
          setTicket(res);
          setLoading(false);
        })
        .catch(() => {
          const fb = resolveFallback();
          if (fb) setTicket(fb);
          setLoading(false);
        });
    } else if (fallbackFromUrl) {
      setTicket(fallbackFromUrl);
      setLoading(false);
    } else {
      setLoading(false);
    }
  }, [id, encodedData]);

  useEffect(() => {
    if (ticket && typeof window !== 'undefined') {
      setQrUrl(buildReceiptUrl(ticket));
    }
  }, [ticket]);

  const handleDownload = async () => {
    if (!ticket || savingPdf) return;
    setSavingPdf(true);
    setActionNote('');
    try {
      await downloadReceiptAsPdf(receiptRef.current, ticket);
      setActionNote('Receipt PDF downloaded.');
    } catch {
      setActionNote('Could not generate PDF — try Download PDF button.');
    } finally {
      setSavingPdf(false);
    }
  };

  const handleRefresh = async () => {
    if (!ticket?.ticket_id || refreshing) return;
    setRefreshing(true);
    setActionNote('');
    try {
      const fresh = await getTicketStatus(ticket.ticket_id);
      setTicket(fresh);
      setActionNote(`Status synced: ${fresh.status}`);
    } catch {
      setActionNote('Showing latest saved ticket copy.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenVoiceAssistant = () => {
    if (!ticket || typeof window === 'undefined') return;
    localStorage.setItem('current_ticket', JSON.stringify(ticket));
    addMessage({
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      content: formatTicketReceiptMessage(ticket, qrUrl),
    });
    window.dispatchEvent(new CustomEvent('open-voice-overlay'));
    if (!isCallActive) {
      startCall();
    }
  };

  if (loading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 14,
          color: '#fff',
          fontFamily: "'Space Grotesk'",
        }}
      >
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: '50%',
            border: '3px solid rgba(255,255,255,0.12)',
            borderTopColor: '#D91636',
            animation: 'spin 0.8s linear infinite',
          }}
        />
        <span>Loading Digital Receipt...</span>
      </div>
    );
  }

  if (!ticket) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 16,
          padding: 24,
          color: '#fff',
          textAlign: 'center',
          fontFamily: "'Space Grotesk'",
        }}
      >
        <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 36, color: '#D91636', margin: 0 }}>
          RECEIPT NOT FOUND
        </h2>
        <p style={{ color: 'rgba(255,255,255,0.7)', maxWidth: 360, margin: 0 }}>
          This ticket reference could not be located. Please return to the kiosk home screen.
        </p>
        <button
          onClick={() => router.push('/')}
          style={{
            padding: '12px 28px',
            background: '#D91636',
            color: '#fff',
            border: 'none',
            borderRadius: 10,
            fontFamily: "'Space Grotesk'",
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          GO TO REKOV HOME
        </button>
      </div>
    );
  }

  const serverPdfUrl = ticket?.ticket_id ? getDoctorReceiptPdfUrl(ticket.ticket_id) : '';

  return (
    <div
      className="receipt-page-wrapper"
      style={{
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '84px 16px 28px',
        background: 'rgba(0,0,0,0.92)',
        position: 'relative',
      }}
    >
      <style>{`
        .receipt-page-grid {
          display: grid;
          grid-template-columns: minmax(320px, 400px) 1fr;
          align-items: stretch;
        }
        .receipt-back-home-wrap {
          position: fixed;
          top: 80px;
          left: 24px;
          z-index: 40;
        }
        @media (max-width: 1320px) {
          .receipt-back-home-wrap {
            position: static;
            width: min(960px, 100%);
            display: flex;
            justify-content: flex-start;
            margin-bottom: 14px;
          }
        }
        body.ai-chat-open .receipt-back-home-wrap {
          position: static;
          width: 100%;
          display: flex;
          justify-content: flex-start;
          margin-bottom: 12px;
        }
        @media (max-width: 820px) {
          .receipt-page-grid {
            grid-template-columns: 1fr;
          }
          .receipt-card-col {
            border-right: none !important;
            border-bottom: 1px solid rgba(255,255,255,0.12);
          }
        }
      `}</style>
      <div className="receipt-back-home-wrap">
        <button
          type="button"
          onClick={() => router.push('/')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '11px 18px',
            borderRadius: 12,
            border: '1px solid rgba(255,255,255,0.22)',
            background: 'rgba(18, 20, 26, 0.92)',
            color: '#fff',
            fontFamily: "'Space Grotesk'",
            fontSize: 13,
            fontWeight: 700,
            letterSpacing: '.08em',
            textTransform: 'uppercase',
            cursor: 'pointer',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
            backdropFilter: 'blur(14px)',
          }}
        >
          <span>&#8592;</span>
          <span>BACK TO HOME</span>
        </button>
      </div>
      <div
        style={{
          background: '#0b0c10',
          border: '1.5px solid rgba(255,255,255,0.18)',
          borderRadius: 18,
          width: 'min(960px, 100%)',
          overflow: 'hidden',
          position: 'relative',
          zIndex: 20,
          boxShadow: '0 24px 60px rgba(0,0,0,0.9), 0 0 30px rgba(217, 22, 54, 0.25)',
        }}
      >
        {/* Top Dispenser Header */}
        <div
          style={{
            background: '#090a0e',
            padding: '12px 20px',
            borderBottom: '1px solid rgba(255,255,255,0.12)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: '#34c759',
                boxShadow: '0 0 8px #34c759',
                display: 'inline-block',
              }}
            />
            <span
              style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                fontWeight: 700,
                color: 'rgba(255,255,255,0.82)',
                letterSpacing: '.1em',
                textTransform: 'uppercase',
              }}
            >
              DISPENSER SLOT • TICKET ISSUED
            </span>
          </div>
          <span
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 11,
              color: 'rgba(255,255,255,0.45)',
              letterSpacing: '.08em',
            }}
          >
            REKOV-KIOSK
          </span>
        </div>

        {/* Two-Column Layout: Left = Digital Receipt Card, Right = Voice Assistant & Action Buttons */}
        <div className="receipt-page-grid">
          {/* LEFT COLUMN: Digital Ticket Card */}
          <div
            className="receipt-card-col"
            style={{
              padding: 20,
              background: 'rgba(0,0,0,0.45)',
              borderRight: '1px solid rgba(255,255,255,0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div
              style={{
                width: '100%',
                maxWidth: 360,
                borderRadius: 12,
                overflow: 'hidden',
                boxShadow: '0 14px 34px rgba(0,0,0,0.65)',
              }}
            >
              <DigitalTicketCard
                ticket={ticket}
                qrUrl={qrUrl}
                receiptRef={receiptRef}
                qrCaption="REKOV Official Digital Ticket"
              />
            </div>
          </div>

          {/* RIGHT COLUMN: Summary, AI Voice Prompt & Clickable Actions */}
          <div
            style={{
              padding: '24px 28px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'flex-start',
              gap: 18,
              background: 'var(--bg-main)',
              position: 'relative',
              zIndex: 10,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Summary Strip */}
              <div
                style={{
                  padding: '16px 20px',
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div>
                  <span
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11,
                      fontWeight: 700,
                      color: '#34c759',
                      letterSpacing: '.12em',
                      textTransform: 'uppercase',
                    }}
                  >
                    {ticket.status || 'REGISTERED IN LIVE QUEUE'}
                  </span>
                  <h3
                    style={{
                      fontFamily: "'Bebas Neue'",
                      fontSize: 32,
                      color: '#fff',
                      letterSpacing: '.05em',
                      margin: '2px 0 0',
                      lineHeight: 1,
                    }}
                  >
                    {ticket.token_number} · {ticket.patient_name}
                  </h3>
                  <p
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 13,
                      color: 'rgba(255,255,255,0.68)',
                      margin: '4px 0 0',
                    }}
                  >
                    {ticket.department_name} • {ticket.doctor_name || 'Duty Specialist'} • {ticket.room_number}
                  </p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11,
                      color: 'rgba(255,255,255,0.5)',
                      letterSpacing: '.08em',
                      textTransform: 'uppercase',
                      display: 'block',
                    }}
                  >
                    TOTAL BILL
                  </span>
                  <span style={{ fontFamily: "'Bebas Neue'", fontSize: 30, color: '#fff', letterSpacing: '.04em' }}>
                    {formatPrice(ticket.total_fee || 0)}
                  </span>
                </div>
              </div>

              {/* Voice Assistant Prompt on Right */}
              <div
                style={{
                  padding: '18px 20px',
                  borderRadius: 12,
                  background: 'linear-gradient(135deg, rgba(217, 22, 54, 0.14) 0%, rgba(217, 22, 54, 0.04) 100%)',
                  border: '1px solid rgba(217, 22, 54, 0.35)',
                }}
              >
                <p
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 15,
                    fontWeight: 700,
                    color: 'var(--text-primary)',
                    margin: '0 0 4px',
                  }}
                >
                  Need help or directions? Proceed to AI Voice Assistant?
                </p>
                <p
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    color: 'rgba(255,255,255,0.65)',
                    margin: '0 0 14px',
                  }}
                >
                  Get live directions to {ticket.room_number || 'your room'} or manual step-by-step guidance.
                </p>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={handleOpenVoiceAssistant}
                    style={{
                      flex: 1.4,
                      minWidth: 190,
                      padding: '13px 16px',
                      background: '#D91636',
                      color: '#fff',
                      border: 'none',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 14,
                      fontWeight: 700,
                      letterSpacing: '.05em',
                      cursor: 'pointer',
                      borderRadius: 8,
                      boxShadow: '0 6px 18px rgba(217, 22, 54, 0.35)',
                    }}
                  >
                    YES &#8594; VOICE ASSISTANT
                  </button>
                  <button
                    type="button"
                    onClick={() => router.push('/')}
                    style={{
                      flex: 1,
                      minWidth: 130,
                      padding: '13px 16px',
                      background: 'rgba(255,255,255,0.04)',
                      color: 'rgba(255,255,255,0.88)',
                      border: '1px solid rgba(255,255,255,0.22)',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 14,
                      fontWeight: 700,
                      letterSpacing: '.05em',
                      cursor: 'pointer',
                      borderRadius: 8,
                    }}
                  >
                    NO, FINISH
                  </button>
                </div>
              </div>
            </div>

            {/* Bottom Action Grid on Right — Generous Clickable Targets */}
            <div
              style={{
                paddingTop: 14,
                borderTop: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              {actionNote && (
                <div
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    color: '#34d399',
                    textAlign: 'center',
                  }}
                >
                  {actionNote}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                <button
                  type="button"
                  disabled={savingPdf}
                  onClick={handleDownload}
                  style={{
                    padding: '13px 16px',
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.24)',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 13,
                    fontWeight: 700,
                    letterSpacing: '.08em',
                    textTransform: 'uppercase',
                    cursor: savingPdf ? 'wait' : 'pointer',
                    borderRadius: 8,
                  }}
                >
                  {savingPdf ? 'SAVING PDF...' : 'SAVE RECEIPT PDF'}
                </button>
                {serverPdfUrl && (
                  <a
                    href={serverPdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    download={`REKOV_Receipt_${ticket.token_number || ticket.ticket_id}.pdf`}
                    style={{
                      padding: '13px 16px',
                      borderRadius: 8,
                      border: '1px solid rgba(16, 185, 129, 0.5)',
                      background: 'rgba(16, 185, 129, 0.16)',
                      color: '#34d399',
                      fontFamily: "'Space Grotesk'",
                      fontWeight: 700,
                      fontSize: 13,
                      letterSpacing: '0.07em',
                      textTransform: 'uppercase',
                      cursor: 'pointer',
                      textDecoration: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      textAlign: 'center',
                    }}
                  >
                    {ticket.receipt_version && ticket.receipt_version > 1
                      ? `DOWNLOAD UPGRADED PDF (v${ticket.receipt_version})`
                      : 'DOWNLOAD PDF'}
                  </a>
                )}
                {ticket?.ticket_id && (
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={handleRefresh}
                    style={{
                      padding: '13px 16px',
                      borderRadius: 8,
                      border: '1px solid rgba(255, 255, 255, 0.22)',
                      background: 'rgba(255, 255, 255, 0.06)',
                      color: '#e5e7eb',
                      fontFamily: "'Space Grotesk'",
                      fontWeight: 700,
                      fontSize: 13,
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                      cursor: refreshing ? 'wait' : 'pointer',
                    }}
                  >
                    {refreshing ? 'REFRESHING...' : 'REFRESH'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => router.push('/queue-board')}
                  style={{
                    padding: '13px 16px',
                    background: '#D91636',
                    border: 'none',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 13,
                    fontWeight: 700,
                    letterSpacing: '.08em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                    borderRadius: 8,
                    boxShadow: '0 6px 18px rgba(217, 22, 54, 0.35)',
                  }}
                >
                  LIVE QUEUE
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ReceiptPage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: 40, color: '#fff', textAlign: 'center' }}>
          Loading Receipt...
        </div>
      }
    >
      <ReceiptContent />
    </Suspense>
  );
}
