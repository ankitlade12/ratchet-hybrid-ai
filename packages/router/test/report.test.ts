// The replay report (plan 02-18, D-45, ROUTE-01): one TicketEvent stream becomes the learning-curve
// series, per-group agreement with n and a 95% Wilson interval, shadow and cue checks, demotions and
// latency by route. The builder's cases build their events by hand, so each expectation is computed
// here, independently of the builder. The chart and CLI cases replay the rig's synthetic recordings.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main, recordSetFor } from '../scripts/replay.ts';
import {
  buildReport,
  formatRate,
  goldAccuracy,
  LAB_CONVENTION,
  type Report,
  type ReportInputMeta,
  SDK_BASELINE_CONVENTION,
  wilson,
} from '../scripts/report.ts';
import { lineChart } from '../scripts/svg.ts';
import {
  AGENT_THINK_MS,
  type Category,
  POLICY_LABELS,
  POLICY_NAMES,
  type PolicyName,
  type Route,
  type TicketEvent,
  type TicketEventBody,
  TRIAGE_WATCHDOG_MS,
  type TriageAnswer,
  type Urgency,
  type UrgencyState,
} from '../src/index.ts';
import {
  RIG_CHROME,
  RIG_FROZEN,
  RIG_NANO,
  RIG_SEED,
  RIG_SHUFFLE_SEED,
  RIG_SHUFFLED,
  RIG_STREAM,
  writeRigRecordings,
} from './recordings-rig.ts';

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

describe('goldAccuracy', () => {
  it('scores what each ticket finally showed against gold with the agreement rules, counting a ticket with no answer', () => {
    const gold = (urgency: Urgency): TriageAnswer => ({ ...LABEL, urgency });
    const report = goldAccuracy(
      events([
        // Shown as gold.
        ['A', [received(), answer('in_cloud', 'cloud', true)]],
        // Another category; the urgency still matches.
        [
          'B',
          [
            received(),
            {
              type: 'answer',
              source: 'on_device',
              verified: true,
              route: 'local',
              answer: { ...LABEL, category: 'refund_request' },
              urgencyState: 'as_answered',
            },
          ],
        ],
        // Shown low, then a cue check raises it to the gold high.
        [
          'C',
          [
            received(),
            answer('on_device', 'local', true, { state: 'high_check_pending' }),
            { type: 'check.done', kind: 'cue', result: 'changed', answer: null, urgency: 'high' },
          ],
        ],
        // No answer at all.
        ['D', [received(), answer('none', 'deferred', false)]],
        // One level above gold still agrees (TRUST-01); a later answer replaces an earlier one.
        [
          'E',
          [
            received(),
            answer('none', 'cloud', false),
            answer('in_cloud', 'cloud', true, { urgency: 'medium' }),
          ],
        ],
      ]),
      new Map([
        ['A', gold('low')],
        ['B', gold('low')],
        ['C', gold('high')],
        ['D', gold('low')],
        ['E', gold('low')],
      ]),
    );
    expect(report.triage).toEqual({ agree: 3, n: 5, rate: 0.6, ci: wilson(3, 5) });
    expect(report.urgency).toEqual({ agree: 4, n: 5, rate: 0.8, ci: wilson(4, 5) });
    expect(report.basis).toMatch(/against gold/);
  });
});

// IN-21 (plan 05-01, D-14): the method note is public text, so it says what the replay does in plain
// words, built from the constants the replay itself runs on.
describe('the lab convention', () => {
  const INTERNAL = [
    /device lane/i,
    /virtual time/i,
    /fixed-bank/i,
    /watchdog/i,
    /shadow/i,
    /\bcue\b/i,
    /\bplan \d/i,
    /\bD-\d+/,
    /\b[A-Z]{2,}-\d+\b/,
    /always-cloud|firebase-default|cascade-no-learning|bank-no-gates|vote-only|ratchet-no-shadow/,
    /cloud\.send|device\.started|error\.bug/,
    /zeroshot|stream-repeat|PREFER_ON_DEVICE/,
  ];

  it('says what the replay does, in the words the lab prints', () => {
    expect(LAB_CONVENTION).toBe(
      'Recorded answers, played back with their recorded times, not live calls. ' +
        'Each ticket arrives once Nano has finished the one before, so no ticket waits behind another. ' +
        'A ticket’s cloud checks finish first; then a simulated agent reviews it 6 seconds later, ' +
        'giving the correct answer except in the inattentive-agent arm. ' +
        'The held-out tickets have no agent, so nothing is learned from them. ' +
        'Time to first answer runs from a ticket’s arrival to the first answer shown, ' +
        'under the route Ratchet’s router chose.',
    );
  });

  it('takes the agent’s delay from AGENT_THINK_MS', () => {
    expect(LAB_CONVENTION).toContain(`${AGENT_THINK_MS / 1000} seconds later`);
  });

  it('prints Prefer on device’s note with the SDK mode’s missing time limit, named by the shared label', () => {
    expect(SDK_BASELINE_CONVENTION).toBe(
      `For ${POLICY_LABELS['firebase-default']}, Nano has no time limit, because Firebase’s ` +
        'prefer-on-device mode sets none; every other policy here that asks Nano stops waiting after ' +
        `${TRIAGE_WATCHDOG_MS / 1000} seconds. A slow answer is waited for and counted at its full time.`,
    );
  });

  it.each([
    ['the convention', () => LAB_CONVENTION],
    ['Prefer on device’s note', () => SDK_BASELINE_CONVENTION],
  ])('holds no plan ID, internal term, policy ID or event name in %s', (_name, text) => {
    for (const term of INTERNAL) expect(text(), String(term)).not.toMatch(term);
  });
});

describe('buildReport', () => {
  it('labels the report as replayed recorded outputs under the lab’s plain-words convention', () => {
    const report = buildReport([], META, new Set());
    expect(report.meta).toMatchObject({ ...META, adapter: 'recorded' });
    expect(report.meta.labConvention).toBe(LAB_CONVENTION);
    expect(report.meta.labConvention).toMatch(/arrival to the first answer shown/);
  });

  it("adds the SDK baseline's missing time limit to the Prefer on device convention, and to no other", () => {
    const sdk = buildReport(
      [],
      { ...META, policy: 'firebase-default', run: 'zeroshot' },
      new Set(),
    );
    expect(sdk.meta.labConvention.startsWith(`${LAB_CONVENTION} `)).toBe(true);
    expect(sdk.meta.labConvention).toBe(`${LAB_CONVENTION} ${SDK_BASELINE_CONVENTION}`);
    for (const policy of POLICY_NAMES.filter((name) => name !== 'firebase-default'))
      expect(buildReport([], { ...META, policy }, new Set()).meta.labConvention).toBe(
        LAB_CONVENTION,
      );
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

describe('lineChart', () => {
  const series = [
    {
      name: 'local share',
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 0.5 },
        { x: 2, y: 1 },
      ],
    },
    {
      name: 'triage agreement',
      points: [
        { x: 1, y: 1, label: '1/1' },
        { x: 2, y: 0.5, label: '1/2' },
      ],
      band: [
        { x: 1, lo: 0.2, hi: 1 },
        { x: 2, lo: 0.1, hi: 0.9 },
      ],
    },
  ];
  const spec = {
    width: 640,
    height: 320,
    title: 'ratchet x stream',
    xLabel: 'ticket',
    yLabel: 'share',
  };

  it('draws one svg with a path per series, a polygon per band, axis labels and a legend', () => {
    const svg = lineChart({ ...spec, series });
    expect(svg.match(/<svg[\s>]/g)).toHaveLength(1);
    expect(svg.match(/<path /g)).toHaveLength(2);
    expect(svg.match(/<polygon /g)).toHaveLength(1);
    expect(svg).toContain('>ticket</text>');
    expect(svg).toContain('>share</text>');
    const legend = /<g class="legend"[^>]*>(.*?)<\/g>/s.exec(svg)?.[1] ?? '';
    for (const { name } of series) expect(legend).toContain(`>${name}</text>`);
    expect(svg).not.toContain('NaN');
  });

  it('stays free of NaN with no points and escapes the text it prints', () => {
    const svg = lineChart({
      ...spec,
      title: 'a <b> & "c"',
      series: [{ name: '<script>', points: [] }],
    });
    expect(svg.match(/<path /g)).toHaveLength(1);
    expect(svg).not.toContain('NaN');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('a &lt;b&gt; &amp; &quot;c&quot;');
  });
});

describe('recordSetFor', () => {
  const both = { device: ['stream', 'frozen'], cloud: 'cloud' };
  const zero = { device: ['zeroshot', 'frozen'], cloud: 'cloud' };
  const cloudOnly = { device: [], cloud: 'cloud' };
  const expected: Record<string, { device: string[]; cloud: string }> = {
    'always-cloud x stream': cloudOnly,
    'bank-no-gates x stream': { device: ['stream'], cloud: 'cloud' },
    'vote-only x stream': cloudOnly,
    'ratchet-no-shadow x stream': { device: ['stream'], cloud: 'cloud' },
    'ratchet x stream': { device: ['stream'], cloud: 'cloud' },
    'ratchet x shuffled': { device: ['shuffled'], cloud: 'cloud' },
    'ratchet x stream-repeat': { device: ['stream-repeat'], cloud: 'cloud' },
    'firebase-default x zeroshot': { device: ['zeroshot'], cloud: 'cloud' },
    'cascade-no-learning x zeroshot': { device: ['zeroshot'], cloud: 'cloud' },
    'inattentive x inattentive': { device: ['inattentive'], cloud: 'cloud' },
    'ratchet x frozen': both,
    'ratchet-no-shadow x frozen': both,
    'bank-no-gates x frozen': both,
    'vote-only x frozen': cloudOnly,
    'firebase-default x frozen': zero,
    'cascade-no-learning x frozen': zero,
    'always-cloud x frozen': cloudOnly,
  };

  it('returns the record set plan 02-16 proved for each of the 17 coverage pairs', () => {
    for (const [pair, set] of Object.entries(expected)) {
      const [policy, run] = pair.split(' x ') as [PolicyName, string];
      expect(recordSetFor(policy, run), pair).toEqual(set);
    }
  });

  it('refuses a pair whose record set is not defined', () => {
    expect(() => recordSetFor('inattentive', 'frozen')).toThrow(
      'no record set for inattentive x frozen',
    );
    expect(() => recordSetFor('ratchet', 'cloud')).toThrow('no record set for ratchet x cloud');
  });
});

describe('replay CLI', () => {
  let base = '';
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'ratchet-rig-'));
    await writeRigRecordings(base);
  }, 60_000);

  const scratch = (name: string) => mkdtempSync(join(tmpdir(), `ratchet-${name}-`));
  function copy(): string {
    const dir = scratch('rig-copy');
    cpSync(base, dir, { recursive: true });
    return dir;
  }
  function edit(path: string, change: (value: Record<string, unknown>) => void): void {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    change(value);
    writeFileSync(path, JSON.stringify(value));
  }
  function lines(path: string): string[] {
    return readFileSync(path, 'utf8').trimEnd().split('\n');
  }
  async function replay(args: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(args, {
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    });
    return { code, out, err, all: [...out, ...err].join('\n') };
  }
  const report = (dir: string, name: string) =>
    JSON.parse(readFileSync(join(dir, name), 'utf8')) as Report;
  const pair = (policy: string, run: string, recordings: string, out: string) => [
    '--policy',
    policy,
    '--run',
    run,
    '--recordings',
    recordings,
    '--out',
    out,
  ];

  it('writes the report and chart and names recorded outputs, the run, Chrome and Nano', async () => {
    const out = scratch('out');
    const result = await replay([...pair('ratchet', 'stream', base, out), '--limit', '3']);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out[0]).toContain('recorded outputs');
    expect(result.out[0]).toContain('device run stream');
    expect(result.out[0]).toContain(`Chrome ${RIG_CHROME}`);
    expect(result.out[0]).toContain(`Nano ${RIG_NANO}`);
    expect(result.out.some((line) => line.startsWith('triage agreement: '))).toBe(true);
    const json = report(out, 'ratchet-stream.json');
    expect(json.meta).toMatchObject({ policy: 'ratchet', run: 'stream', adapter: 'recorded' });
    expect(json.series.map((point) => point.ticketId)).toEqual(RIG_STREAM.slice(0, 3));
    const svg = readFileSync(join(out, 'ratchet-stream.svg'), 'utf8');
    expect(svg).toMatch(/^<svg /);
    expect(svg).not.toContain('NaN');
  }, 30_000);

  it('exits 1 and reports the miss when a requested record is missing, unless --allow-misses', async () => {
    const dir = copy();
    const path = join(dir, 'stream', 'records.jsonl');
    const kept = lines(path);
    const dropped = (JSON.parse(kept[2] ?? '{}') as { key: string }).key;
    writeFileSync(path, `${kept.filter((_, index) => index !== 2).join('\n')}\n`);
    const out = scratch('out');
    const failed = await replay(pair('ratchet', 'stream', dir, out));
    expect(failed.code).toBe(1);
    expect(failed.all).toContain('1 miss');
    expect(failed.all).toContain(dropped);
    const allowed = await replay([...pair('ratchet', 'stream', dir, out), '--allow-misses']);
    expect(allowed.code).toBe(0);
    expect(report(out, 'ratchet-stream.json').misses).toBe(1);
  }, 30_000);

  it('replays with the progress seed and refuses one that is missing or not an integer', async () => {
    const out = scratch('out');
    expect((await replay(pair('ratchet', 'stream', base, out))).code).toBe(0);
    expect(report(out, 'ratchet-stream.json').meta.seed).toBe(RIG_SEED);
    for (const seed of [undefined, String(RIG_SEED), 1.5]) {
      const dir = copy();
      edit(join(dir, 'stream', 'progress.json'), (progress) => {
        if (seed === undefined) delete progress.seed;
        else progress.seed = seed;
      });
      const result = await replay(pair('ratchet', 'stream', dir, out));
      expect(result.code).toBe(1);
      expect(result.err.join('\n')).toContain('progress stream: seed missing or not an integer');
    }
  }, 30_000);

  it("draws the inattentive agent from the progress seed, so another seed breaks the run's keys", async () => {
    const out = scratch('out');
    expect((await replay(pair('inattentive', 'inattentive', base, out))).code).toBe(0);
    const dir = copy();
    edit(join(dir, 'inattentive', 'progress.json'), (progress) => {
      progress.seed = RIG_SEED + 1;
    });
    const result = await replay(pair('inattentive', 'inattentive', dir, out));
    expect(result.code).toBe(1);
    expect(result.err.join('\n')).toMatch(
      /^replay: FAILED: (\d+ miss|.*device key order differs)/m,
    );
  }, 30_000);

  it("replays in the progress order and reports the shuffled run's seed without deriving it", async () => {
    const out = scratch('out');
    const result = await replay(pair('ratchet', 'shuffled', base, out));
    expect(result.all).not.toContain('FAILED');
    expect(result.code).toBe(0);
    const json = report(out, 'ratchet-shuffled.json');
    expect(json.series.map((point) => point.ticketId)).toEqual(RIG_SHUFFLED);
    expect(json.meta.shuffleSeed).toBe(RIG_SHUFFLE_SEED);
  }, 30_000);

  it('replays frozen as its stream-phase record set, then the frozen tickets on a fixed bank', async () => {
    const dir = copy();
    edit(join(dir, 'frozen', 'progress.json'), (progress) => {
      progress.seed = 7;
    });
    const out = scratch('out');
    for (const [policy, phase] of [
      ['ratchet', 'stream'],
      ['firebase-default', 'zeroshot'],
    ] as const) {
      const result = await replay(pair(policy, 'frozen', dir, out));
      expect(result.all).not.toContain('FAILED');
      expect(result.code).toBe(0);
      const json = report(out, `${policy}-frozen.json`);
      expect(json.meta.seed).toBe(7);
      expect(json.meta.passes).toEqual([
        { run: phase, tickets: RIG_STREAM.length, fixedBank: false },
        { run: 'frozen', tickets: RIG_FROZEN.length, fixedBank: true },
      ]);
      // The headline is the evaluated pass alone, and the stream phase is its own block (WR-09).
      expect(json.series.map((point) => point.ticketId)).toEqual(RIG_FROZEN);
      expect(json.streamPhase?.run).toBe(phase);
      expect(json.streamPhase?.series.map((point) => point.ticketId)).toEqual(RIG_STREAM);
      // A fixed bank finalizes nothing, so the frozen pass has no trust outcome; its agreement is
      // every frozen ticket's shown answer against gold.
      expect(json.groups.triage.n).toBe(0);
      expect(json.groups.urgency.n).toBe(0);
      expect(json.accuracy?.triage.n).toBe(RIG_FROZEN.length);
      expect(json.accuracy?.urgency.n).toBe(RIG_FROZEN.length);
      expect(result.out.some((line) => line.startsWith('frozen-set accuracy: '))).toBe(true);
      expect(result.out.some((line) => line.startsWith('stream phase: '))).toBe(true);
      const svg = readFileSync(join(out, `${policy}-frozen.svg`), 'utf8');
      expect(svg).not.toContain('NaN');
      expect(svg).toContain('frozen-set accuracy');
    }
  }, 30_000);

  it("fails a frozen replay on an error.bug in its stream phase, which the frozen headline doesn't cover", async () => {
    const dir = copy();
    const path = join(dir, 'stream', 'records.jsonl');
    const [first, ...rest] = lines(path);
    const record = JSON.parse(first ?? '{}') as Record<string, unknown>;
    record.error = {
      tier: 'device',
      name: 'NotSupportedError',
      message: 'not a supported json schema',
    };
    writeFileSync(path, `${[JSON.stringify(record), ...rest].join('\n')}\n`);
    const result = await replay(pair('ratchet', 'frozen', dir, scratch('out')));
    expect(result.code).toBe(1);
    expect(result.all).toContain('1 error.bug');
  }, 30_000);

  it("names the first index where a home pair's device key order differs from its file", async () => {
    const dir = copy();
    const path = join(dir, 'stream', 'records.jsonl');
    const [first, second, third, ...rest] = lines(path);
    writeFileSync(path, `${[first, third, second, ...rest].join('\n')}\n`);
    const result = await replay(pair('ratchet', 'stream', dir, scratch('out')));
    expect(result.code).toBe(1);
    expect(result.all).toContain('device key order differs from the stream records at index 1');
  }, 30_000);
});
