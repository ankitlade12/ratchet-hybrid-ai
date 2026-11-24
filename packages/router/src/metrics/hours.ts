// Hour keys (D-15, Pitfall 23): team counters live in one document per UTC hour, keyed
// yyyymmddHH. The key is always UTC, whatever the device's time zone, so devices across zones and a
// daylight-saving change add to the same hour; the dashboard groups hours into local days itself.

export const HOUR_LENGTH_MS = 3_600_000;
const HOUR_KEY = /^(\d{4})(\d{2})(\d{2})(\d{2})$/;

const pad = (value: number) => String(value).padStart(2, '0');

// The proleptic Gregorian date of a day count since 1970-01-01 (H. Hinnant's civil_from_days), so
// the router names hours by arithmetic and never constructs a Date (its purity test forbids one).
function civil(days: number): { year: number; month: number; day: number } {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1_460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

// The key of an instant, or null when it has none (not a finite time, or a year outside 1000 to
// 9999).
function format(atMs: number): string | null {
  if (!Number.isFinite(atMs)) return null;
  const hours = Math.floor(atMs / HOUR_LENGTH_MS);
  const days = Math.floor(hours / 24);
  const { year, month, day } = civil(days);
  if (year < 1000 || year > 9999) return null;
  return `${year}${pad(month)}${pad(day)}${pad(hours - days * 24)}`;
}

// The UTC hour an instant falls in, as yyyymmddHH.
export function hourKey(atMs: number): string {
  const key = format(atMs);
  if (key === null) throw new RangeError('hourKey: not a time with a four-digit year');
  return key;
}

// The instant an hour key starts, or NaN for a string that is not a real UTC hour: Feb 30, hour 24,
// month 13 and anything other than exactly ten digits all read NaN.
export function hourStartMs(key: string): number {
  const match = HOUR_KEY.exec(key);
  if (match === null) return Number.NaN;
  const [year, month, day, hour] = match.slice(1).map(Number) as [number, number, number, number];
  const start = Date.UTC(year, month - 1, day, hour);
  return format(start) === key ? start : Number.NaN;
}

export function isHourKey(key: string): boolean {
  return !Number.isNaN(hourStartMs(key));
}
