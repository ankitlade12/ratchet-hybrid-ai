// The numbers behind every trust display (UI-SPEC §0, §10, W10): the low and high ends floored to
// whole percent, the point estimate, whether trust is high enough, the straight matches still
// needed and the explainer's rate estimate, all from the router's own trust.ts.
import { lowerBound, samplesNeeded } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { snapshot } from './test-views.ts';
import { straightMatchesNeeded, trustNumbers } from './trust-numbers.ts';

const TAU = 0.9;
const WINDOW = 200;

describe('the corrected number table (UI-SPEC §0)', () => {
  test('0 of 0, fresh or reset: no practice, the full prior, 21 matches in a row', () => {
    const numbers = trustNumbers(snapshot(0, 0), TAU, WINDOW);
    expect(numbers).toMatchObject({ a: 0, d: 0, n: 0, low: 10, high: 90, point: 0.5 });
    expect(numbers.trusted).toBe(false);
    expect(numbers.k).toBe(21);
    expect(numbers.k0).toBe(21);
    expect(numbers.rate).toBeNull();
  });

  test('5 of 5: 68%, likely 68–98%, 16 more matches', () => {
    expect(trustNumbers(snapshot(5, 0), TAU, WINDOW)).toMatchObject({
      a: 5,
      d: 0,
      n: 5,
      low: 68,
      high: 98,
      trusted: false,
      k: 16,
    });
  });

  test('13 of 13: 84%, likely 84–99%, 8 more matches', () => {
    expect(trustNumbers(snapshot(13, 0), TAU, WINDOW)).toMatchObject({
      low: 84,
      high: 99,
      trusted: false,
      k: 8,
    });
  });

  test('12 of 13: 74%, likely 74–96%, 24 more matches', () => {
    expect(trustNumbers(snapshot(12, 1), TAU, WINDOW)).toMatchObject({
      a: 12,
      d: 1,
      low: 74,
      high: 96,
      trusted: false,
      k: 24,
    });
  });

  test('20 of 20: 89%, likely 89–99%, 1 more match', () => {
    expect(trustNumbers(snapshot(20, 0), TAU, WINDOW)).toMatchObject({
      low: 89,
      high: 99,
      trusted: false,
      k: 1,
    });
  });

  test('177 of 180: 96%, likely 96–99%, trusted enough', () => {
    const numbers = trustNumbers(snapshot(177, 3), TAU, WINDOW);
    expect(numbers).toMatchObject({ a: 177, d: 3, n: 180, low: 96, high: 99, trusted: true });
    expect(numbers.k).toBe(0);
  });
});

describe('trustNumbers', () => {
  test('the point estimate is (a + 1) / (n + 2), and the ends are the exact quantiles', () => {
    const numbers = trustNumbers(snapshot(12, 1), TAU, WINDOW);
    expect(numbers.point).toBeCloseTo(13 / 15, 12);
    expect(numbers.bound).toBe(lowerBound(12, 1));
    expect(numbers.upper).toBe(lowerBound(12, 1, 0.9));
  });

  test('the low end floors, so 0.8999 is 89% and still practicing, and exactly 0.90 is trusted', () => {
    expect(trustNumbers({ bound: 0.8999, n: 50, agree: 48 }, TAU, WINDOW)).toMatchObject({
      low: 89,
      trusted: false,
    });
    expect(trustNumbers({ bound: 0.9, n: 50, agree: 48 }, TAU, WINDOW)).toMatchObject({
      low: 90,
      trusted: true,
    });
  });

  test('the rate comes from samplesNeeded(a / n, τ) with nCap at window + 1', () => {
    expect(trustNumbers(snapshot(13, 0), TAU, WINDOW).rate).toBe(
      samplesNeeded(1, TAU, 20, WINDOW + 1),
    );
    expect(trustNumbers(snapshot(13, 0), TAU, WINDOW).rate).toBe(21);
    // 12 of 13 cannot reach 90% within 200 reviewed tickets at its rate.
    expect(trustNumbers(snapshot(12, 1), TAU, WINDOW).rate).toBeNull();
  });

  test('the trust needed changes k and k0', () => {
    expect(trustNumbers(snapshot(0, 0), 0.925, WINDOW).k0).toBe(29);
    expect(trustNumbers(snapshot(0, 0), 0.8, WINDOW).k0).toBe(10);
  });

  test('the same inputs give the same numbers', () => {
    expect(trustNumbers(snapshot(12, 1), TAU, WINDOW)).toEqual(
      trustNumbers(snapshot(12, 1), TAU, WINDOW),
    );
  });
});

describe('straightMatchesNeeded', () => {
  test('is the smallest k ≥ 1 with lowerBound(a + k, d) ≥ τ', () => {
    for (const [a, d] of [
      [0, 0],
      [5, 0],
      [12, 1],
      [0, 5],
      [2, 1],
    ] as const) {
      const k = straightMatchesNeeded(a, d, TAU);
      expect(lowerBound(a + k, d)).toBeGreaterThanOrEqual(TAU);
      if (k > 1) expect(lowerBound(a + k - 1, d)).toBeLessThan(TAU);
    }
  });

  test('stops at 500 and reads 501 for "500+"', () => {
    expect(straightMatchesNeeded(0, 60, TAU)).toBe(501);
    expect(straightMatchesNeeded(0, 40, TAU)).toBe(449);
  });
});
