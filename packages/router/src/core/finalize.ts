import type { FinalizeReason } from '../ports.ts';
import type { Category, TriageAnswer } from '../prompts/taxonomy.ts';
import { triageAgrees, urgencyAgrees } from './agreement.ts';

export type FinalizeInput = {
  reason: FinalizeReason;
  answerAt: number | null;
  at: number;
  voteAgreed: boolean;
  sampleStatus: 'missing' | 'completed' | 'error' | 'abandoned';
  deviceCategory: Category | null;
  gate3Passed: boolean;
  deviceAnswer: TriageAnswer | null;
  label: TriageAnswer;
  urgencyChanged: boolean;
};
export const MIN_DWELL_MS = 5000;

export function finalizeOutcomes(input: FinalizeInput): {
  record: boolean;
  triage: boolean | null;
  urgency: boolean | null;
} {
  const record =
    input.reason !== 'copied' ||
    (input.answerAt !== null && input.at - input.answerAt >= MIN_DWELL_MS);
  if (
    !record ||
    !input.voteAgreed ||
    input.sampleStatus !== 'completed' ||
    input.deviceCategory === null
  ) {
    return { record, triage: null, urgency: null };
  }
  const urgencyEligible =
    input.reason === 'confirmed' || (input.reason === 'corrected' && input.urgencyChanged);
  return {
    record,
    triage:
      input.gate3Passed &&
      input.deviceAnswer !== null &&
      triageAgrees(input.deviceAnswer, input.label),
    urgency:
      urgencyEligible && input.deviceAnswer !== null
        ? urgencyAgrees(input.deviceAnswer.urgency, input.label.urgency)
        : null,
  };
}
