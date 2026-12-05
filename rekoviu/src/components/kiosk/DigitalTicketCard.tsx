'use client';

import React, { useEffect, useState } from 'react';
import { QueueTicket } from '@/types';
import { StatusBadge } from '../common/StatusBadge';
import { QRCodeSVG } from 'qrcode.react';
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import { fetchPublicOrigin, getApiBase, getPublicOrigin } from '@/services/api';

export async function downloadReceiptAsPdf(
  element: HTMLElement | null,
  ticket: QueueTicket
): Promise<void> {
  const safeName = (ticket.token_number || ticket.ticket_id || 'receipt')
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  const filename = `MediVERSE-receipt-${safeName}.pdf`;

  if (element) {
    try {
      try {
        await (document as any).fonts?.ready;
      } catch {}
      const canvas = await html2canvas(element, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
      });
      const imgData = canvas.toDataURL('image/png');
      const pageWidthMm = 120;
      const marginMm = 8;
      const imgWidthMm = pageWidthMm - marginMm * 2;
      const imgHeightMm = (canvas.height * imgWidthMm) / Math.max(1, canvas.width);
      const pageHeightMm = Math.max(150, imgHeightMm + marginMm * 2);

      const pdf = new jsPDF({
        orientation: pageWidthMm > pageHeightMm ? 'landscape' : 'portrait',
        unit: 'mm',
        format: [pageWidthMm, pageHeightMm],
      });
      pdf.addImage(imgData, 'PNG', marginMm, marginMm, imgWidthMm, imgHeightMm, undefined, 'FAST');
      pdf.save(filename);
      return;
    } catch (err) {
      console.warn('Client PDF export failed, falling back to server PDF:', err);
    }
  }

  if (typeof window !== 'undefined' && ticket.ticket_id) {
    window.open(
      `${getApiBase()}/doctors/receipt/${encodeURIComponent(ticket.ticket_id)}/pdf`,
      '_blank'
    );
  }
}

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
    const origin = getPublicOrigin() || `${window.location.protocol}//${window.location.host}`;
    return `${origin}/receipt/?id=${encodeURIComponent(ticket.ticket_id)}&d=${encodeURIComponent(encoded)}`;
  } catch {
    const origin = getPublicOrigin() || `${window.location.protocol}//${window.location.host}`;
    return `${origin}/receipt/?id=${encodeURIComponent(ticket.ticket_id)}`;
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
  const [resolvedQrUrl, setResolvedQrUrl] = useState<string>(qrUrl);

  useEffect(() => {
    setResolvedQrUrl(qrUrl);
    if (!qrUrl || typeof window === 'undefined') return;
    if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') return;
    let active = true;
    let attempts = 0;
    const syncOrigin = async () => {
      attempts += 1;
      const pubOrigin = await fetchPublicOrigin();
      if (!active) return;
      if (pubOrigin && pubOrigin.startsWith('https://')) {
        if (qrUrl.startsWith('http://localhost') || qrUrl.startsWith('http://127.0.0.1')) {
          setResolvedQrUrl(qrUrl.replace(/^https?:\/\/[^/]+/, pubOrigin));
        }
        return;
      }
      if (attempts < 8) {
        setTimeout(syncOrigin, 2000);
      }
    };
    syncOrigin();
    return () => { active = false; };
  }, [qrUrl]);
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
          {ticket.visit_verified
            ? (ticket.receipt_version && ticket.receipt_version > 1
                ? `UPGRADED RECEIPT • v${ticket.receipt_version}`
                : 'DOCTOR VISIT VERIFIED')
            : 'CHECK-IN COMPLETE'}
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

        {ticket.visit_verified && (
          <div
            style={{
              marginBottom: '12px',
              padding: '8px 10px',
              borderRadius: '8px',
              background: '#ecfdf5',
              border: '1px solid #10b981',
              color: '#065f46',
              fontSize: '11px',
              fontWeight: 700,
              display: 'flex',
              flexDirection: 'column',
              gap: '2px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
              <span>VISIT VERIFIED BY DOCTOR</span>
              <span>v{ticket.receipt_version || 1}</span>
            </div>
            <div style={{ fontWeight: 500, fontSize: '10px', color: '#047857' }}>
              {ticket.verified_by || ticket.doctor_name}
              {ticket.verified_at ? ` • ${ticket.verified_at}` : ''}
            </div>
          </div>
        )}

        <div>
          {[
            ['Reference ID', ticket.ticket_id],
            ...(ticket.visit_verified ? [['Visit Status', 'Verified Consultation']] : []),
            ...(ticket.base_fee != null ? [['Consultation Fee', `Rs ${Number(ticket.base_fee).toFixed(0)}`]] : []),
            ...((ticket.extra_items || []).map((item) => [
              item.label || 'Additional Charge',
              `Rs ${Number(item.amount || 0).toFixed(0)}`,
            ])),
            ...((ticket.receipt_version && ticket.receipt_version > 1) || (ticket.extra_items && ticket.extra_items.length > 0)
              ? [['Total Amount', `Rs ${Number(ticket.total_fee || 0).toFixed(0)}`]]
              : []),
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

        {(ticket.diagnosis || ticket.prescription || ticket.doctor_notes) && (
          <div
            style={{
              marginTop: '12px',
              padding: '10px',
              borderRadius: '8px',
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              color: '#0f172a',
              fontSize: '11px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}
          >
            <div style={{ fontWeight: 800, fontSize: '10px', letterSpacing: '0.06em', color: '#475569' }}>
              CLINICAL CONSULTATION RECORD
            </div>
            {ticket.diagnosis && (
              <div>
                <div style={{ fontWeight: 700, fontSize: '10px', color: '#334155' }}>DIAGNOSIS</div>
                <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.35 }}>{ticket.diagnosis}</div>
              </div>
            )}
            {ticket.prescription && (
              <div>
                <div style={{ fontWeight: 700, fontSize: '10px', color: '#334155' }}>PRESCRIPTION (Rx)</div>
                <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.35 }}>{ticket.prescription}</div>
              </div>
            )}
            {ticket.doctor_notes && (
              <div>
                <div style={{ fontWeight: 700, fontSize: '10px', color: '#334155' }}>DOCTOR ADVICE / NOTES</div>
                <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.35 }}>{ticket.doctor_notes}</div>
              </div>
            )}
          </div>
        )}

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
            value={resolvedQrUrl || qrUrl || 'generating...'}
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
