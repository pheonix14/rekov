'use client';

import React, { useRef } from 'react';
import { useRouter } from 'next/navigation';
import { QueueTicket } from '@/types';
import html2canvas from 'html2canvas';
import { DigitalTicketCard, buildReceiptUrl, formatTicketReceiptMessage } from './DigitalTicketCard';
import { useVoiceCall } from '@/contexts/VoiceCallContext';
import { useCurrency } from '@/contexts/CurrencyContext';
import { sendTicketWhatsApp } from '@/services/whatsapp';

interface TicketModalProps {
  ticket: QueueTicket | null;
  onClose: () => void;
}

export const TicketModal: React.FC<TicketModalProps> = ({ ticket, onClose }) => {
  const router = useRouter();
  const { isCallActive, startCall, addMessage } = useVoiceCall();
  const { formatPrice } = useCurrency();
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

  const handleOpenVoiceAssistant = () => {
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
  };

  const handleGoToQueueBoard = () => {
    onClose();
    router.push('/queue-board');
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 10050,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '16px 24px', background: 'rgba(0,0,0,.9)', backdropFilter: 'blur(14px)',
      WebkitBackdropFilter: 'blur(14px)',
      overflowY: 'auto',
    }}>
      <style>{`
        @keyframes ticketDispense {
          0% {
            opacity: 0;
            transform: translateY(-48px) scale(0.95);
            filter: blur(4px);
          }
          100% {
            opacity: 1;
            transform: translateY(0) scale(1);
            filter: blur(0);
          }
        }
        .ticket-modal-card {
          animation: ticketDispense 0.55s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          transform-origin: center center;
        }
        .ticket-modal-grid {
          display: grid;
          grid-template-columns: minmax(320px, 400px) 1fr;
          align-items: stretch;
        }
        @media (max-width: 820px) {
          .ticket-modal-grid {
            grid-template-columns: 1fr;
          }
          .ticket-bill-col {
            border-right: none !important;
            border-bottom: 1px solid rgba(255,255,255,0.12);
          }
        }
      `}</style>

      <div className="ticket-modal-card" style={{
        background: '#0b0c10',
        border: '1.5px solid rgba(255,255,255,0.18)',
        borderRadius: 18,
        width: 'min(960px, 96vw)',
        maxHeight: 'calc(100vh - 32px)',
        overflowY: 'auto',
        position: 'relative',
        boxShadow: '0 28px 70px rgba(0,0,0,0.92), 0 0 36px rgba(217, 22, 54, 0.25)',
      }}>
        {/* Top Dispenser Header Bar */}
        <div style={{
          background: '#07080b',
          padding: '12px 20px',
          borderBottom: '1px solid rgba(255,255,255,0.12)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          position: 'sticky',
          top: 0,
          zIndex: 20,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{
              width: 9, height: 9, borderRadius: '50%',
              background: '#34c759',
              boxShadow: '0 0 10px #34c759',
              display: 'inline-block',
            }} />
            <span style={{
              fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700,
              color: 'rgba(255,255,255,0.82)', letterSpacing: '.1em', textTransform: 'uppercase',
            }}>
              DISPENSER SLOT &bull; TICKET ISSUED
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.45)', letterSpacing: '.08em' }}>
              REKOV-KIOSK
            </span>
            <button
              onClick={onClose}
              aria-label="Close ticket modal"
              style={{
                width: 32, height: 32,
                background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.2)',
                borderRadius: '50%', color: '#fff', fontSize: 20, cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
              }}
            >
              &times;
            </button>
          </div>
        </div>

        {/* Two-Column Content: Left = Digital Bill, Right = Controls & Actions */}
        <div className="ticket-modal-grid">
          {/* LEFT COLUMN: Bill / Digital Receipt */}
          <div
            className="ticket-bill-col"
            style={{
              padding: 20,
              background: 'rgba(0,0,0,0.45)',
              borderRight: '1px solid rgba(255,255,255,0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div style={{
              width: '100%',
              maxWidth: 360,
              borderRadius: 12,
              overflow: 'hidden',
              boxShadow: '0 14px 34px rgba(0,0,0,0.65)',
            }}>
              <DigitalTicketCard
                ticket={ticket}
                qrUrl={qrUrl}
                receiptRef={receiptRef}
                qrCaption="Scan QR to open this digital receipt"
              />
            </div>
          </div>

          {/* RIGHT COLUMN: Summary, Voice AI, WhatsApp & Action Buttons */}
          <div style={{
            padding: '24px 28px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 18,
          }}>
            {/* Summary Strip */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{
                padding: '16px 20px',
                borderRadius: 12,
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}>
                <div>
                  <span style={{
                    fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 700,
                    color: '#34c759', letterSpacing: '.12em', textTransform: 'uppercase',
                  }}>
                    REGISTERED IN LIVE QUEUE
                  </span>
                  <h3 style={{
                    fontFamily: "'Bebas Neue'", fontSize: 34, color: '#fff',
                    letterSpacing: '.05em', margin: '2px 0 0', lineHeight: 1,
                  }}>
                    {ticket.token_number} &middot; {ticket.patient_name}
                  </h3>
                  <p style={{
                    fontFamily: "'Space Grotesk'", fontSize: 13,
                    color: 'rgba(255,255,255,0.68)', margin: '4px 0 0',
                  }}>
                    {ticket.department_name} &bull; {ticket.doctor_name || 'Duty Specialist'} &bull; {ticket.room_number}
                  </p>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <span style={{
                    fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.5)',
                    letterSpacing: '.08em', textTransform: 'uppercase', display: 'block',
                  }}>
                    TOTAL BILL
                  </span>
                  <span style={{
                    fontFamily: "'Bebas Neue'", fontSize: 30, color: '#fff', letterSpacing: '.04em',
                  }}>
                    {formatPrice(ticket.total_fee || 0)}
                  </span>
                </div>
              </div>

              {/* AI Voice Assistant Card */}
              <div style={{
                padding: '18px 20px',
                borderRadius: 12,
                background: 'linear-gradient(135deg, rgba(217, 22, 54, 0.14) 0%, rgba(217, 22, 54, 0.04) 100%)',
                border: '1px solid rgba(217, 22, 54, 0.35)',
              }}>
                <p style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 15,
                  fontWeight: 700,
                  color: '#fff',
                  margin: '0 0 4px',
                }}>
                  Need help or directions? Proceed to AI Voice Assistant?
                </p>
                <p style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                  color: 'rgba(255,255,255,0.65)',
                  margin: '0 0 14px',
                }}>
                  Ask for directions to {ticket.room_number || 'your room'} or live turn updates.
                </p>

                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  <button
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
                      letterSpacing: '.06em',
                      cursor: 'pointer',
                      borderRadius: 8,
                      boxShadow: '0 6px 18px rgba(217, 22, 54, 0.35)',
                    }}
                  >
                    YES &#8594; VOICE ASSISTANT
                  </button>
                  <button
                    onClick={onClose}
                    style={{
                      flex: 1,
                      minWidth: 130,
                      padding: '13px 16px',
                      background: 'rgba(255,255,255,0.04)',
                      color: 'rgba(255,255,255,0.85)',
                      border: '1px solid rgba(255,255,255,0.2)',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 14,
                      fontWeight: 700,
                      letterSpacing: '.06em',
                      cursor: 'pointer',
                      borderRadius: 8,
                    }}
                  >
                    NO, FINISH
                  </button>
                </div>
              </div>

              {/* WhatsApp Delivery Card */}
              <div style={{
                padding: '14px 18px',
                borderRadius: 12,
                background: 'rgba(37, 211, 102, 0.08)',
                border: '1px solid rgba(37, 211, 102, 0.28)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}>
                {ticket.patient_phone ? (
                  <>
                    <button
                      onClick={handleSendWhatsApp}
                      disabled={waStatus === 'sending'}
                      style={{
                        width: '100%',
                        padding: '12px 16px',
                        background: waStatus === 'sent' ? 'rgba(37, 211, 102, 0.2)' : '#25D366',
                        border: waStatus === 'sent' ? '1px solid #25D366' : 'none',
                        color: waStatus === 'sent' ? '#25D366' : '#062010',
                        fontFamily: "'Space Grotesk'",
                        fontSize: 14,
                        fontWeight: 800,
                        letterSpacing: '.07em',
                        textTransform: 'uppercase',
                        cursor: waStatus === 'sending' ? 'wait' : 'pointer',
                        borderRadius: 8,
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
                  </>
                ) : (
                  <span style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    color: 'rgba(255,255,255,0.55)',
                    textAlign: 'center',
                  }}>
                    Scan the QR code on the left to save your digital receipt on mobile.
                  </span>
                )}
              </div>
            </div>

            {/* Bottom Actions */}
            <div style={{
              paddingTop: 14,
              borderTop: '1px solid rgba(255,255,255,0.1)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}>
              <div style={{ display: 'flex', gap: 12 }}>
                <button
                  onClick={handleDownload}
                  style={{
                    flex: 1,
                    padding: '13px 16px',
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.22)',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 14,
                    fontWeight: 700,
                    letterSpacing: '.08em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                    borderRadius: 8,
                  }}
                >
                  DOWNLOAD BILL
                </button>
                <button
                  onClick={handleGoToQueueBoard}
                  style={{
                    flex: 1,
                    padding: '13px 16px',
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.22)',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 14,
                    fontWeight: 700,
                    letterSpacing: '.08em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                    borderRadius: 8,
                  }}
                >
                  LIVE QUEUE BOARD
                </button>
              </div>

              <button
                onClick={onClose}
                style={{
                  width: '100%',
                  padding: '14px 16px',
                  background: '#D91636',
                  border: 'none',
                  color: '#fff',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 15,
                  fontWeight: 700,
                  letterSpacing: '.1em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                  borderRadius: 8,
                }}
              >
                FINISH
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
