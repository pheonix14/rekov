'use client';

import React, { useState, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { KioskShell } from '@/components/kiosk/KioskShell';
import { useKiosk } from '@/contexts/KioskContext';
import { getApiBase } from '@/services/api';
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

function resolveDocHref(doc: AttachedDocument, localOrigin: string): string {
  const raw = doc.download_url || doc.url || '';
  if (!raw) return '';
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
  const apiOrigin = getApiBase().replace(/\/api\/v1\/?$/, '') || localOrigin;
  return `${apiOrigin}${raw.startsWith('/') ? '' : '/'}${raw}`;
}

function isImageDoc(doc: AttachedDocument, href: string): boolean {
  return /\.(png|jpe?g|webp|gif|bmp|svg)(\?|$)/i.test(doc.name || href);
}

export default function KioskDetailsPage() {
  const {
    sessionId,
    patientName,
    patientAge,
    patientGender,
    attachedDocs,
    selectedDepId,
    selectedDocId,
    departments,
    doctors,
    scanAutofillMeta,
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
  const [showDocsPopup, setShowDocsPopup] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<AttachedDocument | null>(null);
  const [lanOrigin, setLanOrigin] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceAllInputRef = useRef<HTMLInputElement>(null);
  const replaceSlotInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetRef = useRef<{ index: number; name: string } | null>(null);

  const localOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const qrBaseOrigin =
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1'].includes(window.location.hostname) &&
    lanOrigin
      ? lanOrigin
      : localOrigin;
  const qrUploadUrl = sessionId
    ? `${qrBaseOrigin}/mobile-form/upload/?session=${encodeURIComponent(sessionId)}`
    : `${qrBaseOrigin}/mobile-form/upload/`;
  const localUploadUrl = sessionId
    ? `${localOrigin}/mobile-form/upload/?session=${encodeURIComponent(sessionId)}`
    : `${localOrigin}/mobile-form/upload/`;

  // Detect LAN origin so phones scanning the QR over Wi-Fi reach this server instead of localhost
  useEffect(() => {
    let active = true;
    fetch(`${getApiBase()}/health`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && d?.network_origin && typeof d.network_origin === 'string') {
          setLanOrigin(d.network_origin);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Poll session documents so any file uploaded or removed via phone QR reflects immediately on kiosk
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    let lastSignature = '';
    const pollDocs = async () => {
      try {
        const res = await fetch(`${getApiBase()}/sessions/${encodeURIComponent(sessionId)}/documents`, { cache: 'no-store' });
        if (!res.ok || !active) return;
        const data = await res.json();
        if (Array.isArray(data?.documents) && active) {
          const docs = data.documents as AttachedDocument[];
          const sig = docs.map((d) => `${d.name}:${d.type}`).join('|');
          if (sig !== lastSignature) {
            lastSignature = sig;
            setAttachedDocs(docs);
          }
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

  const handleFileUpload = async (
    files: FileList | null,
    mode:
      | { type: 'append' }
      | { type: 'replace-all' }
      | { type: 'replace-slot'; index: number; targetName: string } = { type: 'append' }
  ) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const sid = sessionId || `kiosk-${Date.now()}`;
      const selectedFiles = Array.from(files);
      for (let i = 0; i < selectedFiles.length; i++) {
        const file = selectedFiles[i];
        const fd = new FormData();
        fd.append('file', file);
        fd.append('doc_type', selectedDocType);
        if (mode.type === 'replace-all' && i === 0) {
          fd.append('replace_all', 'true');
        } else if (mode.type === 'replace-slot' && i === 0 && mode.targetName) {
          fd.append('replace_filename', mode.targetName);
        }

        const res = await fetch(`${getApiBase()}/sessions/${encodeURIComponent(sid)}/upload`, {
          method: 'POST',
          body: fd,
        });
        if (!res.ok) {
          throw new Error(`Upload failed (${res.status})`);
        }
        const data = await res.json();
        const uploadedDoc: AttachedDocument = {
          name: data.name || file.name,
          url: data.url || '',
          download_url: data.download_url,
          type: data.type || selectedDocType,
        };

        if (Array.isArray(data?.documents)) {
          setAttachedDocs(data.documents);
        } else if (mode.type === 'replace-all' && i === 0) {
          setAttachedDocs([uploadedDoc]);
        } else if (mode.type === 'replace-slot' && i === 0) {
          setAttachedDocs(attachedDocs.map((d, dIdx) => (dIdx === mode.index ? uploadedDoc : d)));
        } else {
          addAttachedDoc(uploadedDoc);
        }

        if (mode.type === 'replace-slot' && i === 0 && previewDoc?.name === mode.targetName) {
          setPreviewDoc(uploadedDoc);
        } else if (mode.type === 'replace-all' && i === 0 && showDocsPopup) {
          setPreviewDoc(uploadedDoc);
        }
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload file');
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDoc = async (idx: number, docName: string) => {
    removeAttachedDoc(idx);
    if (previewDoc?.name === docName) {
      setPreviewDoc(null);
    }
    if (sessionId && docName) {
      try {
        const res = await fetch(
          `${getApiBase()}/sessions/${encodeURIComponent(sessionId)}/documents/${encodeURIComponent(docName)}`,
          { method: 'DELETE' }
        );
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.documents)) {
            setAttachedDocs(data.documents);
          }
        }
      } catch {
        // silent delete
      }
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

  const matchedDeptObj = departments.find((d) => d.id === selectedDepId);
  const matchedDocObj = doctors.find((d) => d.id === selectedDocId);

  const handleNext = () => {
    if (!isDetailsComplete) return;
    if (scanAutofillMeta?.autoFilledDept && scanAutofillMeta?.autoFilledDoctor && selectedDepId && selectedDocId) {
      navigateWithTransition('/kiosk/vitals', {
        title: 'AUTO-FILLING DEPARTMENT & DOCTOR...',
        subtitle: `Saved ${patientAge} yrs · ${patientGender} · Matched ${matchedDeptObj?.name || 'Department'} (${matchedDocObj?.name || 'Doctor'}) · Jumping to vitals`,
        fromStep: 'Details',
        toStep: 'Vitals',
        recordStep: 'details',
      });
      return;
    }
    if (scanAutofillMeta?.autoFilledDept && selectedDepId) {
      navigateWithTransition('/kiosk/doctor', {
        title: 'AUTO-FILLING DEPARTMENT...',
        subtitle: `Saved ${patientAge} yrs · ${patientGender} · Matched ${matchedDeptObj?.name || 'Department'} · Loading doctors`,
        fromStep: 'Details',
        toStep: 'Doctor',
        recordStep: 'details',
      });
      return;
    }
    navigateWithTransition('/kiosk/service', {
      title: 'SAVING PATIENT DETAILS...',
      subtitle: `Saved ${patientAge} yrs · ${patientGender} (${attachedDocs.length} doc${attachedDocs.length === 1 ? '' : 's'}) · Loading services`,
      fromStep: 'Details',
      toStep: 'Service',
      recordStep: 'details',
    });
  };

  const totalBottomSlots = Math.max(3, attachedDocs.length);

  const bottomDocsPanel = (
    <div
      style={{
        maxWidth: 1240,
        margin: '0 auto',
        width: '100%',
        background: 'rgba(12, 13, 18, 0.94)',
        border: '1px solid rgba(255,255,255,0.16)',
        borderRadius: 16,
        padding: '10px 16px',
        backdropFilter: 'blur(16px)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          marginBottom: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 12,
              fontWeight: 700,
              color: '#D91636',
              letterSpacing: '.1em',
              textTransform: 'uppercase',
            }}
          >
            ATTACHED DOCUMENTS
          </span>
          <span
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 9px',
              borderRadius: 12,
              background: attachedDocs.length > 0 ? 'rgba(48, 209, 88, 0.14)' : 'rgba(255,255,255,0.06)',
              border: `1px solid ${attachedDocs.length > 0 ? 'rgba(48, 209, 88, 0.45)' : 'rgba(255,255,255,0.14)'}`,
              color: attachedDocs.length > 0 ? '#63e6be' : 'rgba(255,255,255,0.7)',
            }}
          >
            {attachedDocs.length} ATTACHED
          </span>
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.52)' }}>
            Slots 1, 2, 3… — click any slot to preview, Replace to swap in place, or Upload New to replace others.
          </span>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            style={{
              padding: '5px 11px',
              borderRadius: 8,
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.2)',
              color: '#fff',
              fontFamily: "'Space Grotesk'",
              fontSize: 11.5,
              fontWeight: 700,
              cursor: uploading ? 'wait' : 'pointer',
            }}
          >
            {uploading ? 'Uploading...' : '+ Upload File'}
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => replaceAllInputRef.current?.click()}
            title="Upload new file(s) and replace all previously attached documents"
            style={{
              padding: '5px 11px',
              borderRadius: 8,
              background: attachedDocs.length > 0 ? 'rgba(217, 22, 54, 0.22)' : 'rgba(217, 22, 54, 0.12)',
              border: '1px solid rgba(217, 22, 54, 0.6)',
              color: '#ff9aab',
              fontFamily: "'Space Grotesk'",
              fontSize: 11.5,
              fontWeight: 700,
              cursor: uploading ? 'wait' : 'pointer',
            }}
          >
            {attachedDocs.length > 0 ? 'Upload New (Replace Others)' : '+ Upload New'}
          </button>
          <button
            type="button"
            onClick={() => {
              setPreviewDoc(attachedDocs[0] || null);
              setShowDocsPopup(true);
            }}
            style={{
              padding: '5px 11px',
              borderRadius: 8,
              background: 'rgba(100, 210, 255, 0.1)',
              border: '1px solid rgba(100, 210, 255, 0.35)',
              color: '#7dd3fc',
              fontFamily: "'Space Grotesk'",
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Preview &amp; QR
          </button>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: 10,
          alignItems: 'stretch',
        }}
      >
        {Array.from({ length: totalBottomSlots }).map((_, idx) => {
          const doc = attachedDocs[idx];
          if (!doc) {
            return (
              <button
                key={`empty-slot-${idx}`}
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 11,
                  background: 'rgba(255,255,255,0.025)',
                  border: '1.5px dashed rgba(255,255,255,0.16)',
                  color: 'rgba(255,255,255,0.58)',
                  cursor: uploading ? 'wait' : 'pointer',
                  textAlign: 'left',
                  minHeight: 62,
                }}
              >
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 8,
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.2)',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {idx + 1}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, color: 'rgba(255,255,255,0.78)' }}>
                    + Upload Slot {idx + 1}
                  </div>
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 10.5, color: 'rgba(255,255,255,0.45)' }}>
                    Optional · Click to attach
                  </div>
                </div>
              </button>
            );
          }

          const href = resolveDocHref(doc, localOrigin);
          const isImg = isImageDoc(doc, href);
          return (
            <div
              key={`${doc.name}-${idx}`}
              onClick={() => {
                setPreviewDoc(doc);
                setShowDocsPopup(true);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 11,
                background: 'rgba(48, 209, 88, 0.08)',
                border: '1px solid rgba(48, 209, 88, 0.38)',
                cursor: 'pointer',
                minHeight: 62,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 7,
                    background: '#D91636',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {idx + 1}
                </span>

                {isImg && href ? (
                  <img
                    src={href}
                    alt={doc.name}
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 7,
                      objectFit: 'cover',
                      background: '#000',
                      border: '1px solid rgba(255,255,255,0.18)',
                      flexShrink: 0,
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 7,
                      background: 'rgba(255,255,255,0.08)',
                      border: '1px solid rgba(255,255,255,0.18)',
                      color: '#7dd3fc',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 10,
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      textTransform: 'uppercase',
                    }}
                  >
                    {/\.pdf$/i.test(doc.name) ? 'PDF' : 'DOC'}
                  </div>
                )}

                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    title={doc.name}
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#fff',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {doc.name}
                  </div>
                  <div
                    style={{
                      fontFamily: "'Space Grotesk'",
                      fontSize: 10,
                      color: '#30d158',
                      textTransform: 'uppercase',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {doc.type.replace(/_/g, ' ')} · Preview
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={(e) => {
                    e.stopPropagation();
                    replaceTargetRef.current = { index: idx, name: doc.name };
                    replaceSlotInputRef.current?.click();
                  }}
                  style={{
                    padding: '3px 7px',
                    borderRadius: 6,
                    background: 'rgba(100, 210, 255, 0.16)',
                    border: '1px solid rgba(100, 210, 255, 0.4)',
                    color: '#7dd3fc',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: uploading ? 'wait' : 'pointer',
                  }}
                >
                  Replace
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteDoc(idx, doc.name);
                  }}
                  style={{
                    padding: '3px 7px',
                    borderRadius: 6,
                    background: 'rgba(255, 80, 80, 0.16)',
                    border: '1px solid rgba(255, 80, 80, 0.4)',
                    color: '#ff8a9e',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Remove
                </button>
              </div>
            </div>
          );
        })}

        {/* Dedicated final tile: Upload New to replace all existing docs */}
        <button
          type="button"
          disabled={uploading}
          onClick={() => replaceAllInputRef.current?.click()}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'column',
            gap: 2,
            padding: '10px 12px',
            borderRadius: 11,
            background: 'rgba(217, 22, 54, 0.12)',
            border: '1.5px dashed rgba(217, 22, 54, 0.65)',
            color: '#fff',
            cursor: uploading ? 'wait' : 'pointer',
            textAlign: 'center',
            minHeight: 62,
          }}
        >
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 800, color: '#ff9aab' }}>
            {uploading ? 'Uploading...' : attachedDocs.length > 0 ? '↻ Upload New' : '+ Upload New'}
          </span>
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 10, color: 'rgba(255,255,255,0.68)' }}>
            {attachedDocs.length > 0 ? 'Replaces others' : 'Pick PDF or image'}
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <KioskShell
      activeStep="details"
      maxWidth="min(1440px, 96vw)"
      backLabel="<- BACK"
      nextLabel="CONTINUE ->"
      nextDisabled={!isDetailsComplete}
      onBack={handleBack}
      onNext={handleNext}
      bottomPanel={bottomDocsPanel}
    >
      {(scanAutofillMeta?.autoFilledDept || scanAutofillMeta?.autoFilledDoctor) && (matchedDeptObj || matchedDocObj) && (
        <div
          style={{
            marginBottom: 8,
            padding: '8px 14px',
            borderRadius: 12,
            background: 'rgba(48, 209, 88, 0.12)',
            border: '1px solid rgba(48, 209, 88, 0.45)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12.5, color: '#86efac', fontWeight: 700 }}>
            Prescription Matched in DB:
            {matchedDeptObj ? ` ${matchedDeptObj.name}` : ''}
            {matchedDocObj ? ` • ${matchedDocObj.name}` : ''}
            {' '}— Fill age &amp; gender below; Continue skips already-matched steps (or tap any step below to edit).
          </span>
        </div>
      )}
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
        {/* LEFT COLUMN: AGE & LARGE NUMPAD */}
        <div
          style={{
            background: 'rgba(12, 13, 18, 0.94)',
            border: '1px solid rgba(255,255,255,0.16)',
            borderRadius: 18,
            padding: '16px 22px',
            backdropFilter: 'blur(16px)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* AGE BLOCK */}
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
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

            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10 }}>
              <button
                type="button"
                aria-label="Decrease age"
                onClick={() => updateDetails({ age: Math.max(1, (patientAge ?? 25) - 1) })}
                style={{
                  width: 50,
                  height: 50,
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: '#fff',
                  fontSize: 24,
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
                  height: 50,
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.05)',
                  border: `1.5px solid ${patientAge && patientAge >= 1 ? '#D91636' : 'rgba(255,255,255,0.2)'}`,
                  color: '#fff',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 24,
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
                  width: 50,
                  height: 50,
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: '#fff',
                  fontSize: 24,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                +
              </button>
            </div>

            {/* Quick presets + Large Touch Keypad */}
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginBottom: 10 }}>
              {AGE_PRESETS.map((preset) => {
                const active = patientAge === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => updateDetails({ age: preset })}
                    style={{
                      flex: 1,
                      minWidth: 46,
                      padding: '7px 10px',
                      borderRadius: 9,
                      background: active ? '#D91636' : 'rgba(255,255,255,0.05)',
                      border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.14)'}`,
                      color: '#fff',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>

            <div
              style={{
                flex: 1,
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gridTemplateRows: 'repeat(4, minmax(54px, 1fr))',
                gap: 9,
              }}
            >
              {NUMPAD_DIGITS.map((k) => {
                const isAction = k === 'Clear' || k === '⌫';
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => handleNumpadKey(k)}
                    style={{
                      minHeight: 54,
                      height: '100%',
                      borderRadius: 12,
                      background: isAction ? 'rgba(217, 22, 54, 0.14)' : 'rgba(255,255,255,0.07)',
                      border: `1px solid ${isAction ? 'rgba(217, 22, 54, 0.45)' : 'rgba(255,255,255,0.14)'}`,
                      color: isAction ? '#ff8a9e' : '#fff',
                      fontFamily: "'Space Grotesk'",
                      fontSize: k === 'Clear' ? 14 : 22,
                      fontWeight: 700,
                      cursor: 'pointer',
                      transition: 'transform 0.1s ease, background 0.15s ease',
                    }}
                  >
                    {k}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: GENDER ON TOP + ATTACH EXTRA DOCUMENTS */}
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
            gap: 14,
          }}
        >
          {/* GENDER BLOCK AT TOP */}
          <div>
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
                      padding: '13px 10px',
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

          {/* ATTACH EXTRA DOCUMENTS BELOW GENDER */}
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 12 }}>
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
              <button
                type="button"
                aria-label="Open documents and QR upload popup"
                title="Add / Preview documents or scan QR with phone"
                onClick={() => {
                  setPreviewDoc(attachedDocs[0] || null);
                  setShowDocsPopup(true);
                }}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: 'rgba(48, 209, 88, 0.18)',
                  border: '1px solid rgba(48, 209, 88, 0.55)',
                  color: '#63e6be',
                  fontSize: 18,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                +
              </button>
            </div>
            <p
              style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                color: 'rgba(255,255,255,0.68)',
                margin: '0 0 10px',
              }}
            >
              Optional — Choose type, upload or scan QR; view &amp; manage slots below
            </p>

            {/* Doc type pills */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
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

            {/* Hidden file pickers: append / replace all / replace single slot */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.png,.jpg,.jpeg,.webp,.txt,.doc,.docx"
              onChange={(e) => {
                void handleFileUpload(e.target.files, { type: 'append' });
                e.target.value = '';
              }}
              style={{ display: 'none' }}
            />
            <input
              ref={replaceAllInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.png,.jpg,.jpeg,.webp,.txt,.doc,.docx"
              onChange={(e) => {
                void handleFileUpload(e.target.files, { type: 'replace-all' });
                e.target.value = '';
              }}
              style={{ display: 'none' }}
            />
            <input
              ref={replaceSlotInputRef}
              type="file"
              accept="image/*,.pdf,.png,.jpg,.jpeg,.webp,.txt,.doc,.docx"
              onChange={(e) => {
                const target = replaceTargetRef.current;
                if (target) {
                  void handleFileUpload(e.target.files, {
                    type: 'replace-slot',
                    index: target.index,
                    targetName: target.name,
                  });
                }
                replaceTargetRef.current = null;
                e.target.value = '';
              }}
              style={{ display: 'none' }}
            />

            <div style={{ display: 'flex', gap: 10 }}>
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
                onClick={() => {
                  setShowQr(true);
                  setPreviewDoc(attachedDocs[0] || null);
                  setShowDocsPopup(true);
                }}
                style={{
                  flex: 1,
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: showDocsPopup || showQr ? 'rgba(217, 22, 54, 0.24)' : 'rgba(255,255,255,0.06)',
                  border: `1px solid ${showDocsPopup || showQr ? '#D91636' : 'rgba(255,255,255,0.18)'}`,
                  color: '#fff',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Scan Phone QR
              </button>
            </div>

            {uploadError && (
              <div
                style={{
                  marginTop: 8,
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
          </div>
        </div>
      </div>

      {/* Documents Preview + Phone QR Upload Popup Modal */}
      {showDocsPopup && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Documents and QR Upload"
          onClick={() => {
            setShowDocsPopup(false);
            setShowQr(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            background: 'rgba(0, 0, 0, 0.8)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(820px, 95vw)',
              maxHeight: '88vh',
              background: '#0d0f15',
              border: '1.5px solid rgba(217, 22, 54, 0.5)',
              borderRadius: 18,
              boxShadow: '0 24px 68px rgba(0,0,0,0.9)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '14px 20px',
                borderBottom: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                background: 'rgba(217,22,54,0.08)',
              }}
            >
              <div style={{ fontFamily: "'Bebas Neue'", fontSize: 26, letterSpacing: '.06em', color: '#fff' }}>
                DOCUMENTS &amp; PHONE QR UPLOAD
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: '1px solid #30d158',
                    background: 'rgba(48, 209, 88, 0.2)',
                    color: '#63e6be',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {uploading ? 'UPLOADING...' : '+ Add File'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowDocsPopup(false);
                    setShowQr(false);
                  }}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 10,
                    border: '1px solid rgba(255,255,255,0.22)',
                    background: 'rgba(255,255,255,0.08)',
                    color: '#fff',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Skip / Done
                </button>
              </div>
            </div>

            <div
              style={{
                padding: 18,
                overflowY: 'auto',
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1.25fr) minmax(220px, 0.9fr)',
                gap: 16,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11.5, fontWeight: 700, color: 'rgba(255,255,255,0.65)', textTransform: 'uppercase' }}>
                  Attached Documents ({attachedDocs.length})
                </div>
                {attachedDocs.length === 0 ? (
                  <div style={{ padding: 14, borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', fontSize: 12.5, color: 'rgba(255,255,255,0.58)' }}>
                    No documents uploaded yet. Tap <strong>+ Add File</strong> or scan the Phone QR to attach files.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 160, overflowY: 'auto' }}>
                    {attachedDocs.map((doc, idx) => {
                      const docHref = resolveDocHref(doc, localOrigin);
                      const active = previewDoc?.name === doc.name && (previewDoc?.url === doc.url || previewDoc?.download_url === doc.download_url);
                      return (
                        <div
                          key={`${doc.name}-${idx}`}
                          onClick={() => setPreviewDoc(doc)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '8px 10px',
                            borderRadius: 8,
                            background: active ? 'rgba(100,210,255,0.14)' : 'rgba(255,255,255,0.04)',
                            border: `1px solid ${active ? '#64d2ff' : 'rgba(255,255,255,0.12)'}`,
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {idx + 1}. {doc.name}
                            </div>
                            <div style={{ fontSize: 10.5, color: '#30d158', textTransform: 'uppercase' }}>
                              {doc.type.replace(/_/g, ' ')}
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              disabled={uploading}
                              onClick={() => {
                                replaceTargetRef.current = { index: idx, name: doc.name };
                                replaceSlotInputRef.current?.click();
                              }}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 6,
                                background: 'rgba(100,210,255,0.14)',
                                border: '1px solid rgba(100,210,255,0.35)',
                                color: '#7dd3fc',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Replace
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteDoc(idx, doc.name)}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 6,
                                background: 'rgba(255,80,80,0.16)',
                                border: '1px solid rgba(255,80,80,0.38)',
                                color: '#ff8a9e',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Remove
                            </button>
                            <a
                              href={docHref}
                              target="_blank"
                              rel="noreferrer"
                              style={{ fontSize: 11, color: '#7dd3fc', textDecoration: 'underline', fontWeight: 700 }}
                            >
                              Open
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {previewDoc && (() => {
                  const pHref = resolveDocHref(previewDoc, localOrigin);
                  const isImg = isImageDoc(previewDoc, pHref);
                  return (
                    <div style={{ background: '#07090d', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 12, padding: 10 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: '#7dd3fc', marginBottom: 6 }}>
                        Preview: {previewDoc.name}
                      </div>
                      {isImg ? (
                        <img
                          src={pHref}
                          alt={previewDoc.name}
                          style={{ width: '100%', maxHeight: 220, objectFit: 'contain', borderRadius: 8, background: '#000' }}
                        />
                      ) : (
                        <iframe
                          src={pHref}
                          title={previewDoc.name}
                          style={{ width: '100%', height: 210, border: 'none', borderRadius: 8, background: '#111827' }}
                        />
                      )}
                    </div>
                  );
                })()}
              </div>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  padding: 14,
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  textAlign: 'center',
                }}
              >
                <div style={{ background: '#fff', padding: 10, borderRadius: 10 }}>
                  <QRCodeSVG value={qrUploadUrl} size={150} />
                </div>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12.5, fontWeight: 700, color: '#fff' }}>
                  SCAN TO UPLOAD FROM PHONE
                </div>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.68)', lineHeight: 1.35 }}>
                  Open camera on your phone, scan QR, and attach prescriptions or reports directly to this kiosk session.
                </div>
                <a
                  href={localUploadUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 10.5,
                    color: '#ff6b81',
                    wordBreak: 'break-all',
                    textDecoration: 'underline',
                  }}
                >
                  Open upload page: {qrUploadUrl}
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </KioskShell>
  );
}
