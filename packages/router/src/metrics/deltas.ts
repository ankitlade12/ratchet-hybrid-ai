// What one ticket adds to its team's hourly counters (D-22 to D-26): a pure function of the
// ticket's persisted event log, send ledger and Copy records, with the replay report's definitions
// (answeredLocally), so the live dashboard and the lab agree. It reads numbers, labels and times
// only: ticket text never reaches a delta, and cost scaling reads only received.chars.
//
// Who counts (D-23, provisional): a ticket counts once, at its first finalization (a Copy after the
// dwell, Confirm or a correction), into that finalization's UTC hour, and its record covers
// everything up to it. A ticket nobody reviewed adds nothing and keeps its marker (TRUST-05).
// Counting every answered ticket instead would move `reviewed` to the first answer event, fill
// agreement at review, and change the dashboard's population line.
//
// After the review, each event adds once to its own counter: a later finalization to afterRevised,
// a check that came back changed to afterDiffered and a raise to afterUrgRaised, each in its own
// hour; a later cloud call to its kind's calls and to the cost, in the send's hour. The text leaving
// the device after review adds afterSent once, only for a ticket counted in neverSent, into the
// review's hour (D-24 as amended), so "never left the device" (neverSent − afterSent) stays within
// 0..reviewed for every day and range. The agent's explicit urgency label, which a finalization
// emits right after its finalized event, joins the review's record in the review's hour even when it
// lands in a later commit.
//
// Whose row: the review's record, and the afterSent and explicit urgency label that belong to it,
// join the team that counted the review ('review': the recorder keeps it on the row as
// metricsTeam, so a later send counts where the review landed); everything else joins the team
// current when it is recorded ('current').
//
// Drafts count per ticket and tier, each in its own hour whenever it happens: shown (the tier's
// first finished draft), copied (the first Copy after the dwell of the tier's draft), copied with
// light edits (that Copy's edit ratio at most the ticket's draftHeavyEditRatio), and each
// regeneration, by the tier of the draft it replaced. The baseline drafts once per reviewed ticket
// that showed a draft.
//
// Exactly once: the marker is the last event seq, the ledger length and the number of Copy records
// already counted, kept on the ticket row and moved in the same IndexedDB transaction that merges
// these deltas into the outbox. Deriving again from the returned marker adds nothing.
import { triageAgrees, urgencyAgrees } from '../core/agreement.ts';
import type { TicketEvent } from '../events.ts';
import type { SendKind, SendLogEntry, Tier } from '../ports.ts';
import type { Urgency } from '../prompts/taxonomy.ts';
import { callCostMicro } from './cost.ts';
import { hourKey } from './hours.ts';
import {
  type HourDetailKey,
  type HoursKey,
  LATENCY_BUCKETS,
  latencyBucket,
  zeroPart,
} from './schema.ts';
import { answeredLocally } from './stats.ts';

// One Copy of the ticket's draft as the ticket row keeps it (plan 03-13, extended in 04-01 with
// numbers only): when, whether it finalized the ticket (a Copy after the dwell), the word edit ratio
// between the draft and what was copied, and the tier that drafted it. Rows written before 04-01
// lack the last two.
export type CopyRecord = {
  at: number;
  counted: boolean;
  editRatio?: number;
  tier?: Tier | null;
};

// What was already counted: the last event seq, the number of ledger entries and the number of
// Copy records. A new ticket's marker is { events: -1, sends: 0, copies: 0 }.
export type DeltaMarker = { events: number; sends: number; copies: number };

export type DeltaInput = {
  events: readonly TicketEvent[];
  sends: readonly SendLogEntry[];
  copies: readonly CopyRecord[];
  marker: DeltaMarker;
  // From the ticket's routing snapshot: the light-edit threshold and the cloud model the cost is
  // priced at.
  policy: { draftHeavyEditRatio: number; cloudModelId: string };
  // When Local only was turned on mid-ticket (the row's localOnlySince), or null.
  localOnlySince?: number | null;
};

// Which team's row a delta joins: the team that counted the ticket's review, or the team current
// when the delta is recorded.
export type DeltaTeam = 'review' | 'current';

// The deltas for one UTC hour of one team, both documents, every key an integer.
export type DeltaRow = {
  hourKey: string;
  team: DeltaTeam;
  hours: Record<HoursKey, number>;
  hourDetail: Record<HourDetailKey, number>;
};

export type DeltaResult = { marker: DeltaMarker; rows: DeltaRow[] };

export const NEW_MARKER: DeltaMarker = { events: -1, sends: 0, copies: 0 };

type Of<T extends TicketEvent['type']> = Extract<TicketEvent, { type: T }>;

// Who gave the shown answer: Nano on its own after the trust rules (the local share's numerator),
// Nano unverified, or the cloud.
type Answerer = 'NanoV' | 'NanoU' | 'Cloud';

const CALL_KEYS = {
  triage: 'callTriage',
  shadow: 'callShadow',
  cue: 'callCue',
  draft: 'callDraft',
} as const satisfies Record<SendKind, HoursKey>;

// The review and what the record reads from before it.
type Review = {
  event: Of<'finalized'>;
  // The last answer before the review: the one the agent saw.
  answer: Of<'answer'> | undefined;
  answerer: Answerer | null;
  // The urgency the agent saw: high while the check was pending or unverified and after a raise,
  // else the answer's (UI-SPEC W9).
  shownUrgency: Urgency | null;
  // The urgency.state agent_confirmed the review emitted (an explicit urgency label, TRUST-05).
  explicitUrgency: TicketEvent | undefined;
  // The ticket length of the revision the agent reviewed.
  chars: number;
};

// The rows being built, keyed by team and hour; a row exists only once something was added to it.
type Rows = Map<string, DeltaRow>;

function rowAt(rows: Rows, team: DeltaTeam, at: number): DeltaRow {
  const key = hourKey(at);
  const id = `${team} ${key}`;
  let row = rows.get(id);
  if (row === undefined) {
    row = { hourKey: key, team, hours: zeroPart('hours'), hourDetail: zeroPart('hourDetail') };
    rows.set(id, row);
  }
  return row;
}

function addHours(rows: Rows, team: DeltaTeam, at: number, key: HoursKey, n = 1): void {
  if (n !== 0 && Number.isFinite(at)) rowAt(rows, team, at).hours[key] += n;
}

function addDetail(rows: Rows, team: DeltaTeam, at: number, key: HourDetailKey, n = 1): void {
  if (n !== 0 && Number.isFinite(at)) rowAt(rows, team, at).hourDetail[key] += n;
}

export function deriveDeltas(input: DeltaInput): DeltaResult {
  const first = input.events.find((event): event is Of<'finalized'> => event.type === 'finalized');
  // Not reviewed yet: nothing counts, and the marker stays where it was.
  if (first === undefined) return { marker: { ...input.marker }, rows: [] };
  const review = reviewOf(input.events, first);
  const rows: Rows = new Map();
  if (first.seq > input.marker.events) countReview(rows, input, review);
  countEvents(rows, input, review);
  countSends(rows, input, review);
  countCopies(rows, input);
  return {
    marker: {
      events: Math.max(input.marker.events, lastSeq(input.events)),
      sends: Math.max(input.marker.sends, input.sends.length),
      copies: Math.max(input.marker.copies, input.copies.length),
    },
    rows: [...rows.values()],
  };
}

function lastSeq(events: readonly TicketEvent[]): number {
  let last = -1;
  for (const event of events) if (event.seq > last) last = event.seq;
  return last;
}

function reviewOf(events: readonly TicketEvent[], event: Of<'finalized'>): Review {
  let answer: Of<'answer'> | undefined;
  for (const item of events) {
    if (item.seq >= event.seq) break;
    if (item.type === 'answer') answer = item;
  }
  const next = events.find((item) => item.type === 'finalized' && item.seq > event.seq);
  return {
    event,
    answer,
    answerer: answer === undefined ? null : answererOf(answer),
    shownUrgency: shownUrgency(events, answer, event),
    explicitUrgency: events.find(
      (item) =>
        item.type === 'urgency.state' &&
        item.state === 'agent_confirmed' &&
        item.seq > event.seq &&
        (next === undefined || item.seq < next.seq),
    ),
    chars: charsBefore(events, (answer ?? event).seq),
  };
}

function answererOf(answer: Of<'answer'>): Answerer | null {
  if (answer.source === 'in_cloud') return 'Cloud';
  if (answer.source === 'on_device' || answer.source === 'vote')
    return answeredLocally(answer) ? 'NanoV' : 'NanoU';
  return null;
}

function shownUrgency(
  events: readonly TicketEvent[],
  answer: Of<'answer'> | undefined,
  review: Of<'finalized'>,
): Urgency | null {
  if (answer === undefined || answer.answer === null) return null;
  let state = answer.urgencyState;
  for (const event of events) {
    if (event.seq >= review.seq) break;
    if (event.seq > answer.seq && event.type === 'urgency.state') state = event.state;
  }
  return state === 'high_check_pending' ||
    state === 'high_unverified' ||
    state === 'raised_after_check'
    ? 'high'
    : answer.answer.urgency;
}

// The length of the ticket as the last received before the given seq had it, or 0.
function charsBefore(events: readonly TicketEvent[], seq: number): number {
  let chars = 0;
  for (const event of events) {
    if (event.seq >= seq) break;
    if (event.type === 'received') chars = event.chars;
  }
  return chars;
}

// The length of the ticket a ledger entry sent: the last received at or before it, else the first.
function charsAt(events: readonly TicketEvent[], at: number): number {
  let chars: number | null = null;
  for (const event of events) {
    if (event.type !== 'received') continue;
    if (event.at <= at || chars === null) chars = event.chars;
  }
  return chars ?? 0;
}

// The review's record, in the UTC hour of the first finalization: everything up to that event.
function countReview(rows: Rows, input: DeltaInput, review: Review): void {
  const { event, answer, answerer } = review;
  const add = (key: HoursKey, n = 1) => addHours(rows, 'review', event.at, key, n);
  add('reviewed');
  if (localOnlyAtReview(input, event)) add('localOnly');
  if (answerer !== null) {
    add(`by${answerer}`);
    if (answer?.answer != null && triageAgrees(answer.answer, event.label)) add(`triAg${answerer}`);
  }
  if (event.reason === 'confirmed') add('finConfirmed');
  else if (event.reason === 'corrected') add('finCorrected');
  // A cloud-only setup would triage every reviewed ticket once, at the review's date.
  add('baseTriage');
  add(
    'baseCostMicro',
    callCostMicro({
      kind: 'triage',
      chars: review.chars,
      modelId: input.policy.cloudModelId,
      at: event.at,
    }),
  );
  const latency = categoryLatency(input.events, event);
  if (latency !== null) {
    const bucket = Math.min(latencyBucket(latency.ms), LATENCY_BUCKETS - 1);
    const key = `${latency.tier === 'device' ? 'latDev' : 'latCloud'}${bucket}` as HourDetailKey;
    addDetail(rows, 'review', event.at, key);
  }
}

// Local only from the start (received.localOnly) or turned on before the review.
function localOnlyAtReview(input: DeltaInput, review: Of<'finalized'>): boolean {
  const since = input.localOnlySince ?? null;
  return (
    (since !== null && since <= review.at) ||
    input.events.some(
      (event) => event.type === 'received' && event.seq < review.seq && event.localOnly,
    )
  );
}

// The events past the marker: the drafts, the baseline's draft, the explicit urgency label and the
// after-review counters.
function countEvents(rows: Rows, input: DeltaInput, review: Review): void {
  const { events, marker } = input;
  const at = review.event.at;
  const firstDraft = events.find((event) => event.type === 'draft.done');
  for (const event of events) {
    if (event.seq <= marker.events) continue;
    const after = event.seq > review.event.seq;
    switch (event.type) {
      case 'draft.done': {
        const tier = event.tier;
        const shown = events.find((item) => item.type === 'draft.done' && item.tier === tier);
        if (shown === event)
          addDetail(rows, 'current', event.at, tier === 'device' ? 'drShownDev' : 'drShownCloud');
        if (event === firstDraft) {
          // A cloud-only setup would draft every reviewed ticket that showed a draft once.
          addHours(rows, 'review', at, 'baseDraft');
          addHours(
            rows,
            'review',
            at,
            'baseCostMicro',
            callCostMicro({ kind: 'draft', chars: 0, modelId: input.policy.cloudModelId, at }),
          );
        }
        break;
      }
      case 'draft.regenerate':
        addDetail(
          rows,
          'current',
          event.at,
          replacedTier(events, event) === 'device' ? 'drRegenDev' : 'drRegenCloud',
        );
        break;
      case 'finalized':
        if (after) addHours(rows, 'current', event.at, 'afterRevised');
        break;
      case 'check.done':
        if (after && event.result === 'changed')
          addHours(rows, 'current', event.at, 'afterDiffered');
        break;
      case 'urgency.state':
        if (!after) break;
        if (event.state === 'raised_after_check')
          addHours(rows, 'current', event.at, 'afterUrgRaised');
        else if (event === review.explicitUrgency) countUrgency(rows, review);
        break;
      default:
        break;
    }
  }
}

// Urgency agreement counts explicit labels only (TRUST-05): the urgency the agent saw against the
// one the review set, by who answered, in the review's hour.
function countUrgency(rows: Rows, review: Review): void {
  if (review.answerer === null || review.shownUrgency === null) return;
  const agrees = urgencyAgrees(review.shownUrgency, review.event.label.urgency);
  addHours(rows, 'review', review.event.at, `${agrees ? 'urgAg' : 'urgDis'}${review.answerer}`);
}

// The draft a Regenerate replaced: the last one started before it.
function replacedTier(events: readonly TicketEvent[], regenerate: TicketEvent): Tier {
  let tier: Tier = 'cloud';
  for (const event of events) {
    if (event.seq >= regenerate.seq) break;
    if (event.type === 'draft.started') tier = event.tier;
  }
  return tier;
}

// The ledger past the marker: each entry is one cloud call of its kind, priced on its own date. A
// call up to the review joins the review's record; a later one counts in its own hour.
function countSends(rows: Rows, input: DeltaInput, review: Review): void {
  const { sends, marker, events } = input;
  const reviewAt = review.event.at;
  const counting = review.event.seq > marker.events;
  for (let index = marker.sends; index < sends.length; index += 1) {
    const entry = sends[index];
    if (entry === undefined) continue;
    // A call up to the review is part of its record; a later one is the current team's, in its hour.
    const team: DeltaTeam = counting && entry.at <= reviewAt ? 'review' : 'current';
    const at = team === 'review' ? reviewAt : entry.at;
    addHours(rows, team, at, CALL_KEYS[entry.kind]);
    addHours(
      rows,
      team,
      at,
      'costMicro',
      callCostMicro({
        kind: entry.kind,
        chars: charsAt(events, entry.at),
        modelId: input.policy.cloudModelId,
        at: entry.at,
      }),
    );
  }
  if (counting) {
    // Never sent at review: no ledger entry at or before it. A send already past it is the text
    // leaving after review.
    if (!sends.some((entry) => entry.at <= reviewAt)) {
      addHours(rows, 'review', reviewAt, 'neverSent');
      if (sends.length > 0) addHours(rows, 'review', reviewAt, 'afterSent');
    }
  } else if (marker.sends === 0 && sends.length > 0) {
    // Nothing was in the ledger when the review counted it in neverSent: this is the first send.
    addHours(rows, 'review', reviewAt, 'afterSent');
  }
}

// The Copy records past the marker: a tier's draft counts as copied once, at its first Copy after
// the dwell, and as lightly edited when that Copy's edit ratio is at most the ticket's threshold.
function countCopies(rows: Rows, input: DeltaInput): void {
  const { copies, marker } = input;
  for (let index = marker.copies; index < copies.length; index += 1) {
    const copy = copies[index];
    if (copy === undefined || !copy.counted) continue;
    const tier = copy.tier;
    if (tier !== 'device' && tier !== 'cloud') continue;
    if (copies.findIndex((item) => item.counted && item.tier === tier) !== index) continue;
    addDetail(rows, 'current', copy.at, tier === 'device' ? 'drCopiedDev' : 'drCopiedCloud');
    if (typeof copy.editRatio === 'number' && copy.editRatio <= input.policy.draftHeavyEditRatio)
      addDetail(rows, 'current', copy.at, tier === 'device' ? 'drLightDev' : 'drLightCloud');
  }
}

// What a row moved to another team carries (D-03, D-14): afterSent at most its own neverSent. The
// rest belongs to reviews whose neverSent already reached the old team, and would push the new
// team's "never left the device" below 0; it is dropped, and the caller logs
// metrics.after-sent-dropped, so those tickets still read as never left where their review landed.
// The unassigned re-key moves rows whole instead: they never flushed, and their tickets' review
// team moves with them.
export function movedHours(hours: Readonly<Record<HoursKey, number>>): {
  hours: Record<HoursKey, number>;
  afterSentDropped: number;
} {
  const afterSent = Math.min(hours.afterSent, hours.neverSent);
  return { hours: { ...hours, afterSent }, afterSentDropped: hours.afterSent - afterSent };
}

// Paste to category (D-26): the answering tier's first device.field or cloud.field with key
// category, minus the received of the revision that answered. cloud.done carries no category time,
// so both tiers read the field events. A ticket with no answer, or whose tier never streamed its
// category, has no time.
function categoryLatency(
  events: readonly TicketEvent[],
  review: TicketEvent,
): { tier: Tier; ms: number } | null {
  let answer: (TicketEvent & { type: 'answer' }) | undefined;
  for (const event of events) {
    if (event.seq >= review.seq) break;
    if (event.type === 'answer') answer = event;
  }
  if (answer === undefined) return null;
  const tier = answerTier(answer.source);
  if (tier === null) return null;
  let received: TicketEvent | undefined;
  for (const event of events) {
    if (event.seq >= answer.seq) break;
    if (event.type === 'received') received = event;
  }
  if (received === undefined) return null;
  const from = received;
  const fieldType = tier === 'device' ? 'device.field' : 'cloud.field';
  const field = events.find(
    (event) =>
      event.seq > from.seq &&
      event.seq < review.seq &&
      (event.type === 'device.field' || event.type === 'cloud.field') &&
      event.type === fieldType &&
      event.key === 'category',
  );
  if (field === undefined) return null;
  return { tier, ms: Math.max(0, field.at - from.at) };
}

// Who gave the shown answer: Nano or the example vote answer on the device, the cloud in the cloud.
function answerTier(source: 'on_device' | 'in_cloud' | 'vote' | 'none'): Tier | null {
  if (source === 'in_cloud') return 'cloud';
  if (source === 'on_device' || source === 'vote') return 'device';
  return null;
}
