import { fc, test as prop } from '@fast-check/vitest';
import { describe, expect, test } from 'vitest';
import type { TicketEvent, TicketEventBody } from '../../src/events.ts';
import { callCostMicro } from '../../src/metrics/cost.ts';
import {
  type CopyRecord,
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
import type { SendKind, SendLogEntry } from '../../src/ports.ts';
import type { TriageAnswer } from '../../src/prompts/taxonomy.ts';

const POLICY = { draftHeavyEditRatio: 0.3, cloudModelId: 'gemini-3.8-flash' };
const MODEL = POLICY.cloudModelId;
const LABEL: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
};

type Step = [offsetMs: number, body: TicketEventBody];

// A ticket's persisted log, numbered as the row numbers it.
function log(start: number, steps: Step[]): TicketEvent[] {
  return steps.map(([offset, body], seq) => ({
    v: 1,
    ticketId: 't-1',
    seq,
    at: start + offset,
    ...body,
  }));
}

function send(kind: SendKind, at: number): SendLogEntry {
  return { ticketId: 't-1', kind, at, promptHash: `${kind}-hash` };
}

// The ticket's whole record from one derivation over its log, ledger and Copy records.
function derive(
  events: TicketEvent[],
  sends: SendLogEntry[] = [],
  copies: CopyRecord[] = [],
  marker: DeltaMarker = NEW_MARKER,
  localOnlySince: number | null = null,
) {
  return deriveDeltas({ events, sends, copies, marker, policy: POLICY, localOnlySince });
}

function nonZero(row: DeltaRow): Record<string, number> {
  return Object.fromEntries(
    [...Object.entries(row.hours), ...Object.entries(row.hourDetail)].filter(([, n]) => n !== 0),
  );
}

// Every row's non-zero keys, by hour.
function byHour(rows: DeltaRow[]): Record<string, Record<string, number>> {
  return Object.fromEntries(rows.map((row) => [row.hourKey, nonZero(row)]));
}

const triageCost = (chars: number, at: number) =>
  callCostMicro({ kind: 'triage', chars, modelId: MODEL, at });
const draftCost = (at: number) => callCostMicro({ kind: 'draft', chars: 0, modelId: MODEL, at });

// A cloud-answered ticket whose draft the agent copied after the dwell (04-01's tracer ticket).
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

// Its ledger and its one Copy, as the runtime writes them.
function copiedCloudSends(start: number, categoryAfterMs = 1_700): SendLogEntry[] {
  return [send('triage', start + 6), send('draft', start + categoryAfterMs + 400)];
}
function copiedCloudCopies(start: number, categoryAfterMs = 1_700): CopyRecord[] {
  return [{ at: start + categoryAfterMs + 6_000, counted: true, editRatio: 0, tier: 'cloud' }];
}

function deriveCopied(start: number, marker: DeltaMarker = NEW_MARKER, categoryAfterMs = 1_700) {
  return derive(
    copiedCloudTicket(start, categoryAfterMs),
    copiedCloudSends(start, categoryAfterMs),
    copiedCloudCopies(start, categoryAfterMs),
    marker,
  );
}

describe('the whole record at the first finalization (D-22, D-23)', () => {
  test('a cloud answer corrected with an explicit urgency change', () => {
    const start = Date.UTC(2026, 10, 22, 9, 10);
    const corrected: TriageAnswer = { ...LABEL, urgency: 'high' };
    const events = log(start, [
      [0, { type: 'received', localOnly: false, online: true, chars: 1_121 }],
      [5, { type: 'routed', route: 'cloud', reasons: ['bank_too_small'] }],
      [6, { type: 'cloud.send', kind: 'triage', promptHash: 'p1' }],
      [1_700, { type: 'cloud.field', key: 'category', value: 'damaged_item' }],
      [2_000, { type: 'cloud.done', kind: 'triage', latencyMs: 2_000 }],
      [
        2_001,
        {
          type: 'answer',
          source: 'in_cloud',
          verified: true,
          route: 'cloud',
          answer: LABEL,
          urgencyState: 'as_answered',
        },
      ],
      [20_000, { type: 'finalized', reason: 'corrected', label: corrected }],
      [20_001, { type: 'urgency.state', state: 'agent_confirmed' }],
    ]);
    const { rows, marker } = derive(events, [send('triage', start + 6)]);
    // The agent saw medium and set high: medium is one level below high, so they disagree.
    expect(byHour(rows)).toEqual({
      '2026112209': {
        reviewed: 1,
        byCloud: 1,
        triAgCloud: 1,
        urgDisCloud: 1,
        finCorrected: 1,
        callTriage: 1,
        baseTriage: 1,
        costMicro: 893,
        baseCostMicro: 893,
        latCloud1: 1,
      },
    });
    expect(marker).toEqual({ events: 7, sends: 1, copies: 0 });
  });

  test('a verified local answer confirmed: the local share’s numerator, never sent', () => {
    const start = Date.UTC(2026, 10, 22, 12, 30);
    const events = log(start, [
      [0, { type: 'received', localOnly: false, online: true, chars: 700 }],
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
      [20_001, { type: 'urgency.state', state: 'agent_confirmed' }],
    ]);
    expect(byHour(derive(events).rows)).toEqual({
      '2026112212': {
        reviewed: 1,
        byNanoV: 1,
        triAgNanoV: 1,
        urgAgNanoV: 1,
        finConfirmed: 1,
        baseTriage: 1,
        baseCostMicro: triageCost(700, start + 20_000),
        neverSent: 1,
        latDev5: 1,
      },
    });
    expect(triageCost(700, start)).toBe(785);
  });

  test('an unverified device answer copied with its device draft: no urgency label, drafted on device', () => {
    const start = Date.UTC(2026, 10, 22, 15, 5);
    const answer: TriageAnswer = { ...LABEL, urgency: 'low' };
    const events = log(start, [
      [0, { type: 'received', localOnly: false, online: false, chars: 1_121 }],
      [10, { type: 'routed', route: 'deferred', reasons: ['offline'] }],
      [20, { type: 'device.started', promptHash: 'h', examples: 2 }],
      [6_500, { type: 'device.field', key: 'category', value: 'damaged_item' }],
      [7_000, { type: 'device.done', latencyMs: 7_000, firstTextMs: 800, categoryMs: 6_500 }],
      [
        7_001,
        {
          type: 'answer',
          source: 'on_device',
          verified: false,
          route: 'deferred',
          answer,
          urgencyState: 'high_check_pending',
        },
      ],
      [7_100, { type: 'draft.started', tier: 'device', reason: 'auto', promptHash: 'd' }],
      [12_000, { type: 'draft.done', tier: 'device', text: '', latencyMs: 4_900 }],
      // A Copy after the dwell finalizes with the label as shown: high while the check is pending.
      [18_001, { type: 'finalized', reason: 'copied', label: { ...answer, urgency: 'high' } }],
      [18_002, { type: 'urgency.state', state: 'high_unverified' }],
    ]);
    const copies: CopyRecord[] = [
      { at: start + 18_000, counted: true, editRatio: 0.2, tier: 'device' },
    ];
    const { rows, marker } = derive(events, [], copies);
    expect(byHour(rows)).toEqual({
      '2026112215': {
        reviewed: 1,
        byNanoU: 1,
        triAgNanoU: 1,
        baseTriage: 1,
        baseDraft: 1,
        baseCostMicro: triageCost(1_121, start) + draftCost(start),
        neverSent: 1,
        latDev6: 1,
        drShownDev: 1,
        drCopiedDev: 1,
        drLightDev: 1,
      },
    });
    expect(triageCost(1_121, start) + draftCost(start)).toBe(893 + 1_590);
    expect(marker).toEqual({ events: 9, sends: 0, copies: 1 });
  });

  test('a ticket Local only from the start counts as local only and never sent', () => {
    const start = Date.UTC(2026, 10, 22, 18, 40);
    const events = log(start, [
      [0, { type: 'received', localOnly: true, online: true, chars: 300 }],
      [10, { type: 'routed', route: 'local', reasons: ['local_only'] }],
      [4_200, { type: 'device.field', key: 'category', value: 'damaged_item' }],
      [
        5_000,
        {
          type: 'answer',
          source: 'on_device',
          verified: true,
          route: 'local',
          answer: LABEL,
          urgencyState: 'as_answered',
        },
      ],
      [9_000, { type: 'finalized', reason: 'confirmed', label: LABEL }],
      [9_001, { type: 'urgency.state', state: 'agent_confirmed' }],
    ]);
    expect(nonZero(derive(events).rows[0] as DeltaRow)).toMatchObject({
      reviewed: 1,
      localOnly: 1,
      neverSent: 1,
      byNanoV: 1,
    });
  });

  test('Local only turned on before the review counts too; the triage sent before it still counts as sent', () => {
    const start = Date.UTC(2026, 10, 22, 18, 10);
    const events = log(start, [
      [0, { type: 'received', localOnly: false, online: true, chars: 400 }],
      [5, { type: 'routed', route: 'cloud', reasons: ['bank_too_small'] }],
      [6, { type: 'cloud.send', kind: 'triage', promptHash: 'p1' }],
      [1_500, { type: 'cloud.field', key: 'category', value: 'damaged_item' }],
      [1_800, { type: 'cloud.done', kind: 'triage', latencyMs: 1_800 }],
      [
        1_801,
        {
          type: 'answer',
          source: 'in_cloud',
          verified: true,
          route: 'cloud',
          answer: LABEL,
          urgencyState: 'as_answered',
        },
      ],
      [9_000, { type: 'finalized', reason: 'confirmed', label: LABEL }],
      [9_001, { type: 'urgency.state', state: 'agent_confirmed' }],
    ]);
    const sends = [send('triage', start + 6)];
    const turnedOn = start + 3_000;
    expect(byHour(derive(events, sends, [], NEW_MARKER, turnedOn).rows)).toEqual({
      '2026112218': {
        reviewed: 1,
        localOnly: 1,
        byCloud: 1,
        triAgCloud: 1,
        urgAgCloud: 1,
        finConfirmed: 1,
        callTriage: 1,
        baseTriage: 1,
        costMicro: 708,
        baseCostMicro: 708,
        latCloud1: 1,
      },
    });
    // Turned on after the review, it doesn't make the review local only.
    const after = derive(events, sends, [], NEW_MARKER, start + 60_000).rows[0] as DeltaRow;
    expect(after.hours.localOnly).toBe(0);
  });

  test('every key is present and every value a non-negative integer, money in whole micro-USD', () => {
    const { rows } = deriveCopied(Date.UTC(2026, 10, 22, 9, 30));
    for (const row of rows) {
      expect(Object.keys(row.hours)).toEqual([...HOURS_KEYS]);
      expect(Object.keys(row.hourDetail)).toEqual([...HOUR_DETAIL_KEYS]);
      for (const n of [...Object.values(row.hours), ...Object.values(row.hourDetail)]) {
        expect(Number.isSafeInteger(n) && n >= 0).toBe(true);
      }
      expect(row.hourKey).toMatch(/^\d{10}$/);
    }
  });
});

describe('deriveDeltas, 04-01’s tracer ticket with the whole record', () => {
  test('a copied ticket counts once, as reviewed, in the UTC hour of its first finalization; its draft in its own hour', () => {
    const start = Date.UTC(2026, 10, 22, 9, 59, 55);
    const { rows, marker } = deriveCopied(start);
    // Received at 09:59:55 and the draft shown at 09:59:57.6; finalized at 10:00:02.7, so the
    // review's hour is 10 and the shown draft's is 09.
    expect(byHour(rows)).toEqual({
      '2026112209': { drShownCloud: 1 },
      '2026112210': {
        reviewed: 1,
        byCloud: 1,
        triAgCloud: 1,
        callTriage: 1,
        callDraft: 1,
        baseTriage: 1,
        baseDraft: 1,
        costMicro: triageCost(412, start) + draftCost(start),
        baseCostMicro: triageCost(412, start) + draftCost(start),
        latCloud1: 1,
        drCopiedCloud: 1,
        drLightCloud: 1,
      },
    });
    const events = copiedCloudTicket(start);
    expect(marker).toEqual({ events: events.length - 1, sends: 2, copies: 1 });
  });

  test('deriving again from the marker it returned adds nothing', () => {
    const start = Date.UTC(2026, 10, 22, 9);
    const first = deriveCopied(start);
    const again = deriveCopied(start, first.marker);
    expect(again.rows).toEqual([]);
    expect(again.marker).toEqual(first.marker);
  });

  test('an unreviewed ticket adds nothing and keeps its marker, so its review counts later', () => {
    const start = Date.UTC(2026, 10, 22, 9);
    const events = copiedCloudTicket(start).filter((e) => e.type !== 'finalized');
    expect(derive(events, copiedCloudSends(start), [])).toEqual({ marker: NEW_MARKER, rows: [] });
  });

  test('a later finalization after the review adds a revision, never a second reviewed ticket', () => {
    const start = Date.UTC(2026, 10, 22, 9);
    const events = copiedCloudTicket(start);
    const first = deriveCopied(start);
    const later: TicketEvent = {
      v: 1,
      ticketId: 't-1',
      seq: events.length,
      at: Date.UTC(2026, 10, 22, 11),
      type: 'finalized',
      reason: 'confirmed',
      label: LABEL,
    };
    const after = derive(
      [...events, later],
      copiedCloudSends(start),
      copiedCloudCopies(start),
      first.marker,
    );
    expect(byHour(after.rows)).toEqual({ '2026112211': { afterRevised: 1 } });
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
    const [row] = derive(events).rows as [DeltaRow];
    expect(row.hourDetail.latDev5).toBe(1);
    // A Confirm without its agent_confirmed state (another commit carries it) has no urgency yet.
    expect(row.hours.urgAgNanoV + row.hours.urgDisNanoV).toBe(0);
  });

  test('a ticket reviewed without an answer counts as reviewed with no answerer and no time', () => {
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
      [9_001, { type: 'urgency.state', state: 'agent_confirmed' }],
    ]);
    const [row] = derive(events).rows as [DeltaRow];
    expect(nonZero(row)).toEqual({
      reviewed: 1,
      localOnly: 1,
      finCorrected: 1,
      baseTriage: 1,
      baseCostMicro: triageCost(300, 0),
      neverSent: 1,
    });
  });

  test('a re-triaged ticket times and answers from the revision whose answer was shown', () => {
    const start = Date.UTC(2026, 10, 22, 12);
    const first = copiedCloudTicket(start, 9_000).filter((e) => e.type !== 'finalized');
    const n = first.length;
    const second = copiedCloudTicket(start + 60_000, 500).map((e) => ({ ...e, seq: e.seq + n }));
    const sends = [...copiedCloudSends(start, 9_000), ...copiedCloudSends(start + 60_000, 500)];
    const [row] = derive([...first, ...second], sends, copiedCloudCopies(start + 60_000, 500))
      .rows as [DeltaRow];
    expect(row.hourDetail.latCloud0).toBe(1);
    expect(row.hours.callTriage).toBe(2);
    expect(row.hours.callDraft).toBe(2);
    expect(row.hours.baseTriage).toBe(1);
    expect(row.hours.baseDraft).toBe(1);
  });
});

describe('after the review, each event once in its own counter (D-23)', () => {
  const start = Date.UTC(2026, 10, 22, 21, 0);

  test('a check that came back changed, a raise and a revision each count in their own hour', () => {
    const base = copiedCloudTicket(start);
    const n = base.length;
    const later: TicketEvent[] = [
      {
        v: 1,
        ticketId: 't-1',
        seq: n,
        at: start + 3_600_000,
        type: 'check.done',
        kind: 'cue',
        result: 'changed',
        answer: null,
        urgency: 'high',
      },
      {
        v: 1,
        ticketId: 't-1',
        seq: n + 1,
        at: start + 3_600_001,
        type: 'urgency.state',
        state: 'raised_after_check',
      },
      {
        v: 1,
        ticketId: 't-1',
        seq: n + 2,
        at: start + 2 * 3_600_000,
        type: 'finalized',
        reason: 'corrected',
        label: { ...LABEL, urgency: 'high' },
      },
      {
        v: 1,
        ticketId: 't-1',
        seq: n + 3,
        at: start + 2 * 3_600_000 + 1,
        type: 'urgency.state',
        state: 'agent_confirmed',
      },
    ];
    const first = deriveDeltas({
      events: base,
      sends: copiedCloudSends(start),
      copies: copiedCloudCopies(start),
      marker: NEW_MARKER,
      policy: POLICY,
    });
    const after = deriveDeltas({
      events: [...base, ...later],
      sends: copiedCloudSends(start),
      copies: copiedCloudCopies(start),
      marker: first.marker,
      policy: POLICY,
    });
    // The second finalization's agent_confirmed is the revision's own label, not the review's.
    expect(byHour(after.rows)).toEqual({
      '2026112222': { afterDiffered: 1, afterUrgRaised: 1 },
      '2026112223': { afterRevised: 1 },
    });
  });

  test('a send after the review counts as a call in its hour and as afterSent in the review’s hour', () => {
    const events = log(start, [
      [0, { type: 'received', localOnly: false, online: true, chars: 1_121 }],
      [10, { type: 'routed', route: 'local', reasons: [] }],
      [5_000, { type: 'device.field', key: 'category', value: 'damaged_item' }],
      [
        5_001,
        {
          type: 'answer',
          source: 'on_device',
          verified: true,
          route: 'local',
          answer: LABEL,
          urgencyState: 'as_answered',
        },
      ],
      [9_000, { type: 'finalized', reason: 'confirmed', label: LABEL }],
    ]);
    const shadow = send('shadow', start + 3 * 3_600_000);
    const { rows } = derive(events, [shadow]);
    expect(byHour(rows)).toMatchObject({
      '2026112221': { reviewed: 1, neverSent: 1, afterSent: 1 },
      '2026112300': {
        callShadow: 1,
        costMicro: callCostMicro({ kind: 'shadow', chars: 1_121, modelId: MODEL, at: shadow.at }),
      },
    });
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
    const at = (ms: number) => {
      const start = Date.UTC(2026, 10, 22, 3);
      const review = deriveCopied(start, NEW_MARKER, ms).rows.find(
        (row) => row.hours.reviewed === 1,
      ) as DeltaRow;
      return Object.entries(review.hourDetail).filter(
        ([key, n]) => key.startsWith('lat') && n !== 0,
      );
    };
    expect(at(999)).toEqual([['latCloud0', 1]]);
    expect(at(1_000)).toEqual([['latCloud1', 1]]);
    expect(at(12_000)).toEqual([['latCloud8', 1]]);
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
    const sends = copiedCloudSends(start);
    const copies = copiedCloudCopies(start);
    let marker = NEW_MARKER;
    let reviewed = 0;
    const hours = new Set<string>();
    const prefixes = [...cuts.map((cut) => Math.min(cut, events.length)), events.length].sort(
      (a, b) => a - b,
    );
    for (const [i, end] of prefixes.entries()) {
      const until = (events[end - 1] as TicketEvent).at;
      for (let k = 0; k < (twice[i] ? 2 : 1); k += 1) {
        const result = derive(
          events.slice(0, end),
          sends.filter((entry) => entry.at <= until),
          copies.filter((copy) => copy.at <= until),
          marker,
        );
        for (const row of result.rows) {
          reviewed += row.hours.reviewed;
          if (row.hours.reviewed > 0) hours.add(row.hourKey);
        }
        marker = result.marker;
      }
    }
    expect(reviewed).toBe(1);
    const review = events.find((e) => e.type === 'finalized') as TicketEvent;
    expect([...hours]).toEqual([hourKey(review.at)]);
  });
});
