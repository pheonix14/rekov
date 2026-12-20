import { useState } from 'react';
import { Copy, Stethoscope, UserCheck, Users } from 'lucide-react';
import { copyToClipboardWithToast } from '@/services/toast';
import type { RmdDoctorAccount, RmdReceptionistAccount } from '@/types';

interface DeptStaffTabsPanelProps {
  departments: any[];
  doctors: any[];
  rmdDoctors: RmdDoctorAccount[];
  rmdReceptionists: RmdReceptionistAccount[];
  onManageRdb: () => void;
}

type StaffTabMode = 'departments' | 'rmd_doctors' | 'rmd_receptionists';

export function DeptStaffTabsPanel({
  departments,
  doctors,
  rmdDoctors,
  rmdReceptionists,
  onManageRdb,
}: DeptStaffTabsPanelProps) {
  const [sectionTab, setSectionTab] = useState<StaffTabMode>('departments');
  const [activeDeptId, setActiveDeptId] = useState<string>(departments[0]?.id || 'ALL');

  const resolvedDeptId =
    activeDeptId === 'ALL' || departments.some((d) => d.id === activeDeptId)
      ? activeDeptId
      : (departments[0]?.id || 'ALL');

  const visibleDepartments =
    resolvedDeptId === 'ALL'
      ? departments
      : departments.filter((d) => d.id === resolvedDeptId);

  return (
    <section
      className="rmd-card"
      data-testid="dept-staff-tabs-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      {/* Top Section Header + Role Switcher Pills */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="rmd-page-heading">Departments &amp; Staff Directory</h2>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Switch department tabs to inspect doctors, rooms, and verified portal accounts.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="rmd-pill-tabs" role="tablist" aria-label="Staff views">
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === 'departments'}
              onClick={() => setSectionTab('departments')}
              className={`rmd-pill-tab ${sectionTab === 'departments' ? 'is-active' : ''}`}
            >
              <Users size={13} />
              <span>Departments ({departments.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === 'rmd_doctors'}
              onClick={() => setSectionTab('rmd_doctors')}
              className={`rmd-pill-tab ${sectionTab === 'rmd_doctors' ? 'is-active' : ''}`}
            >
              <Stethoscope size={13} />
              <span>Doctor Accounts ({rmdDoctors.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === 'rmd_receptionists'}
              onClick={() => setSectionTab('rmd_receptionists')}
              className={`rmd-pill-tab ${sectionTab === 'rmd_receptionists' ? 'is-active' : ''}`}
            >
              <UserCheck size={13} />
              <span>Receptionist Accounts ({rmdReceptionists.length})</span>
            </button>
          </div>

          <button type="button" onClick={onManageRdb} className="rmd-pill-tab">
            Manage in RDB
          </button>
        </div>
      </div>

      {sectionTab === 'departments' && (
        <>
          {/* Department Tabs Strip */}
          <div
            className="rmd-dept-tabs-bar"
            role="tablist"
            aria-label="Hospital Departments"
            data-testid="dept-tabs-bar"
          >
            <button
              type="button"
              role="tab"
              data-testid="dept-tab-ALL"
              aria-selected={resolvedDeptId === 'ALL'}
              onClick={() => setActiveDeptId('ALL')}
              className={`rmd-pill-tab ${resolvedDeptId === 'ALL' ? 'is-active' : ''}`}
            >
              All Departments ({departments.length})
            </button>
            {departments.map((dept: any) => {
              const count = doctors.filter((d: any) => d.department_id === dept.id).length;
              const isSelected = resolvedDeptId === dept.id;
              return (
                <button
                  key={dept.id}
                  type="button"
                  role="tab"
                  data-testid={`dept-tab-${dept.id}`}
                  aria-selected={isSelected}
                  onClick={() => setActiveDeptId(dept.id)}
                  className={`rmd-pill-tab ${isSelected ? 'is-active' : ''}`}
                >
                  <span className="rmd-mono" style={{ opacity: 0.78 }}>{dept.code}</span>
                  <span>{dept.name}</span>
                  <span className="rmd-badge rmd-badge-muted rmd-num" style={{ fontSize: 10 }}>{count}</span>
                </button>
              );
            })}
          </div>

          {/* Active Department Cards (Tabs Content instead of list) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {visibleDepartments.map((dept: any) => {
              const deptDocs = doctors.filter((d: any) => d.department_id === dept.id);
              return (
                <div key={dept.id} className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="rmd-badge rmd-badge-green rmd-mono">{dept.code}</span>
                      <div>
                        <strong style={{ fontSize: 15 }}>{dept.name}</strong>
                        {dept.description && (
                          <div className="rmd-muted" style={{ fontSize: 12 }}>{dept.description}</div>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="rmd-badge rmd-badge-muted rmd-num">Wait ~{dept.wait_time_minutes || 10} min</span>
                      <span className="rmd-badge rmd-badge-green rmd-num">{deptDocs.length} Doctors</span>
                    </div>
                  </div>

                  {deptDocs.length === 0 ? (
                    <p className="rmd-muted" style={{ fontSize: 12 }}>No doctors assigned to this department yet.</p>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 10 }}>
                      {deptDocs.map((doc: any) => (
                        <div
                          key={doc.id}
                          className="rmd-card"
                          style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <strong style={{ fontSize: 13.5 }}>{doc.name}</strong>
                            <span className={`rmd-badge ${doc.is_available !== false ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                              {doc.is_available !== false ? 'Available' : 'Absent'}
                            </span>
                          </div>
                          <div className="rmd-muted" style={{ fontSize: 12 }}>{doc.specialty || dept.name}</div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5 }} className="rmd-mono rmd-muted">
                            <span>{doc.room_number || 'OPD'}</span>
                            <span>{doc.shift_schedule || 'Regular Shift'}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {sectionTab === 'rmd_doctors' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
          {rmdDoctors.map((d) => (
            <div key={d.doctor_id} className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 13.5 }}>{d.name}</strong>
                <span className={`rmd-badge ${d.is_active ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                  {d.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
              <div className="rmd-mono rmd-muted" style={{ fontSize: 11.5 }}>
                {d.doctor_id} · Room {d.room_number || '—'}
              </div>
              <button
                type="button"
                className="rmd-copy-pill"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => copyToClipboardWithToast(d.username, 'Doctor username')}
              >
                <span className="rmd-mono">{d.username}</span>
                <Copy size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {sectionTab === 'rmd_receptionists' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
          {rmdReceptionists.map((r) => (
            <div key={r.receptionist_id} className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 13.5 }}>{r.name}</strong>
                <span className={`rmd-badge ${r.is_active ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                  {r.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
              <div className="rmd-mono rmd-muted" style={{ fontSize: 11.5 }}>
                {r.receptionist_id} · {r.desk_label || 'Front Desk'}
              </div>
              <button
                type="button"
                className="rmd-copy-pill"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => copyToClipboardWithToast(r.username, 'Receptionist username')}
              >
                <span className="rmd-mono">{r.username}</span>
                <Copy size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
