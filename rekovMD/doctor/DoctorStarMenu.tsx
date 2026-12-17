import { useEffect, useMemo, useRef, useState } from 'react';
import { QrCode, RefreshCw, SlidersHorizontal, User } from 'lucide-react';
import type { Department, Doctor } from '@/types';

export interface DoctorStarMenuProps {
  doctor: Doctor;
  doctors?: Doctor[];
  departments?: Department[];
  showAllPatients?: boolean;
  onToggleShowAllPatients?: (val: boolean) => void;
  isSyncing: boolean;
  disabled?: boolean;
  onSelectDoctor?: (doc: Doctor) => void;
  onOpenProfile: () => void;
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
  onSelectDoctor,
  onOpenProfile,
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

  const activeDeptId =
    selectedDeptId === 'ALL'
      ? 'ALL'
      : selectedDeptId && doctorsByDept.has(selectedDeptId)
      ? selectedDeptId
      : deptOptions[0]?.id || 'ALL';
  const deptDoctors = activeDeptId === 'ALL' ? allDoctorsSorted : doctorsByDept.get(activeDeptId) || [];

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const role = localStorage.getItem('user_role');
    const uid = localStorage.getItem('user_id');
    setAuthorizedDoctor(role === 'DOCTOR' && Boolean(uid) && Boolean(doctor?.id));
  }, [doctor?.id]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  if (!authorizedDoctor) {
    return null;
  }

  return (
    <div ref={containerRef} data-testid="doctor-star-menu-root" style={{ position: 'relative' }}>
      <button
        type="button"
        data-testid="doctor-star-menu-btn"
        aria-label="Doctor Switcher & Tools"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? 'Desk locked while marked ABSENT' : 'Switch Doctor & Quick Tools'}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className={`rmd-btn rmd-btn-sm ${open ? 'rmd-btn-primary' : ''}`}
      >
        <SlidersHorizontal size={14} strokeWidth={1.7} />
        <span>Switch Doctor</span>
      </button>

      {open && !disabled && (
        <div
          data-testid="doctor-star-menu-panel"
          className="rmd-card"
          style={{
            position: 'absolute',
            top: 42,
            right: 0,
            width: 290,
            zIndex: 70,
            background: 'var(--md-surface-elevated)',
            borderColor: 'var(--md-outline-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {deptOptions.length > 0 && onSelectDoctor && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingBottom: 10, borderBottom: '1px solid var(--md-outline)' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                Doctor switcher ({allDoctorsSorted.length} clinicians)
              </div>

              <label>
                <span className="rmd-label">Department</span>
                <select
                  data-testid="star-menu-department-select"
                  className="rmd-select"
                  value={activeDeptId}
                  onChange={(e) => {
                    const nextDeptId = e.target.value;
                    setSelectedDeptId(nextDeptId);
                    const nextList =
                      nextDeptId === 'ALL' ? allDoctorsSorted : doctorsByDept.get(nextDeptId) || [];
                    if (nextList[0] && nextDeptId !== 'ALL') {
                      onSelectDoctor(nextList[0]);
                    }
                  }}
                >
                  {deptOptions.map((dept) => (
                    <option key={dept.id} value={dept.id}>
                      {dept.name}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span className="rmd-label">Doctor ({deptDoctors.length})</span>
                <select
                  data-testid="star-menu-doctor-select"
                  className="rmd-select"
                  value={deptDoctors.some((d) => d.id === doctor?.id) ? doctor.id : deptDoctors[0]?.id || ''}
                  onChange={(e) => {
                    const chosen = deptDoctors.find((d) => d.id === e.target.value);
                    if (chosen) onSelectDoctor(chosen);
                  }}
                >
                  {deptDoctors.map((docItem) => (
                    <option key={docItem.id} value={docItem.id}>
                      {docItem.name}
                      {docItem.room_number ? ` · ${docItem.room_number}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              {onToggleShowAllPatients && (
                <label>
                  <span className="rmd-label">Patient queue scope</span>
                  <select
                    data-testid="star-menu-patient-scope"
                    className="rmd-select"
                    value={showAllPatients ? 'all' : 'doctor'}
                    onChange={(e) => onToggleShowAllPatients(e.target.value === 'all')}
                  >
                    <option value="doctor">My patients only</option>
                    <option value="all">All hospital patients</option>
                  </select>
                </label>
              )}
            </div>
          )}

          <button
            type="button"
            data-testid="star-menu-profile"
            className="rmd-btn rmd-btn-sm"
            style={{ justifyContent: 'space-between' }}
            onClick={() => {
              setOpen(false);
              onOpenProfile();
            }}
          >
            <span>Doctor profile</span>
            <User size={14} strokeWidth={1.6} />
          </button>

          <button
            type="button"
            data-testid="star-menu-sync-cloud"
            className="rmd-btn rmd-btn-sm"
            style={{ justifyContent: 'space-between' }}
            disabled={isSyncing}
            onClick={() => {
              void onManualSync();
              setOpen(false);
            }}
          >
            <span>{isSyncing ? 'Syncing cloud...' : 'Sync cloud & backup'}</span>
            <RefreshCw size={14} strokeWidth={1.6} />
          </button>

          <button
            type="button"
            data-testid="star-menu-qr"
            className="rmd-btn rmd-btn-sm rmd-btn-primary"
            style={{ justifyContent: 'space-between' }}
            onClick={() => {
              setOpen(false);
              onOpenQrScanner();
            }}
          >
            <span>Open QR scanner</span>
            <QrCode size={14} strokeWidth={1.7} />
          </button>
        </div>
      )}
    </div>
  );
}

export default DoctorStarMenu;
