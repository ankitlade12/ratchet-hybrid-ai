import {
  bankEntryFor,
  createRealClock,
  type ModelAdapter,
  sha256Hex,
  type TriageAnswer,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createIdbExampleStore } from '../adapters/examples-store.ts';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTrustStore } from '../adapters/trust-store.ts';
import { bundledPolicy } from '../platform/policy-source.ts';
import { bundledVersionKeys } from '../platform/version-keys.ts';
import { bankActions } from './bank-actions.ts';
import { createWorkspaceRuntime, type WorkspaceRuntime } from './runtime.ts';
import { NOTICE_PREFIX, trustNotices } from './trust-notices.ts';

// The agent's example bank controls across open pages (BANK-03, D-17, D-18): two runtimes on one
// database and one channel name are two Ratchet contexts on one storage partition, a tab and the
// side panel. Clearing in one empties that page's index at once, and the other's once the
// type-only bank-cleared hint arrives.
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
  trustNotices.value = [];
  vi.restoreAllMocks();
});

const LABEL: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'kettle',
  customer_name: '',
  amount: '',
};
const SEEDS = [
  ['seed-lamp', 'Lamp arrived broken. The glass shade of my desk lamp arrived cracked.'],
  ['seed-mugs', 'Mug set arrived damaged. Two of the four mugs arrived chipped and cracked.'],
  ['seed-tent', 'Tent pole arrived broken. The tent arrived with a cracked pole.'],
] as const;
const QUERY = 'my kettle arrived cracked and broken';

// No ticket runs in these tests: a browser without Nano, whose cloud is never called.
const IDLE: ModelAdapter = {
  kind: 'live',
  availability: async () => 'unavailable',
  generate: () => Promise.reject(new Error('no call expected')),
};

async function database(name: string) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}

async function seeded(name: string) {
  const examples = createIdbExampleStore(await database(name));
  for (const [ticketId, cleaned] of SEEDS) {
    await examples.upsert(
      bankEntryFor({
        ticketId,
        cleaned,
        label: LABEL,
        source: 'agent',
        version: 'seed',
        flagged: false,
        at: 1,
      }),
    );
  }
}

async function context(name: string): Promise<WorkspaceRuntime> {
  const db = await database(name);
  const policy = bundledPolicy();
  const browser = { chromeMajor: '157', browserBrand: 'Google Chrome' };
  const teacherModelId = policy.snapshot().cloudModelId;
  const { promptVersion, versionKeys } = bundledVersionKeys({ teacherModelId, ...browser });
  const channel = new BroadcastChannel(`ratchet-${name}`);
  channels.push(channel);
  const runtime = await createWorkspaceRuntime({
    db,
    adapter: IDLE,
    policy,
    clock: createRealClock(),
    rng: { next: () => 0.99 },
    hash: sha256Hex,
    versionKeys,
    versionParts: { teacherModelId, ...browser, promptVersion },
    online: () => true,
    adapterKind: 'live',
    surface: 'tab',
    channel,
    isVisible: () => true,
    announce: () => {},
  });
  runtimes.push(runtime);
  return runtime;
}

async function twoContexts() {
  const name = `bank-actions-${crypto.randomUUID()}`;
  await seeded(name);
  return { name, a: await context(name), b: await context(name) };
}

describe('clearing the example bank in every open context (D-18)', () => {
  test('clearing in A empties A’s index at once, and B’s once the bank-cleared hint arrives', async () => {
    const { a, b } = await twoContexts();
    expect(b.bankIndex.retriever.topK(QUERY, 'X')).toHaveLength(3);
    expect(await bankActions(a).clear()).toEqual({ kind: 'cleared', count: 3 });
    expect(a.bankIndex.size()).toBe(0);
    expect(a.bankIndex.retriever.topK(QUERY, 'X')).toEqual([]);
    await vi.waitFor(() => expect(b.bankIndex.size()).toBe(0));
    expect(b.bankIndex.retriever.topK(QUERY, 'X')).toEqual([]);
    expect(await b.stores.examples.size()).toBe(0);
  });

  test('trust under this page’s keys restarts at n = 0, and the bank-cleared notice is kept and shown', async () => {
    const { a } = await twoContexts();
    const trust = createIdbTrustStore(a.db, { window: 200 });
    const outcome = { ticketId: 'C1', category: 'damaged_item' as const, agree: true, at: 1 };
    for (const group of ['triage', 'urgency', 'draft'] as const)
      await trust.apply(group, a.versionKeys[group], outcome);
    await bankActions(a).clear();
    for (const group of ['triage', 'urgency', 'draft'] as const)
      expect(await a.stores.trust.snapshot(group, a.versionKeys[group]), group).toMatchObject({
        n: 0,
      });
    const kept = (await a.db.getAll('meta')).filter((row) => row.key.startsWith(NOTICE_PREFIX));
    expect(kept).toHaveLength(1);
    expect(kept[0]?.value).toMatchObject({
      cause: 'bank-cleared',
      groups: ['triage', 'urgency', 'draft'],
    });
    expect(trustNotices.value.map((notice) => notice.cause)).toEqual(['bank-cleared']);
  });

  test('a clear that fails deletes nothing, keeps both indexes and sends no hint', async () => {
    const { a, b } = await twoContexts();
    const sent = vi.spyOn(a.channel, 'post');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The database goes away before the clear can run.
    a.db.close();
    expect(await bankActions(a).clear()).toEqual({ kind: 'failed' });
    expect(a.bankIndex.size()).toBe(3);
    expect(sent).not.toHaveBeenCalled();
    expect(await b.stores.examples.size()).toBe(3);
    expect(b.bankIndex.size()).toBe(3);
  });
});

describe('excluding an example in every open context (D-18)', () => {
  test('A’s index drops it at once and B’s on the bank-changed hint; the entry stays, excluded', async () => {
    const { a, b } = await twoContexts();
    expect(await bankActions(a).exclude('seed-mugs')).toBe('excluded');
    const ids = (runtime: WorkspaceRuntime) =>
      runtime.bankIndex.retriever.topK(QUERY, 'X').map((hit) => hit.ticketId);
    expect(ids(a)).not.toContain('seed-mugs');
    expect(a.bankIndex.size()).toBe(2);
    await vi.waitFor(() => expect(b.bankIndex.size()).toBe(2));
    expect(ids(b)).not.toContain('seed-mugs');
    expect(await b.stores.examples.byTicketId('seed-mugs')).toMatchObject({ excluded: true });
  });

  test('the excluded example’s own ticket notes it in its log, and the view shows it kept out', async () => {
    const { a } = await twoContexts();
    const id = await a.startTicket({
      text: 'Kettle arrived cracked\nMy kettle arrived cracked.',
      source: { kind: 'paste' },
      localOnly: false,
    });
    // The ticket joins the bank as if it had been reviewed.
    await createIdbExampleStore(a.db).upsert(
      bankEntryFor({
        ticketId: id,
        cleaned: 'Kettle arrived cracked',
        label: LABEL,
        source: 'agent',
        version: 'v1',
        flagged: false,
        at: 2,
      }),
    );
    expect(await bankActions(a).exclude(id)).toBe('excluded');
    const events = await a.stores.tickets.events(id);
    expect(events.at(-1)).toMatchObject({
      type: 'bank.changed',
      op: 'exclude',
      exampleTicketId: id,
      excluded: true,
    });
    expect(a.view.value?.bank.excluded).toBe(true);
  });

  test('an exclusion that can’t be written says so and changes nothing', async () => {
    const { a, b } = await twoContexts();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    a.db.close();
    expect(await bankActions(a).exclude('seed-mugs')).toBe('failed');
    expect(await b.stores.examples.byTicketId('seed-mugs')).toMatchObject({ excluded: false });
    expect(a.bankIndex.size()).toBe(3);
  });
});
