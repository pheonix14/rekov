'use client';

import React from 'react';
import { QueueTicket } from '@/types';
import { StatusBadge } from '../common/StatusBadge';
import { QRCodeSVG } from 'qrcode.react';

export function buildReceiptUrl(ticket: QueueTicket): string {
  if (typeof window === 'undefined') return '';
  try {
    const compact = {
      id: ticket.ticket_id,
      tk: ticket.token_number,
      pn: ticket.patient_name,
      dp: ticket.department_name,
      dr: ticket.doctor_name,
      rm: ticket.room_number,
      ec: ticket.estimated_call_time,
      pl: ticket.priority_level,
      fee: ticket.total_fee,
      st: ticket.status,
    };
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(compact))));
    return `${window.location.protocol}//${window.location.host}/receipt?id=${encodeURIComponent(ticket.ticket_id)}&d=${encodeURIComponent(encoded)}`;
  } catch {
    return `${window.location.protocol}//${window.location.host}/receipt?id=${encodeURIComponent(ticket.ticket_id)}`;
  }
}

export function decodeReceiptPayload(raw: string | null): QueueTicket | null {
  if (!raw) return null;
  try {
    const json = decodeURIComponent(escape(atob(raw)));
    const p = JSON.parse(json);
    if (!p || !p.tk) return null;
    return {
      ticket_id: p.id || 'UNKNOWN',
      token_number: p.tk,
      department_id: '',
      department_name: p.dp || 'Clinic',
      doctor_name: p.dr || 'Duty Specialist',
      room_number: p.rm || 'Room 101',
      patient_name: p.pn || 'Patient',
      status: p.st || 'WAITING',
      priority_level: p.pl || 'STANDARD',
      triage_score: 0,
      combos_selected: [],
      total_fee: typeof p.fee === 'number' ? p.fee : 35,
      created_at: '',
      estimated_call_time: p.ec || '~5 mins',
    };
  } catch {
    return null;
  }
}

/** Formats a chat-friendly digital receipt summary with a clickable receipt link. */
export function formatTicketReceiptMessage(ticket: QueueTicket, qrUrl?: string): string {
  const docName = ticket.doctor_name
    ? (ticket.doctor_name.startsWith('Dr.') ? ticket.doctor_name : `Dr. ${ticket.doctor_name}`)
    : '';
  const roomStr = ticket.room_number
    ? (String(ticket.room_number).toLowerCase().startsWith('room') ? ticket.room_number : `Room ${ticket.room_number}`)
    : '';
  const ticketContext = [
    `Token: ${ticket.token_number}`,
    docName,
    roomStr,
  ]
    .filter(Boolean)
    .join(' | ');
  const receiptHref = qrUrl || buildReceiptUrl(ticket);
  return `Here is your digital receipt (${ticketContext}). Click [DOWNLOAD PDF](${receiptHref}) to save it.`;
}

interface DigitalTicketCardProps {
  ticket: QueueTicket;
  qrUrl: string;
  receiptRef?: React.RefObject<HTMLDivElement>;
  qrCaption?: string;
}

export const DigitalTicketCard: React.FC<DigitalTicketCardProps> = ({
  ticket,
  qrUrl,
  receiptRef,
  qrCaption = 'Scan QR to view digital receipt',
}) => {
  return (
    <div ref={receiptRef}>
      {/* Success Header */}
      <div
        style={{
          background: '#D91636',
          padding: '32px 28px 24px',
          textAlign: 'center',
          position: 'relative',
        }}
      >
        <div
          style={{
            width: 56,
            height: 56,
            borderRadius: '50%',
            background: 'rgba(255,255,255,.2)',
            margin: '0 auto 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 26,
            color: '#fff',
            boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
          }}
        >
          {'\u2713'}
        </div>
        <h2
          style={{
            fontFamily: "'Bebas Neue'",
            fontSize: 32,
            color: '#fff',
            letterSpacing: '.06em',
            margin: 0,
          }}
        >
          CHECK-IN COMPLETE
        </h2>
        <p
          style={{
            fontFamily: "'Space Grotesk'",
            fontSize: 'clamp(14px, 1.4vw, 17px)',
            color: 'rgba(255,255,255,.85)',
            marginTop: 4,
            marginBottom: 0,
          }}
        >
          Please take your ticket
        </p>
      </div>

      {/* Receipt Paper Card */}
      <div
        style={{
          background: '#ffffff',
          color: '#000000',
          padding: '26px 24px',
          position: 'relative',
        }}
      >
        {/* Zig-zag Paper Tear Top */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: 7,
            background: '#D91636',
            clipPath:
              'polygon(0 0, 5% 100%, 10% 0, 15% 100%, 20% 0, 25% 100%, 30% 0, 35% 100%, 40% 0, 45% 100%, 50% 0, 55% 100%, 60% 0, 65% 100%, 70% 0, 75% 100%, 80% 0, 85% 100%, 90% 0, 95% 100%, 100% 0)',
          }}
        />

        <div style={{ textAlign: 'center', marginBottom: 18 }}>
          <p
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(12px, 1.2vw, 15px)',
              fontWeight: 700,
              color: '#777',
              letterSpacing: '.2em',
              textTransform: 'uppercase',
              marginBottom: 4,
            }}
          >
            YOUR TOKEN NUMBER
          </p>
          <h1
            style={{
              fontFamily: "'Bebas Neue'",
              fontSize: 58,
              color: '#000000',
              letterSpacing: '.04em',
              lineHeight: 1,
              marginBottom: 8,
            }}
          >
            {ticket.token_number}
          </h1>
          <StatusBadge type={ticket.priority_level} />
        </div>

        <div>
          {[
            ['Reference ID', ticket.ticket_id],
            ['Patient', ticket.patient_name],
            ['Department', ticket.department_name],
            ['Doctor', ticket.doctor_name || 'Duty Specialist'],
            ['Room', ticket.room_number || 'Room 101'],
            ['Est. Call Time', ticket.estimated_call_time || '~5 mins'],
          ].map(([label, value]) => (
            <div
              key={label}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '9px 0',
                borderBottom: '1px solid #f0f0f0',
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(13px, 1.35vw, 16px)',
              }}
            >
              <span style={{ color: '#777' }}>{label}</span>
              <span style={{ fontWeight: 700, color: '#000', textAlign: 'right' }}>
                {value}
              </span>
            </div>
          ))}
        </div>

        <div
          style={{
            marginTop: 18,
            paddingTop: 16,
            borderTop: '2px dashed #ddd',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
          }}
        >
          <QRCodeSVG
            value={qrUrl || 'generating...'}
            size={110}
            style={{ marginBottom: 10 }}
          />
          <p
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(11px, 1.1vw, 13px)',
              color: '#666',
              letterSpacing: '.08em',
              textTransform: 'uppercase',
              fontWeight: 600,
              margin: 0,
              textAlign: 'center',
            }}
          >
            {qrCaption}
          </p>
        </div>
      </div>
    </div>
  );
};
