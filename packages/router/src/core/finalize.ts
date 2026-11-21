import type { FinalizeReason } from '../ports.ts';
import type { Category, TriageAnswer } from '../prompts/taxonomy.ts';

export type FinalizeInput = { reason: FinalizeReason; answerAt: number | null; at: number; voteAgreed: boolean; sampleStatus: 'missing' | 'completed' | 'error' | 'abandoned'; deviceCategory: Category | null; gate3Passed: boolean; deviceAnswer: TriageAnswer | null; label: TriageAnswer; urgencyChanged: boolean };
export function finalizeOutcomes(_input: FinalizeInput): { record: boolean; triage: boolean | null; urgency: boolean | null } { return { record: false, triage: null, urgency: null }; }
