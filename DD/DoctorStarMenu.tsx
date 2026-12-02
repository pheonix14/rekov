'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { Doctor, QueueTicket } from '@/types';

export interface DoctorStarMenuProps {
  doctor: Doctor;
  isPresent: boolean;
  waitingCount: number;
  currentPatient: QueueTicket | null;
  supabaseConnected: boolean;
  isSyncing: boolean;
  loadingAction: boolean;
  onCallNext: () => void | Promise<void>;
  onMarkPresent: (ticketId: string) => void | Promise<void>;
  onMarkCompleted: (ticketId: string) => void | Promise<void>;
  onSendWhatsAppAlert: (ticketId: string) => void | Promise<void>;
  onTogglePresence: () => void | Promise<void>;
  onManualSync: () => void | Promise<void>;
  onRefreshBoard: () => void | Promise<void>;
  onJumpToQrScanner: () => void;
  onSignOut: () => void;
}

const QUICK_RX_SNIPPETS = [
  'Tab Paracetamol 650mg SOS + Hydration',
  'Warm saline gargles TID x 5 days',
  'CBC + CRP review in 3 days if fever persists',
];

export function DoctorStarMenu({
  doctor,
  isPresent,
  waitingCount,
  currentPatient,
  supabaseConnected,
  isSyncing,
  loadingAction,
  onCallNext,
  onMarkPresent,
  onMarkCompleted,
  onSendWhatsAppAlert,
  onTogglePresence,
  onManualSync,
  onRefreshBoard,
  onJumpToQrScanner,
  onSignOut,
}: DoctorStarMenuProps) {
  const [authorizedDoctor, setAuthorizedDoctor] = useState(false);
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Strict Doctor-Only visibility guard
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const role = localStorage.getItem('user_role');
    const uid = localStorage.getItem('user_id');
    const isDoc = role === 'DOCTOR' && Boolean(uid) && Boolean(doctor?.id);
    setAuthorizedDoctor(isDoc);
    if (isDoc && doctor?.id) {
      try {
        const saved = localStorage.getItem(`mediverse_dd_star_notes_${doctor.id}`) || '';
        setNotes(saved);
      } catch {
        // ignore storage errors
      }
    }
  }, [doctor?.id]);

  // Close menu on outside click or Escape key
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (!authorizedDoctor) {
    return null;
  }

  const handleNotesChange = (val: string) => {
    setNotes(val);
    try {
      if (doctor?.id) {
        localStorage.setItem(`mediverse_dd_star_notes_${doctor.id}`, val);
      }
    } catch {
      // ignore storage quota errors
    }
  };

  const handleCopySnippet = async (text: string, idx: number) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      // fallback to appending to doctor private scratchpad
    }
    const nextNotes = notes ? `${notes}\n${text}` : text;
    handleNotesChange(nextNotes);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  const actionBtnStyle: React.CSSProperties = {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '8px 10px',
    borderRadius: 8,
    background: 'rgba(255,255,255,0.04)',
    border: '1px solid rgba(255,255,255,0.1)',
    color: '#f2f2f7',
    fontFamily: "'Space Grotesk'",
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    textAlign: 'left',
  };

  return (
    <div
      ref={containerRef}
      data-testid="doctor-star-menu-root"
      style={{
        position: 'absolute',
        top: 14,
        left: 14,
        zIndex: 45,
        textAlign: 'left',
      }}
    >
      {/* Top-Left Doctor Star Trigger Button */}
      <button
        type="button"
        data-testid="doctor-star-menu-btn"
        aria-label="Doctor Star Menu"
        aria-expanded={open}
        title="Doctor-Only Star Menu"
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 7,
          padding: '7px 12px',
          borderRadius: 999,
          background: open ? 'rgba(255, 214, 10, 0.2)' : 'rgba(255, 214, 10, 0.1)',
          border: `1px solid ${open ? '#ffd60a' : 'rgba(255, 214, 10, 0.45)'}`,
          color: '#ffd60a',
          fontFamily: "'Space Grotesk'",
          fontSize: 11,
          fontWeight: 800,
          letterSpacing: '.06em',
          cursor: 'pointer',
          boxShadow: open ? '0 0 18px rgba(255, 214, 10, 0.25)' : '0 4px 14px rgba(0,0,0,0.35)',
          transition: 'all 0.2s',
        }}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill={open ? '#ffd60a' : 'none'}
          stroke="#ffd60a"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
        </svg>
        <span>STAR MENU</span>
      </button>

      {/* Doctor-Only Popover Drawer */}
      {open && (
        <div
          data-testid="doctor-star-menu-panel"
          style={{
            position: 'absolute',
            top: 42,
            left: 0,
            width: 318,
            maxHeight: '68vh',
            overflowY: 'auto',
            background: '#121218',
            border: '1px solid rgba(255, 214, 10, 0.4)',
            borderRadius: 14,
            padding: 14,
            boxShadow: '0 18px 46px rgba(0, 0, 0, 0.78)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 10, borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontFamily: "'Bebas Neue'", fontSize: 18, letterSpacing: '.06em', color: '#ffd60a' }}>
                  DOCTOR STAR MENU
                </span>
                <span
                  style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 9.5,
                    fontWeight: 800,
                    padding: '2px 6px',
                    borderRadius: 999,
                    background: 'rgba(217, 22, 54, 0.2)',
                    border: '1px solid rgba(217, 22, 54, 0.5)',
                    color: '#ff7a92',
                    letterSpacing: '.06em',
                  }}
                >
                  DOCTOR ONLY
                </span>
              </div>
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: '#999', marginTop: 2 }}>
                {doctor.name} {doctor.room_number ? `| ${doctor.room_number}` : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close Star Menu"
              style={{
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: 6,
                color: '#bbb',
                fontFamily: "'Space Grotesk'",
                fontSize: 11,
                fontWeight: 700,
                padding: '3px 8px',
                cursor: 'pointer',
              }}
            >
              ESC
            </button>
          </div>

          {/* Live Status Summary Pills */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
            <div style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 9.5, color: '#888', textTransform: 'uppercase' }}>Queue</div>
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, color: '#fff' }}>{waitingCount} waiting</div>
            </div>
            <div style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 9.5, color: '#888', textTransform: 'uppercase' }}>Duty</div>
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, color: isPresent ? '#34c759' : '#ff453a' }}>
                {isPresent ? 'PRESENT' : 'ABSENT'}
              </div>
            </div>
            <div style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 9.5, color: '#888', textTransform: 'uppercase' }}>Cloud DB</div>
              <div style={{ fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, color: supabaseConnected ? '#34c759' : '#ff9f0a' }}>
                {supabaseConnected ? 'ONLINE' : 'LOCAL'}
              </div>
            </div>
          </div>

          {/* Quick Clinical Controls */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontFamily: "'Space Grotesk'", fontSize: 10, fontWeight: 700, color: '#888', letterSpacing: '.08em', textTransform: 'uppercase' }}>
              Quick Desk Controls
            </div>

            <button
              type="button"
              disabled={loadingAction || waitingCount === 0}
              onClick={() => {
                void onCallNext();
                setOpen(false);
              }}
              style={{
                ...actionBtnStyle,
                background: 'rgba(217, 22, 54, 0.16)',
                borderColor: 'rgba(217, 22, 54, 0.5)',
                color: '#fff',
                opacity: loadingAction || waitingCount === 0 ? 0.45 : 1,
              }}
            >
              <span>Call Next Patient</span>
              <span style={{ fontSize: 10, color: '#ff8da1' }}>{waitingCount} waiting</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onJumpToQrScanner();
                setOpen(false);
              }}
              style={{
                ...actionBtnStyle,
                background: 'rgba(52, 199, 89, 0.12)',
                borderColor: 'rgba(52, 199, 89, 0.4)',
                color: '#7ef09b',
              }}
            >
              <span>Scan Patient Receipt QR &amp; Upgrade</span>
              <span style={{ fontSize: 10 }}>OPEN</span>
            </button>

            {currentPatient && (
              <>
                <button
                  type="button"
                  disabled={loadingAction}
                  onClick={() => {
                    void onMarkPresent(currentPatient.ticket_id);
                    setOpen(false);
                  }}
                  style={actionBtnStyle}
                >
                  <span>Mark {currentPatient.token_number} In Consultation</span>
                  <span style={{ fontSize: 10, color: '#34c759' }}>START</span>
                </button>
                <button
                  type="button"
                  disabled={loadingAction}
                  onClick={() => {
                    void onMarkCompleted(currentPatient.ticket_id);
                    setOpen(false);
                  }}
                  style={actionBtnStyle}
                >
                  <span>Complete {currentPatient.token_number}</span>
                  <span style={{ fontSize: 10, color: '#ff8da1' }}>DONE</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void onSendWhatsAppAlert(currentPatient.ticket_id);
                    setOpen(false);
                  }}
                  style={actionBtnStyle}
                >
                  <span>Send 5-Min WhatsApp Alert</span>
                  <span style={{ fontSize: 10, color: '#7cc4ff' }}>NOTIFY</span>
                </button>
              </>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <button
                type="button"
                onClick={() => {
                  void onTogglePresence();
                }}
                style={actionBtnStyle}
              >
                <span>{isPresent ? 'Set Absent' : 'Set Present'}</span>
              </button>
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => {
                  void onManualSync();
                }}
                style={actionBtnStyle}
              >
                <span>{isSyncing ? 'Syncing...' : 'Sync Cloud'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                void onRefreshBoard();
                setOpen(false);
              }}
              style={actionBtnStyle}
            >
              <span>Refresh Queue Board</span>
              <span style={{ fontSize: 10, color: '#999' }}>LIVE</span>
            </button>
          </div>

          {/* Doctor Private Notes & Quick Rx Templates */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
            <div style={{ fontFamily: "'Space Grotesk'", fontSize: 10, fontWeight: 700, color: '#888', letterSpacing: '.08em', textTransform: 'uppercase' }}>
              Quick Rx Presets (Tap to Copy &amp; Save)
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {QUICK_RX_SNIPPETS.map((txt, idx) => (
                <button
                  key={txt}
                  type="button"
                  onClick={() => void handleCopySnippet(txt, idx)}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 7,
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    color: copiedIdx === idx ? '#34c759' : '#ccc',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 11,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  {copiedIdx === idx ? `Copied: ${txt}` : txt}
                </button>
              ))}
            </div>
            <textarea
              aria-label="Doctor Private Notes"
              placeholder="Private shift notes (saved locally for your Doctor ID only)..."
              value={notes}
              onChange={(e) => handleNotesChange(e.target.value)}
              rows={2}
              style={{
                width: '100%',
                marginTop: 4,
                padding: '8px 10px',
                borderRadius: 8,
                background: '#0b0b10',
                border: '1px solid rgba(255,255,255,0.12)',
                color: '#fff',
                fontFamily: "'Space Grotesk'",
                fontSize: 11.5,
                resize: 'vertical',
                boxSizing: 'border-box',
              }}
            />
          </div>

          <button
            type="button"
            onClick={onSignOut}
            style={{
              ...actionBtnStyle,
              justifyContent: 'center',
              background: 'rgba(255, 59, 48, 0.14)',
              borderColor: 'rgba(255, 59, 48, 0.45)',
              color: '#ff7a85',
              fontWeight: 700,
            }}
          >
            SIGN OUT DOCTOR DESK
          </button>
        </div>
      )}
    </div>
  );
}

export default DoctorStarMenu;
