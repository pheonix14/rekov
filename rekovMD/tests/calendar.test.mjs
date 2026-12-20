import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthWeeks,
  computeDaySummary,
  formatShiftRange,
  formatTime12h,
  parseShiftWindow,
} from '../receptionist/calendarUtils.ts';

test('parseShiftWindow handles 12h ranges, 24h shifts, and defaults cleanly', () => {
  const std = parseShiftWindow('08:30 AM - 04:30 PM');
  assert.equal(std.open, '08:30');
  assert.equal(std.close, '16:30');
  assert.equal(std.is24h, false);
  assert.equal(std.label, '08:30 AM - 04:30 PM');

  const full = parseShiftWindow('24 Hours Shift');
  assert.equal(full.is24h, true);
  assert.equal(full.open, '00:00');
  assert.equal(full.close, '23:59');
  assert.equal(full.label, '24 Hours');

  assert.equal(formatTime12h('00:00'), '12:00 AM');
  assert.equal(formatTime12h('18:15'), '06:15 PM');
  assert.equal(formatShiftRange('09:00', '17:00'), '09:00 AM - 05:00 PM');
});

test('buildMonthWeeks builds Monday-first weeks covering today month cleanly', () => {
  const today = new Date(2026, 11, 19); // Dec 19, 2026
  const weeks = buildMonthWeeks(2026, 11, today);
  assert.equal(weeks.length, 5);
  assert.equal(weeks[0].days.length, 7);
  assert.equal(weeks[0].days[0].key, '2026-11-30'); // Mon before Dec 1 (Tue)
  assert.equal(weeks[4].days[6].key, '2027-01-03'); // Sun after Dec 31 (Thu)

  const todayCells = weeks.flatMap((w) => w.days).filter((d) => d.isToday);
  assert.equal(todayCells.length, 1);
  assert.equal(todayCells[0].key, '2026-12-19');
  const inMonthCount = weeks.flatMap((w) => w.days).filter((d) => d.inMonth).length;
  assert.equal(inMonthCount, 31);
});

test('computeDaySummary computes opening/closing windows and respects overrides', () => {
  const docs = [
    { id: 'doc_1', name: 'Dr. A', is_available: true, shift_schedule: '08:00 AM - 04:00 PM' },
    { id: 'doc_2', name: 'Dr. B', is_available: true, shift_schedule: '10:00 AM - 06:00 PM' },
    { id: 'doc_3', name: 'Dr. C', is_available: false, shift_schedule: '09:00 AM - 05:00 PM' },
  ];
  const base = computeDaySummary('2026-12-19', docs, { days: {}, doctors: {} });
  assert.equal(base.openTime, '08:00');
  assert.equal(base.closeTime, '18:00');
  assert.equal(base.openCount, 2);
  assert.equal(base.offCount, 1);
  assert.equal(base.isClosed, false);

  const holiday = computeDaySummary('2026-12-25', docs, {
    days: { '2026-12-25': { is_closed: true, note: 'Christmas' } },
    doctors: {},
  });
  assert.equal(holiday.isClosed, true);
  assert.equal(holiday.isHolidayClosed, true);
  assert.equal(holiday.openCount, 0);
  assert.equal(holiday.offCount, 3);

  const custom = computeDaySummary('2026-12-20', docs, {
    days: {},
    doctors: {
      '2026-12-20': {
        doc_1: { is_off: false, open_time: '07:00', close_time: '13:00' },
        doc_2: { is_off: true },
      },
    },
  });
  assert.equal(custom.openTime, '07:00');
  assert.equal(custom.closeTime, '13:00');
  assert.equal(custom.openCount, 1);
  assert.equal(custom.offCount, 2);
  assert.equal(custom.overrideCount, 2);
});
