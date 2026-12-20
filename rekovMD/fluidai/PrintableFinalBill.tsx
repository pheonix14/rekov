import { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { getPublicOrigin } from '@/services/api';
import { useCurrency } from '@/services/currency';
import { FLUID_PRINT_BILL_EVENT } from './fluidAiStore';

/**
 * Renders an official crisp single-page Hospital Final Bill & Receipt both in a live
 * Print Preview dialog and inside `@media print` (`#rmd-printable-final-bill`), replacing
 * full-webpage screenshot printouts.
 */
export function PrintableFinalBill() {
  const { formatPrice } = useCurrency();
  const [billTicket, setBillTicket] = useState<Record<string, any> | null>(null);

  useEffect(() => {
    const onOpenBill = (ev: Event) => {
      const detail = (ev as CustomEvent<Record<string, any>>)?.detail;
      if (detail) setBillTicket(detail);
    };
    window.addEventListener(FLUID_PRINT_BILL_EVENT, onOpenBill);
    return () => window.removeEventListener(FLUID_PRINT_BILL_EVENT, onOpenBill);
  }, []);

  if (!billTicket) return null;

  const ticketId = String(billTicket.ticket_id || billTicket.managed_id || 'REC-001');
  const tokenNo = String(billTicket.token_number || ticketId);
  const patientName = String(billTicket.patient_name || 'Walk-in Patient');
  const patientPhone = String(billTicket.patient_phone || 'Not provided');
  const ageGender = [
    billTicket.patient_age ? `${billTicket.patient_age} yrs` : '',
    billTicket.patient_gender || '',
  ]
    .filter(Boolean)
    .join(' · ') || '—';
  const doctorName = String(billTicket.doctor_name || 'Attending Duty Specialist');
  const deptName = String(billTicket.department_name || billTicket.department_id || 'General OPD');
  const roomNo = String(billTicket.room_number || 'OPD Counter');
  const statusStr = String(billTicket.status || 'CONFIRMED').toUpperCase();
  const totalFee = Number(billTicket.total_fee || 0);
  const combos: string[] = Array.isArray(billTicket.combos_selected)
    ? billTicket.combos_selected
    : [];
  const issuedDate = billTicket.created_at
    ? String(billTicket.created_at).slice(0, 19).replace('T', ' ')
    : new Date().toLocaleString();
  const receiptUrl = `${getPublicOrigin() || 'http://localhost:3000'}/receipt/?id=${encodeURIComponent(ticketId)}`;

  return (
    <div
      className="rmd-modal-backdrop is-printing-bill"
      data-testid="final-bill-print-overlay"
      onClick={() => setBillTicket(null)}
      style={{ zIndex: 92 }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="rmd-final-bill-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Official Final Hospital Bill"
      >
        <div className="rmd-final-bill-toolbar rmd-no-print">
          <span className="rmd-mono" style={{ fontSize: 12, fontWeight: 600 }}>
            Final Bill Preview · {tokenNo}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid="trigger-window-print-btn"
              onClick={() => window.print()}
              className="rmd-btn rmd-btn-sm rmd-btn-primary"
            >
              <Printer size={14} />
              <span>Print Final Bill (A4)</span>
            </button>
            <button
              type="button"
              aria-label="Close bill preview"
              onClick={() => setBillTicket(null)}
              className="rmd-icon-btn"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Dedicated Print Target */}
        <article id="rmd-printable-final-bill" className="rmd-bill-sheet" data-testid="printable-final-bill-sheet">
          <header className="rmd-bill-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <img src="./panda-favicon.png" alt="rekovMD" style={{ width: 42, height: 42, borderRadius: 10 }} />
              <div>
                <div className="rmd-bill-org">rekovMD · MEDIVERSE CLINICAL HOSPITAL</div>
                <div className="rmd-bill-sub">Official Outpatient Registration &amp; Final Bill Receipt</div>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="rmd-bill-token">{tokenNo}</div>
              <div className="rmd-bill-meta">Invoice ID: {ticketId}</div>
            </div>
          </header>

          <hr className="rmd-bill-rule" />

          <section className="rmd-bill-grid">
            <div className="rmd-bill-block">
              <div className="rmd-bill-label">Patient Details</div>
              <div><strong>Name:</strong> {patientName}</div>
              <div><strong>Age / Gender:</strong> {ageGender}</div>
              <div><strong>Mobile:</strong> {patientPhone}</div>
            </div>

            <div className="rmd-bill-block">
              <div className="rmd-bill-label">Clinical Assignment</div>
              <div><strong>Department:</strong> {deptName}</div>
              <div><strong>Doctor:</strong> {doctorName}</div>
              <div><strong>Room / Status:</strong> {roomNo} · {statusStr}</div>
            </div>

            <div className="rmd-bill-block" style={{ alignItems: 'flex-end', textAlign: 'right' }}>
              <div className="rmd-bill-label">Verification QR</div>
              <div style={{ background: '#ffffff', padding: 6, borderRadius: 6, border: '1px solid #d1d5db' }}>
                <QRCodeSVG value={receiptUrl} size={76} level="M" />
              </div>
              <div className="rmd-bill-meta">{issuedDate}</div>
            </div>
          </section>

          <table className="rmd-bill-table">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Service / Line Item</th>
                <th style={{ textAlign: 'left' }}>Category</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>OPD Consultation &amp; Queue Registration ({doctorName})</td>
                <td>{deptName}</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatPrice(totalFee)}</td>
              </tr>
              {combos.map((c, idx) => (
                <tr key={idx}>
                  <td>{c}</td>
                  <td>Health Package</td>
                  <td style={{ textAlign: 'right' }}>Included</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2} style={{ textAlign: 'right', fontWeight: 700 }}>
                  TOTAL BILL AMOUNT
                </td>
                <td style={{ textAlign: 'right', fontWeight: 800, fontSize: 16 }}>
                  {formatPrice(totalFee)}
                </td>
              </tr>
            </tfoot>
          </table>

          {(billTicket.aiSummary || billTicket.extra_notes || billTicket.diagnosis) && (
            <section className="rmd-bill-notes">
              <div className="rmd-bill-label">Clinical &amp; Intake Summary</div>
              <p style={{ margin: 0, fontSize: 12, lineHeight: 1.45 }}>
                {billTicket.diagnosis ? `Diagnosis: ${billTicket.diagnosis}. ` : ''}
                {billTicket.prescription ? `Rx: ${billTicket.prescription}. ` : ''}
                {billTicket.aiSummary || billTicket.extra_notes}
              </p>
            </section>
          )}

          <footer className="rmd-bill-footer">
            <span>Generated by rekovMD Receptionist Control Desk</span>
            <span>Authorized Signatory _______________________</span>
          </footer>
        </article>
      </div>
    </div>
  );
}
