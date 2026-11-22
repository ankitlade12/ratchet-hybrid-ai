// The trust math (D-09, TRUST-02): the 10th percentile of Beta(a + 1, d + 1) over the last `window`
// outcomes of a 500-outcome ring, and category demotion. Pure functions over plain data, so a store
// can run applyOutcome inside one transaction (plans 02-09 and 02-12). lowerBound and samplesNeeded
// port docs/reviews/beta_trust.py faithfully, with a Lanczos log-gamma because JavaScript has no
// lgamma; the tests check the port against @stdlib's beta quantile and the spike numbers.
import { DEMOTION } from '../policy.ts';
import type { Outcome, TrustSnapshot } from '../ports.ts';
import type { Category } from '../prompts/taxonomy.ts';

// The ring holds the maximum trust window (POLICY.trust_window.max) and is scored over the last
// `window` of it.
export const RING_CAP = 500;
// Straight agreements in a demoted category that lift its demotion (D-09).
export const RECOVERY_STREAK = 10;

export type TrustState = {
  ring: Outcome[];
  byCategory: Record<string, Outcome[]>;
  demoted: Category[];
  streak: Record<string, number>;
};

const TINY = 1e-300;

// beta_trust.py betacf: the continued fraction for the regularized incomplete beta function.
function betacf(a: number, b: number, x: number, maxIter = 500, eps = 3e-14): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  d = 1 / (Math.abs(d) > TINY ? d : TINY);
  let h = d;
  for (let m = 1; m <= maxIter; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    d = 1 / (Math.abs(d) > TINY ? d : TINY);
    c = Math.abs(1 + aa / c) > TINY ? 1 + aa / c : TINY;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    d = 1 / (Math.abs(d) > TINY ? d : TINY);
    c = Math.abs(1 + aa / c) > TINY ? 1 + aa / c : TINY;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < eps) break;
  }
  return h;
}

// The standard Lanczos series with g = 7 and nine coefficients (the first, then eight more).
const LANCZOS_G = 7;
const LANCZOS_FIRST = 0.9999999999998099;
const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406, 12.507343278686905,
  -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7,
];

function logGamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  const shifted = z - 1;
  let series = LANCZOS_FIRST;
  for (const [index, coefficient] of LANCZOS.entries())
    series += coefficient / (shifted + index + 1);
  const t = shifted + LANCZOS_G + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(series);
}

// beta_trust.py beta_cdf: the regularized incomplete beta function I_x(a, b).
function betaCdf(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbt = logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const bt = Math.exp(lbt);
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

// The q-quantile of Beta(a + 1, d + 1) for a agreements and d disagreements, by 80 bisection steps
// on [0, 1]: the trust bound at the default q of 0.10.
export function lowerBound(a: number, d: number, q = 0.1): number {
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 80; step += 1) {
    const mid = (lo + hi) / 2;
    if (betaCdf(mid, a + 1, d + 1) < q) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// For a true agreement rate p, the first n at which the bound clears tau and stays cleared for the
// next 20 sample counts (which avoids rounding flicker), with a = round(p × k); null within the cap.
// Math.round rounds an exact .5 up where Python's round rounds it to even, so 3 cells of the
// reference's table differ (0.97 at 0.90 is 37 here, 51 there); the Beta math itself agrees.
export function samplesNeeded(p: number, tau: number, nMin = 20, nCap = 5000): number | null {
  const clears = (k: number) => {
    const a = Math.round(p * k);
    return k >= nMin && lowerBound(a, k - a) >= tau;
  };
  for (let n = 1; n < nCap; n += 1) {
    let stable = true;
    for (let k = n; k < n + 20 && stable; k += 1) stable = clears(k);
    if (stable) return n;
  }
  return null;
}

// A reset (a version-key change or a cleared bank) starts here: a = d = 0, so the bound is 0.10,
// with no carry-over (D-09).
export function emptyTrustState(): TrustState {
  return { ring: [], byCategory: {}, demoted: [], streak: {} };
}

// Outcomes are keyed by ticketId, so a revision replaces the earlier outcome, in the ring and in
// every category's window, and never double-counts. A category is demoted at DEMOTION.disagreements
// disagreements in its last DEMOTION.lastN outcomes, and recovers after RECOVERY_STREAK straight
// agreements. The streak is read from the category's window, so a revised agreement counts once.
// Recovery needs outcomes for the demoted category; plan 02-09 keeps them flowing by gating outcome
// eligibility on the vote alone (TRUST-02).
//
// A ticket keeps the slot of its first decision (WR-07). A revision replaces its outcome there, in
// the ring and in its category's window, so re-deciding an old ticket with no new device sample
// never reads as recent evidence: it pushes no newer outcome out of the scored window or a
// category's last 10, and a window it has already left stays as it is. An outcome whose category
// changed leaves its old window and joins the new one at its own slot, only if that slot is among
// the new category's last 10. Only a ticket's first outcome is appended, and demotion and recovery
// are judged again only for a category whose window changed.
export function applyOutcome(state: TrustState, outcome: Outcome, cap = RING_CAP): TrustState {
  const { ticketId } = outcome;
  const slot = state.ring.findIndex((item) => item.ticketId === ticketId);
  const inWindow = Object.values(state.byCategory).some((kept) =>
    kept.some((item) => item.ticketId === ticketId),
  );
  // A revision whose ring slot has been evicted is old: it is not appended as if it were new.
  const ring =
    slot !== -1
      ? state.ring.with(slot, outcome)
      : inWindow
        ? state.ring
        : lastOf([...state.ring, outcome], cap);
  const byCategory: Record<string, Outcome[]> = { ...state.byCategory };
  const changed: Category[] = [];
  for (const [key, kept] of Object.entries(state.byCategory)) {
    const at = kept.findIndex((item) => item.ticketId === ticketId);
    if (at === -1) continue;
    byCategory[key] = key === outcome.category ? kept.with(at, outcome) : kept.toSpliced(at, 1);
    changed.push(key as Category);
  }
  if (!changed.includes(outcome.category)) {
    // Windows run in slot order, and an outcome evicted from the ring is older than every slot.
    const slotOf = (item: Outcome) => ring.findIndex((other) => other.ticketId === item.ticketId);
    const kept = byCategory[outcome.category] ?? [];
    const position = kept.filter((item) => slotOf(item) < slotOf(outcome)).length;
    const recent = lastOf(kept.toSpliced(position, 0, outcome), DEMOTION.lastN);
    if (recent.includes(outcome)) {
      byCategory[outcome.category] = recent;
      changed.push(outcome.category);
    }
  }

  const streak = { ...state.streak };
  let demoted = state.demoted;
  for (const category of changed) {
    const recent = byCategory[category] ?? [];
    if (demoted.includes(category)) {
      const agreements = trailingAgreements(recent);
      if (agreements >= RECOVERY_STREAK) {
        demoted = demoted.filter((item) => item !== category);
        delete streak[category];
      } else {
        streak[category] = agreements;
      }
    } else if (recent.filter((item) => !item.agree).length >= DEMOTION.disagreements) {
      demoted = [...demoted, category];
      streak[category] = trailingAgreements(recent);
    }
  }
  return { ring, byCategory, demoted, streak };
}

// The bound, count and agreements over the last `window` outcomes, plus the demoted categories.
export function trustSnapshot(state: TrustState, window: number): TrustSnapshot {
  const scored = lastOf(state.ring, window);
  const agree = scored.filter((item) => item.agree).length;
  return {
    bound: lowerBound(agree, scored.length - agree),
    n: scored.length,
    agree,
    demoted: [...state.demoted],
  };
}

// The last `count` items; none for a count of 0 or less (slice(-0) would keep them all).
function lastOf<T>(list: readonly T[], count: number): T[] {
  return list.slice(Math.max(0, list.length - count));
}

function trailingAgreements(recent: readonly Outcome[]): number {
  let count = 0;
  for (let index = recent.length - 1; index >= 0 && recent[index]?.agree === true; index -= 1) {
    count += 1;
  }
  return count;
}
