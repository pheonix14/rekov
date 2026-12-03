'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useGesture } from '@/contexts/GestureContext';
import { DocumentScannerModal, DocumentScanResult } from './DocumentScannerModal';

export interface ScanAutofillBadge {
  documentType?: string | null;
  matchedDoctorName?: string | null;
  matchedDeptName?: string | null;
  matchedDoctorDb?: boolean;
  matchedDepartmentDb?: boolean;
}

interface PatientIdentityProps {
  name: string;
  phone: string;
  onChange: (field: 'name' | 'phone', value: string) => void;
  phoneSkipped?: boolean;
  onSkipPhone?: (skip: boolean) => void;
  scanAutofill?: ScanAutofillBadge | null;
  onSubmit?: () => void;
}

// ── QWERTY rows ───────────────────────────────────────────────────────────────
const QWERTY_ROWS = [
  ['Q','W','E','R','T','Y','U','I','O','P'],
  ['A','S','D','F','G','H','J','K','L'],
  ['Z','X','C','V','B','N','M'],
];
const NUMPAD_ROWS = [
  ['1','2','3'],
  ['4','5','6'],
  ['7','8','9'],
  ['CLR','0','⌫'],
];

export const PatientIdentity: React.FC<PatientIdentityProps> = ({
  name,
  phone,
  onChange,
  phoneSkipped = false,
  onSkipPhone,
  scanAutofill = null,
  onSubmit,
}) => {
  const { enabled: gestureEnabled } = useGesture();

  // Active field defaults to 'name' so user can start typing immediately
  const [activeField, setActiveField] = useState<'name' | 'phone'>('name');
  const [listening, setListening] = useState(false);
  const [liveText, setLiveText] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanSummary, setScanSummary] = useState<string | null>(null);
  const recognitionRef = useRef<any>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const rightInputRef = useRef<HTMLInputElement | null>(null);
  const activeFieldRef = useRef<'name' | 'phone'>('name');
  const nameRef = useRef<string>(name);
  const phoneRef = useRef<string>(phone);
  const phoneSkippedRef = useRef<boolean>(phoneSkipped);
  const onChangeRef = useRef(onChange);
  const onSubmitRef = useRef(onSubmit);
  activeFieldRef.current = activeField;
  nameRef.current = name;
  phoneRef.current = phone;
  phoneSkippedRef.current = phoneSkipped;
  onChangeRef.current = onChange;
  onSubmitRef.current = onSubmit;

  const focusField = useCallback((field: 'name' | 'phone', preferRight = false) => {
    setActiveField(field);
    activeFieldRef.current = field;
    if (typeof window !== 'undefined') {
      requestAnimationFrame(() => {
        if (preferRight && rightInputRef.current) {
          rightInputRef.current.focus();
          return;
        }
        if (field === 'name') nameInputRef.current?.focus();
        else phoneInputRef.current?.focus();
      });
    }
  }, []);

  // ── Voice: continuous keep-alive until field loses focus ──────────────────
  const startVoice = (field: 'name' | 'phone') => {
    if (typeof window === 'undefined') return;
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { alert('Use Chrome or Edge for voice input.'); return; }
    if (recognitionRef.current) { recognitionRef.current.abort(); }

    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-IN';
    recognitionRef.current = rec;
    setListening(true);
    setLiveText('');

    rec.onresult = (e: any) => {
      let interim = '';
      let finalText = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript.trim();
        if (e.results[i].isFinal) finalText += t + ' ';
        else interim = t;
      }
      setLiveText(interim);

      if (finalText) {
        const textToProcess = finalText.trim();
        const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
        
        fetch(`${apiUrl}/ai/parse_identity`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: textToProcess, field })
        })
        .then(res => res.json())
        .then(data => {
          if (data && data.extracted) {
            onChange(field, data.extracted);
          }
        })
        .catch(err => {
          console.error("Parse identity error:", err);
          // Fallback basic logic
          const words = textToProcess.split(/\s+/);
          if (field === 'name') {
            let cur = name;
            for (const w of words) {
              const low = w.toLowerCase();
              if (low === 'backspace' || low === 'delete') cur = cur.slice(0, -1);
              else if (low === 'clear' || low === 'clear all') cur = '';
              else if (low === 'space') cur += ' ';
              else cur += w.length === 1 ? w.toUpperCase() : w + ' ';
            }
            onChange('name', cur.trimEnd());
          } else {
            let cur = phone.replace(/\D/g, '').slice(0, 10);
            for (const w of words) {
              const low = w.toLowerCase();
              if (low === 'backspace' || low === 'delete') cur = cur.slice(0, -1);
              else if (low === 'clear' || low === 'clear all') cur = '';
              else cur = (cur + w.replace(/\D/g, '')).slice(0, 10);
            }
            onChange('phone', cur);
          }
        });
        setLiveText('');
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => {
      // Auto restart while field is still active (keeps listening)
      if (recognitionRef.current === rec && activeField === field) {
        try { rec.start(); } catch { setListening(false); }
      } else {
        setListening(false);
      }
    };
    try { rec.start(); } catch { setListening(false); }
  };

  const stopVoice = () => {
    if (recognitionRef.current) { recognitionRef.current.abort(); recognitionRef.current = null; }
    setListening(false);
    setLiveText('');
  };

  // Stop voice when activeField changes
  useEffect(() => {
    stopVoice();
  }, [activeField]);

  // ── Keyboard key press handler ───────────────────────────────────────────
  const pressKey = useCallback((key: string) => {
    const field = activeFieldRef.current;
    const cur = field === 'name' ? nameRef.current : phoneRef.current;
    let nextVal = cur;
    if (key === '⌫') {
      nextVal = cur.slice(0, -1);
    } else if (key === 'CLR' || key === 'CLEAR') {
      nextVal = '';
    } else if (key === 'SPACE') {
      nextVal = cur + ' ';
    } else {
      nextVal = cur + key;
    }
    if (field === 'phone') {
      nextVal = nextVal.replace(/\D/g, '').slice(0, 10);
      phoneRef.current = nextVal;
      if (nextVal.length > 0 && phoneSkipped) {
        onSkipPhone?.(false);
      }
    } else {
      nameRef.current = nextVal;
    }
    onChangeRef.current(field, nextVal);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('kiosk-screen-update', {
          detail: {
            page: window.location.pathname,
            step: 'Step 1: Patient Identity',
            active_field: field,
            typing_value: nextVal,
            patient_name: field === 'name' ? nextVal : nameRef.current,
            patient_phone: field === 'phone' ? nextVal : phoneRef.current,
          },
        })
      );
    }
  }, [onSkipPhone, phoneSkipped]);

  // ── Physical Keyboard Support & Initial Name Input Focus ─────────────────
  useEffect(() => {
    if (typeof window === 'undefined') return;
    requestAnimationFrame(() => {
      if (!document.querySelector('[role="dialog"], [data-floating-board="true"]')) {
        nameInputRef.current?.focus();
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      // Never intercept keys typed inside inputs, overlays, FloatingBoard, or Document Scanner
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (
        e.target instanceof Element &&
        (e.target.closest('[role="dialog"], [data-floating-board="true"], aside[aria-label="24/7 Voice AI Assistant Overlay"]') ||
          (e.target as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[data-floating-board="true"], [role="dialog"][aria-label="Scan Document"]')) {
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        pressKey('⌫');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const phoneReady = phoneSkippedRef.current || /^\d{10}$/.test(phoneRef.current.trim());
        if (activeFieldRef.current === 'name' && !phoneReady) {
          focusField('phone');
        } else if (nameRef.current.trim() && phoneReady) {
          onSubmitRef.current?.();
        }
      } else if (e.key === ' ' || e.key === 'Spacebar') {
        if (activeFieldRef.current === 'name') {
          e.preventDefault();
          pressKey('SPACE');
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        focusField(activeFieldRef.current === 'name' ? 'phone' : 'name');
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (activeFieldRef.current === 'name') {
          if (/^[a-zA-Z\u0900-\u097F0-9\s.'-]$/.test(e.key)) {
            e.preventDefault();
            pressKey(e.key);
          }
        } else if (activeFieldRef.current === 'phone') {
          if (/^[0-9]$/.test(e.key)) {
            e.preventDefault();
            pressKey(e.key);
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [focusField, pressKey]);

  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>, source: 'left' | 'right') => {
      e.stopPropagation();
      if (e.key === 'Tab') {
        e.preventDefault();
        focusField(activeFieldRef.current === 'name' ? 'phone' : 'name', source === 'right');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const phoneReady = phoneSkippedRef.current || /^\d{10}$/.test(phoneRef.current.trim());
        if (activeFieldRef.current === 'name' && !phoneReady) {
          focusField('phone', source === 'right');
        } else if (nameRef.current.trim() && phoneReady) {
          onSubmitRef.current?.();
        }
      }
    },
    [focusField]
  );

  // ── Styles ────────────────────────────────────────────────────────────────
  const inputStyle: React.CSSProperties = {
    width: '100%',
    background: 'transparent',
    fontSize: 'clamp(18px, 1.8vw, 22px)',
    fontWeight: 700,
    color: 'var(--text-primary)',
    outline: 'none',
    border: 'none',
    fontFamily: "'Space Grotesk', sans-serif",
    letterSpacing: '0.04em',
    flex: 1,
    minWidth: 0,
  };

  const fieldWrap: React.CSSProperties = {
    background: 'rgba(12, 13, 18, 0.94)',
    border: '1.5px solid rgba(255, 255, 255, 0.18)',
    borderRadius: 14,
    padding: '12px 18px',
    marginBottom: 10,
    cursor: 'pointer',
    backdropFilter: 'blur(16px)',
    WebkitBackdropFilter: 'blur(16px)',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.6)',
    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
    position: 'relative',
  };

  const fieldWrapActive: React.CSSProperties = {
    ...fieldWrap,
    borderColor: '#D91636',
    background: 'rgba(217, 22, 54, 0.08)',
    boxShadow: '0 0 24px rgba(217, 22, 54, 0.25), inset 0 0 12px rgba(217, 22, 54, 0.06)',
    transform: 'translateY(-1px)',
  };

  const micBtn = (active: boolean): React.CSSProperties => ({
    width: 44,
    height: 44,
    borderRadius: '50%',
    background: active ? 'rgba(217,22,54,0.25)' : 'rgba(255,255,255,0.06)',
    border: `2px solid ${active ? '#D91636' : 'rgba(255,255,255,0.15)'}`,
    color: active ? '#D91636' : 'var(--text-secondary)',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    transition: 'all 0.25s ease',
    boxShadow: active ? '0 0 16px rgba(217,22,54,0.6)' : 'none',
    animation: active ? 'micPulse 1.2s ease-in-out infinite' : 'none',
  });

  const kbKeyStyle: React.CSSProperties = {
    height: '100%',
    borderRadius: 10,
    background: 'rgba(22, 23, 30, 0.95)',
    border: '1.5px solid rgba(255, 255, 255, 0.2)',
    boxShadow: '0 3px 8px rgba(0, 0, 0, 0.5)',
    color: '#fff',
    fontSize: 'clamp(20px, 1.8vw, 26px)',
    fontWeight: 700,
    fontFamily: "'Space Grotesk', sans-serif",
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    transition: 'all 0.12s cubic-bezier(0.2, 0, 0, 1)',
    userSelect: 'none',
    touchAction: 'manipulation',
  };

  const isName = activeField === 'name';

  return (
    <div style={{
      display: 'flex',
      flexWrap: 'wrap',
      gap: 32,
      alignItems: 'stretch',
      width: '100%',
    }}>
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes micPulse {
          0%, 100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(217,22,54,0.6); }
          50% { transform: scale(1.08); box-shadow: 0 0 0 8px rgba(217,22,54,0); }
        }
        @keyframes kbViewFade {
          0% { opacity: 0; transform: translateY(6px) scale(0.99); }
          100% { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes cursorBlink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0; }
        }
        .kb-view-animated {
          animation: kbViewFade 0.22s cubic-bezier(0.2, 0, 0, 1) forwards;
        }
        .kb-key {
          transition: all 0.12s cubic-bezier(0.2, 0, 0, 1) !important;
          user-select: none;
          -webkit-user-select: none;
        }
        .kb-key:hover {
          background: rgba(217, 22, 54, 0.22) !important;
          border-color: rgba(217, 22, 54, 0.7) !important;
          color: #fff !important;
          transform: translateY(-2px);
          box-shadow: 0 6px 16px rgba(217, 22, 54, 0.35);
        }
        .kb-key:active {
          transform: translateY(2px) scale(0.95) !important;
          background: rgba(217, 22, 54, 0.5) !important;
          border-color: #D91636 !important;
          box-shadow: 0 0 22px rgba(217, 22, 54, 0.6) !important;
        }
        .smooth-cursor {
          width: 2px;
          height: 22px;
          background-color: #D91636;
          display: inline-block;
          margin-left: 4px;
          animation: cursorBlink 0.9s ease-in-out infinite;
          box-shadow: 0 0 8px rgba(217, 22, 54, 0.8);
          vertical-align: middle;
        }
        .abha-card-btn {
          transition: all 0.25s ease;
        }
        .abha-card-btn:hover {
          background: rgba(217, 22, 54, 0.12) !important;
          border-color: #D91636 !important;
          transform: translateY(-1px);
        }
      `}} />

      {/* ── LEFT COLUMN: FORM (Stretches Left) ── */}
      <div style={{
        flex: '1 1 360px',
        maxWidth: 500,
        minWidth: 300,
        background: 'rgba(255,255,255,0.04)',
        border: '1px solid var(--border-color)',
        padding: '14px 20px',
        borderRadius: 20,
        boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
        backdropFilter: 'blur(12px)',
      }}>

        {/* ── Header ── */}
        <div style={{ textAlign: 'center', marginBottom: 8 }}>
          <div style={{
            width: 38,
            height: 38,
            borderRadius: '50%',
            background: 'var(--text-primary)',
            margin: '0 auto 8px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 0 20px rgba(255,255,255,0.2)'
          }}>
            <span style={{ fontSize: 19, color: 'var(--bg-main)' }}>{'◈'}</span>
          </div>
          <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 26, color: 'var(--text-primary)', letterSpacing: '.06em', margin: 0 }}>
            PATIENT DETAILS
          </h2>
          <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.2vw, 15px)', color: 'var(--text-secondary)', marginTop: 4 }}>
            Enter your information to begin check-in.
          </p>
        </div>

        {/* ── VOICE COMMAND HELP PANEL (left side, only when listening) ── */}
        {listening && activeField && (
          <div style={{
            position: 'fixed', left: 20, top: '50%', transform: 'translateY(-50%)',
            zIndex: 1000, display: 'flex', flexDirection: 'column', gap: 10,
            background: 'rgba(10,10,15,0.97)', border: '1px solid rgba(217,22,54,0.4)',
            borderRadius: 16, padding: '20px 16px', minWidth: 170,
            boxShadow: '0 8px 40px rgba(0,0,0,0.85)',
          }}>
            <p style={{ fontFamily: "'Bebas Neue'", fontSize: 18, color: '#D91636', letterSpacing: '.1em', margin: '0 0 6px' }}>
              VOICE COMMANDS
            </p>
            {[
              { cmd: 'BACKSPACE', desc: 'Delete last char' },
              { cmd: 'CLEAR ALL', desc: 'Wipe the field' },
              ...(activeField === 'name' ? [
                { cmd: 'A B C...', desc: 'Spell letters' },
                { cmd: 'SPACE', desc: 'Add a space' },
              ] : [
                { cmd: '9 8 7...', desc: 'Say digits' },
              ]),
            ].map(({ cmd, desc }) => (
              <div key={cmd} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: 8, marginBottom: 2 }}>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: '#fff', fontWeight: 700 }}>{cmd}</div>
                <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'var(--text-secondary)' }}>{desc}</div>
              </div>
            ))}
            <button onClick={stopVoice} style={{
              marginTop: 8, padding: '10px 0', borderRadius: 8,
              background: 'rgba(217,22,54,0.2)', border: '1px solid #D91636',
              color: '#D91636', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 13, cursor: 'pointer',
              transition: 'all 0.2s ease',
            }}>STOP</button>
          </div>
        )}

        {/* ── Fields Group ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          {/* ── Name Field ── */}
          <div
            style={activeField === 'name' ? fieldWrapActive : fieldWrap}
            onClick={() => focusField('name')}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <label style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(12px, 1.2vw, 14px)', color: '#D91636', letterSpacing: '.12em', textTransform: 'uppercase', fontWeight: 700 }}>
                FULL NAME
              </label>
              {activeField === 'name' && (
                <span style={{ fontSize: 11, color: '#D91636', fontFamily: "'Space Grotesk'", fontWeight: 700, letterSpacing: '.06em' }}>
                  ACTIVE
                </span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <input
                ref={nameInputRef}
                type="text"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="e.g. Jane Doe"
                value={name}
                onChange={e => onChange('name', e.target.value)}
                onKeyDown={e => handleInputKeyDown(e, 'left')}
                onFocus={() => setActiveField('name')}
                style={inputStyle}
              />
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  focusField('name');
                  listening && activeField === 'name' ? stopVoice() : startVoice('name');
                }}
                style={micBtn(listening && activeField === 'name')}
                title="Tap to start voice recognition"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="2" width="6" height="11" rx="3"/>
                  <path d="M5 10v2a7 7 0 0 0 14 0v-2"/>
                  <line x1="12" y1="19" x2="12" y2="22"/>
                  <line x1="8" y1="22" x2="16" y2="22"/>
                </svg>
              </button>
            </div>
            {listening && activeField === 'name' && (
              <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#D91636', display: 'inline-block', animation: 'micPulse 1.2s infinite' }} />
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: '#D91636', fontWeight: 700 }}>
                  {liveText ? `"${liveText}"` : 'Listening... spell letters or say a name'}
                </span>
              </div>
            )}
          </div>

          {/* ── Phone Field ── */}
          <div
            style={activeField === 'phone' ? fieldWrapActive : fieldWrap}
            onClick={() => focusField('phone')}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 }}>
              <label style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(12px, 1.2vw, 14px)', color: '#D91636', letterSpacing: '.12em', textTransform: 'uppercase', fontWeight: 700 }}>
                PHONE NUMBER
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {onSkipPhone && (
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      const nextSkip = !phoneSkipped;
                      onSkipPhone(nextSkip);
                      focusField(nextSkip ? 'name' : 'phone');
                    }}
                    style={{
                      padding: '3px 9px',
                      borderRadius: 999,
                      border: phoneSkipped
                        ? '1px solid rgba(48, 209, 88, 0.55)'
                        : '1px solid rgba(255, 255, 255, 0.24)',
                      background: phoneSkipped ? 'rgba(48, 209, 88, 0.14)' : 'rgba(255, 255, 255, 0.06)',
                      color: phoneSkipped ? '#86efac' : 'rgba(255, 255, 255, 0.8)',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 10.5,
                      fontWeight: 700,
                      letterSpacing: '.06em',
                      textTransform: 'uppercase',
                      cursor: 'pointer',
                    }}
                  >
                    {phoneSkipped ? 'SKIPPED • TAP TO ENTER' : 'SKIP NUMBER'}
                  </button>
                )}
                {phone.length > 0 && (
                  <span style={{ fontSize: 11, color: phone.replace(/\D/g, '').length === 10 ? '#10B981' : '#F59E0B', fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>
                    {phone.replace(/\D/g, '').length}/10
                  </span>
                )}
                {activeField === 'phone' && (
                  <span style={{ fontSize: 11, color: '#D91636', fontFamily: "'Space Grotesk'", fontWeight: 700, letterSpacing: '.06em' }}>
                    ACTIVE
                  </span>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <input
                ref={phoneInputRef}
                type="tel"
                inputMode="numeric"
                pattern="[0-9]{10}"
                maxLength={10}
                placeholder={phoneSkipped ? 'Phone number skipped (optional)' : '10-digit mobile number'}
                value={phone}
                onChange={e => {
                  const clean = e.target.value.replace(/\D/g, '').slice(0, 10);
                  if (clean && phoneSkipped) onSkipPhone?.(false);
                  onChange('phone', clean);
                }}
                onKeyDown={e => handleInputKeyDown(e, 'left')}
                onFocus={() => {
                  if (phoneSkipped) onSkipPhone?.(false);
                  setActiveField('phone');
                }}
                style={{
                  ...inputStyle,
                  opacity: phoneSkipped && !phone ? 0.55 : 1,
                }}
              />
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  if (phoneSkipped) onSkipPhone?.(false);
                  focusField('phone');
                  listening && activeField === 'phone' ? stopVoice() : startVoice('phone');
                }}
                style={micBtn(listening && activeField === 'phone')}
                title="Tap to start voice recognition"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="2" width="6" height="11" rx="3"/>
                  <path d="M5 10v2a7 7 0 0 0 14 0v-2"/>
                  <line x1="12" y1="19" x2="12" y2="22"/>
                  <line x1="8" y1="22" x2="16" y2="22"/>
                </svg>
              </button>
            </div>
            {listening && activeField === 'phone' && (
              <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#D91636', display: 'inline-block', animation: 'micPulse 1.2s infinite' }} />
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: '#D91636', fontWeight: 700 }}>
                  {liveText ? `"${liveText}"` : 'Listening... say each digit slowly'}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* ── Scan Document ── */}
        <button
          type="button"
          className="abha-card-btn"
          onClick={() => setScannerOpen(true)}
          style={{
            marginTop: 8,
            padding: '11px 16px',
            border: '1.5px dashed rgba(217, 22, 54, 0.5)',
            background: scanSummary ? 'rgba(48, 209, 88, 0.08)' : 'rgba(217, 22, 54, 0.06)',
            borderColor: scanSummary ? 'rgba(48, 209, 88, 0.55)' : 'rgba(217, 22, 54, 0.5)',
            borderRadius: 12,
            textAlign: 'center',
            cursor: 'pointer',
            width: '100%',
          }}
        >
          <p style={{
            fontFamily: "'Space Grotesk'",
            fontSize: 'clamp(13px, 1.2vw, 15px)',
            color: scanSummary ? '#30d158' : '#D91636',
            fontWeight: 700,
            letterSpacing: '.08em',
            margin: 0
          }}>
            {scanSummary ? `SCANNED: ${scanSummary.toUpperCase()} • RESCAN DOCUMENT` : 'SCAN DOCUMENT'}
          </p>
          {scanAutofill && (scanAutofill.matchedDeptName || scanAutofill.matchedDoctorName) && (
            <p style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 11.5,
              color: '#86efac',
              fontWeight: 600,
              margin: '4px 0 0',
              letterSpacing: '.03em',
            }}>
              DB AUTO-FILL READY:
              {scanAutofill.matchedDeptName ? ` ${scanAutofill.matchedDeptName}` : ''}
              {scanAutofill.matchedDoctorName ? ` • ${scanAutofill.matchedDoctorName}` : ''}
            </p>
          )}
        </button>

        <DocumentScannerModal
          isOpen={scannerOpen}
          onClose={() => {
            setScannerOpen(false);
            if (!nameRef.current.trim()) {
              focusField('name');
            }
          }}
          onScanApplied={(scanRes: DocumentScanResult) => {
            if (scanRes.patient_name) onChange('name', scanRes.patient_name);
            if (scanRes.phone) onChange('phone', scanRes.phone);
            const parts = [scanRes.document_type || 'Document'];
            if (scanRes.department_name) parts.push(scanRes.department_name);
            if (scanRes.matched_doctor_db && scanRes.doctor_name) parts.push(scanRes.doctor_name);
            setScanSummary(parts.join(' • '));
          }}
        />
      </div>

      {/* ── RIGHT COLUMN: ON-SCREEN KEYBOARD (Stretches Right) ── */}
      <div style={{
        flex: '1.3 1 380px',
        minWidth: 320,
        padding: '16px 24px',
        background: 'rgba(10, 10, 15, 0.95)',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        borderRadius: 20,
        backdropFilter: 'blur(16px)',
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 16px 50px rgba(0, 0, 0, 0.6)',
        transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
      }}>
        {/* Active field toggle pills */}
        <div style={{ display: 'flex', gap: 12, marginBottom: 10, justifyContent: 'center' }}>
          {(['name', 'phone'] as const).map(f => {
            const active = activeField === f;
            return (
              <button
                type="button"
                key={f}
                onMouseDown={e => e.preventDefault()}
                onClick={() => focusField(f, true)}
                style={{
                  padding: '8px 28px',
                  borderRadius: 24,
                  background: active ? '#D91636' : 'rgba(255,255,255,0.06)',
                  border: `1.5px solid ${active ? '#D91636' : 'rgba(255,255,255,0.15)'}`,
                  color: active ? '#fff' : 'rgba(255,255,255,0.6)',
                  fontFamily: "'Space Grotesk'",
                  fontWeight: 700,
                  fontSize: 14,
                  cursor: 'pointer',
                  textTransform: 'uppercase',
                  letterSpacing: '.08em',
                  transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                  boxShadow: active ? '0 0 18px rgba(217, 22, 54, 0.45)' : 'none',
                  transform: active ? 'scale(1.03)' : 'scale(1)',
                }}
              >
                {f === 'name' ? 'Name' : 'Phone'}
              </button>
            );
          })}
        </div>

        {/* Interactive input synced with active field (works with mouse click/selection + external keyboard + virtual keypad) */}
        <div
          onClick={() => rightInputRef.current?.focus()}
          style={{
            background: 'rgba(255,255,255,0.04)',
            border: '1.5px solid rgba(255,255,255,0.16)',
            borderRadius: 12,
            padding: '10px 16px',
            marginBottom: 10,
            minHeight: 44,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'text',
            transition: 'border-color 0.25s ease',
          }}
        >
          <input
            ref={rightInputRef}
            type={activeField === 'phone' ? 'tel' : 'text'}
            inputMode={activeField === 'phone' ? 'numeric' : 'text'}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={activeField === 'phone' ? 10 : undefined}
            aria-label={activeField === 'name' ? 'Full Name' : '10-digit Mobile Number'}
            placeholder={activeField === 'name' ? 'Type your full name...' : 'Enter 10-digit mobile number...'}
            value={activeField === 'name' ? name : phone}
            onChange={e => {
              if (activeField === 'name') {
                onChange('name', e.target.value);
              } else {
                const clean = e.target.value.replace(/\D/g, '').slice(0, 10);
                if (clean && phoneSkipped) onSkipPhone?.(false);
                onChange('phone', clean);
              }
            }}
            onKeyDown={e => handleInputKeyDown(e, 'right')}
            onFocus={() => {
              if (activeField === 'phone' && phoneSkipped) onSkipPhone?.(false);
            }}
            style={{
              width: '100%',
              background: 'transparent',
              border: 'none',
              outline: 'none',
              fontFamily: "'Space Grotesk'",
              fontSize: 'clamp(17px, 1.5vw, 20px)',
              fontWeight: 700,
              color: '#fff',
              letterSpacing: '.05em',
              flex: 1,
              minWidth: 0,
            }}
          />
          <span style={{
            fontFamily: "'Space Grotesk', monospace",
            fontSize: 12,
            color: 'rgba(255,255,255,0.35)',
            textTransform: 'uppercase',
            letterSpacing: '.08em',
            flexShrink: 0,
            marginLeft: 12
          }}>
            {activeField === 'name' ? 'ALPHA' : 'NUMERIC'}
          </span>
        </div>

        {/* Animated Keyboard Container */}
        <div key={activeField} className="kb-view-animated" style={{ width: '100%', height: 300 }}>
          {isName ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', height: '100%' }}>
              {/* Row 1: 10 keys */}
              <div style={{ display: 'flex', gap: 8, width: '100%', flex: 1 }}>
                {QWERTY_ROWS[0].map(k => (
                  <button type="button" key={k} className="kb-key" onMouseDown={e => e.preventDefault()} onClick={() => pressKey(k)} style={{ ...kbKeyStyle, flex: 1 }}>
                    {k}
                  </button>
                ))}
              </div>

              {/* Row 2: 9 keys, indented for realistic QWERTY ergonomics */}
              <div style={{ display: 'flex', gap: 8, width: '100%', flex: 1, padding: '0 2.5%' }}>
                {QWERTY_ROWS[1].map(k => (
                  <button type="button" key={k} className="kb-key" onMouseDown={e => e.preventDefault()} onClick={() => pressKey(k)} style={{ ...kbKeyStyle, flex: 1 }}>
                    {k}
                  </button>
                ))}
              </div>

              {/* Row 3: 7 keys, indented */}
              <div style={{ display: 'flex', gap: 8, width: '100%', flex: 1, padding: '0 7.5%' }}>
                {QWERTY_ROWS[2].map(k => (
                  <button type="button" key={k} className="kb-key" onMouseDown={e => e.preventDefault()} onClick={() => pressKey(k)} style={{ ...kbKeyStyle, flex: 1 }}>
                    {k}
                  </button>
                ))}
              </div>

              {/* Row 4: SPACE, DELETE, CLEAR */}
              <div style={{ display: 'flex', gap: 8, width: '100%', flex: 1 }}>
                <button
                  type="button"
                  className="kb-key"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => pressKey('SPACE')}
                  style={{
                    ...kbKeyStyle,
                    flex: 4,
                    fontSize: 'clamp(16px, 1.4vw, 20px)',
                    letterSpacing: '.1em',
                  }}
                >
                  SPACE
                </button>
                <button
                  type="button"
                  className="kb-key"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => pressKey('⌫')}
                  style={{
                    ...kbKeyStyle,
                    flex: 2,
                    background: 'rgba(255, 80, 80, 0.15)',
                    borderColor: 'rgba(255, 80, 80, 0.4)',
                    color: '#ff6b6b',
                    fontSize: 'clamp(16px, 1.4vw, 20px)',
                  }}
                >
                  DELETE
                </button>
                <button
                  type="button"
                  className="kb-key"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => onChange('name', '')}
                  style={{
                    ...kbKeyStyle,
                    flex: 2,
                    background: 'rgba(217, 22, 54, 0.25)',
                    borderColor: 'rgba(217, 22, 54, 0.6)',
                    color: '#ff4d6d',
                    fontSize: 'clamp(16px, 1.4vw, 20px)',
                  }}
                >
                  CLEAR
                </button>
              </div>
            </div>
          ) : (
            // Numpad for Phone
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              width: '100%',
              maxWidth: 520,
              height: '100%',
              margin: '0 auto',
            }}>
              {NUMPAD_ROWS.map((row, ri) => (
                <div key={ri} style={{ display: 'flex', gap: 12, width: '100%', flex: 1 }}>
                  {row.map(k => (
                    <button
                      type="button"
                      key={k}
                      className="kb-key"
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => pressKey(k)}
                      style={{
                        ...kbKeyStyle,
                        flex: 1,
                        fontSize: k === 'CLR' ? 'clamp(14px, 1.3vw, 18px)' : 'clamp(28px, 2.5vw, 36px)',
                        letterSpacing: k === 'CLR' ? '.06em' : undefined,
                        ...(k === '⌫' ? {
                          background: 'rgba(255, 80, 80, 0.15)',
                          borderColor: 'rgba(255, 80, 80, 0.4)',
                          color: '#ff6b6b'
                        } : k === 'CLR' ? {
                          background: 'rgba(217, 22, 54, 0.14)',
                          borderColor: 'rgba(217, 22, 54, 0.45)',
                          color: '#fff'
                        } : {})
                      }}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              ))}
              <button
                type="button"
                className="kb-key"
                onMouseDown={e => e.preventDefault()}
                onClick={() => onChange('phone', '')}
                style={{
                  ...kbKeyStyle,
                  width: '100%',
                  height: 54,
                  background: 'rgba(217, 22, 54, 0.22)',
                  borderColor: 'rgba(217, 22, 54, 0.5)',
                  color: '#ff4d6d',
                  fontSize: 'clamp(16px, 1.4vw, 20px)',
                  letterSpacing: '.08em',
                }}
              >
                CLEAR ALL
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
