// RED stub: the contract only; plan 03-04 Task 2 implements it.
import type { BankEntry, ReasonCode } from '@ratchet/router';
import type { WorkspaceView } from './view-model.ts';

export type ExplainPolicy = {
  tau: number;
  window: number;
  cloudDeadlineMs: number;
  shadowRate: number;
  bankMinSize: number;
};

export type ReasonContext = { stub: true };

export type ExplainLine = { lead?: string; text: string; quote?: string; note?: string };

export type ExplainBlock = {
  id: 'why' | 'tests' | 'similar' | 'verified' | 'ledger' | 'urgency' | 'trust' | 'footer';
  heading: string | null;
  lines: ExplainLine[];
  loading?: boolean;
  footnote?: string;
};

export type ExplainInput = {
  view: WorkspaceView;
  policy: ExplainPolicy;
  online: boolean;
  examples: ReadonlyMap<string, BankEntry | undefined> | 'loading' | 'failed';
  now: number;
};

type Copy = { long(context: ReasonContext): string; short(context: ReasonContext): string };
const EMPTY: Copy = { long: () => '', short: () => '' };

export const REASON_COPY: Readonly<Record<ReasonCode, Copy>> = {
  trust_low: EMPTY,
  bank_too_small: EMPTY,
  category_demoted: EMPTY,
  vote_disagreed: EMPTY,
  vote_no_majority: EMPTY,
  invalid_output: EMPTY,
  ungrounded_value: EMPTY,
  kill_switch: EMPTY,
  local_only: EMPTY,
  offline: EMPTY,
  nano_missing: EMPTY,
  nano_unavailable: EMPTY,
  too_long_for_device: EMPTY,
  cloud_unavailable: EMPTY,
  cloud_timeout: EMPTY,
};

export function reasonContext(_view: WorkspaceView, _policy: ExplainPolicy): ReasonContext {
  return { stub: true };
}

export function explainBlocks(_input: ExplainInput): ExplainBlock[] {
  return [];
}

export function lineText(_line: ExplainLine): string {
  return '';
}
