import {
  type BankEntry,
  bankEntryFor,
  createMemoryExampleStore,
  createMemoryTrustStore,
  type ExampleStore,
  type FieldGroup,
  type TrustStore,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase, openDB } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBankIndex } from './bank-index.ts';
import {
  BANK_REVISION_KEY,
  BANK_USE_PREFIX,
  createIdbExampleStore,
  type IdbExampleStore,
} from './examples-store.ts';
import { DB_NAME, DB_VERSION, openRatchetDb, type RatchetDB } from './idb-schema.ts';
import { createIdbTrustStore, type IdbTrustStore } from './trust-store.ts';

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database(name = `test-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

function entry(ticketId: string, previous?: BankEntry, flagged = false): BankEntry {
  return bankEntryFor({
    ticketId,
    cleaned: `Refund coat ${ticketId}`,
    label: {
      category: 'refund_request',
      urgency: 'low',
      sentiment: 'neutral',
      order_id: '',
      product: 'coat',
      customer_name: '',
      amount: '',
    },
    source: 'agent',
    version: 'v1',
    flagged,
    at: 10,
    previous,
  });
}

test('schema v1 creates exactly six keyed stores and usable indexes', async () => {
  const db = await database();
  expect(DB_NAME).toBe('ratchet');
  expect(DB_VERSION).toBe(1);
  expect([...db.objectStoreNames]).toEqual([
    'examples',
    'jobs',
    'meta',
    'outbox',
    'tickets',
    'trust',
  ]);
  const tx = db.transaction([...db.objectStoreNames]);
  const examples = tx.objectStore('examples');
  expect(examples.keyPath).toBe('id');
  expect([...examples.indexNames]).toEqual(['task_category', 'ticketId']);
  expect(examples.index('ticketId').unique).toBe(true);
  expect(examples.index('ticketId').keyPath).toBe('ticketId');
  expect(examples.index('task_category').keyPath).toEqual(['task', 'output.category']);
  expect(tx.objectStore('meta').keyPath).toBe('key');
  expect(tx.objectStore('trust').keyPath).toEqual(['fieldGroup', 'versionKey']);
  expect(tx.objectStore('outbox').keyPath).toEqual(['teamId', 'hourKey']);
  expect(tx.objectStore('tickets').keyPath).toBe('id');
  expect(tx.objectStore('tickets').index('createdAt').keyPath).toBe('createdAt');
  expect(tx.objectStore('tickets').index('state').keyPath).toBe('state');
  expect(tx.objectStore('jobs').keyPath).toBe('id');
  expect(tx.objectStore('jobs').index('ticketId').keyPath).toBe('ticketId');
  expect(tx.objectStore('jobs').index('state_notBefore').keyPath).toEqual(['state', 'notBefore']);
  await tx.done;
  await db.put('examples', entry('T1'));
  expect(
    await db.getAllFromIndex('examples', 'task_category', ['triage', 'refund_request']),
  ).toHaveLength(1);
});

test('upserts replace labels preserving bankEntryFor identity and caller isolation', async () => {
  const store = createIdbExampleStore(await database());
  const first = { ...entry('T1'), id: 'stable' };
  expect(await store.upsert(first)).toBeUndefined();
  const previous = await store.byTicketId('T1');
  const revised = entry('T1', previous);
  revised.output.category = 'damaged_item';
  expect(await store.upsert(revised)).toEqual(first);
  revised.output.category = 'login_issue';
  expect(await store.size()).toBe(1);
  expect(await store.byTicketId('T1')).toEqual({
    ...first,
    output: { ...first.output, category: 'damaged_item' },
  });
  expect(await store.byTicketId('missing')).toBeUndefined();
  const read = (await store.all())[0];
  if (read) read.output.category = 'login_issue';
  expect((await store.byTicketId('T1'))?.output.category).toBe('damaged_item');
});

async function sequence(examples: ExampleStore, trust: TrustStore) {
  for (const id of ['T1', 'T2', 'T3']) await examples.upsert(entry(id, undefined, id === 'T3'));
  await examples.recordUse(['T1', 'T1', 'missing'], true, 'C1');
  await examples.recordUse(['T1', 'T1'], true, 'C1');
  await examples.recordUse(['T1'], false, 'C1');
  await examples.recordUse(['T2'], true, 'C1');
  await examples.recordUse(['T1'], false, 'C2');
  await examples.recordUse(['T1'], false, 'C3');
  await examples.recordUse(['T1'], false, 'C4');
  await examples.recordUse([], true, 'C4');
  await examples.upsert(entry('T1', await examples.byTicketId('T1')));
  const a = { ticketId: 'C1', category: 'refund_request' as const, agree: false, at: 1 };
  await trust.apply('triage', 'v1', a);
  await trust.apply('triage', 'v1', { ...a, ticketId: 'C2' });
  await trust.apply('triage', 'v1', { ...a, agree: true, at: 2 });
  return { entries: await examples.all(), snapshot: await trust.snapshot('triage', 'v1') };
}

test('memory and IDB sequences agree including duplicate, revised and removed contributions', async () => {
  const db = await database();
  const actual = await sequence(
    createIdbExampleStore(db),
    createIdbTrustStore(db, { window: 200 }),
  );
  const expected = await sequence(
    createMemoryExampleStore(),
    createMemoryTrustStore({ window: 200 }),
  );
  expect(actual).toEqual(expected);
  expect(actual.entries[0]).toMatchObject({
    uses: 2,
    agreeCount: 0,
    disagreeCount: 2,
    excluded: true,
  });
  expect(actual.entries[1]).toMatchObject({ uses: 1, agreeCount: 1, disagreeCount: 0 });
  expect(actual.entries[2]?.excluded).toBe(true);
  expect(actual.snapshot).toMatchObject({ n: 2, agree: 1 });
});

test.each([
  [2, true],
  [4, false],
] as const)(
  'exclusion after %i agreements and three disagreements is %s',
  async (agreements, excluded) => {
    const store = createIdbExampleStore(await database());
    await store.upsert(entry('T1'));
    for (let i = 0; i < agreements + 3; i++) await store.recordUse(['T1'], i < agreements, `C${i}`);
    expect(await store.byTicketId('T1')).toMatchObject({
      uses: agreements + 3,
      agreeCount: agreements,
      disagreeCount: 3,
      excluded,
    });
  },
);

test('cross-connection same-consumer updates serialize and persist after reopen', async () => {
  const first = await database();
  const second = await database(first.name);
  const a = createIdbExampleStore(first);
  const b = createIdbExampleStore(second);
  await a.upsert(entry('T1'));
  await a.upsert(entry('T2'));
  await Promise.all([a.recordUse(['T1', 'T1'], true, 'C1'), b.recordUse(['T1'], true, 'C1')]);
  expect(await b.byTicketId('T1')).toMatchObject({ uses: 1, agreeCount: 1, disagreeCount: 0 });
  await Promise.all([a.recordUse(['T1'], false, 'C1'), b.recordUse(['T2'], true, 'C1')]);
  expect(await a.byTicketId('T1')).toMatchObject({ uses: 0, agreeCount: 0, disagreeCount: 0 });
  expect(await a.byTicketId('T2')).toMatchObject({ uses: 1, agreeCount: 1, disagreeCount: 0 });
  first.close();
  second.close();
  const reopened = createIdbExampleStore(await database(first.name));
  await reopened.recordUse(['T2'], false, 'C1');
  expect(await reopened.byTicketId('T2')).toMatchObject({
    uses: 1,
    agreeCount: 0,
    disagreeCount: 1,
  });
  await reopened.recordUse([], true, 'C1');
  expect(await reopened.byTicketId('T2')).toMatchObject({
    uses: 0,
    agreeCount: 0,
    disagreeCount: 0,
  });
});

test.each(['memory', 'idb'])(
  '%s stale upsert preserves current counters, identity and exclusion',
  async (kind) => {
    const store =
      kind === 'memory' ? createMemoryExampleStore() : createIdbExampleStore(await database());
    await store.upsert({ ...entry('T1'), id: 'stable' });
    for (let i = 0; i < 3; i++) await store.recordUse(['T1'], false, `C${i}`);
    const stale = { ...entry('T1'), id: 'changed', createdAt: 99 };
    stale.output.category = 'damaged_item';
    await store.upsert(stale);
    expect(await store.byTicketId('T1')).toMatchObject({
      id: 'stable',
      createdAt: 10,
      uses: 3,
      disagreeCount: 3,
      excluded: true,
      output: { category: 'damaged_item' },
    });
    await store.recordUse(['T1'], true, 'C1');
    expect(await store.byTicketId('T1')).toMatchObject({
      uses: 3,
      agreeCount: 1,
      disagreeCount: 2,
      excluded: true,
    });
  },
);

test('cross-connection trust applies keep both outcomes and revisions after reopen', async () => {
  const first = await database();
  const second = await database(first.name);
  const a = createIdbTrustStore(first, { window: 200 });
  const b = createIdbTrustStore(second, { window: 200 });
  expect((await a.snapshot('triage', 'unknown')).bound).toBeCloseTo(0.1);
  expect((await a.snapshot('triage', 'unknown')).n).toBe(0);
  const outcome = { ticketId: 'T1', category: 'refund_request' as const, agree: true, at: 1 };
  await Promise.all([
    a.apply('triage', 'v1', outcome),
    b.apply('triage', 'v1', { ...outcome, ticketId: 'T2' }),
  ]);
  expect(await b.snapshot('triage', 'v1')).toMatchObject({ n: 2, agree: 2 });
  first.close();
  second.close();
  const c = createIdbTrustStore(await database(first.name), { window: 200 });
  expect(await c.apply('triage', 'v1', { ...outcome, agree: false })).toMatchObject({
    n: 2,
    agree: 1,
  });
  expect(await c.snapshot('urgency', 'v1')).toMatchObject({ n: 0 });
});

// Code review WR-06: a window given as a getter is read at each use, so trust follows the policy as
// it is now; Remote Config may land after the store was built.
test('a trust window read from the live policy applies as soon as it changes', async () => {
  const live = { window: 200 };
  const trust = createIdbTrustStore(await database(), { window: () => live.window });
  for (const [index, agree] of [true, false, true].entries()) {
    await trust.apply('triage', 'v1', {
      ticketId: `T${index}`,
      category: 'refund_request',
      agree,
      at: index,
    });
  }
  expect(await trust.snapshot('triage', 'v1')).toMatchObject({ n: 3, agree: 2 });
  live.window = 2;
  expect(await trust.snapshot('triage', 'v1')).toMatchObject({ n: 2, agree: 1 });
});

// D-31: a team's basis changes the window at the next snapshot with no data change, because the
// ring keeps the most recent outcomes up to the largest window; going back loses nothing.
test('a team’s basis of 50 instead of 200 applies at the next snapshot, and 200 again restores it', async () => {
  const live = { window: 200 };
  const trust = createIdbTrustStore(await database(), { window: () => live.window });
  for (let index = 0; index < 60; index += 1) {
    await trust.apply('triage', 'v1', {
      ticketId: `T${index}`,
      category: 'refund_request',
      // The first 10 disagree; the latest 50 all agree.
      agree: index >= 10,
      at: index,
    });
  }
  expect(await trust.snapshot('triage', 'v1')).toMatchObject({ n: 60, agree: 50 });
  live.window = 50;
  expect(await trust.snapshot('triage', 'v1')).toMatchObject({ n: 50, agree: 50 });
  live.window = 200;
  expect(await trust.snapshot('triage', 'v1')).toMatchObject({ n: 60, agree: 50 });
});

test('upgrade blocking handlers are passed through', async () => {
  const name = `test-${crypto.randomUUID()}`;
  names.add(name);
  const blocking = vi.fn();
  const blocked = vi.fn();
  const db = await openRatchetDb(name, { blocking });
  connections.push(db);
  const next = openDB(name, 2, { blocked });
  await vi.waitFor(() => expect(blocked).toHaveBeenCalledOnce());
  expect(blocking).toHaveBeenCalledOnce();
  db.close();
  (await next).close();
});

test('invalid persistent contribution aborts without changing examples or metadata', async () => {
  const db = await database();
  const store = createIdbExampleStore(db);
  await store.upsert(entry('T1'));
  await db.put('meta', { key: `${BANK_USE_PREFIX}C1`, value: [['T1', 'invalid']] });
  await expect(store.recordUse(['T1'], true, 'C1')).rejects.toThrow(
    'Invalid bank contribution ledger',
  );
  expect(await store.byTicketId('T1')).toMatchObject({ uses: 0, agreeCount: 0 });
  expect((await db.get('meta', `${BANK_USE_PREFIX}C1`))?.value).toEqual([['T1', 'invalid']]);
});

test('a failed structured-clone write rolls back and leaves the connection usable', async () => {
  const db = await database();
  const store = createIdbExampleStore(db);
  await store.upsert(entry('T1'));
  const invalid = { ...entry('T2'), nonCloneable: () => {} };
  await expect(store.upsert(invalid)).rejects.toMatchObject({ name: 'DataCloneError' });
  expect(await store.size()).toBe(1);
  await store.recordUse(['T1'], true, 'C1');
  expect(await store.byTicketId('T1')).toMatchObject({ uses: 1 });
});

// Clearing the example bank (BANK-03, D-17, D-18; T-03-33): one transaction over the examples,
// meta and trust, so the bank is never half cleared (examples gone, trust kept).
const GROUPS: readonly FieldGroup[] = ['triage', 'urgency', 'draft'];
const KEYS: Record<FieldGroup, string> = {
  triage: 'triage|now',
  urgency: 'urgency|now',
  draft: 'draft|now',
};
const NOTICE = {
  key: 'notice:20-cleared',
  value: { id: 'notice:20-cleared', at: 20, cause: 'bank-cleared' },
};
const AGREED = { ticketId: 'C1', category: 'refund_request' as const, agree: true, at: 1 };

// Four examples, two consumers' contribution ledgers, and trust for the three current keys and
// for an older triage key.
async function filled(examples: IdbExampleStore, trust: IdbTrustStore) {
  for (const id of ['T1', 'T2', 'T3', 'T4']) await examples.upsert(entry(id));
  await examples.recordUse(['T1', 'T2'], true, 'C1');
  await examples.recordUse(['T3'], false, 'C2');
  for (const group of GROUPS) await trust.apply(group, KEYS[group], AGREED);
  await trust.apply('triage', 'triage|before', AGREED);
}

async function stores() {
  const db = await database();
  const examples = createIdbExampleStore(db);
  const trust = createIdbTrustStore(db, { window: 200 });
  await filled(examples, trust);
  return { db, examples, trust };
}

async function bankRevision(db: IDBPDatabase<RatchetDB>): Promise<unknown> {
  return (await db.get('meta', BANK_REVISION_KEY))?.value;
}

async function bankUseKeys(db: IDBPDatabase<RatchetDB>): Promise<string[]> {
  return (await db.getAllKeys('meta')).filter((key) => key.startsWith(BANK_USE_PREFIX));
}

// Everything the four stores a clear touches hold, to compare before and after.
async function everything(db: IDBPDatabase<RatchetDB>) {
  return {
    examples: await db.getAll('examples'),
    meta: await db.getAll('meta'),
    trust: await db.getAll('trust'),
  };
}

describe('clearing the example bank (BANK-03, D-18)', () => {
  test('one transaction removes the examples, every bank-use: record and the current keys’ trust, bumps bankRevision and writes the notice', async () => {
    const { db, examples, trust } = await stores();
    expect(await bankUseKeys(db)).toHaveLength(2);
    const before = await examples.revision();
    expect(await examples.clear({ versionKeys: KEYS, notice: NOTICE })).toBe(4);
    expect(await examples.size()).toBe(0);
    expect(await examples.all()).toEqual([]);
    expect(await bankUseKeys(db)).toEqual([]);
    for (const group of GROUPS) {
      const snapshot = await trust.snapshot(group, KEYS[group]);
      expect(snapshot, group).toMatchObject({ n: 0, agree: 0 });
      expect(snapshot.bound, group).toBeCloseTo(0.1);
    }
    expect(await examples.revision()).toBe(before + 1);
    expect(await bankRevision(db)).toBe(before + 1);
    expect((await db.get('meta', NOTICE.key))?.value).toEqual(NOTICE.value);
  });

  test('trust kept under another version key survives the clear', async () => {
    const { examples, trust } = await stores();
    await examples.clear({ versionKeys: KEYS, notice: NOTICE });
    expect(await trust.snapshot('triage', 'triage|before')).toMatchObject({ n: 1, agree: 1 });
  });

  test('a failure inside the transaction leaves every example, record and trust as it was', async () => {
    const { db, examples } = await stores();
    const before = await everything(db);
    // A notice the browser can't store fails the transaction's last write.
    const unstorable = { key: 'notice:x', value: { cause: 'bank-cleared', at: () => 20 } };
    await expect(examples.clear({ versionKeys: KEYS, notice: unstorable })).rejects.toMatchObject({
      name: 'DataCloneError',
    });
    expect(await everything(db)).toEqual(before);
    // The connection still works after the rollback.
    expect(await examples.clear({ versionKeys: KEYS, notice: NOTICE })).toBe(4);
  });

  test('every bank transaction bumps bankRevision: an upsert, a contribution and a clear', async () => {
    const db = await database();
    const examples = createIdbExampleStore(db);
    expect(await examples.revision()).toBe(0);
    await examples.upsert(entry('T1'));
    expect(await examples.revision()).toBe(1);
    await examples.recordUse(['T1'], true, 'C1');
    expect(await examples.revision()).toBe(2);
    await examples.clear({ versionKeys: KEYS, notice: NOTICE });
    expect(await examples.revision()).toBe(3);
  });

  test('the trust store’s reset drops one group under one key, and nothing else', async () => {
    const { trust } = await stores();
    await trust.reset('urgency', KEYS.urgency);
    expect(await trust.snapshot('urgency', KEYS.urgency)).toMatchObject({ n: 0, agree: 0 });
    expect(await trust.snapshot('triage', KEYS.triage)).toMatchObject({ n: 1, agree: 1 });
    expect(await trust.snapshot('triage', 'triage|before')).toMatchObject({ n: 1, agree: 1 });
  });

  test('the memory stores’ clear and reset leave what IndexedDB’s clear leaves, for the same sequence', async () => {
    // After the clear: one new example, counted by a consumer that had counted before the clear.
    async function after(examples: ExampleStore, trust: TrustStore) {
      await examples.upsert(entry('T9'));
      await examples.recordUse(['T9'], true, 'C1');
      await trust.apply('triage', KEYS.triage, { ...AGREED, ticketId: 'C3' });
      const snapshots = [];
      for (const group of GROUPS) snapshots.push(await trust.snapshot(group, KEYS[group]));
      snapshots.push(await trust.snapshot('triage', 'triage|before'));
      return { entries: await examples.all(), snapshots };
    }
    const idb = await stores();
    await idb.examples.clear({ versionKeys: KEYS, notice: NOTICE });
    const actual = await after(idb.examples, idb.trust);

    const memoryExamples = createMemoryExampleStore();
    const memoryTrust = createMemoryTrustStore({ window: 200 });
    for (const id of ['T1', 'T2', 'T3', 'T4']) await memoryExamples.upsert(entry(id));
    await memoryExamples.recordUse(['T1', 'T2'], true, 'C1');
    await memoryExamples.recordUse(['T3'], false, 'C2');
    for (const group of GROUPS) await memoryTrust.apply(group, KEYS[group], AGREED);
    await memoryTrust.apply('triage', 'triage|before', AGREED);
    expect(await memoryExamples.clear()).toBe(4);
    for (const group of GROUPS) await memoryTrust.reset(group, KEYS[group]);
    const expected = await after(memoryExamples, memoryTrust);

    expect(actual).toEqual(expected);
    expect(actual.entries).toHaveLength(1);
    expect(actual.entries[0]).toMatchObject({ ticketId: 'T9', uses: 1, agreeCount: 1 });
    expect(actual.snapshots.map((snapshot) => snapshot.n)).toEqual([1, 0, 0, 1]);
  });
});

// Excluding one example (BANK-03, D-18): sticky, in one transaction with the bankRevision bump.
describe('excluding an example (D-18)', () => {
  test('sets excluded, keeps the entry, keeps the agent’s choice and bumps bankRevision', async () => {
    const db = await database();
    const examples = createIdbExampleStore(db);
    await examples.upsert(entry('T1'));
    await examples.upsert(entry('T2'));
    const before = await examples.revision();
    expect(await examples.exclude('T1')).toBe('excluded');
    expect(await examples.byTicketId('T1')).toMatchObject({ ticketId: 'T1', excluded: true });
    expect(await examples.size()).toBe(2);
    expect(await examples.revision()).toBe(before + 1);
    const { entries, excludedByYou } = await examples.listing();
    expect(entries.map((example) => example.ticketId).sort()).toEqual(['T1', 'T2']);
    expect([...excludedByYou]).toEqual(['T1']);
  });

  test('a second exclude, or one for no entry, changes nothing', async () => {
    const db = await database();
    const examples = createIdbExampleStore(db);
    await examples.upsert(entry('T1'));
    await examples.exclude('T1');
    const before = await everything(db);
    expect(await examples.exclude('T1')).toBe('already-excluded');
    expect(await examples.exclude('missing')).toBe('missing');
    expect(await everything(db)).toEqual(before);
  });

  test('an entry kept out for instruction-like text is not the agent’s exclusion', async () => {
    const examples = createIdbExampleStore(await database());
    await examples.upsert(entry('T1', undefined, true));
    expect(await examples.exclude('T1')).toBe('already-excluded');
    expect([...(await examples.listing()).excludedByYou]).toEqual([]);
  });

  test('stays excluded through a later revision of the ticket', async () => {
    const examples = createIdbExampleStore(await database());
    await examples.upsert(entry('T1'));
    await examples.exclude('T1');
    await examples.upsert(entry('T1', await examples.byTicketId('T1')));
    expect(await examples.byTicketId('T1')).toMatchObject({ excluded: true });
  });

  test('the index no longer returns it, here or in the memory store', async () => {
    const db = await database();
    const examples = createIdbExampleStore(db);
    const memory = createMemoryExampleStore();
    for (const id of ['T1', 'T2', 'T3']) {
      await examples.upsert(entry(id));
      await memory.upsert(entry(id));
    }
    const index = createBankIndex(examples);
    await index.load();
    expect(index.retriever.topK('Refund coat', 'X').map((hit) => hit.ticketId)).toContain('T2');
    await examples.exclude('T2');
    await index.apply('T2');
    expect(await memory.exclude('T2')).toBe('excluded');
    const ids = (retriever: { topK(text: string, except: string): { ticketId: string }[] }) =>
      retriever
        .topK('Refund coat', 'X')
        .map((hit) => hit.ticketId)
        .sort();
    expect(ids(index.retriever)).toEqual(['T1', 'T3']);
    expect(ids(memory.retriever())).toEqual(['T1', 'T3']);
    expect(await memory.exclude('T2')).toBe('already-excluded');
    expect(await memory.exclude('missing')).toBe('missing');
  });

  test('clearing the bank forgets the agent’s exclusions with the examples', async () => {
    const db = await database();
    const examples = createIdbExampleStore(db);
    await examples.upsert(entry('T1'));
    await examples.exclude('T1');
    await examples.clear({ versionKeys: KEYS, notice: NOTICE });
    await examples.upsert(entry('T1'));
    expect((await examples.listing()).excludedByYou.size).toBe(0);
    expect((await db.getAllKeys('meta')).filter((key) => key.startsWith('bank-excluded:'))).toEqual(
      [],
    );
  });
});

// A context that missed a hint catches up (research P2): the index compares bankRevision with the
// one it last loaded.
describe('bank-index syncRevision', () => {
  test('rebuilds only when bankRevision differs from the revision it last loaded', async () => {
    const first = await database();
    const second = await database(first.name);
    const here = createIdbExampleStore(first);
    const elsewhere = createIdbExampleStore(second);
    await here.upsert(entry('T1'));
    const index = createBankIndex(here);
    await index.load();
    expect(await index.syncRevision()).toBe(false);
    // Another context changes the bank, and its hint never arrives.
    await elsewhere.upsert(entry('T2'));
    expect(index.size()).toBe(1);
    expect(await index.syncRevision()).toBe(true);
    expect(index.size()).toBe(2);
    expect(await index.syncRevision()).toBe(false);
    await elsewhere.exclude('T1');
    expect(await index.syncRevision()).toBe(true);
    expect(index.retriever.topK('Refund coat', 'X').map((hit) => hit.ticketId)).toEqual(['T2']);
  });

  test('a store that keeps no revision never rebuilds', async () => {
    const memory = createMemoryExampleStore();
    await memory.upsert(entry('T1'));
    const index = createBankIndex(memory);
    await index.load();
    expect(await index.syncRevision()).toBe(false);
  });
});
