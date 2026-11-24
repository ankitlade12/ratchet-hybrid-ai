import { signal } from '@preact/signals';
import {
  type Availability,
  bankEntryFor,
  type Clock,
  createRealClock,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  sha256Hex,
  type TriageAnswer,
  wordEditRatio,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createIdbExampleStore } from '../adapters/examples-store.ts';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTicketStore } from '../adapters/ticket-store.ts';
import type { DocData, TeamDataPort } from '../platform/data-port.ts';
import type { Surface } from '../platform/embed.ts';
import { bundledPolicy, withTeamPolicy } from '../platform/policy-source.ts';
import { createTeamPolicyLayer, saveTeamPolicy } from '../platform/team-policy.ts';
import { bundledVersionKeys } from '../platform/version-keys.ts';
import { onDeviceState } from '../workspace/on-device-state.ts';
import type { ChipState, WorkspaceView } from '../workspace/view-model.ts';
import { loadReviewItems } from './review-capture.ts';
import {
  createWorkspaceRuntime,
  DOWNLOAD_OWNER_KEY,
  parseHint,
  type RuntimeAdapter,
  type WorkspaceRuntime,
} from './runtime.ts';

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
const channels: BroadcastChannel[] = [];
const runtimes: WorkspaceRuntime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) {
    runtime.runner.stop();
    await runtime.runner.idle();
  }
  for (const channel of channels.splice(0)) channel.close();
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
  vi.restoreAllMocks();
});

// A new connection, to a new database unless a name is given: two connections to one name are two
// browsing contexts on one storage partition (D-18).
async function database(name = `runtime-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}

const DAMAGED: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
const SEEDS = [
  ['seed-lamp', 'Lamp arrived broken. The glass shade of my desk lamp arrived cracked in the box.'],
  ['seed-mugs', 'Mug set arrived damaged. Two of the four mugs arrived chipped and cracked.'],
  ['seed-tent', 'Tent pole arrived broken. The tent arrived with a cracked pole and a torn bag.'],
] as const;
const TICKET =
  'Kettle arrived broken\nHello, my kettle arrived cracked and the lid is broken. Order NW-20417.';
// Valid and grounded: every field value is in the ticket text. Nano says low urgency and the
// cloud says medium, so a chip that ever reads low came from Nano's practice stream.
const DEVICE: TriageAnswer = {
  ...DAMAGED,
  urgency: 'low',
  order_id: 'NW-20417',
  product: 'kettle',
};
const CLOUD: TriageAnswer = { ...DAMAGED, order_id: 'NW-20417', product: 'kettle' };

// A model adapter that streams each tier's answer in pieces, a macrotask apart, so field events
// land before the answer; a cloud call without a permit for its ticket throws, as the live adapter's.
// With `hangCloud`, a cloud call never answers: the page closes while the cloud is still working.
function streamingAdapter(availability: Availability, options: { hangCloud?: boolean } = {}) {
  const calls: ModelRequest[] = [];
  const adapter: ModelAdapter = {
    kind: 'live',
    async availability() {
      return availability;
    },
    async generate(request, io) {
      calls.push(request);
      if (request.tier === 'cloud' && io.permit?.ticketId !== request.ticketId) {
        throw new ModelCallError({
          tier: 'cloud',
          name: 'CloudPermitMissing',
          message: 'Cloud call requires a permit for this ticket',
        });
      }
      if (request.tier === 'cloud' && options.hangCloud) return new Promise(() => {});
      const text = JSON.stringify(request.tier === 'device' ? DEVICE : CLOUD);
      const pieces = text.match(/.{1,10}/gs) ?? [text];
      for (const [index, piece] of pieces.entries()) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        io.onText?.(piece, index + 1);
      }
      return {
        text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: pieces.length,
        firstTextMs: 1,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
  return { adapter, calls };
}

// The cross-context channel for one database: runtimes on the same database hear each other, as
// pages on one storage partition do, and nothing from another test.
function hints(name: string): BroadcastChannel {
  const channel = new BroadcastChannel(`ratchet-${name}`);
  channels.push(channel);
  return channel;
}

type RuntimeOptions = {
  // Reopens an existing database on a new connection instead of seeding a new one.
  reopen?: string;
  surface?: Surface;
  hangCloud?: boolean;
  // Another model in place of the streaming one.
  adapter?: ModelAdapter;
  // Connectivity and visibility as this page sees them; online and visible by default.
  online?: { value: boolean };
  visible?: { value: boolean };
  announce?: (message: string) => void;
  // A clock in place of the real one, and where visibilitychange fires.
  clock?: Clock;
  visibility?: EventTarget;
  // Where Copy draft writes; by default one that takes the text.
  clipboard?: Pick<Clipboard, 'writeText'>;
  // The policy in place of the bundled one.
  policy?: ReturnType<typeof bundledPolicy>;
};

async function runtimeWith(availability: Availability, options: RuntimeOptions = {}) {
  const db = await database(options.reopen);
  if (options.reopen === undefined) {
    const examples = createIdbExampleStore(db);
    for (const [ticketId, cleaned] of SEEDS) {
      await examples.upsert(
        bankEntryFor({
          ticketId,
          cleaned,
          label: DAMAGED,
          source: 'agent',
          version: 'seed',
          flagged: false,
          at: 1,
        }),
      );
    }
  }
  const streaming = streamingAdapter(availability, options);
  const adapter = options.adapter ?? streaming.adapter;
  const { calls } = streaming;
  const policy = options.policy ?? bundledPolicy();
  const browser = { chromeMajor: '157', browserBrand: 'Google Chrome' };
  const teacherModelId = policy.snapshot().cloudModelId;
  const { promptVersion, versionKeys } = bundledVersionKeys({ teacherModelId, ...browser });
  const runtime = await createWorkspaceRuntime({
    db,
    adapter,
    policy,
    clock: options.clock ?? createRealClock(),
    // Above the 0.20 double-check rate, so no shadow check is drawn.
    rng: { next: () => 0.99 },
    hash: sha256Hex,
    versionKeys,
    versionParts: { teacherModelId, ...browser, promptVersion },
    online: () => options.online?.value ?? true,
    adapterKind: 'live',
    surface: options.surface ?? 'tab',
    channel: hints(db.name),
    isVisible: () => options.visible?.value ?? true,
    ...(options.announce === undefined ? {} : { announce: options.announce }),
    ...(options.visibility === undefined ? {} : { visibility: options.visibility }),
    clipboard: options.clipboard ?? { writeText: async () => {} },
  });
  runtimes.push(runtime);
  return { runtime, calls, db };
}

function shown(runtime: WorkspaceRuntime): WorkspaceView {
  const view = runtime.view.value;
  if (view === null) throw new Error('no current ticket');
  return view;
}

// Every answered ticket drafts its reply after the answer (plan 03-12): waits for the current
// ticket's draft to finish and for its writes to land.
async function drafted(runtime: WorkspaceRuntime): Promise<void> {
  await vi.waitFor(() => expect(shown(runtime).draft?.done).toBe(true));
  await runtime.eventsSettled();
}

// The triage calls, without the draft that follows the answer.
function triageCalls(calls: readonly ModelRequest[]): ModelRequest[] {
  return calls.filter((call) => call.task !== 'draft');
}

async function confirm(runtime: WorkspaceRuntime) {
  const label = shown(runtime).shown;
  if (label === null) throw new Error('no answer to confirm');
  await runtime.finalize({
    label,
    reason: 'confirmed',
    at: runtime.clock.now(),
    urgencyChanged: false,
  });
}

test('a cloud-routed ticket streams its category, names the cloud and the ledger, and Confirm teaches the bank and trust', async () => {
  const { runtime, calls } = await runtimeWith('available');
  expect(runtime.bankIndex.size()).toBe(3);
  const categories: ChipState[] = [];
  const urgencies: (string | null)[] = [];
  const stop = runtime.view.subscribe((view) => {
    if (view === null) return;
    categories.push(view.chips.category);
    urgencies.push(view.chips.urgency.value);
  });
  await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
  stop();

  // With bundled defaults the trust gate sends it to the cloud; Nano still practiced on it.
  const view = shown(runtime);
  expect(view.route).toBe('cloud');
  expect(view.routeReasons).toEqual(['trust_low']);
  expect(view.trustAtRouting?.n).toBe(0);
  expect(
    triageCalls(calls)
      .map((call) => call.tier)
      .sort(),
  ).toEqual(['cloud', 'device']);
  // The category chip turned provisional from the cloud stream before the answer made it final.
  const provisional = categories.findIndex((chip) => chip.status === 'provisional');
  const final = categories.findIndex((chip) => chip.status === 'final');
  expect(provisional).toBeGreaterThan(-1);
  expect(final).toBeGreaterThan(provisional);
  expect(categories[provisional]).toEqual({ value: 'damaged_item', status: 'provisional' });
  expect(view.chips.category).toEqual({ value: 'damaged_item', status: 'final' });
  expect(view.chipsFrom).toBe('cloud');
  expect(urgencies).not.toContain('low');
  // Receipt data: who answered, from the answer event, and where the text went, from the ledger.
  expect(view.status).toBe('answered');
  expect(view.answer?.source).toBe('in_cloud');
  // The cloud answered, so the draft that follows is the cloud's too (D-09).
  await drafted(runtime);
  await vi.waitFor(() =>
    expect(shown(runtime).ledger.map((entry) => entry.kind)).toEqual(['triage', 'draft']),
  );

  await confirm(runtime);
  expect(await runtime.stores.examples.size()).toBe(4);
  await vi.waitFor(() => expect(runtime.bankIndex.size()).toBe(4));
  // The device sample completed and the 3 similar past tickets agreed with Nano's category.
  const trust = await runtime.stores.trust.snapshot('triage', runtime.versionKeys.triage);
  expect(trust.n).toBe(1);
  expect(shown(runtime).finalized?.reason).toBe('confirmed');
  expect(shown(runtime).trust.triage?.n).toBe(1);
  expect(shown(runtime).bank).toEqual({ inBank: true, excluded: false });
});

test('a browser without Nano gets the cloud answer, the cloud reason and Confirm, and teaches no trust', async () => {
  const { runtime, calls } = await runtimeWith('unavailable');
  await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
  const view = shown(runtime);
  expect(triageCalls(calls).map((call) => call.tier)).toEqual(['cloud']);
  expect(view.routeReasons[0]).toBe('nano_missing');
  expect(view.answer?.source).toBe('in_cloud');
  expect(view.chips.category).toEqual({ value: 'damaged_item', status: 'final' });

  await confirm(runtime);
  expect(await runtime.stores.examples.size()).toBe(4);
  const trust = await runtime.stores.trust.snapshot('triage', runtime.versionKeys.triage);
  expect(trust.n).toBe(0);
});

// The record card says "Triage confirmed." or "Category changed to …" only for a decision the router
// recorded: finalize resolves whether it did (code review B WR-09).
test('finalize resolves true only when the router recorded the decision', async () => {
  const { runtime } = await runtimeWith('unavailable');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
  await drafted(runtime);
  const label = shown(runtime).shown;
  if (label === null) throw new Error('no answer to confirm');
  const decision = {
    label,
    reason: 'confirmed' as const,
    at: runtime.clock.now(),
    urgencyChanged: false,
  };
  const finalize = runtime.router.finalize;
  runtime.router.finalize = async () => {
    throw new TypeError('the store refused the write');
  };
  expect(await runtime.finalize(decision)).toBe(false);
  expect(shown(runtime).finalized).toBeNull();
  expect(shown(runtime).bugs).toEqual([{ where: 'finalize', name: 'TypeError' }]);
  runtime.router.finalize = finalize;
  expect(await runtime.finalize(decision)).toBe(true);
  expect(shown(runtime).finalized?.reason).toBe('confirmed');
  runtime.newTicket();
  expect(await runtime.finalize(decision)).toBe(false);
  logged.mockRestore();
});

test('a triage whose IndexedDB reads fail ends its streaming state and logs only the error name', async () => {
  const { runtime, db } = await runtimeWith('available');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  // The ticket's row is saved, then the database goes away before triage reads anything.
  const setCurrent = runtime.stores.tickets.setCurrent;
  runtime.stores.tickets.setCurrent = async (...args) => {
    await setCurrent(...args);
    db.close();
  };
  await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
  const view = shown(runtime);
  expect(view.status).toBe('no-answer');
  expect(view.bugs).toEqual([{ where: 'triage', name: 'InvalidStateError' }]);
  const lines = logged.mock.calls.map((call) => call.join(' '));
  expect(lines).toContain('Ratchet: triage failed (InvalidStateError)');
  expect(lines.join('\n')).not.toContain('kettle');
});

test('a ticket the browser can’t save shows the internal error and is never sent anywhere', async () => {
  const { runtime, db, calls } = await runtimeWith('available');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  db.close();
  await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
  const view = shown(runtime);
  expect(view.status).toBe('no-answer');
  expect(view.bugs).toEqual([{ where: 'ticket save', name: 'InvalidStateError' }]);
  expect(calls).toEqual([]);
  const lines = logged.mock.calls.map((call) => call.join(' '));
  expect(lines).toContain('Ratchet: ticket save failed (InvalidStateError)');
  expect(lines.join('\n')).not.toContain('kettle');
});

test('a new ticket replaces the view, and the earlier ticket never changes it again', async () => {
  const { runtime } = await runtimeWith('available');
  const first = await runtime.startTicket({
    text: TICKET,
    source: { kind: 'paste' },
    localOnly: false,
  });
  runtime.newTicket();
  expect(runtime.view.value).toBeNull();
  const second = await runtime.startTicket({
    text: TICKET,
    source: { kind: 'sample', id: 'kettle' },
    localOnly: false,
  });
  expect(second).not.toBe(first);
  expect(shown(runtime).ticketId).toBe(second);
  expect(shown(runtime).source).toEqual({ kind: 'sample', id: 'kettle' });
});

describe('a ticket outlives its page (WORK-11, D-02, D-13)', () => {
  test('a reopened page restores the surface’s current ticket exactly as shown, and Confirm there teaches', async () => {
    const { runtime: first, db } = await runtimeWith('available');
    await first.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await drafted(first);
    await vi.waitFor(() =>
      expect(shown(first).ledger.map((entry) => entry.kind)).toEqual(['triage', 'draft']),
    );
    await first.eventsSettled();
    const before = shown(first);

    // The panel closes and reopens: a new runtime on a new connection to the same database.
    const { runtime: second } = await runtimeWith('available', { reopen: db.name });
    expect(second.view.value).toEqual(before);
    expect(second.surface).toBe('tab');

    await confirm(second);
    expect(shown(second).finalized?.reason).toBe('confirmed');
    expect(await second.stores.examples.size()).toBe(4);
    const trust = await second.stores.trust.snapshot('triage', second.versionKeys.triage);
    expect(trust.n).toBe(1);
  });

  test('every event is in the ticket’s log with one contiguous seq, and the row holds the ledger', async () => {
    const { runtime, db } = await runtimeWith('available');
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await drafted(runtime);
    const row = await createIdbTicketStore(db, runtime.clock).ticket(id);
    expect(row?.text).toBe(TICKET);
    expect(row?.source).toEqual({ kind: 'paste' });
    expect(row?.events.map((event) => event.seq)).toEqual(row?.events.map((_, i) => i));
    expect(row?.events.map((event) => event.type)).toContain('answer');
    expect(row?.events.map((event) => event.type)).toContain('draft.done');
    expect(row?.sends.map((entry) => entry.kind)).toEqual(['triage', 'draft']);
    expect(row?.routing?.ticketId).toBe(id);
  });

  test('a ticket reopened mid-triage, with nothing still working on it, shows as interrupted', async () => {
    const { runtime: first, db } = await runtimeWith('available', { hangCloud: true });
    void first.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    const store = createIdbTicketStore(db, first.clock);
    await vi.waitFor(async () => {
      const id = await store.current('tab');
      expect((await store.events(id ?? '')).map((event) => event.type)).toContain('cloud.send');
    });
    const { runtime: second } = await runtimeWith('available', { reopen: db.name });
    const view = shown(second);
    expect(view.status).toBe('interrupted');
    expect(view.answer).toBeNull();
  });

  test('each surface restores its own current ticket, and New ticket clears it', async () => {
    const { runtime: tab, db } = await runtimeWith('available');
    await tab.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await tab.eventsSettled();
    const { runtime: panel } = await runtimeWith('available', {
      reopen: db.name,
      surface: 'panel',
    });
    expect(panel.view.value).toBeNull();

    tab.newTicket();
    await tab.eventsSettled();
    const { runtime: reopened } = await runtimeWith('available', { reopen: db.name });
    expect(reopened.view.value).toBeNull();
  });
});

describe('Recent and the other open pages (W16, research P2)', () => {
  test('Recent lists earlier tickets newest first without the current one; opening one makes it current', async () => {
    const { runtime, db } = await runtimeWith('available');
    const start = (text: string) =>
      runtime.startTicket({ text, source: { kind: 'paste' }, localOnly: false });
    const first = await start(TICKET);
    const second = await start(`Second kettle\n${TICKET}`);
    const third = await start(`Third kettle\n${TICKET}`);
    await vi.waitFor(() =>
      expect(runtime.recent.value.map((row) => row.id)).toEqual([second, first]),
    );
    expect(runtime.recent.value[0]).toMatchObject({
      title: 'Damaged item',
      line2: 'Second kettle',
    });

    await runtime.openTicket(first);
    expect(shown(runtime).ticketId).toBe(first);
    expect(shown(runtime).status).toBe('answered');
    await vi.waitFor(() =>
      expect(runtime.recent.value.map((row) => row.id)).toEqual([third, second]),
    );
    // The opened ticket is this surface's current one now: a reopened page shows it.
    await runtime.eventsSettled();
    const { runtime: reopened } = await runtimeWith('available', { reopen: db.name });
    expect(reopened.view.value?.ticketId).toBe(first);
  });

  test('a ticket finalized in one page updates the example bank index in another', async () => {
    const { runtime: tab, db } = await runtimeWith('available');
    const { runtime: panel } = await runtimeWith('available', {
      reopen: db.name,
      surface: 'panel',
    });
    expect(panel.bankIndex.size()).toBe(3);
    await tab.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await confirm(tab);
    await vi.waitFor(() => expect(panel.bankIndex.size()).toBe(4));
  });

  test('a ticket changed in another page is dropped from this router and re-read when current', async () => {
    const { runtime: first, db } = await runtimeWith('available');
    const id = await first.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await first.eventsSettled();
    // A second tab on the same surface opens on the same current ticket and confirms it there.
    const { runtime: second } = await runtimeWith('available', { reopen: db.name });
    expect(second.view.value?.ticketId).toBe(id);
    await confirm(second);
    await second.eventsSettled();
    await vi.waitFor(() => expect(first.view.value?.finalized?.reason).toBe('confirmed'));
    // The first page's router dropped its state for the ticket: nothing is left to evict.
    expect(first.router.evict(id)).toBe(false);
  });

  test('a hint carries a type and an ID, never ticket text', async () => {
    const { runtime, db } = await runtimeWith('available');
    const heard: unknown[] = [];
    const listener = hints(db.name);
    listener.addEventListener('message', (event) => heard.push(event.data));
    await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await confirm(runtime);
    await runtime.eventsSettled();
    await vi.waitFor(() => {
      const types = new Set(heard.map((message) => (message as { type: string }).type));
      expect(types).toEqual(new Set(['ticket-changed', 'bank-changed']));
    });
    for (const message of heard) {
      expect(Object.keys(message as object).sort()).toEqual(
        (message as { type: string }).type === 'bank-changed'
          ? ['ticketId', 'type']
          : ['id', 'type'],
      );
    }
    expect(JSON.stringify(heard)).not.toContain('kettle');
  });
});

describe('a received hint (T-03-15)', () => {
  test('keeps only its type and a bounded ID, and anything else is no hint', () => {
    expect(parseHint({ type: 'ticket-changed', id: 'T1', text: 'Kettle arrived broken' })).toEqual({
      type: 'ticket-changed',
      id: 'T1',
    });
    expect(parseHint({ type: 'bank-changed', ticketId: 'T1', label: {} })).toEqual({
      type: 'bank-changed',
      ticketId: 'T1',
    });
    expect(parseHint({ type: 'bank-cleared', id: 'T1' })).toEqual({ type: 'bank-cleared' });
    expect(parseHint({ type: 'jobs-changed' })).toEqual({ type: 'jobs-changed' });
    for (const data of [
      null,
      'ticket-changed',
      [],
      { type: 'ticket-changed' },
      { type: 'ticket-changed', id: '' },
      { type: 'ticket-changed', id: 7 },
      { type: 'ticket-changed', id: 'x'.repeat(129) },
      { type: 'bank-changed', id: 'T1' },
      { type: 'run', id: 'T1' },
    ]) {
      expect(parseHint(data)).toBeNull();
    }
  });
});

// A charged-twice ticket Nano answers medium (its fields are in the text); the kettle ticket gets
// DEVICE. The cloud's urgency check says high, and its triage agrees with Nano, so only the urgency
// check comes back changed.
const STOVE =
  'Two charges for one stove\nHello, my card was charged twice for order NWO-30417 ($89.00). Please refund one charge.';
const BILLING: TriageAnswer = {
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-30417',
  product: '',
  customer_name: '',
  amount: '$89.00',
};
function cueAdapter(): ModelAdapter {
  return {
    kind: 'live',
    availability: async () => 'available',
    async generate(request, io) {
      if (request.tier === 'cloud' && io.permit?.ticketId !== request.ticketId) {
        throw new ModelCallError({
          tier: 'cloud',
          name: 'CloudPermitMissing',
          message: 'Cloud call requires a permit for this ticket',
        });
      }
      const stove = request.prompt.includes('charged twice');
      const text =
        request.task === 'urgency_check'
          ? '{"urgency":"high"}'
          : JSON.stringify(stove ? BILLING : DEVICE);
      return {
        text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 1,
        firstTextMs: 1,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
}

describe('Changed after review across tickets and pages (WORK-09, D-24, D-14)', () => {
  test.each([['this page'], ['another page, where A was never on screen']])(
    'A’s urgency raise lands after the agent moved on to B, through %s, and describes A',
    async (through) => {
      const online = { value: false };
      const visible = { value: true };
      const heard: string[] = [];
      const { runtime: first, db } = await runtimeWith('available', {
        adapter: cueAdapter(),
        online,
        visible,
        announce: (message) => heard.push(message),
      });
      const a = await first.startTicket({
        text: STOVE,
        source: { kind: 'paste' },
        localOnly: false,
      });
      expect(shown(first).urgencyState).toBe('high_unverified');
      // A's draft was copied within the dwell, so it isn't reviewed and its check still runs; the
      // Copy is on A's row before the Copy resolves (plan 03-13).
      expect(await first.copyDraft('Hello Grace, we’re looking into the two charges.')).toBe(true);
      // Plan 04-01 (D-24): with how much of the draft shown was changed and who drafted it.
      expect((await db.get('tickets', a))?.copies).toEqual([
        { at: expect.any(Number), counted: false, editRatio: expect.any(Number), tier: 'device' },
      ]);
      const b = await first.startTicket({
        text: TICKET,
        source: { kind: 'paste' },
        localOnly: false,
      });
      expect(shown(first).ticketId).toBe(b);

      online.value = true;
      if (through === 'this page') {
        first.runner.wake();
      } else {
        // This page is hidden now, so another tab drains the queue.
        visible.value = false;
        await runtimeWith('available', {
          reopen: db.name,
          adapter: cueAdapter(),
          online,
          announce: (message) => heard.push(message),
        });
      }
      await vi.waitFor(async () => expect(await loadReviewItems(db)).toHaveLength(1), {
        timeout: 3_000,
      });
      const [item] = await loadReviewItems(db);
      expect(item).toMatchObject({
        ticketId: a,
        kind: 'urgency_raise',
        identifier: 'Billing charge · NWO-30417',
        oldValues: { urgency: 'medium' },
        newValues: { urgency: 'high' },
        cue: 'charged twice',
        copied: true,
        dismissed: false,
      });
      expect(JSON.stringify(item)).not.toContain('kettle');
      // The page where A is no longer on screen lists it once the item lands.
      await vi.waitFor(() =>
        expect(first.reviewItems.value.map((shownItem) => shownItem.ticketId)).toEqual([a]),
      );
      expect(heard).toContain(
        'Urgency raised after a check: Billing charge · NWO-30417, Medium to High.',
      );
      // B stays on screen, untouched by A's late result.
      expect(shown(first).ticketId).toBe(b);
      expect(shown(first).urgencyState).toBe('as_answered');
    },
  );

  test('Dismiss change persists, and a failed dismissal keeps the item', async () => {
    const online = { value: false };
    const { runtime, db } = await runtimeWith('available', { adapter: cueAdapter(), online });
    await runtime.startTicket({ text: STOVE, source: { kind: 'paste' }, localOnly: false });
    online.value = true;
    runtime.runner.wake();
    await vi.waitFor(() => expect(runtime.reviewItems.value).toHaveLength(1));
    const [item] = runtime.reviewItems.value;
    if (item === undefined) throw new Error('expected the raise');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.close();
    expect(await runtime.dismissReview(`review:${item.ticketId}:${item.seq}`)).toBe(false);
    expect(runtime.reviewItems.value).toHaveLength(1);
    expect(logged.mock.calls.map((call) => call.join(' '))).toContain(
      'Ratchet: dismiss review item failed (InvalidStateError)',
    );
    const { runtime: reopened } = await runtimeWith('available', { reopen: db.name });
    await vi.waitFor(() => expect(reopened.reviewItems.value).toHaveLength(1));
    expect(await reopened.dismissReview(`review:${item.ticketId}:${item.seq}`)).toBe(true);
    expect(reopened.reviewItems.value).toEqual([]);
    // A page opened later loads the items at boot: the dismissed one is gone.
    const { runtime: again } = await runtimeWith('available', { reopen: db.name });
    expect(again.reviewItems.value).toEqual([]);
    expect(await loadReviewItems(again.db)).toEqual([]);
  });
});

// The real clock, moved forward on demand: the probe's once-a-second limit reads it, and every sleep
// stays real.
function shiftedClock() {
  const real = createRealClock();
  let offset = 0;
  return {
    now: () => real.now() + offset,
    sleep: (ms: number, signal?: AbortSignal) => real.sleep(ms, signal),
    advance(ms: number) {
      offset += ms;
    },
  };
}

// The streaming adapter with on-device AI the test moves: availability reads `state`, and the live
// adapter's consented download reports progress through `report` and settles with `gate`.
function onDeviceAdapter(start: Availability) {
  const state = { availability: start };
  const { adapter: streaming } = streamingAdapter('unavailable');
  let gate = Promise.withResolvers<void>();
  const progress: { report?: (loaded: number) => void } = {};
  const initializeDeviceModel = vi.fn((onProgress: (loaded: number) => void) => {
    progress.report = onProgress;
    return gate.promise;
  });
  const adapter: RuntimeAdapter = {
    ...streaming,
    availability: async () => state.availability,
    initializeDeviceModel,
  };
  return {
    adapter,
    state,
    progress,
    initializeDeviceModel,
    gate: () => gate,
    nextGate() {
      gate = Promise.withResolvers<void>();
    },
  };
}

async function metaValue(db: IDBPDatabase<RatchetDB>, key: string): Promise<unknown> {
  return (await db.get('meta', key))?.value;
}

function stateOf(runtime: WorkspaceRuntime) {
  return onDeviceState({
    ...runtime.onDevice.value,
    availability: runtime.availability.value,
    now: runtime.clock.now(),
  });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('honest probing (D-26)', () => {
  test('availability is read on boot, and never more than once a second', async () => {
    const clock = shiftedClock();
    const nano = onDeviceAdapter('downloadable');
    const probe = vi.spyOn(nano.adapter, 'availability');
    const { runtime } = await runtimeWith('available', { adapter: nano.adapter, clock });
    await vi.waitFor(() => expect(runtime.availability.value).toBe('downloadable'));
    expect(probe).toHaveBeenCalledTimes(1);
    await runtime.probeAvailability();
    await runtime.probeAvailability();
    expect(probe).toHaveBeenCalledTimes(1);
    clock.advance(1_000);
    nano.state.availability = 'available';
    await runtime.probeAvailability();
    expect(probe).toHaveBeenCalledTimes(2);
    expect(runtime.availability.value).toBe('available');
  });

  test('each new ticket reads it again', async () => {
    const clock = shiftedClock();
    const nano = onDeviceAdapter('available');
    const { runtime } = await runtimeWith('available', { adapter: nano.adapter, clock });
    await vi.waitFor(() => expect(runtime.availability.value).toBe('available'));
    // The boot probe has finished (a probe already running is joined, never repeated).
    await runtime.probeAvailability();
    clock.advance(1_000);
    nano.state.availability = 'unavailable';
    await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    expect(runtime.availability.value).toBe('unavailable');
  });

  test('a page that becomes visible reads it again; a hidden one does not', async () => {
    const clock = shiftedClock();
    const visibility = new EventTarget();
    const visible = { value: true };
    const nano = onDeviceAdapter('downloadable');
    const { runtime } = await runtimeWith('available', {
      adapter: nano.adapter,
      clock,
      visibility,
      visible,
    });
    await vi.waitFor(() => expect(runtime.availability.value).toBe('downloadable'));
    await runtime.probeAvailability();
    clock.advance(1_000);
    nano.state.availability = 'available';
    visible.value = false;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(runtime.availability.value).toBe('downloadable');
    visible.value = true;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(runtime.availability.value).toBe('available'));
  });
});

describe('the consented download (ONB-02, D-27)', () => {
  test('starts inside the click, records its owner, says each milestone once and ends ready', async () => {
    const said: string[] = [];
    const nano = onDeviceAdapter('downloadable');
    const { runtime, db } = await runtimeWith('available', {
      adapter: nano.adapter,
      announce: (message) => said.push(message),
    });
    await vi.waitFor(() => expect(runtime.availability.value).toBe('downloadable'));
    const running = runtime.enableOnDevice();
    expect(nano.initializeDeviceModel).toHaveBeenCalledOnce();
    expect(stateOf(runtime).id).toBe('O5');
    // A second click while it runs starts nothing (edge ONB-02 concurrency).
    expect(runtime.enableOnDevice()).toBe(running);
    expect(nano.initializeDeviceModel).toHaveBeenCalledOnce();
    await vi.waitFor(async () =>
      expect(await metaValue(db, DOWNLOAD_OWNER_KEY)).toMatchObject({ surface: 'tab' }),
    );
    for (const loaded of [0, 0.1, 0.3, 0.3, 0.6, 0.8, 1]) nano.progress.report?.(loaded);
    expect(stateOf(runtime).id).toBe('O6');
    nano.state.availability = 'available';
    nano.gate().resolve();
    await running;
    expect(stateOf(runtime).id).toBe('O11');
    expect(runtime.onDevice.value).toMatchObject({ startedHere: false, error: false });
    await vi.waitFor(async () => expect(await metaValue(db, DOWNLOAD_OWNER_KEY)).toBeUndefined());
    expect(said).toEqual([
      'Downloading on-device AI.',
      'Downloading on-device AI: 25%',
      'Downloading on-device AI: 50%',
      'Downloading on-device AI: 75%',
      'Downloading on-device AI: 100%',
      'Almost done. Chrome is unpacking the model.',
      'On-device AI ready. Nano starts practicing on your next ticket.',
    ]);
  });

  test('a stopped download says so, and the next click tries again', async () => {
    const nano = onDeviceAdapter('downloadable');
    const { runtime, db } = await runtimeWith('available', { adapter: nano.adapter });
    await vi.waitFor(() => expect(runtime.availability.value).toBe('downloadable'));
    const running = runtime.enableOnDevice();
    nano.gate().reject(new DOMException('The download stopped.', 'NetworkError'));
    await running;
    expect(stateOf(runtime).id).toBe('O10');
    await vi.waitFor(async () => expect(await metaValue(db, DOWNLOAD_OWNER_KEY)).toBeUndefined());
    nano.nextGate();
    void runtime.enableOnDevice();
    expect(nano.initializeDeviceModel).toHaveBeenCalledTimes(2);
    expect(stateOf(runtime).id).toBe('O5');
  });

  test('another page sees the download under way from its owner record (O7)', async () => {
    const nano = onDeviceAdapter('downloadable');
    const { runtime: tab, db } = await runtimeWith('available', { adapter: nano.adapter });
    const other = onDeviceAdapter('downloadable');
    const { runtime: panel } = await runtimeWith('available', {
      reopen: db.name,
      adapter: other.adapter,
      surface: 'panel',
    });
    await vi.waitFor(() => expect(panel.availability.value).toBe('downloadable'));
    expect(stateOf(panel).id).toBe('O4');
    void tab.enableOnDevice();
    await vi.waitFor(() => expect(panel.onDevice.value.owner).toMatchObject({ surface: 'tab' }));
    expect(stateOf(panel).id).toBe('O7');
    expect(other.initializeDeviceModel).not.toHaveBeenCalled();
  });
});

describe('what this device keeps about on-device AI', () => {
  test('"Keep using the cloud" is kept on this device and hides only the Workspace card', async () => {
    const { runtime, db } = await runtimeWith('downloadable');
    await vi.waitFor(() => expect(runtime.availability.value).toBe('downloadable'));
    await runtime.keepUsingCloud();
    expect(await metaValue(db, 'pref:hideConsent')).toBe(true);
    expect(stateOf(runtime)).toEqual({ id: 'O4', inWorkspace: false });
    const { runtime: later } = await runtimeWith('downloadable', { reopen: db.name });
    expect(later.onDevice.value.hiddenInWorkspace).toBe(true);
  });

  test('a model that was available and reads downloadable again is removed (O9)', async () => {
    const { runtime, db } = await runtimeWith('available', {
      adapter: onDeviceAdapter('available').adapter,
    });
    await vi.waitFor(() => expect(runtime.availability.value).toBe('available'));
    await vi.waitFor(async () => expect(await metaValue(db, 'ondevice:wasAvailable')).toBe(true));
    const { runtime: later } = await runtimeWith('available', {
      reopen: db.name,
      adapter: onDeviceAdapter('downloadable').adapter,
    });
    await vi.waitFor(() => expect(later.availability.value).toBe('downloadable'));
    expect(stateOf(later).id).toBe('O9');
  });
});

// Warm-up (plan 03-10; D-16, ROUTE-09): an available model is warmed when the runtime opens and
// again on a return after 5 minutes without a device call. The facts say warming until it settles
// (O3, the strip's "Warming up on-device AI…"), and warmup:last keeps the cold time and the next
// triage's first text for Settings, the live check and the README.
function warmingAdapter(start: Availability = 'available') {
  const nano = onDeviceAdapter(start);
  let gate = Promise.withResolvers<{ latencyMs: number } | null>();
  const warm = vi.fn(() => gate.promise);
  const adapter: RuntimeAdapter = { ...nano.adapter, warm };
  return {
    adapter,
    state: nano.state,
    warm,
    settle(value: { latencyMs: number } | null) {
      gate.resolve(value);
      gate = Promise.withResolvers();
    },
  };
}

describe('the warm-up (D-16, ROUTE-09)', () => {
  test('an available model is warmed on open; warming until it settles, then warmup:last keeps its time and the next triage’s first text', async () => {
    const nano = warmingAdapter();
    const { runtime, db } = await runtimeWith('available', { adapter: nano.adapter });
    await vi.waitFor(() => expect(runtime.onDevice.value.warming).toBe(true));
    expect(nano.warm).toHaveBeenCalledOnce();
    expect(stateOf(runtime)).toEqual({ id: 'O3', inWorkspace: false });
    nano.settle({ latencyMs: 15_200 });
    await vi.waitFor(() => expect(runtime.onDevice.value.warming).toBe(false));
    expect(stateOf(runtime).id).toBe('O2');
    await vi.waitFor(async () =>
      expect(await metaValue(db, 'warmup:last')).toMatchObject({
        coldMs: 15_200,
        warmFirstTextMs: null,
        at: expect.any(Number),
      }),
    );
    // The streaming adapter's device call reports its first text 1 ms in.
    await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await vi.waitFor(async () =>
      expect(await metaValue(db, 'warmup:last')).toMatchObject({
        coldMs: 15_200,
        warmFirstTextMs: 1,
      }),
    );
  });

  test('no warm-up without an available model, or with an adapter that can’t warm', async () => {
    const downloadable = warmingAdapter('downloadable');
    const { runtime } = await runtimeWith('available', { adapter: downloadable.adapter });
    await vi.waitFor(() => expect(runtime.availability.value).toBe('downloadable'));
    await settle();
    expect(downloadable.warm).not.toHaveBeenCalled();
    expect(runtime.onDevice.value.warming ?? false).toBe(false);

    const plain = onDeviceAdapter('available');
    const { runtime: other, db } = await runtimeWith('available', { adapter: plain.adapter });
    await vi.waitFor(() => expect(other.availability.value).toBe('available'));
    await settle();
    expect(other.onDevice.value.warming ?? false).toBe(false);
    expect(await metaValue(db, 'warmup:last')).toBeUndefined();
  });

  test('a warm-up that does not run (the lane or the lock is busy) records nothing', async () => {
    const nano = warmingAdapter();
    const { runtime, db } = await runtimeWith('available', { adapter: nano.adapter });
    await vi.waitFor(() => expect(nano.warm).toHaveBeenCalledOnce());
    nano.settle(null);
    await vi.waitFor(() => expect(runtime.onDevice.value.warming).toBe(false));
    await settle();
    expect(await metaValue(db, 'warmup:last')).toBeUndefined();
  });

  test('a page visible again after 5 minutes without a device call warms again; sooner it does not', async () => {
    const clock = shiftedClock();
    const visibility = new EventTarget();
    const visible = { value: true };
    const nano = warmingAdapter();
    const { runtime } = await runtimeWith('available', {
      adapter: nano.adapter,
      clock,
      visibility,
      visible,
    });
    await vi.waitFor(() => expect(nano.warm).toHaveBeenCalledOnce());
    nano.settle({ latencyMs: 900 });
    await vi.waitFor(() => expect(runtime.onDevice.value.warming).toBe(false));
    const back = async () => {
      visible.value = false;
      visibility.dispatchEvent(new Event('visibilitychange'));
      visible.value = true;
      visibility.dispatchEvent(new Event('visibilitychange'));
      await settle();
    };
    clock.advance(4 * 60_000);
    await back();
    expect(nano.warm).toHaveBeenCalledOnce();
    clock.advance(60_000);
    await back();
    await vi.waitFor(() => expect(nano.warm).toHaveBeenCalledTimes(2));
    nano.settle({ latencyMs: 700 });
    await vi.waitFor(() => expect(runtime.onDevice.value.warming).toBe(false));
  });
});

// The live time to category (the user's decision of 2026-11-22): each on-device call that completed
// its category adds its time to meta latency:category, numbers only.
describe('the live time to category', () => {
  test('a device call that completed its category records its time; the next adds another', async () => {
    const { runtime, db } = await runtimeWith('available');
    await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await drafted(runtime);
    const first = shown(runtime).device.categoryMs;
    expect(first).toEqual(expect.any(Number));
    await vi.waitFor(async () => expect(await metaValue(db, 'latency:category')).toEqual([first]));

    await runtime.startTicket({
      text: `${TICKET} Again.`,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await drafted(runtime);
    const second = shown(runtime).device.categoryMs;
    await vi.waitFor(async () =>
      expect(await metaValue(db, 'latency:category')).toEqual([first, second]),
    );
  });

  test('a browser without Nano records nothing', async () => {
    const { runtime, db } = await runtimeWith('unavailable');
    await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await drafted(runtime);
    expect(shown(runtime).device.started).toBe(false);
    expect(await metaValue(db, 'latency:category')).toBeUndefined();
  });
});

// Text retention (plan 03-10; D-13): a ticket's text leaves the device once it is finalized, no
// job needs it and no surface shows it: checked after a finalize, after the surface's current
// ticket changes, after a job commit or a drain of the queue, and at boot.
describe('text retention (D-13)', () => {
  // A check row for the ticket, as another page's queue keeps it: leased elsewhere, or queued.
  function checkRow(ticketId: string, state: 'leased' | 'queued') {
    return {
      id: `${ticketId}:cue`,
      ticketId,
      kind: 'cue',
      lane: 'cloud',
      revision: 1,
      state,
      notBefore: state === 'leased' ? Number.MAX_SAFE_INTEGER : 0,
      createdAt: 0,
      attempts: 0,
      owner: state === 'leased' ? 'another-page' : null,
      fence: 1,
      lastError: null,
    };
  }

  test('a confirmed ticket keeps its text while it is current, and loses it once the agent moves on', async () => {
    const { runtime, db } = await runtimeWith('unavailable');
    const store = createIdbTicketStore(db, runtime.clock);
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await confirm(runtime);
    await runtime.eventsSettled(id);
    await settle();
    expect(await store.ticket(id)).toMatchObject({ text: TICKET, purged: false });
    runtime.newTicket();
    await vi.waitFor(async () =>
      expect(await store.ticket(id)).toMatchObject({ text: '', purged: true }),
    );
    const row = await store.ticket(id);
    expect(row?.routing?.cleaned).toBe('');
    expect(row?.routing?.input.text).toBe('');
    expect(row?.events.map((event) => event.type)).toContain('finalized');
    await vi.waitFor(() => expect(runtime.recent.value[0]).toMatchObject({ id, removed: true }));
  });

  // T-03-48: two tabs share one current:tab record, so the surfaces' records alone would let a
  // second tab make the first tab's reviewed ticket lose its text while the first tab still shows
  // it. Each page's shown-ticket lock keeps it until no page shows it.
  test('a ticket another tab still shows keeps its text when this tab moves on; it goes once no tab shows it', async () => {
    const { runtime: first, db } = await runtimeWith('unavailable');
    const store = createIdbTicketStore(db, first.clock);
    const id = await first.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await confirm(first);
    await first.eventsSettled(id);
    // A second tab opens on the same surface, shows the same current ticket, then starts another,
    // so current:tab names the second tab's new ticket.
    const { runtime: second } = await runtimeWith('unavailable', { reopen: db.name });
    expect(shown(second).ticketId).toBe(id);
    await second.startTicket({
      text: 'Wrong size\nHi, the boots I ordered are a size too small.',
      source: { kind: 'paste' },
      localOnly: false,
    });
    await second.eventsSettled();
    await settle();
    expect(await store.ticket(id)).toMatchObject({ text: TICKET, purged: false });
    // The first tab moves on too: no page shows the ticket, so its text goes.
    first.newTicket();
    await vi.waitFor(async () =>
      expect(await store.ticket(id)).toMatchObject({ text: '', purged: true }),
    );
  });

  test('a ticket not yet reviewed keeps its text after the agent moves on', async () => {
    const { runtime, db } = await runtimeWith('unavailable');
    const store = createIdbTicketStore(db, runtime.clock);
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    runtime.newTicket();
    await runtime.eventsSettled();
    await settle();
    expect(await store.ticket(id)).toMatchObject({ text: TICKET, purged: false });
  });

  test('a ticket a job still needs keeps its text; once the job is gone, the next boot removes it', async () => {
    const { runtime, db } = await runtimeWith('unavailable');
    const store = createIdbTicketStore(db, runtime.clock);
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await confirm(runtime);
    await db.put('jobs', checkRow(id, 'leased'));
    runtime.newTicket();
    await runtime.eventsSettled();
    await settle();
    expect(await store.ticket(id)).toMatchObject({ text: TICKET, purged: false });
    await db.delete('jobs', `${id}:cue`);
    await runtimeWith('unavailable', { reopen: db.name });
    await vi.waitFor(async () =>
      expect(await store.ticket(id)).toMatchObject({ text: '', purged: true }),
    );
  });

  // Code review CR-02: the purge runs when the agent moves on, and work for the ticket may still be
  // running in this page then: its draft streaming, or Nano's practice sample on a cloud answer.
  // That work writes on into the row, and its state in this page's router still holds the text.
  // The row must take no text back, and the router must let the ticket go once the work ends, so a
  // Regenerate on the reopened ticket has no text to send.
  const GRACE = 'Hello Grace, we are sorry your kettle arrived broken.';
  function heldAdapter(held: (request: ModelRequest) => boolean) {
    const base = streamingAdapter('available');
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waiting: ModelRequest[] = [];
    const adapter: ModelAdapter = {
      ...base.adapter,
      async generate(request, io) {
        if (!held(request)) return base.adapter.generate(request, io);
        base.calls.push(request);
        waiting.push(request);
        // A draft's first piece streams before the agent moves on; the rest comes after.
        if (request.task === 'draft') io.onText?.('Hello Grace, ', 1);
        await released;
        const text = request.task === 'draft' ? GRACE : JSON.stringify(DEVICE);
        if (request.task === 'draft') io.onText?.(text.slice('Hello Grace, '.length), 2);
        return {
          text,
          source: request.tier === 'device' ? 'on_device' : 'in_cloud',
          latencyMs: 2,
          firstTextMs: 1,
          finishReason: 'STOP',
          usage: null,
        };
      },
    };
    return { adapter, calls: base.calls, waiting, release: () => release() };
  }

  // The purged row holds none of the ticket's or the draft's text; the labels stay.
  async function expectNoText(db: IDBPDatabase<RatchetDB>, id: string) {
    const row = await createIdbTicketStore(db, createRealClock()).ticket(id);
    expect(row).toMatchObject({ text: '', purged: true });
    expect(row?.routing?.input.text).toBe('');
    expect(row?.routing?.cleaned).toBe('');
    const stored = JSON.stringify(row);
    expect(stored).not.toContain('kettle arrived cracked');
    expect(stored).not.toContain('Grace');
  }

  // Reopened from Recent, a Regenerate finds nothing to draft from: no cloud call goes out.
  async function expectNothingToRegenerate(
    runtime: WorkspaceRuntime,
    calls: readonly ModelRequest[],
    id: string,
  ) {
    const before = calls.length;
    await runtime.openTicket(id);
    await runtime.regenerateDraft();
    await runtime.eventsSettled();
    expect(calls.slice(before)).toEqual([]);
  }

  test('Confirm, then New ticket while the draft still streams: no text comes back, and the router lets it go (CR-02)', async () => {
    const model = heldAdapter((request) => request.task === 'draft');
    const { runtime, db } = await runtimeWith('available', { adapter: model.adapter });
    const store = createIdbTicketStore(db, runtime.clock);
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await vi.waitFor(() => expect(model.waiting).toHaveLength(1));
    await confirm(runtime);
    runtime.newTicket();
    await vi.waitFor(async () => expect((await store.ticket(id))?.purged).toBe(true));
    model.release();
    await vi.waitFor(async () => expect((await store.ticket(id))?.routing?.draft).toBeDefined());
    await runtime.eventsSettled();
    await settle();
    await expectNoText(db, id);
    expect((await store.ticket(id))?.events.map((event) => event.type)).toContain('draft.done');
    await expectNothingToRegenerate(runtime, model.calls, id);
  });

  test('Confirm, then New ticket while Nano’s practice sample still runs: no text comes back, and the router lets it go (CR-02)', async () => {
    const model = heldAdapter((request) => request.tier === 'device' && request.task === 'triage');
    const { runtime, db } = await runtimeWith('available', { adapter: model.adapter });
    const store = createIdbTicketStore(db, runtime.clock);
    const triaged = runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    // The cloud answers while Nano still practices, and its draft follows.
    await drafted(runtime);
    const id = shown(runtime).ticketId;
    expect(model.waiting).toHaveLength(1);
    await confirm(runtime);
    runtime.newTicket();
    await vi.waitFor(async () => expect((await store.ticket(id))?.purged).toBe(true));
    model.release();
    await triaged;
    await runtime.eventsSettled();
    await settle();
    await expectNoText(db, id);
    expect((await store.ticket(id))?.events.map((event) => event.type)).toContain('device.done');
    await expectNothingToRegenerate(runtime, model.calls, id);
  });

  test('a job the queue drops for a finished ticket lets its text go after the drain', async () => {
    const { runtime, db } = await runtimeWith('unavailable');
    const store = createIdbTicketStore(db, runtime.clock);
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await confirm(runtime);
    // Queued while this page is busy elsewhere: the next claim finds the ticket finalized.
    await db.put('jobs', checkRow(id, 'leased'));
    runtime.newTicket();
    await runtime.eventsSettled();
    await settle();
    expect(await store.ticket(id)).toMatchObject({ text: TICKET, purged: false });
    await db.put('jobs', checkRow(id, 'queued'));
    runtime.runner.wake();
    await vi.waitFor(async () =>
      expect(await store.ticket(id)).toMatchObject({ text: '', purged: true }),
    );
    expect(await db.get('jobs', `${id}:cue`)).toBeUndefined();
  });
});

// Code review WR-06: Remote Config's values usually land after the runtime is built. The trust
// window follows the policy as it is now, as the router's other values do.
test('the trust store reads the policy’s window as it is now, not as it was at boot', async () => {
  const bundled = bundledPolicy();
  const live = { ...bundled.snapshot() };
  const { runtime } = await runtimeWith('unavailable', {
    policy: { ...bundled, snapshot: () => live },
  });
  const key = runtime.versionKeys.triage;
  for (const [index, agree] of [true, false, true].entries()) {
    await runtime.stores.trust.apply('triage', key, {
      ticketId: `T${index}`,
      category: 'refund_request',
      agree,
      at: index,
    });
  }
  expect(await runtime.stores.trust.snapshot('triage', key)).toMatchObject({ n: 3 });
  live.window = 2;
  expect(await runtime.stores.trust.snapshot('triage', key)).toMatchObject({ n: 2, agree: 1 });
});

// A team data port that holds one policy document and tells its listener each time it changes.
function policyPort() {
  const docs = new Map<string, DocData>();
  const listeners = new Map<string, (data: DocData | null) => void>();
  const port: TeamDataPort = {
    get: async (path) => docs.get(path) ?? null,
    query: async () => [],
    async commit(ops) {
      for (const op of ops) {
        if (op.op === 'delete') docs.delete(op.path);
        else
          docs.set(
            op.path,
            Object.fromEntries(
              Object.entries(op.data).map(([key, value]) => [
                key,
                typeof value === 'object' && value !== null ? Date.now() : value,
              ]),
            ),
          );
        listeners.get(op.path)?.(docs.get(op.path) ?? null);
      }
    },
    listen(path, next) {
      listeners.set(path, next);
      queueMicrotask(() => next(docs.get(path) ?? null));
      return () => listeners.delete(path);
    },
    listenQuery: () => () => {},
    newId: () => 'TeamAutoId0000000001',
  };
  return port;
}

// Plan 04-04's tracer, below the UI (D-29, D-31, DASH-03): the lead saves trust needed 95% for the
// sandbox; the team layer hears the document, and the next ticket the runtime starts routes on a
// snapshot that holds 0.95, while the ticket before it kept its own.
test('a lead’s saved trust needed reaches the next ticket’s routing snapshot', async () => {
  const port = policyPort();
  const uid = 'leadUid'.padEnd(28, '0');
  const layer = await createTeamPolicyLayer({ db: await database() });
  layer.attach({
    session: signal({ kind: 'ready', uid, isAnonymous: true, displayName: null }),
    current: signal({ teamId: uid, name: 'Sandbox', sandbox: true, role: 'lead', since: 1 }),
    data: async () => port,
  });
  const { runtime } = await runtimeWith('unavailable', {
    policy: withTeamPolicy(bundledPolicy(), layer),
  });
  const before = await runtime.startTicket({
    text: TICKET,
    source: { kind: 'paste' },
    localOnly: false,
  });
  expect((await runtime.stores.tickets.ticket(before))?.routing?.policy.tau).toBe(0.9);

  await saveTeamPolicy(port, uid, uid, { tau: 0.95, shadowRate: 0.2, window: 200 });
  await vi.waitFor(() => expect(runtime.policy.snapshot().tau).toBe(0.95));
  expect(runtime.policy.sources().trust_tau).toBe('team');
  const after = await runtime.startTicket({
    text: TICKET,
    source: { kind: 'paste' },
    localOnly: false,
  });
  expect((await runtime.stores.tickets.ticket(after))?.routing?.policy.tau).toBe(0.95);
  expect((await runtime.stores.tickets.ticket(before))?.routing?.policy.tau).toBe(0.9);
});

describe('the draft on the row (plan 03-13; D-02, UI-SPEC W11)', () => {
  test('a draft edit is kept 500 ms after the last change, and a write that fails names its ticket until one lands (E11)', async () => {
    const { runtime, db } = await runtimeWith('available');
    await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await drafted(runtime);
    const id = shown(runtime).ticketId;
    const store = createIdbTicketStore(db, runtime.clock);
    runtime.editDraft('First edit');
    runtime.editDraft('Second edit');
    expect((await store.ticket(id))?.draftEdit).toBeNull();
    await vi.waitFor(async () => expect((await store.ticket(id))?.draftEdit).toBe('Second edit'));

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const save = runtime.stores.tickets.saveDraftEdit;
    runtime.stores.tickets.saveDraftEdit = async () => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    runtime.editDraft('Third edit');
    await vi.waitFor(() => expect(runtime.draftEditFailed.value).toBe(id));
    runtime.stores.tickets.saveDraftEdit = save;
    runtime.editDraft('Fourth edit');
    await vi.waitFor(() => expect(runtime.draftEditFailed.value).toBeNull());
    expect((await store.ticket(id))?.draftEdit).toBe('Fourth edit');
  });

  test('a new ticket writes a pending edit at once, to the ticket it was made on', async () => {
    const { runtime, db } = await runtimeWith('available');
    const first = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await drafted(runtime);
    runtime.editDraft('Edited before moving on');
    runtime.newTicket();
    await runtime.eventsSettled();
    expect((await createIdbTicketStore(db, runtime.clock).ticket(first))?.draftEdit).toBe(
      'Edited before moving on',
    );
  });

  test('a streaming draft’s pieces are stored together, in order', async () => {
    const { runtime } = await runtimeWith('available');
    const emitted: string[] = [];
    runtime.onEvent((event) => {
      if (event.type === 'draft.delta') emitted.push(event.text);
    });
    await runtime.startTicket({ text: TICKET, source: { kind: 'paste' }, localOnly: false });
    await drafted(runtime);
    const row = await runtime.stores.tickets.ticket(shown(runtime).ticketId);
    const stored = (row?.events ?? []).flatMap((event) =>
      event.type === 'draft.delta' ? [event.text] : [],
    );
    expect(emitted.length).toBeGreaterThan(3);
    expect(stored.length).toBeLessThan(emitted.length);
    expect(stored.join('')).toBe(emitted.join(''));
  });
});

describe('Copy history (plan 03-13; D-19, D-24, UI-SPEC W11, W12)', () => {
  test('every Copy is on the row before Copy resolves, and a reopened page shows it', async () => {
    const written: string[] = [];
    const { runtime, db } = await runtimeWith('available', {
      clipboard: { writeText: async (text) => void written.push(text) },
    });
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await drafted(runtime);
    expect(await runtime.copyDraft('The draft, as copied')).toBe(true);
    expect(written).toEqual(['The draft, as copied']);
    // Within the dwell: kept, not counted, and the ticket isn't reviewed (D-19, W12). Plan 04-01
    // (D-24): the draft's numbers come with it.
    expect((await createIdbTicketStore(db, runtime.clock).ticket(id))?.copies).toEqual([
      { at: expect.any(Number), counted: false, editRatio: expect.any(Number), tier: 'cloud' },
    ]);
    expect(shown(runtime).finalized).toBeNull();
    const { runtime: reopened } = await runtimeWith('available', { reopen: db.name });
    expect(shown(reopened).copies).toEqual([{ at: expect.any(Number), counted: false }]);
  });

  test('a clipboard that refuses the text records nothing, and a copy by hand then counts as Copy', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { runtime, db } = await runtimeWith('available', {
      clipboard: {
        writeText: async () => {
          throw new DOMException('Write permission denied.', 'NotAllowedError');
        },
      },
    });
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await drafted(runtime);
    expect(await runtime.copyDraft('The draft')).toBe(false);
    const store = createIdbTicketStore(db, runtime.clock);
    expect((await store.ticket(id))?.copies).toEqual([]);
    await runtime.copiedByHand('The draft');
    expect((await store.ticket(id))?.copies).toEqual([
      { at: expect.any(Number), counted: false, editRatio: expect.any(Number), tier: 'cloud' },
    ]);
    expect(shown(runtime).copies).toHaveLength(1);
  });

  // Plan 04-01 (D-24): the team counts' draft numbers are measured at the Copy, between the draft
  // the card showed and what the agent copied, and kept as numbers, never as text.
  test('a Copy keeps the word edit ratio between the shown draft and the copied text, and its tier', async () => {
    const { runtime, db } = await runtimeWith('available', {
      clipboard: { writeText: async () => {} },
    });
    const id = await runtime.startTicket({
      text: TICKET,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await drafted(runtime);
    const draft = shown(runtime).draft;
    const text = draft?.text ?? '';
    expect(text).not.toBe('');
    const edited = `${text} Thanks again.`;
    expect(await runtime.copyDraft(text)).toBe(true);
    expect(await runtime.copyDraft(edited)).toBe(true);
    const copies = (await createIdbTicketStore(db, runtime.clock).ticket(id))?.copies ?? [];
    expect(copies.map((copy) => [copy.editRatio, copy.tier])).toEqual([
      [0, draft?.tier],
      [wordEditRatio(text, edited), draft?.tier],
    ]);
    expect(copies[1]?.editRatio).toBeGreaterThan(0);
    // Numbers and the tier only: nothing from the draft's text is on the record.
    expect(JSON.stringify(copies)).not.toContain('Thanks');
  });
});

describe('Local only turned on mid-ticket (plan 03-13; D-23, WORK-07)', () => {
  test('the current ticket turns Local only: its queued checks go, nothing is sent, and a reopened page shows when', async () => {
    const online = { value: false };
    const { runtime, db } = await runtimeWith('available', { adapter: cueAdapter(), online });
    const id = await runtime.startTicket({
      text: STOVE,
      source: { kind: 'paste' },
      localOnly: false,
    });
    await runtime.eventsSettled();
    // Offline: the urgency check (and the double-check of an unverified answer) wait in the queue.
    expect((await runtime.jobs.counts(runtime.clock.now())).waiting).toBeGreaterThan(0);
    await runtime.makeLocalOnly();
    expect(shown(runtime)).toMatchObject({ localOnly: true, localOnlySince: expect.any(Number) });
    expect(shown(runtime).checks).toEqual({});
    expect((await runtime.jobs.counts(runtime.clock.now())).waiting).toBe(0);
    const store = createIdbTicketStore(db, runtime.clock);
    const row = await store.ticket(id);
    expect(row?.localOnlySince).toBe(shown(runtime).localOnlySince);
    expect(row?.routing?.input.localOnly).toBe(true);

    // Back online, nothing runs for it, and nothing is sent.
    online.value = true;
    runtime.runner.wake();
    await runtime.runner.idle();
    await runtime.eventsSettled();
    expect(await store.sends(id)).toEqual([]);
    expect(shown(runtime).urgencyState).toBe('high_unverified');

    // Turning it on again changes nothing; a reopened page shows it Local only from then.
    await runtime.makeLocalOnly();
    expect((await store.ticket(id))?.localOnlySince).toBe(row?.localOnlySince);
    const { runtime: reopened } = await runtimeWith('available', { reopen: db.name });
    expect(shown(reopened)).toMatchObject({
      localOnly: true,
      localOnlySince: row?.localOnlySince,
    });
  });
});
