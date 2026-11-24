// Local days (04-UI-SPEC §18.4, D1, D4, D7): team counters are UTC hour documents, and the dashboard
// groups them into the days of this computer's time zone. A UTC hour belongs to the local day its
// start falls in, so a zone half an hour off UTC never splits an hour; "the last 7 days" is today and
// the 6 days before. Calendar days are counted on the calendar itself (Date.UTC), so a
// daylight-saving change never adds or drops a day. Pure: the time and the zone are arguments, the
// zone defaulting to this computer's. Every date reads in en-US: "Nov 22", "Today, Nov 22",
// "Fri, Nov 20", "Nov 16 – 22", "Sat, Nov 21 · 2–3 PM".
import {
  aggregateRange,
  HOUR_LENGTH_MS,
  type HourDoc,
  type HourPoint,
  hourKey,
  hourSeries,
  hourStartMs,
  type RangeAggregate,
} from '@ratchet/router';
import { noReviewedTickets, noReviewedTicketsYet } from './dashboard-text.ts';

// A day on the calendar: its ID ("2026-11-22"), its parts (month 1 to 12) and its weekday (0 is
// Sunday).
export type LocalDay = {
  readonly id: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
};

// The ranges the dashboard offers (UI-SPEC D1).
export type RangeLength = 7 | 30;

const DAY_MS = 24 * HOUR_LENGTH_MS;
// The widest offsets from UTC a zone uses: no local midnight falls more than 14 hours before the
// UTC midnight of the same date (UTC+14), or 12 hours after it (UTC−12).
const EARLIEST_OFFSET_MS = 14 * HOUR_LENGTH_MS;

const pad = (value: number, width = 2) => String(value).padStart(width, '0');
// Newer ICU data puts a narrow no-break space before AM and PM; one plain space everywhere keeps the
// strings the same in every browser and in tests.
const SPACES = /[  ]/g;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  let found = formats.get(key);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-US', options);
    formats.set(key, found);
  }
  return found;
}

function calendarParts(tz: string | undefined) {
  return format(`date|${tz ?? ''}`, {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
}

// The calendar day with these parts; the weekday from the calendar.
function dayFrom(year: number, month: number, day: number): LocalDay {
  const at = Date.UTC(year, month - 1, day);
  const when = new Date(at);
  const y = when.getUTCFullYear();
  const m = when.getUTCMonth() + 1;
  const d = when.getUTCDate();
  return {
    id: `${pad(y, 4)}-${pad(m)}-${pad(d)}`,
    year: y,
    month: m,
    day: d,
    weekday: when.getUTCDay(),
  };
}

// The local day an instant falls in, in the zone.
export function calendarDay(atMs: number, tz?: string): LocalDay {
  const parts = calendarParts(tz).formatToParts(atMs);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return dayFrom(part('year'), part('month'), part('day'));
}

// The day `delta` days after (or before) this one, on the calendar.
export function shiftDay(day: LocalDay, delta: number): LocalDay {
  return dayFrom(day.year, day.month, day.day + delta);
}

// The local day of a UTC hour document: the day its hour starts in. '' for a key that is not a real
// hour.
export function dayOf(key: string, tz?: string): string {
  const start = hourStartMs(key);
  return Number.isNaN(start) ? '' : calendarDay(start, tz).id;
}

// The range's days, oldest first: today (in the zone) and the days before it.
export function localDays(range: number, now: number, tz?: string): LocalDay[] {
  const today = calendarDay(now, tz);
  return Array.from({ length: range }, (_, index) => shiftDay(today, index - (range - 1)));
}

// The lowest hour key the range's listeners ask for: no later than the first day's local midnight
// in any zone. The dashboard keeps only the hours whose day (dayOf) is in the range.
export function rangeStartKey(days: readonly LocalDay[]): string {
  const first = days[0];
  if (first === undefined) throw new RangeError('rangeStartKey: a range has at least one day');
  return hourKey(Date.UTC(first.year, first.month - 1, first.day) - EARLIEST_OFFSET_MS);
}

// The day's date on the calendar, as a UTC instant at its noon, for formatting its parts.
function noonOf(day: LocalDay): number {
  return Date.UTC(day.year, day.month - 1, day.day, 12);
}

// "Nov 22", with the year when it isn't today's year ("Dec 28, 2025").
export function shortDate(day: LocalDay, today: LocalDay): string {
  const monthDay = format('md', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(
    noonOf(day),
  );
  return day.year === today.year ? monthDay : `${monthDay}, ${day.year}`;
}

function weekdayOf(day: LocalDay): string {
  return format('wd', { timeZone: 'UTC', weekday: 'short' }).format(noonOf(day));
}

// A day row's name (D7): "Today, Nov 22", "Yesterday, Nov 21", "Fri, Nov 20".
export function dayLabel(day: LocalDay, today: LocalDay): string {
  const date = shortDate(day, today);
  if (day.id === today.id) return `Today, ${date}`;
  if (day.id === shiftDay(today, -1).id) return `Yesterday, ${date}`;
  return `${weekdayOf(day)}, ${date}`;
}

// A run of days (§18.4): "Nov 16 – 22" in one month, "Oct 24 – Nov 22" across months, each end with
// its year when that isn't today's year. One day reads as its date.
export function daySpan(first: LocalDay, last: LocalDay, today: LocalDay): string {
  if (first.id === last.id) return shortDate(first, today);
  const sameMonth = first.year === last.year && first.month === last.month;
  if (!sameMonth || first.year !== today.year) {
    return `${shortDate(first, today)} – ${shortDate(last, today)}`;
  }
  return `${shortDate(first, today)} – ${last.day}`;
}

// "2 PM", "11:30 AM": a clock time in the zone, its minutes shown only when they aren't :00.
function clockParts(atMs: number, tz: string | undefined): { time: string; period: string } {
  const parts = format(`clock|${tz ?? ''}`, {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(atMs);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  const minute = value('minute');
  return {
    time: minute === '00' ? value('hour') : `${value('hour')}:${minute}`,
    period: value('dayPeriod').replace(SPACES, ' ').toUpperCase(),
  };
}

// An hour in local time (§18.4): "2–3 PM", "11 AM–12 PM", "11:30 AM–12:30 PM".
export function hourSpan(key: string, tz?: string): string {
  const start = hourStartMs(key);
  if (Number.isNaN(start)) return '';
  const from = clockParts(start, tz);
  const to = clockParts(start + HOUR_LENGTH_MS, tz);
  return from.period === to.period
    ? `${from.time}–${to.time} ${to.period}`
    : `${from.time} ${from.period}–${to.time} ${to.period}`;
}

// The tooltip's and the table's hour (§10.3): "Sat, Nov 21 · 2–3 PM", the day its hour starts in.
export function hourLabel(key: string, today: LocalDay, tz?: string): string {
  const start = hourStartMs(key);
  if (Number.isNaN(start)) return '';
  const day = calendarDay(start, tz);
  return `${weekdayOf(day)}, ${shortDate(day, today)} · ${hourSpan(key, tz)}`;
}

// Whole days from one day to another on the calendar (positive when `to` is later).
export function daysBetween(from: LocalDay, to: LocalDay): number {
  return Math.round((noonOf(to) - noonOf(from)) / DAY_MS);
}

// A range's snapshot, grouped into its local days (D-36): the range's totals, each day's (empty days
// included, oldest first), and the range's hours with reviewed tickets, placed over the range's
// cumulative count and tagged with their day. Documents of other days (the listeners ask for a few
// hours before the first day) are left out.
export type DayView = { day: LocalDay; aggregate: RangeAggregate };
export type RangeView = {
  days: readonly LocalDay[];
  range: RangeAggregate;
  byDay: readonly DayView[];
  hours: readonly (HourPoint & { day: string })[];
};

export function rangeView(
  hours: readonly HourDoc[],
  details: readonly HourDoc[],
  days: readonly LocalDay[],
  tz?: string,
): RangeView {
  const ids = new Set(days.map((day) => day.id));
  const inRange = (doc: HourDoc) => ids.has(dayOf(doc.id, tz));
  const rangeHours = hours.filter(inRange);
  const rangeDetails = details.filter(inRange);
  const group = (docs: readonly HourDoc[]) => {
    const groups = new Map<string, HourDoc[]>();
    for (const doc of docs) {
      const day = dayOf(doc.id, tz);
      groups.set(day, [...(groups.get(day) ?? []), doc]);
    }
    return groups;
  };
  const hoursByDay = group(rangeHours);
  const detailsByDay = group(rangeDetails);
  return {
    days,
    range: aggregateRange(rangeHours, rangeDetails),
    byDay: days.map((day) => ({
      day,
      aggregate: aggregateRange(hoursByDay.get(day.id) ?? [], detailsByDay.get(day.id) ?? []),
    })),
    hours: hourSeries(rangeHours).map((point) => ({ ...point, day: dayOf(point.key, tz) })),
  };
}

// D7's rows, newest first: each day with reviewed tickets (today's "so far"); today with none reads
// "no reviewed tickets yet"; other empty days fold, consecutive ones into one line ("Nov 18 – 19: no
// reviewed tickets") and a single one under its own name. Keys follow the days, so a live update
// changes only today's row, in place, and rows never reorder.
export type DayLogRow =
  | { kind: 'day'; key: string; label: string; soFar: boolean; aggregate: RangeAggregate }
  | { kind: 'empty'; key: string; text: string };

export function dayLogRows(byDay: readonly DayView[], today: LocalDay): DayLogRow[] {
  const rows: DayLogRow[] = [];
  // A run of empty days before today, newest first.
  let run: LocalDay[] = [];
  const fold = () => {
    const newest = run[0];
    const oldest = run.at(-1);
    if (newest === undefined || oldest === undefined) return;
    const name = run.length === 1 ? dayLabel(newest, today) : daySpan(oldest, newest, today);
    rows.push({ kind: 'empty', key: oldest.id, text: noReviewedTickets(name) });
    run = [];
  };
  for (const entry of [...byDay].reverse()) {
    const isToday = entry.day.id === today.id;
    if (entry.aggregate.reviewed > 0) {
      fold();
      rows.push({
        kind: 'day',
        key: entry.day.id,
        label: dayLabel(entry.day, today),
        soFar: isToday,
        aggregate: entry.aggregate,
      });
    } else if (isToday) {
      fold();
      rows.push({
        kind: 'empty',
        key: entry.day.id,
        text: noReviewedTicketsYet(dayLabel(entry.day, today)),
      });
    } else {
      run.push(entry.day);
    }
  }
  fold();
  return rows;
}
