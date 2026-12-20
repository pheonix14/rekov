import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { QrCode, Upload, X } from 'lucide-react';
import { QrScannerBox } from '@/components/QrScannerBox';
import { Spinner } from '@/components/Spinner';
import { DigitalTicketCard, buildReceiptUrl } from '@/components/DigitalTicketCard';
import {
  getDoctorReceiptPdfUrl,
  scanDoctorReceipt,
  scanDoctorReceiptImage,
  upgradeDoctorReceipt,
} from '@/services/api';
import { useCurrency } from '@/services/currency';
import type { Doctor, QueueTicket } from '@/types';

interface ExtraFeeRow {
  label: string;
  amount: string;
}

interface DoctorReceiptScannerPanelProps {
  doctor: Doctor;
  isOpen?: boolean;
  disabled?: boolean;
  onClose?: () => void;
  currentPatient?: QueueTicket | null;
  waitingQueue?: QueueTicket[];
  onTicketUpdated?: (ticket: QueueTicket) => void;
}

const QUICK_FEE_PRESETS: Array<{ label: string; amount: string }> = [
  { label: 'ECG Test', amount: '250' },
  { label: 'CBC Blood Panel', amount: '350' },
  { label: 'Nebulization', amount: '150' },
  { label: 'Follow-Up Injection / Dressing', amount: '200' },
];

export function DoctorReceiptScannerPanel({
  doctor,
  isOpen = false,
  disabled = false,
  onClose,
  currentPatient,
  waitingQueue = [],
  onTicketUpdated,
}: DoctorReceiptScannerPanelProps) {
  const { formatPrice } = useCurrency();
  const [cameraOpen, setCameraOpen] = useState(true);
  const [qrInput, setQrInput] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  const [scannedTicket, setScannedTicket] = useState<QueueTicket | null>(null);
  const [diagnosis, setDiagnosis] = useState('');
  const [prescription, setPrescription] = useState('');
  const [doctorNotes, setDoctorNotes] = useState('');
  const [baseFeeInput, setBaseFeeInput] = useState('0');
  const [extraItems, setExtraItems] = useState<ExtraFeeRow[]>([]);
  const [markStatus, setMarkStatus] = useState<QueueTicket['status']>('IN_CONSULTATION');
  const [sendWhatsApp, setSendWhatsApp] = useState<boolean>(false);

  const [savingUpgrade, setSavingUpgrade] = useState(false);
  const [upgradeMessage, setUpgradeMessage] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastScanRef = useRef<{ val: string; ts: number }>({ val: '', ts: 0 });

  const hydrateEditorFromTicket = (t: QueueTicket) => {
    setScannedTicket(t);
    setDiagnosis(t.diagnosis || '');
    setPrescription(t.prescription || '');
    setDoctorNotes(t.doctor_notes || '');
    const existingExtras = Array.isArray(t.extra_items)
      ? t.extra_items.map((item) => ({
          label: String(item.label || ''),
          amount: String(Number(item.amount || 0)),
        }))
      : [];
    setExtraItems(existingExtras);
    const extraSum = existingExtras.reduce((acc, r) => acc + (parseFloat(r.amount) || 0), 0);
    const resolvedBase =
      t.base_fee != null
        ? Number(t.base_fee)
        : Math.max(0, Number(t.total_fee || 0) - extraSum);
    setBaseFeeInput(String(resolvedBase));
    setMarkStatus(t.status === 'COMPLETED' ? 'COMPLETED' : 'IN_CONSULTATION');
  };

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    setCameraOpen(true);
    setScanError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current?.();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen]);

  useEffect(() => {
    if (!scannedTicket) return;
    const match =
      currentPatient?.ticket_id === scannedTicket.ticket_id
        ? currentPatient
        : waitingQueue.find((w) => w.ticket_id === scannedTicket.ticket_id);
    if (match && match.status !== scannedTicket.status) {
      setScannedTicket((prev) => (prev ? { ...prev, status: match.status } : prev));
    }
  }, [currentPatient, waitingQueue, scannedTicket]);

  const handleScanPayload = async (rawPayload: string) => {
    const trimmed = rawPayload.trim();
    if (!trimmed) {
      setScanError('Enter or scan a Receipt QR URL, Ticket ID, or Token Number.');
      return;
    }
    setScanning(true);
    setScanError(null);
    setUpgradeMessage(null);
    setUpgradeError(null);
    try {
      const res = await scanDoctorReceipt(trimmed, {
        doctor_id: doctor.id,
        doctor_name: doctor.name,
      });
      hydrateEditorFromTicket(res.ticket);
      setScanNotice(res.message);
      setCameraOpen(false);
      onTicketUpdated?.(res.ticket);
    } catch (err: any) {
      setScanError(err?.message || 'Unable to verify scanned receipt QR');
    } finally {
      setScanning(false);
    }
  };

  const handleCameraDetect = (detectedCodes: any) => {
    if (scanning || !Array.isArray(detectedCodes) || detectedCodes.length === 0) return;
    const rawValue = String(detectedCodes[0]?.rawValue || '').trim();
    if (!rawValue) return;
    const now = Date.now();
    if (lastScanRef.current.val === rawValue && now - lastScanRef.current.ts < 3500) {
      return;
    }
    lastScanRef.current = { val: rawValue, ts: now };
    setQrInput(rawValue);
    handleScanPayload(rawValue);
  };

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setScanning(true);
    setScanError(null);
    setUpgradeMessage(null);
    setUpgradeError(null);
    try {
      const res = await scanDoctorReceiptImage(file, {
        doctor_id: doctor.id,
        doctor_name: doctor.name,
      });
      hydrateEditorFromTicket(res.ticket);
      setQrInput(res.ticket.ticket_id);
      setScanNotice(res.message);
      onTicketUpdated?.(res.ticket);
    } catch (err: any) {
      setScanError(err?.message || 'Could not detect a valid Receipt QR in uploaded image');
    } finally {
      setScanning(false);
    }
  };

  const parsedBaseFee = Math.max(0, Number.isFinite(parseFloat(baseFeeInput)) ? parseFloat(baseFeeInput) : 0);

  const normalizedExtraItems = useMemo(
    () =>
      extraItems
        .map((row) => ({
          label: row.label.trim(),
          amount: Math.round((parseFloat(row.amount) || 0) * 100) / 100,
        }))
        .filter((row) => row.label.length > 0 || row.amount !== 0),
    [extraItems],
  );

  const computedTotalFee = useMemo(() => {
    const extraTotal = normalizedExtraItems.reduce((acc, row) => acc + row.amount, 0);
    return Math.round((parsedBaseFee + extraTotal) * 100) / 100;
  }, [parsedBaseFee, normalizedExtraItems]);

  const previewTicket: QueueTicket | null = useMemo(() => {
    if (!scannedTicket) return null;
    const nextVersion = Math.max(2, (scannedTicket.receipt_version || 1) + 1);
    const hasEdits =
      diagnosis.trim() !== (scannedTicket.diagnosis || '').trim() ||
      prescription.trim() !== (scannedTicket.prescription || '').trim() ||
      doctorNotes.trim() !== (scannedTicket.doctor_notes || '').trim() ||
      computedTotalFee !== Number(scannedTicket.total_fee || 0) ||
      normalizedExtraItems.length > 0;

    return {
      ...scannedTicket,
      visit_verified: true,
      verified_by: scannedTicket.verified_by || doctor.name,
      receipt_version: hasEdits ? nextVersion : scannedTicket.receipt_version || 1,
      diagnosis: diagnosis.trim() || undefined,
      prescription: prescription.trim() || undefined,
      doctor_notes: doctorNotes.trim() || undefined,
      base_fee: parsedBaseFee,
      extra_items: normalizedExtraItems,
      total_fee: computedTotalFee,
      status: (markStatus || scannedTicket.status) as QueueTicket['status'],
    };
  }, [
    scannedTicket,
    doctor.name,
    diagnosis,
    prescription,
    doctorNotes,
    parsedBaseFee,
    normalizedExtraItems,
    computedTotalFee,
    markStatus,
  ]);

  const handleSaveUpgradedReceipt = async (triggerWhatsApp = false) => {
    if (!scannedTicket) return;
    setSavingUpgrade(true);
    setUpgradeError(null);
    setUpgradeMessage(null);
    try {
      const res = await upgradeDoctorReceipt({
        ticket_id: scannedTicket.ticket_id,
        diagnosis,
        prescription,
        doctor_notes: doctorNotes,
        base_fee: parsedBaseFee,
        extra_items: normalizedExtraItems,
        doctor_id: doctor.id,
        doctor_name: doctor.name,
        mark_status: markStatus,
        send_whatsapp: triggerWhatsApp || sendWhatsApp,
      });
      hydrateEditorFromTicket(res.ticket);
      setUpgradeMessage(res.message);
      onTicketUpdated?.(res.ticket);
    } catch (err: any) {
      setUpgradeError(err?.message || 'Failed to generate upgraded receipt');
    } finally {
      setSavingUpgrade(false);
    }
  };

  if (!isOpen || disabled) {
    return null;
  }

  return (
    <div data-testid="doctor-qr-popup-overlay" onClick={() => onClose?.()} className="rmd-modal-backdrop">
      {!scannedTicket ? (
        <div
          data-testid="doctor-qr-transparent-square"
          onClick={(e) => e.stopPropagation()}
          className="rmd-modal-card"
          style={{ maxWidth: 420 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <QrCode size={18} strokeWidth={1.7} style={{ color: 'var(--md-on-primary-container)' }} />
              <h2 className="rmd-section-heading">Receipt QR Scanner</h2>
            </div>
            <button type="button" aria-label="Close QR Scanner" onClick={() => onClose?.()} className="rmd-icon-btn">
              <X size={16} strokeWidth={1.7} />
            </button>
          </div>

          <div
            style={{
              position: 'relative',
              width: '100%',
              aspectRatio: '1 / 1',
              borderRadius: 12,
              overflow: 'hidden',
              background: 'var(--md-bg-canvas)',
              border: '1px solid var(--md-primary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {cameraOpen && (
              <div style={{ width: '100%', height: '100%' }}>
                <QrScannerBox onScan={handleCameraDetect} />
              </div>
            )}

            <div style={{ position: 'absolute', inset: 18, pointerEvents: 'none' }}>
              <span style={{ position: 'absolute', top: 0, left: 0, width: 22, height: 22, borderTop: '2px solid var(--md-on-primary-container)', borderLeft: '2px solid var(--md-on-primary-container)', borderTopLeftRadius: 4 }} />
              <span style={{ position: 'absolute', top: 0, right: 0, width: 22, height: 22, borderTop: '2px solid var(--md-on-primary-container)', borderRight: '2px solid var(--md-on-primary-container)', borderTopRightRadius: 4 }} />
              <span style={{ position: 'absolute', bottom: 0, left: 0, width: 22, height: 22, borderBottom: '2px solid var(--md-on-primary-container)', borderLeft: '2px solid var(--md-on-primary-container)', borderBottomLeftRadius: 4 }} />
              <span style={{ position: 'absolute', bottom: 0, right: 0, width: 22, height: 22, borderBottom: '2px solid var(--md-on-primary-container)', borderRight: '2px solid var(--md-on-primary-container)', borderBottomRightRadius: 4 }} />
            </div>

            <div className="rmd-badge rmd-badge-green" style={{ position: 'absolute', bottom: 10 }}>
              {scanning && <Spinner size="xs" />}
              <span>{scanning ? 'Verifying QR...' : 'Align patient receipt QR'}</span>
            </div>
          </div>

          {scanError && <div className="rmd-banner rmd-banner-err">[ERR] {scanError}</div>}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              id="doctor-receipt-qr-input"
              type="text"
              className="rmd-input"
              value={qrInput}
              onChange={(e) => setQrInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleScanPayload(qrInput);
              }}
              placeholder="Or type Ticket ID / Token (e.g. GEN-101)"
            />
            <button
              type="button"
              disabled={scanning}
              onClick={() => handleScanPayload(qrInput)}
              className="rmd-btn rmd-btn-primary"
            >
              {scanning && <Spinner size="xs" />}
              <span>{scanning ? 'Verifying...' : 'Verify'}</span>
            </button>
            <button
              type="button"
              disabled={scanning}
              onClick={() => fileInputRef.current?.click()}
              className="rmd-btn"
              title="Upload QR receipt image"
            >
              <Upload size={14} strokeWidth={1.7} />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              style={{ display: 'none' }}
            />
          </div>
        </div>
      ) : (
        <section
          id="doctor-receipt-scanner-panel"
          onClick={(e) => e.stopPropagation()}
          className="rmd-modal-card"
          style={{ maxWidth: 940 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="rmd-badge rmd-badge-green">Receipt Verified</span>
              <h2 className="rmd-section-heading rmd-mono">{scannedTicket.token_number}</h2>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="rmd-btn rmd-btn-sm"
                onClick={() => {
                  setScannedTicket(null);
                  setScanNotice(null);
                  setScanError(null);
                  setCameraOpen(true);
                }}
              >
                Scan another QR
              </button>
              <button type="button" className="rmd-btn rmd-btn-sm" onClick={() => onClose?.()}>
                Close
              </button>
            </div>
          </div>

          {scanError && <div className="rmd-banner rmd-banner-err">[ERR] {scanError}</div>}

          {scanNotice && (
            <div className="rmd-banner rmd-banner-ok" style={{ flexWrap: 'wrap' }}>
              <div>
                <strong>Patient visit verified: </strong>
                <span>{scanNotice}</span>
                {scannedTicket.verified_at && <span> · {scannedTicket.verified_at}</span>}
              </div>
              <a
                href={`/receipt?id=${encodeURIComponent(scannedTicket.ticket_id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="rmd-btn rmd-btn-sm"
                style={{ textDecoration: 'none' }}
              >
                Open patient receipt
              </a>
            </div>
          )}

          {previewTicket && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16, alignItems: 'start' }}>
              <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong className="rmd-section-heading">Clinical Receipt Editor</strong>
                  <span className="rmd-badge rmd-badge-green rmd-mono">Total: {formatPrice(computedTotalFee)}</span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label>
                    <span className="rmd-label">Base fee</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      className="rmd-input rmd-mono"
                      value={baseFeeInput}
                      onChange={(e) => setBaseFeeInput(e.target.value)}
                    />
                  </label>

                  <label>
                    <span className="rmd-label">Visit status</span>
                    <select
                      className="rmd-select"
                      value={markStatus}
                      onChange={(e) => setMarkStatus(e.target.value as QueueTicket['status'])}
                    >
                      <option value="IN_CONSULTATION">IN_CONSULTATION</option>
                      <option value="COMPLETED">COMPLETED</option>
                    </select>
                  </label>
                </div>

                <label>
                  <span className="rmd-label">Clinical diagnosis</span>
                  <textarea
                    rows={2}
                    className="rmd-textarea"
                    value={diagnosis}
                    onChange={(e) => setDiagnosis(e.target.value)}
                    placeholder="e.g. Acute Viral Rhinitis"
                  />
                </label>

                <label>
                  <span className="rmd-label">Prescription (Rx &amp; dosage)</span>
                  <textarea
                    rows={3}
                    className="rmd-textarea"
                    value={prescription}
                    onChange={(e) => setPrescription(e.target.value)}
                    placeholder="Tab Paracetamol 500mg SOS"
                  />
                </label>

                <label>
                  <span className="rmd-label">Follow-up advice</span>
                  <textarea
                    rows={2}
                    className="rmd-textarea"
                    value={doctorNotes}
                    onChange={(e) => setDoctorNotes(e.target.value)}
                    placeholder="Hydration and follow-up review"
                  />
                </label>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span className="rmd-label" style={{ marginBottom: 0 }}>Procedures / Lab Charges</span>
                    <button
                      type="button"
                      className="rmd-btn rmd-btn-sm"
                      onClick={() => setExtraItems((prev) => [...prev, { label: '', amount: '0' }])}
                    >
                      + Add charge
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                    {QUICK_FEE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className="rmd-btn rmd-btn-sm rmd-btn-subtle"
                        onClick={() => setExtraItems((prev) => [...prev, { ...preset }])}
                      >
                        + {preset.label} ({formatPrice(preset.amount)})
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {extraItems.map((row, idx) => (
                      <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type="text"
                          className="rmd-input"
                          value={row.label}
                          placeholder="Procedure description"
                          onChange={(e) => {
                            const val = e.target.value;
                            setExtraItems((prev) => prev.map((item, i) => (i === idx ? { ...item, label: val } : item)));
                          }}
                        />
                        <input
                          type="number"
                          step="1"
                          className="rmd-input rmd-mono"
                          style={{ width: 96 }}
                          value={row.amount}
                          onChange={(e) => {
                            const val = e.target.value;
                            setExtraItems((prev) => prev.map((item, i) => (i === idx ? { ...item, amount: val } : item)));
                          }}
                        />
                        <button
                          type="button"
                          className="rmd-btn rmd-btn-sm rmd-btn-subtle"
                          onClick={() => setExtraItems((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {scannedTicket.patient_phone && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={sendWhatsApp}
                      onChange={(e) => setSendWhatsApp(e.target.checked)}
                    />
                    <span>Send upgraded PDF to WhatsApp ({scannedTicket.patient_phone})</span>
                  </label>
                )}

                {upgradeError && <div className="rmd-banner rmd-banner-err">[ERR] {upgradeError}</div>}
                {upgradeMessage && <div className="rmd-banner rmd-banner-ok">{upgradeMessage}</div>}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    disabled={savingUpgrade}
                    onClick={() => handleSaveUpgradedReceipt(false)}
                    className="rmd-btn rmd-btn-primary"
                    style={{ flex: '1 1 200px' }}
                  >
                    {savingUpgrade && <Spinner size="xs" />}
                    <span>{savingUpgrade ? 'Generating receipt...' : 'Generate upgraded receipt'}</span>
                  </button>

                  <button
                    type="button"
                    className="rmd-btn"
                    onClick={() => window.open(getDoctorReceiptPdfUrl(scannedTicket.ticket_id, true), '_blank')}
                  >
                    Download PDF
                  </button>

                  {scannedTicket.patient_phone && (
                    <button
                      type="button"
                      disabled={savingUpgrade}
                      onClick={() => handleSaveUpgradedReceipt(true)}
                      className="rmd-btn"
                    >
                      Send WhatsApp
                    </button>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="rmd-muted" style={{ fontSize: 12, fontWeight: 500 }}>
                  Live Upgraded Receipt Preview
                </div>
                <DigitalTicketCard
                  ticket={previewTicket}
                  qrUrl={buildReceiptUrl(scannedTicket)}
                  qrCaption="Scan QR to open digital clinical receipt"
                />
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
