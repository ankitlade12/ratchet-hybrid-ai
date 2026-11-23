// The numbers behind every trust display (UI-SPEC §0, §10, W10; D-22): from a trust snapshot's
// agreements and count, the low end (the bound the first test compares with the trust needed),
// the high end, the point estimate, whether trust is high enough, the straight matches still
// needed, and the explainer's rate estimate. Every number comes from the router's own trust.ts at
// run time; none is hard-coded. Fixture-safe: values only from core/trust.ts, by relative path.
import { lowerBound, samplesNeeded } from '../../../../packages/router/src/core/trust.ts';

export type TrustNumbers = {
  a: number;
  d: number;
  n: number;
  // The low and high ends floored to whole percent, so "90%" never shows before trust reaches it.
  low: number;
  high: number;
  // The exact ends: the 10th percentile (the bound the first test uses) and the 90th.
  bound: number;
  upper: number;
  // (a + 1) / (n + 2).
  point: number;
  trusted: boolean;
  // Straight matches still needed (0 once trusted); k0 is the same from no practice at all.
  k: number;
  k0: number;
  // samplesNeeded's practice tickets in all at the current match rate, or null (no practice yet,
  // or it can't reach the trust needed within the window).
  rate: number | null;
};

// The straight-match search stops here: more reads "500+".
export const STRAIGHT_CAP = 500;

// The smallest k from 1 to STRAIGHT_CAP with lowerBound(a + k, d) ≥ tau, or STRAIGHT_CAP + 1 when
// none is. lowerBound rises with a, so a binary search finds it.
export function straightMatchesNeeded(a: number, d: number, tau: number): number {
  if (lowerBound(a + STRAIGHT_CAP, d) < tau) return STRAIGHT_CAP + 1;
  let lo = 1;
  let hi = STRAIGHT_CAP;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (lowerBound(a + mid, d) >= tau) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function floorPercent(share: number): number {
  return Math.floor(share * 100 + 1e-9);
}

type Derived = Pick<TrustNumbers, 'upper' | 'high' | 'k' | 'k0' | 'rate'>;

// The parts that cost a search, by (a, d, tau, window): renders while a ticket streams reuse them.
const derived = new Map<string, Derived>();
const DERIVED_CAP = 256;

function derive(a: number, d: number, tau: number, window: number, trusted: boolean): Derived {
  const key = `${a}|${d}|${tau}|${window}|${trusted}`;
  const known = derived.get(key);
  if (known !== undefined) return known;
  const n = a + d;
  const upper = lowerBound(a, d, 0.9);
  const value: Derived = {
    upper,
    high: floorPercent(upper),
    k: trusted ? 0 : straightMatchesNeeded(a, d, tau),
    k0: straightMatchesNeeded(0, 0, tau),
    rate: n === 0 ? null : samplesNeeded(a / n, tau, 20, window + 1),
  };
  if (derived.size >= DERIVED_CAP) derived.clear();
  derived.set(key, value);
  return value;
}

// The snapshot's bound is the router's own, so "trusted" is exactly the first test's comparison.
export function trustNumbers(
  snapshot: { n: number; agree: number; bound: number },
  tau: number,
  window: number,
): TrustNumbers {
  const { n, bound } = snapshot;
  const a = snapshot.agree;
  const d = n - a;
  const trusted = bound >= tau;
  return {
    a,
    d,
    n,
    low: floorPercent(bound),
    bound,
    point: (a + 1) / (n + 2),
    trusted,
    ...derive(a, d, tau, window, trusted),
  };
}
