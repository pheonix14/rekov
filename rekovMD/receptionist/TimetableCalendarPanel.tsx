import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Maximize2,
  Minimize2,
  RotateCcw,
  Save,
  Search,
} from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api } from '@/services/api';
import { emitToast } from '@/services/toast';
import {
  buildMonthWeeks,
  computeDaySummary,
  formatFullDate,
  formatShiftRange,
  formatShortDate,
  formatTime12h,
  parseDateKey,
  toDateKey,
  toMinutes,
  type CalendarOverridesStore,
  type ResolvedDoctorShift,
} from './calendarUtils';

type CalendarViewMode = 'month' | 'week' | 'day';

interface TimetableCalendarPanelProps {
  doctors: any[];
  departments: any[];
  onUpdateDefaultSchedule: (doctorId: string, newSchedule: string, silent?: boolean) => Promise<void> | void;
  formatPrice?: (val: number) => string;
}

const MONTH_ONLY_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAY_HEADERS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const COVERAGE_HOURS = [6, 8, 10, 12, 14, 16, 18, 20, 22];

function emptyStore(): CalendarOverridesStore {
  return { days: {}, doctors: {} };
}

export function TimetableCalendarPanel({
  doctors,
  departments,
  onUpdateDefaultSchedule,
}: TimetableCalendarPanelProps) {
  const today = useMemo(() => new Date(), []);
  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [cursorYear, setCursorYear] = useState<number>(today.getFullYear());
  const [cursorMonth, setCursorMonth] = useState<number>(today.getMonth());
  const [selectedDateKey, setSelectedDateKey] = useState<string>(toDateKey(today));
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [doctorSearch, setDoctorSearch] = useState<string>('');
  const [dayStatusFilter, setDayStatusFilter] = useState<'all' | 'open' | 'off' | 'override'>('all');
  const [isExpandedFull, setIsExpandedFull] = useState<boolean>(false);

  const [overrides, setOverrides] = useState<CalendarOverridesStore>(emptyStore);
  const [loadingOverrides, setLoadingOverrides] = useState<boolean>(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const [dayClosedDraft, setDayClosedDraft] = useState<boolean>(false);
  const [dayOpenDraft, setDayOpenDraft] = useState<string>('');
  const [dayCloseDraft, setDayCloseDraft] = useState<string>('');
  const [dayNoteDraft, setDayNoteDraft] = useState<string>('');
  const [docDrafts, setDocDrafts] = useState<Record<string, { open: string; close: string; isOff: boolean }>>({});

  const loadOverrides = useCallback(async () => {
    setLoadingOverrides(true);
    try {
      const res = await api.get('/receptionist/calendar/overrides');
      setOverrides({
        days: res.data?.days && typeof res.data.days === 'object' ? res.data.days : {},
        doctors: res.data?.doctors && typeof res.data.doctors === 'object' ? res.data.doctors : {},
      });
    } catch {} finally {
      setLoadingOverrides(false);
    }
  }, []);

  useEffect(() => {
    loadOverrides();
  }, [loadOverrides]);

  const deptNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const d of departments) {
      map[d.id] = d.name || d.id;
    }
    return map;
  }, [departments]);

  const filteredDoctors = useMemo(() => {
    const q = doctorSearch.trim().toLowerCase();
    return doctors.filter((doc) => {
      if (deptFilter !== 'ALL' && doc.department_id !== deptFilter) return false;
      if (!q) return true;
      return (
        String(doc.name || '').toLowerCase().includes(q) ||
        String(doc.specialty || '').toLowerCase().includes(q) ||
        String(doc.room_number || '').toLowerCase().includes(q)
      );
    });
  }, [doctors, deptFilter, doctorSearch]);

  const monthWeeks = useMemo(
    () => buildMonthWeeks(cursorYear, cursorMonth, today),
    [cursorYear, cursorMonth, today],
  );

  const selectedWeek = useMemo(() => {
    const found = monthWeeks.find((w) => w.days.some((d) => d.key === selectedDateKey));
    return found || monthWeeks[0];
  }, [monthWeeks, selectedDateKey]);

  const monthDaySummaries = useMemo(() => {
    const out: Record<string, ReturnType<typeof computeDaySummary>> = {};
    for (const w of monthWeeks) {
      for (const day of w.days) {
        out[day.key] = computeDaySummary(day.key, filteredDoctors, overrides);
      }
    }
    return out;
  }, [monthWeeks, filteredDoctors, overrides]);

  const selectedDaySummary = useMemo(
    () => computeDaySummary(selectedDateKey, filteredDoctors, overrides),
    [selectedDateKey, filteredDoctors, overrides],
  );

  useEffect(() => {
    const ov = overrides.days?.[selectedDateKey];
    setDayClosedDraft(Boolean(ov?.is_closed));
    setDayOpenDraft(ov?.open_time || '');
    setDayCloseDraft(ov?.close_time || '');
    setDayNoteDraft(ov?.note || '');
    setDocDrafts({});
  }, [selectedDateKey, overrides]);

  const openMonthAt = (year: number, month: number) => {
    const d = new Date(year, month, 1);
    setCursorYear(d.getFullYear());
    setCursorMonth(d.getMonth());
  };

  const jumpToDate = (dateKey: string, nextMode: CalendarViewMode) => {
    const d = parseDateKey(dateKey);
    setCursorYear(d.getFullYear());
    setCursorMonth(d.getMonth());
    setSelectedDateKey(dateKey);
    setViewMode(nextMode);
  };

  const shiftPeriod = (dir: -1 | 1) => {
    if (viewMode === 'month') {
      openMonthAt(cursorYear, cursorMonth + dir);
      return;
    }
    const base = parseDateKey(selectedDateKey);
    base.setDate(base.getDate() + (viewMode === 'week' ? dir * 7 : dir));
    jumpToDate(toDateKey(base), viewMode);
  };

  const goToday = () => {
    jumpToDate(toDateKey(today), viewMode);
  };

  const handleSaveDayOverride = async () => {
    setSavingKey(`day:${selectedDateKey}`);
    try {
      const res = await api.post('/receptionist/calendar/overrides/day', {
        date: selectedDateKey,
        is_closed: dayClosedDraft,
        open_time: dayClosedDraft ? null : (dayOpenDraft || null),
        close_time: dayClosedDraft ? null : (dayCloseDraft || null),
        note: dayNoteDraft,
      });
      setOverrides({
        days: res.data?.days || {},
        doctors: res.data?.doctors || {},
      });
      emitToast(`Saved ${selectedDateKey}`, 'ok');
    } catch (err: any) {
      emitToast(err?.response?.data?.detail || 'Failed to save day schedule', 'err');
    } finally {
      setSavingKey(null);
    }
  };

  const handleResetDayOverride = async () => {
    setSavingKey(`day:${selectedDateKey}`);
    try {
      const res = await api.delete(`/receptionist/calendar/overrides/day/${selectedDateKey}`);
      setOverrides({
        days: res.data?.days || {},
        doctors: res.data?.doctors || {},
      });
      emitToast(`Reset ${selectedDateKey}`, 'info');
    } catch {
      emitToast('Failed to reset day override', 'err');
    } finally {
      setSavingKey(null);
    }
  };

  const getDraft = (row: ResolvedDoctorShift) =>
    docDrafts[row.doctor.id] || {
      open: row.open || '09:00',
      close: row.close || '17:00',
      isOff: row.isOff,
    };

  const setDraftField = (docId: string, base: ResolvedDoctorShift, patch: Partial<{ open: string; close: string; isOff: boolean }>) => {
    setDocDrafts((prev) => {
      const cur = prev[docId] || { open: base.open || '09:00', close: base.close || '17:00', isOff: base.isOff };
      return { ...prev, [docId]: { ...cur, ...patch } };
    });
  };

  const handleSaveDoctorForDay = async (row: ResolvedDoctorShift) => {
    const draft = getDraft(row);
    setSavingKey(`doc:${row.doctor.id}`);
    try {
      const res = await api.post('/receptionist/calendar/overrides/doctor', {
        date: selectedDateKey,
        doctor_id: row.doctor.id,
        is_off: draft.isOff,
        open_time: draft.isOff ? null : draft.open,
        close_time: draft.isOff ? null : draft.close,
        note: draft.isOff ? 'Closed' : '',
      });
      setOverrides({
        days: res.data?.days || {},
        doctors: res.data?.doctors || {},
      });
      emitToast(`Updated ${row.doctor.name}`, 'ok');
    } catch (err: any) {
      emitToast(err?.response?.data?.detail || 'Failed to save doctor override', 'err');
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveDoctorDefault = async (row: ResolvedDoctorShift) => {
    const draft = getDraft(row);
    const rangeLabel = formatShiftRange(draft.open, draft.close);
    setSavingKey(`def:${row.doctor.id}`);
    try {
      await onUpdateDefaultSchedule(row.doctor.id, rangeLabel, false);
      emitToast(`Saved default hours for ${row.doctor.name}`, 'ok');
    } finally {
      setSavingKey(null);
    }
  };

  const handleResetDoctorForDay = async (docId: string, docName: string) => {
    setSavingKey(`doc:${docId}`);
    try {
      const res = await api.delete(`/receptionist/calendar/overrides/doctor/${selectedDateKey}/${docId}`);
      setOverrides({
        days: res.data?.days || {},
        doctors: res.data?.doctors || {},
      });
      emitToast(`Reset ${docName}`, 'info');
    } catch {
      emitToast('Failed to reset doctor override', 'err');
    } finally {
      setSavingKey(null);
    }
  };

  const dayRowsFiltered = useMemo(() => {
    return selectedDaySummary.resolvedDoctors.filter((row) => {
      if (dayStatusFilter === 'open') return !row.isOff;
      if (dayStatusFilter === 'off') return row.isOff;
      if (dayStatusFilter === 'override') return row.isOverridden;
      return true;
    });
  }, [selectedDaySummary.resolvedDoctors, dayStatusFilter]);

  const hourlyCoverage = useMemo(() => {
    const active = selectedDaySummary.resolvedDoctors.filter((r) => !r.isOff);
    const maxCount = Math.max(1, active.length);
    return COVERAGE_HOURS.map((hr) => {
      const pointMin = hr * 60;
      const count = active.filter((r) => {
        if (r.is24h) return true;
        const start = toMinutes(r.open);
        const end = toMinutes(r.close);
        if (end <= start) return pointMin >= start || pointMin < end;
        return pointMin >= start && pointMin < end;
      }).length;
      return { hour: hr, label: `${String(hr).padStart(2, '0')}:00`, count, pct: Math.round((count / maxCount) * 100) };
    });
  }, [selectedDaySummary.resolvedDoctors]);

  const selectedDateObj = useMemo(() => parseDateKey(selectedDateKey), [selectedDateKey]);

  return (
    <section
      data-testid="timetable-calendar-root"
      className={`rmd-card rmd-cal-minimal-shell ${isExpandedFull ? 'is-fullscreen' : ''}`}
    >
      {/* Top Minimalist Header: Large Month Left + Filter & Year Right */}
      <div className="rmd-cal-min-header">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' }}>
          <h2 className="rmd-cal-month-hero">{MONTH_ONLY_NAMES[cursorMonth]}</h2>
          {viewMode === 'week' && (
            <span className="rmd-mono rmd-muted" style={{ fontSize: 13 }}>
              Week {selectedWeek.weekIndex} ({selectedWeek.rangeLabel})
            </span>
          )}
          {viewMode === 'day' && (
            <span className="rmd-mono" style={{ fontSize: 13, color: 'var(--md-on-primary-container)' }}>
              {formatFullDate(selectedDateObj)}
            </span>
          )}
          {loadingOverrides && <Spinner size="xs" label="Syncing calendar" />}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', width: 190 }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--md-text-muted)' }} />
            <input
              type="text"
              className="rmd-input"
              style={{ paddingLeft: 28, minHeight: 32, fontSize: 12 }}
              placeholder="Search doctor or room..."
              value={doctorSearch}
              onChange={(e) => setDoctorSearch(e.target.value)}
            />
          </div>
          <select
            className="rmd-select"
            aria-label="Filter by department"
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            style={{ width: 'auto', minWidth: 160, minHeight: 32, fontSize: 12 }}
          >
            <option value="ALL">All Departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
          <span className="rmd-cal-year-hero rmd-num">{cursorYear}</span>
          <button
            type="button"
            onClick={() => setIsExpandedFull((p) => !p)}
            className="rmd-icon-btn"
            title={isExpandedFull ? 'Exit Full Screen' : 'Expand Calendar Full Screen'}
            aria-label={isExpandedFull ? 'Exit Full Screen' : 'Expand Calendar Full Screen'}
          >
            {isExpandedFull ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>

      {/* Center Stage: Minimalist Calendar Canvas */}
      <div className="rmd-cal-stage-body">
        {viewMode === 'month' && (
          <div className="rmd-cal-min-month">
            {/* Pill-bordered Weekday Capsule Header */}
            <div className="rmd-cal-pill-weekdays">
              {WEEKDAY_HEADERS.map((wd) => (
                <div key={wd} className="rmd-cal-pill-wd">{wd}</div>
              ))}
            </div>

            {/* Clean Rounded Square Day Cells */}
            <div className="rmd-cal-min-grid">
              {monthWeeks.flatMap((week) =>
                week.days.map((day) => {
                  const s = monthDaySummaries[day.key];
                  return (
                    <button
                      key={day.key}
                      type="button"
                      onClick={() => jumpToDate(day.key, 'day')}
                      className={[
                        'rmd-cal-square-day',
                        !day.inMonth ? 'is-outside' : '',
                        day.isToday ? 'is-today' : '',
                        s?.isClosed ? 'is-closed' : '',
                        day.key === selectedDateKey ? 'is-selected' : '',
                      ].filter(Boolean).join(' ')}
                    >
                      <span className="rmd-cal-sq-num rmd-num">{day.day}</span>
                      <span className={`rmd-cal-sq-status ${s?.isClosed ? 'is-off' : 'is-open'}`}>
                        {s?.isClosed ? 'Closed' : `${s?.openCount ?? 0} Open`}
                      </span>
                    </button>
                  );
                }),
              )}
            </div>
          </div>
        )}

        {viewMode === 'week' && (
          <div className="rmd-cal-week-grid">
            {selectedWeek.days.map((day) => {
              const s = monthDaySummaries[day.key] || computeDaySummary(day.key, filteredDoctors, overrides);
              const activeDocs = s.resolvedDoctors.filter((r) => !r.isOff);
              return (
                <div
                  key={day.key}
                  className={`rmd-cal-week-card ${day.isToday ? 'is-today' : ''} ${s.isClosed ? 'is-closed' : ''}`}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>
                        {WEEKDAY_HEADERS[(day.date.getDay() + 6) % 7]} · {formatShortDate(day.date)}
                      </div>
                      <div className="rmd-mono" style={{ fontSize: 11, color: 'var(--md-on-primary-container)', marginTop: 2 }}>
                        {s.windowLabel}
                      </div>
                    </div>
                    <span className={`rmd-badge ${s.isClosed ? 'rmd-badge-muted' : 'rmd-badge-green'}`}>
                      {s.isClosed ? 'CLOSED' : 'OPEN'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
                    {activeDocs.slice(0, 5).map((row) => (
                      <div key={row.doctor.id} className="rmd-cal-week-doc-pill">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.doctor.name}</span>
                        <span className="rmd-mono" style={{ fontSize: 10, color: 'var(--md-on-primary-container)', flexShrink: 0 }}>
                          {row.is24h ? '24h' : `${row.open}–${row.close}`}
                        </span>
                      </div>
                    ))}
                    {activeDocs.length === 0 && (
                      <div className="rmd-muted" style={{ fontSize: 11 }}>Closed</div>
                    )}
                  </div>

                  <button
                    type="button"
                    className="rmd-btn rmd-btn-sm rmd-btn-primary"
                    style={{ width: '100%' }}
                    onClick={() => jumpToDate(day.key, 'day')}
                  >
                    Open Day ({s.openCount})
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {viewMode === 'day' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="rmd-cal-day-kpis">
              <div className="rmd-card-elevated">
                <div className="rmd-label">Opening</div>
                <div className="rmd-cal-kpi-val rmd-mono">
                  {selectedDaySummary.isClosed ? 'CLOSED' : (selectedDaySummary.openTime ? formatTime12h(selectedDaySummary.openTime) : '—')}
                </div>
              </div>
              <div className="rmd-card-elevated">
                <div className="rmd-label">Closing</div>
                <div className="rmd-cal-kpi-val rmd-mono">
                  {selectedDaySummary.isClosed ? 'CLOSED' : (selectedDaySummary.closeTime ? formatTime12h(selectedDaySummary.closeTime) : '—')}
                </div>
              </div>
              <div className="rmd-card-elevated">
                <div className="rmd-label">Open Doctors</div>
                <div className="rmd-cal-kpi-val rmd-num">
                  {selectedDaySummary.openCount} / {selectedDaySummary.totalDoctors}
                </div>
              </div>
              <div className="rmd-card-elevated">
                <div className="rmd-label">Off / Closed</div>
                <div className="rmd-cal-kpi-val rmd-num">{selectedDaySummary.offCount}</div>
              </div>
            </div>

            <div className="rmd-card-elevated" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={dayClosedDraft}
                  onChange={(e) => setDayClosedDraft(e.target.checked)}
                />
                <span style={{ fontSize: 13, fontWeight: 600 }}>Mark Day Closed</span>
              </label>

              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {!dayClosedDraft && (
                  <>
                    <input
                      type="time"
                      aria-label="Clinic Open Time"
                      className="rmd-input rmd-mono"
                      style={{ width: 'auto', minHeight: 32 }}
                      value={dayOpenDraft}
                      onChange={(e) => setDayOpenDraft(e.target.value)}
                    />
                    <span className="rmd-muted">–</span>
                    <input
                      type="time"
                      aria-label="Clinic Close Time"
                      className="rmd-input rmd-mono"
                      style={{ width: 'auto', minHeight: 32 }}
                      value={dayCloseDraft}
                      onChange={(e) => setDayCloseDraft(e.target.value)}
                    />
                  </>
                )}
                <input
                  type="text"
                  className="rmd-input"
                  style={{ width: 200, minHeight: 32 }}
                  placeholder="Optional note..."
                  value={dayNoteDraft}
                  onChange={(e) => setDayNoteDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="rmd-pill-tab is-active"
                  style={{ minHeight: 32, padding: '4px 14px' }}
                  disabled={savingKey === `day:${selectedDateKey}`}
                  onClick={handleSaveDayOverride}
                >
                  {savingKey === `day:${selectedDateKey}` ? <Spinner size="xs" /> : <Save size={13} />}
                  <span>Save Day</span>
                </button>
                {selectedDaySummary.dayHasOverride && (
                  <button
                    type="button"
                    className="rmd-pill-tab"
                    style={{ minHeight: 32, padding: '4px 12px' }}
                    disabled={savingKey === `day:${selectedDateKey}`}
                    onClick={handleResetDayOverride}
                  >
                    <RotateCcw size={13} />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {[
                { id: 'all', label: `All (${selectedDaySummary.totalDoctors})` },
                { id: 'open', label: `Open (${selectedDaySummary.openCount})` },
                { id: 'off', label: `Closed (${selectedDaySummary.offCount})` },
                { id: 'override', label: `Overridden (${selectedDaySummary.resolvedDoctors.filter((r) => r.isOverridden).length})` },
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  className={`rmd-pill-tab ${dayStatusFilter === pill.id ? 'is-active' : ''}`}
                  style={{ minHeight: 32, padding: '4px 14px' }}
                  onClick={() => setDayStatusFilter(pill.id as typeof dayStatusFilter)}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            {/* Clean Roster Rows — Strictly Zero Fees Displayed */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {dayRowsFiltered.map((row) => {
                const draft = getDraft(row);
                const isSaving = savingKey === `doc:${row.doctor.id}` || savingKey === `def:${row.doctor.id}`;
                return (
                  <div key={row.doctor.id} className="rmd-cal-doc-row">
                    <div style={{ minWidth: 210, flex: '1 1 240px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>{row.doctor.name}</span>
                        <span className={`rmd-badge ${draft.isOff ? 'rmd-badge-muted' : 'rmd-badge-green'}`}>
                          {draft.isOff ? 'CLOSED' : 'OPEN'}
                        </span>
                      </div>
                      <div className="rmd-muted" style={{ fontSize: 12 }}>
                        {deptNameMap[row.doctor.department_id] || row.doctor.department_id} · {row.doctor.specialty} · {row.doctor.room_number}
                      </div>
                    </div>

                    <div className="rmd-cal-doc-controls">
                      <div>
                        <label className="rmd-label">Open</label>
                        <input
                          type="time"
                          className="rmd-input rmd-mono"
                          disabled={draft.isOff || selectedDaySummary.isHolidayClosed}
                          value={draft.open}
                          onChange={(e) => setDraftField(row.doctor.id, row, { open: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="rmd-label">Close</label>
                        <input
                          type="time"
                          className="rmd-input rmd-mono"
                          disabled={draft.isOff || selectedDaySummary.isHolidayClosed}
                          value={draft.close}
                          onChange={(e) => setDraftField(row.doctor.id, row, { close: e.target.value })}
                        />
                      </div>
                      <button
                        type="button"
                        className={`rmd-btn rmd-btn-sm ${!draft.isOff ? 'rmd-btn-primary' : ''}`}
                        disabled={selectedDaySummary.isHolidayClosed}
                        onClick={() => setDraftField(row.doctor.id, row, { isOff: !draft.isOff })}
                      >
                        {draft.isOff ? 'Mark Open' : 'Mark Off'}
                      </button>
                      <button
                        type="button"
                        className="rmd-btn rmd-btn-sm rmd-btn-primary"
                        disabled={isSaving || selectedDaySummary.isHolidayClosed}
                        onClick={() => handleSaveDoctorForDay(row)}
                      >
                        {isSaving ? <Spinner size="xs" /> : <Save size={12} />}
                        <span>This Day</span>
                      </button>
                      <button
                        type="button"
                        className="rmd-btn rmd-btn-sm"
                        disabled={isSaving || draft.isOff}
                        onClick={() => handleSaveDoctorDefault(row)}
                      >
                        All Days
                      </button>
                      {row.isOverridden && (
                        <button
                          type="button"
                          className="rmd-btn rmd-btn-sm"
                          disabled={isSaving}
                          onClick={() => handleResetDoctorForDay(row.doctor.id, row.doctor.name)}
                        >
                          <RotateCcw size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Footer Bar: Left/Right Nav + Month/Week/Day Mode Switcher */}
      <footer className="rmd-cal-min-footer" data-testid="calendar-bottom-controls">
        <div className="rmd-cal-footer-rule" />
        <div className="rmd-cal-footer-bar">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="calendar-prev-btn"
              className="rmd-btn rmd-btn-sm"
              onClick={() => shiftPeriod(-1)}
              aria-label="Previous period"
            >
              <ChevronLeft size={14} />
            </button>
            <button type="button" className="rmd-btn rmd-btn-sm" onClick={goToday}>
              Today
            </button>
            <button
              type="button"
              data-testid="calendar-next-btn"
              className="rmd-btn rmd-btn-sm"
              onClick={() => shiftPeriod(1)}
              aria-label="Next period"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="rmd-cal-mode-pills" role="tablist" aria-label="Calendar view mode">
            {(['month', 'week', 'day'] as CalendarViewMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                data-testid={`calendar-mode-${mode}`}
                aria-selected={viewMode === mode}
                className={`rmd-top-pill ${viewMode === mode ? 'is-active' : ''}`}
                onClick={() => setViewMode(mode)}
              >
                {mode === 'month' ? 'Month' : mode === 'week' ? 'Week' : 'Day'}
              </button>
            ))}
          </div>
        </div>
      </footer>
    </section>
  );
}
