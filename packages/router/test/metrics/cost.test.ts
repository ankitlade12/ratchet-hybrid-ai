// The list-price estimate (D-25): the length fit equals the recordings' measured means at the mean
// ticket, every per-call figure matches RESEARCH's Cost Table within 1 micro-USD, and each call is
// priced on its own UTC date, with gemini-3.8-flash's price doubling at 2027-01-01T00:00:00Z.
import { describe, expect, test } from 'vitest';
import { callCostMicro, PRICES, priceAt, promptTokens } from '../../src/metrics/cost.ts';
import { POLICY } from '../../src/policy.ts';
import type { SendKind } from '../../src/ports.ts';

// The dataset's mean ticket length (subject and body), RESEARCH "Cost Table".
const MEAN_CHARS = 1_121;
const BEFORE = Date.parse('2026-12-31T23:59:59Z');
const AFTER = Date.parse('2027-01-01T00:00:00Z');

// RESEARCH's Cost Table: micro-USD per call at the mean ticket.
const TABLE: [SendKind, flashBefore: number, flashAfter: number, lite: number][] = [
  ['triage', 893, 1_787, 442],
  ['shadow', 893, 1_787, 442],
  ['cue', 679, 1_358, 361],
  ['draft', 1_590, 3_180, 876],
];

describe('prompt tokens (D-25, assumption A7)', () => {
  test('the fit equals the measured means at the mean ticket: 766 for triage and double-checks, 460 for urgency checks', () => {
    expect(promptTokens('triage', MEAN_CHARS)).toBeCloseTo(766, 0);
    expect(promptTokens('shadow', MEAN_CHARS)).toBeCloseTo(766, 0);
    expect(promptTokens('cue', MEAN_CHARS)).toBeCloseTo(460, 0);
  });

  test('prompt tokens grow 0.342 per character from the intercepts 382.6 and 76.6', () => {
    expect(promptTokens('triage', 0)).toBeCloseTo(382.6, 6);
    expect(promptTokens('cue', 0)).toBeCloseTo(76.6, 6);
    expect(promptTokens('triage', 1_000) - promptTokens('triage', 0)).toBeCloseTo(342, 6);
  });

  test('a draft is the fixed estimate of 920 prompt tokens, whatever the ticket’s length', () => {
    expect(promptTokens('draft', 0)).toBe(920);
    expect(promptTokens('draft', 27_060)).toBe(920);
  });

  test('a length that is not a positive number counts as no text', () => {
    expect(promptTokens('triage', -5)).toBe(promptTokens('triage', 0));
    expect(promptTokens('triage', Number.NaN)).toBe(promptTokens('triage', 0));
  });
});

describe('callCostMicro (D-25, edge DASH-02 adjacency)', () => {
  test.each(TABLE)(
    '%s at the mean ticket matches the Cost Table within 1 micro-USD',
    (kind, before, after, lite) => {
      const at = (when: number, modelId: string) =>
        callCostMicro({ kind, chars: MEAN_CHARS, modelId, at: when });
      expect(Math.abs(at(BEFORE, 'gemini-3.8-flash') - before)).toBeLessThanOrEqual(1);
      expect(Math.abs(at(AFTER, 'gemini-3.8-flash') - after)).toBeLessThanOrEqual(1);
      expect(Math.abs(at(BEFORE, 'gemini-3.5-flash-lite') - lite)).toBeLessThanOrEqual(1);
      expect(Math.abs(at(AFTER, 'gemini-3.5-flash-lite') - lite)).toBeLessThanOrEqual(1);
    },
  );

  test('gemini-3.8-flash costs $0.75 and $3.75 per million tokens through 2026-12-31T23:59:59Z, $1.50 and $7.50 from 2027-01-01T00:00:00Z', () => {
    expect(priceAt('gemini-3.8-flash', BEFORE)).toMatchObject({ input: 0.75, output: 3.75 });
    expect(priceAt('gemini-3.8-flash', AFTER - 1)).toMatchObject({ input: 0.75, output: 3.75 });
    expect(priceAt('gemini-3.8-flash', AFTER)).toMatchObject({ input: 1.5, output: 7.5 });
    // Output is priced on output plus thinking: a draft's 920 + (180 + 60) tokens.
    expect(
      callCostMicro({ kind: 'draft', chars: 0, modelId: 'gemini-3.8-flash', at: BEFORE }),
    ).toBe(920 * 0.75 + 240 * 3.75);
    expect(callCostMicro({ kind: 'draft', chars: 0, modelId: 'gemini-3.8-flash', at: AFTER })).toBe(
      920 * 1.5 + 240 * 7.5,
    );
  });

  test('gemini-3.5-flash-lite costs $0.30 and $2.50 on either side of the change', () => {
    expect(priceAt('gemini-3.5-flash-lite', BEFORE)).toMatchObject({ input: 0.3, output: 2.5 });
    expect(priceAt('gemini-3.5-flash-lite', AFTER)).toMatchObject({ input: 0.3, output: 2.5 });
  });

  test('every model the policy allows has a price; one it doesn’t know is priced as the default', () => {
    for (const model of POLICY.cloud_model_id.allowed) expect(PRICES[model]).toBeDefined();
    const call = { kind: 'triage', chars: MEAN_CHARS, at: BEFORE } as const;
    expect(callCostMicro({ ...call, modelId: 'some-future-model' })).toBe(
      callCostMicro({ ...call, modelId: POLICY.cloud_model_id.default }),
    );
  });

  test('every estimate is a whole number of micro-USD, an empty ticket included', () => {
    for (const kind of ['triage', 'shadow', 'cue', 'draft'] as const) {
      for (const chars of [0, 1, 412, MEAN_CHARS, 27_060]) {
        for (const at of [BEFORE, AFTER]) {
          for (const modelId of POLICY.cloud_model_id.allowed) {
            const cost = callCostMicro({ kind, chars, modelId, at });
            expect(Number.isSafeInteger(cost)).toBe(true);
            expect(cost).toBeGreaterThan(0);
          }
        }
      }
    }
  });
});
