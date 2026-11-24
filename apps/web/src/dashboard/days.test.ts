import { hourKey } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import {
  calendarDay,
  dayLabel,
  dayLogRows,
  dayOf,
  daySpan,
  daysBetween,
  hourLabel,
  hourSpan,
  localDays,
  rangeStartKey,
  rangeView,
  shiftDay,
  shortDate,
} from './days.ts';

// Local days (04-UI-SPEC §18.4): a UTC hour document belongs to the local day of its start, in this
// computer's zone; the 7-day range is today and the 6 days before. Two zones are pinned: Chicago
// (UTC−6 in late November) and Kolkata (UTC+5:30, where an hour starts on the half hour).
const CHICAGO = 'America/Chicago';
const KOLKATA = 'Asia/Kolkata';
const at = (iso: string) => Date.parse(iso);

describe('dayOf: a UTC hour belongs to the local day its start falls in', () => {
  test('in Chicago, 05:00 UTC starts at 23:00 the evening before', () => {
    expect(dayOf('2026112305', CHICAGO)).toBe('2026-11-22');
    expect(dayOf('2026112306', CHICAGO)).toBe('2026-11-23');
  });

  test('in Kolkata, 18:00 UTC starts at 23:30 and stays on that day though most of it is the next', () => {
    expect(dayOf('2026112218', KOLKATA)).toBe('2026-11-22');
    expect(dayOf('2026112219', KOLKATA)).toBe('2026-11-23');
  });

  test('the same hour can be on different days in the two zones', () => {
    expect(dayOf('2026112303', CHICAGO)).toBe('2026-11-22');
    expect(dayOf('2026112303', KOLKATA)).toBe('2026-11-23');
  });

  test('a key that is not a real hour has no day', () => {
    expect(dayOf('2026113024', CHICAGO)).toBe('');
  });
});

describe('localDays: the range is today and the days before it', () => {
  test('the last 7 days in Chicago on the evening of Nov 22 are Nov 16 to 22, oldest first', () => {
    const days = localDays(7, at('2026-11-22T20:00:00-06:00'), CHICAGO);
    expect(days.map((day) => day.id)).toEqual([
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ]);
    expect(days.at(-1)?.weekday).toBe(0);
  });

  test('the same instant in Kolkata is already Nov 23, so its range is Nov 17 to 23', () => {
    const days = localDays(7, at('2026-11-22T20:00:00-06:00'), KOLKATA);
    expect(days[0]?.id).toBe('2026-11-17');
    expect(days.at(-1)?.id).toBe('2026-11-23');
  });

  test('30 days across the end of daylight saving (Nov 1) and a month boundary count 30 calendar days', () => {
    const days = localDays(30, at('2026-11-22T09:00:00-06:00'), CHICAGO);
    expect(days).toHaveLength(30);
    expect(days[0]?.id).toBe('2026-10-24');
    expect(new Set(days.map((day) => day.id)).size).toBe(30);
    const [first] = days;
    const last = days.at(-1);
    expect(first !== undefined && last !== undefined && daysBetween(first, last)).toBe(29);
  });

  test('the listeners’ first key is before the first day’s local midnight in any zone', () => {
    const days = localDays(7, at('2026-11-22T20:00:00-06:00'), CHICAGO);
    const start = rangeStartKey(days);
    // Chicago's midnight starting Nov 16 is 06:00 UTC; the first key is earlier, never later.
    expect(start <= hourKey(at('2026-11-16T00:00:00-06:00'))).toBe(true);
    expect(start <= hourKey(at('2026-11-16T00:00:00+14:00'))).toBe(true);
    expect(dayOf(start, CHICAGO) < '2026-11-16').toBe(true);
  });
});

describe('dates and spans (§18.4)', () => {
  const today = calendarDay(at('2026-11-22T12:00:00-06:00'), CHICAGO);

  test('day rows: today, yesterday, then the weekday', () => {
    expect(dayLabel(today, today)).toBe('Today, Nov 22');
    expect(dayLabel(shiftDay(today, -1), today)).toBe('Yesterday, Nov 21');
    expect(dayLabel(shiftDay(today, -2), today)).toBe('Fri, Nov 20');
    expect(dayLabel(shiftDay(today, -4), today)).toBe('Wed, Nov 18');
  });

  test('a date carries its year only when it isn’t this year', () => {
    expect(shortDate(today, today)).toBe('Nov 22');
    expect(shortDate(shiftDay(today, -330), today)).toBe('Dec 27, 2025');
  });

  test('spans: one month, two months, and a single day', () => {
    expect(daySpan(shiftDay(today, -6), today, today)).toBe('Nov 16 – 22');
    expect(daySpan(shiftDay(today, -29), today, today)).toBe('Oct 24 – Nov 22');
    expect(daySpan(shiftDay(today, -4), shiftDay(today, -3), today)).toBe('Nov 18 – 19');
    expect(daySpan(today, today, today)).toBe('Nov 22');
  });

  test('hours in local time: “2–3 PM”, “11 AM–12 PM”, and on the half hour in Kolkata', () => {
    expect(hourSpan(hourKey(at('2026-11-21T14:00:00-06:00')), CHICAGO)).toBe('2–3 PM');
    expect(hourSpan(hourKey(at('2026-11-21T11:00:00-06:00')), CHICAGO)).toBe('11 AM–12 PM');
    expect(hourSpan(hourKey(at('2026-11-21T23:00:00-06:00')), CHICAGO)).toBe('11 PM–12 AM');
    expect(hourSpan('2026112106', KOLKATA)).toBe('11:30 AM–12:30 PM');
  });

  test('the tooltip’s hour names its day: “Sat, Nov 21 · 2–3 PM”', () => {
    expect(hourLabel(hourKey(at('2026-11-21T14:00:00-06:00')), today, CHICAGO)).toBe(
      'Sat, Nov 21 · 2–3 PM',
    );
  });
});

describe('rangeView: a snapshot grouped into the range’s local days', () => {
  const now = at('2026-11-22T20:00:00-06:00');
  const days = localDays(7, now, CHICAGO);
  const doc = (iso: string, data: Record<string, number>) => ({ id: hourKey(at(iso)), data });
  const hours = [
    // The listeners ask for hours before the range; this one is Nov 15 in Chicago, left out.
    doc('2026-11-15T22:00:00-06:00', { reviewed: 9, byNanoV: 9 }),
    doc('2026-11-16T09:00:00-06:00', { reviewed: 4, byNanoV: 1, byCloud: 3, triAgCloud: 3 }),
    // 23:30 on Nov 22 is the 23:00 hour, Nov 22's, though it ends on Nov 23 UTC.
    doc('2026-11-22T23:30:00-06:00', { reviewed: 2, byNanoV: 2, triAgNanoV: 2 }),
    doc('2026-11-22T08:00:00-06:00', { reviewed: 6, byNanoV: 3, byCloud: 3, triAgNanoV: 3 }),
  ];
  const details = [doc('2026-11-22T08:00:00-06:00', { drShownCloud: 2 })];
  const view = rangeView(hours, details, days, CHICAGO);

  test('the range sums only its own days’ documents', () => {
    expect(view.range.reviewed).toBe(12);
    expect(view.range.drafts.shownOnDevice).toEqual({ a: 0, n: 2 });
  });

  test('every range day has its row, oldest first, empty days included', () => {
    expect(view.byDay.map((entry) => [entry.day.id, entry.aggregate.reviewed])).toEqual([
      ['2026-11-16', 4],
      ['2026-11-17', 0],
      ['2026-11-18', 0],
      ['2026-11-19', 0],
      ['2026-11-20', 0],
      ['2026-11-21', 0],
      ['2026-11-22', 8],
    ]);
  });

  test('the hours are placed over the range’s cumulative count, in time order, with their day', () => {
    expect(view.hours.map((hour) => [hour.day, hour.before, hour.reviewed])).toEqual([
      ['2026-11-16', 0, 4],
      ['2026-11-22', 4, 6],
      ['2026-11-22', 10, 2],
    ]);
  });
});

describe('the day log (D7): newest first, today so far, empty days folded', () => {
  const now = at('2026-11-22T09:30:00-06:00');
  const days = localDays(7, now, CHICAGO);
  const today = days.at(-1) ?? calendarDay(now, CHICAGO);
  // Reviewed tickets per day, Nov 16 to 22.
  function log(counts: readonly number[]) {
    const hours = counts.flatMap((reviewed, index) =>
      reviewed === 0
        ? []
        : [{ id: hourKey(at(`2026-11-${16 + index}T10:00:00-06:00`)), data: { reviewed } }],
    );
    return dayLogRows(rangeView(hours, [], days, CHICAGO).byDay, today);
  }
  const shape = (rows: ReturnType<typeof dayLogRows>) =>
    rows.map((row) =>
      row.kind === 'day' ? `${row.label}${row.soFar ? ' (so far)' : ''}` : row.text,
    );

  test('consecutive empty days fold into one line; a single one keeps its name', () => {
    expect(shape(log([30, 40, 0, 0, 50, 0, 41]))).toEqual([
      'Today, Nov 22 (so far)',
      'Yesterday, Nov 21: no reviewed tickets',
      'Fri, Nov 20',
      'Nov 18 – 19: no reviewed tickets',
      'Tue, Nov 17',
      'Mon, Nov 16',
    ]);
  });

  test('a single empty day reads its weekday', () => {
    expect(shape(log([30, 40, 0, 12, 50, 9, 41]))).toContain('Wed, Nov 18: no reviewed tickets');
  });

  test('today with none reads “no reviewed tickets yet”, and is never folded with the days before', () => {
    expect(shape(log([30, 0, 0, 0, 0, 0, 0]))).toEqual([
      'Today, Nov 22: no reviewed tickets yet',
      'Nov 17 – 21: no reviewed tickets',
      'Mon, Nov 16',
    ]);
  });

  test('each day row keeps its day’s counts, so a live update changes only today’s, in place', () => {
    const rows = log([30, 40, 0, 0, 50, 0, 41]);
    const first = rows[0];
    expect(first?.kind === 'day' && first.aggregate.reviewed).toBe(41);
    expect(rows.map((row) => row.key)).toEqual([
      '2026-11-22',
      '2026-11-21',
      '2026-11-20',
      '2026-11-18',
      '2026-11-17',
      '2026-11-16',
    ]);
  });
});
