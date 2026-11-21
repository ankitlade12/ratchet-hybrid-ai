// The replay report (plan 02-18, D-45, ROUTE-01): one TicketEvent stream becomes the learning-curve
// series, per-group agreement with n and a 95% Wilson interval, shadow and cue checks, demotions and
// latency by route. Every case below builds its events by hand, so each expectation is computed
// here, independently of the builder.
import { describe, expect, it } from 'vitest';
import { buildReport, formatRate, type ReportInputMeta, wilson } from '../scripts/report.ts';
import type {
  Category,
  Route,
  TicketEvent,
  TicketEventBody,
  TriageAnswer,
  Urgency,
  UrgencyState,
} from '../src/index.ts';

const META: ReportInputMeta = {
  policy: 'ratchet',
  run: 'stream',
  chrome: 'Google Chrome 157.0.8103.79',
  nano: '2025.8.8.1141',
  lockHash: 'a'.repeat(64),
  datasetHash: 'b'.repeat(64),
  seed: 20261116,
  shuffleSeed: null,
  passes: [{ run: 'stream', tickets: 0, fixedBank: false }],
};

const LABEL: TriageAnswer = {
  category: 'shipping_delay',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};

type Source = 'on_device' | 'in_cloud' | 'vote' | 'none';
type Step = TicketEventBody | [TicketEventBody, number];

// Each ticket's steps become its events: its ID, seq from 0, and its time. A step is 100 ms after
// the one before unless it carries its own offset from the ticket's start; tickets start 60 s apart.
function events(tickets: [string, Step[]][]): TicketEvent[] {
  return tickets.flatMap(([ticketId, steps], index) =>
    steps.map((step, seq) => {
      const [body, offset] = Array.isArray(step) ? step : [step, seq * 100];
      return { ...body, v: 1, ticketId, seq, at: index * 60_000 + offset } as TicketEvent;
    }),
  );
}

function received(localOnly = false): TicketEventBody {
  return { type: 'received', localOnly, online: true, chars: 120 };
}

function answer(
  source: Source,
  route: Route,
  verified: boolean,
  options: { urgency?: Urgency; state?: UrgencyState } = {},
): TicketEventBody {
  return {
    type: 'answer',
    source,
    verified,
    route,
    answer: source === 'none' ? null : { ...LABEL, urgency: options.urgency ?? 'low' },
    urgencyState: options.state ?? 'as_answered',
  };
}

function outcome(
  group: 'triage' | 'urgency',
  agree: boolean,
  demoted: Category[] = [],
  bound = 0.5,
  n = 10,
): TicketEventBody {
  return { type: 'trust.updated', group, bound, n, agree, versionKey: `${group}-v1`, demoted };
}

const finalized: TicketEventBody = { type: 'finalized', reason: 'confirmed', label: LABEL };
const local = (): Step[] => [received(), answer('on_device', 'local', true)];

// Every number anywhere in a value, so a NaN cannot hide behind JSON.stringify's null.
function numbers(value: unknown): number[] {
  if (typeof value === 'number') return [value];
  if (Array.isArray(value)) return value.flatMap(numbers);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(numbers);
  return [];
}

describe('wilson', () => {
  it('is [0, 1] with no observations', () => {
    expect(wilson(0, 0)).toEqual([0, 1]);
  });

  it('gives the standard 95% interval for 8 agreements in 10', () => {
    const [lo, hi] = wilson(8, 10);
    expect(lo).toBeCloseTo(0.49, 3);
    expect(hi).toBeCloseTo(0.943, 3);
  });

  it('reaches exactly 1 when all 10 agree and exactly 0 when none do', () => {
    expect(wilson(10, 10)[1]).toBe(1);
    expect(wilson(0, 10)[0]).toBe(0);
  });

  it('refuses counts that are not integers with 0 <= k <= n', () => {
    for (const [k, n] of [
      [3, 2],
      [-1, 4],
      [1.5, 4],
      [1, Number.NaN],
    ] as const)
      expect(() => wilson(k, n)).toThrow(RangeError);
  });
});

describe('formatRate', () => {
  it('phrases a zero count as observed 0 in n', () => {
    expect(formatRate(0, 37)).toBe('observed 0 in 37');
    expect(formatRate(0, 0)).toBe('observed 0 in 0');
  });

  it('prints the count, its n and the 95% Wilson interval with the share', () => {
    const text = formatRate(8, 10);
    expect(text).toContain('8/10');
    expect(text).toContain('80.0%');
    expect(text).toContain('95% CI 49.0% to 94.3%');
  });
});

describe('buildReport', () => {
  it('labels the report as replayed recorded outputs under the lane-idle lab convention', () => {
    const report = buildReport([], META, new Set());
    expect(report.meta).toMatchObject({ ...META, adapter: 'recorded' });
    expect(report.meta.labConvention).toMatch(/device lane is idle/);
  });

  it('rolls the local share over the last 50 tickets, counting verified local answers only', () => {
    // Local answers grow more common after ticket 60. The other kinds never count: a cloud answer,
    // an unverified on-device answer, and an on-device answer shown on the cloud route.
    const isLocal = Array.from({ length: 120 }, (_, i) => (i < 60 ? i % 7 === 0 : i % 4 !== 0));
    const others: Step[][] = [
      [received(), answer('in_cloud', 'cloud', true)],
      [received(), answer('on_device', 'local', false)],
      [received(), answer('on_device', 'cloud', true)],
    ];
    const tickets = isLocal.map((yes, i): [string, Step[]] => [
      `T${i}`,
      yes ? local() : (others[i % 3] as Step[]),
    ]);
    const report = buildReport(events(tickets), META, new Set());
    expect(report.series).toHaveLength(120);
    for (let i = 0; i < 120; i += 1) {
      const window = isLocal.slice(Math.max(0, i - 49), i + 1);
      expect(report.series[i]?.localShare50).toBeCloseTo(
        window.filter(Boolean).length / window.length,
        12,
      );
    }
    expect(report.series[0]).toMatchObject({
      index: 0,
      ticketId: 'T0',
      route: 'local',
      source: 'on_device',
      verified: true,
    });
    expect(report.series[1]).toMatchObject({ index: 1, source: 'on_device', verified: false });
  });

  it('counts an example-vote answer on the local route as local, since its text stayed on the device', () => {
    const report = buildReport(
      events([
        ['V1', [received(), answer('vote', 'local', true)]],
        ['V2', [received(), answer('in_cloud', 'cloud', true)]],
      ]),
      META,
      new Set(),
    );
    expect(report.series.map((point) => point.localShare50)).toEqual([1, 0.5]);
  });

  it('reads a deferred ticket by its last answer and reports no route for a ticket never answered', () => {
    const report = buildReport(
      events([
        ['D1', [received(), answer('none', 'deferred', false), answer('in_cloud', 'cloud', true)]],
        ['D2', [received()]],
      ]),
      META,
      new Set(),
    );
    expect(report.series[0]).toMatchObject({ route: 'cloud', source: 'in_cloud', verified: true });
    expect(report.series[1]).toMatchObject({ route: null, source: 'none', verified: false });
  });

  it('counts each group from its trust.updated events, with n and a Wilson interval', () => {
    const report = buildReport(
      events([
        ['A', [...local(), finalized, outcome('triage', true, [], 0.2, 1)]],
        ['B', [...local(), finalized, outcome('triage', false, [], 0.1, 2)]],
        ['C', [...local(), finalized, outcome('urgency', true)]],
        ['D', [...local(), finalized, outcome('triage', true, [], 0.3, 3)]],
      ]),
      META,
      new Set(),
    );
    expect(report.groups.triage).toEqual({ agree: 2, n: 3, rate: 2 / 3, ci: wilson(2, 3) });
    expect(report.groups.urgency).toEqual({ agree: 1, n: 1, rate: 1, ci: wilson(1, 1) });
    // The bound and n carry forward to a ticket without a triage outcome of its own.
    expect(report.series.map((point) => [point.triageBound, point.triageN])).toEqual([
      [0.2, 1],
      [0.1, 2],
      [0.1, 2],
      [0.3, 3],
    ]);
    expect(report.series[3]?.triageAgree50).toEqual({
      agree: 2,
      n: 3,
      rate: 2 / 3,
      ci: wilson(2, 3),
    });
  });

  it('reports no triage bound before the first outcome', () => {
    const report = buildReport(events([['A', local()]]), META, new Set());
    expect(report.series[0]).toMatchObject({
      triageBound: null,
      triageN: 0,
      triageAgree50: { agree: 0, n: 0, rate: null, ci: [0, 1] },
    });
  });

  it('lists each demotion when its category enters a demoted list and when it leaves it', () => {
    const report = buildReport(
      events([
        ['A', [...local(), outcome('triage', true)]],
        ['B', [...local(), outcome('triage', false, ['refund_request'])]],
        ['C', [...local(), outcome('triage', false, ['refund_request', 'damaged_item'])]],
        ['D', [...local(), outcome('urgency', false, ['login_issue'])]],
        ['E', [...local(), outcome('triage', true, ['damaged_item'])]],
      ]),
      META,
      new Set(),
    );
    expect(report.demotions).toEqual([
      { group: 'triage', category: 'refund_request', demotedAt: 1, recoveredAt: 4 },
      { group: 'triage', category: 'damaged_item', demotedAt: 2, recoveredAt: null },
      { group: 'urgency', category: 'login_issue', demotedAt: 3, recoveredAt: null },
    ]);
  });

  it('rates shadow checks as sampled over accepted local answers that are not local-only', () => {
    const queued: TicketEventBody = { type: 'check.queued', kind: 'shadow' };
    const done = (result: 'same' | 'changed'): TicketEventBody => ({
      type: 'check.done',
      kind: 'shadow',
      result,
      answer: LABEL,
      urgency: null,
    });
    const report = buildReport(
      events([
        ['A', [...local(), queued, done('same')]],
        ['B', local()],
        ['C', [received(true), answer('on_device', 'local', true)]],
        ['D', [received(), answer('in_cloud', 'cloud', true)]],
        ['E', [...local(), queued, done('changed')]],
        ['F', [received(), answer('on_device', 'local', false)]],
        ['G', [received(), answer('vote', 'local', true)]],
      ]),
      META,
      new Set(),
    );
    expect(report.shadow).toEqual({
      eligible: 3,
      sampled: 2,
      rate: 2 / 3,
      ci: wilson(2, 3),
      done: 2,
      changed: 1,
    });
  });

  it('finds no unchecked downgrade in a device-first stream that checks every cue', () => {
    const report = buildReport(
      events([
        [
          'C1',
          [
            received(),
            answer('on_device', 'local', true, { urgency: 'medium', state: 'high_check_pending' }),
            { type: 'check.queued', kind: 'cue' },
            { type: 'check.done', kind: 'cue', result: 'same', answer: null, urgency: 'medium' },
            { type: 'urgency.state', state: 'kept_after_check' },
          ],
        ],
        [
          'C2',
          [
            received(),
            answer('on_device', 'local', true, { urgency: 'low', state: 'high_check_pending' }),
            { type: 'check.queued', kind: 'cue' },
            { type: 'check.done', kind: 'cue', result: 'changed', answer: null, urgency: 'high' },
            { type: 'urgency.state', state: 'raised_after_check' },
          ],
        ],
        [
          'C3',
          [
            received(),
            answer('on_device', 'local', true, { urgency: 'low', state: 'high_unverified' }),
            { type: 'check.skipped', kind: 'cue', reason: 'offline' },
          ],
        ],
        ['N1', [received(), answer('on_device', 'local', true, { urgency: 'low' })]],
      ]),
      META,
      new Set(['C1', 'C2', 'C3']),
    );
    expect(report.cue).toEqual({
      fired: 3,
      queued: 2,
      unverified: 1,
      raised: 1,
      uncheckedDowngrades: 0,
    });
  });

  it("measures the baseline's unchecked downgrades on the display the agent decided on", () => {
    // F1 is the downgrade: the cue fired, the device said medium and nothing checked it. The agent's
    // later confirmation does not hide it. F2 was answered high, F3 came from the cloud and N1 has no
    // cue, so none of them counts.
    const report = buildReport(
      events([
        [
          'F1',
          [
            received(),
            answer('on_device', 'local', true, { urgency: 'medium' }),
            finalized,
            { type: 'urgency.state', state: 'agent_confirmed' },
          ],
        ],
        ['F2', [received(), answer('on_device', 'local', true, { urgency: 'high' })]],
        ['F3', [received(), answer('in_cloud', 'cloud', true, { urgency: 'low' })]],
        ['N1', [received(), answer('on_device', 'local', true, { urgency: 'low' })]],
      ]),
      { ...META, policy: 'firebase-default', run: 'zeroshot' },
      new Set(['F1', 'F2', 'F3']),
    );
    expect(report.cue).toEqual({
      fired: 3,
      queued: 0,
      unverified: 0,
      raised: 0,
      uncheckedDowngrades: 1,
    });
  });

  it('takes answer latency p50 and p90 by route with the ceil-rank quantile', () => {
    const localTimes = [700, 100, 900, 300, 500, 200, 1000, 400, 800, 600];
    const report = buildReport(
      events([
        ...localTimes.map((ms, i): [string, Step[]] => [
          `L${i}`,
          [
            [received(), 0],
            [answer('on_device', 'local', true), ms],
          ],
        ]),
        // The first answer a reader sees sets the latency: a deferred ticket's later cloud answer.
        [
          'K1',
          [
            [received(), 0],
            [answer('none', 'deferred', false), 50],
            [answer('in_cloud', 'cloud', true), 2500],
          ],
        ],
      ]),
      META,
      new Set(),
    );
    expect(report.latency).toEqual({
      local: { n: 10, p50: 500, p90: 900 },
      cloud: { n: 1, p50: 2500, p90: 2500 },
    });
  });

  it('counts recording misses apart from other error.bug events', () => {
    const bug = (name: string): TicketEventBody => ({
      type: 'error.bug',
      where: 'device.generate',
      error: { tier: 'device', name, message: `${name} happened` },
    });
    const report = buildReport(
      events([
        ['A', [received(), bug('RecordingMiss')]],
        ['B', [received(), bug('RecordingMiss'), bug('Bug')]],
      ]),
      META,
      new Set(),
    );
    expect([report.misses, report.bugs]).toEqual([2, 1]);
  });

  it('reports an empty replay as zeros with n 0 and Wilson [0, 1], and no NaN', () => {
    const report = buildReport([], META, new Set(['T1']));
    const empty = { agree: 0, n: 0, rate: null, ci: [0, 1] };
    expect(report.series).toEqual([]);
    expect(report.groups).toEqual({ triage: empty, urgency: empty });
    expect(report.shadow).toEqual({
      eligible: 0,
      sampled: 0,
      rate: null,
      ci: [0, 1],
      done: 0,
      changed: 0,
    });
    expect(report.cue).toEqual({
      fired: 0,
      queued: 0,
      unverified: 0,
      raised: 0,
      uncheckedDowngrades: 0,
    });
    expect(report.demotions).toEqual([]);
    expect(report.latency).toEqual({
      local: { n: 0, p50: null, p90: null },
      cloud: { n: 0, p50: null, p90: null },
    });
    expect([report.misses, report.bugs]).toEqual([0, 0]);
    expect(numbers(report).every(Number.isFinite)).toBe(true);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });
});
