import { expect, test } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import { createMemoryExampleStore, createMemoryTicketStore, createMemoryTrustStore } from '../src/lab/memory-stores.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import { type CapturedError, type JobSpec, type ModelAdapter, ModelCallError, type TriageInput } from '../src/ports.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import { createRouter } from '../src/runtime/router.ts';

const label: TriageAnswer = { category: 'refund_request', urgency: 'low', sentiment: 'neutral', order_id: '', product: '', customer_name: '', amount: '' };
const input = (ticketId = 'A', extra: Partial<TriageInput> = {}): TriageInput => ({ ticketId, text: 'Refund please', localOnly: false, online: true, ...extra });
function rig(options: { deviceMs?: number; cloudMs?: number; deviceText?: string; cloudText?: string; finishReason?: string;
  deviceError?: CapturedError; cloudError?: CapturedError; lateReject?: boolean; local?: boolean; deadline?: number } = {}) {
  const clock = createVirtualClock();
  const events: TicketEvent[] = [];
  const jobs: JobSpec[] = [];
  const calls: { ticketId: string; tier: string; start: number; end?: number }[] = [];
  const signals: AbortSignal[] = [];
  const examples = createMemoryExampleStore();
  const tickets = createMemoryTicketStore();
  const adapter: ModelAdapter = {
    kind: 'recorded', availability: async () => 'available',
    async generate(request, io) {
      const call = { ticketId: request.ticketId, tier: request.tier, start: clock.now(), end: undefined as number | undefined };
      calls.push(call);
      if (request.tier === 'cloud') {
        expect(io.permit?.ticketId).toBe(request.ticketId);
        expect(await tickets.sends(request.ticketId)).toHaveLength(1);
        expect(events.some((e) => e.ticketId === request.ticketId && e.type === 'cloud.send')).toBe(true);
        if (io.signal) signals.push(io.signal);
      }
      const ms = request.tier === 'device' ? (options.deviceMs ?? 100) : (options.cloudMs ?? 50);
      const text = request.tier === 'device' ? (options.deviceText ?? JSON.stringify(label)) : (options.cloudText ?? JSON.stringify(label));
      // Deliberately ignores abort: late chunks and late rejections must still be harmless.
      await clock.sleep(ms);
      io.onText?.(text, ms);
      call.end = clock.now();
      const error = request.tier === 'device' ? options.deviceError : options.cloudError;
      if (error) throw new ModelCallError(error);
      if (request.tier === 'cloud' && options.lateReject) throw new Error('late network error');
      return { text, source: request.tier === 'device' ? 'on_device' : 'in_cloud', latencyMs: ms, firstTextMs: ms,
        finishReason: request.tier === 'cloud' ? (options.finishReason ?? 'STOP') : 'STOP', usage: null };
    },
  };
  const deps = {
    adapter, examples, tickets, trust: createMemoryTrustStore({ window: 100 }), retriever: examples.retriever(),
    jobs: { enqueue: async (job: JobSpec) => { jobs.push(job); } },
    clock, hash: async () => 'a'.repeat(64), rng: { next: () => 1 }, versionKeys: { triage: 'v', urgency: 'v', draft: 'v' },
    config: { name: 'timing', retrieval: false, gates: { trust: false, vote: false, validity: true }, shadow: false, answerer: 'model', route: options.local ? 'prefer-device' : 'cloud-only' } as const,
    policy: { snapshot: () => ({ tau: .9, window: 100, shadowRate: 0, bankMinSize: 0, cloudDeadlineMs: options.deadline ?? 8000,
      draftHeavyEditRatio: .3, cloudModelId: 'cloud', thinkingLevel: 'LOW', promptVersion: 'v', killSwitch: false }) },
  };
  const router = createRouter(deps);
  const sink = (e: TicketEvent) => { events.push(e); };
  const triage = (value = input()) => router.triage(value, sink);
  return { clock, router, triage, events, jobs, calls, signals, sink };
}

test.each([19999, 20000])('device boundary at %s ms', async (deviceMs) => {
  const r = rig({ deviceMs, local: true });
  await r.clock.runUntil(r.triage());
  expect(r.events.some((e) => e.type === 'device.done')).toBe(deviceMs < 20000);
  expect(r.events.filter((e) => e.type === 'device.unavailable')).toEqual(deviceMs < 20000 ? [] : [expect.objectContaining({ at: 20000, detail: 'watchdog', reason: 'nano_unavailable' })]);
});

test('watchdog abandons output but keeps the zombie lane until true settlement', async () => {
  const r = rig({ deviceMs: 25000, local: true });
  await r.clock.runUntil(r.triage());
  expect(r.clock.now()).toBe(20050);
  await r.clock.runUntil(r.clock.sleep(22000 - r.clock.now()));
  await r.clock.runUntil(r.triage(input('B')));
  expect(r.calls.filter((c) => c.ticketId === 'B').map((c) => c.tier)).toEqual(['cloud']);
  expect(r.events).toContainEqual(expect.objectContaining({ ticketId: 'B', type: 'gate', gate: 1, pass: false, reasons: ['nano_unavailable'] }));
  expect(r.events).toContainEqual(expect.objectContaining({ ticketId: 'B', type: 'device.unavailable', detail: 'zombie' }));
  await r.clock.runUntil(r.clock.sleep(25000 - r.clock.now()));
  expect(r.events.some((e) => e.ticketId === 'A' && (e.type === 'device.field' || e.type === 'device.done'))).toBe(false);
  await r.clock.runUntil(r.triage(input('C')));
  expect(r.calls.find((c) => c.ticketId === 'C' && c.tier === 'device')?.start).toBe(25000);
  await r.router.finalize('A', { label, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false }, r.sink);
  expect(r.events.some((e) => e.ticketId === 'A' && e.type === 'trust.updated')).toBe(false);
});

test('queued device calls start on acquisition and category latency excludes queue time', async () => {
  const r = rig({ deviceMs: 15000, local: true });
  await r.clock.runUntil(Promise.all([r.triage(), r.triage(input('B'))]));
  expect(r.calls.map((c) => [c.start, c.end])).toEqual([[0, 15000], [15000, 30000]]);
  expect(r.events.filter((e) => e.type === 'device.started').map((e) => e.at)).toEqual([0, 15000]);
  expect(r.events.filter((e) => e.type === 'device.done')).toEqual([
    expect.objectContaining({ latencyMs: 15000, categoryMs: 15000 }), expect.objectContaining({ latencyMs: 15000, categoryMs: 15000 }),
  ]);
});

test.each([7999, 8000, 9000])('cloud deadline boundary at %s ms', async (cloudMs) => {
  const r = rig({ cloudMs });
  const shown = await r.clock.runUntil(r.triage());
  expect(shown).toMatchObject(cloudMs < 8000 ? { source: 'in_cloud', verified: true } : { source: 'on_device', verified: false });
  expect(r.events.filter((e) => e.type === 'cloud.timeout')).toHaveLength(cloudMs < 8000 ? 0 : 1);
  await r.clock.runUntil(r.clock.sleep(10000 - r.clock.now()));
  expect(r.events.filter((e) => e.type === 'cloud.done')).toHaveLength(cloudMs < 8000 ? 1 : 0);
  if (cloudMs >= 8000) {
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'cloud.timeout', at: 8000, deadlineMs: 8000 }));
    expect(r.signals[0]?.aborted).toBe(true);
    expect(r.events.some((e) => e.type === 'cloud.field')).toBe(false);
  }
});

test.each(['', JSON.stringify({ ...label, order_id: 'invented' })])('timeout without valid device answer defers and queues once (%s)', async (deviceText) => {
  const r = rig({ deviceText, cloudMs: 9000, lateReject: true });
  expect(await r.clock.runUntil(r.triage())).toMatchObject({ route: 'deferred', source: 'none', answer: null });
  expect(r.jobs).toEqual([{ id: 'A:cloud_triage', ticketId: 'A', kind: 'cloud_triage', notBefore: 8000 }]);
  expect(r.events).toContainEqual(expect.objectContaining({ type: 'routed', route: 'deferred', reasons: ['cloud_timeout'] }));
  expect(r.events).toContainEqual(expect.objectContaining({ type: 'check.queued', kind: 'cloud_triage' }));
  const count = r.events.length;
  await r.clock.runUntil(r.clock.sleep(2000));
  expect(r.events).toHaveLength(count);
});

test.each([{ cloudText: '' }, { cloudText: '{broken' }, { finishReason: 'MAX_TOKENS' }])('invalid cloud output is unavailable: %j', async (options) => {
  const r = rig(options);
  expect(await r.clock.runUntil(r.triage())).toMatchObject({ source: 'on_device', verified: false });
  expect(r.events.filter((e) => e.type === 'cloud.unavailable')).toHaveLength(1);
  expect(r.events.some((e) => e.type === 'cloud.done')).toBe(false);
});

test.each([
  { tier: 'device', name: 'UnknownError', message: 'An unknown error occurred: kErrorUnknown' },
  { tier: 'device', name: 'QuotaExceededError', message: 'The input is too large.' },
] as const)('device error %s never teaches or queues a device retry', async (deviceError) => {
  const r = rig({ deviceError, local: true });
  await r.clock.runUntil(r.triage());
  expect(r.calls.map((c) => c.tier)).toEqual(['device', 'cloud']);
  expect(r.events.some((e) => e.type === (deviceError.name === 'QuotaExceededError' ? 'error.bug' : 'device.unavailable'))).toBe(true);
  await r.router.finalize('A', { label, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false }, r.sink);
  expect(r.events.some((e) => e.type === 'trust.updated')).toBe(false);
  expect(r.jobs.some((j) => j.kind === 'device_sample')).toBe(false);
});

test('privacy overrides prevent all cloud calls and deferral sends', async () => {
  for (const extra of [{ localOnly: true }, { online: false }]) {
    const r = rig({ deviceMs: 20000 });
    await r.clock.runUntil(r.triage(input('A', extra)));
    expect(r.calls.map((c) => c.tier)).toEqual(['device']);
    expect(r.jobs).toEqual([]);
  }
});
