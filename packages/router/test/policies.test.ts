import { expect, test, vi } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import { inattentiveAgent } from '../src/lab/agents.ts';
import { createLabRun, labRngs, mulberry32 } from '../src/lab/lab-root.ts';
import { ModelCallError, type RouterConfig, type TriageResult } from '../src/ports.ts';
import { POLICIES, POLICY_NAMES } from '../src/runtime/policies.ts';
import { createRealClock } from '../src/runtime/real-clock.ts';
import { label } from './check-rig.ts';
import { policyRig, versionKeys } from './policy-rig.ts';

const ungated: RouterConfig = {
  name: 'baseline',
  retrieval: false,
  gates: { trust: false, vote: false, validity: false },
  shadow: false,
  answerer: 'model',
  route: 'device-first',
};
test('cloud-only never calls the device', async () => {
  const r = policyRig({ ...ungated, route: 'cloud-only' });
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.requests.map((x) => x.tier)).toEqual(['cloud']);
});
test('prefer-device shows an ungated zero-shot answer and never queues a cue', async () => {
  const r = policyRig({ ...ungated, route: 'prefer-device' });
  expect((await r.triage({ text: 'Refund before wedding' })).source).toBe('on_device');
  expect(r.jobs.take()).toEqual([]);
  expect(r.requests[0]?.prompt).not.toContain('<example>');
});
test('prefer-device errors show no answer and never fall back to cloud', async () => {
  const r = policyRig(
    { ...ungated, route: 'prefer-device' },
    {
      generate: async () => {
        throw new ModelCallError({ tier: 'device', name: 'OperationError', message: 'failed' });
      },
    },
  );
  expect((await r.triage()).source).toBe('none');
  expect(r.requests.map((x) => x.tier)).toEqual(['device']);
});
test('prefer-device waits for its device call however long it takes, as the SDK has no on-device timeout', async () => {
  // Nano answered R104, R222, R287 and R291 of the zeroshot night in 28 to 33 s (T-02-36).
  const r = policyRig(POLICIES['firebase-default'].config, {
    async generate(request) {
      await r.clock.sleep(30000);
      return {
        text: JSON.stringify(label),
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 30000,
        firstTextMs: 30000,
        finishReason: 'STOP',
        usage: null,
      };
    },
  });
  expect(await r.triage()).toMatchObject({
    route: 'local',
    source: 'on_device',
    answer: label,
    answerAt: 30000,
  });
  expect(r.events.some((e) => e.type === 'device.unavailable')).toBe(false);
  expect(r.requests.map((x) => x.tier)).toEqual(['device']);
  // The completed sample counts like any other when the agent decides.
  await r.clock.runUntil(
    r.router.finalize(
      'T',
      { label, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false },
      r.sink,
    ),
  );
  expect(r.events.filter((e) => e.type === 'trust.updated').map((e) => e.group)).toEqual([
    'triage',
    'urgency',
  ]);
});
test('prefer-device calls cloud only when Nano is unavailable', async () => {
  const r = policyRig({ ...ungated, route: 'prefer-device' }, { availability: 'unavailable' });
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.requests.map((x) => x.tier)).toEqual(['cloud']);
});

test('unparseable device output escalates an ungated device-first policy', async () => {
  const r = policyRig(POLICIES['bank-no-gates'].config, {
    generate: async (request) => ({
      text: request.tier === 'device' ? '{broken' : JSON.stringify(label),
      source: request.tier === 'device' ? 'on_device' : 'in_cloud',
      latencyMs: 1,
      firstTextMs: 1,
      finishReason: 'STOP',
      usage: null,
    }),
  });
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.requests.map((request) => request.tier)).toEqual(['device', 'cloud']);
});

test('Firebase baseline retains schema bugs and never makes a device-error cloud fallback', async () => {
  const r = policyRig(POLICIES['firebase-default'].config, {
    generate: async () => {
      throw new ModelCallError({
        tier: 'device',
        name: 'NotSupportedError',
        message: 'not a supported json schema',
      });
    },
  });
  expect((await r.triage()).source).toBe('none');
  expect(r.requests.map((request) => request.tier)).toEqual(['device']);
  expect(r.events.some((event) => event.type === 'error.bug')).toBe(true);
});
test('prefer-device sends an over-cap prompt and treats input-too-large as unavailable', async () => {
  const r = policyRig(
    { ...ungated, route: 'prefer-device' },
    {
      generate: async () => {
        throw new ModelCallError({
          tier: 'device',
          name: 'QuotaExceededError',
          message: 'input is too large',
        });
      },
    },
  );
  expect((await r.triage({ text: 'Refund '.repeat(10000) })).source).toBe('none');
  expect(r.requests.map((x) => x.tier)).toEqual(['device']);
  expect(r.events.some((e) => e.type === 'error.bug')).toBe(false);
  expect(r.events.some((e) => e.type === 'device.unavailable')).toBe(true);
});
test('bank without gates stays local even with a small bank and low trust', async () => {
  const examples = [0, 1, 2].map((i) => ({
    ticketId: `E${i}`,
    inputText: 'Refund please',
    output: label,
    score: 3 - i,
  }));
  const r = policyRig({ ...ungated, retrieval: true }, { examples });
  expect((await r.triage()).route).toBe('local');
  expect(r.requests.map((x) => x.tier)).toEqual(['device']);
  expect(r.requests[0]?.prompt.match(/<example>/g)).toHaveLength(3);
});
test('vote answers without Nano and takes urgency and sentiment from the highest-scoring majority example', async () => {
  const examples = [
    {
      ticketId: 'E0',
      inputText: 'Refund please',
      output: {
        ...label,
        urgency: 'high' as const,
        sentiment: 'negative' as const,
        product: 'coat',
      },
      score: 4,
    },
    { ticketId: 'E1', inputText: 'Refund please', output: label, score: 3 },
    {
      ticketId: 'E2',
      inputText: 'Refund please',
      output: { ...label, category: 'shipping_delay' as const },
      score: 2,
    },
  ];
  const r = policyRig(
    { ...ungated, retrieval: true, answerer: 'vote' },
    { examples, availability: 'unavailable' },
  );
  expect(await r.triage()).toMatchObject({
    source: 'vote',
    route: 'local',
    answer: { ...label, urgency: 'high', sentiment: 'negative' },
  });
  expect(r.requests).toEqual([]);
});
test('vote without a majority escalates without a device call', async () => {
  const r = policyRig({ ...ungated, retrieval: true, answerer: 'vote' });
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.requests.map((x) => x.tier)).toEqual(['cloud']);
});

test('the eight presets are plain data with the exact approved dimensions', () => {
  expect(POLICY_NAMES).toEqual([
    'always-cloud',
    'firebase-default',
    'cascade-no-learning',
    'bank-no-gates',
    'vote-only',
    'ratchet-no-shadow',
    'ratchet',
    'inattentive',
  ]);
  expect(JSON.parse(JSON.stringify(POLICIES))).toEqual(POLICIES);
  const dimensions = POLICY_NAMES.map((name) => {
    const { config: c, agent } = POLICIES[name];
    expect(c.name).toBe(name);
    return [
      c.retrieval,
      c.gates.trust,
      c.gates.vote,
      c.gates.validity,
      c.shadow,
      c.answerer,
      c.route,
      agent,
    ];
  });
  expect(dimensions).toEqual([
    [false, false, false, false, false, 'model', 'cloud-only', 'attentive'],
    [false, false, false, false, false, 'model', 'prefer-device', 'attentive'],
    [false, true, false, true, true, 'model', 'device-first', 'attentive'],
    [true, false, false, false, false, 'model', 'device-first', 'attentive'],
    [true, false, false, false, false, 'vote', 'device-first', 'attentive'],
    [true, true, true, true, false, 'model', 'device-first', 'attentive'],
    [true, true, true, true, true, 'model', 'device-first', 'attentive'],
    [true, true, true, true, true, 'model', 'device-first', 'inattentive'],
  ]);
});

test('cascade is zero-shot, routes cold trust to cloud, and checks cues only for its local answer', async () => {
  for (const warm of [false, true]) {
    const r = policyRig(POLICIES['cascade-no-learning'].config, { warm });
    await r.prepare();
    const shown = await r.triage({ text: 'Refund before wedding' });
    expect(shown.source).toBe(warm ? 'on_device' : 'in_cloud');
    expect(
      r.requests.filter((x) => x.tier === 'device').every((x) => !x.prompt.includes('<example>')),
    ).toBe(true);
    expect(r.jobs.take().some((x) => x.kind === 'cue')).toBe(warm);
    if (!warm)
      expect(r.events).toContainEqual(
        expect.objectContaining({ type: 'routed', reasons: ['trust_low'] }),
      );
  }
});

test('Ratchet retains the bank minimum and trust threshold', async () => {
  const r = policyRig(POLICIES.ratchet.config);
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.events).toContainEqual(
    expect.objectContaining({
      type: 'gate',
      gate: 1,
      pass: false,
      reasons: ['bank_too_small', 'trust_low'],
    }),
  );
});

test('ratchet-no-shadow has no samples across 50 accepted answers while ratchet samples', async () => {
  for (const name of ['ratchet-no-shadow', 'ratchet'] as const) {
    const rng = mulberry32(42);
    const r = policyRig(POLICIES[name].config, { warm: true, draw: () => rng.next() });
    await r.prepare();
    for (let i = 0; i < 50; i++)
      expect((await r.triage({ ticketId: `T${i}` })).route).toBe('local');
    const count = r.jobs.take().filter((j) => j.kind === 'shadow').length;
    if (name === 'ratchet-no-shadow') expect(count).toBe(0);
    else expect(count).toBeGreaterThan(0);
  }
});

const shown: TriageResult = {
  ticketId: 'T',
  source: 'on_device',
  route: 'local',
  verified: true,
  answer: label,
  urgencyState: 'as_answered',
  answerAt: 0,
};
const ticket = { id: 'T', subject: 'Refund please', body: '', gold: label };
test('inattentive copies correct answers without a draw and corrects wrong answers strictly below 0.7', () => {
  const next = vi.fn(() => 0.9);
  expect(inattentiveAgent({ next }).decide(ticket, shown, [], 6000)).toMatchObject({
    label,
    reason: 'copied',
    at: 6000,
  });
  expect(next).not.toHaveBeenCalled();
  const wrong = { ...label, category: 'shipping_delay' as const };
  for (const [draw, reason] of [
    [0.69999, 'corrected'],
    [0.7, 'copied'],
  ] as const) {
    expect(
      inattentiveAgent({ next: () => draw }).decide(ticket, { ...shown, answer: wrong }, [], 6000),
    ).toMatchObject({ label: reason === 'corrected' ? label : wrong, reason });
  }
  expect(
    inattentiveAgent({ next }).decide(ticket, { ...shown, answer: null }, [], 6000),
  ).toMatchObject({ label, reason: 'corrected' });
});
test('inattentive adopts changed shadow and cue results before comparing with gold', () => {
  const next = vi.fn(() => 0.99);
  const reviews: TicketEvent[] = [
    {
      v: 1,
      ticketId: 'T',
      seq: 1,
      at: 1,
      type: 'check.done',
      kind: 'shadow',
      result: 'changed',
      answer: { ...label, urgency: 'low' },
      urgency: null,
    },
    {
      v: 1,
      ticketId: 'T',
      seq: 2,
      at: 2,
      type: 'check.done',
      kind: 'cue',
      result: 'changed',
      answer: null,
      urgency: 'high',
    },
  ];
  const gold = { ...label, urgency: 'high' as const };
  expect(
    inattentiveAgent({ next }).decide({ ...ticket, gold }, shown, reviews, 6000),
  ).toMatchObject({ label: gold, reason: 'copied' });
  expect(next).not.toHaveBeenCalled();
});
test('labRngs keeps the canonical router stream independent of the salted agent stream', () => {
  const { router, agent } = labRngs(42);
  const expectedRouter = mulberry32(42);
  const expectedAgent = mulberry32(42 ^ 0x9e3779b9);
  for (let i = 0; i < 50; i++) {
    expect(agent.next()).toBe(expectedAgent.next());
    if (i % 3 === 0) expect(router.next()).toBe(expectedRouter.next());
  }
});
test('policy-name lab runs are reproducible and use the independent inattentive draws', async () => {
  const tickets = Array.from({ length: 65 }, (_, i) => ({
    ...ticket,
    id: `L${i}`,
    gold: i < 30 ? label : { ...label, category: 'shipping_delay' as const },
  }));
  const run = () =>
    createLabRun({
      policy: 'inattentive',
      tickets,
      records: { device: new Map(), cloud: new Map() },
      seed: 42,
      versionKeys,
      makeAdapter: () => ({
        kind: 'recorded',
        availability: async () => 'available',
        generate: async (req) => ({
          text: JSON.stringify(label),
          source: req.tier === 'device' ? 'on_device' : 'in_cloud',
          latencyMs: 1,
          firstTextMs: 1,
          finishReason: 'STOP',
          usage: null,
        }),
      }),
    }).run();
  const events = await run();
  expect(await run()).toEqual(events);
  const draws = labRngs(42).agent;
  expect(events.filter((e) => e.type === 'finalized').map((e) => e.reason)).toEqual(
    tickets.map((_, i) => (i < 30 ? 'copied' : draws.next() < 0.7 ? 'corrected' : 'copied')),
  );
  const shadowDraws = labRngs(42).router;
  const accepted = events.filter(
    (e) => e.type === 'answer' && e.route === 'local' && e.source === 'on_device' && e.verified,
  );
  expect(accepted.length).toBeGreaterThan(0);
  const expectedShadows = accepted.filter(() => shadowDraws.next() < 0.2).map((e) => e.ticketId);
  expect(
    events.filter((e) => e.type === 'check.queued' && e.kind === 'shadow').map((e) => e.ticketId),
  ).toEqual(expectedShadows);
});
test('real clock sleeps at least the requested wall time and aborts promptly', async () => {
  const clock = createRealClock();
  const before = clock.now();
  await clock.sleep(20);
  expect(clock.now() - before).toBeGreaterThanOrEqual(20);
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const pending = clock.sleep(10000, controller.signal);
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  await expect(clock.sleep(10000, controller.signal)).rejects.toBe(reason);
});

test('real clock timestamps compare across page origins and reloads', () => {
  try {
    vi.stubGlobal('performance', { timeOrigin: 100000, now: () => 5000 });
    const beforeReload = createRealClock().now();
    vi.stubGlobal('performance', { timeOrigin: 104000, now: () => 1000 });
    expect(createRealClock().now()).toBe(beforeReload);
    vi.stubGlobal('performance', { timeOrigin: 106000, now: () => 1 });
    expect(createRealClock().now()).toBeGreaterThan(beforeReload);
  } finally {
    vi.unstubAllGlobals();
  }
});
