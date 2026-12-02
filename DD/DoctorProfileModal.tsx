'use client';

import React, { useEffect } from 'react';
import { useCurrency } from '@/contexts/CurrencyContext';
import type { Doctor } from '@/types';

export interface DoctorProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  doctor: Doctor;
  isPresent: boolean;
  waitingCount: number;
  nowCallingToken?: string | null;
  supabaseConnected?: boolean;
  offlineBackupsCount?: number;
}

function getDoctorInitials(rawName: string): string {
  const cleaned = (rawName || 'Doctor')
    .replace(/\([^)]*\)/g, '')
    .replace(/^(?:dr\.?\s+)/i, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'DR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function DoctorProfileModal({
  isOpen,
  onClose,
  doctor,
  isPresent,
  waitingCount,
  nowCallingToken,
  supabaseConnected = true,
  offlineBackupsCount = 0,
}: DoctorProfileModalProps) {
  const { formatPrice } = useCurrency();

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const profileRows: Array<{ label: string; value: string; accent?: string }> = [
    { label: 'Doctor ID', value: doctor.id || '—' },
    { label: 'Department ID', value: doctor.department_id || '—' },
    { label: 'Assigned Room', value: doctor.room_number || 'Unassigned' },
    { label: 'Shift Schedule', value: doctor.shift_schedule || '09:00 AM - 05:00 PM' },
    {
      label: 'Duty Status',
      value: isPresent ? 'PRESENT (On Duty)' : 'ABSENT (Locked)',
      accent: isPresent ? '#34c759' : '#ff3b30',
    },
    {
      label: 'Arrival Logged',
      value: doctor.arrival_time || (isPresent ? 'Active Shift' : 'Not Logged'),
    },
    {
      label: 'Experience',
      value: doctor.experience_years ? `${doctor.experience_years} yrs` : '—',
    },
    {
      label: 'Patient Rating',
      value: doctor.rating ? `★ ${Number(doctor.rating).toFixed(1)} / 5.0` : '—',
      accent: '#ffd60a',
    },
    {
      label: 'Consultation Fee',
      value: formatPrice(Number(doctor.consultation_fee || 0)),
      accent: '#34c759',
    },
    {
      label: 'Est. Wait Time',
      value: `${Number(doctor.estimated_wait_minutes || 0)} mins (${waitingCount} waiting)`,
    },
    {
      label: 'Active Patient',
      value: nowCallingToken ? `Token ${nowCallingToken}` : 'None in room',
    },
    {
      label: 'Cloud & Backup',
      value: `${supabaseConnected ? 'Connected' : 'Offline Mode'} • ${offlineBackupsCount} CSV backups`,
      accent: supabaseConnected ? '#34c759' : '#ff9f0a',
    },
  ];

  return (
    <div
      data-testid="doctor-profile-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(6, 8, 12, 0.72)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(640px, 94vw)',
          maxHeight: '88vh',
          overflowY: 'auto',
          background: '#111218',
          border: '1px solid rgba(255, 214, 10, 0.35)',
          borderRadius: 16,
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.78)',
          color: '#f5f5f7',
          fontFamily: "'Space Grotesk'",
        }}
      >
        {/* Top Profile Identity Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            padding: '20px 24px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
            background: 'linear-gradient(135deg, rgba(255, 214, 10, 0.08), rgba(217, 22, 54, 0.08))',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: '50%',
                background: 'rgba(255, 214, 10, 0.16)',
                border: '2px solid rgba(255, 214, 10, 0.55)',
                color: '#ffd60a',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 20,
                fontWeight: 800,
                flexShrink: 0,
                letterSpacing: '.04em',
              }}
            >
              {getDoctorInitials(doctor.name)}
            </div>
            <div style={{ minWidth: 0 }}>
              <p
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '.12em',
                  textTransform: 'uppercase',
                  color: '#ffd60a',
                  marginBottom: 2,
                }}
              >
                Doctor Profile
              </p>
              <h2
                style={{
                  fontFamily: "'Bebas Neue'",
                  fontSize: 28,
                  letterSpacing: '.04em',
                  lineHeight: 1.1,
                  margin: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {doctor.name}
              </h2>
              <p style={{ fontSize: 13, color: '#a1a1aa', marginTop: 2 }}>
                {doctor.specialty || 'Medical Specialist'}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="doctor-profile-close"
            aria-label="Close Doctor Profile"
            onClick={onClose}
            style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              border: '1px solid rgba(255, 255, 255, 0.2)',
              background: 'rgba(255, 255, 255, 0.06)',
              color: '#fff',
              fontSize: 15,
              fontWeight: 700,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            ✕
          </button>
        </div>

        {/* Profile Attribute Grid */}
        <div
          style={{
            padding: '20px 24px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: 12,
          }}
        >
          {profileRows.map((row) => (
            <div
              key={row.label}
              style={{
                padding: '12px 14px',
                borderRadius: 10,
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
              }}
            >
              <p
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '.08em',
                  color: '#8e8e93',
                  marginBottom: 4,
                }}
              >
                {row.label}
              </p>
              <p
                style={{
                  fontSize: 14,
                  fontWeight: 700,
                  color: row.accent || '#f5f5f7',
                  wordBreak: 'break-word',
                }}
              >
                {row.value}
              </p>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '14px 24px 20px',
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '9px 18px',
              borderRadius: 8,
              border: 'none',
              background: '#D91636',
              color: '#fff',
              fontSize: 12,
              fontWeight: 800,
              letterSpacing: '.08em',
              textTransform: 'uppercase',
              cursor: 'pointer',
            }}
          >
            CLOSE PROFILE
          </button>
        </div>
      </div>
    </div>
  );
}

export default DoctorProfileModal;
