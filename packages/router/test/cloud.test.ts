import { expect, test } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import { createLabRun } from '../src/lab/lab-root.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from '../src/lab/memory-stores.ts';
import { createSyncJobQueue } from '../src/lab/sync-queue.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import {
  type CapturedError,
  type JobSpec,
  type ModelAdapter,
  ModelCallError,
  type TriageInput,
} from '../src/ports.ts';
import { SYSTEM_PROMPT_TRIAGE } from '../src/prompts/prompt.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import { createRouter } from '../src/runtime/router.ts';

const label: TriageAnswer = {
  category: 'refund_request',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
const input = (ticketId = 'A', extra: Partial<TriageInput> = {}): TriageInput => ({
  ticketId,
  text: 'Refund please',
  localOnly: false,
  online: true,
  ...extra,
});
function rig(
  options: {
    deviceMs?: number;
    // Per-ticket device latency; Infinity is a call that never settles.
    deviceMsFor?: Record<string, number>;
    cloudMs?: number;
    deviceText?: string;
    cloudText?: string;
    finishReason?: string;
    deviceError?: CapturedError;
    cloudError?: CapturedError;
    lateReject?: boolean;
    local?: boolean;
    deadline?: number;
    // Virtual milliseconds a digest of this text takes, as a real crypto.subtle digest may.
    hashMs?: (text: string) => number;
    // What LanguageModel.availability() rejects with, as the live adapter rethrows it.
    availabilityError?: CapturedError;
  } = {},
) {
  const clock = createVirtualClock();
  const events: TicketEvent[] = [];
  const jobs: JobSpec[] = [];
  const calls: { ticketId: string; tier: string; start: number; end?: number }[] = [];
  const signals: AbortSignal[] = [];
  const examples = createMemoryExampleStore();
  const tickets = createMemoryTicketStore();
  const adapter: ModelAdapter = {
    kind: 'recorded',
    availability: async () => {
      if (options.availabilityError) throw new ModelCallError(options.availabilityError);
      return 'available';
    },
    async generate(request, io) {
      const call = {
        ticketId: request.ticketId,
        tier: request.tier,
        start: clock.now(),
        end: undefined as number | undefined,
      };
      calls.push(call);
      if (request.tier === 'cloud') {
        expect(io.permit?.ticketId).toBe(request.ticketId);
        expect(await tickets.sends(request.ticketId)).toHaveLength(1);
        expect(events.some((e) => e.ticketId === request.ticketId && e.type === 'cloud.send')).toBe(
          true,
        );
        if (io.signal) signals.push(io.signal);
      }
      const ms =
        request.tier === 'device'
          ? (options.deviceMsFor?.[request.ticketId] ?? options.deviceMs ?? 100)
          : (options.cloudMs ?? 50);
      const text =
        request.tier === 'device'
          ? (options.deviceText ?? JSON.stringify(label))
          : (options.cloudText ?? JSON.stringify(label));
      if (!Number.isFinite(ms)) await new Promise<never>(() => {});
      // Deliberately ignores abort: late chunks and late rejections must still be harmless.
      await clock.sleep(ms);
      io.onText?.(text, ms);
      call.end = clock.now();
      const error = request.tier === 'device' ? options.deviceError : options.cloudError;
      if (error) throw new ModelCallError(error);
      if (request.tier === 'cloud' && options.lateReject) throw new Error('late network error');
      return {
        text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: ms,
        firstTextMs: ms,
        finishReason: request.tier === 'cloud' ? (options.finishReason ?? 'STOP') : 'STOP',
        usage: null,
      };
    },
  };
  const deps = {
    adapter,
    examples,
    tickets,
    trust: createMemoryTrustStore({ window: 100 }),
    retriever: examples.retriever(),
    jobs: {
      enqueue: async (job: JobSpec) => {
        jobs.push(job);
      },
    },
    clock,
    hash: async (text: string) => {
      const ms = options.hashMs?.(text) ?? 0;
      if (ms > 0) await clock.sleep(ms);
      return 'a'.repeat(64);
    },
    rng: { next: () => 1 },
    versionKeys: { triage: 'v', urgency: 'v', draft: 'v' },
    config: {
      name: 'timing',
      retrieval: false,
      gates: { trust: !options.local, vote: false, validity: true },
      shadow: false,
      answerer: 'model',
      // Exercise device-first timing; the trust dimension selects the initial route.
      route: 'device-first',
    } as const,
    policy: {
      snapshot: () => ({
        tau: 0.9,
        window: 100,
        shadowRate: 0,
        bankMinSize: 0,
        cloudDeadlineMs: options.deadline ?? 8000,
        draftHeavyEditRatio: 0.3,
        cloudModelId: 'cloud',
        thinkingLevel: 'LOW',
        promptVersion: 'v',
        killSwitch: false,
      }),
    },
  };
  const router = createRouter(deps);
  const sink = (e: TicketEvent) => {
    events.push(e);
  };
  const triage = (value = input()) => router.triage(value, sink);
  return { clock, router, triage, events, jobs, calls, signals, sink };
}

test.each([19999, 20000])('device boundary at %s ms', async (deviceMs) => {
  const r = rig({ deviceMs, local: true });
  await r.clock.runUntil(r.triage());
  expect(r.events.some((e) => e.type === 'device.done')).toBe(deviceMs < 20000);
  expect(r.events.filter((e) => e.type === 'device.unavailable')).toEqual(
    deviceMs < 20000
      ? []
      : [expect.objectContaining({ at: 20000, detail: 'watchdog', reason: 'nano_unavailable' })],
  );
});

test('watchdog abandons output but keeps the zombie lane until true settlement', async () => {
  const r = rig({ deviceMs: 25000, local: true });
  await r.clock.runUntil(r.triage());
  expect(r.clock.now()).toBe(20050);
  await r.clock.runUntil(r.clock.sleep(22000 - r.clock.now()));
  await r.clock.runUntil(r.triage(input('B')));
  expect(r.calls.filter((c) => c.ticketId === 'B').map((c) => c.tier)).toEqual(['cloud']);
  expect(r.events).toContainEqual(
    expect.objectContaining({
      ticketId: 'B',
      type: 'gate',
      gate: 1,
      pass: false,
      reasons: ['nano_unavailable'],
    }),
  );
  expect(r.events).toContainEqual(
    expect.objectContaining({ ticketId: 'B', type: 'device.unavailable', detail: 'zombie' }),
  );
  await r.clock.runUntil(r.clock.sleep(25000 - r.clock.now()));
  expect(
    r.events.some(
      (e) => e.ticketId === 'A' && (e.type === 'device.field' || e.type === 'device.done'),
    ),
  ).toBe(false);
  await r.clock.runUntil(r.triage(input('C')));
  expect(r.calls.find((c) => c.ticketId === 'C' && c.tier === 'device')?.start).toBe(25000);
  await r.router.finalize(
    'A',
    { label, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false },
    r.sink,
  );
  expect(r.events.some((e) => e.ticketId === 'A' && e.type === 'trust.updated')).toBe(false);
});

test.each([25000, Number.POSITIVE_INFINITY])(
  'a ticket queued behind a call that turns zombie escalates at the watchdog, not at that call settling (at %s ms)',
  async (settle) => {
    const r = rig({ local: true, deviceMsFor: { A: settle } });
    await r.clock.runUntil(Promise.all([r.triage(), r.triage(input('B'))]));
    const of = (id: string) => r.events.filter((e) => e.ticketId === id);
    expect(of('A')).toContainEqual(
      expect.objectContaining({ type: 'device.unavailable', detail: 'watchdog', at: 20000 }),
    );
    // B waited behind A's live call, which never counted against B (D-41). Once A is abandoned,
    // A's settle has no bound, so the zombie refuses B and B leaves the lane for the cloud.
    expect(of('B')).toContainEqual(
      expect.objectContaining({
        type: 'device.unavailable',
        reason: 'nano_unavailable',
        detail: 'zombie',
        at: 20000,
      }),
    );
    expect(of('B')).toContainEqual(
      expect.objectContaining({
        type: 'routed',
        route: 'cloud',
        reasons: ['nano_unavailable'],
        at: 20000,
      }),
    );
    expect(r.calls.filter((c) => c.ticketId === 'B').map((c) => [c.tier, c.start])).toEqual([
      ['cloud', 20000],
    ]);
    expect(of('B').filter((e) => e.type === 'answer')).toEqual([
      expect.objectContaining({ source: 'in_cloud', route: 'cloud', verified: true, at: 20050 }),
    ]);
  },
);

test('a zombie that appears between Gate 1 and the device run still sends a local ticket to the cloud', async () => {
  // B passes Gate 1 at 19,999 ms, while A's call is still live. Its next digest takes 1 ms, so B
  // reaches its device run after A's watchdog has made A a zombie.
  let slow = false;
  const r = rig({
    local: true,
    deviceMsFor: { A: 25000 },
    hashMs: (text) => (slow && text === SYSTEM_PROMPT_TRIAGE ? 1 : 0),
  });
  const b = r.clock.sleep(19999).then(() => {
    slow = true;
    return r.triage(input('B'));
  });
  await r.clock.runUntil(Promise.all([r.triage(), b]));
  const of = (id: string) => r.events.filter((e) => e.ticketId === id);
  expect(of('B')).toContainEqual(
    expect.objectContaining({ type: 'gate', gate: 1, pass: true, at: 19999 }),
  );
  expect(of('B')).toContainEqual(
    expect.objectContaining({ type: 'routed', route: 'local', at: 19999 }),
  );
  expect(of('B')).toContainEqual(
    expect.objectContaining({ type: 'device.unavailable', detail: 'zombie', at: 20001 }),
  );
  expect(of('B')).toContainEqual(
    expect.objectContaining({ type: 'routed', route: 'cloud', reasons: ['nano_unavailable'] }),
  );
  expect(r.calls.filter((c) => c.ticketId === 'B').map((c) => c.tier)).toEqual(['cloud']);
  expect(of('B').filter((e) => e.type === 'answer')).toEqual([
    expect.objectContaining({ source: 'in_cloud', route: 'cloud', verified: true }),
  ]);
});

test('queued device calls start on acquisition and category latency excludes queue time', async () => {
  const r = rig({ deviceMs: 15000, local: true });
  await r.clock.runUntil(Promise.all([r.triage(), r.triage(input('B'))]));
  expect(r.calls.map((c) => [c.start, c.end])).toEqual([
    [0, 15000],
    [15000, 30000],
  ]);
  expect(r.events.filter((e) => e.type === 'device.started').map((e) => e.at)).toEqual([0, 15000]);
  expect(r.events.filter((e) => e.type === 'device.done')).toEqual([
    expect.objectContaining({ latencyMs: 15000, categoryMs: 15000 }),
    expect.objectContaining({ latencyMs: 15000, categoryMs: 15000 }),
  ]);
});

test.each([7999, 8000, 9000])('cloud deadline boundary at %s ms', async (cloudMs) => {
  const r = rig({ cloudMs });
  const shown = await r.clock.runUntil(r.triage());
  expect(shown).toMatchObject(
    cloudMs < 8000
      ? { source: 'in_cloud', verified: true }
      : { source: 'on_device', verified: false },
  );
  expect(r.events.filter((e) => e.type === 'cloud.timeout')).toHaveLength(cloudMs < 8000 ? 0 : 1);
  await r.clock.runUntil(r.clock.sleep(10000 - r.clock.now()));
  expect(r.events.filter((e) => e.type === 'cloud.done')).toHaveLength(cloudMs < 8000 ? 1 : 0);
  if (cloudMs >= 8000) {
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'cloud.timeout', at: 8000, deadlineMs: 8000 }),
    );
    expect(r.signals[0]?.aborted).toBe(true);
    expect(r.events.some((e) => e.type === 'cloud.field')).toBe(false);
  } else {
    expect(r.signals[0]?.aborted).toBe(false);
  }
});

test.each(['', JSON.stringify({ ...label, order_id: 'invented' })])(
  'timeout without valid device answer defers and queues once (%s)',
  async (deviceText) => {
    const r = rig({ deviceText, cloudMs: 9000, lateReject: true });
    expect(await r.clock.runUntil(r.triage())).toMatchObject({
      route: 'deferred',
      source: 'none',
      answer: null,
    });
    expect(r.jobs).toEqual([
      { id: 'A:cloud_triage', ticketId: 'A', kind: 'cloud_triage', notBefore: 8000 },
    ]);
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'routed', route: 'deferred', reasons: ['cloud_timeout'] }),
    );
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'check.queued', kind: 'cloud_triage' }),
    );
    const count = r.events.length;
    await r.clock.runUntil(r.clock.sleep(2000));
    expect(r.events).toHaveLength(count);
  },
);

test.each([{ cloudText: '' }, { cloudText: '{broken' }, { finishReason: 'MAX_TOKENS' }])(
  'invalid cloud output is unavailable: %j',
  async (options) => {
    const r = rig(options);
    expect(await r.clock.runUntil(r.triage())).toMatchObject({
      source: 'on_device',
      verified: false,
    });
    expect(r.events.filter((e) => e.type === 'cloud.unavailable')).toHaveLength(1);
    expect(r.events.some((e) => e.type === 'cloud.done')).toBe(false);
  },
);

test.each([
  { tier: 'device', name: 'UnknownError', message: 'An unknown error occurred: kErrorUnknown' },
  { tier: 'device', name: 'QuotaExceededError', message: 'The input is too large.' },
] as const)('device error %s never teaches or queues a device retry', async (deviceError) => {
  const r = rig({ deviceError, local: true });
  await r.clock.runUntil(r.triage());
  expect(r.calls.map((c) => c.tier)).toEqual(['device', 'cloud']);
  expect(
    r.events.some(
      (e) =>
        e.type === (deviceError.name === 'QuotaExceededError' ? 'error.bug' : 'device.unavailable'),
    ),
  ).toBe(true);
  await r.router.finalize(
    'A',
    { label, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false },
    r.sink,
  );
  expect(r.events.some((e) => e.type === 'trust.updated')).toBe(false);
  expect(r.jobs.some((j) => j.kind === 'device_sample')).toBe(false);
});

test.each([
  { tier: 'device', name: 'NotAllowedError', message: 'not allowed in this embedding context' },
  { tier: 'device', name: 'InvalidStateError', message: 'the document is not fully active' },
] as const)(
  'a rejected Nano availability probe reads as unavailable, so the ticket still gets its cloud answer (%o)',
  async (availabilityError) => {
    const r = rig({ local: true, availabilityError });
    expect(await r.clock.runUntil(r.triage())).toMatchObject({
      route: 'cloud',
      source: 'in_cloud',
      verified: true,
    });
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'gate', gate: 1, pass: false, reasons: ['nano_missing'] }),
    );
    // The answer says why the device was skipped, with the probe's own error.
    expect(r.events).toContainEqual(
      expect.objectContaining({
        type: 'device.unavailable',
        reason: 'nano_missing',
        detail: 'missing',
        error: availabilityError,
      }),
    );
    expect(r.calls.map((c) => c.tier)).toEqual(['cloud']);
  },
);

test('a superseded revision shows no late answer and queues no check', async () => {
  // Trust is cold, so revision 1 goes to the cloud, which takes 7 s. At 200 ms the agent marks the
  // ticket local-only, and revision 2 answers on the device at 300 ms.
  const r = rig({ cloudMs: 7000 });
  const text = 'Refund please, before my wedding';
  const first = r.triage(input('T', { text }));
  const second = r.clock.sleep(200).then(() => r.triage(input('T', { text, localOnly: true })));
  const [old, current] = await r.clock.runUntil(Promise.all([first, second]));
  expect(r.events.filter((e) => e.type === 'answer')).toEqual([
    expect.objectContaining({
      route: 'local',
      source: 'on_device',
      urgencyState: 'high_unverified',
      at: 300,
    }),
  ]);
  expect(current).toMatchObject({ route: 'local', source: 'on_device' });
  // Revision 1's cloud call returned at 7 s into a ticket it no longer owns: nothing follows.
  expect(old).toMatchObject({ source: 'none', answer: null, answerAt: null });
  expect(r.events.filter((e) => e.at > 300)).toEqual([]);
  expect(r.events.some((e) => e.type === 'check.queued')).toBe(false);
  expect(r.jobs).toEqual([]);
});

test("a superseded revision's device call in flight emits nothing into the current revision's stream", async () => {
  // Revision 1's device sample holds the lane until 5 s; revision 2 waits for it, then runs.
  const r = rig({ cloudMs: 7000, deviceMs: 5000 });
  const first = r.triage(input('T'));
  const second = r.clock.sleep(200).then(() => r.triage(input('T', { localOnly: true })));
  await r.clock.runUntil(Promise.all([first, second]));
  expect(r.calls.filter((c) => c.tier === 'device').map((c) => [c.start, c.end])).toEqual([
    [0, 5000],
    [5000, 10000],
  ]);
  const current = r.events.slice(r.events.findLastIndex((e) => e.type === 'received'));
  expect(current.filter((e) => e.type === 'device.done').map((e) => e.at)).toEqual([10000]);
  expect(current.filter((e) => e.type === 'gate').map((e) => [e.gate, e.at])).toEqual([
    [1, 200],
    [2, 10000],
    [3, 10000],
  ]);
  expect(current.filter((e) => e.type === 'answer')).toEqual([
    expect.objectContaining({ route: 'local', source: 'on_device', at: 10000 }),
  ]);
});

test('privacy overrides prevent all cloud calls and deferral sends', async () => {
  for (const extra of [{ localOnly: true }, { online: false }]) {
    const r = rig({ deviceMs: 20000 });
    await r.clock.runUntil(r.triage(input('A', extra)));
    expect(r.calls.map((c) => c.tier)).toEqual(['device']);
    expect(r.jobs).toEqual([]);
  }
});

test.each([429, 401, 403, 402])(
  'cloud status %s holds back subsequent calls, with no 402 retry',
  async (status) => {
    const r = rig({
      deviceText: '',
      cloudError: {
        tier: 'cloud',
        name: 'FirebaseError',
        code: 'fetch-error',
        status,
        message: 'synthetic',
      },
    });
    await r.clock.runUntil(r.triage());
    await r.clock.runUntil(r.triage(input('B')));
    expect(r.calls.filter((c) => c.tier === 'cloud')).toHaveLength(1);
    expect(r.jobs).toHaveLength(status === 402 ? 0 : 2);
    const resume = status === 429 ? 30050 : 300050;
    await r.clock.runUntil(r.clock.sleep(resume - r.clock.now()));
    await r.clock.runUntil(r.triage(input('C')));
    expect(r.calls.filter((c) => c.tier === 'cloud')).toHaveLength(status === 402 ? 1 : 2);
  },
);

test('policy deadline applies to the whole stream and waits for the valid device fallback', async () => {
  const r = rig({ cloudMs: 9000, deadline: 2000, deviceMs: 5000 });
  expect(await r.clock.runUntil(r.triage())).toMatchObject({
    source: 'on_device',
    verified: false,
    answerAt: 5000,
  });
  expect(r.events).toContainEqual(
    expect.objectContaining({ type: 'cloud.timeout', deadlineMs: 2000, at: 2000 }),
  );
});

test('laneIdle waits for a watchdog-abandoned call to reject without emitting another event', async () => {
  const r = rig({
    deviceMs: 30000,
    local: true,
    deviceError: { tier: 'device', name: 'UnknownError', message: 'late failure' },
  });
  await r.clock.runUntil(r.triage());
  const count = r.events.length;
  await r.clock.runUntil(r.router.laneIdle());
  expect(r.clock.now()).toBe(30000);
  expect(r.events).toHaveLength(count);
});

test('sync jobs preserve enqueue order and a take drains their copies', async () => {
  const queue = createSyncJobQueue();
  const first: JobSpec = { id: 'one', ticketId: 'A', kind: 'cloud_triage', notBefore: 0 };
  await queue.enqueue(first);
  first.id = 'changed';
  await queue.enqueue({ ...first, id: 'two' });
  expect(queue.take().map((j) => j.id)).toEqual(['one', 'two']);
  expect(queue.take()).toEqual([]);
});

test('lab waits for the zombie lane before receiving the next ticket', async () => {
  const calls: { tier: string; start: number }[] = [];
  const run = createLabRun({
    tickets: ['A', 'B'].map((id) => ({ id, subject: 'Refund', body: 'please', gold: label })),
    records: { device: new Map(), cloud: new Map() },
    seed: 1,
    agent: { decide: () => null },
    versionKeys: { triage: 'v', urgency: 'v', draft: 'v' },
    config: {
      name: 'lab-timing',
      retrieval: false,
      gates: { trust: false, vote: false, validity: true },
      shadow: false,
      answerer: 'model',
      route: 'device-first',
    },
    makeAdapter: (clock) => ({
      kind: 'recorded',
      availability: async () => 'available',
      async generate(request) {
        calls.push({ tier: request.tier, start: clock.now() });
        const ms = request.tier === 'device' ? 30000 : 50;
        await clock.sleep(ms);
        return {
          text: JSON.stringify(label),
          source: request.tier === 'device' ? 'on_device' : 'in_cloud',
          latencyMs: ms,
          firstTextMs: ms,
          finishReason: 'STOP',
          usage: null,
        };
      },
    }),
  });
  const events = await run.run();
  expect(events.find((e) => e.type === 'received' && e.ticketId === 'B')?.at).toBe(30000);
  expect(calls.filter((c) => c.tier === 'device').map((c) => c.start)).toEqual([0, 30000]);
});
