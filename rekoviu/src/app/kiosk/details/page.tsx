'use client';

import React, { useState, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { useKiosk } from '@/contexts/KioskContext';
import { AttachedDocument } from '@/types';

const DOC_TYPES = [
  { id: 'prescription', label: 'Prescription' },
  { id: 'lab_report', label: 'Lab Report' },
  { id: 'xray', label: 'X-Ray / Scan' },
  { id: 'insurance', label: 'Insurance' },
  { id: 'id_proof', label: 'ID Proof' },
  { id: 'other', label: 'Other' },
];

const AGE_PRESETS = [18, 25, 35, 45, 60, 75];
const GENDERS = ['Male', 'Female', 'Other'] as const;
const NUMPAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', '⌫'];

function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (typeof window !== 'undefined') return `${window.location.origin}/api/v1`;
  return 'http://localhost:3000/api/v1';
}

export default function KioskDetailsPage() {
  const {
    sessionId,
    patientName,
    patientAge,
    patientGender,
    attachedDocs,
    updateDetails,
    addAttachedDoc,
    removeAttachedDoc,
    setAttachedDocs,
    isDetailsComplete,
    navigateWithTransition,
  } = useKiosk();

  const [selectedDocType, setSelectedDocType] = useState<string>('prescription');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const qrUploadUrl = sessionId ? `${origin}/mobile-form/upload?session=${sessionId}` : `${origin}/mobile-form/upload`;

  // Poll session documents so any file uploaded via phone QR reflects immediately on kiosk
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    const pollDocs = async () => {
      try {
        const res = await fetch(`${getApiBase()}/sessions/${sessionId}/documents`, { cache: 'no-store' });
        if (!res.ok || !active) return;
        const data = await res.json();
        if (Array.isArray(data?.documents) && data.documents.length > 0 && active) {
          setAttachedDocs(data.documents as AttachedDocument[]);
        }
      } catch {
        // silent poll
      }
    };
    void pollDocs();
    const timer = setInterval(pollDocs, showQr ? 2000 : 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [sessionId, showQr, setAttachedDocs]);

  const handleAgeInput = (raw: string) => {
    const clean = raw.replace(/\D/g, '').slice(0, 3);
    if (!clean) {
      updateDetails({ age: null });
      return;
    }
    const parsed = parseInt(clean, 10);
    if (!Number.isNaN(parsed)) {
      updateDetails({ age: Math.min(120, Math.max(0, parsed)) });
    }
  };

  const handleNumpadKey = (k: string) => {
    if (k === 'Clear') {
      updateDetails({ age: null });
      return;
    }
    const cur = patientAge !== null ? String(patientAge) : '';
    if (k === '⌫') {
      const nextStr = cur.slice(0, -1);
      updateDetails({ age: nextStr ? parseInt(nextStr, 10) : null });
      return;
    }
    const candidate = `${cur}${k}`.slice(0, 3);
    const num = parseInt(candidate, 10);
    if (!Number.isNaN(num) && num <= 120) {
      updateDetails({ age: num });
    }
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const sid = sessionId || `kiosk-${Date.now()}`;
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('doc_type', selectedDocType);
        const res = await fetch(`${getApiBase()}/sessions/${sid}/upload`, {
          method: 'POST',
          body: fd,
        });
        if (!res.ok) {
          throw new Error(`Upload failed (${res.status})`);
        }
        const data = await res.json();
        addAttachedDoc({
          name: data.name || file.name,
          url: data.url || '',
          download_url: data.download_url,
          type: data.type || selectedDocType,
        });
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload file');
    } finally {
      setUploading(false);
    }
  };

  const handleBack = () => {
    navigateWithTransition('/kiosk/identity', {
      title: 'RETURNING TO IDENTITY...',
      subtitle: 'Keeping your entered age, gender & documents saved',
      fromStep: 'Details',
      toStep: 'Identity',
    });
  };

  const handleNext = () => {
    if (!isDetailsComplete) return;
    navigateWithTransition('/kiosk/service', {
      title: 'SAVING PATIENT DETAILS...',
      subtitle: `Saved ${patientAge} yrs · ${patientGender} (${attachedDocs.length} doc${attachedDocs.length === 1 ? '' : 's'}) · Loading services`,
      fromStep: 'Details',
      toStep: 'Service',
      recordStep: 'details',
    });
  };

  return (
    <KioskShell
      activeStep="details"
      maxWidth="min(1440px, 96vw)"
      backLabel="<- BACK"
      nextLabel="CONTINUE ->"
      nextDisabled={!isDetailsComplete}
      onBack={handleBack}
      onNext={handleNext}
    >
      <div style={{ textAlign: 'center', marginBottom: 8 }}>
        <h1
          style={{
            fontFamily: "'Bebas Neue'",
            fontSize: 28,
            color: '#ffffff',
            letterSpacing: '.06em',
            margin: 0,
            lineHeight: 1.05,
            textShadow: '0 2px 12px rgba(0,0,0,0.9)',
          }}
        >
          PATIENT AGE &amp; GENDER
        </h1>
        <p
          style={{
            fontFamily: "'Space Grotesk'",
            fontSize: 'clamp(12px, 1.15vw, 14px)',
            color: 'rgba(255, 255, 255, 0.78)',
            margin: '2px 0 0',
          }}
        >
          {patientName ? `${patientName} — ` : ''}Enter your age and gender, and optionally attach extra documents.
        </p>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))',
          gap: 18,
          maxWidth: 1240,
          margin: '0 auto',
          width: '100%',
          alignItems: 'stretch',
        }}
      >
        {/* LEFT COLUMN: AGE & GENDER */}
        <div
          style={{
            background: 'rgba(12, 13, 18, 0.94)',
            border: '1px solid rgba(255,255,255,0.16)',
            borderRadius: 18,
            padding: '16px 22px',
            backdropFilter: 'blur(16px)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          {/* AGE BLOCK */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <label
                htmlFor="patient-age-input"
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                  color: '#D91636',
                  fontWeight: 700,
                  letterSpacing: '.1em',
                  textTransform: 'uppercase',
                }}
              >
                AGE (YEARS)
              </label>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>
                1 – 120 yrs
              </span>
            </div>

            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8 }}>
              <button
                type="button"
                aria-label="Decrease age"
                onClick={() => updateDetails({ age: Math.max(1, (patientAge ?? 25) - 1) })}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: '#fff',
                  fontSize: 22,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                −
              </button>
              <input
                id="patient-age-input"
                aria-label="Age"
                type="number"
                min={1}
                max={120}
                placeholder="Enter age..."
                value={patientAge ?? ''}
                onChange={(e) => handleAgeInput(e.target.value)}
                style={{
                  flex: 1,
                  height: 44,
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.05)',
                  border: `1.5px solid ${patientAge && patientAge >= 1 ? '#D91636' : 'rgba(255,255,255,0.2)'}`,
                  color: '#fff',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 22,
                  fontWeight: 700,
                  textAlign: 'center',
                  outline: 'none',
                }}
              />
              <button
                type="button"
                aria-label="Increase age"
                onClick={() => updateDetails({ age: Math.min(120, (patientAge ?? 0) + 1) })}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: '#fff',
                  fontSize: 22,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                +
              </button>
            </div>

            {/* Quick presets + Mini Touch Keypad */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              {AGE_PRESETS.map((preset) => {
                const active = patientAge === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => updateDetails({ age: preset })}
                    style={{
                      flex: 1,
                      minWidth: 44,
                      padding: '5px 8px',
                      borderRadius: 8,
                      background: active ? '#D91636' : 'rgba(255,255,255,0.05)',
                      border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.14)'}`,
                      color: '#fff',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
              {NUMPAD_DIGITS.map((k) => {
                const isAction = k === 'Clear' || k === '⌫';
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => handleNumpadKey(k)}
                    style={{
                      height: 36,
                      borderRadius: 8,
                      background: isAction ? 'rgba(217, 22, 54, 0.14)' : 'rgba(255,255,255,0.07)',
                      border: `1px solid ${isAction ? 'rgba(217, 22, 54, 0.45)' : 'rgba(255,255,255,0.14)'}`,
                      color: isAction ? '#ff8a9e' : '#fff',
                      fontFamily: "'Space Grotesk'",
                      fontSize: k === 'Clear' ? 12 : 16,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {k}
                  </button>
                );
              })}
            </div>
          </div>

          {/* GENDER BLOCK */}
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 10 }}>
            <label
              style={{
                display: 'block',
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                color: '#D91636',
                fontWeight: 700,
                letterSpacing: '.1em',
                textTransform: 'uppercase',
                marginBottom: 8,
              }}
            >
              GENDER
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
              {GENDERS.map((g) => {
                const active = patientGender === g;
                return (
                  <button
                    key={g}
                    type="button"
                    onClick={() => updateDetails({ gender: g })}
                    style={{
                      padding: '12px 10px',
                      borderRadius: 12,
                      background: active ? 'rgba(217, 22, 54, 0.25)' : 'rgba(255,255,255,0.04)',
                      border: `1.5px solid ${active ? '#D91636' : 'rgba(255,255,255,0.16)'}`,
                      color: '#fff',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 15,
                      fontWeight: 700,
                      cursor: 'pointer',
                      boxShadow: active ? '0 0 16px rgba(217, 22, 54, 0.35)' : 'none',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {g}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: ATTACH EXTRA DOCUMENTS (OPTIONAL) */}
        <div
          style={{
            background: 'rgba(12, 13, 18, 0.94)',
            border: '1px solid rgba(255,255,255,0.16)',
            borderRadius: 18,
            padding: '16px 22px',
            backdropFilter: 'blur(16px)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <h2
                style={{
                  fontFamily: "'Bebas Neue'",
                  fontSize: 22,
                  color: '#fff',
                  letterSpacing: '.06em',
                  margin: 0,
                  lineHeight: 1.05,
                }}
              >
                ATTACH EXTRA DOCUMENTS
              </h2>
              <span
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '3px 9px',
                  borderRadius: 14,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  color: 'rgba(255,255,255,0.75)',
                }}
              >
                OPTIONAL · {attachedDocs.length} ATTACHED
              </span>
            </div>
            <p
              style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                color: 'rgba(255,255,255,0.68)',
                margin: '0 0 10px',
              }}
            >
              Optional — Upload prescriptions, reports, or ID cards
            </p>

            {/* Doc type pills */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {DOC_TYPES.map((dt) => {
                const active = selectedDocType === dt.id;
                return (
                  <button
                    key={dt.id}
                    type="button"
                    onClick={() => setSelectedDocType(dt.id)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 16,
                      background: active ? '#D91636' : 'rgba(255,255,255,0.05)',
                      border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.14)'}`,
                      color: active ? '#fff' : 'rgba(255,255,255,0.78)',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {dt.label}
                  </button>
                );
              })}
            </div>

            {/* Direct upload + Phone QR toggle */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.png,.jpg,.jpeg,.webp,.txt,.doc,.docx"
              onChange={(e) => {
                void handleFileUpload(e.target.files);
                e.target.value = '';
              }}
              style={{ display: 'none' }}
            />

            <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  flex: 1.3,
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: 'rgba(217, 22, 54, 0.16)',
                  border: '1.5px dashed #D91636',
                  color: '#fff',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: uploading ? 'wait' : 'pointer',
                }}
              >
                {uploading ? 'UPLOADING...' : '+ Upload File (PDF / Image)'}
              </button>
              <button
                type="button"
                onClick={() => setShowQr((v) => !v)}
                style={{
                  flex: 1,
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: showQr ? 'rgba(217, 22, 54, 0.24)' : 'rgba(255,255,255,0.06)',
                  border: `1px solid ${showQr ? '#D91636' : 'rgba(255,255,255,0.18)'}`,
                  color: '#fff',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {showQr ? 'Hide QR' : 'Scan Phone QR'}
              </button>
            </div>

            {uploadError && (
              <div
                style={{
                  marginBottom: 8,
                  padding: '6px 10px',
                  borderRadius: 8,
                  background: 'rgba(255, 80, 80, 0.14)',
                  border: '1px solid rgba(255, 80, 80, 0.4)',
                  color: '#ff8a9e',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                }}
              >
                {uploadError}
              </div>
            )}

            {showQr && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  marginBottom: 8,
                }}
              >
                <div style={{ background: '#fff', padding: 6, borderRadius: 8, flexShrink: 0 }}>
                  <QRCodeSVG value={qrUploadUrl} size={92} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12.5, fontWeight: 700, color: '#fff', marginBottom: 2 }}>
                    SCAN TO UPLOAD FROM PHONE
                  </div>
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.68)', lineHeight: 1.35 }}>
                    Open camera on your phone, scan QR, and attach prescriptions or reports directly to this kiosk session.
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Attached Docs List */}
          <div
            style={{
              flex: 1,
              minHeight: 84,
              maxHeight: 165,
              overflowY: 'auto',
              borderRadius: 12,
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid rgba(255,255,255,0.1)',
              padding: 10,
            }}
          >
            <div
              style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 11,
                fontWeight: 700,
                color: 'rgba(255,255,255,0.58)',
                letterSpacing: '.06em',
                textTransform: 'uppercase',
                marginBottom: 6,
              }}
            >
              Attached Documents
            </div>
            {attachedDocs.length === 0 ? (
              <div
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                  color: 'rgba(255,255,255,0.42)',
                  padding: '10px 0',
                }}
              >
                No extra documents attached yet. You can attach files or click Continue.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {attachedDocs.map((doc, idx) => (
                  <div
                    key={`${doc.name}-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: 'rgba(48, 209, 88, 0.08)',
                      border: '1px solid rgba(48, 209, 88, 0.35)',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontFamily: "'Space Grotesk'",
                          fontSize: 12.5,
                          fontWeight: 700,
                          color: '#fff',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        ✓ {doc.name}
                      </div>
                      <div style={{ fontFamily: "'Space Grotesk'", fontSize: 10.5, color: '#30d158', textTransform: 'uppercase' }}>
                        {doc.type.replace(/_/g, ' ')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeAttachedDoc(idx)}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 6,
                        background: 'rgba(255, 80, 80, 0.16)',
                        border: '1px solid rgba(255, 80, 80, 0.4)',
                        color: '#ff8a9e',
                        fontFamily: "'Space Grotesk'",
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </KioskShell>
  );
}
