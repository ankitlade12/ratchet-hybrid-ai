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
  formatCount,
  formatInterval,
  formatPercent,
  formatSeconds,
  formatUsdMicro,
  LAB_POLICY,
  outcomeRow,
  POLICY_LABELS,
  POLICY_NAMES,
  POLICY_ORDER,
  type PolicyName,
  planPair,
  plural,
  type Report,
  RUN_LABELS,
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

// ---- the shared formatter, the names and the outcome row (plan 05-01, D-10, D-15) ----

describe('the shared formatter', () => {
  it('prints a share with one decimal, and below ten it prints the count', () => {
    expect(formatPercent(160, 167)).toBe('95.8%');
    expect(formatPercent(4, 103)).toBe('3.9%');
    expect(formatPercent(30, 30)).toBe('100.0%');
    expect(formatPercent(4, 5)).toBe('4 of 5');
    expect(formatPercent(9, 9)).toBe('9 of 9');
  });

  it('never prints 100.0% below a full share nor 0.0% above zero', () => {
    expect(formatPercent(19_999, 20_000)).toBe('99.9%');
    expect(formatPercent(1, 5_000)).toBe('0.1%');
  });

  it('reads a zero as observed 0 in n, and an empty count as no percentage', () => {
    expect(formatPercent(0, 300)).toBe('observed 0 in 300');
    expect(formatPercent(0, 1_204)).toBe('observed 0 in 1,204');
    expect(formatPercent(0, 0)).toBe('observed 0 in 0');
  });

  it('prints an interval as the likely range, an end 0.0 or 100.0 only where the interval itself is', () => {
    expect(formatInterval(wilson(160, 167))).toBe('likely 91.6–98.0%');
    expect(formatInterval([0, 0.04])).toBe('likely 0.0–4.0%');
    expect(formatInterval([0.00004, 0.99996])).toBe('likely 0.1–99.9%');
    expect(formatInterval(wilson(30, 30))).toBe('likely 88.6–100.0%');
  });

  it('prints seconds from milliseconds to the digits asked for', () => {
    expect(formatSeconds(6993.8, 2)).toBe('6.99 s');
    expect(formatSeconds(8905.8, 2)).toBe('8.91 s');
    expect(formatSeconds(3400, 1)).toBe('3.4 s');
  });

  it('prints counts with thousands separators and a count with its word', () => {
    expect(formatCount(1_204)).toBe('1,204');
    expect(formatCount(300)).toBe('300');
    expect(plural(1, 'example', 'examples')).toBe('1 example');
    expect(plural(300, 'example', 'examples')).toBe('300 examples');
    expect(plural(1_204, 'ticket', 'tickets')).toBe('1,204 tickets');
    expect(plural(0, 'urgency check', 'urgency checks')).toBe('0 urgency checks');
  });

  it('prints micro-USD as the dashboard does, rounding to cents only here', () => {
    expect(formatUsdMicro(62_400)).toBe('$0.06');
    expect(formatUsdMicro(210_676)).toBe('$0.21');
    expect(formatUsdMicro(4_000)).toBe('less than $0.01');
    expect(formatUsdMicro(0)).toBe('$0');
    expect(formatUsdMicro(12_400_000)).toBe('$12.40');
  });
});

describe('the shared names', () => {
  it('lists the eight policies in the lab’s order, each with a plain name', () => {
    expect(POLICY_ORDER).toEqual([
      'ratchet',
      'always-cloud',
      'firebase-default',
      'cascade-no-learning',
      'bank-no-gates',
      'vote-only',
      'ratchet-no-shadow',
      'inattentive',
    ]);
    expect(POLICY_LABELS).toEqual({
      ratchet: 'Ratchet',
      'always-cloud': 'Always cloud',
      'firebase-default': 'Prefer on device',
      'cascade-no-learning': 'Tests, no examples',
      'bank-no-gates': 'Examples, no tests',
      'vote-only': 'Similar tickets only',
      'ratchet-no-shadow': 'Ratchet, no double-checks',
      inattentive: 'Ratchet, inattentive agent',
    });
    expect([...POLICY_ORDER].sort()).toEqual([...POLICY_NAMES].sort());
  });

  it('names the runs in plain words', () => {
    expect(RUN_LABELS).toEqual({
      stream: 'Arrival order',
      shuffled: 'Shuffled order',
      'stream-repeat': 'Second recording',
      frozen: 'On 30 held-out tickets',
    });
  });
});

describe('outcomeRow', () => {
  it('gives Ratchet on the stream its row against Always cloud: 229 calls made, 77 fewer than 306', async () => {
    const ratchet = (await replayed('ratchet', 'stream')).report;
    const baseline = (await replayed('always-cloud', 'stream')).report;
    const frozen = (await replayed('ratchet', 'frozen')).report;
    const row = outcomeRow(ratchet, { baseline, frozen });
    expect(row.local).toEqual({ count: 103, n: 300 });
    expect(row.groups.triage).toMatchObject({ agree: 160, n: 167 });
    expect(row.groups.urgency).toMatchObject({ agree: 116, n: 131 });
    expect(row.silentWrong).toMatchObject({ agree: 4, n: 103 });
    expect(row.calls).toMatchObject({ made: 229, baseline: 306, avoided: 77 });
    expect(row.calls.avoidedMicro).toBe(
      (baseline.cloud.costMicro ?? 0) - (ratchet.cloud.costMicro ?? 0),
    );
    expect(row.cue).toMatchObject({ unchecked: 0, checks: 11 });
    expect(row.cue.fired).toBe(ratchet.cue.fired);
    expect(row.categoryLatency.device.n).toBe(296);
    expect(row.latency).toEqual(ratchet.latency);
    expect(row.heldOut).toMatchObject({
      triage: { agree: 30, n: 30 },
      urgency: { agree: 28, n: 30 },
      local: { count: 20, n: 30 },
    });
  }, 60_000);

  it('puts each demotion at its 1-based ticket: Ratchet’s urgency marks at 24 and 298', async () => {
    const ratchet = (await replayed('ratchet', 'stream')).report;
    const baseline = (await replayed('always-cloud', 'stream')).report;
    expect(outcomeRow(ratchet, { baseline }).demotions).toEqual([
      { group: 'urgency', category: 'billing_charge', from: 24, to: null },
      { group: 'urgency', category: 'warranty_claim', from: 298, to: null },
    ]);
  }, 60_000);

  it('reads Prefer on device as no call made, 306 avoided and 22 downgrades left unchecked', async () => {
    const prefer = (await replayed('firebase-default', 'zeroshot')).report;
    const baseline = (await replayed('always-cloud', 'stream')).report;
    const row = outcomeRow(prefer, { baseline });
    expect(row.calls).toMatchObject({ made: 0, baseline: 306, avoided: 306 });
    expect(row.cue.unchecked).toBe(22);
    expect(row.silentWrong).toMatchObject({ agree: 28, n: 298 });
    expect(row.heldOut).toBeNull();
  }, 60_000);

  it('can give calls avoided below zero, honestly', async () => {
    const ratchet = (await replayed('ratchet', 'stream')).report;
    const baseline = (await replayed('always-cloud', 'stream')).report;
    const heavy = {
      ...ratchet,
      cloud: { ...ratchet.cloud, calls: { triage: 197, shadow: 150, cue: 20 } },
    };
    expect(outcomeRow(heavy, { baseline }).calls).toMatchObject({ made: 367, avoided: -61 });
  }, 60_000);

  it('compares a held-out pair with Always cloud on the same held-out tickets: 31 calls', async () => {
    const frozen = (await replayed('ratchet', 'frozen')).report;
    const baseline = (await replayed('always-cloud', 'frozen')).report;
    expect(outcomeRow(frozen, { baseline }).calls).toMatchObject({
      made: 12,
      baseline: 31,
      avoided: 19,
    });
  }, 60_000);
});
