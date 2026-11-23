// The router's one event stream (D-02, D-03, D-14; ROUTE-01). Every UI surface, the replay report
// and the evaluation read these events and nothing else, so the union is versioned: a change to it is
// a coordinated v 2, never a silent migration. Each event carries its ticket's ID, a seq that starts
// at 0 and rises by exactly 1 per ticket, and the injected Clock's time.
//
// The one exception is additive (D-08): a new variant that no recorded or replayed stream contains,
// while every existing variant keeps its exact meaning, joins under v 1. Plan 03-12's draft.* events
// are such variants: the lab never drafts, so Phase 2's replays and reports never see them, and a
// reader that predates them can ignore their types and stay correct.
import type {
  CapturedError,
  Clock,
  DraftReason,
  FieldGroup,
  FinalizeReason,
  JobKind,
  Route,
  SendKind,
  Source,
  Tier,
} from './ports.ts';
import type { Category, TriageAnswer, Urgency } from './prompts/taxonomy.ts';

// D-03: the fixed reason codes behind tap-to-explain (Phase 3).
export const REASON_CODES = [
  'trust_low',
  'bank_too_small',
  'category_demoted',
  'vote_disagreed',
  'vote_no_majority',
  'invalid_output',
  'ungrounded_value',
  'kill_switch',
  'local_only',
  'offline',
  'nano_missing',
  'nano_unavailable',
  'too_long_for_device',
  'cloud_unavailable',
  'cloud_timeout',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

// D-14: how the urgency is displayed. Pending and unverified tickets sort as high.
export const URGENCY_STATES = [
  'as_answered',
  'high_check_pending',
  'high_unverified',
  'raised_after_check',
  'kept_after_check',
  'agent_confirmed',
] as const;
export type UrgencyState = (typeof URGENCY_STATES)[number];

// The answer keys a stream reports as they complete (plan 02-09 emits the field events).
export type StreamedKey = 'category' | 'urgency' | 'sentiment';

export type TicketEventBody =
  | { type: 'received'; localOnly: boolean; online: boolean; chars: number }
  | { type: 'flagged'; patterns: string[] }
  | { type: 'retrieved'; exampleIds: string[]; vote: Category | null }
  | { type: 'gate'; gate: 1 | 2 | 3; pass: boolean; reasons: ReasonCode[] }
  | { type: 'routed'; route: Route; reasons: ReasonCode[] }
  // Emitted when the call acquires the device lane, immediately before the adapter call (the lane
  // arrives in plan 02-11; until then it is emitted immediately before the call).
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
  // Written ahead: the send log holds the entry before the request goes out (Pattern 3).
  | { type: 'cloud.send'; kind: SendKind; promptHash: string }
  // For triage-kind cloud calls only.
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
  | { type: 'bank.changed'; op: 'upsert' | 'exclude'; exampleTicketId: string; excluded: boolean }
  | { type: 'error.bug'; error: CapturedError; where: string }
  // Plan 03-12 (D-08, D-09): the draft reply. A device draft starts once it holds the device lane,
  // a cloud draft once its write-ahead ledger entry is written; deltas stream its plain text, and
  // done carries the whole text, so nothing that reads the draft depends on every delta.
  | { type: 'draft.started'; tier: Tier; reason: DraftReason; promptHash: string }
  | { type: 'draft.delta'; text: string }
  | { type: 'draft.done'; tier: Tier; text: string; latencyMs: number }
  // The draft could not run, with the existing reason codes: local_only or offline where Nano
  // couldn't draft and the ticket can't use the cloud, too_long_for_device, cloud_unavailable or
  // cloud_timeout.
  | { type: 'draft.unavailable'; reason: ReasonCode; error: CapturedError | null }
  // The agent asked for a new draft; Regenerate always uses the cloud, so its draft.started follows.
  | { type: 'draft.regenerate' };

export type TicketEvent = { v: 1; ticketId: string; seq: number; at: number } & TicketEventBody;
export type EventSink = (event: TicketEvent) => void;
export type Emit = (body: TicketEventBody) => TicketEvent;

// One emitter per ticket: it stamps each body with v 1, the ticket's ID, the next seq and the clock's
// time, hands the event to the sink and returns it. Events with equal `at` stay ordered by seq.
export function createEmitter(ticketId: string, clock: Clock, sink: EventSink): Emit {
  let seq = 0;
  return (body) => {
    const event: TicketEvent = { ...body, v: 1, ticketId, seq, at: clock.now() };
    seq += 1;
    sink(event);
    return event;
  };
}
