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
  currentPatient,
  waitingQueue = [],
  onTicketUpdated,
}: DoctorReceiptScannerPanelProps) {
  const [cameraOpen, setCameraOpen] = useState(false);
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

  const quickCandidates: QueueTicket[] = useMemo(() => {
    const list: QueueTicket[] = [];
    if (currentPatient) list.push(currentPatient);
    for (const q of waitingQueue.slice(0, 4)) {
      if (!list.some((x) => x.ticket_id === q.ticket_id)) list.push(q);
    }
    return list;
  }, [currentPatient, waitingQueue]);

  return (
    <section
      id="doctor-receipt-scanner-panel"
      style={{
        marginTop: 22,
        padding: 20,
        borderRadius: 16,
        background: 'var(--bg-card)',
        border: '1px solid var(--border-color)',
      }}
    >
      {/* Header Row */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 16,
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 8,
                background: 'rgba(16, 185, 129, 0.14)',
                color: '#10b981',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M3 7V5a2 2 0 0 1 2-2h2" />
                <path d="M17 3h2a2 2 0 0 1 2 2v2" />
                <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
                <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
                <rect x="7" y="7" width="10" height="10" rx="1" />
              </svg>
            </span>
            <h2
              style={{
                fontFamily: "'Bebas Neue'",
                fontSize: 24,
                letterSpacing: '.06em',
                margin: 0,
              }}
            >
              SCAN PATIENT RECEIPT QR &amp; REAL-TIME UPGRADE
            </h2>
          </div>
          <p style={{ margin: '4px 0 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
            Scan a patient receipt QR to verify their doctor visit immediately, then edit diagnosis, Rx, and charges in real time.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setCameraOpen((v) => !v)}
            style={{
              padding: '9px 14px',
              borderRadius: 8,
              border: cameraOpen ? '1px solid #ef4444' : '1px solid rgba(16, 185, 129, 0.5)',
              background: cameraOpen ? 'rgba(239, 68, 68, 0.14)' : 'rgba(16, 185, 129, 0.15)',
              color: cameraOpen ? '#f87171' : '#34d399',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {cameraOpen ? 'CLOSE CAMERA SCANNER' : 'OPEN CAMERA QR SCANNER'}
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={scanning}
            style={{
              padding: '9px 14px',
              borderRadius: 8,
              border: '1px solid var(--border-color)',
              background: 'rgba(255,255,255,0.05)',
              color: 'var(--text-primary)',
              fontSize: 12,
              fontWeight: 700,
              cursor: scanning ? 'wait' : 'pointer',
            }}
          >
            UPLOAD QR IMAGE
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

      {/* Scanner Bar + Quick Verify Pills */}
      <div
        style={{
          display: 'flex',
          gap: 10,
          flexWrap: 'wrap',
          alignItems: 'center',
          marginBottom: 12,
        }}
      >
        <input
          id="doctor-receipt-qr-input"
          type="text"
          value={qrInput}
          onChange={(e) => setQrInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleScanPayload(qrInput);
          }}
          placeholder="Paste scanned Receipt QR URL, Ticket ID (tck-...), Token (GEN-105), or REG#"
          style={{
            flex: '1 1 320px',
            padding: '10px 12px',
            borderRadius: 8,
            border: '1px solid var(--border-color)',
            background: 'var(--bg-main)',
            color: 'var(--text-primary)',
            fontSize: 13,
          }}
        />
        <button
          type="button"
          disabled={scanning}
          onClick={() => handleScanPayload(qrInput)}
          style={{
            padding: '10px 18px',
            borderRadius: 8,
            border: 'none',
            background: '#10b981',
            color: '#032318',
            fontWeight: 800,
            fontSize: 12,
            letterSpacing: '.05em',
            cursor: scanning ? 'wait' : 'pointer',
          }}
        >
          {scanning ? 'VERIFYING...' : 'SCAN & VERIFY VISIT'}
        </button>
      </div>

      {quickCandidates.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 700 }}>
            ACTIVE QUEUE VERIFY:
          </span>
          {quickCandidates.map((t) => (
            <button
              key={t.ticket_id}
              type="button"
              disabled={scanning}
              onClick={() => {
                setQrInput(t.ticket_id);
                handleScanPayload(t.ticket_id);
              }}
              style={{
                padding: '5px 10px',
                borderRadius: 999,
                border:
                  scannedTicket?.ticket_id === t.ticket_id
                    ? '1px solid #10b981'
                    : '1px solid var(--border-color)',
                background:
                  scannedTicket?.ticket_id === t.ticket_id
                    ? 'rgba(16, 185, 129, 0.16)'
                    : 'rgba(255,255,255,0.03)',
                color: 'var(--text-primary)',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t.token_number} — {t.patient_name}
              {t.visit_verified ? ' [VERIFIED]' : ''}
            </button>
          ))}
        </div>
      )}

      {/* Webcam QR Scanner Box */}
      {cameraOpen && (
        <div
          style={{
            maxWidth: 360,
            marginBottom: 16,
            borderRadius: 12,
            overflow: 'hidden',
            border: '2px solid #10b981',
            background: '#000',
          }}
        >
          <QrScannerBox onScan={handleCameraDetect} />
          <div style={{ padding: 8, fontSize: 11, color: '#a7f3d0', textAlign: 'center' }}>
            Hold the patient receipt QR code in front of the camera to verify visit automatically.
          </div>
        </div>
      )}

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
  );
}
