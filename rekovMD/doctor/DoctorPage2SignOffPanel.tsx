import { useEffect, useRef, useState } from 'react';
import { Check, Eraser, ExternalLink, FileCheck2, PenTool, Sparkles } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { buildReceiptUrl } from '@/components/DigitalTicketCard';
import { Spinner } from '@/components/Spinner';
import {
  completeDoctorPage2,
  fetchDoctorPage2,
  getDoctorReceiptPdfUrl,
} from '@/services/api';
import { useCurrency } from '@/services/currency';
import { emitToast } from '@/services/toast';
import type { Doctor, QueueTicket } from '@/types';

interface DoctorPage2SignOffPanelProps {
  doctor: Doctor;
  ticket: QueueTicket | null;
  availableTickets: QueueTicket[];
  onSelectTicket: (ticketId: string) => void;
  onCompleted?: (ticket: QueueTicket) => void;
  onBackToQueue: () => void;
}

/**
 * Interactive Clinical Page 2 Sign-Off workspace (`#/doctor-desk/page2`):
 * Doctors add Diagnosis, Rx, Notes, Follow-up, and draw or stamp their Digital Signature,
 * with a live pixel-matched MediVERSE Page 2 receipt sheet preview.
 */
export function DoctorPage2SignOffPanel({
  doctor,
  ticket,
  availableTickets,
  onSelectTicket,
  onCompleted,
  onBackToQueue,
}: DoctorPage2SignOffPanelProps) {
  const { formatPrice } = useCurrency();
  const [diagnosis, setDiagnosis] = useState('');
  const [prescription, setPrescription] = useState('');
  const [doctorNotes, setDoctorNotes] = useState('');
  const [followUpAdvice, setFollowUpAdvice] = useState('');
  const [signatureData, setSignatureData] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [loadingPage2, setLoadingPage2] = useState(false);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);

  const buildSvgSignature = (docName: string) => {
    const clean = (docName || 'Attending Doctor').replace(/[<>&"']/g, '').slice(0, 36);
    const stamp = new Date().toLocaleDateString();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="84" viewBox="0 0 280 84"><path d="M18 52 C42 20, 58 64, 82 34 C96 18, 108 58, 134 38 C154 24, 174 52, 208 32 C226 22, 244 46, 260 36" fill="none" stroke="#0f172a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><line x1="16" y1="60" x2="264" y2="60" stroke="#D91636" stroke-width="1" stroke-dasharray="3 2"/><text x="18" y="73" font-family="Arial, sans-serif" font-size="9.5" font-weight="700" fill="#0f172a">DIGITALLY SIGNED: ${clean} (${stamp})</text></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  };

  useEffect(() => {
    if (!ticket?.ticket_id) return;
    setSavedBanner(null);
    setErrorBanner(null);
    setLoadingPage2(true);
    fetchDoctorPage2(ticket.ticket_id)
      .then((res) => {
        const p2 = res?.page2 || {};
        setDiagnosis(p2.diagnosis || ticket.diagnosis || '');
        setPrescription(p2.prescription || ticket.prescription || '');
        setDoctorNotes(p2.doctor_notes || ticket.doctor_notes || '');
        setFollowUpAdvice(p2.follow_up_advice || ticket.follow_up_advice || '');
        setSignatureData(p2.digital_signature || ticket.digital_signature || buildSvgSignature(doctor.name));
      })
      .catch(() => {
        setDiagnosis(ticket.diagnosis || '');
        setPrescription(ticket.prescription || '');
        setDoctorNotes(ticket.doctor_notes || '');
        setFollowUpAdvice(ticket.follow_up_advice || '');
        setSignatureData(ticket.digital_signature || buildSvgSignature(doctor.name));
      })
      .finally(() => setLoadingPage2(false));
  }, [ticket?.ticket_id, doctor.name]);

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    setSignatureData('');
  };

  const applyCanvasSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setSignatureData(canvas.toDataURL('image/png'));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo((e.clientX - rect.left) * scaleX, (e.clientY - rect.top) * scaleY);
    isDrawingRef.current = true;
    canvas.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.lineTo((e.clientX - rect.left) * scaleX, (e.clientY - rect.top) * scaleY);
    ctx.stroke();
  };

  const handlePointerUp = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    applyCanvasSignature();
  };

  const handleSaveCompletePage2 = async () => {
    if (!ticket) return;
    setSaving(true);
    setErrorBanner(null);
    setSavedBanner(null);
    try {
      const finalSig = signatureData || buildSvgSignature(doctor.name);
      const res = await completeDoctorPage2({
        ticket_id: ticket.ticket_id,
        diagnosis,
        prescription,
        doctor_notes: doctorNotes,
        follow_up_advice: followUpAdvice,
        digital_signature: finalSig,
        doctor_id: doctor.id,
        doctor_name: doctor.name,
        mark_status: 'COMPLETED',
      });
      setSignatureData(finalSig);
      setSavedBanner(`Page 2 signed & synced for ${ticket.token_number} (${res.ticket.patient_name}). Scanning QR now shows Page 1 + Page 2.`);
      emitToast(`Page 2 digitally signed for ${ticket.token_number}`, 'ok');
      onCompleted?.(res.ticket);
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to save Page 2 clinical sign-off');
    } finally {
      setSaving(false);
    }
  };

  const qrTargetUrl = ticket
    ? `${buildReceiptUrl(ticket)}&page=2`
    : '';

  if (!ticket) {
    return (
      <section className="rmd-card" data-testid="doctor-page2-signoff-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <span className="xtreme-section-label">◈ Clinical Sign-Off · Page 2</span>
            <h2 className="rmd-page-heading" style={{ marginTop: 4 }}>No Patient Selected</h2>
          </div>
          <button type="button" className="rmd-btn" onClick={onBackToQueue}>Back to Queue</button>
        </div>
        <p className="rmd-muted" style={{ marginTop: 10 }}>
          Select a patient from Queue Workspace or pick one below to add diagnosis, notes &amp; digital signature.
        </p>
        {availableTickets.length > 0 && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            {availableTickets.slice(0, 8).map((t) => (
              <button
                key={t.ticket_id}
                type="button"
                className="rmd-pill-tab"
                onClick={() => onSelectTicket(t.ticket_id)}
              >
                <span>{t.token_number}</span>
                <span>· {t.patient_name}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      className="rmd-card"
      data-testid="doctor-page2-signoff-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      {/* Top Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <span className="xtreme-section-label">◈ Route #/doctor-desk/page2 · Post-Consult</span>
          <h2 className="rmd-page-heading" style={{ marginTop: 4 }}>
            Clinical Sign-Off &amp; Digital Signature · {ticket.token_number}
          </h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            className="rmd-select"
            style={{ width: 220 }}
            value={ticket.ticket_id}
            onChange={(e) => onSelectTicket(e.target.value)}
            aria-label="Select patient ticket for Page 2"
          >
            {availableTickets.map((t) => (
              <option key={t.ticket_id} value={t.ticket_id}>
                {t.token_number} · {t.patient_name} ({t.status})
              </option>
            ))}
          </select>
          <a
            href={qrTargetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="rmd-btn rmd-btn-sm"
            style={{ textDecoration: 'none' }}
          >
            <ExternalLink size={13} />
            <span>Open Scanned Page 2</span>
          </a>
          <button type="button" className="rmd-btn rmd-btn-sm" onClick={onBackToQueue}>
            Back to Queue
          </button>
        </div>
      </div>

      {errorBanner && <div className="rmd-banner rmd-banner-err">[ERR] {errorBanner}</div>}
      {savedBanner && <div className="rmd-banner rmd-banner-ok">{savedBanner}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1.05fr) minmax(320px, 0.95fr)', gap: 18, alignItems: 'start' }}>
        {/* Left Editor Column */}
        <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong className="rmd-section-heading">Doctor Clinical Form</strong>
            {loadingPage2 && <Spinner size="xs" label="Loading clinical record" />}
          </div>

          <label>
            <span className="rmd-label">Clinical Diagnosis</span>
            <textarea
              rows={2}
              className="rmd-textarea"
              value={diagnosis}
              onChange={(e) => setDiagnosis(e.target.value)}
              placeholder="e.g. Viral Upper Respiratory Tract Infection — Stable vitals"
            />
          </label>

          <label>
            <span className="rmd-label">Prescription (Rx &amp; Dosage)</span>
            <textarea
              rows={3}
              className="rmd-textarea"
              value={prescription}
              onChange={(e) => setPrescription(e.target.value)}
              placeholder="1. Tab. Paracetamol 500mg SOS after meals"
            />
          </label>

          <label>
            <span className="rmd-label">Doctor Clinical Notes</span>
            <textarea
              rows={3}
              className="rmd-textarea"
              value={doctorNotes}
              onChange={(e) => setDoctorNotes(e.target.value)}
              placeholder="Patient examined in OPD; clinical instructions & vitals noted."
            />
          </label>

          <label>
            <span className="rmd-label">Follow-up Advice</span>
            <input
              type="text"
              className="rmd-input"
              value={followUpAdvice}
              onChange={(e) => setFollowUpAdvice(e.target.value)}
              placeholder="Review in 5 days or sooner if fever persists."
            />
          </label>

          {/* Interactive HTML5 Digital Signature Pad */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span className="rmd-label" style={{ marginBottom: 0 }}>
                <PenTool size={12} style={{ display: 'inline', marginRight: 5 }} />
                Digital Signature Pad (Draw or Stamp)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="rmd-btn rmd-btn-sm"
                  onClick={() => setSignatureData(buildSvgSignature(doctor.name))}
                >
                  <Sparkles size={12} />
                  <span>Auto Stamp</span>
                </button>
                <button type="button" className="rmd-btn rmd-btn-sm" onClick={clearCanvas}>
                  <Eraser size={12} />
                  <span>Clear</span>
                </button>
              </div>
            </div>

            <div style={{ background: '#FFFFFF', borderRadius: 4, border: '1px solid var(--md-outline-strong)', overflow: 'hidden' }}>
              <canvas
                ref={canvasRef}
                data-testid="doctor-signature-canvas"
                width={420}
                height={110}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
                style={{ width: '100%', height: 110, display: 'block', cursor: 'crosshair', touchAction: 'none' }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
            <button
              type="button"
              data-testid="doctor-complete-sign-btn"
              disabled={saving}
              onClick={handleSaveCompletePage2}
              className="rmd-btn rmd-btn-primary"
              style={{ flex: 1 }}
            >
              {saving ? <Spinner size="xs" /> : <FileCheck2 size={14} />}
              <span>{saving ? 'Saving Page 2 & Signing...' : 'Complete Consult & Sign Page 2'}</span>
            </button>
            <button
              type="button"
              className="rmd-btn"
              onClick={() => window.open(getDoctorReceiptPdfUrl(ticket.ticket_id, true), '_blank')}
            >
              Download PDF
            </button>
          </div>
        </div>

        {/* Right Live Column: EXACT MediVERSE White + Crimson Matching Page 2 Receipt Sheet */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="rmd-muted rmd-mono" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Live QR Scanned Output · Page 2 Preview (Identical to Patient View)
          </div>

          <div
            data-testid="doctor-page2-exact-sheet"
            style={{
              background: '#ffffff',
              color: '#000000',
              borderRadius: 6,
              overflow: 'hidden',
              border: '1px solid rgba(255,255,255,0.22)',
              boxShadow: '0 18px 46px rgba(0,0,0,0.85)',
            }}
          >
            {/* Matching Crimson Banner Header */}
            <div style={{ background: '#D91636', padding: '20px 22px 16px', textAlign: 'center' }}>
              <div
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  background: 'rgba(255,255,255,0.22)',
                  margin: '0 auto 8px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#fff',
                }}
              >
                <Check size={20} strokeWidth={2.5} />
              </div>
              <div style={{ fontFamily: 'var(--md-font-display)', fontSize: 28, color: '#fff', letterSpacing: '0.06em', lineHeight: 1 }}>
                CLINICAL NOTES &amp; DIGITAL SIGN · PAGE 2
              </div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.88)', marginTop: 4 }}>
                MediVERSE Verified Consultation Record
              </div>
            </div>

            {/* Zig-zag paper tear matching DigitalTicketCard */}
            <div
              style={{
                width: '100%',
                height: 7,
                background: '#D91636',
                clipPath:
                  'polygon(0 0, 5% 100%, 10% 0, 15% 100%, 20% 0, 25% 100%, 30% 0, 35% 100%, 40% 0, 45% 100%, 50% 0, 55% 100%, 60% 0, 65% 100%, 70% 0, 75% 100%, 80% 0, 85% 100%, 90% 0, 95% 100%, 100% 0)',
              }}
            />

            <div style={{ padding: '18px 22px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* Patient Header Strip */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #f0f0f0', paddingBottom: 10 }}>
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#777', letterSpacing: '0.14em', textTransform: 'uppercase' }}>
                    TOKEN · PATIENT
                  </div>
                  <div style={{ fontFamily: 'var(--md-font-display)', fontSize: 30, lineHeight: 1.05, color: '#000' }}>
                    {ticket.token_number} — {ticket.patient_name}
                  </div>
                  <div style={{ fontSize: 12, color: '#555' }}>
                    {ticket.department_name} · {doctor.name} · {ticket.room_number} · {formatPrice(ticket.total_fee || 0)}
                  </div>
                </div>
                {qrTargetUrl && (
                  <div style={{ padding: 6, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 4 }}>
                    <QRCodeSVG value={qrTargetUrl} size={64} bgColor="#ffffff" fgColor="#000000" />
                  </div>
                )}
              </div>

              <div style={{ padding: '10px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 6 }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: '#D91636', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                  DIAGNOSIS
                </div>
                <div style={{ fontSize: 13, marginTop: 3, whiteSpace: 'pre-wrap' }}>
                  {diagnosis || 'OPD evaluation completed'}
                </div>
              </div>

              <div style={{ padding: '10px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 6 }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: '#D91636', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                  PRESCRIPTION (Rx)
                </div>
                <div style={{ fontSize: 13, marginTop: 3, whiteSpace: 'pre-wrap' }}>
                  {prescription || 'As advised during consultation'}
                </div>
              </div>

              <div style={{ padding: '10px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 6 }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: '#D91636', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                  DOCTOR CLINICAL NOTES &amp; ADVICE
                </div>
                <div style={{ fontSize: 13, marginTop: 3, whiteSpace: 'pre-wrap' }}>
                  {doctorNotes || 'Consultation completed cleanly.'}
                  {followUpAdvice ? `\nFollow-up: ${followUpAdvice}` : ''}
                </div>
              </div>

              {/* Digital Signature Box */}
              <div
                style={{
                  borderTop: '1.5px dashed #cbd5e1',
                  paddingTop: 12,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-end',
                  gap: 12,
                }}
              >
                <div style={{ fontSize: 11, color: '#475569' }}>
                  <div style={{ fontWeight: 700, color: '#065f46' }}>VERIFIED PHYSICIAN SIGN-OFF</div>
                  <div>{doctor.name}</div>
                  <div>rekovMD · Official Clinical Page 2</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  {signatureData ? (
                    <img
                      src={signatureData}
                      alt="Doctor Digital Signature"
                      style={{ height: 54, maxWidth: 210, objectFit: 'contain', display: 'block', marginLeft: 'auto' }}
                    />
                  ) : (
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Sign in pad to preview</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
