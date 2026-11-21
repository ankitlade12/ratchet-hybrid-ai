import { expect, test } from 'vitest';
import { finalizeOutcomes } from '../src/core/finalize.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';

const label: TriageAnswer = {
  category: 'refund_request',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
const input: Parameters<typeof finalizeOutcomes>[0] = {
  reason: 'confirmed',
  answerAt: 100,
  at: 5100,
  voteAgreed: true,
  sampleStatus: 'completed',
  deviceCategory: label.category,
  gate3Passed: true,
  deviceAnswer: label,
  label,
  urgencyChanged: false,
};

test('confirmation teaches triage and urgency', () => {
  expect(finalizeOutcomes(input)).toEqual({ record: true, triage: true, urgency: true });
});
test('correction teaches urgency only when explicitly changed', () => {
  expect(finalizeOutcomes({ ...input, reason: 'corrected' })).toEqual({
    record: true,
    triage: true,
    urgency: null,
  });
  expect(
    finalizeOutcomes({
      ...input,
      reason: 'corrected',
      urgencyChanged: true,
      label: { ...label, urgency: 'high' },
    }).urgency,
  ).toBe(false);
});
test('copy dwell uses the answer timestamp with an inclusive 5000 ms boundary', () => {
  expect(finalizeOutcomes({ ...input, reason: 'copied', at: 5099 })).toEqual({
    record: false,
    triage: null,
    urgency: null,
  });
  expect(finalizeOutcomes({ ...input, reason: 'copied' })).toEqual({
    record: true,
    triage: true,
    urgency: null,
  });
  expect(finalizeOutcomes({ ...input, reason: 'copied', answerAt: null }).record).toBe(false);
});
test.each(['missing', 'error', 'abandoned'] as const)(
  '%s samples never teach even with vote agreement',
  (sampleStatus) => {
    expect(finalizeOutcomes({ ...input, sampleStatus })).toEqual({
      record: true,
      triage: null,
      urgency: null,
    });
  },
);
test('vote and known category are required for attributable outcomes', () => {
  expect(finalizeOutcomes({ ...input, voteAgreed: false })).toEqual({
    record: true,
    triage: null,
    urgency: null,
  });
  expect(finalizeOutcomes({ ...input, deviceCategory: null })).toEqual({
    record: true,
    triage: null,
    urgency: null,
  });
});
test('completed malformed output disagrees on triage but has no validated urgency', () => {
  expect(finalizeOutcomes({ ...input, gate3Passed: false, deviceAnswer: null })).toEqual({
    record: true,
    triage: false,
    urgency: null,
  });
});
test('completed ungrounded output disagrees on triage independently of urgency', () => {
  expect(finalizeOutcomes({ ...input, gate3Passed: false })).toEqual({
    record: true,
    triage: false,
    urgency: true,
  });
});
