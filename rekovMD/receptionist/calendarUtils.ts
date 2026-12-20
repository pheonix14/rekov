export interface CalendarDayOverride {
  is_closed: boolean;
  open_time?: string | null;
  close_time?: string | null;
  note?: string;
  updated_at?: string;
}

export interface CalendarDoctorOverride {
  is_off: boolean;
  open_time?: string | null;
  close_time?: string | null;
  note?: string;
  updated_at?: string;
}

export interface CalendarOverridesStore {
  days: Record<string, CalendarDayOverride>;
  doctors: Record<string, Record<string, CalendarDoctorOverride>>;
}

export interface ShiftWindow {
  open: string;
  close: string;
  is24h: boolean;
  label: string;
}

export interface CalendarDayCell {
  date: Date;
  key: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

export interface CalendarWeekRow {
  weekIndex: number;
  label: string;
  rangeLabel: string;
  days: CalendarDayCell[];
}

export interface ResolvedDoctorShift {
  doctor: any;
  open: string;
  close: string;
  is24h: boolean;
  isOff: boolean;
  isOverridden: boolean;
  note: string;
  windowLabel: string;
}

export interface DayScheduleSummary {
  dateKey: string;
  isHolidayClosed: boolean;
  isClosed: boolean;
  dayNote: string;
  dayHasOverride: boolean;
  openTime: string | null;
  closeTime: string | null;
  windowLabel: string;
  openCount: number;
  offCount: number;
  overrideCount: number;
  totalDoctors: number;
  resolvedDoctors: ResolvedDoctorShift[];
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map((x) => parseInt(x, 10));
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

export function getMonthLabel(year: number, month: number): string {
  return `${MONTH_NAMES[month]} ${year}`;
}

export function formatShortDate(d: Date): string {
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}`;
}

export function formatFullDate(d: Date): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return `${days[d.getDay()]}, ${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function formatTime12h(hhmm: string): string {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return hhmm || '—';
  const [hRaw, mRaw] = hhmm.split(':').map((x) => parseInt(x, 10));
  const suffix = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${pad2(h12)}:${pad2(mRaw)} ${suffix}`;
}

export function formatShiftRange(openHHMM: string, closeHHMM: string): string {
  if (openHHMM === '00:00' && (closeHHMM === '23:59' || closeHHMM === '24:00')) {
    return '24 Hours';
  }
  return `${formatTime12h(openHHMM)} - ${formatTime12h(closeHHMM)}`;
}

function parseSingleTimeToken(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  if (!m) return null;
  let hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ampm = m[3]?.toUpperCase();
  if (ampm === 'PM' && hh < 12) hh += 12;
  if (ampm === 'AM' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${pad2(hh)}:${pad2(mm)}`;
}

export function parseShiftWindow(raw?: string | null): ShiftWindow {
  const text = String(raw || '').trim();
  if (!text) {
    return { open: '09:00', close: '17:00', is24h: false, label: '09:00 AM - 05:00 PM' };
  }
  if (/24\s*h/i.test(text) || /24\s*hours/i.test(text)) {
    return { open: '00:00', close: '23:59', is24h: true, label: '24 Hours' };
  }
  const parts = text.split(/\s*[-–—]\s*/);
  if (parts.length === 2) {
    const op = parseSingleTimeToken(parts[0]);
    const cl = parseSingleTimeToken(parts[1]);
    if (op && cl) {
      return { open: op, close: cl, is24h: false, label: formatShiftRange(op, cl) };
    }
  }
  return { open: '09:00', close: '17:00', is24h: false, label: text };
}

export function toMinutes(hhmm: string): number {
  const [h, m] = (hhmm || '00:00').split(':').map((x) => parseInt(x, 10));
  return (isNaN(h) ? 0 : h) * 60 + (isNaN(m) ? 0 : m);
}

/**
 * Build Monday-first weeks covering the entire requested month.
 */
export function buildMonthWeeks(year: number, month: number, today: Date = new Date()): CalendarWeekRow[] {
  const todayKey = toDateKey(today);
  const firstOfMonth = new Date(year, month, 1);
  const startOffset = (firstOfMonth.getDay() + 6) % 7; // Mon=0 ... Sun=6
  const startDate = new Date(year, month, 1 - startOffset);

  const lastOfMonth = new Date(year, month + 1, 0);
  const endOffset = (7 - ((lastOfMonth.getDay() + 6) % 7) - 1 + 7) % 7;
  const endDate = new Date(year, month, lastOfMonth.getDate() + endOffset);

  const weeks: CalendarWeekRow[] = [];
  const cursor = new Date(startDate);
  let weekIndex = 1;

  while (cursor <= endDate) {
    const days: CalendarDayCell[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(cursor);
      days.push({
        date: d,
        key: toDateKey(d),
        day: d.getDate(),
        inMonth: d.getMonth() === month,
        isToday: toDateKey(d) === todayKey,
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push({
      weekIndex,
      label: `W${weekIndex}`,
      rangeLabel: `${formatShortDate(days[0].date)} – ${formatShortDate(days[6].date)}`,
      days,
    });
    weekIndex += 1;
  }

  return weeks;
}

export function computeDaySummary(
  dateKey: string,
  doctors: any[],
  overrides: CalendarOverridesStore,
): DayScheduleSummary {
  const dayOverride = overrides.days?.[dateKey];
  const dayDocOverrides = overrides.doctors?.[dateKey] || {};
  const isHolidayClosed = Boolean(dayOverride?.is_closed);
  const dayNote = dayOverride?.note || '';

  const resolvedDoctors: ResolvedDoctorShift[] = doctors.map((doc) => {
    const base = parseShiftWindow(doc.shift_schedule);
    const docOv = dayDocOverrides[doc.id];
    const hasDocOv = Boolean(docOv);
    const isOff = isHolidayClosed || (hasDocOv ? Boolean(docOv.is_off) : !Boolean(doc.is_available));
    const open = (docOv?.open_time || base.open);
    const close = (docOv?.close_time || base.close);
    const is24h = !docOv?.open_time && !docOv?.close_time && base.is24h;
    const windowLabel = isOff ? 'Closed / Off' : is24h ? '24 Hours' : formatShiftRange(open, close);
    return {
      doctor: doc,
      open,
      close,
      is24h,
      isOff,
      isOverridden: hasDocOv,
      note: docOv?.note || '',
      windowLabel,
    };
  });

  const activeList = resolvedDoctors.filter((r) => !r.isOff);
  const overrideCount = resolvedDoctors.filter((r) => r.isOverridden).length + (dayOverride ? 1 : 0);

  let openTime: string | null = null;
  let closeTime: string | null = null;
  let windowLabel = 'Closed';

  if (isHolidayClosed || activeList.length === 0) {
    openTime = null;
    closeTime = null;
    windowLabel = isHolidayClosed ? 'Holiday · Closed' : 'Closed';
  } else if (dayOverride?.open_time && dayOverride?.close_time) {
    openTime = dayOverride.open_time;
    closeTime = dayOverride.close_time;
    windowLabel = formatShiftRange(openTime, closeTime);
  } else if (activeList.some((r) => r.is24h)) {
    openTime = '00:00';
    closeTime = '23:59';
    windowLabel = '24 Hours';
  } else {
    const sortedOpens = activeList.map((r) => r.open).sort((a, b) => toMinutes(a) - toMinutes(b));
    const sortedCloses = activeList.map((r) => r.close).sort((a, b) => toMinutes(a) - toMinutes(b));
    openTime = sortedOpens[0];
    closeTime = sortedCloses[sortedCloses.length - 1];
    windowLabel = formatShiftRange(openTime, closeTime);
  }

  return {
    dateKey,
    isHolidayClosed,
    isClosed: isHolidayClosed || activeList.length === 0,
    dayNote,
    dayHasOverride: Boolean(dayOverride),
    openTime,
    closeTime,
    windowLabel,
    openCount: activeList.length,
    offCount: resolvedDoctors.length - activeList.length,
    overrideCount,
    totalDoctors: resolvedDoctors.length,
    resolvedDoctors,
  };
}
