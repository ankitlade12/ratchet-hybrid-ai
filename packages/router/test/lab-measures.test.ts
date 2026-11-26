// The two measures the README and the lab both print, and the recorded time to category (plan 05-01,
// D-15, 05-RESEARCH Q3 and Q5). The synthetic cases build their events by hand, so each expectation
// is computed here, independently of the measure; the recorded cases replay the committed recordings
// and pin the figures 05-RESEARCH measured.
import { describe, expect, it } from 'vitest';
import { DEFAULT_RECORDINGS, openRecordings } from '../scripts/replay.ts';
import {
  callCostMicro,
  categoryLatency,
  cloudCalls,
  cloudCostMicro,
  createChannelTurn,
  LAB_POLICY,
  type PolicyName,
  planPair,
  type Report,
  type RunName,
  replayPair,
  reportFor,
  type SendKind,
  silentWrong,
  type TicketEvent,
  type TriageAnswer,
  wilson,
} from '../src/index.ts';

const label = (
  category: TriageAnswer['category'],
  extra: Partial<TriageAnswer> = {},
): TriageAnswer => ({
  category,
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
  ...extra,
});

let seq = 0;
const base = (ticketId: string) => {
  seq += 1;
  return { v: 1 as const, ticketId, seq, at: seq };
};

const local = (
  ticketId: string,
  answer: TriageAnswer | null,
  source: 'on_device' | 'vote' = 'on_device',
): TicketEvent => ({
  ...base(ticketId),
  type: 'answer',
  source,
  verified: true,
  route: 'local',
  answer,
  urgencyState: 'as_answered',
});
const cloudAnswer = (ticketId: string, answer: TriageAnswer): TicketEvent => ({
  ...base(ticketId),
  type: 'answer',
  source: 'in_cloud',
  verified: true,
  route: 'cloud',
  answer,
  urgencyState: 'as_answered',
});
const received = (ticketId: string, chars = 1000): TicketEvent => ({
  ...base(ticketId),
  type: 'received',
  localOnly: false,
  online: true,
  chars,
});
const send = (ticketId: string, kind: SendKind): TicketEvent => ({
  ...base(ticketId),
  type: 'cloud.send',
  kind,
  promptHash: 'h',
});
const finalized = (
  ticketId: string,
  reason: 'copied' | 'confirmed' | 'corrected',
  answer: TriageAnswer,
): TicketEvent => ({
  ...base(ticketId),
  type: 'finalized',
  reason,
  label: answer,
});

const gold = (entries: [string, TriageAnswer][]) => new Map(entries);

describe('silentWrong', () => {
  const shipping = label('shipping_delay', { order_id: 'A100' });
  const refund = label('refund_request', { order_id: 'B200' });

  it('counts accepted local answers whose triage disagrees with gold, with n and an interval', () => {
    const events = [
      local('T1', shipping),
      local('T2', { ...shipping, category: 'refund_request' }),
      local('T3', refund),
      cloudAnswer('T4', refund),
    ];
    const measure = silentWrong(
      events,
      gold([
        ['T1', shipping],
        ['T2', shipping],
        ['T3', refund],
        ['T4', shipping],
      ]),
    );
    expect(measure).toMatchObject({ agree: 1, n: 3, basis: 'triage', copiedWrong: null });
    expect(measure.rate).toBeCloseTo(1 / 3, 12);
    expect(measure.ci).toEqual(wilson(1, 3));
  });

  it('reads no wrong answer as observed 0 in n, and no accepted answer as a rate of null', () => {
    const none = silentWrong([local('T1', shipping)], gold([['T1', shipping]]));
    expect(none).toMatchObject({ agree: 0, n: 1, rate: 0 });
    const empty = silentWrong([cloudAnswer('T1', shipping)], gold([['T1', shipping]]));
    expect(empty).toMatchObject({ agree: 0, n: 0, rate: null });
  });

  it('counts an accepted local answer that carries no answer as wrong', () => {
    const measure = silentWrong([local('T1', null)], gold([['T1', shipping]]));
    expect(measure).toMatchObject({ agree: 1, n: 1 });
  });

  it('judges each ticket by its last answer, a late cloud answer included', () => {
    const events = [
      local('T1', { ...shipping, category: 'refund_request' }),
      cloudAnswer('T1', shipping),
    ];
    expect(silentWrong(events, gold([['T1', shipping]]))).toMatchObject({ n: 0 });
  });

  it('counts an example vote’s empty fields wrong under the triage rule, and its category misses apart', () => {
    // The vote copies the category and leaves every field empty: right category, fields missing.
    const events = [
      local('T1', label('shipping_delay'), 'vote'),
      local('T2', label('refund_request'), 'vote'),
    ];
    const measure = silentWrong(
      events,
      gold([
        ['T1', shipping],
        ['T2', shipping],
      ]),
    );
    expect(measure).toMatchObject({ agree: 2, n: 2, categoryOnly: 1 });
  });

  it('counts the inattentive agent’s copied wrong answers apart, over its copies', () => {
    const events = [
      local('T1', shipping),
      finalized('T1', 'copied', shipping),
      local('T2', { ...shipping, category: 'refund_request' }),
      finalized('T2', 'copied', { ...shipping, category: 'refund_request' }),
      local('T3', shipping),
      finalized('T3', 'corrected', shipping),
    ];
    const measure = silentWrong(
      events,
      gold([
        ['T1', shipping],
        ['T2', shipping],
        ['T3', shipping],
      ]),
    );
    expect(measure.copiedWrong).toEqual({ wrong: 1, copies: 2 });
  });
});

describe('cloudCalls', () => {
  it('counts cloud sends by kind and never a draft', () => {
    const events = [
      send('T1', 'triage'),
      send('T1', 'shadow'),
      send('T2', 'triage'),
      send('T2', 'cue'),
      send('T2', 'draft'),
    ];
    expect(cloudCalls(events)).toEqual({ triage: 2, shadow: 1, cue: 1 });
    expect(cloudCalls([])).toEqual({ triage: 0, shadow: 0, cue: 0 });
  });
});

describe('cloudCostMicro', () => {
  const at = Date.parse('2026-11-21T22:30:07.416Z');
  const input = { modelId: LAB_POLICY.cloudModelId, pricedAt: at };

  it('sums whole micro-USD per call from the ticket’s length, at the date it is given', () => {
    const events = [
      received('T1', 800),
      send('T1', 'triage'),
      send('T1', 'cue'),
      received('T2', 2000),
      send('T2', 'shadow'),
    ];
    const expected =
      callCostMicro({ kind: 'triage', chars: 800, modelId: input.modelId, at }) +
      callCostMicro({ kind: 'cue', chars: 800, modelId: input.modelId, at }) +
      callCostMicro({ kind: 'shadow', chars: 2000, modelId: input.modelId, at });
    expect(Number.isInteger(expected)).toBe(true);
    expect(cloudCostMicro(events, input)).toBe(expected);
  });

  it('prices on the date given, so a later regeneration never moves it', () => {
    const events = [received('T1', 1000), send('T1', 'triage')];
    const dearer = cloudCostMicro(events, {
      ...input,
      pricedAt: Date.parse('2027-02-01T00:00:00Z'),
    });
    expect(dearer).toBeGreaterThan(cloudCostMicro(events, input));
  });

  it('leaves a draft out, like the calls count', () => {
    expect(cloudCostMicro([received('T1'), send('T1', 'draft')], input)).toBe(0);
  });
});

// ---- the committed recordings ----

async function replayed(policy: PolicyName, run: RunName) {
  const plan = planPair(await openRecordings(DEFAULT_RECORDINGS), policy, run, { kind: 'all' });
  const channel = createChannelTurn();
  try {
    const result = await replayPair(plan, { macrotask: channel.turn });
    return { plan, result, report: reportFor(plan, result) };
  } finally {
    channel.close();
  }
}

type Measured = Report & {
  silentWrong: ReturnType<typeof silentWrong>;
  cloud: {
    calls: ReturnType<typeof cloudCalls>;
    costMicro: number | null;
    pricedAt: string | null;
  };
};

describe('on the committed recordings', () => {
  it('reads Ratchet on the stream as 4 of 103 wrong, 229 calls made and a cost at the night’s price', async () => {
    const { report, result } = await replayed('ratchet', 'stream');
    const measured = report as Measured;
    expect(measured.silentWrong).toMatchObject({
      agree: 4,
      n: 103,
      categoryOnly: 1,
      basis: 'triage',
      copiedWrong: null,
    });
    const [lo, hi] = measured.silentWrong.ci;
    expect([(100 * lo).toFixed(1), (100 * hi).toFixed(1)]).toEqual(['1.5', '9.6']);
    expect(measured.cloud.calls).toEqual({ triage: 197, shadow: 21, cue: 11 });
    expect(measured.cloud.pricedAt).toBe('2026-11-21T22:30:07.416Z');
    expect(measured.cloud.costMicro).toBe(
      cloudCostMicro(result.events, {
        modelId: LAB_POLICY.cloudModelId,
        pricedAt: Date.parse('2026-11-21T22:30:07.416Z'),
      }),
    );
    expect(measured.cloud.costMicro).toBeGreaterThan(200_000);
  }, 60_000);

  it('reads Prefer on device on the zero-shot run as 28 of 298 wrong and no cloud call', async () => {
    const { report } = await replayed('firebase-default', 'zeroshot');
    const measured = report as Measured;
    expect(measured.silentWrong).toMatchObject({ agree: 28, n: 298, categoryOnly: 21 });
    expect(measured.cloud.calls).toEqual({ triage: 0, shadow: 0, cue: 0 });
    expect(measured.cloud.costMicro).toBe(0);
  }, 60_000);

  it('reads the vote’s empty fields as 205 of 216 wrong by the triage rule and 42 by category alone', async () => {
    const { report } = await replayed('vote-only', 'stream');
    expect((report as Measured).silentWrong).toMatchObject({
      agree: 205,
      n: 216,
      categoryOnly: 42,
    });
  }, 60_000);

  it('counts the inattentive agent’s copied wrong answers apart: 5 of 228', async () => {
    const { report } = await replayed('inattentive', 'inattentive');
    expect((report as Measured).silentWrong).toMatchObject({
      agree: 4,
      n: 102,
      copiedWrong: { wrong: 5, copies: 228 },
    });
  }, 60_000);

  it('reads Always cloud as no local answer, 306 calls on the stream and 31 on the held-out tickets', async () => {
    const stream = (await replayed('always-cloud', 'stream')).report as Measured;
    expect(stream.silentWrong).toMatchObject({ agree: 0, n: 0, rate: null });
    expect(stream.cloud.calls).toEqual({ triage: 306, shadow: 0, cue: 0 });
    const frozen = (await replayed('always-cloud', 'frozen')).report as Measured;
    expect(frozen.cloud.calls).toEqual({ triage: 31, shadow: 0, cue: 0 });
  }, 60_000);

  it('reads Ratchet on the held-out tickets as observed 0 in 20 wrong', async () => {
    const { report } = await replayed('ratchet', 'frozen');
    expect((report as Measured).silentWrong).toMatchObject({ agree: 0, n: 20 });
  }, 60_000);
});

describe('categoryLatency', () => {
  it('gives the recorded time to category per tier: the stream on the device, the cloud triage run', async () => {
    const { plan, report } = await replayed('ratchet', 'stream');
    const latency = categoryLatency(plan.records);
    // The recorded times carry sub-millisecond noise, like the report's own latencies; the lab prints
    // them to the hundredth of a second ("6.99 s"), so the whole milliseconds are what is pinned.
    const whole = (tier: 'device' | 'cloud') => ({
      n: latency[tier].n,
      p50: Math.round(latency[tier].p50 ?? Number.NaN),
      p90: Math.round(latency[tier].p90 ?? Number.NaN),
    });
    expect(whole('device')).toEqual({ n: 296, p50: 6994, p90: 8906 });
    expect(whole('cloud')).toEqual({ n: 330, p50: 1700, p90: 3684 });
    expect((report as Report & { categoryLatency: unknown }).categoryLatency).toEqual(latency);
  }, 60_000);

  it('counts only triage records without an error, and reads none as n 0 with null quantiles', () => {
    expect(categoryLatency({ device: new Map(), cloud: new Map() })).toEqual({
      device: { n: 0, p50: null, p90: null },
      cloud: { n: 0, p50: null, p90: null },
    });
  });
});
