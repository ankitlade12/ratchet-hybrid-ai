import type { TriageAnswer } from '../../packages/router/src/prompts/taxonomy.ts';
import type { Spec } from './specs.ts';

// RED stubs (plan 02-01 Task 3): the dataset checks replace them in the GREEN commit.

export type Candidate = { subject: string; body: string; latest?: string; earlier?: string };
export type DatasetTicket = {
  id: string;
  subject: string;
  body: string;
  spec: Spec;
  gold: TriageAnswer;
};
export type SpecState = { id: string; state: 'valid' | 'adjusted' | 'failed'; reasons: string[] };
export type SetCheck = { pass: boolean; failures: string[] };
export type Verdict = {
  status: 'complete' | 'failed';
  failed: { id: string; reasons: string[] }[];
  checkSet: SetCheck;
};

export function checkTicket(_spec: Spec, _ticket: Candidate): string[] {
  return [];
}

export function stateOf(_spec: Spec, _reasons: readonly string[]): SpecState['state'] {
  return 'valid';
}

export function checkSet(_tickets: readonly DatasetTicket[]): SetCheck {
  return { pass: true, failures: [] };
}

export function runVerdict(_input: {
  states: readonly SpecState[];
  tickets: readonly DatasetTicket[];
}): Verdict {
  return { status: 'complete', failed: [], checkSet: { pass: true, failures: [] } };
}
