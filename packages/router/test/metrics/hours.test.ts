import { fc, test as prop } from '@fast-check/vitest';
import { describe, expect, test } from 'vitest';
import { HOUR_LENGTH_MS, hourKey, hourStartMs, isHourKey } from '../../src/metrics/hours.ts';

// Team counters are keyed by the UTC hour (D-15, Pitfall 23), whatever the device's time zone.
describe('hourKey', () => {
  test('names the UTC hour as yyyymmddHH', () => {
    expect(hourKey(Date.UTC(2026, 10, 22, 9, 15))).toBe('2026112209');
  });

  test('changes hour on the hour, and day, month and year across UTC midnight', () => {
    expect(hourKey(Date.UTC(2026, 10, 22, 23, 59, 59, 999))).toBe('2026112223');
    expect(hourKey(Date.UTC(2026, 10, 23, 0, 0, 0, 0))).toBe('2026112300');
    expect(hourKey(Date.UTC(2026, 10, 30, 23, 30))).toBe('2026113023');
    expect(hourKey(Date.UTC(2026, 11, 1, 0, 30))).toBe('2026120100');
    expect(hourKey(Date.UTC(2026, 11, 31, 23, 59, 59, 999))).toBe('2026123123');
    expect(hourKey(Date.UTC(2027, 0, 1, 0, 0))).toBe('2027010100');
  });

  test('is the same instant’s hour in every time zone: it reads the UTC fields only', () => {
    // 2026-11-22T05:30:00-06:00 (Chicago) and 2026-11-22T20:30:00+09:00 (Tokyo) are UTC 11:30.
    expect(hourKey(Date.parse('2026-11-22T05:30:00-06:00'))).toBe('2026112211');
    expect(hourKey(Date.parse('2026-11-22T20:30:00+09:00'))).toBe('2026112211');
  });

  test('refuses a time that has no four-digit year', () => {
    expect(() => hourKey(Number.NaN)).toThrow(RangeError);
    expect(() => hourKey(Date.UTC(10000, 0, 1))).toThrow(RangeError);
  });
});

describe('hourStartMs and isHourKey', () => {
  test('give the hour’s first instant', () => {
    expect(hourStartMs('2026112209')).toBe(Date.UTC(2026, 10, 22, 9));
    expect(hourStartMs('2028022923')).toBe(Date.UTC(2028, 1, 29, 23));
  });

  test('refuse keys that are not a real UTC hour, the rules’ malformed keys included', () => {
    for (const key of [
      '2026-11-22T1',
      '2026112224',
      '2026130110',
      '20261122',
      'abcdefghij',
      '2026112210x',
      '2026023010',
      '2027022910',
      '2026110010',
      '0999010100',
      '',
    ]) {
      expect(isHourKey(key), key).toBe(false);
      expect(hourStartMs(key), key).toBeNaN();
    }
  });

  // The router computes the calendar itself (no Date in its sources); the platform's own UTC fields
  // are the oracle.
  prop.prop([fc.integer({ min: Date.UTC(1000, 0, 1), max: Date.UTC(9999, 11, 31, 23, 59) })])(
    'names the same hour as the platform’s UTC calendar, across the whole four-digit range',
    (at) => {
      const d = new Date(at);
      const two = (n: number) => String(n).padStart(2, '0');
      const expected = `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}`;
      expect(hourKey(at)).toBe(expected);
    },
  );

  prop.prop([fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2099, 11, 31, 23, 59) })])(
    'every instant lies in the hour its key names, and the key reads back',
    (at) => {
      const key = hourKey(at);
      const start = hourStartMs(key);
      expect(isHourKey(key)).toBe(true);
      expect(start).toBeLessThanOrEqual(at);
      expect(at).toBeLessThan(start + HOUR_LENGTH_MS);
      expect(hourKey(start)).toBe(key);
    },
  );
});
