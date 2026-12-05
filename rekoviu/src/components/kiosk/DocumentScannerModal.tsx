'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { fetchPublicOrigin } from '@/services/api';

export interface ClassifiedField {
  label: string;
  value: string;
  group: 'classification' | 'identity' | 'id' | 'clinical';
}

export interface DocumentScanResult {
  ok: boolean;
  document_type: string;
  category: string;
  confidence: number;
  ocr_engine: string;
  qr_detected: boolean;
  patient_name?: string;
  doctor_id?: string | null;
  doctor_name?: string | null;
  doctor_specialty?: string | null;
  doctor_room?: string | null;
  matched_doctor_db?: boolean;
  clinic_name?: string | null;
  clinic_phone?: string | null;
  needs_review?: boolean;
  phone?: string;
  age?: number | null;
  dob?: string | null;
  gender?: string | null;
  national_id?: string | null;
  insurance_member?: boolean;
  insurance_id?: string | null;
  department_id?: string | null;
  department_name?: string | null;
  matched_department_db?: boolean;
  vitals?: {
    systolic_bp?: number;
    diastolic_bp?: number;
    heart_rate?: number;
    temperature_c?: number;
  } | null;
  symptoms?: string[];
  classified_fields: ClassifiedField[];
  raw_text?: string;
}

interface DocumentScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScanApplied: (result: DocumentScanResult) => void;
}

function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (typeof window !== 'undefined') return `${window.location.origin}/api/v1`;
  return 'http://localhost:3000/api/v1';
}

export const DocumentScannerModal: React.FC<DocumentScannerModalProps> = ({
  isOpen,
  onClose,
  onScanApplied,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [qrUploadMode, setQrUploadMode] = useState(false);
  const [qrUploadUrl, setQrUploadUrl] = useState('');
  const [qrUploadLoading, setQrUploadLoading] = useState(false);

  const openQrUpload = useCallback(async () => {
    setQrUploadMode(true);
    setQrUploadLoading(true);
    try {
      const res = await fetch(`${getApiBase()}/sessions/create`, { method: 'POST' });
      const data = await res.json();
      const base = (await fetchPublicOrigin()) || (
        typeof window !== 'undefined'
          ? `${window.location.protocol}//${window.location.host}`
          : ''
      );
      setQrUploadUrl(`${base}${data.qr_url_path || `/mobile-form?session=${data.session_id}`}`);
    } catch {
      setQrUploadUrl('');
    } finally {
      setQrUploadLoading(false);
    }
  }, []);
  const [scanError, setScanError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [result, setResult] = useState<DocumentScanResult | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => {
        try {
          t.stop();
        } catch {}
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraError('Camera unavailable — tap the transparent box to upload a document.');
        return;
      }

      stopCamera();
      setCameraError(null);

      const tryAcquire = async (constraints: MediaStreamConstraints) => {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);
      };

      try {
        // Strict facingMode first so Front Cam Only / Back Cam Only works accurately on dual-cam devices
        await tryAcquire({
          video: {
            facingMode: { exact: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        try {
          await tryAcquire({
            video: {
              facingMode: { ideal: mode },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch (err: any) {
          setCameraError(
            err?.name === 'NotAllowedError'
              ? 'Camera permission denied. Tap the transparent box to upload a document.'
              : 'Camera not detected on this device. Tap the transparent box to upload a document.'
          );
        }
      }
    },
    [stopCamera]
  );

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      return;
    }
    setResult(null);
    setScanError(null);
    setPreviewUrl(null);
    setUploadedFileName(null);
    startCamera(facingMode);

    return () => {
      stopCamera();
    };
  }, [isOpen, facingMode, startCamera, stopCamera]);

  const sendFileToScanner = async (fileBlob: Blob, filename: string) => {
    setScanning(true);
    setScanError(null);
    try {
      const form = new FormData();
      form.append('file', fileBlob, filename);
      const res = await fetch(`${getApiBase()}/kiosk/scan-document`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) {
        throw new Error(`Scan failed (${res.status})`);
      }
      const data: DocumentScanResult = await res.json();
      setResult(data);
      onScanApplied(data);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kiosk-apply-scan', { detail: data }));
      }
    } catch (err: any) {
      setScanError(err?.message || 'Could not extract details from this document.');
    } finally {
      setScanning(false);
    }
  };

  const handleCaptureCamera = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !cameraReady) return;

    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    canvas.width = vw;
    canvas.height = vh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, vw, vh);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    setPreviewUrl(dataUrl);
    setUploadedFileName(null);

    canvas.toBlob(
      blob => {
        if (blob) {
          sendFileToScanner(blob, 'camera_scan.jpg');
        }
      },
      'image/jpeg',
      0.92
    );
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadedFileName(file.name);
    if (file.type.startsWith('image/')) {
      const url = URL.createObjectURL(file);
      setPreviewUrl(url);
    } else {
      setPreviewUrl(null);
    }
    sendFileToScanner(file, file.name);
    e.target.value = '';
  };

  const handleResetScan = () => {
    setResult(null);
    setScanError(null);
    setPreviewUrl(null);
    setUploadedFileName(null);
    startCamera(facingMode);
  };

  if (!isOpen) return null;

  const groupColors: Record<ClassifiedField['group'], { bg: string; border: string; text: string }> = {
    classification: { bg: 'rgba(217, 22, 54, 0.16)', border: 'rgba(217, 22, 54, 0.55)', text: '#ff6b81' },
    identity: { bg: 'rgba(48, 209, 88, 0.14)', border: 'rgba(48, 209, 88, 0.5)', text: '#30d158' },
    id: { bg: 'rgba(100, 210, 255, 0.14)', border: 'rgba(100, 210, 255, 0.45)', text: '#64d2ff' },
    clinical: { bg: 'rgba(255, 159, 10, 0.14)', border: 'rgba(255, 159, 10, 0.5)', text: '#ff9f0a' },
  };

  return (
    <div
      role="dialog"
      aria-label="Scan Document"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100001,
        background: 'rgba(0, 0, 0, 0.86)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
      }}
    >
      <style>{`
        @keyframes scanLaser {
          0%, 100% { top: 10%; opacity: 0.45; }
          50% { top: 88%; opacity: 0.95; }
        }
      `}</style>

      <div
        style={{
          width: '100%',
          maxWidth: 680,
          maxHeight: 'calc(100vh - 32px)',
          overflowY: 'auto',
          background: 'rgba(12, 14, 20, 0.97)',
          border: '1.5px solid rgba(255, 255, 255, 0.18)',
          borderRadius: 22,
          boxShadow: '0 24px 70px rgba(0, 0, 0, 0.92), 0 0 36px rgba(217, 22, 54, 0.2)',
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {/* ── Header + Front/Back Cam Toggle ── */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3
              style={{
                fontFamily: "'Bebas Neue', sans-serif",
                fontSize: 28,
                letterSpacing: '0.06em',
                color: '#ffffff',
                margin: 0,
                lineHeight: 1,
              }}
            >
              SCAN DOCUMENT
            </h3>
            <p
              style={{
                fontFamily: "'Space Grotesk', sans-serif",
                fontSize: 12,
                color: 'rgba(255, 255, 255, 0.65)',
                margin: '4px 0 0',
              }}
            >
              Scan with camera or tap the transparent box to upload a card, ID, or prescription.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* Front Cam / Back Cam Selector */}
            {(['environment', 'user'] as const).map(mode => {
              const active = facingMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setFacingMode(mode)}
                  style={{
                    padding: '7px 12px',
                    borderRadius: 10,
                    background: active ? '#D91636' : 'rgba(255, 255, 255, 0.07)',
                    border: `1px solid ${active ? '#D91636' : 'rgba(255, 255, 255, 0.18)'}`,
                    color: '#ffffff',
                    fontFamily: "'Space Grotesk', sans-serif",
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: '0.06em',
                    cursor: 'pointer',
                  }}
                >
                  {mode === 'environment' ? 'BACK CAM' : 'FRONT CAM'}
                </button>
              );
            })}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close scanner"
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'rgba(255, 255, 255, 0.08)',
                border: '1px solid rgba(255, 255, 255, 0.18)',
                color: '#fff',
                fontSize: 18,
                cursor: 'pointer',
              }}
            >
              &times;
            </button>
          </div>
        </div>

        {/* Hidden file input triggered when clicking the transparent box */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,application/pdf"
          onChange={handleFileChange}
          style={{ display: 'none' }}
        />
        <canvas ref={canvasRef} style={{ display: 'none' }} />

        {/* ── Camera Viewfinder + Clickable Transparent Upload Box ── */}
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: 340,
            borderRadius: 18,
            overflow: 'hidden',
            background: '#050608',
            border: '1px solid rgba(255, 255, 255, 0.15)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="Scanned document preview"
              style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#07080c' }}
            />
          ) : uploadedFileName ? (
            <div style={{ textAlign: 'center', color: '#fff', fontFamily: "'Space Grotesk', sans-serif" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: '#64d2ff' }}>{uploadedFileName}</div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', marginTop: 4 }}>Document loaded</div>
            </div>
          ) : qrUploadMode ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 20, textAlign: 'center', color: '#fff', fontFamily: "'Space Grotesk', sans-serif" }}>
              <div style={{ fontSize: 14, fontWeight: 800, letterSpacing: '0.08em', color: '#7cc4ff' }}>
                SCAN QR TO UPLOAD FROM PHONE
              </div>
              <div style={{ background: '#ffffff', padding: 12, borderRadius: 12 }}>
                <QRCodeSVG value={qrUploadUrl || 'loading'} size={156} />
              </div>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.65)', maxWidth: 280, wordBreak: 'break-all' }}>
                {qrUploadUrl || 'Generating QR link...'}
              </div>
              <button
                type="button"
                onClick={() => setQrUploadMode(false)}
                style={{
                  padding: '6px 14px',
                  borderRadius: 8,
                  background: 'rgba(255,255,255,0.1)',
                  border: '1px solid rgba(255,255,255,0.2)',
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                BACK TO CAMERA
              </button>
            </div>
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                transform: facingMode === 'user' ? 'scaleX(-1)' : 'none',
              }}
            />
          )}

          {/* Clickable Transparent Box inside the Camera Frame */}
          {!result && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Click transparent box to upload document"
              style={{
                position: 'absolute',
                width: '78%',
                height: '70%',
                background: 'rgba(255, 255, 255, 0.03)',
                border: '2px dashed rgba(255, 255, 255, 0.65)',
                borderRadius: 16,
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                color: '#ffffff',
                boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.34)',
              }}
            >
              {/* Animated scan laser when camera live */}
              {cameraReady && !previewUrl && !scanning && (
                <div
                  style={{
                    position: 'absolute',
                    left: 10,
                    right: 10,
                    height: 2,
                    background: 'linear-gradient(90deg, transparent, #30d158, transparent)',
                    boxShadow: '0 0 12px #30d158',
                    animation: 'scanLaser 2.4s ease-in-out infinite',
                    pointerEvents: 'none',
                  }}
                />
              )}

              <span
                style={{
                  background: 'rgba(10, 12, 18, 0.72)',
                  border: '1px solid rgba(255, 255, 255, 0.25)',
                  borderRadius: 999,
                  padding: '8px 16px',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 12,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: '#ffffff',
                }}
              >
                {scanning ? 'SCANNING & CLASSIFYING...' : 'TAP BOX TO UPLOAD DOCUMENT'}
              </span>
              {cameraError && (
                <span
                  style={{
                    background: 'rgba(10, 12, 18, 0.82)',
                    padding: '4px 10px',
                    borderRadius: 8,
                    fontFamily: "'Space Grotesk', sans-serif",
                    fontSize: 11,
                    color: '#ff9f0a',
                    maxWidth: '90%',
                    textAlign: 'center',
                  }}
                >
                  {cameraError}
                </span>
              )}
            </button>
          )}
        </div>

        {/* ── Error Banner ── */}
        {scanError && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 12,
              background: 'rgba(255, 59, 48, 0.14)',
              border: '1px solid rgba(255, 59, 48, 0.5)',
              color: '#ff8a80',
              fontFamily: "'Space Grotesk', sans-serif",
              fontSize: 12,
            }}
          >
            {scanError}
          </div>
        )}

        {/* ── Google-Card-Style Classified Results ── */}
        {result && (
          <div
            style={{
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid rgba(48, 209, 88, 0.45)',
              borderRadius: 16,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    padding: '4px 10px',
                    borderRadius: 999,
                    background: 'rgba(48, 209, 88, 0.18)',
                    border: '1px solid #30d158',
                    color: '#30d158',
                    fontFamily: "'Space Grotesk', sans-serif",
                    fontSize: 11,
                    fontWeight: 800,
                    letterSpacing: '0.06em',
                  }}
                >
                  AUTO-FILLED • {result.document_type.toUpperCase()}
                </span>
                {result.qr_detected && (
                  <span
                    style={{
                      padding: '4px 8px',
                      borderRadius: 999,
                      background: 'rgba(100, 210, 255, 0.15)',
                      color: '#64d2ff',
                      fontSize: 10,
                      fontWeight: 700,
                      fontFamily: "'Space Grotesk', sans-serif",
                    }}
                  >
                    QR DECODED
                  </span>
                )}
              </div>
              <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>
                Confidence {Math.round((result.confidence || 0.8) * 100)}%
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {result.classified_fields.map((f, idx) => {
                const palette = groupColors[f.group] || groupColors.classification;
                return (
                  <div
                    key={`${f.label}-${idx}`}
                    style={{
                      padding: '7px 12px',
                      borderRadius: 10,
                      background: palette.bg,
                      border: `1px solid ${palette.border}`,
                      fontFamily: "'Space Grotesk', sans-serif",
                    }}
                  >
                    <div style={{ fontSize: 10, textTransform: 'uppercase', color: 'rgba(255,255,255,0.65)', letterSpacing: '0.06em' }}>
                      {f.label}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: palette.text }}>{f.value}</div>
                  </div>
                );
              })}
            </div>

            {(result.matched_doctor_db || result.matched_department_db) && (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'rgba(48, 209, 88, 0.14)',
                  border: '1px solid rgba(48, 209, 88, 0.45)',
                  color: '#86efac',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 11.5,
                  lineHeight: 1.4,
                }}
              >
                Hospital DB Match:{' '}
                {result.department_name ? <strong>{result.department_name}</strong> : null}
                {result.department_name && result.matched_doctor_db && result.doctor_name ? ' • ' : null}
                {result.matched_doctor_db && result.doctor_name ? <strong>{result.doctor_name}</strong> : null}
                {' '}— Department &amp; Doctor steps auto-filled! Enter your Name below (or after closing) and optionally skip Phone.
              </div>
            )}

            {result.needs_review && (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'rgba(255, 159, 10, 0.14)',
                  border: '1px solid rgba(255, 159, 10, 0.45)',
                  color: '#ffd166',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 11.5,
                  lineHeight: 1.4,
                }}
              >
                Doctor &amp; clinic header separated cleanly. Handwritten patient details couldn&apos;t be read offline — verify or fill below before applying:
              </div>
            )}

            {/* Quick Inline Verify / Edit Bar */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, marginTop: 2 }}>
              <input
                type="text"
                placeholder="Patient Name"
                value={result.patient_name || ''}
                onKeyDown={e => e.stopPropagation()}
                onChange={e => {
                  const next = { ...result, patient_name: e.target.value };
                  setResult(next);
                  onScanApplied(next);
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('kiosk-apply-scan', { detail: next }));
                  }
                }}
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: 'rgba(0,0,0,0.4)',
                  color: '#fff',
                  fontSize: 12,
                  fontFamily: "'Space Grotesk', sans-serif",
                }}
              />
              <input
                type="tel"
                inputMode="numeric"
                pattern="[0-9]{10}"
                maxLength={10}
                placeholder="10-digit Phone"
                value={result.phone || ''}
                onKeyDown={e => e.stopPropagation()}
                onChange={e => {
                  const clean = e.target.value.replace(/\D/g, '').slice(0, 10);
                  const next = { ...result, phone: clean };
                  setResult(next);
                  onScanApplied(next);
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('kiosk-apply-scan', { detail: next }));
                  }
                }}
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: 'rgba(0,0,0,0.4)',
                  color: '#fff',
                  fontSize: 12,
                  fontFamily: "'Space Grotesk', sans-serif",
                }}
              />
              <input
                type="text"
                placeholder="Age"
                value={result.age ?? ''}
                onKeyDown={e => e.stopPropagation()}
                onChange={e => {
                  const num = parseInt(e.target.value.replace(/\D/g, ''), 10);
                  const next = { ...result, age: Number.isFinite(num) ? num : null };
                  setResult(next);
                  onScanApplied(next);
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('kiosk-apply-scan', { detail: next }));
                  }
                }}
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: 'rgba(0,0,0,0.4)',
                  color: '#fff',
                  fontSize: 12,
                  fontFamily: "'Space Grotesk', sans-serif",
                }}
              />
              <select
                value={result.gender || ''}
                onKeyDown={e => e.stopPropagation()}
                onChange={e => {
                  const next = { ...result, gender: e.target.value || null };
                  setResult(next);
                  onScanApplied(next);
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('kiosk-apply-scan', { detail: next }));
                  }
                }}
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: '#12141b',
                  color: '#fff',
                  fontSize: 12,
                  fontFamily: "'Space Grotesk', sans-serif",
                }}
              >
                <option value="">Gender...</option>
                <option value="M">Male (M)</option>
                <option value="F">Female (F)</option>
                <option value="O">Other (O)</option>
              </select>
            </div>
          </div>
        )}

        {/* ── Footer Actions ── */}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {!result ? (
            <>
              <button
                type="button"
                onClick={handleCaptureCamera}
                disabled={!cameraReady || scanning}
                style={{
                  flex: 2,
                  minWidth: 180,
                  padding: '13px 18px',
                  borderRadius: 12,
                  border: 'none',
                  background: cameraReady && !scanning ? '#D91636' : 'rgba(217, 22, 54, 0.25)',
                  color: '#ffffff',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 14,
                  fontWeight: 800,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  cursor: cameraReady && !scanning ? 'pointer' : 'not-allowed',
                }}
              >
                {scanning ? 'SCANNING...' : `CAPTURE (${facingMode === 'environment' ? 'BACK' : 'FRONT'} CAM)`}
              </button>
              <button
                type="button"
                onClick={openQrUpload}
                disabled={scanning || qrUploadLoading}
                style={{
                  flex: 1,
                  minWidth: 130,
                  padding: '13px 16px',
                  borderRadius: 12,
                  background: qrUploadMode ? 'rgba(56, 151, 255, 0.22)' : 'rgba(255, 255, 255, 0.06)',
                  border: qrUploadMode ? '1px solid #3897ff' : '1px solid rgba(255, 255, 255, 0.2)',
                  color: '#ffffff',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 13,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                }}
              >
                {qrUploadLoading ? 'LOADING QR...' : 'UPLOAD FILE'}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={scanning}
                style={{
                  flex: 1,
                  minWidth: 140,
                  padding: '13px 16px',
                  borderRadius: 12,
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  color: '#ffffff',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 13,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                }}
              >
                FROM THIS DEVICE
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleResetScan}
                style={{
                  flex: 1,
                  padding: '13px 16px',
                  borderRadius: 12,
                  background: 'rgba(255, 255, 255, 0.07)',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  color: '#ffffff',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 13,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  cursor: 'pointer',
                }}
              >
                SCAN ANOTHER
              </button>
              <button
                type="button"
                onClick={onClose}
                style={{
                  flex: 2,
                  padding: '13px 18px',
                  borderRadius: 12,
                  border: 'none',
                  background: '#30d158',
                  color: '#041a0a',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 14,
                  fontWeight: 800,
                  letterSpacing: '0.08em',
                  cursor: 'pointer',
                }}
              >
                DONE &bull; USE AUTO-FILLED DETAILS
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
