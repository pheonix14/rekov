import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { QueueTicket } from '../types';
import { getPublicOrigin } from '../services/api';
import { useCurrency } from '../services/currency';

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

interface DigitalTicketCardProps {
  ticket: QueueTicket;
  qrUrl?: string;
  qrCaption?: string;
}

export const DigitalTicketCard: React.FC<DigitalTicketCardProps> = ({
  ticket,
  qrUrl,
  qrCaption = 'Scan QR to view digital receipt',
}) => {
  const { formatPrice } = useCurrency();
  const resolvedQrUrl = qrUrl || buildReceiptUrl(ticket);
  const extraItems = Array.isArray(ticket.extra_items) ? ticket.extra_items : [];
  const baseFee = Number(ticket.base_fee ?? ticket.total_fee ?? 0);
  const extraSum = extraItems.reduce((acc, item) => acc + Number(item.amount || 0), 0);
  const totalFee = Number(ticket.total_fee ?? baseFee + extraSum);

  return (
    <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <div className="rmd-muted" style={{ fontSize: 11, fontWeight: 600 }}>
            rekovMD Digital Clinical Receipt
          </div>
          <div className="rmd-mono" style={{ fontSize: 22, fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
            {ticket.token_number}
          </div>
          <div className="rmd-mono rmd-muted" style={{ fontSize: 11 }}>
            {ticket.ticket_id}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
          <span className="rmd-badge rmd-badge-green">{ticket.status}</span>
          <span className="rmd-badge rmd-badge-muted">v{ticket.receipt_version || 1}</span>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr auto',
          gap: 14,
          alignItems: 'center',
          borderTop: '1px solid var(--md-outline)',
          borderBottom: '1px solid var(--md-outline)',
          padding: '10px 0',
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
          <div>
            <div className="rmd-muted" style={{ fontSize: 11 }}>Patient</div>
            <div style={{ fontWeight: 600 }}>{ticket.patient_name}</div>
          </div>
          <div>
            <div className="rmd-muted" style={{ fontSize: 11 }}>Department / Room</div>
            <div>{ticket.department_name} · {ticket.room_number || 'OPD'}</div>
          </div>
          <div>
            <div className="rmd-muted" style={{ fontSize: 11 }}>Doctor</div>
            <div>{ticket.doctor_name}</div>
          </div>
          <div>
            <div className="rmd-muted" style={{ fontSize: 11 }}>Total Fee</div>
            <div className="rmd-mono" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
              {formatPrice(totalFee)}
            </div>
          </div>
        </div>

        {resolvedQrUrl && (
          <div
            style={{
              background: '#EDF4EF',
              padding: 8,
              borderRadius: 8,
              border: '1px solid var(--md-outline-strong)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <QRCodeSVG value={resolvedQrUrl} size={86} fgColor="#000000" bgColor="#EDF4EF" />
          </div>
        )}
      </div>

      {(ticket.diagnosis || ticket.prescription || ticket.doctor_notes || extraItems.length > 0) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
          {ticket.diagnosis && (
            <div>
              <span className="rmd-muted">Diagnosis: </span>
              <span>{ticket.diagnosis}</span>
            </div>
          )}
          {ticket.prescription && (
            <div>
              <span className="rmd-muted">Prescription: </span>
              <span>{ticket.prescription}</span>
            </div>
          )}
          {ticket.doctor_notes && (
            <div>
              <span className="rmd-muted">Clinical notes: </span>
              <span>{ticket.doctor_notes}</span>
            </div>
          )}
          {extraItems.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
              <span className="rmd-muted">Add-on procedures:</span>
              {extraItems.map((it, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{it.label}</span>
                  <span className="rmd-mono">{formatPrice(it.amount)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {qrCaption && (
        <div className="rmd-muted" style={{ fontSize: 11, textAlign: 'right' }}>
          {qrCaption}
        </div>
      )}
    </div>
  );
};
