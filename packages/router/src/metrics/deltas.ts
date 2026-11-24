// What one ticket adds to its team's hourly counters (D-23, D-24): a pure function of the ticket's
// persisted event log, send ledger and Copy records, with the same definitions as the replay report,
// so the live dashboard and the lab agree. It reads numbers, labels and times only: ticket text never
// reaches a delta, and cost scaling reads only received.chars.
//
// Exactly once: the marker is the last event seq (and ledger length) already counted, kept on the
// ticket row and moved in the same IndexedDB transaction that merges these deltas into the outbox.
// Deriving again from the returned marker adds nothing. A ticket counts once, at its first
// finalization, into the UTC hour of that finalization; nothing counts before it, so an unreviewed
// ticket adds nothing and keeps its marker (TRUST-05).
//
// Plan 04-01 derives the tracer's slice: `reviewed` and the answering tier's time to category. Plan
// 04-02 fills every other key; they stay 0 until then.
import type { TicketEvent } from '../events.ts';
import type { SendLogEntry, Tier } from '../ports.ts';
import { hourKey } from './hours.ts';
import {
  type HourDetailKey,
  type HoursKey,
  LATENCY_BUCKETS,
  latencyBucket,
  zeroPart,
} from './schema.ts';

// One Copy of the ticket's draft as the ticket row keeps it (plan 03-13, extended in 04-01 with
// numbers only): when, whether it finalized the ticket, the word edit ratio between the draft and
// what was copied, and the tier that drafted it. Rows written before 04-01 lack the last two.
export type CopyRecord = {
  at: number;
  counted: boolean;
  editRatio?: number;
  tier?: Tier | null;
};

// The last event seq and the number of ledger entries already counted. A new ticket's marker is
// { events: -1, sends: 0 }.
export type DeltaMarker = { events: number; sends: number };

export type DeltaInput = {
  events: readonly TicketEvent[];
  sends: readonly SendLogEntry[];
  copies: readonly CopyRecord[];
  marker: DeltaMarker;
  // From the ticket's routing snapshot: the light-edit threshold and the cloud model the cost is
  // priced at (plan 04-02).
  policy: { draftHeavyEditRatio: number; cloudModelId: string };
};

// The deltas for one UTC hour of the ticket's team, both documents, every key an integer.
export type DeltaRow = {
  hourKey: string;
  hours: Record<HoursKey, number>;
  hourDetail: Record<HourDetailKey, number>;
};

export type DeltaResult = { marker: DeltaMarker; rows: DeltaRow[] };

export const NEW_MARKER: DeltaMarker = { events: -1, sends: 0 };

export function deriveDeltas(input: DeltaInput): DeltaResult {
  const review = input.events.find((event) => event.type === 'finalized');
  // Not reviewed yet: nothing counts, and the marker stays where it was.
  if (review === undefined) return { marker: { ...input.marker }, rows: [] };
  const marker: DeltaMarker = {
    events: Math.max(input.marker.events, lastSeq(input.events)),
    sends: Math.max(input.marker.sends, input.sends.length),
  };
  const rows: DeltaRow[] = [];
  if (review.seq > input.marker.events) rows.push(reviewRow(input.events, review));
  return { marker, rows };
}

function lastSeq(events: readonly TicketEvent[]): number {
  let last = -1;
  for (const event of events) if (event.seq > last) last = event.seq;
  return last;
}

// The ticket's review record, in the UTC hour of its first finalization: it covers everything up
// to that event.
function reviewRow(events: readonly TicketEvent[], review: TicketEvent): DeltaRow {
  const hours = zeroPart('hours');
  const hourDetail = zeroPart('hourDetail');
  hours.reviewed = 1;
  const latency = categoryLatency(events, review);
  if (latency !== null) {
    const bucket = Math.min(latencyBucket(latency.ms), LATENCY_BUCKETS - 1);
    const key = `${latency.tier === 'device' ? 'latDev' : 'latCloud'}${bucket}` as HourDetailKey;
    hourDetail[key] = 1;
  }
  return { hourKey: hourKey(review.at), hours, hourDetail };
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
