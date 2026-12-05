'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { fetchPublicOrigin, getApiBase } from '@/services/api';

const SESSION_DURATION = 300; // 5 minutes

interface SessionClassification {
  department_id?: string;
  department_name?: string;
  urgency?: string;
  is_emergency?: boolean;
  recommended_doctor?: {
    id?: string;
    name?: string;
    room_number?: string;
  } | null;
}

interface SessionData {
  session_id: string;
  expires_at: string;
  expires_in_seconds?: number;
  qr_url_path?: string;
  status?: string;
  patient_name?: string;
  patient_phone?: string;
  patient_age?: number | null;
  patient_gender?: string;
  department_id?: string;
  department_name?: string;
  chief_complaint?: string;
  emergency?: boolean;
  selected_symptoms?: string[];
  classification?: SessionClassification | null;
  documents?: Array<{
    name: string;
    url?: string;
    type?: string;
  }>;
}

function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function SmartQRCard() {
  const [session, setSession] = useState<SessionData | null>(null);
  const [totalDuration, setTotalDuration] = useState(SESSION_DURATION);
  const [timeLeft, setTimeLeft] = useState(SESSION_DURATION);
  const [qrUrl, setQrUrl] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(true);

  const createSession = useCallback(async () => {
    setLoading(true);
    setSubmitted(false);
    try {
      const res = await fetch(`${getApiBase()}/sessions/create`, { method: 'POST' });
      const data: SessionData = await res.json();
      const ttl =
        typeof data.expires_in_seconds === 'number' && data.expires_in_seconds > 0
          ? data.expires_in_seconds
          : SESSION_DURATION;
      setSession(data);
      setTotalDuration(ttl);
      setTimeLeft(ttl);
      const base = (await fetchPublicOrigin()) || (
        typeof window !== 'undefined'
          ? `${window.location.protocol}//${window.location.host}`
          : ''
      );
      setQrUrl(`${base}${data.qr_url_path || `/mobile-form?session=${data.session_id}`}`);
    } catch (e) {
      console.error('Failed to create session', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    createSession();
  }, [createSession]);

  // Auto-upgrade QR from localhost to live Cloudflare URL once tunnel warms up
  useEffect(() => {
    if (!session || typeof window === 'undefined') return;
    if (!qrUrl.startsWith('http://localhost') && !qrUrl.startsWith('http://127.0.0.1')) return;
    let active = true;
    let attempts = 0;
    const pollTunnel = async () => {
      attempts += 1;
      const pubOrigin = await fetchPublicOrigin();
      if (!active) return;
      if (pubOrigin && pubOrigin.startsWith('https://')) {
        setQrUrl(`${pubOrigin}${session.qr_url_path || `/mobile-form?session=${session.session_id}`}`);
        return;
      }
      if (attempts < 8) {
        setTimeout(pollTunnel, 2000);
      }
    };
    const t = setTimeout(pollTunnel, 1800);
    return () => { active = false; clearTimeout(t); };
  }, [session, qrUrl]);

  // Countdown timer — auto-refresh session at 0
  useEffect(() => {
    if (!session || submitted) return;
    const tick = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          void createSession();
          return SESSION_DURATION;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(tick);
  }, [session, submitted, createSession]);

  // Poll backend for form submission
  useEffect(() => {
    if (!session || submitted) return;
    const poll = setInterval(async () => {
      try {
        const res = await fetch(`${getApiBase()}/sessions/${encodeURIComponent(session.session_id)}`);
        if (!res.ok) return;
        const data: SessionData = await res.json();
        if (data.status === 'SUBMITTED') {
          setSession((prev) => ({ ...(prev || {}), ...data }));
          setSubmitted(true);
        }
      } catch {
        // silently ignore polling errors
      }
    }, 2000);
    return () => clearInterval(poll);
  }, [session, submitted]);

  const handleUseDetailsAtKiosk = () => {
    if (!session || typeof window === 'undefined') return;
    const nowIso = new Date().toISOString();
    const cleanPhone = String(session.patient_phone || '').replace(/\D/g, '').slice(-10);
    const docs = Array.isArray(session.documents)
      ? session.documents.map((d) => ({
          name: String(d.name || 'Document'),
          type: String(d.type || 'other'),
          previewUrl: d.url ? String(d.url) : undefined,
        }))
      : [];

    const recDept = session.department_id || session.classification?.department_id || null;
    const recDoc = session.classification?.recommended_doctor?.id || null;

    const handoffPayload = {
      sessionId: session.session_id,
      patientName: session.patient_name || '',
      patientPhone: cleanPhone,
      phoneSkipped: !cleanPhone,
      patientAge:
        typeof session.patient_age === 'number' && Number.isFinite(session.patient_age)
          ? session.patient_age
          : null,
      patientGender: session.patient_gender || '',
      attachedDocs: docs,
      selectedDepId: recDept,
      selectedDocId: recDoc,
      selectedCombos: [],
      vitals: {
        systolic_bp: 120,
        diastolic_bp: 80,
        heart_rate: 75,
        temperature_c: 36.8,
        pain_score: session.emergency || session.classification?.is_emergency ? 8 : 0,
        symptoms: Array.isArray(session.selected_symptoms) ? session.selected_symptoms : [],
      },
      savedAt: {
        identity: nowIso,
      },
    };
    try {
      sessionStorage.setItem('rekov_nav_handoff_v1', JSON.stringify(handoffPayload));
    } catch {
      // ignore storage quota errors
    }
    window.location.assign(`/kiosk/details/?session=${encodeURIComponent(session.session_id)}`);
  };

  const urgency = timeLeft <= 20;
  const almostDone = timeLeft <= 60;
  const progressPct = totalDuration > 0 ? Math.max(0, Math.min(100, (timeLeft / totalDuration) * 100)) : 0;

  if (loading) {
    return (
      <div
        style={{
          width: '100%',
          background: 'var(--bg-card)',
          border: '1px solid rgba(217,22,54,0.3)',
          borderRadius: 20,
          padding: 20,
          display: 'flex',
          alignItems: 'center',
          gap: 18,
          position: 'relative',
          zIndex: 5,
          marginBottom: 0,
          boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
          justifyContent: 'center',
          minHeight: 108,
        }}
      >
        <span style={{ fontFamily: "'Space Grotesk'", color: '#888', fontSize: 14 }}>
          Generating 5-minute secure QR...
        </span>
      </div>
    );
  }

  // Success state — patient submitted form
  if (submitted && session) {
    const deptLabel = session.department_name || session.classification?.department_name || session.department_id || 'General OPD';
    const isUrgent = Boolean(session.emergency || session.classification?.is_emergency);
    return (
      <div
        style={{
          width: '100%',
          background: 'rgba(48,209,88,0.08)',
          border: '1px solid #30d158',
          borderRadius: 20,
          padding: 16,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          position: 'relative',
          zIndex: 5,
          marginBottom: 0,
          boxShadow: '0 8px 32px rgba(48,209,88,0.2)',
          animation: 'slideInUp 0.4s ease',
        }}
      >
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: '50%',
            background: '#30d158',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
            flexShrink: 0,
            boxShadow: '0 0 20px rgba(48,209,88,0.5)',
          }}
        >
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontFamily: "'Bebas Neue'", fontSize: 21, color: '#30d158', letterSpacing: '.05em' }}>
              PATIENT READY
            </span>
            {isUrgent && (
              <span
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 10,
                  fontWeight: 800,
                  color: '#fff',
                  background: '#D91636',
                  padding: '2px 7px',
                  borderRadius: 999,
                  letterSpacing: '.06em',
                }}
              >
                URGENT
              </span>
            )}
          </div>
          <div style={{ fontFamily: "'Space Grotesk'", fontSize: 16, color: '#fff', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {session.patient_name}
          </div>
          <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: '#aaa', marginTop: 2 }}>
            {session.patient_phone} | {deptLabel}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            onClick={handleUseDetailsAtKiosk}
            style={{
              background: '#30d158',
              border: 'none',
              color: '#000',
              padding: '7px 12px',
              borderRadius: 8,
              fontFamily: "'Space Grotesk'",
              fontSize: 11,
              fontWeight: 800,
              cursor: 'pointer',
              letterSpacing: '.04em',
            }}
          >
            CONTINUE AT KIOSK
          </button>
          <button
            type="button"
            onClick={createSession}
            style={{
              background: 'none',
              border: '1px solid rgba(48,209,88,0.6)',
              color: '#30d158',
              padding: '5px 10px',
              borderRadius: 8,
              fontFamily: "'Space Grotesk'",
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              letterSpacing: '.05em',
            }}
          >
            NEW QR
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        width: '100%',
        background: 'var(--bg-card)',
        border: `1px solid ${urgency ? 'rgba(217,22,54,0.8)' : 'rgba(217,22,54,0.35)'}`,
        borderRadius: 20,
        padding: 16,
        display: 'flex',
        alignItems: 'center',
        gap: 18,
        position: 'relative',
        zIndex: 5,
        marginBottom: 0,
        boxShadow: urgency ? '0 8px 24px rgba(217,22,54,0.3)' : '0 8px 24px rgba(0,0,0,0.5)',
        transition: 'border-color 0.3s, box-shadow 0.3s',
      }}
    >
      {/* QR Code */}
      <div
        style={{
          background: '#fff',
          padding: 7,
          borderRadius: 10,
          flexShrink: 0,
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <QRCodeSVG value={qrUrl || 'loading'} size={78} />
        {urgency && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(217,22,54,0.88)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              animation: 'fadeInOut 0.5s ease',
            }}
          >
            <span style={{ fontFamily: "'Bebas Neue'", fontSize: 32, color: '#fff', lineHeight: 1 }}>
              {timeLeft}s
            </span>
          </div>
        )}
      </div>

      {/* Text Info */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              fontFamily: "'Bebas Neue'",
              fontSize: 20,
              letterSpacing: '.05em',
              color: urgency ? '#D91636' : '#fff',
              transition: 'color 0.3s',
            }}
          >
            SCAN TO REGISTER
          </span>
          <span
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 10,
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: 999,
              background: 'rgba(48,209,88,0.14)',
              border: '1px solid rgba(48,209,88,0.35)',
              color: '#30d158',
              letterSpacing: '.05em',
            }}
          >
            5 MIN VALID
          </span>
        </div>
        <p
          style={{
            fontFamily: "'Space Grotesk'",
            color: 'var(--text-secondary)',
            fontSize: 12,
            margin: '3px 0 8px',
            lineHeight: 1.35,
          }}
        >
          One QR code stays active for 5 minutes to fill details on your phone
        </p>

        {/* Progress Bar */}
        <div
          style={{
            height: 4,
            background: 'rgba(255,255,255,0.1)',
            borderRadius: 2,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${progressPct}%`,
              background: urgency ? '#D91636' : almostDone ? '#FF9800' : '#30d158',
              transition: 'width 1s linear, background 0.5s ease',
              borderRadius: 2,
            }}
          />
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            fontFamily: "'Space Grotesk'",
            fontSize: 11,
            color: urgency ? '#ff6b7f' : almostDone ? '#FFB74D' : '#888',
            marginTop: 5,
            transition: 'color 0.3s',
          }}
        >
          {urgency && (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          )}
          <span>
            {urgency
              ? `Refreshing in ${formatMmSs(timeLeft)}`
              : `Valid for ${formatMmSs(timeLeft)} (New QR at 0:00)`}
          </span>
        </div>
      </div>

      {/* Refresh Button */}
      <button
        type="button"
        onClick={createSession}
        title="Generate new QR now"
        aria-label="Generate new QR now"
        style={{
          background: 'rgba(255,255,255,0.04)',
          border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: 10,
          color: '#999',
          cursor: 'pointer',
          padding: 8,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          transition: 'all 0.2s',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.color = '#fff';
          e.currentTarget.style.borderColor = '#D91636';
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.color = '#999';
          e.currentTarget.style.borderColor = 'rgba(255,255,255,0.1)';
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="23 4 23 10 17 10" />
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
        </svg>
      </button>
    </div>
  );
}
