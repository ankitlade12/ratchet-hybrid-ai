// The names the lab and the README print for the policies and the runs (plan 05-01; 05-UI-SPEC §11
// L5, §25.2). One module decides each name, so a policy is called the same thing in the lab's sheets,
// its tables, the README's evaluation section and the reports' method note. Plain words: no policy
// IDs, no run IDs, no internal terms (§19.2).
import type { PolicyName } from '../runtime/policies.ts';

// The order the lab and the README list the policies in: Ratchet first, then the two baselines the
// default view compares it with, then the five variations.
export const POLICY_ORDER = [
  'ratchet',
  'always-cloud',
  'firebase-default',
  'cascade-no-learning',
  'bank-no-gates',
  'vote-only',
  'ratchet-no-shadow',
  'inattentive',
] as const satisfies readonly PolicyName[];

export const POLICY_LABELS: Readonly<Record<PolicyName, string>> = {
  ratchet: 'Ratchet',
  'always-cloud': 'Always cloud',
  // Firebase AI Logic's PREFER_ON_DEVICE mode as its getting-started guide sets it up (the user's
  // call, 05-APPROVALS: "Prefer on device").
  'firebase-default': 'Prefer on device',
  'cascade-no-learning': 'Tests, no examples',
  'bank-no-gates': 'Examples, no tests',
  'vote-only': 'Similar tickets only',
  'ratchet-no-shadow': 'Ratchet, no double-checks',
  inattentive: 'Ratchet, inattentive agent',
};

// The runs a view offers: the arrival order, the shuffled order, the second recording and the
// held-out tickets.
export const RUN_LABELS = {
  stream: 'Arrival order',
  shuffled: 'Shuffled order',
  'stream-repeat': 'Second recording',
  frozen: 'On 30 held-out tickets',
} as const;
