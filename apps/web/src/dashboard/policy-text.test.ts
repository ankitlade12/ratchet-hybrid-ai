import { lowerBound, POLICY } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { POLICY_OUT_OF_RANGE, readTeamPolicy } from '../platform/team-policy.ts';
import { formatDate } from '../team/team-text.ts';
import {
  BASIS_OPTIONS,
  choiceOf,
  DOUBLE_CHECK_OPTIONS,
  fieldsOf,
  NEEDED_MATCHES,
  neverReachable,
  type PolicyField,
  policyFailed,
  policyOptions,
  policySentences,
  sourceLine,
  TAU_OPTIONS,
} from './policy-text.ts';

// The team policy card's words (04-UI-SPEC D8; D-32, DF-09), pinned: every count is the router's
// own trust math, every option sits within POLICY's bounds, and the trade-off reads in the team's own
// volume once there is one.

const choice = (tau: number, shadowRate: number, window: number) => ({ tau, shadowRate, window });
const TAIL =
  'More double-checks notice sooner when Nano starts to slip. Fewer keep more ticket text on your team’s devices.';
const labels = (field: PolicyField, current: number, remoteDefault: number) =>
  policyOptions(field, { current, remoteDefault }).map((option) => option.label);

describe('{k0}: the straight matches Nano needs from a fresh start (D-32)', () => {
  test('NEEDED_MATCHES pins the eight options: 80% 10 · 82.5% 11 · 85% 14 · 87.5% 17 · 90% 21 · 92.5% 29 · 95% 44 · 97% 75', () => {
    expect(NEEDED_MATCHES).toEqual(
      new Map([
        [0.8, 10],
        [0.825, 11],
        [0.85, 14],
        [0.875, 17],
        [0.9, 21],
        [0.925, 29],
        [0.95, 44],
        [0.97, 75],
      ]),
    );
  });

  test('each is the smallest run of straight matches whose low end reaches the trust needed (lowerBound)', () => {
    for (const [tau, k0] of NEEDED_MATCHES) {
      expect(lowerBound(k0, 0)).toBeGreaterThanOrEqual(tau);
      expect(lowerBound(k0 - 1, 0)).toBeLessThan(tau);
    }
  });

  test('the trust sentence reads its {k0}', () => {
    expect(policySentences(choice(0.95, 0.2, 200), { nanoPerDay: null }).tau).toBe(
      'At 95%, Nano answers on its own after about 44 matches in a row with your team’s final answers, counted on each device from a fresh start. Higher keeps more tickets in the cloud until Nano has proven itself for longer.',
    );
  });
});

describe('the double-checks in the team’s own volume (DF-09)', () => {
  test('with about 70 answers a day and 1 in 5: about 14 ticket texts a day go to the cloud', () => {
    expect(policySentences(choice(0.9, 1 / 5, 200), { nanoPerDay: 70 }).doubleChecks).toBe(
      `At about 1 in 5, with about 70 answers a day that Nano gives on its own, about 14 ticket texts a day go to the cloud for double-checks. ${TAIL}`,
    );
  });

  test('with about 3 a day and 1 in 5: fewer than 1 ticket text a day', () => {
    expect(policySentences(choice(0.9, 1 / 5, 200), { nanoPerDay: 3 }).doubleChecks).toBe(
      `At about 1 in 5, with about 3 answers a day that Nano gives on its own, fewer than 1 ticket text a day goes to the cloud for double-checks. ${TAIL}`,
    );
  });

  test('one ticket text a day reads in the singular, and so does one answer', () => {
    expect(policySentences(choice(0.9, 1 / 5, 200), { nanoPerDay: 5.4 }).doubleChecks).toBe(
      `At about 1 in 5, with about 5 answers a day that Nano gives on its own, about 1 ticket text a day goes to the cloud for double-checks. ${TAIL}`,
    );
    expect(policySentences(choice(0.9, 1 / 2, 200), { nanoPerDay: 1 }).doubleChecks).toMatch(
      /^At about 1 in 2, with about 1 answer a day that Nano gives on its own, fewer than 1 ticket text a day goes /,
    );
  });

  test('with no answers Nano gave on its own yet, the rate sentence', () => {
    for (const nanoPerDay of [0, 0.4, null]) {
      expect(policySentences(choice(0.9, 1 / 5, 200), { nanoPerDay }).doubleChecks).toBe(
        `At about 1 in 5, about 20% of the answers Nano gives on its own send their ticket text to the cloud for a double-check. ${TAIL}`,
      );
    }
    expect(policySentences(choice(0.9, 1 / 20, 200), { nanoPerDay: 0 }).doubleChecks).toMatch(
      /^At about 1 in 20, about 5% of the answers /,
    );
  });

  test('the basis sentence reads the basis', () => {
    expect(policySentences(choice(0.9, 0.2, 150), { nanoPerDay: 70 }).basis).toBe(
      'Each device counts its own last 150 reviewed tickets. A bigger basis reacts more slowly when your tickets change; a smaller one reacts faster, and each mismatch weighs more.',
    );
  });
});

describe('never reachable (D-32, UI-SPEC D8)', () => {
  test('only 97% with the last 50 reviewed tickets needs more matches than the basis holds', () => {
    const shown: string[] = [];
    for (const tau of TAU_OPTIONS) {
      for (const window of BASIS_OPTIONS) {
        if (neverReachable(choice(tau, 0.2, window)) !== null) shown.push(`${tau} ${window}`);
      }
    }
    expect(shown).toEqual(['0.97 50']);
    expect(neverReachable(choice(0.97, 0.2, 50))).toBe(
      'With trust needed at 97%, Nano needs 75 matches in a row, more than the last 50 tickets can hold, so Nano would never answer on its own. Choose a bigger basis or lower trust needed.',
    );
  });
});

describe('the options (edges DASH-03 boundary, form side, and precision)', () => {
  test('each field offers exactly the in-bounds options, both ends included', () => {
    expect(TAU_OPTIONS).toEqual([0.8, 0.825, 0.85, 0.875, 0.9, 0.925, 0.95, 0.97]);
    expect(DOUBLE_CHECK_OPTIONS).toEqual([2, 3, 4, 5, 10, 20]);
    expect(BASIS_OPTIONS).toEqual([50, 100, 150, 200, 300, 400, 500]);
    expect([TAU_OPTIONS.at(0), TAU_OPTIONS.at(-1)]).toEqual([
      POLICY.trust_tau.min,
      POLICY.trust_tau.max,
    ]);
    expect([1 / (DOUBLE_CHECK_OPTIONS.at(-1) ?? 0), 1 / (DOUBLE_CHECK_OPTIONS.at(0) ?? 0)]).toEqual(
      [POLICY.shadow_rate.min, POLICY.shadow_rate.max],
    );
    expect([BASIS_OPTIONS.at(0), BASIS_OPTIONS.at(-1)]).toEqual([
      POLICY.trust_window.min,
      POLICY.trust_window.max,
    ]);
  });

  test('the option equal to Remote Config’s value carries “(Ratchet’s default)”', () => {
    expect(labels('tau', 0.9, 0.9)).toEqual([
      '80%',
      '82.5%',
      '85%',
      '87.5%',
      '90% (Ratchet’s default)',
      '92.5%',
      '95%',
      '97%',
    ]);
    expect(labels('doubleChecks', 0.2, 0.2)).toEqual([
      'About 1 in 2',
      'About 1 in 3',
      'About 1 in 4',
      'About 1 in 5 (Ratchet’s default)',
      'About 1 in 10',
      'About 1 in 20',
    ]);
    expect(labels('basis', 200, 200)).toEqual([
      'the last 50 reviewed tickets',
      'the last 100 reviewed tickets',
      'the last 150 reviewed tickets',
      'the last 200 reviewed tickets (Ratchet’s default)',
      'the last 300 reviewed tickets',
      'the last 400 reviewed tickets',
      'the last 500 reviewed tickets',
    ]);
  });

  test('an off-list current value appears once, in its place, as “{value} (now)”', () => {
    expect(labels('tau', 0.91, 0.9)).toEqual([
      '80%',
      '82.5%',
      '85%',
      '87.5%',
      '90% (Ratchet’s default)',
      '91% (now)',
      '92.5%',
      '95%',
      '97%',
    ]);
    expect(labels('basis', 250, 200)).toContain('the last 250 reviewed tickets (now)');
    expect(labels('basis', 250, 200).indexOf('the last 250 reviewed tickets (now)')).toBe(4);
    expect(labels('doubleChecks', 0.3, 0.2)).toEqual([
      'About 1 in 2',
      'About 1 in 3',
      'About 1 in 3 (now)',
      'About 1 in 4',
      'About 1 in 5 (Ratchet’s default)',
      'About 1 in 10',
      'About 1 in 20',
    ]);
    // A current value on the list adds nothing.
    expect(labels('tau', 0.95, 0.9)).toHaveLength(8);
  });

  test('the selects hold each value exactly: 1 in N saves as 1/N and reads back as the same option', () => {
    for (const n of DOUBLE_CHECK_OPTIONS) {
      const option = policyOptions('doubleChecks', { current: 0.2, remoteDefault: 0.2 }).find(
        (each) => each.label.startsWith(`About 1 in ${n}`),
      );
      expect(option).toBeDefined();
      const saved = choiceOf({ tau: '0.9', doubleChecks: option?.value ?? '', basis: '200' });
      expect(saved.shadowRate).toBe(1 / n);
      // The stored rate goes through the layer's clamp and selects the same option again.
      const read = readTeamPolicy({ tau: 0.9, shadowRate: saved.shadowRate, window: 200 });
      expect(
        fieldsOf({ tau: 0.9, shadowRate: read.shadow_rate?.value ?? 0, window: 200 }).doubleChecks,
      ).toBe(option?.value);
    }
    // An off-list value is kept as it is when the lead saves another field.
    const off = policyOptions('doubleChecks', { current: 0.3, remoteDefault: 0.2 }).find((each) =>
      each.label.endsWith('(now)'),
    );
    expect(choiceOf({ tau: '0.95', doubleChecks: off?.value ?? '', basis: '200' }).shadowRate).toBe(
      0.3,
    );
  });
});

describe('E17: a save or reset that failed says why (04-UI-SPEC §15)', () => {
  const fine = { online: true, appCheckBlocked: false };
  test('the cause comes from the code and the page’s connectivity, never a message', () => {
    expect(policyFailed('save', 'unavailable', fine)).toBe(
      'Ratchet couldn’t save the team policy: you’re offline. Nothing changed.',
    );
    expect(
      policyFailed('save', 'permission-denied', { online: false, appCheckBlocked: false }),
    ).toBe('Ratchet couldn’t save the team policy: you’re offline. Nothing changed.');
    expect(policyFailed('save', 'permission-denied', { online: true, appCheckBlocked: true })).toBe(
      'Ratchet couldn’t save the team policy: App Check blocked the request. Nothing changed.',
    );
    expect(policyFailed('save', 'appCheck/fetch-status-error', fine)).toBe(
      'Ratchet couldn’t save the team policy: App Check blocked the request. Nothing changed.',
    );
    expect(policyFailed('save', 'permission-denied', fine)).toBe(
      'Ratchet couldn’t save the team policy: only the team lead can change it. Nothing changed.',
    );
    expect(policyFailed('save', POLICY_OUT_OF_RANGE, fine)).toBe(
      'Ratchet couldn’t save the team policy: the values were outside Ratchet’s limits. Nothing changed.',
    );
    expect(policyFailed('save', 'internal', fine)).toBe(
      'Ratchet couldn’t save the team policy: the request failed. Nothing changed.',
    );
  });

  test('a reset that failed leaves the team policy as it was, and is never out of range', () => {
    expect(policyFailed('reset', 'permission-denied', fine)).toBe(
      'Ratchet couldn’t go back to Ratchet’s defaults: only the team lead can change it. The team policy is unchanged.',
    );
    expect(policyFailed('reset', POLICY_OUT_OF_RANGE, fine)).toBe(
      'Ratchet couldn’t go back to Ratchet’s defaults: the request failed. The team policy is unchanged.',
    );
  });
});

describe('the source line (UI-SPEC D8)', () => {
  test('it says whose values apply now, and since when', () => {
    const now = new Date(2026, 10, 24, 15).getTime();
    const saved = new Date(2026, 10, 22, 9).getTime();
    expect(sourceLine(null, now)).toBe('Now: Ratchet’s defaults');
    expect(sourceLine({ role: 'lead', updatedAt: saved }, now)).toBe(
      `Now: set by you on ${formatDate(saved, now)}`,
    );
    expect(sourceLine({ role: 'agent', updatedAt: saved }, now)).toBe(
      'Now: set by your team lead on Nov 22',
    );
  });
});
