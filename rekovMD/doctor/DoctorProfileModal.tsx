import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { getInitials } from '@/services/bento';
import { useCurrency } from '@/services/currency';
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
  return getInitials(rawName || 'Doctor');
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
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen]);

  if (!isOpen) return null;

  const profileRows: Array<{ label: string; value: string; highlight?: boolean }> = [
    { label: 'Doctor ID', value: doctor.id || '—' },
    { label: 'Department ID', value: doctor.department_id || '—' },
    { label: 'Assigned Room', value: doctor.room_number || 'Unassigned' },
    { label: 'Shift Schedule', value: doctor.shift_schedule || '09:00 AM - 05:00 PM' },
    {
      label: 'Duty Status',
      value: isPresent ? 'PRESENT (On Duty)' : 'ABSENT (Locked)',
      highlight: isPresent,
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
      value: doctor.rating ? `${Number(doctor.rating).toFixed(1)} / 5.0` : '—',
    },
    {
      label: 'Consultation Fee',
      value: formatPrice(Number(doctor.consultation_fee || 0)),
      highlight: true,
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
      value: `${supabaseConnected ? 'Connected' : 'Offline Mode'} · ${offlineBackupsCount} CSV backups`,
      highlight: supabaseConnected,
    },
  ];

  return (
    <div data-testid="doctor-profile-modal" onClick={onClose} className="rmd-modal-backdrop">
      <div
        onClick={(e) => e.stopPropagation()}
        className="rmd-modal-card"
        style={{ maxWidth: 640, padding: 0, overflow: 'hidden' }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
            padding: '18px 20px',
            borderBottom: '1px solid var(--md-outline)',
            background: 'var(--md-surface-rail)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                background: 'var(--md-primary-container)',
                border: '1px solid var(--md-primary)',
                color: 'var(--md-on-primary-container)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 16,
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {getDoctorInitials(doctor.name)}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                Doctor Profile
              </div>
              <h2 className="rmd-page-heading" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {doctor.name}
              </h2>
              <p className="rmd-muted">{doctor.specialty || 'Medical Specialist'}</p>
            </div>
          </div>

          <button
            type="button"
            data-testid="doctor-profile-close"
            aria-label="Close Doctor Profile"
            onClick={onClose}
            className="rmd-icon-btn"
          >
            <X size={16} strokeWidth={1.7} />
          </button>
        </div>

        <div
          style={{
            padding: '18px 20px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: 10,
          }}
        >
          {profileRows.map((row) => (
            <div key={row.label} className="rmd-card-elevated" style={{ padding: '10px 12px' }}>
              <div className="rmd-label" style={{ marginBottom: 3 }}>
                {row.label}
              </div>
              <div
                className="rmd-num"
                style={{
                  fontSize: 13.5,
                  fontWeight: 600,
                  color: row.highlight ? 'var(--md-on-primary-container)' : 'var(--md-text-primary)',
                  wordBreak: 'break-word',
                }}
              >
                {row.value}
              </div>
            </div>
          ))}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '12px 20px 18px',
            borderTop: '1px solid var(--md-outline)',
          }}
        >
          <button type="button" onClick={onClose} className="rmd-btn rmd-btn-primary">
            Close profile
          </button>
        </div>
      </div>
    </div>
  );
}
