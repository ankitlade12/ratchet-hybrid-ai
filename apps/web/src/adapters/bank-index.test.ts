// Parity for the similar past tickets the explainer shows (D-04, D-38): the IndexedDB example store
// with its in-memory bank index, updated as the runtime updates it (after every bank.changed),
// returns exactly what the router's reference memory store returns for the same upserts,
// exclusions and use counts.
import {
  type BankEntry,
  bankEntryFor,
  type Category,
  createMemoryExampleStore,
  type Example,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { createBankIndex } from './bank-index.ts';
import { createIdbExampleStore } from './examples-store.ts';
import { openRatchetDb, type RatchetDB } from './idb-schema.ts';

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database() {
  const name = `bank-index-${crypto.randomUUID()}`;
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

function entry(ticketId: string, text: string, category: Category, flagged = false): BankEntry {
  return bankEntryFor({
    ticketId,
    cleaned: text,
    label: {
      category,
      urgency: 'medium',
      sentiment: 'neutral',
      order_id: '',
      product: '',
      customer_name: '',
      amount: '',
    },
    source: 'agent',
    version: 'v1',
    flagged,
    at: 10,
  });
}

const BANK: readonly BankEntry[] = [
  entry(
    'b-01',
    'Kettle arrived cracked\nMy kettle arrived with a cracked lid and it leaks.',
    'damaged_item',
  ),
  entry(
    'b-02',
    'Broken mug in the parcel\nThe mug was broken into pieces when the parcel arrived.',
    'damaged_item',
  ),
  entry(
    'b-03',
    'Wrong colour boots sent\nI ordered black boots and you sent brown ones instead.',
    'wrong_item',
  ),
  entry(
    'b-04',
    'Received the wrong kettle\nThe kettle in the box is a different model from my order.',
    'wrong_item',
  ),
  entry(
    'b-05',
    'Refund for the jacket please\nPlease refund my jacket, it does not fit and I sent it back.',
    'refund_request',
  ),
  entry(
    'b-06',
    'Money back for cancelled boots\nI want my money back for the boots order I cancelled last week.',
    'refund_request',
  ),
  entry(
    'b-07',
    'Parcel still not here\nMy parcel has not arrived after two weeks, where is it?',
    'shipping_delay',
  ),
  entry(
    'b-08',
    'Tracking stuck for days\nThe tracking for my order has said in transit for six days now.',
    'shipping_delay',
  ),
  entry(
    'b-09',
    'Charged twice for one order\nMy card was charged twice for the same order, please fix it.',
    'billing_charge',
  ),
  entry(
    'b-10',
    'Cannot sign in\nThe password reset email never arrives and I cannot sign in.',
    'login_issue',
  ),
  entry(
    'b-11',
    'New delivery address\nPlease change the delivery address on my order to my office.',
    'address_change',
  ),
  entry(
    'b-12',
    'Is the kettle dishwasher safe\nCan the glass kettle lid go in the dishwasher?',
    'product_question',
  ),
];

// 20 queries, some excluding a ticket that is in the bank, one sharing no word with it.
const QUERIES: readonly { text: string; exclude: string }[] = [
  { text: 'my kettle arrived cracked and leaking', exclude: 'q' },
  { text: 'the parcel arrived with a broken mug', exclude: 'q' },
  { text: 'wrong boots colour in my order', exclude: 'q' },
  { text: 'refund my jacket please', exclude: 'q' },
  { text: 'where is my parcel, it has not arrived', exclude: 'q' },
  { text: 'charged twice on my card', exclude: 'q' },
  { text: 'cannot sign in, password reset', exclude: 'q' },
  { text: 'change delivery address', exclude: 'q' },
  { text: 'kettle dishwasher safe question', exclude: 'q' },
  { text: 'money back for boots', exclude: 'q' },
  { text: 'tracking says in transit', exclude: 'q' },
  { text: 'different kettle model in the box', exclude: 'b-04' },
  { text: 'kettle', exclude: 'b-01' },
  { text: 'order', exclude: 'q' },
  { text: 'boots', exclude: 'b-03' },
  { text: 'parcel', exclude: 'b-07' },
  { text: 'zebra quartz', exclude: 'q' },
  { text: 'lid leaks', exclude: 'q' },
  { text: 'teapot oven safe', exclude: 'q' },
  { text: 'glass lid', exclude: 'q' },
];

// The same operations on both sides: the IndexedDB store with the bank index, re-read after every
// operation the router reports as bank.changed (an upsert, an entry newly excluded by its use
// counts), and the router's memory store with its own retriever.
async function bothSides() {
  const db = await database();
  const idb = createIdbExampleStore(db);
  const index = createBankIndex(idb);
  await index.load();
  const memory = createMemoryExampleStore();
  return {
    db,
    idb,
    index,
    async upsert(next: BankEntry) {
      await idb.upsert(next);
      await index.apply(next.ticketId);
      await memory.upsert(next);
    },
    async recordUse(ticketIds: string[], agreed: boolean, consumer: string) {
      const excluded = new Set((await idb.all()).filter((e) => e.excluded).map((e) => e.ticketId));
      for (const changed of await idb.recordUse(ticketIds, agreed, consumer)) {
        if (changed.excluded && !excluded.has(changed.ticketId))
          await index.apply(changed.ticketId);
      }
      await memory.recordUse(ticketIds, agreed, consumer);
    },
    results(retriever = index.retriever) {
      return QUERIES.map((query) => ({
        query: query.text,
        hits: retriever.topK(query.text, query.exclude),
      }));
    },
    reference() {
      return QUERIES.map((query) => ({
        query: query.text,
        hits: memory.retriever().topK(query.text, query.exclude),
      }));
    },
  };
}

function ids(hits: Example[]): string[] {
  return hits.map((hit) => hit.ticketId);
}

describe('the bank index against the memory store', () => {
  test('the same upserts give identical top results for 20 queries', async () => {
    const sides = await bothSides();
    for (const next of BANK) await sides.upsert(next);
    const results = sides.results();
    expect(results).toEqual(sides.reference());
    // Not vacuous: most queries find three examples, the unrelated one finds none, and an
    // excluded ticket is never among its own query's examples.
    expect(results.filter((each) => each.hits.length === 3).length).toBeGreaterThanOrEqual(5);
    expect(results.filter((each) => each.hits.length === 0).map((each) => each.query)).toEqual([
      'zebra quartz',
    ]);
    expect(ids(results.find((each) => each.query === 'kettle')?.hits ?? [])).not.toContain('b-01');
    expect(ids(results.find((each) => each.query === 'kettle')?.hits ?? [])).toContain('b-04');
  });

  test('an entry excluded by a flagged revision leaves both, and stays out', async () => {
    const sides = await bothSides();
    for (const next of BANK) await sides.upsert(next);
    await sides.upsert(entry('b-01', BANK[0]?.inputText ?? '', 'damaged_item', true));
    // A later unflagged revision keeps the exclusion sticky.
    await sides.upsert(entry('b-01', BANK[0]?.inputText ?? '', 'damaged_item'));
    const results = sides.results();
    expect(results).toEqual(sides.reference());
    expect(ids(results[0]?.hits ?? [])).not.toContain('b-01');
  });

  test('an entry excluded by its use counts leaves both', async () => {
    const sides = await bothSides();
    for (const next of BANK) await sides.upsert(next);
    for (const consumer of ['c-1', 'c-2', 'c-3']) {
      await sides.recordUse(['b-02', 'b-07'], false, consumer);
    }
    await sides.recordUse(['b-04'], true, 'c-4');
    const results = sides.results();
    expect(results).toEqual(sides.reference());
    expect((await sides.idb.byTicketId('b-02'))?.excluded).toBe(true);
    expect(results.flatMap((each) => ids(each.hits))).not.toContain('b-07');
  });

  test('an entry whose text is revised is found by its new text only', async () => {
    const sides = await bothSides();
    for (const next of BANK) await sides.upsert(next);
    const glass = (each: { query: string }) => each.query === 'glass lid';
    expect(ids(sides.results().find(glass)?.hits ?? [])).toContain('b-12');
    await sides.upsert(
      entry(
        'b-12',
        'Is the teapot oven safe\nCan the steel teapot go in the oven?',
        'product_question',
      ),
    );
    const results = sides.results();
    expect(results).toEqual(sides.reference());
    expect(ids(results.find((each) => each.query === 'teapot oven safe')?.hits ?? [])).toEqual([
      'b-12',
    ]);
    expect(ids(results.find(glass)?.hits ?? [])).not.toContain('b-12');
  });

  test('an entry flagged on arrival is never indexed', async () => {
    const sides = await bothSides();
    for (const next of BANK) await sides.upsert(next);
    await sides.upsert(
      entry('b-13', 'Kettle lid cracked\nThe kettle lid cracked again.', 'damaged_item', true),
    );
    const results = sides.results();
    expect(results).toEqual(sides.reference());
    expect(results.flatMap((each) => ids(each.hits))).not.toContain('b-13');
  });

  test('after every change, a bank loaded at boot and a rebuilt one still match', async () => {
    const sides = await bothSides();
    for (const next of BANK) await sides.upsert(next);
    await sides.upsert(entry('b-01', BANK[0]?.inputText ?? '', 'damaged_item', true));
    for (const consumer of ['c-1', 'c-2', 'c-3']) await sides.recordUse(['b-07'], false, consumer);
    await sides.upsert(
      entry(
        'b-12',
        'Is the teapot oven safe\nCan the steel teapot go in the oven?',
        'product_question',
      ),
    );
    const reference = sides.reference();
    const booted = createBankIndex(sides.idb);
    await booted.load();
    expect(sides.results(booted.retriever)).toEqual(reference);
    await sides.index.rebuild();
    expect(sides.results()).toEqual(reference);
    expect(booted.size()).toBe(sides.index.size());
    expect(sides.index.size()).toBe(10);
  });

  test('a rebuild after the bank changed behind the index matches the bank as it now is', async () => {
    const sides = await bothSides();
    for (const next of BANK) await sides.upsert(next);
    // Another context removed two entries and added one; this index heard none of it.
    await sides.db.delete('examples', 'b-05');
    await sides.db.delete('examples', 'b-09');
    await createIdbExampleStore(sides.db).upsert(
      entry(
        'b-14',
        'Refund the cracked kettle\nPlease refund the kettle that arrived cracked.',
        'refund_request',
      ),
    );
    await sides.index.rebuild();
    const reference = createMemoryExampleStore();
    for (const each of await sides.idb.all()) await reference.upsert(each);
    expect(sides.results()).toEqual(
      QUERIES.map((query) => ({
        query: query.text,
        hits: reference.retriever().topK(query.text, query.exclude),
      })),
    );
    expect(sides.results().flatMap((each) => ids(each.hits))).not.toContain('b-09');
    expect(sides.index.size()).toBe(11);
  });
});
