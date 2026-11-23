import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { bankEntryFor } from '../src/core/bank.ts';
import type { TicketEvent } from '../src/events.ts';
import { LAB_POLICY } from '../src/lab/lab-root.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from '../src/lab/memory-stores.ts';
import { createSyncJobQueue } from '../src/lab/sync-queue.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import type { FinalizeDecision, ModelAdapter, ModelRequest, TriageInput } from '../src/ports.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import { POLICIES } from '../src/runtime/policies.ts';
import { createRouter } from '../src/runtime/router.ts';

// D-13: a ticket outlives the router instance that triaged it. Two routers share one set of stores,
// as a tab and the side panel share one IndexedDB partition (D-18): router B never triaged the
// ticket, so it finalizes it from the snapshot router A saved.
const LABEL: TriageAnswer = {
  category: 'refund_request',
  urgency: 'medium',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
const TEXT = 'Refund please for my coat\nThe coat does not fit. I would like a refund please.';
const SEEDS = [
  'Refund please for my boots. They do not fit.',
  'Refund please for the coat I returned last week.',
  'I would like a refund please for my scarf.',
];
const VERSION_KEYS = { triage: 'k-triage', urgency: 'k-urgency', draft: 'k-draft' };

// Shared stores, one virtual clock, and a model whose device and cloud both answer LABEL. Each
// call to `router()` is a new instance on the same stores.
async function rig(options: { deviceMs?: number | null; cloudMs?: number } = {}) {
  const clock = createVirtualClock();
  const examples = createMemoryExampleStore();
  const tickets = createMemoryTicketStore();
  const trust = createMemoryTrustStore({ window: LAB_POLICY.window });
  const jobs = createSyncJobQueue();
  const calls: ModelRequest[] = [];
  for (const [i, cleaned] of SEEDS.entries()) {
    await examples.upsert(
      bankEntryFor({
        ticketId: `seed-${i}`,
        cleaned,
        label: LABEL,
        source: 'agent',
        version: VERSION_KEYS.triage,
        flagged: false,
        at: 0,
      }),
    );
  }
  const adapter: ModelAdapter = {
    kind: 'recorded',
    availability: async () => 'available',
    async generate(request, io) {
      calls.push(request);
      const ms = request.tier === 'device' ? options.deviceMs : (options.cloudMs ?? 100);
      // A device call that never settles stands in for a page closed mid-practice.
      if (ms === null) return new Promise(() => {});
      await clock.sleep(ms ?? 50, io.signal);
      const text = JSON.stringify(LABEL);
      io.onText?.(text, ms ?? 50);
      return {
        text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: ms ?? 50,
        firstTextMs: ms ?? 50,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
  const router = () =>
    createRouter({
      adapter,
      retriever: examples.retriever(),
      examples,
      tickets,
      jobs,
      trust,
      policy: { snapshot: () => LAB_POLICY },
      config: POLICIES.ratchet.config,
      clock,
      rng: { next: () => 0.99 },
      hash: async (text) => createHash('sha256').update(text).digest('hex'),
      versionKeys: VERSION_KEYS,
    });
  const input = (extra: Partial<TriageInput> = {}): TriageInput => ({
    ticketId: 'T',
    text: TEXT,
    localOnly: false,
    online: true,
    ...extra,
  });
  return { clock, examples, tickets, trust, calls, router, input };
}

type Rig = Awaited<ReturnType<typeof rig>>;

function collect() {
  const events: TicketEvent[] = [];
  return { events, sink: (event: TicketEvent) => events.push(event) };
}

// What the agent's Confirm sends, 10 s after the answer showed.
function confirm(answerAt: number): FinalizeDecision {
  return { label: LABEL, reason: 'confirmed', at: answerAt + 10_000, urgencyChanged: false };
}

// The finalize events without seq: an instance numbers its own emits, and the ticket store assigns
// the persisted seq (research P2), so only the bodies and times compare.
function bodies(events: readonly TicketEvent[]) {
  return events.map(({ seq: _seq, ...rest }) => rest);
}

async function effects(r: Rig) {
  return {
    triage: await r.trust.snapshot('triage', VERSION_KEYS.triage),
    urgency: await r.trust.snapshot('urgency', VERSION_KEYS.urgency),
    bank: await r.examples.all(),
  };
}

// Router A triages the ticket and finalizes it itself: what any other instance must reproduce.
async function control() {
  const r = await rig();
  const a = r.router();
  const triage = collect();
  const shown = await r.clock.runUntil(a.triage(r.input(), triage.sink));
  const finalize = collect();
  await r.clock.runUntil(a.finalize('T', confirm(shown.answerAt ?? 0), finalize.sink));
  return { shown, finalize: finalize.events, effects: await effects(r) };
}

describe('a ticket outlives the router that triaged it (D-13)', () => {
  test('router B finalizes router A’s ticket as confirmed, with the trust and bank effects A would have had', async () => {
    const expected = await control();
    // The control run teaches: a completed sample that agrees with the similar past tickets.
    expect(expected.effects.triage).toMatchObject({ n: 1, agree: 1 });
    expect(expected.effects.urgency).toMatchObject({ n: 1, agree: 1 });

    const r = await rig();
    const shown = await r.clock.runUntil(r.router().triage(r.input(), collect().sink));
    expect(shown).toEqual(expected.shown);
    const b = r.router();
    const finalize = collect();
    await r.clock.runUntil(b.finalize('T', confirm(shown.answerAt ?? 0), finalize.sink));
    expect(bodies(finalize.events)).toEqual(bodies(expected.finalize));
    expect(await effects(r)).toEqual(expected.effects);
    expect((await r.tickets.loadState('T'))?.finalized).toBe(true);
  });

  test('a router that evicted a ticket finalizes it again from the snapshot', async () => {
    const expected = await control();
    const r = await rig();
    const a = r.router();
    const shown = await r.clock.runUntil(a.triage(r.input(), collect().sink));
    expect(a.evict('T')).toBe(true);
    const finalize = collect();
    await r.clock.runUntil(a.finalize('T', confirm(shown.answerAt ?? 0), finalize.sink));
    expect(bodies(finalize.events)).toEqual(bodies(expected.finalize));
    expect(await effects(r)).toEqual(expected.effects);
  });

  test('evict keeps a ticket whose triage is still running', async () => {
    const r = await rig({ deviceMs: 2_000 });
    const a = r.router();
    const triaged = a.triage(r.input(), collect().sink);
    await r.clock.runUntil(r.clock.sleep(500));
    expect(a.evict('T')).toBe(false);
    await r.clock.runUntil(triaged);
    expect(a.evict('T')).toBe(true);
  });

  test('each triage of a ticket saves the next revision, in any router instance', async () => {
    const r = await rig();
    const a = r.router();
    await r.clock.runUntil(a.triage(r.input(), collect().sink));
    expect((await r.tickets.loadState('T'))?.revision).toBe(1);
    await r.clock.runUntil(a.triage(r.input(), collect().sink));
    expect((await r.tickets.loadState('T'))?.revision).toBe(2);
    // Router B reads the snapshot before it numbers its own revision.
    await r.clock.runUntil(r.router().triage(r.input(), collect().sink));
    expect((await r.tickets.loadState('T'))?.revision).toBe(3);
  });

  test('Local only stays sticky in a router that never saw the ticket', async () => {
    const r = await rig();
    await r.clock.runUntil(r.router().triage(r.input({ localOnly: true }), collect().sink));
    const b = collect();
    await r.clock.runUntil(r.router().triage(r.input({ localOnly: false }), b.sink));
    expect(b.events.find((event) => event.type === 'received')).toMatchObject({
      localOnly: true,
    });
    expect(r.calls.filter((call) => call.tier === 'cloud')).toEqual([]);
    expect(await r.tickets.sends('T')).toEqual([]);
    expect((await r.tickets.loadState('T'))?.input.localOnly).toBe(true);
  });

  test('the snapshot is plain data: it survives JSON unchanged', async () => {
    const r = await rig();
    const a = r.router();
    const shown = await r.clock.runUntil(a.triage(r.input(), collect().sink));
    await r.clock.runUntil(a.finalize('T', confirm(shown.answerAt ?? 0), collect().sink));
    const snapshot = await r.tickets.loadState('T');
    expect(snapshot).toMatchObject({
      stateVersion: 1,
      ticketId: 'T',
      revision: 1,
      sampleStatus: 'completed',
      source: 'in_cloud',
      finalized: true,
      trustAtRouting: { n: 0 },
    });
    expect(JSON.parse(JSON.stringify(snapshot))).toStrictEqual(snapshot);
  });

  test('a cloud answer can be confirmed from another router while Nano is still practicing on it', async () => {
    // Router A's page closes while its device sample runs: the call never settles.
    const r = await rig({ deviceMs: null });
    const answered = Promise.withResolvers<TicketEvent>();
    void r.router().triage(r.input(), (event) => {
      if (event.type === 'answer') answered.resolve(event);
    });
    const answer = await r.clock.runUntil(answered.promise);
    const b = collect();
    await r.clock.runUntil(r.router().finalize('T', confirm(answer.at), b.sink));
    expect(b.events.map((event) => event.type)).toContain('finalized');
    expect(await r.examples.byTicketId('T')).toMatchObject({ source: 'cloud', output: LABEL });
    // No sample completed, so the confirmation teaches the bank and not trust.
    expect(await r.trust.snapshot('triage', VERSION_KEYS.triage)).toMatchObject({ n: 0 });
  });
});
