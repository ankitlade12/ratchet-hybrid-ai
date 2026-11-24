import { fc, test as prop } from '@fast-check/vitest';
import { describe, expect, test } from 'vitest';
import type { TicketEvent, TicketEventBody } from '../../src/events.ts';
import {
  type DeltaMarker,
  type DeltaRow,
  deriveDeltas,
  NEW_MARKER,
} from '../../src/metrics/deltas.ts';
import { hourKey } from '../../src/metrics/hours.ts';
import {
  HOUR_DETAIL_KEYS,
  HOURS_KEYS,
  LATENCY_EDGES_MS,
  latencyBucket,
} from '../../src/metrics/schema.ts';
import type { SendLogEntry } from '../../src/ports.ts';
import type { TriageAnswer } from '../../src/prompts/taxonomy.ts';

const POLICY = { draftHeavyEditRatio: 0.3, cloudModelId: 'gemini-3.8-flash' };
const LABEL: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
};

// A ticket's persisted log, numbered as the row numbers it.
function log(start: number, steps: [offsetMs: number, body: TicketEventBody][]): TicketEvent[] {
  return steps.map(([offset, body], seq) => ({
    v: 1,
    ticketId: 't-1',
    seq,
    at: start + offset,
    ...body,
  }));
}

// A cloud-answered ticket whose draft the agent copied after the dwell (the tracer's ticket).
function copiedCloudTicket(start: number, categoryAfterMs = 1_700): TicketEvent[] {
  return log(start, [
    [0, { type: 'received', localOnly: false, online: true, chars: 412 }],
    [5, { type: 'routed', route: 'cloud', reasons: ['bank_too_small'] }],
    [6, { type: 'cloud.send', kind: 'triage', promptHash: 'p1' }],
    [categoryAfterMs, { type: 'cloud.field', key: 'category', value: 'damaged_item' }],
    [categoryAfterMs + 200, { type: 'cloud.field', key: 'urgency', value: 'medium' }],
    [
      categoryAfterMs + 300,
      { type: 'cloud.done', kind: 'triage', latencyMs: categoryAfterMs + 300 },
    ],
    [
      categoryAfterMs + 301,
      {
        type: 'answer',
        source: 'in_cloud',
        verified: true,
        route: 'cloud',
        answer: LABEL,
        urgencyState: 'as_answered',
      },
    ],
    [categoryAfterMs + 400, { type: 'cloud.send', kind: 'draft', promptHash: 'd1' }],
    [
      categoryAfterMs + 401,
      { type: 'draft.started', tier: 'cloud', reason: 'auto', promptHash: 'd1' },
    ],
    [categoryAfterMs + 900, { type: 'draft.done', tier: 'cloud', text: '', latencyMs: 499 }],
    [categoryAfterMs + 6_000, { type: 'finalized', reason: 'copied', label: LABEL }],
  ]);
}

const SENDS: SendLogEntry[] = [
  { ticketId: 't-1', kind: 'triage', at: 6, promptHash: 'p1' },
  { ticketId: 't-1', kind: 'draft', at: 400, promptHash: 'd1' },
];

function derive(events: TicketEvent[], marker: DeltaMarker = NEW_MARKER, sends = SENDS) {
  return deriveDeltas({
    events,
    sends,
    copies: [{ at: 0, counted: true }],
    marker,
    policy: POLICY,
  });
}

function nonZero(row: DeltaRow): Record<string, number> {
  return Object.fromEntries(
    [...Object.entries(row.hours), ...Object.entries(row.hourDetail)].filter(([, n]) => n !== 0),
  );
}

describe('deriveDeltas, the tracer slice (plan 04-01)', () => {
  test('a copied ticket counts once, as reviewed, in the UTC hour of its first finalization', () => {
    const start = Date.UTC(2026, 10, 22, 9, 59, 55);
    const events = copiedCloudTicket(start);
    const { rows, marker } = derive(events);
    expect(rows).toHaveLength(1);
    const [row] = rows as [DeltaRow];
    // Received at 09:59:55; finalized at 10:00:02.7, so the review's hour is 10.
    expect(row.hourKey).toBe('2026112210');
    expect(nonZero(row)).toEqual({ reviewed: 1, latCloud1: 1 });
    expect(Object.keys(row.hours)).toEqual([...HOURS_KEYS]);
    expect(Object.keys(row.hourDetail)).toEqual([...HOUR_DETAIL_KEYS]);
    for (const n of [...Object.values(row.hours), ...Object.values(row.hourDetail)]) {
      expect(Number.isInteger(n)).toBe(true);
    }
    expect(marker).toEqual({ events: events.length - 1, sends: SENDS.length });
  });

  test('deriving again from the marker it returned adds nothing', () => {
    const events = copiedCloudTicket(Date.UTC(2026, 10, 22, 9));
    const first = derive(events);
    const again = derive(events, first.marker);
    expect(again.rows).toEqual([]);
    expect(again.marker).toEqual(first.marker);
  });

  test('an unreviewed ticket adds nothing and keeps its marker, so its review counts later', () => {
    const events = copiedCloudTicket(Date.UTC(2026, 10, 22, 9)).filter(
      (e) => e.type !== 'finalized',
    );
    expect(derive(events)).toEqual({ marker: NEW_MARKER, rows: [] });
  });

  test('a later event after the review adds no second reviewed ticket', () => {
    const events = copiedCloudTicket(Date.UTC(2026, 10, 22, 9));
    const first = derive(events);
    const later: TicketEvent = {
      v: 1,
      ticketId: 't-1',
      seq: events.length,
      at: Date.UTC(2026, 10, 22, 11),
      type: 'finalized',
      reason: 'confirmed',
      label: LABEL,
    };
    const after = derive([...events, later], first.marker);
    expect(after.rows).toEqual([]);
    expect(after.marker.events).toBe(events.length);
  });

  test('a device answer counts its time in the device histogram', () => {
    const start = Date.UTC(2026, 10, 22, 12);
    const events = log(start, [
      [0, { type: 'received', localOnly: false, online: true, chars: 300 }],
      [10, { type: 'routed', route: 'local', reasons: [] }],
      [20, { type: 'device.started', promptHash: 'h', examples: 3 }],
      [5_700, { type: 'device.field', key: 'category', value: 'damaged_item' }],
      [7_000, { type: 'device.done', latencyMs: 7_000, firstTextMs: 900, categoryMs: 5_700 }],
      [
        7_001,
        {
          type: 'answer',
          source: 'on_device',
          verified: true,
          route: 'local',
          answer: LABEL,
          urgencyState: 'as_answered',
        },
      ],
      [20_000, { type: 'finalized', reason: 'confirmed', label: LABEL }],
    ]);
    const [row] = derive(events, NEW_MARKER, []).rows as [DeltaRow];
    expect(nonZero(row)).toEqual({ reviewed: 1, latDev5: 1 });
  });

  test('a ticket reviewed without an answer counts as reviewed with no time', () => {
    const events = log(Date.UTC(2026, 10, 22, 12), [
      [0, { type: 'received', localOnly: true, online: false, chars: 300 }],
      [
        5,
        {
          type: 'answer',
          source: 'none',
          verified: false,
          route: 'local',
          answer: null,
          urgencyState: 'as_answered',
        },
      ],
      [9_000, { type: 'finalized', reason: 'corrected', label: LABEL }],
    ]);
    const [row] = derive(events, NEW_MARKER, []).rows as [DeltaRow];
    expect(nonZero(row)).toEqual({ reviewed: 1 });
  });

  test('a re-triaged ticket times the revision whose answer was shown', () => {
    const start = Date.UTC(2026, 10, 22, 12);
    const first = copiedCloudTicket(start, 9_000).filter((e) => e.type !== 'finalized');
    const n = first.length;
    const second = copiedCloudTicket(start + 60_000, 500).map((e) => ({ ...e, seq: e.seq + n }));
    const [row] = derive([...first, ...second]).rows as [DeltaRow];
    expect(nonZero(row)).toEqual({ reviewed: 1, latCloud0: 1 });
  });
});

describe('latency buckets (D-26)', () => {
  test('edges at 1, 2, 3, 4, 5, 6, 8 and 12 s make 9 buckets; each edge opens the next bucket', () => {
    expect(LATENCY_EDGES_MS).toEqual([1000, 2000, 3000, 4000, 5000, 6000, 8000, 12000]);
    expect(latencyBucket(0)).toBe(0);
    expect(latencyBucket(999)).toBe(0);
    expect(latencyBucket(1000)).toBe(1);
    expect(latencyBucket(5999)).toBe(5);
    expect(latencyBucket(6000)).toBe(6);
    expect(latencyBucket(7999)).toBe(6);
    expect(latencyBucket(8000)).toBe(7);
    expect(latencyBucket(11_999)).toBe(7);
    expect(latencyBucket(12_000)).toBe(8);
    expect(latencyBucket(600_000)).toBe(8);
  });

  test('a category at exactly an edge lands in the bucket above it', () => {
    const at999 = derive(copiedCloudTicket(Date.UTC(2026, 10, 22, 3), 999)).rows[0] as DeltaRow;
    const at1000 = derive(copiedCloudTicket(Date.UTC(2026, 10, 22, 3), 1_000)).rows[0] as DeltaRow;
    const at12000 = derive(copiedCloudTicket(Date.UTC(2026, 10, 22, 3), 12_000))
      .rows[0] as DeltaRow;
    expect(nonZero(at999)).toEqual({ reviewed: 1, latCloud0: 1 });
    expect(nonZero(at1000)).toEqual({ reviewed: 1, latCloud1: 1 });
    expect(nonZero(at12000)).toEqual({ reviewed: 1, latCloud8: 1 });
  });
});

describe('exactly once, however often it is derived (D-24)', () => {
  // The recorder runs after every commit: a derivation over each prefix of the log, each from the
  // marker the last one returned, sometimes twice in a row (two contexts), must add the ticket once.
  prop.prop([
    fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 11, 31) }),
    fc.array(fc.integer({ min: 1, max: 11 }), { minLength: 1, maxLength: 20 }),
    fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
  ])('every split of the log into commits counts one reviewed ticket', (start, cuts, twice) => {
    const events = copiedCloudTicket(start);
    let marker = NEW_MARKER;
    let reviewed = 0;
    const hours = new Set<string>();
    const prefixes = [...cuts.map((cut) => Math.min(cut, events.length)), events.length].sort(
      (a, b) => a - b,
    );
    for (const [i, end] of prefixes.entries()) {
      for (let k = 0; k < (twice[i] ? 2 : 1); k += 1) {
        const result = derive(events.slice(0, end), marker);
        for (const row of result.rows) {
          reviewed += row.hours.reviewed;
          hours.add(row.hourKey);
        }
        marker = result.marker;
      }
    }
    expect(reviewed).toBe(1);
    const review = events.find((e) => e.type === 'finalized') as TicketEvent;
    expect([...hours]).toEqual([hourKey(review.at)]);
  });
});
