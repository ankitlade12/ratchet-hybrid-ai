import { describe, expect, test } from 'vitest';
import {
  formatCount,
  formatLatency,
  formatNeeded,
  formatSeconds,
  formatTime,
  modelDisplayName,
  observedZero,
  percentFloor,
  plural,
} from './format.ts';

describe('counts (UI-SPEC §17.5)', () => {
  test('plural gives the singular for 1 and the plural otherwise', () => {
    expect(plural(1, 'check', 'checks')).toBe('1 check');
    expect(plural(2, 'check', 'checks')).toBe('2 checks');
    expect(plural(0, 'check', 'checks')).toBe('0 checks');
  });

  test('counts use en-US thousands separators', () => {
    expect(formatCount(1204)).toBe('1,204');
    expect(formatCount(0)).toBe('0');
    expect(plural(1204, 'example', 'examples')).toBe('1,204 examples');
  });

  test('the zero rule reads observed 0 things in n', () => {
    expect(observedZero('urgency raises', 1204)).toBe('observed 0 urgency raises in 1,204');
  });
});

describe('numbers (UI-SPEC §17.4)', () => {
  test('percentFloor floors a share to a whole percent', () => {
    expect(percentFloor(0.8999)).toBe('89%');
    expect(percentFloor(0.96)).toBe('96%');
    expect(percentFloor(0.29)).toBe('29%');
    expect(percentFloor(0.1)).toBe('10%');
  });

  test('formatNeeded writes trust needed with at most one decimal', () => {
    expect(formatNeeded(0.925)).toBe('92.5%');
    expect(formatNeeded(0.9)).toBe('90%');
    expect(formatNeeded(0.97)).toBe('97%');
  });

  test('formatSeconds rounds to a whole number of seconds', () => {
    expect(formatSeconds(8000)).toBe('8 s');
    expect(formatSeconds(7500)).toBe('8 s');
    expect(formatSeconds(3000)).toBe('3 s');
  });

  test('formatLatency keeps one decimal, as measured latencies read (§17.4)', () => {
    expect(formatLatency(11_400)).toBe('11.4 s');
    expect(formatLatency(480)).toBe('0.5 s');
    expect(formatLatency(3_000)).toBe('3.0 s');
  });

  test('modelDisplayName names the pinned models and nothing else', () => {
    expect(modelDisplayName('gemini-3.8-flash')).toBe('Gemini 3.8 Flash');
    expect(modelDisplayName('gemini-3.5-flash-lite')).toBe('Gemini 3.5 Flash-Lite');
    expect(modelDisplayName('gemini-9-ultra')).toBe('the cloud model');
  });
});

describe('times (UI-SPEC §17.4)', () => {
  const now = new Date(2026, 10, 22, 16, 5).getTime();

  test('the same day shows the time only', () => {
    expect(formatTime(new Date(2026, 10, 22, 10, 42).getTime(), now)).toBe('10:42 AM');
  });

  test('another day shows the date and the time', () => {
    expect(formatTime(new Date(2026, 10, 20, 10, 42).getTime(), now)).toBe('Nov 20, 10:42 AM');
  });
});
