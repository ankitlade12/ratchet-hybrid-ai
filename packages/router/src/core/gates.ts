// RED stub (plan 02-09 Task 1): the contract only. GREEN replaces every body.
import type { ReasonCode } from '../events.ts';
import type { Availability, RouterConfig, TrustSnapshot } from '../ports.ts';
import type { Category, FieldKey, Sentiment, TriageAnswer, Urgency } from '../prompts/taxonomy.ts';

export type GateResult = { pass: boolean; reasons: ReasonCode[] };
export type Gate2Result = GateResult & { voteAgreed: boolean };
export type Gate3Result = GateResult & { answer: TriageAnswer | null };
export type ParsedTriage = { ok: true; answer: TriageAnswer } | { ok: false };
export type StreamedFields = { category?: Category; urgency?: Urgency; sentiment?: Sentiment };

export type Gate1Input = {
  killSwitch: boolean;
  availability: Availability;
  zombie: boolean;
  tooLong: boolean;
  bankSize: number;
  bankMin: number;
  trust: TrustSnapshot;
  tau: number;
  config: RouterConfig;
};

export type Gate2Input = {
  category: Category;
  vote: Category | null;
  demoted: readonly Category[];
  config: RouterConfig;
};

export function exampleVote(_categories: readonly Category[]): Category | null {
  return null;
}

export function gate1(_input: Gate1Input): GateResult {
  return { pass: true, reasons: [] };
}

export function gate2(_input: Gate2Input): Gate2Result {
  return { pass: true, reasons: [], voteAgreed: false };
}

export function parseTriage(_text: string): ParsedTriage {
  return { ok: false };
}

export function ungroundedFields(_answer: TriageAnswer, _cleaned: string): FieldKey[] {
  return [];
}

export function gate3(_text: string, _cleaned: string, _config: RouterConfig): Gate3Result {
  return { pass: true, reasons: [], answer: null };
}

export function completedEnumFields(_buffer: string): StreamedFields {
  return {};
}
