'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Department, Doctor } from '@/types';

export interface DoctorStarMenuProps {
  doctor: Doctor;
  doctors?: Doctor[];
  departments?: Department[];
  showAllPatients?: boolean;
  onToggleShowAllPatients?: (val: boolean) => void;
  isSyncing: boolean;
  disabled?: boolean;
  compact?: boolean;
  onSelectDoctor?: (doc: Doctor) => void;
  onOpenProfile: () => void;
  onOpenHistory: () => void;
  onManualSync: () => void | Promise<void>;
  onOpenQrScanner: () => void;
}

export function DoctorStarMenu({
  doctor,
  doctors = [],
  departments = [],
  showAllPatients = false,
  onToggleShowAllPatients,
  isSyncing,
  disabled = false,
  compact = false,
  onSelectDoctor,
  onOpenProfile,
  onOpenHistory,
  onManualSync,
  onOpenQrScanner,
}: DoctorStarMenuProps) {
  const [authorizedDoctor, setAuthorizedDoctor] = useState(false);
  const [open, setOpen] = useState(false);
  const [selectedDeptId, setSelectedDeptId] = useState<string>(doctor?.department_id || 'ALL');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (doctor?.department_id && selectedDeptId !== 'ALL') {
      setSelectedDeptId(doctor.department_id);
    }
  }, [doctor?.department_id, open]);

  // Group ALL doctors by department (unrestricted access to every doctor) + ALL Departments view
  const { deptOptions, doctorsByDept, allDoctorsSorted } = useMemo(() => {
    const deptNameMap = new Map<string, string>();
    for (const dept of departments) {
      if (dept?.id) deptNameMap.set(dept.id, dept.name || dept.id);
    }

    const grouped = new Map<string, Doctor[]>();
    const sourceDoctors = doctors.length > 0 ? doctors : doctor?.id ? [doctor] : [];
    const sortedAll = [...sourceDoctors].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    for (const d of sortedAll) {
      const did = (d.department_id || '').trim() || 'unassigned';
      const bucket = grouped.get(did) || [];
      bucket.push(d);
      grouped.set(did, bucket);
    }

    const opts = Array.from(grouped.keys()).map((did) => ({
      id: did,
      name: deptNameMap.get(did) || did.replace(/^dep_/i, '').toUpperCase(),
    }));
    opts.sort((a, b) => a.name.localeCompare(b.name));

    return {
      deptOptions: [{ id: 'ALL', name: 'All Departments (All Doctors)' }, ...opts],
      doctorsByDept: grouped,
      allDoctorsSorted: sortedAll,
    };
  }, [doctors, departments, doctor]);

  const activeDeptId = selectedDeptId === 'ALL'
    ? 'ALL'
    : (selectedDeptId && doctorsByDept.has(selectedDeptId)
      ? selectedDeptId
      : deptOptions[0]?.id || 'ALL');
  const deptDoctors = activeDeptId === 'ALL'
    ? allDoctorsSorted
    : (doctorsByDept.get(activeDeptId) || []);

  // Strict Doctor-Only visibility guard
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const role = localStorage.getItem('user_role');
    const uid = localStorage.getItem('user_id');
    setAuthorizedDoctor(role === 'DOCTOR' && Boolean(uid) && Boolean(doctor?.id));
  }, [doctor?.id]);

  // Close menu when desk is disabled (doctor marked Absent)
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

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

  const itemBtnStyle: React.CSSProperties = {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: '10px 12px',
    borderRadius: 9,
    background: 'rgba(255,255,255,0.04)',
    border: '1px solid rgba(255,255,255,0.1)',
    color: '#f2f2f7',
    fontFamily: "'Space Grotesk'",
    fontSize: 13,
    fontWeight: 700,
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
        left: compact ? 10 : 14,
        zIndex: 55,
        textAlign: 'left',
        transition: 'left 0.28s cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      {/* Top-Left Doctor Star Trigger Button */}
      <button
        type="button"
        data-testid="doctor-star-menu-btn"
        aria-label="Doctor Star Menu"
        aria-expanded={open}
        aria-disabled={disabled}
        disabled={disabled}
        title={disabled ? 'Desk locked while marked ABSENT' : 'Star Menu'}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: compact ? 0 : 7,
          padding: compact ? '8px' : '7px 12px',
          minWidth: compact ? 36 : undefined,
          borderRadius: 999,
          background: open ? 'rgba(255, 214, 10, 0.2)' : 'rgba(255, 214, 10, 0.1)',
          border: `1px solid ${open ? '#ffd60a' : 'rgba(255, 214, 10, 0.45)'}`,
          color: '#ffd60a',
          fontFamily: "'Space Grotesk'",
          fontSize: 11,
          fontWeight: 800,
          letterSpacing: '.06em',
          cursor: disabled ? 'not-allowed' : 'pointer',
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
        {!compact && <span>STAR MENU</span>}
      </button>

      {/* Doctor Star Menu Popover — Profile, History, Sync Cloud & QR */}
      {open && !disabled && (
        <div
          data-testid="doctor-star-menu-panel"
          style={{
            position: 'absolute',
            top: 42,
            left: 0,
            width: 268,
            background: '#121218',
            border: '1px solid rgba(255, 214, 10, 0.4)',
            borderRadius: 12,
            padding: 10,
            boxShadow: '0 18px 46px rgba(0, 0, 0, 0.78)',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
          }}
        >
          {deptOptions.length > 0 && onSelectDoctor && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingBottom: 8,
                marginBottom: 2,
                borderBottom: '1px solid rgba(255,255,255,0.09)',
              }}
            >
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  letterSpacing: '.08em',
                  color: '#ffd60a',
                  textTransform: 'uppercase',
                }}
              >
                Doctor Switch (All Doctors)
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase' }}>
                  Department
                </span>
                <select
                  data-testid="star-menu-department-select"
                  value={activeDeptId}
                  onChange={(e) => {
                    const nextDeptId = e.target.value;
                    setSelectedDeptId(nextDeptId);
                    const nextList = nextDeptId === 'ALL'
                      ? allDoctorsSorted
                      : (doctorsByDept.get(nextDeptId) || []);
                    if (nextList[0] && nextDeptId !== 'ALL') {
                      onSelectDoctor(nextList[0]);
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '7px 9px',
                    borderRadius: 8,
                    background: '#1b1b24',
                    border: '1px solid rgba(255,255,255,0.14)',
                    color: '#f2f2f7',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    fontWeight: 700,
                    outline: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {deptOptions.map((dept) => (
                    <option key={dept.id} value={dept.id}>
                      {dept.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase' }}>
                  Doctor ({deptDoctors.length} total)
                </span>
                <select
                  data-testid="star-menu-doctor-select"
                  value={deptDoctors.some((d) => d.id === doctor?.id) ? doctor.id : (deptDoctors[0]?.id || '')}
                  onChange={(e) => {
                    const chosen = deptDoctors.find((d) => d.id === e.target.value);
                    if (chosen) {
                      onSelectDoctor(chosen);
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '7px 9px',
                    borderRadius: 8,
                    background: '#1b1b24',
                    border: '1px solid rgba(255,255,255,0.14)',
                    color: '#f2f2f7',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    fontWeight: 700,
                    outline: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {deptDoctors.map((docItem) => (
                    <option key={docItem.id} value={docItem.id}>
                      {docItem.name}{docItem.room_number ? ` • ${docItem.room_number}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              {onToggleShowAllPatients && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
                  <span style={{ fontSize: 10, fontWeight: 700, color: '#64d2ff', textTransform: 'uppercase' }}>
                    Patient Queue Scope
                  </span>
                  <select
                    data-testid="star-menu-patient-scope"
                    value={showAllPatients ? 'all' : 'doctor'}
                    onChange={(e) => onToggleShowAllPatients(e.target.value === 'all')}
                    style={{
                      width: '100%',
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: showAllPatients ? 'rgba(56, 151, 255, 0.16)' : '#1b1b24',
                      border: `1px solid ${showAllPatients ? 'rgba(100, 210, 255, 0.55)' : 'rgba(255,255,255,0.14)'}`,
                      color: showAllPatients ? '#7dd3fc' : '#f2f2f7',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 12,
                      fontWeight: 700,
                      outline: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    <option value="doctor">My Patients Only</option>
                    <option value="all">Show All Patients (All Doctors)</option>
                  </select>
                </label>
              )}
            </div>
          )}
          <button
            type="button"
            data-testid="star-menu-profile"
            onClick={() => {
              setOpen(false);
              onOpenProfile();
            }}
            style={itemBtnStyle}
          >
            <span>Profile</span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ffd60a" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </button>

          <button
            type="button"
            data-testid="star-menu-history"
            onClick={() => {
              setOpen(false);
              onOpenHistory();
            }}
            style={itemBtnStyle}
          >
            <span>History</span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#999" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
          </button>

          <button
            type="button"
            data-testid="star-menu-sync-cloud"
            disabled={isSyncing}
            onClick={() => {
              void onManualSync();
              setOpen(false);
            }}
            style={{
              ...itemBtnStyle,
              opacity: isSyncing ? 0.65 : 1,
              cursor: isSyncing ? 'wait' : 'pointer',
            }}
          >
            <span>{isSyncing ? 'Syncing...' : 'Sync Cloud'}</span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#34c759" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />
            </svg>
          </button>

          <button
            type="button"
            data-testid="star-menu-qr"
            onClick={() => {
              setOpen(false);
              onOpenQrScanner();
            }}
            style={itemBtnStyle}
          >
            <span>QR</span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" />
              <rect x="14" y="3" width="7" height="7" />
              <rect x="3" y="14" width="7" height="7" />
              <rect x="14" y="14" width="7" height="7" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}

export default DoctorStarMenu;
