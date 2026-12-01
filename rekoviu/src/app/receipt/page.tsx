'use client';

import React, { useEffect, useState, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { QueueTicket } from '@/types';
import { getTicketStatus } from '@/services/api';
import html2canvas from 'html2canvas';
import {
  DigitalTicketCard,
  buildReceiptUrl,
  decodeReceiptPayload,
  formatTicketReceiptMessage,
} from '@/components/kiosk/DigitalTicketCard';
import { useVoiceCall } from '@/contexts/VoiceCallContext';

function ReceiptContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isCallActive, startCall, addMessage } = useVoiceCall();
  const id = searchParams?.get('id');
  const encodedData = searchParams?.get('d');

  const [ticket, setTicket] = useState<QueueTicket | null>(null);
  const [loading, setLoading] = useState(true);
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
    if (!receiptRef.current || !ticket) return;
    const canvas = await html2canvas(receiptRef.current, { scale: 2 });
    const dataUrl = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `MediVERSE-ticket-${ticket.ticket_id}.png`;
    link.click();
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
          GO TO MEDIVERSE HOME
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 16px',
        background: 'rgba(0,0,0,0.92)',
      }}
    >
      <div
        style={{
          background: 'var(--bg-main)',
          border: '1.5px solid rgba(255,255,255,0.18)',
          borderRadius: 16,
          width: '100%',
          maxWidth: 430,
          overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(0,0,0,0.9), 0 0 30px rgba(217, 22, 54, 0.25)',
        }}
      >
        {/* Top Dispenser Header — 100% identical to Kiosk Ticket */}
        <div
          style={{
            background: '#090a0e',
            padding: '10px 18px',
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
                fontSize: 11,
                fontWeight: 700,
                color: 'rgba(255,255,255,0.7)',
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
              color: 'rgba(255,255,255,0.4)',
            }}
          >
            REKOV-KIOSK
          </span>
        </div>

        {/* 100% Exact Same Digital Ticket Card */}
        <DigitalTicketCard
          ticket={ticket}
          qrUrl={qrUrl}
          receiptRef={receiptRef}
          qrCaption="MediVERSE Official Digital Ticket"
        />

        {/* Voice Assistant Prompt */}
        <div
          style={{
            padding: '14px 16px',
            background: 'rgba(217, 22, 54, 0.08)',
            borderTop: '1px solid var(--border-color)',
            textAlign: 'center',
          }}
        >
          <p
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(12px, 1.2vw, 14px)',
              fontWeight: 700,
              color: 'var(--text-primary)',
              marginBottom: 8,
            }}
          >
            Need help or directions? Proceed to AI Voice Assistant?
          </p>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              onClick={() => {
                if (typeof window !== 'undefined') {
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
                }
              }}
              style={{
                flex: 1,
                padding: '10px 12px',
                background: '#D91636',
                color: '#fff',
                border: 'none',
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(12px, 1.2vw, 14px)',
                fontWeight: 700,
                letterSpacing: '.05em',
                cursor: 'pointer',
                borderRadius: 6,
              }}
            >
              YES &#8594; VOICE ASSISTANT
            </button>
            <button
              onClick={() => router.push('/')}
              style={{
                flex: 1,
                padding: '10px 12px',
                background: 'transparent',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-color)',
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(12px, 1.2vw, 14px)',
                fontWeight: 700,
                letterSpacing: '.05em',
                cursor: 'pointer',
                borderRadius: 6,
              }}
            >
              NO, FINISH
            </button>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: 14,
            borderTop: '1px solid var(--border-color)',
            display: 'flex',
            gap: 12,
            background: 'var(--bg-main)',
          }}
        >
          <button
            onClick={handleDownload}
            style={{
              flex: 1,
              padding: '12px',
              background: 'transparent',
              border: '1px solid var(--border-color)',
              color: 'var(--text-primary)',
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(13px, 1.3vw, 16px)',
              fontWeight: 700,
              letterSpacing: '.1em',
              textTransform: 'uppercase',
              cursor: 'pointer',
              borderRadius: 8,
            }}
          >
            SAVE RECEIPT
          </button>
          <button
            onClick={() => router.push('/queue-board')}
            style={{
              flex: 1,
              padding: '12px',
              background: '#D91636',
              border: 'none',
              color: '#fff',
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(13px, 1.3vw, 16px)',
              fontWeight: 700,
              letterSpacing: '.1em',
              textTransform: 'uppercase',
              cursor: 'pointer',
              borderRadius: 8,
            }}
          >
            LIVE QUEUE
          </button>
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
