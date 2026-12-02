'use client';

import React, { useState, useEffect, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { getApiBase, fetchDepartments } from '@/services/api';
import { useLanguage } from '@/contexts/LanguageContext';
import { SUPPORTED_LANGUAGES, type Language } from '@/data/i18n';
import {
  getMobileFormCopy,
  SPEECH_LOCALES,
  type SymptomKey,
} from '@/data/mobileFormI18n';
import type { Department } from '@/types';

const FALLBACK_DEPARTMENTS: Array<{ id: string; name: string }> = [
  { id: 'dep_gen', name: 'General Medicine' },
  { id: 'dep_card', name: 'Cardiology' },
  { id: 'dep_ped', name: 'Pediatrics' },
  { id: 'dep_ortho', name: 'Orthopedics' },
  { id: 'dep_neuro', name: 'Neurology' },
  { id: 'dep_emg', name: 'Emergency Medicine' },
  { id: 'dep_derm', name: 'Dermatology' },
  { id: 'dep_ent', name: 'ENT & Audiology' },
  { id: 'dep_gyn', name: 'Obstetrics & Gynecology' },
  { id: 'dep_ophth', name: 'Ophthalmology' },
  { id: 'dep_gastro', name: 'Gastroenterology' },
  { id: 'dep_pulm', name: 'Pulmonology' },
  { id: 'dep_uro', name: 'Urology' },
  { id: 'dep_psych', name: 'Psychiatry' },
  { id: 'dep_onc', name: 'Oncology' },
  { id: 'dep_dent', name: 'Dental Care' },
];

const BLOOD_GROUPS = ['O+', 'A+', 'B+', 'AB+', 'O-', 'A-', 'B-', 'AB-'];

const QUICK_LANGS: Array<{ code: Language; native: string }> = [
  { code: 'EN', native: 'English' },
  { code: 'HI', native: 'हिन्दी' },
  { code: 'BN', native: 'বাংলা' },
  { code: 'TA', native: 'தமிழ்' },
  { code: 'TE', native: 'తెలుగు' },
  { code: 'MR', native: 'मराठी' },
  { code: 'GU', native: 'ગુજરાતી' },
  { code: 'PA', native: 'ਪੰਜਾਬੀ' },
];

const SYMPTOM_CARDS: Array<{ key: SymptomKey; accent: string }> = [
  { key: 'chest_pain', accent: '#ff4d6d' },
  { key: 'fever_cold', accent: '#ff9f43' },
  { key: 'stomach', accent: '#f6b93b' },
  { key: 'bone_joint', accent: '#54a0ff' },
  { key: 'head_dizzy', accent: '#a29bfe' },
  { key: 'skin_rash', accent: '#ff7979' },
  { key: 'eye_ent', accent: '#48dbfb' },
  { key: 'child_sick', accent: '#1dd1a1' },
  { key: 'women_care', accent: '#ff9ff3' },
  { key: 'sugar_bp', accent: '#ff6b81' },
  { key: 'dental', accent: '#c8d6e5' },
  { key: 'emergency_cut', accent: '#ff3b30' },
];

interface ClassifierResult {
  department_id: string;
  department_name: string;
  code?: string;
  urgency: string;
  is_emergency: boolean;
  confidence?: number;
  matched_terms?: string[];
  recommended_doctor?: {
    id: string;
    name: string;
    room_number: string;
    estimated_wait_minutes?: number;
  } | null;
  guidance?: string;
}

function SymptomIcon({ id, color }: { id: SymptomKey; color: string }) {
  const props = {
    width: 24,
    height: 24,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: color,
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  switch (id) {
    case 'chest_pain':
      return (
        <svg {...props}>
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          <polyline points="7 13 10 13 11.5 10 13.5 15 15 13 17 13" />
        </svg>
      );
    case 'fever_cold':
      return (
        <svg {...props}>
          <path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z" />
          <circle cx="11.5" cy="17.5" r="1.5" fill={color} />
        </svg>
      );
    case 'stomach':
      return (
        <svg {...props}>
          <path d="M9 3v5c0 2-3 3-3 7a5 5 0 0 0 10 0c0-3 2-5 2-8 0-2.5-1.5-4-4-4" />
          <path d="M10 13c1.5.5 2.5.5 4 0" />
        </svg>
      );
    case 'bone_joint':
      return (
        <svg {...props}>
          <circle cx="8" cy="5" r="2.2" />
          <circle cx="16" cy="19" r="2.2" />
          <path d="M9.5 6.8L14.5 17.2" />
          <circle cx="12" cy="12" r="3" strokeDasharray="2 2" />
        </svg>
      );
    case 'head_dizzy':
      return (
        <svg {...props}>
          <path d="M12 3a6.5 6.5 0 0 0-6.5 6.5c0 2 .9 3.8 2.3 5l.2 3.5h8l.2-3.5a6.5 6.5 0 0 0-4.2-11.5z" />
          <polyline points="12 7 10.5 10.5 13.5 10.5 12 14" />
        </svg>
      );
    case 'skin_rash':
      return (
        <svg {...props}>
          <path d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a6 6 0 0 0 12 0v-3z" />
          <circle cx="11" cy="15" r="0.8" fill={color} />
          <circle cx="14" cy="14" r="0.8" fill={color} />
        </svg>
      );
    case 'eye_ent':
      return (
        <svg {...props}>
          <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case 'child_sick':
      return (
        <svg {...props}>
          <circle cx="12" cy="7" r="3.5" />
          <path d="M7 20v-4a4 4 0 0 1 4-4h2a4 4 0 0 1 4 4v4" />
        </svg>
      );
    case 'women_care':
      return (
        <svg {...props}>
          <circle cx="12" cy="9" r="5" />
          <line x1="12" y1="14" x2="12" y2="21" />
          <line x1="9" y1="18" x2="15" y2="18" />
        </svg>
      );
    case 'sugar_bp':
      return (
        <svg {...props}>
          <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
          <polyline points="9 14 11 14 12 12 13 15 14 14 15 14" />
        </svg>
      );
    case 'dental':
      return (
        <svg {...props}>
          <path d="M7 4c2-1 3.5 0 5 0s3-1 5 0c2 1 2.5 4 1.5 7-.8 2.3-1 6.5-2.5 8-.9.9-1.8-.3-2.5-3-.3-1.2-1.2-1.2-1.5 0-.7 2.7-1.6 3.9-2.5 3C8 17.5 7.8 13.3 7 11 6 8 5 5 7 4z" />
        </svg>
      );
    case 'emergency_cut':
    default:
      return (
        <svg {...props}>
          <rect x="3" y="3" width="18" height="18" rx="4" />
          <line x1="12" y1="7" x2="12" y2="17" />
          <line x1="7" y1="12" x2="17" y2="12" />
        </svg>
      );
  }
}

function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function MobileFormContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const sessionId = (searchParams?.get('session') || '').trim();
  const { lang, setLang } = useLanguage();
  const copy = getMobileFormCopy(lang);

  const [sessionStatus, setSessionStatus] = useState<'valid' | 'expired' | 'checking'>('checking');
  const [remainingSeconds, setRemainingSeconds] = useState<number>(300);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>(FALLBACK_DEPARTMENTS);
  const [showDob, setShowDob] = useState(false);
  const [selectedSymptoms, setSelectedSymptoms] = useState<SymptomKey[]>([]);
  const [manualDeptOverride, setManualDeptOverride] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [classification, setClassification] = useState<ClassifierResult | null>(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  const [form, setForm] = useState({
    patient_name: '',
    patient_phone: '',
    patient_age: '' as string,
    patient_gender: '',
    patient_dob: '',
    blood_group: '',
    address_area: '',
    emergency: false,
    department_id: '',
    chief_complaint: '',
  });

  // Load live 16 hospital departments
  useEffect(() => {
    fetchDepartments()
      .then((list: Department[]) => {
        if (Array.isArray(list) && list.length > 0) {
          setDepartments(list.map((d) => ({ id: d.id, name: d.name })));
        }
      })
      .catch(() => {
        // Keep fallback 16 departments
      });
  }, []);

  // Verify session validity on mount + initialize 5-min timer
  useEffect(() => {
    if (!sessionId) {
      setSessionStatus('expired');
      return;
    }
    const apiBase = getApiBase();
    fetch(`${apiBase}/sessions/${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (data.status === 'EXPIRED') {
          setSessionStatus('expired');
        } else if (data.status === 'SUBMITTED') {
          router.replace(`/mobile-form/upload/?session=${encodeURIComponent(sessionId)}`);
        } else {
          if (typeof data.expires_in_seconds === 'number' && data.expires_in_seconds > 0) {
            setRemainingSeconds(data.expires_in_seconds);
          } else if (data.expires_at) {
            const diff = Math.floor((new Date(data.expires_at).getTime() - Date.now()) / 1000);
            if (Number.isFinite(diff) && diff > 0) setRemainingSeconds(diff);
          }
          setSessionStatus('valid');
        }
      })
      .catch(() => setSessionStatus('expired'));
  }, [sessionId, router]);

  // Countdown tick while filling form
  useEffect(() => {
    if (sessionStatus !== 'valid') return;
    const id = setInterval(() => {
      setRemainingSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [sessionStatus]);

  // Debounced live symptom + text classification via backend classifier
  useEffect(() => {
    if (sessionStatus !== 'valid') return;
    const hasInput =
      selectedSymptoms.length > 0 ||
      form.chief_complaint.trim().length >= 3 ||
      form.emergency;

    if (!hasInput) {
      setClassification(null);
      if (!manualDeptOverride) {
        setForm((f) => ({ ...f, department_id: '' }));
      }
      return;
    }

    const timer = setTimeout(async () => {
      setClassifying(true);
      try {
        const res = await fetch(`${getApiBase()}/sessions/classify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: form.chief_complaint,
            symptom_keys: selectedSymptoms,
            emergency: form.emergency,
            preferred_language: lang,
          }),
        });
        if (!res.ok) return;
        const data: ClassifierResult = await res.json();
        setClassification(data);
        if (!manualDeptOverride && data.department_id) {
          setForm((f) => ({ ...f, department_id: data.department_id }));
        }
      } catch {
        // Keep page responsive offline
      } finally {
        setClassifying(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [
    selectedSymptoms,
    form.chief_complaint,
    form.emergency,
    lang,
    sessionStatus,
    manualDeptOverride,
  ]);

  const toggleSymptom = (key: SymptomKey) => {
    setSelectedSymptoms((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      return next;
    });
    if (key === 'emergency_cut' && !selectedSymptoms.includes('emergency_cut')) {
      setForm((f) => ({ ...f, emergency: true }));
    }
  };

  const handleDobChange = (dobVal: string) => {
    let computedAge = form.patient_age;
    if (dobVal) {
      const dobDate = new Date(dobVal);
      if (!Number.isNaN(dobDate.getTime())) {
        const now = new Date();
        let years = now.getFullYear() - dobDate.getFullYear();
        const m = now.getMonth() - dobDate.getMonth();
        if (m < 0 || (m === 0 && now.getDate() < dobDate.getDate())) years--;
        if (years >= 0 && years <= 120) computedAge = String(years);
      }
    }
    setForm((f) => ({ ...f, patient_dob: dobVal, patient_age: computedAge }));
  };

  const toggleSpeechInput = () => {
    if (typeof window === 'undefined') return;
    if (listening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
      setListening(false);
      return;
    }

    const SpeechCtor =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechCtor) {
      setError('Voice typing is not supported in this browser. Please tap picture cards or type below.');
      return;
    }
    try {
      const recog = new SpeechCtor();
      recog.lang = SPEECH_LOCALES[lang] || 'en-IN';
      recog.interimResults = false;
      recog.maxAlternatives = 1;
      recog.onresult = (event: any) => {
        const transcript = String(event?.results?.[0]?.[0]?.transcript || '').trim();
        if (transcript) {
          setForm((f) => ({
            ...f,
            chief_complaint: f.chief_complaint ? `${f.chief_complaint}, ${transcript}` : transcript,
          }));
        }
      };
      recog.onerror = () => setListening(false);
      recog.onend = () => setListening(false);
      recognitionRef.current = recog;
      setListening(true);
      recog.start();
    } catch {
      setListening(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPhone = form.patient_phone.replace(/\D/g, '');
    if (!form.patient_name.trim() || !/^\d{10}$/.test(cleanPhone)) {
      setError(copy.validationError);
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const parsedAge = form.patient_age.trim() ? parseInt(form.patient_age.trim(), 10) : null;
      const symptomLabels = selectedSymptoms.map((k) => copy.symptoms[k]?.title || k);
      const combinedComplaint = [
        symptomLabels.length > 0 ? symptomLabels.join(', ') : '',
        form.chief_complaint.trim(),
      ]
        .filter(Boolean)
        .join(' — ');

      const payload = {
        patient_name: form.patient_name.trim(),
        patient_phone: cleanPhone,
        patient_dob: form.patient_dob || null,
        patient_age: parsedAge !== null && !Number.isNaN(parsedAge) ? parsedAge : null,
        patient_gender: form.patient_gender || null,
        blood_group: form.blood_group || null,
        address_area: form.address_area.trim() || null,
        emergency: form.emergency,
        preferred_language: lang,
        selected_symptoms: selectedSymptoms,
        department_id: form.department_id || classification?.department_id || null,
        chief_complaint: combinedComplaint || null,
      };

      const res = await fetch(`${getApiBase()}/sessions/${encodeURIComponent(sessionId)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || copy.submitError);
      }
      router.push(`/mobile-form/upload/?session=${encodeURIComponent(sessionId)}`);
    } catch (e: any) {
      setError(e?.message || copy.submitError);
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '14px 16px',
    background: '#17171f',
    border: '1px solid rgba(255,255,255,0.14)',
    borderRadius: 12,
    color: '#fff',
    fontFamily: "'Space Grotesk'",
    fontSize: 16,
    outline: 'none',
    WebkitAppearance: 'none',
    boxSizing: 'border-box',
    transition: 'border-color 0.2s',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontFamily: "'Space Grotesk'",
    fontSize: 12,
    color: '#b5b5c3',
    fontWeight: 700,
    letterSpacing: '.06em',
    marginBottom: 8,
  };

  const ageBracketOptions = [
    { key: 'child' as const, label: copy.ageBrackets.child, age: '7' },
    { key: 'youth' as const, label: copy.ageBrackets.youth, age: '19' },
    { key: 'adult' as const, label: copy.ageBrackets.adult, age: '34' },
    { key: 'middle' as const, label: copy.ageBrackets.middle, age: '52' },
    { key: 'senior' as const, label: copy.ageBrackets.senior, age: '67' },
  ];

  if (sessionStatus === 'checking') {
    return (
      <div
        data-no-translate="true"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          background: '#0a0a0f',
        }}
      >
        <div style={{ color: '#888', fontFamily: "'Space Grotesk'", fontSize: 16 }}>{copy.checking}</div>
      </div>
    );
  }

  if (sessionStatus === 'expired') {
    return (
      <div
        data-no-translate="true"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          background: '#0a0a0f',
          padding: 24,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            width: 72,
            height: 72,
            borderRadius: '50%',
            background: 'rgba(217,22,54,0.12)',
            border: '1px solid rgba(217,22,54,0.4)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 18,
            color: '#D91636',
          }}
        >
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        </div>
        <h1 style={{ fontFamily: "'Bebas Neue'", fontSize: 36, color: '#D91636', letterSpacing: '.06em', marginBottom: 8 }}>
          {copy.expiredTitle}
        </h1>
        <p style={{ fontFamily: "'Space Grotesk'", color: '#999', fontSize: 15, maxWidth: 320, lineHeight: 1.55 }}>
          {copy.expiredDesc}
        </p>
      </div>
    );
  }

  return (
    <div
      data-no-translate="true"
      style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', overflowY: 'auto' }}
    >
      {/* Top Hero Header */}
      <div
        style={{
          background: 'linear-gradient(135deg, #D91636 0%, #8b0e22 100%)',
          padding: '24px 20px 20px',
          textAlign: 'center',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, marginBottom: 10 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 12,
              background: 'rgba(255,255,255,0.18)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
            }}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="4" />
              <line x1="12" y1="8" x2="12" y2="16" />
              <line x1="8" y1="12" x2="16" y2="12" />
            </svg>
          </div>
          <span
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 11,
              fontWeight: 700,
              background: 'rgba(0,0,0,0.32)',
              border: '1px solid rgba(255,255,255,0.28)',
              padding: '5px 11px',
              borderRadius: 999,
              letterSpacing: '.06em',
            }}
          >
            {copy.validBadge} · {formatMmSs(remainingSeconds)}
          </span>
        </div>

        <h1 style={{ fontFamily: "'Bebas Neue'", fontSize: 30, letterSpacing: '.08em', margin: '0 0 4px' }}>
          {copy.title}
        </h1>
        <p style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: 'rgba(255,255,255,0.86)', margin: 0 }}>
          {copy.subtitle}
        </p>
      </div>

      {/* Prominent Language Bar */}
      <div
        style={{
          background: '#121219',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          padding: '14px 16px',
        }}
      >
        <div style={{ maxWidth: 560, margin: '0 auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 700, color: '#bbb', letterSpacing: '.08em' }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#D91636" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="2" y1="12" x2="22" y2="12" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
              <span>{copy.langLabel}</span>
            </div>
            <select
              aria-label="Language Selector"
              value={lang}
              onChange={(e) => setLang(e.target.value as Language)}
              style={{
                background: '#1c1c26',
                color: '#fff',
                border: '1px solid rgba(255,255,255,0.2)',
                borderRadius: 8,
                padding: '6px 10px',
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.selectLabel}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {QUICK_LANGS.map((item) => {
              const active = lang === item.code;
              return (
                <button
                  key={item.code}
                  type="button"
                  onClick={() => setLang(item.code)}
                  style={{
                    padding: '6px 11px',
                    borderRadius: 999,
                    border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.14)'}`,
                    background: active ? '#D91636' : 'rgba(255,255,255,0.04)',
                    color: active ? '#fff' : '#ccc',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {item.native}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Form */}
      <form
        onSubmit={handleSubmit}
        style={{
          padding: '22px 16px 40px',
          display: 'flex',
          flexDirection: 'column',
          gap: 20,
          maxWidth: 560,
          margin: '0 auto',
        }}
      >
        {/* SECTION 1: WHO IS VISITING */}
        <section
          style={{
            background: '#13131b',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 16,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ fontFamily: "'Bebas Neue'", fontSize: 19, letterSpacing: '.06em', color: '#D91636' }}>
            {copy.stepBasic}
          </div>

          <div>
            <label style={{ ...labelStyle, color: '#ff6b7f' }}>{copy.fullNameLabel}</label>
            <input
              type="text"
              placeholder={copy.fullNamePlaceholder}
              value={form.patient_name}
              onChange={(e) => setForm((f) => ({ ...f, patient_name: e.target.value }))}
              required
              style={inputStyle}
            />
          </div>

          <div>
            <label style={{ ...labelStyle, color: '#ff6b7f' }}>{copy.phoneLabel}</label>
            <input
              type="tel"
              inputMode="numeric"
              pattern="[0-9]{10}"
              maxLength={10}
              placeholder={copy.phonePlaceholder}
              value={form.patient_phone}
              onChange={(e) =>
                setForm((f) => ({ ...f, patient_phone: e.target.value.replace(/\D/g, '').slice(0, 10) }))
              }
              required
              style={inputStyle}
            />
          </div>

          {/* Age quick tap + numeric */}
          <div>
            <label style={labelStyle}>{copy.ageLabel}</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {ageBracketOptions.map((b) => {
                const selected = form.patient_age === b.age;
                return (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, patient_age: b.age }))}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: `1px solid ${selected ? '#30d158' : 'rgba(255,255,255,0.12)'}`,
                      background: selected ? 'rgba(48,209,88,0.16)' : '#1a1a24',
                      color: selected ? '#30d158' : '#ccc',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {b.label}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="number"
                min={0}
                max={120}
                inputMode="numeric"
                placeholder={copy.agePlaceholder}
                value={form.patient_age}
                onChange={(e) => setForm((f) => ({ ...f, patient_age: e.target.value.slice(0, 3) }))}
                style={{ ...inputStyle, width: 120 }}
              />
              <button
                type="button"
                onClick={() => setShowDob((v) => !v)}
                style={{
                  background: 'none',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: 10,
                  color: '#aaa',
                  padding: '10px 12px',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {copy.dobToggle}
              </button>
            </div>
            {showDob && (
              <div style={{ marginTop: 10 }}>
                <label style={labelStyle}>{copy.dobLabel}</label>
                <input
                  type="date"
                  value={form.patient_dob}
                  onChange={(e) => handleDobChange(e.target.value)}
                  style={{ ...inputStyle, colorScheme: 'dark' }}
                />
              </div>
            )}
          </div>

          {/* Gender Big Tap Buttons */}
          <div>
            <label style={labelStyle}>{copy.genderLabel}</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {[
                { val: 'Male', label: copy.genderMale },
                { val: 'Female', label: copy.genderFemale },
                { val: 'Other', label: copy.genderOther },
              ].map((g) => {
                const active = form.patient_gender === g.val;
                return (
                  <button
                    key={g.val}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, patient_gender: g.val }))}
                    style={{
                      padding: '12px 10px',
                      borderRadius: 12,
                      border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.12)'}`,
                      background: active ? 'rgba(217,22,54,0.16)' : '#1a1a24',
                      color: active ? '#fff' : '#bbb',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 14,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {g.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* SECTION 2: VISUAL SYMPTOM CARDS + VOICE + SMART CLASSIFIER */}
        <section
          style={{
            background: '#13131b',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 16,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ fontFamily: "'Bebas Neue'", fontSize: 19, letterSpacing: '.06em', color: '#D91636' }}>
            {copy.stepIssue}
          </div>

          {/* Emergency Big Switch */}
          <button
            type="button"
            onClick={() => setForm((f) => ({ ...f, emergency: !f.emergency }))}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '12px 14px',
              borderRadius: 12,
              border: `1px solid ${form.emergency ? '#ff3b30' : 'rgba(255,59,48,0.35)'}`,
              background: form.emergency ? 'rgba(255,59,48,0.18)' : 'rgba(255,59,48,0.06)',
              color: '#fff',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#ff453a" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <div>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, color: '#ff8a80' }}>
                  {copy.emergencyToggleTitle}
                </div>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: '#bbb', marginTop: 2 }}>
                  {copy.emergencyToggleDesc}
                </div>
              </div>
            </div>
            <span
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                background: form.emergency ? '#ff3b30' : 'rgba(255,255,255,0.1)',
                fontFamily: "'Space Grotesk'",
                fontSize: 11,
                fontWeight: 800,
                flexShrink: 0,
              }}
            >
              {form.emergency ? 'ON' : 'OFF'}
            </span>
          </button>

          <div>
            <div style={{ fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 4 }}>
              {copy.symptomSectionTitle}
            </div>
            <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: '#999', marginBottom: 10 }}>
              {copy.symptomSectionHint}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 9 }}>
              {SYMPTOM_CARDS.map((card) => {
                const active = selectedSymptoms.includes(card.key);
                const labelObj = copy.symptoms[card.key];
                return (
                  <button
                    key={card.key}
                    type="button"
                    data-symptom-card={card.key}
                    onClick={() => toggleSymptom(card.key)}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: '11px 11px',
                      borderRadius: 12,
                      border: `1px solid ${active ? card.accent : 'rgba(255,255,255,0.1)'}`,
                      background: active ? 'rgba(255,255,255,0.09)' : '#1a1a24',
                      color: '#fff',
                      textAlign: 'left',
                      cursor: 'pointer',
                      boxShadow: active ? `0 0 0 1px ${card.accent}` : 'none',
                      transition: 'all 0.15s',
                    }}
                  >
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 10,
                        background: 'rgba(255,255,255,0.06)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <SymptomIcon id={card.key} color={card.accent} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12.5, fontWeight: 700, lineHeight: 1.25 }}>
                        {labelObj.title}
                      </div>
                      <div style={{ fontFamily: "'Space Grotesk'", fontSize: 10.5, color: '#999', marginTop: 3, lineHeight: 1.25 }}>
                        {labelObj.sub}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Voice Mic + Free Text */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
              <label style={{ ...labelStyle, marginBottom: 0 }}>{copy.complaintLabel}</label>
              <button
                type="button"
                onClick={toggleSpeechInput}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 999,
                  border: `1px solid ${listening ? '#30d158' : 'rgba(217,22,54,0.5)'}`,
                  background: listening ? 'rgba(48,209,88,0.18)' : 'rgba(217,22,54,0.14)',
                  color: listening ? '#30d158' : '#ff8a9e',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="23" />
                </svg>
                <span>{listening ? copy.listeningBtn : copy.speakBtn}</span>
              </button>
            </div>
            <textarea
              placeholder={copy.complaintPlaceholder}
              value={form.chief_complaint}
              onChange={(e) => setForm((f) => ({ ...f, chief_complaint: e.target.value }))}
              rows={3}
              style={{ ...inputStyle, resize: 'none', lineHeight: 1.5 }}
            />
          </div>

          {/* Live Smart Classifier Card */}
          <div
            data-testid="live-classifier-card"
            style={{
              background: classification
                ? classification.is_emergency
                  ? 'rgba(255,59,48,0.1)'
                  : 'rgba(48,209,88,0.08)'
                : 'rgba(255,255,255,0.03)',
              border: `1px solid ${
                classification
                  ? classification.is_emergency
                    ? 'rgba(255,59,48,0.45)'
                    : 'rgba(48,209,88,0.35)'
                  : 'rgba(255,255,255,0.1)'
              }`,
              borderRadius: 12,
              padding: 14,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800, color: '#fff', letterSpacing: '.06em' }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={classification ? '#30d158' : '#888'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2L2 7l10 5 10-5-10-5z" />
                  <path d="M2 17l10 5 10-5" />
                  <path d="M2 12l10 5 10-5" />
                </svg>
                <span>{copy.classifierCardTitle}</span>
              </div>
              {classification && (
                <span
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 10,
                    fontWeight: 800,
                    padding: '3px 8px',
                    borderRadius: 999,
                    background: classification.is_emergency ? '#ff3b30' : '#30d158',
                    color: classification.is_emergency ? '#fff' : '#000',
                  }}
                >
                  {classification.is_emergency ? copy.classifierUrgencyHigh : copy.classifierUrgencyStd}
                </span>
              )}
            </div>

            {classifying ? (
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: '#aaa' }}>
                {copy.classifierAnalyzing}
              </div>
            ) : classification ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 15, fontWeight: 700, color: '#fff' }}>
                  {copy.classifierDeptLabel}: {classification.department_name}
                </div>
                {classification.recommended_doctor && (
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12.5, color: '#30d158' }}>
                    {copy.classifierDoctorLabel}: {classification.recommended_doctor.name} ({classification.recommended_doctor.room_number})
                  </div>
                )}
                {classification.matched_terms && classification.matched_terms.length > 0 && (
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: '#999' }}>
                    Detected keywords: {classification.matched_terms.slice(0, 4).join(', ')}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: '#888', lineHeight: 1.4 }}>
                {copy.classifierHint}
              </div>
            )}
          </div>
        </section>

        {/* SECTION 3: DEPARTMENT, VILLAGE/AREA & BLOOD GROUP */}
        <section
          style={{
            background: '#13131b',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 16,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ fontFamily: "'Bebas Neue'", fontSize: 19, letterSpacing: '.06em', color: '#D91636' }}>
            {copy.stepExtra}
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <label style={{ ...labelStyle, marginBottom: 0 }}>{copy.deptLabel}</label>
              {classification && !manualDeptOverride && (
                <span
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 10,
                    fontWeight: 700,
                    color: '#30d158',
                    background: 'rgba(48,209,88,0.12)',
                    padding: '2px 7px',
                    borderRadius: 999,
                  }}
                >
                  {copy.deptAutoBadge}
                </span>
              )}
            </div>
            <select
              value={form.department_id}
              onChange={(e) => {
                setManualDeptOverride(Boolean(e.target.value));
                setForm((f) => ({ ...f, department_id: e.target.value }));
              }}
              style={{ ...inputStyle, cursor: 'pointer' }}
            >
              <option value="">{copy.deptAutoOption}</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label style={labelStyle}>{copy.areaLabel}</label>
            <input
              type="text"
              placeholder={copy.areaPlaceholder}
              value={form.address_area}
              onChange={(e) => setForm((f) => ({ ...f, address_area: e.target.value }))}
              style={inputStyle}
            />
          </div>

          <div>
            <label style={labelStyle}>{copy.bloodGroupLabel}</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, blood_group: '' }))}
                style={{
                  padding: '7px 11px',
                  borderRadius: 8,
                  border: `1px solid ${form.blood_group === '' ? '#D91636' : 'rgba(255,255,255,0.12)'}`,
                  background: form.blood_group === '' ? 'rgba(217,22,54,0.16)' : '#1a1a24',
                  color: form.blood_group === '' ? '#fff' : '#aaa',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {copy.bloodUnknown}
              </button>
              {BLOOD_GROUPS.map((bg) => {
                const active = form.blood_group === bg;
                return (
                  <button
                    key={bg}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, blood_group: bg }))}
                    style={{
                      padding: '7px 11px',
                      borderRadius: 8,
                      border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.12)'}`,
                      background: active ? 'rgba(217,22,54,0.16)' : '#1a1a24',
                      color: active ? '#fff' : '#ccc',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {bg}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {error && (
          <div
            style={{
              background: 'rgba(217,22,54,0.12)',
              border: '1px solid rgba(217,22,54,0.45)',
              borderRadius: 10,
              padding: '12px 16px',
              fontFamily: "'Space Grotesk'",
              fontSize: 14,
              color: '#ff8a9e',
            }}
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          style={{
            padding: '18px',
            background: submitting ? 'rgba(217,22,54,0.4)' : '#D91636',
            color: '#fff',
            border: 'none',
            borderRadius: 14,
            fontFamily: "'Space Grotesk'",
            fontSize: 18,
            fontWeight: 700,
            letterSpacing: '.04em',
            cursor: submitting ? 'wait' : 'pointer',
            boxShadow: '0 8px 24px rgba(217,22,54,0.35)',
            transition: 'all 0.2s',
          }}
        >
          {submitting ? copy.submittingBtn : copy.submitBtn}
        </button>

        <p style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: '#777', textAlign: 'center', lineHeight: 1.5, margin: 0 }}>
          {copy.footerHint}
        </p>
      </form>
    </div>
  );
}

export default function MobileFormPage() {
  return (
    <Suspense
      fallback={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '100vh',
            background: '#0a0a0f',
          }}
        >
          <span style={{ color: '#666', fontFamily: "'Space Grotesk'" }}>Loading...</span>
        </div>
      }
    >
      <MobileFormContent />
    </Suspense>
  );
}
