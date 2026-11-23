import { createHash } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from '../src/lab/memory-stores.ts';
import { createSyncJobQueue } from '../src/lab/sync-queue.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import type { EffectivePolicy, ModelAdapter, ModelResult } from '../src/ports.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import { TRIAGE_WATCHDOG_MS } from '../src/runtime/lane.ts';
import { createRouter } from '../src/runtime/router.ts';

// Warm-up (plan 03-10; D-16, D-41, ROUTE-09): router.warm() holds the device lane in its background
// class while the adapter loads Gemini Nano, so the cold call lands before the agent's first ticket.
// A ticket that arrives meanwhile waits behind it, and its 20 s watchdog starts only when it gets
// the lane. A warm-up that never settles is bounded the way a triage call is: after the watchdog it
// turns the lane zombie, so the tickets waiting behind it go on instead of waiting forever.
const ANSWER: TriageAnswer = {
  category: 'refund_request',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
const TEXT = 'Please refund my order';
const WARM_MS = 15_000;
const DEVICE_MS = 10_000;

function rig(options: { warm?: 'none' | 'hang' } = {}) {
  const clock = createVirtualClock();
  const examples = createMemoryExampleStore();
  const events: TicketEvent[] = [];
  const calls: { tier: string; at: number }[] = [];
  const warmCalls: number[] = [];
  const result = (tier: 'device' | 'cloud', latencyMs: number): ModelResult => ({
    text: JSON.stringify(ANSWER),
    source: tier === 'device' ? 'on_device' : 'in_cloud',
    latencyMs,
    firstTextMs: latencyMs,
    finishReason: 'STOP',
    usage: null,
  });
  const adapter: ModelAdapter = {
    kind: 'recorded',
    availability: async () => 'available',
    async generate(request) {
      calls.push({ tier: request.tier, at: clock.now() });
      const ms = request.tier === 'device' ? DEVICE_MS : 1;
      await clock.sleep(ms);
      return result(request.tier, ms);
    },
  };
  // The warm-up a test can hold open: it settles after WARM_MS, or never.
  const hung = Promise.withResolvers<{ latencyMs: number } | null>();
  if (options.warm !== 'none') {
    adapter.warm = async () => {
      warmCalls.push(clock.now());
      if (options.warm === 'hang') return hung.promise;
      await clock.sleep(WARM_MS);
      return { latencyMs: WARM_MS };
    };
  }
  const policy: EffectivePolicy = {
    tau: 0.9,
    window: 200,
    shadowRate: 0,
    bankMinSize: 0,
    cloudDeadlineMs: 8000,
    draftHeavyEditRatio: 0.3,
    cloudModelId: 'test-cloud',
    thinkingLevel: 'LOW',
    promptVersion: 'v1',
    killSwitch: false,
  };
  const router = createRouter({
    adapter,
    examples,
    retriever: examples.retriever(),
    tickets: createMemoryTicketStore(),
    jobs: createSyncJobQueue(),
    trust: createMemoryTrustStore({ window: 200 }),
    policy: { snapshot: () => policy },
    // The trust gate off: an available Nano answers on the device, with the cloud as its fallback.
    config: {
      name: 'warm-test',
      route: 'device-first',
      answerer: 'model',
      retrieval: false,
      shadow: false,
      gates: { trust: false, vote: false, validity: true },
    },
    clock,
    hash: async (text) => createHash('sha256').update(text).digest('hex'),
    rng: { next: () => 0.99 },
    versionKeys: { triage: 'v1', urgency: 'v1', draft: 'v1' },
  });
  const triage = () =>
    router.triage({ ticketId: 'T', text: TEXT, localOnly: false, online: true }, (event) => {
      events.push(event);
    });
  const at = (type: TicketEvent['type']) =>
    events.filter((event) => event.type === type).map((event) => event.at);
  return { clock, router, events, calls, warmCalls, hung, triage, at };
}

describe('router.warm() (D-16, ROUTE-09)', () => {
  test('with an idle lane it resolves to the adapter’s latency, holding the lane in the background class', async () => {
    const r = rig();
    const idle = vi.fn();
    const warming = r.router.warm();
    // laneIdle() waits behind the warm-up: the lane is held while Chrome loads the model.
    const waited = r.router.laneIdle().then(idle);
    await expect(r.clock.runUntil(warming)).resolves.toEqual({ latencyMs: WARM_MS });
    expect(r.warmCalls).toEqual([0]);
    await r.clock.runUntil(waited);
    expect(idle).toHaveBeenCalledOnce();
  });

  test('a ticket that arrives during warm-up starts its device call when the warm-up releases, and its watchdog starts then', async () => {
    const r = rig();
    const warming = r.router.warm();
    const triaged = r.triage();
    await r.clock.runUntil(Promise.all([warming, triaged]));
    // The device call waited the whole warm-up, then ran its 10 s: 25 s from the ticket's start but
    // 10 s from acquisition, so the 20 s watchdog never fired.
    expect(r.at('device.started')).toEqual([WARM_MS]);
    expect(r.at('device.done')).toEqual([WARM_MS + DEVICE_MS]);
    expect(r.events.some((event) => event.type === 'device.unavailable')).toBe(false);
    expect(r.events.at(-1)).toMatchObject({ type: 'answer', source: 'on_device' });
    expect(r.calls).toEqual([{ tier: 'device', at: WARM_MS }]);
  });

  test('with a busy lane it resolves null and calls nothing', async () => {
    const r = rig();
    const triaged = r.triage();
    // Let the ticket reach the lane, then ask for a warm-up while its device call runs.
    await r.clock.runUntil(r.clock.sleep(1));
    expect(r.at('device.started')).toEqual([0]);
    await expect(r.router.warm()).resolves.toBeNull();
    await r.clock.runUntil(triaged);
    expect(r.warmCalls).toEqual([]);
  });

  test('an adapter with no warm-up resolves null', async () => {
    const r = rig({ warm: 'none' });
    await expect(r.router.warm()).resolves.toBeNull();
    expect(r.warmCalls).toEqual([]);
  });

  test('a warm-up that never settles is abandoned at the watchdog: the waiting ticket goes on to the cloud, and the lane frees when the call settles', async () => {
    const r = rig({ warm: 'hang' });
    const warming = r.router.warm();
    const triaged = r.triage();
    await expect(r.clock.runUntil(warming)).resolves.toBeNull();
    expect(r.clock.now()).toBe(TRIAGE_WATCHDOG_MS);
    await r.clock.runUntil(triaged);
    // Refused by the zombie the moment it turned one: the ticket never waits on a call with no
    // bound, takes the cloud and is answered.
    expect(r.events.filter((event) => event.type === 'device.unavailable')).toMatchObject([
      { reason: 'nano_unavailable', detail: 'zombie', at: TRIAGE_WATCHDOG_MS },
    ]);
    expect(r.events.at(-1)).toMatchObject({ type: 'answer', source: 'in_cloud' });
    expect(r.router.health().deviceZombie).toBe(true);
    // A new warm-up never starts while the zombie holds the lane.
    await expect(r.router.warm()).resolves.toBeNull();
    expect(r.warmCalls).toEqual([0]);
    r.hung.resolve({ latencyMs: 30_000 });
    await r.clock.runUntil(r.router.laneIdle());
    expect(r.router.health().deviceZombie).toBe(false);
  });
});
