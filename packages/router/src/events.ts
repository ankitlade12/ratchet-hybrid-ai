// RED stub: the TicketEvent v1 contract with empty lists and an emitter that stamps nothing.
import type {
  CapturedError,
  Clock,
  FieldGroup,
  FinalizeReason,
  JobKind,
  Route,
  SendKind,
  Source,
} from './ports.ts';
import type { Category, TriageAnswer, Urgency } from './prompts/taxonomy.ts';

export type ReasonCode =
  | 'trust_low'
  | 'bank_too_small'
  | 'category_demoted'
  | 'vote_disagreed'
  | 'vote_no_majority'
  | 'invalid_output'
  | 'ungrounded_value'
  | 'kill_switch'
  | 'local_only'
  | 'offline'
  | 'nano_missing'
  | 'nano_unavailable'
  | 'too_long_for_device'
  | 'cloud_unavailable'
  | 'cloud_timeout';
export const REASON_CODES: readonly ReasonCode[] = [];

export type UrgencyState =
  | 'as_answered'
  | 'high_check_pending'
  | 'high_unverified'
  | 'raised_after_check'
  | 'kept_after_check'
  | 'agent_confirmed';
export const URGENCY_STATES: readonly UrgencyState[] = [];

export type StreamedKey = 'category' | 'urgency' | 'sentiment';

export type TicketEventBody =
  | { type: 'received'; localOnly: boolean; online: boolean; chars: number }
  | { type: 'flagged'; patterns: string[] }
  | { type: 'retrieved'; exampleIds: string[]; vote: Category | null }
  | { type: 'gate'; gate: 1 | 2 | 3; pass: boolean; reasons: ReasonCode[] }
  | { type: 'routed'; route: Route; reasons: ReasonCode[] }
  | { type: 'device.started'; promptHash: string; examples: number }
  | { type: 'device.field'; key: StreamedKey; value: string }
  | {
      type: 'device.done';
      latencyMs: number;
      firstTextMs: number | null;
      categoryMs: number | null;
    }
  | {
      type: 'device.unavailable';
      reason: 'nano_missing' | 'nano_unavailable';
      detail: 'missing' | 'error' | 'watchdog' | 'zombie';
      error: CapturedError | null;
    }
  | { type: 'cloud.send'; kind: SendKind; promptHash: string }
  | { type: 'cloud.field'; key: StreamedKey; value: string }
  | { type: 'cloud.done'; kind: SendKind; latencyMs: number }
  | { type: 'cloud.unavailable'; kind: SendKind; error: CapturedError | null }
  | { type: 'cloud.timeout'; kind: SendKind; deadlineMs: number }
  | {
      type: 'answer';
      source: Source | 'vote' | 'none';
      verified: boolean;
      route: Route;
      answer: TriageAnswer | null;
      urgencyState: UrgencyState;
    }
  | { type: 'urgency.state'; state: UrgencyState }
  | { type: 'check.queued'; kind: JobKind }
  | { type: 'check.skipped'; kind: JobKind; reason: ReasonCode }
  | {
      type: 'check.done';
      kind: JobKind;
      result: 'same' | 'changed';
      answer: TriageAnswer | null;
      urgency: Urgency | null;
    }
  | { type: 'check.failed'; kind: JobKind; reason: ReasonCode }
  | { type: 'finalized'; reason: FinalizeReason; label: TriageAnswer }
  | {
      type: 'trust.updated';
      group: FieldGroup;
      bound: number;
      n: number;
      agree: boolean;
      versionKey: string;
      demoted: Category[];
    }
  | { type: 'bank.changed'; op: 'upsert' | 'exclude'; ticketId: string; excluded: boolean }
  | { type: 'error.bug'; error: CapturedError; where: string };

export type TicketEvent = { v: 1; ticketId: string; seq: number; at: number } & TicketEventBody;
export type EventSink = (event: TicketEvent) => void;
export type Emit = (body: TicketEventBody) => TicketEvent;

export function createEmitter(ticketId: string, _clock: Clock, _sink: EventSink): Emit {
  return (body) => ({ v: 1, ticketId, seq: 0, at: 0, ...body });
}
