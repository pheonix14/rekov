'use client';

import React, { useRef } from 'react';
import { QueueTicket } from '@/types';
import html2canvas from 'html2canvas';
import { DigitalTicketCard, buildReceiptUrl, formatTicketReceiptMessage } from './DigitalTicketCard';
import { useVoiceCall } from '@/contexts/VoiceCallContext';
import { sendTicketWhatsApp } from '@/services/whatsapp';

interface TicketModalProps {
  ticket: QueueTicket | null;
  onClose: () => void;
}

export const TicketModal: React.FC<TicketModalProps> = ({ ticket, onClose }) => {
  const { isCallActive, startCall, addMessage } = useVoiceCall();
  const receiptRef = useRef<HTMLDivElement>(null);
  const [qrUrl, setQrUrl] = React.useState('');
  const [waStatus, setWaStatus] = React.useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [waMessage, setWaMessage] = React.useState('');

  React.useEffect(() => {
    if (ticket && typeof window !== 'undefined') {
      const url = buildReceiptUrl(ticket);
      setQrUrl(url);
      setWaStatus('idle');
      setWaMessage('');
      try {
        localStorage.setItem(`rekov_ticket_${ticket.ticket_id}`, JSON.stringify(ticket));
      } catch {
        // ignore storage quota
      }
    }
  }, [ticket]);

  if (!ticket) return null;

  const handleSendWhatsApp = async () => {
    if (!ticket.patient_phone || waStatus === 'sending') return;
    setWaStatus('sending');
    setWaMessage('');
    try {
      const res = await sendTicketWhatsApp(ticket.ticket_id, ticket.patient_phone);
      setWaStatus('sent');
      setWaMessage(`Sent to ${res.chat_id || ticket.patient_phone}`);
    } catch (err: any) {
      setWaStatus('error');
      setWaMessage(err?.message || 'WhatsApp delivery unavailable');
    }
  };

  const handleDownload = async () => {
    if (receiptRef.current) {
      const canvas = await html2canvas(receiptRef.current, { scale: 2 });
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `MediVERSE-ticket-${ticket.ticket_id}.png`;
      link.click();
    }
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 16, background: 'rgba(0,0,0,.88)', backdropFilter: 'blur(12px)',
      WebkitBackdropFilter: 'blur(12px)',
      overflowY: 'auto',
    }}>
      <style>{`
        @keyframes ticketDispense {
          0% {
            opacity: 0;
            transform: translateY(-90px) scale(0.92);
            filter: blur(4px);
          }
          60% {
            opacity: 1;
            transform: translateY(12px) scale(1.02);
            filter: blur(0);
          }
          85% {
            transform: translateY(-4px) scale(0.99);
          }
          100% {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        .ticket-modal-card {
          animation: ticketDispense 0.82s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          transform-origin: top center;
        }
      `}</style>

      <div className="ticket-modal-card" style={{
        background: 'var(--bg-main)', border: '1.5px solid rgba(255,255,255,0.18)',
        borderRadius: 16, width: '100%', maxWidth: 430, maxHeight: 'calc(100vh - 24px)',
        overflowY: 'auto', position: 'relative',
        boxShadow: '0 24px 60px rgba(0,0,0,0.9), 0 0 30px rgba(217, 22, 54, 0.25)'
      }}>
        {/* Kiosk Dispenser Slit Header */}
        <div style={{
          background: '#090a0e', padding: '10px 18px', borderBottom: '1px solid rgba(255,255,255,0.12)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{
              width: 8, height: 8, borderRadius: '50%',
              background: '#34c759',
              boxShadow: '0 0 8px #34c759',
              display: 'inline-block'
            }} />
            <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 700, color: 'rgba(255,255,255,0.7)', letterSpacing: '.1em', textTransform: 'uppercase' }}>
              DISPENSER SLOT • TICKET ISSUED
            </span>
          </div>
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
            REKOV-KIOSK
          </span>
        </div>

        {/* Close Button */}
        <button onClick={onClose} style={{
          position: 'absolute', top: 44, right: 12, width: 32, height: 32,
          background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.2)',
          borderRadius: '50%', color: '#fff', fontSize: 'clamp(18px, 1.9vw, 22px)', cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10
        }}>&times;</button>

        {/* Exact Ticket Card */}
        <DigitalTicketCard
          ticket={ticket}
          qrUrl={qrUrl}
          receiptRef={receiptRef}
          qrCaption="Scan QR to open this digital receipt"
        />

        {/* Voice Assistant Prompt */}
        <div style={{
          padding: '14px 16px', background: 'rgba(217, 22, 54, 0.08)',
          borderTop: '1px solid var(--border-color)', textAlign: 'center'
        }}>
          <p style={{
            fontFamily: "'Space Grotesk'", fontSize: 'clamp(12px, 1.2vw, 14px)',
            fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8
          }}>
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
                onClose();
              }}
              style={{
                flex: 1, padding: '10px 12px', background: '#D91636', color: '#fff', border: 'none',
                fontFamily: "'Space Grotesk'", fontSize: 'clamp(12px, 1.2vw, 14px)', fontWeight: 700,
                letterSpacing: '.05em', cursor: 'pointer', borderRadius: 6
              }}
            >
              YES &#8594; VOICE ASSISTANT
            </button>
            <button
              onClick={onClose}
              style={{
                flex: 1, padding: '10px 12px', background: 'transparent', color: 'var(--text-secondary)',
                border: '1px solid var(--border-color)', fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(12px, 1.2vw, 14px)', fontWeight: 700, letterSpacing: '.05em', cursor: 'pointer',
                borderRadius: 6
              }}
            >
              NO, FINISH
            </button>
          </div>
        </div>

        {/* WhatsApp Receipt Delivery */}
        {ticket.patient_phone && (
          <div style={{
            padding: '12px 16px',
            background: 'rgba(37, 211, 102, 0.08)',
            borderTop: '1px solid var(--border-color)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}>
            <button
              onClick={handleSendWhatsApp}
              disabled={waStatus === 'sending'}
              style={{
                width: '100%',
                padding: '10px 12px',
                background: waStatus === 'sent' ? 'rgba(37, 211, 102, 0.2)' : '#25D366',
                border: waStatus === 'sent' ? '1px solid #25D366' : 'none',
                color: waStatus === 'sent' ? '#25D366' : '#062010',
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(12px, 1.2vw, 14px)',
                fontWeight: 800,
                letterSpacing: '.06em',
                textTransform: 'uppercase',
                cursor: waStatus === 'sending' ? 'wait' : 'pointer',
                borderRadius: 6,
              }}
            >
              {waStatus === 'sending'
                ? 'SENDING WHATSAPP RECEIPT...'
                : waStatus === 'sent'
                ? 'WHATSAPP RECEIPT SENT'
                : 'SEND RECEIPT TO WHATSAPP'}
            </button>
            {waMessage && (
              <span style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                color: waStatus === 'error' ? '#ff6b6b' : '#25D366',
                textAlign: 'center',
              }}>
                {waMessage}
              </span>
            )}
          </div>
        )}

        {/* Footer */}
        <div style={{ padding: 14, borderTop: '1px solid var(--border-color)', display: 'flex', gap: 12, background: 'var(--bg-main)' }}>
          <button onClick={handleDownload} style={{
            flex: 1, padding: '12px', background: 'transparent', border: '1px solid var(--border-color)',
            color: 'var(--text-primary)', fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 16px)', fontWeight: 700,
            letterSpacing: '.1em', textTransform: 'uppercase', cursor: 'pointer', borderRadius: 8
          }}>DOWNLOAD</button>
          <button onClick={onClose} style={{
            flex: 1, padding: '12px', background: '#D91636', border: 'none',
            color: '#fff', fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 16px)', fontWeight: 700,
            letterSpacing: '.1em', textTransform: 'uppercase', cursor: 'pointer', borderRadius: 8
          }}>FINISH</button>
        </div>
      </div>
    </div>
  );
};
