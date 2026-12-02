'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { QrScannerBox } from '@/components/common/QrScannerBox';
import { DigitalTicketCard, buildReceiptUrl } from '@/components/kiosk/DigitalTicketCard';
import {
  getDoctorReceiptPdfUrl,
  scanDoctorReceipt,
  scanDoctorReceiptImage,
  upgradeDoctorReceipt,
} from '@/services/api';
import { Doctor, QueueTicket } from '@/types';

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

  useEffect(() => {
    if (!isOpen) return;
    setCameraOpen(true);
    setScanError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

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

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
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
    [extraItems]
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
    <div
      data-testid="doctor-qr-popup-overlay"
      onClick={() => onClose?.()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9998,
        background: 'rgba(6, 8, 12, 0.36)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      {!scannedTicket ? (
        /* Transparent Square QR Scanner Popup */
        <div
          data-testid="doctor-qr-transparent-square"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: 'min(360px, 90vw)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div
            style={{
              position: 'relative',
              width: '100%',
              aspectRatio: '1 / 1',
              borderRadius: 18,
              overflow: 'hidden',
              background: 'rgba(255, 255, 255, 0.03)',
              border: '1.5px solid rgba(16, 185, 129, 0.55)',
              boxShadow: '0 0 0 1px rgba(255,255,255,0.08), 0 18px 50px rgba(0, 0, 0, 0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {cameraOpen && (
              <div style={{ width: '100%', height: '100%', opacity: 0.9 }}>
                <QrScannerBox onScan={handleCameraDetect} />
              </div>
            )}

            {/* Corner Viewfinder Brackets */}
            <div style={{ position: 'absolute', inset: 18, pointerEvents: 'none' }}>
              <span style={{ position: 'absolute', top: 0, left: 0, width: 26, height: 26, borderTop: '3px solid #10b981', borderLeft: '3px solid #10b981', borderTopLeftRadius: 6 }} />
              <span style={{ position: 'absolute', top: 0, right: 0, width: 26, height: 26, borderTop: '3px solid #10b981', borderRight: '3px solid #10b981', borderTopRightRadius: 6 }} />
              <span style={{ position: 'absolute', bottom: 0, left: 0, width: 26, height: 26, borderBottom: '3px solid #10b981', borderLeft: '3px solid #10b981', borderBottomLeftRadius: 6 }} />
              <span style={{ position: 'absolute', bottom: 0, right: 0, width: 26, height: 26, borderBottom: '3px solid #10b981', borderRight: '3px solid #10b981', borderBottomRightRadius: 6 }} />
            </div>

            <button
              type="button"
              aria-label="Close QR Scanner"
              onClick={() => onClose?.()}
              style={{
                position: 'absolute',
                top: 10,
                right: 10,
                zIndex: 4,
                width: 30,
                height: 30,
                borderRadius: '50%',
                border: '1px solid rgba(255,255,255,0.22)',
                background: 'rgba(0,0,0,0.45)',
                color: '#fff',
                fontSize: 14,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ✕
            </button>

            <div
              style={{
                position: 'absolute',
                bottom: 10,
                left: '50%',
                transform: 'translateX(-50%)',
                padding: '4px 12px',
                borderRadius: 999,
                background: 'rgba(0, 0, 0, 0.45)',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                color: '#a7f3d0',
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '.06em',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
              }}
            >
              {scanning ? 'VERIFYING QR...' : 'ALIGN RECEIPT QR IN SQUARE'}
            </div>
          </div>

          {scanError && (
            <div
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 8,
                background: 'rgba(239, 68, 68, 0.16)',
                border: '1px solid rgba(239, 68, 68, 0.5)',
                color: '#fca5a5',
                fontSize: 12,
                fontWeight: 600,
                textAlign: 'center',
              }}
            >
              {scanError}
            </div>
          )}

          {/* Subtle translucent Upload / Code fallback */}
          <div style={{ width: '100%', display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              id="doctor-receipt-qr-input"
              type="text"
              value={qrInput}
              onChange={(e) => setQrInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleScanPayload(qrInput);
              }}
              placeholder="Or type Ticket / Token..."
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid rgba(255,255,255,0.16)',
                background: 'rgba(15, 18, 24, 0.55)',
                color: '#fff',
                fontSize: 12,
                outline: 'none',
              }}
            />
            <button
              type="button"
              disabled={scanning}
              onClick={() => handleScanPayload(qrInput)}
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: 'none',
                background: '#10b981',
                color: '#032318',
                fontSize: 11,
                fontWeight: 800,
                cursor: scanning ? 'wait' : 'pointer',
              }}
            >
              SCAN
            </button>
            <button
              type="button"
              disabled={scanning}
              onClick={() => fileInputRef.current?.click()}
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'rgba(15, 18, 24, 0.55)',
                color: '#e5e7eb',
                fontSize: 11,
                fontWeight: 700,
                cursor: scanning ? 'wait' : 'pointer',
              }}
            >
              UPLOAD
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
          style={{
            width: 'min(920px, 94vw)',
            maxHeight: '90vh',
            overflowY: 'auto',
            padding: 20,
            borderRadius: 16,
            background: 'rgba(18, 18, 24, 0.92)',
            backdropFilter: 'blur(12px)',
            border: '1px solid rgba(16, 185, 129, 0.45)',
            boxShadow: '0 22px 60px rgba(0, 0, 0, 0.72)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 10 }}>
            <div style={{ fontFamily: "'Bebas Neue'", fontSize: 22, letterSpacing: '.06em', color: '#34d399' }}>
              RECEIPT VERIFIED — {scannedTicket.token_number}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  setScannedTicket(null);
                  setScanNotice(null);
                  setScanError(null);
                  setCameraOpen(true);
                }}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  background: 'rgba(16, 185, 129, 0.14)',
                  color: '#34d399',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                SCAN ANOTHER QR
              </button>
              <button
                type="button"
                onClick={() => onClose?.()}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.2)',
                  background: 'rgba(255,255,255,0.06)',
                  color: '#fff',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                CLOSE
              </button>
            </div>
          </div>

      {/* Status Messages */}
      {scanError && (
        <div
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 8,
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            color: '#fca5a5',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {scanError}
        </div>
      )}

      {scanNotice && scannedTicket && (
        <div
          style={{
            marginBottom: 16,
            padding: '12px 16px',
            borderRadius: 10,
            background: 'rgba(16, 185, 129, 0.13)',
            border: '1px solid rgba(16, 185, 129, 0.55)',
            color: '#a7f3d0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div>
            <div style={{ fontWeight: 800, fontSize: 13, letterSpacing: '.04em', color: '#34d399' }}>
              PATIENT VISIT VERIFIED
            </div>
            <div style={{ fontSize: 12, marginTop: 2 }}>
              {scanNotice}
              {scannedTicket.verified_at ? ` • Verified at ${scannedTicket.verified_at}` : ''}
            </div>
          </div>
          <a
            href={`/receipt?id=${encodeURIComponent(scannedTicket.ticket_id)}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              padding: '6px 12px',
              borderRadius: 6,
              background: '#065f46',
              color: '#ecfdf5',
              fontSize: 11,
              fontWeight: 700,
              textDecoration: 'none',
            }}
          >
            OPEN LIVE PATIENT RECEIPT
          </a>
        </div>
      )}

      {/* Real-Time Upgrade Workspace + Synced Preview */}
      {scannedTicket && previewTicket && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: 20,
            alignItems: 'start',
          }}
        >
          {/* Left: Real-Time Editor */}
          <div
            style={{
              padding: 16,
              borderRadius: 12,
              background: 'var(--bg-main)',
              border: '1px solid var(--border-color)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 13, letterSpacing: '.04em' }}>
                REAL-TIME CONSULTATION &amp; RECEIPT EDITOR
              </strong>
              <span
                style={{
                  fontSize: 11,
                  padding: '3px 8px',
                  borderRadius: 6,
                  background: 'rgba(16,185,129,0.16)',
                  color: '#34d399',
                  fontWeight: 700,
                }}
              >
                LIVE TOTAL: Rs {computedTotalFee.toFixed(0)}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
                BASE CONSULTATION FEE (RS)
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={baseFeeInput}
                  onChange={(e) => setBaseFeeInput(e.target.value)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-card)',
                    color: 'var(--text-primary)',
                    fontSize: 13,
                  }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
                VISIT STATUS AFTER SAVE
                <select
                  value={markStatus}
                  onChange={(e) => setMarkStatus(e.target.value as QueueTicket['status'])}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-card)',
                    color: 'var(--text-primary)',
                    fontSize: 13,
                  }}
                >
                  <option value="IN_CONSULTATION">IN CONSULTATION</option>
                  <option value="COMPLETED">COMPLETED</option>
                </select>
              </label>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
              CLINICAL DIAGNOSIS / ASSESSMENT
              <textarea
                rows={2}
                value={diagnosis}
                onChange={(e) => setDiagnosis(e.target.value)}
                placeholder="e.g., Acute Viral Rhinitis / Mild Bronchitis"
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                  resize: 'vertical',
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
              PRESCRIPTION (Rx / DOSAGE)
              <textarea
                rows={3}
                value={prescription}
                onChange={(e) => setPrescription(e.target.value)}
                placeholder="e.g., Tab Paracetamol 500mg SOS (3 days)&#10;Steam inhalation twice daily"
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                  resize: 'vertical',
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
              DOCTOR ADVICE &amp; FOLLOW-UP NOTES
              <textarea
                rows={2}
                value={doctorNotes}
                onChange={(e) => setDoctorNotes(e.target.value)}
                placeholder="Hydration, rest, review after 5 days with CBC report"
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                  resize: 'vertical',
                }}
              />
            </label>

            {/* Extra Billable Items */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)' }}>
                  PROCEDURES / LAB / PHARMACY CHARGES
                </span>
                <button
                  type="button"
                  onClick={() => setExtraItems((prev) => [...prev, { label: '', amount: '0' }])}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--border-color)',
                    background: 'rgba(255,255,255,0.06)',
                    color: 'var(--text-primary)',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  + ADD CHARGE
                </button>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                {QUICK_FEE_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setExtraItems((prev) => [...prev, { ...preset }])}
                    style={{
                      padding: '4px 8px',
                      borderRadius: 6,
                      border: '1px dashed var(--border-color)',
                      background: 'transparent',
                      color: 'var(--text-secondary)',
                      fontSize: 10,
                      cursor: 'pointer',
                    }}
                  >
                    + {preset.label} (Rs {preset.amount})
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {extraItems.map((row, idx) => (
                  <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="text"
                      value={row.label}
                      placeholder="Item description"
                      onChange={(e) => {
                        const val = e.target.value;
                        setExtraItems((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, label: val } : item))
                        );
                      }}
                      style={{
                        flex: 1,
                        padding: '7px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--border-color)',
                        background: 'var(--bg-card)',
                        color: 'var(--text-primary)',
                        fontSize: 12,
                      }}
                    />
                    <input
                      type="number"
                      step="1"
                      value={row.amount}
                      placeholder="0"
                      onChange={(e) => {
                        const val = e.target.value;
                        setExtraItems((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, amount: val } : item))
                        );
                      }}
                      style={{
                        width: 90,
                        padding: '7px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--border-color)',
                        background: 'var(--bg-card)',
                        color: 'var(--text-primary)',
                        fontSize: 12,
                      }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setExtraItems((prev) => prev.filter((_, i) => i !== idx))
                      }
                      style={{
                        padding: '7px 10px',
                        borderRadius: 6,
                        border: '1px solid rgba(239,68,68,0.4)',
                        background: 'rgba(239,68,68,0.1)',
                        color: '#f87171',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      X
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {scannedTicket.patient_phone && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={sendWhatsApp}
                  onChange={(e) => setSendWhatsApp(e.target.checked)}
                />
                <span>Also dispatch upgraded PDF receipt to WhatsApp ({scannedTicket.patient_phone})</span>
              </label>
            )}

            {upgradeError && (
              <div style={{ color: '#f87171', fontSize: 12, fontWeight: 600 }}>{upgradeError}</div>
            )}
            {upgradeMessage && (
              <div style={{ color: '#34d399', fontSize: 12, fontWeight: 700 }}>{upgradeMessage}</div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
              <button
                type="button"
                disabled={savingUpgrade}
                onClick={() => handleSaveUpgradedReceipt(false)}
                style={{
                  flex: '1 1 200px',
                  padding: '11px 16px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#ef4444',
                  color: '#fff',
                  fontWeight: 800,
                  fontSize: 12,
                  letterSpacing: '.05em',
                  cursor: savingUpgrade ? 'wait' : 'pointer',
                }}
              >
                {savingUpgrade ? 'GENERATING UPGRADED RECEIPT...' : 'GENERATE UPGRADED RECEIPT'}
              </button>

              <button
                type="button"
                onClick={() =>
                  window.open(getDoctorReceiptPdfUrl(scannedTicket.ticket_id, true), '_blank')
                }
                style={{
                  padding: '11px 14px',
                  borderRadius: 8,
                  border: '1px solid rgba(16, 185, 129, 0.5)',
                  background: 'rgba(16, 185, 129, 0.14)',
                  color: '#34d399',
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                DOWNLOAD PDF
              </button>

              {scannedTicket.patient_phone && (
                <button
                  type="button"
                  disabled={savingUpgrade}
                  onClick={() => handleSaveUpgradedReceipt(true)}
                  style={{
                    padding: '11px 14px',
                    borderRadius: 8,
                    border: '1px solid rgba(52, 199, 89, 0.45)',
                    background: 'rgba(52, 199, 89, 0.14)',
                    color: '#4ade80',
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: savingUpgrade ? 'wait' : 'pointer',
                  }}
                >
                  SEND TO WHATSAPP
                </button>
              )}
            </div>
          </div>

          {/* Right: Live Synced Thermal Receipt Preview */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '.05em' }}>
              LIVE UPGRADED RECEIPT PREVIEW (UPDATES ON EVERY KEYSTROKE)
            </div>
            <DigitalTicketCard
              ticket={previewTicket}
              qrUrl={buildReceiptUrl(scannedTicket)}
              qrCaption="SCAN QR TO OPEN UPGRADED DIGITAL RECEIPT"
            />
          </div>
        </div>
        )}
        </section>
      )}
    </div>
  );
}
