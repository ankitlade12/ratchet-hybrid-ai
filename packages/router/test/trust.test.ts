// The trust math (plan 02-07, D-09, TRUST-02): the Beta lower bound checked against an independent
// oracle (@stdlib's beta quantile, test-only) and the spike numbers, the 500-outcome ring scored over
// the last `window`, category demotion and recovery, and the per-group version keys (D-27).
import quantile from '@stdlib/stats-base-dists-beta-quantile';
import { describe, expect, it } from 'vitest';
import {
  applyOutcome,
  type Category,
  DEMOTION,
  emptyTrustState,
  lowerBound,
  type Outcome,
  RECOVERY_STREAK,
  RING_CAP,
  samplesNeeded,
  type TrustState,
  trustSnapshot,
  versionKey,
} from '../src/index.ts';

function outcome(ticketId: string, agree: boolean, category: Category = 'shipping_delay'): Outcome {
  return { ticketId, category, agree, at: 0 };
}

function applyAll(state: TrustState, list: readonly Outcome[]): TrustState {
  return list.reduce((next, item) => applyOutcome(next, item), state);
}

// `count` outcomes T<from>… in one category, agreeing unless `agree` says otherwise.
function run(
  count: number,
  options: { from?: number; agree?: boolean; category?: Category } = {},
): Outcome[] {
  const from = options.from ?? 0;
  return Array.from({ length: count }, (_, index) =>
    outcome(`T${from + index}`, options.agree ?? true, options.category),
  );
}

describe('lowerBound: the 10th percentile of Beta(a + 1, d + 1)', () => {
  it('matches the @stdlib quantile within 1e-9 for a in 0, 3 … 60 and 196, d in 0 to 10', () => {
    const agreements = [...Array.from({ length: 21 }, (_, index) => index * 3), 196];
    const mismatches: string[] = [];
    for (const a of agreements) {
      for (let d = 0; d <= 10; d += 1) {
        const ours = lowerBound(a, d);
        const oracle = quantile(0.1, a + 1, d + 1);
        if (!(Math.abs(ours - oracle) <= 1e-9))
          mismatches.push(`a=${a} d=${d}: ${ours} vs ${oracle}`);
      }
    }
    expect(agreements).toHaveLength(22);
    expect(mismatches).toEqual([]);
  });

  it('is 0.1 at a = d = 0, the reset bound', () => {
    expect(Math.abs(lowerBound(0, 0) - 0.1)).toBeLessThan(1e-12);
  });

  it('reproduces the spike numbers: 0.9015 at 36 and 1, 0.9606 at 196 and 4', () => {
    expect(lowerBound(36, 1).toFixed(4)).toBe('0.9015');
    expect(lowerBound(196, 4).toFixed(4)).toBe('0.9606');
  });

  it('clears 0.90 after 21 straight agreements and not after 20', () => {
    expect(lowerBound(21, 0)).toBeGreaterThanOrEqual(0.9);
    expect(lowerBound(20, 0)).toBeLessThan(0.9);
  });

  it('takes another quantile when asked', () => {
    expect(Math.abs(lowerBound(5, 2, 0.5) - quantile(0.5, 6, 3))).toBeLessThan(1e-9);
  });
});

describe('samplesNeeded: the first n whose bound clears tau and stays clear for 20 counts', () => {
  it('needs 37 samples at 98% agreement for tau 0.90', () => {
    expect(samplesNeeded(0.98, 0.9)).toBe(37);
  });

  it('needs 21 samples at 100% agreement for tau 0.90', () => {
    expect(samplesNeeded(1, 0.9)).toBe(21);
  });

  it('never counts fewer than nMin samples', () => {
    expect(samplesNeeded(1, 0.5)).toBe(20);
    expect(samplesNeeded(1, 0.5, 1)).toBe(3);
  });

  it('returns null when the bound never clears within the cap', () => {
    expect(samplesNeeded(0.85, 0.9, 20, 300)).toBeNull();
  });

  // The finite cells of the table docs/reviews/beta_trust.py prints (Python 3.14, Nov 16), except
  // the three whose run contains an exact .5 product of p and k; the next test covers those.
  it('matches the Python reference table on every finite cell without a rounding tie', () => {
    const table: [tau: number, p: number, samples: number][] = [
      [0.9, 0.99, 21],
      [0.9, 0.95, 77],
      [0.9, 0.93, 209],
      [0.9, 0.92, 445],
      [0.9, 0.91, 1629],
      [0.85, 0.99, 20],
      [0.85, 0.97, 24],
      [0.85, 0.95, 33],
      [0.85, 0.92, 59],
      [0.85, 0.91, 76],
      [0.85, 0.9, 107],
      [0.8, 0.99, 20],
      [0.8, 0.97, 20],
      [0.8, 0.95, 20],
      [0.8, 0.93, 24],
      [0.8, 0.92, 24],
      [0.8, 0.91, 31],
      [0.8, 0.9, 37],
    ];
    const ours = table.map(([tau, p]) => [tau, p, samplesNeeded(p, tau)]);
    expect(ours).toEqual(table);
  });

  // Math.round rounds a tie half up; Python's round, in the reference, rounds it to even. At
  // 0.97 × 50 = 48.5 the port counts 49 agreements and 1 disagreement where Python counts 48 and 2,
  // so the run that starts at 37 holds here and the reference waits until 51.
  it('rounds the expected agreements half up, as the plan specifies (Math.round)', () => {
    expect(samplesNeeded(0.97, 0.9)).toBe(37);
    expect(samplesNeeded(0.93, 0.85)).toBe(42);
    expect(samplesNeeded(0.85, 0.8)).toBe(125);
  });
});

describe('the outcome ring and the trust window', () => {
  it('starts a reset at bound 0.1 with no outcomes and nothing demoted', () => {
    const snapshot = trustSnapshot(emptyTrustState(), 200);
    expect(snapshot).toEqual({ bound: expect.closeTo(0.1, 12), n: 0, agree: 0, demoted: [] });
  });

  it('scores nothing over a window of 0', () => {
    const state = applyAll(emptyTrustState(), run(5));
    expect(trustSnapshot(state, 0)).toMatchObject({ n: 0, agree: 0 });
  });

  it('scores only the last 200 of 250 outcomes', () => {
    const state = applyAll(emptyTrustState(), [
      ...run(50, { agree: false, category: 'refund_request' }),
      ...run(200, { from: 50 }),
    ]);
    const snapshot = trustSnapshot(state, 200);
    expect(snapshot.n).toBe(200);
    expect(snapshot.agree).toBe(200);
    expect(snapshot.bound).toBe(lowerBound(200, 0));
  });

  it('drops the oldest scored outcome when the 201st arrives', () => {
    const first200 = applyAll(emptyTrustState(), [
      outcome('T0', false, 'refund_request'),
      ...run(199, { from: 1 }),
    ]);
    expect(trustSnapshot(first200, 200)).toMatchObject({ n: 200, agree: 199 });
    const after = applyOutcome(first200, outcome('T200', true));
    expect(trustSnapshot(after, 200)).toMatchObject({ n: 200, agree: 200 });
    expect(after.ring).toHaveLength(201);
  });

  it('keeps the last 500 of 600 outcomes in the ring', () => {
    const state = applyAll(emptyTrustState(), run(600));
    expect(RING_CAP).toBe(500);
    expect(state.ring).toHaveLength(500);
    expect(state.ring[0]?.ticketId).toBe('T100');
    expect(state.ring.at(-1)?.ticketId).toBe('T599');
    expect(trustSnapshot(state, 500).n).toBe(500);
  });

  it('replaces an outcome when the same ticket comes again, keeping n and taking the new agree', () => {
    const state = applyAll(emptyTrustState(), run(10));
    const revised = applyOutcome(state, outcome('T3', false));
    expect(trustSnapshot(revised, 200)).toMatchObject({ n: 10, agree: 9 });
    expect(revised.ring.filter((item) => item.ticketId === 'T3')).toEqual([outcome('T3', false)]);
  });

  it('never changes the state it is given', () => {
    const state = applyAll(emptyTrustState(), [outcome('T1', false), outcome('T2', true)]);
    const before = structuredClone(state);
    applyOutcome(state, outcome('T3', false));
    applyOutcome(state, outcome('T1', true, 'refund_request'));
    expect(state).toEqual(before);
  });
});

describe('category demotion and recovery', () => {
  it('uses the policy rule: 2 disagreements in the last 10, and 10 straight agreements to recover', () => {
    expect(DEMOTION).toEqual({ disagreements: 2, lastN: 10 });
    expect(RECOVERY_STREAK).toBe(10);
  });

  it('leaves a category with one disagreement in its last 10 undemoted, and demotes it at the second', () => {
    const one = applyAll(emptyTrustState(), [
      ...run(4),
      outcome('D1', false),
      ...run(4, { from: 4 }),
    ]);
    expect(one.demoted).toEqual([]);
    const two = applyOutcome(one, outcome('D2', false));
    expect(two.demoted).toEqual(['shipping_delay']);
    expect(trustSnapshot(two, 200).demoted).toEqual(['shipping_delay']);
  });

  it('forgets a disagreement that slid out of the last 10', () => {
    const state = applyAll(emptyTrustState(), [
      outcome('D1', false),
      ...run(9),
      outcome('D2', false),
    ]);
    expect(state.demoted).toEqual([]);
  });

  it('keeps a category demoted through 9 straight agreements and recovers it at the 10th', () => {
    const demoted = applyAll(emptyTrustState(), [outcome('D1', false), outcome('D2', false)]);
    const nine = applyAll(demoted, run(9));
    expect(nine.demoted).toEqual(['shipping_delay']);
    const ten = applyOutcome(nine, outcome('T9', true));
    expect(ten.demoted).toEqual([]);
  });

  it('records the straight agreements so far while demoted, and clears them at recovery', () => {
    const demoted = applyAll(emptyTrustState(), [outcome('D1', false), outcome('D2', false)]);
    expect(demoted.streak).toEqual({ shipping_delay: 0 });
    const partial = applyAll(demoted, [...run(5), outcome('D3', false), ...run(2, { from: 5 })]);
    expect(partial.streak).toEqual({ shipping_delay: 2 });
    const recovered = applyAll(partial, run(8, { from: 7 }));
    expect(recovered.demoted).toEqual([]);
    expect(recovered.streak).toEqual({});
  });

  it('restarts the recovery count at a disagreement', () => {
    const demoted = applyAll(emptyTrustState(), [outcome('D1', false), outcome('D2', false)]);
    const interrupted = applyAll(demoted, [
      ...run(5),
      outcome('D3', false),
      ...run(9, { from: 5 }),
    ]);
    expect(interrupted.demoted).toEqual(['shipping_delay']);
    expect(applyOutcome(interrupted, outcome('T14', true)).demoted).toEqual([]);
  });

  it('demotes and recovers each category on its own outcomes', () => {
    const demoted = applyAll(emptyTrustState(), [outcome('D1', false), outcome('D2', false)]);
    const mixed = applyAll(demoted, [
      ...run(5),
      outcome('R1', false, 'refund_request'),
      ...run(5, { from: 5 }),
    ]);
    expect(mixed.demoted).toEqual([]);
    expect(applyOutcome(mixed, outcome('R2', false, 'refund_request')).demoted).toEqual([
      'refund_request',
    ]);
  });

  it('never counts a revised agreement twice toward recovery', () => {
    const nine = applyAll(emptyTrustState(), [
      outcome('D1', false),
      outcome('D2', false),
      ...run(9),
    ]);
    const reconfirmed = applyOutcome(nine, outcome('T8', true));
    expect(reconfirmed.demoted).toEqual(['shipping_delay']);
  });

  it('moves a revised outcome to its new category, so the old category stops counting it', () => {
    const state = applyAll(emptyTrustState(), [
      outcome('T1', false),
      outcome('T1', false, 'refund_request'),
      outcome('T2', false),
    ]);
    expect(state.demoted).toEqual([]);
    expect(state.byCategory.shipping_delay?.map((item) => item.ticketId)).toEqual(['T2']);
  });
});

describe('a revised outcome keeps the slot of its first decision (WR-07)', () => {
  it('replaces the outcome where it stood in the ring, so re-deciding an old ticket is not new', () => {
    const state = applyAll(emptyTrustState(), run(10));
    const revised = applyOutcome(state, outcome('T3', false));
    expect(revised.ring.map((item) => item.ticketId)).toEqual(
      state.ring.map((item) => item.ticketId),
    );
    expect(revised.ring[3]).toEqual(outcome('T3', false));
  });

  it('leaves a demoted category demoted when only old agreements are re-confirmed', () => {
    // Twelve agreements, then two disagreements, demote it; no device sample comes after.
    const demoted = applyAll(emptyTrustState(), [
      ...run(12),
      outcome('D1', false),
      outcome('D2', false),
    ]);
    expect(demoted.demoted).toEqual(['shipping_delay']);
    const reconfirmed = applyAll(demoted, run(10));
    expect(reconfirmed.demoted).toEqual(['shipping_delay']);
    expect(reconfirmed.byCategory.shipping_delay).toEqual(demoted.byCategory.shipping_delay);
  });

  it('leaves the trust snapshot unchanged when outcomes older than the scored window are re-confirmed', () => {
    // 300 outcomes scored over the last 200, whose oldest 10 are disagreements.
    const state = applyAll(emptyTrustState(), [
      ...run(100),
      ...run(10, { from: 100, agree: false, category: 'refund_request' }),
      ...run(190, { from: 110 }),
    ]);
    const before = trustSnapshot(state, 200);
    expect(before).toMatchObject({ n: 200, agree: 190 });
    expect(trustSnapshot(applyAll(state, run(10)), 200)).toEqual(before);
  });

  it('never lets a revision of an outcome that left its window shield the next disagreement', () => {
    const state = applyAll(emptyTrustState(), [
      outcome('OLD', true),
      outcome('A1', true),
      outcome('D1', false),
      ...run(8),
    ]);
    const revised = applyOutcome(state, outcome('OLD', true));
    expect(revised.byCategory.shipping_delay).toEqual(state.byCategory.shipping_delay);
    expect(applyOutcome(revised, outcome('D2', false)).demoted).toEqual(['shipping_delay']);
  });

  it('moves an outcome whose category changed into the new window at its own slot, if that slot is among the last 10', () => {
    const older = applyAll(emptyTrustState(), [
      outcome('X', false),
      ...run(10, { category: 'refund_request' }),
    ]);
    const movedOlder = applyOutcome(older, outcome('X', false, 'refund_request'));
    expect(movedOlder.byCategory.shipping_delay).toEqual([]);
    expect(movedOlder.byCategory.refund_request).toEqual(older.byCategory.refund_request);
    expect(movedOlder.demoted).toEqual([]);
    const newer = applyAll(emptyTrustState(), [
      ...run(5, { category: 'refund_request' }),
      outcome('X', true),
      ...run(2, { from: 5, category: 'refund_request' }),
    ]);
    const movedNewer = applyOutcome(newer, outcome('X', false, 'refund_request'));
    expect(movedNewer.byCategory.refund_request?.map((item) => item.ticketId)).toEqual([
      'T0',
      'T1',
      'T2',
      'T3',
      'T4',
      'X',
      'T5',
      'T6',
    ]);
    expect(movedNewer.ring.map((item) => item.ticketId)).toEqual(
      newer.ring.map((item) => item.ticketId),
    );
  });
});

describe('versionKey (D-27)', () => {
  const parts = {
    teacherModelId: 'gemini-3.8-flash',
    groupHash: '3f2a9c0d1e4b5a67',
    chromeMajor: '157',
    browserBrand: 'Google Chrome',
  };

  it('joins the group, teacher, group hash, Chrome major, brand and an unreported model version', () => {
    expect(versionKey('triage', parts)).toBe(
      'triage|gemini-3.8-flash|3f2a9c0d1e4b5a67|157|Google Chrome|modelVersion-unreported',
    );
  });

  it('is stable for equal parts and differs when the group or any part differs', () => {
    expect(versionKey('triage', { ...parts })).toBe(versionKey('triage', parts));
    const keys = [
      versionKey('triage', parts),
      versionKey('urgency', parts),
      versionKey('draft', parts),
      versionKey('triage', { ...parts, teacherModelId: 'gemini-3.5-flash-lite' }),
      versionKey('triage', { ...parts, groupHash: '0000000000000000' }),
      versionKey('triage', { ...parts, chromeMajor: '158' }),
      versionKey('triage', { ...parts, browserBrand: 'Chromium' }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('refuses a | inside a part, so two different part lists never join to one key', () => {
    expect(() => versionKey('triage', { ...parts, browserBrand: 'Google|Chrome' })).toThrow(
      TypeError,
    );
    expect(() => versionKey('triage', { ...parts, groupHash: 'a|b' })).toThrow(TypeError);
  });
});
