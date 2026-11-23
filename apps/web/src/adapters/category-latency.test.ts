// The live time to category's store (the user's decision of 2026-11-22): a ring of the last 50
// on-device category times in meta, numbers only, and the median Settings shows.
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import {
  appendLatency,
  CATEGORY_LATENCY_KEEP,
  CATEGORY_LATENCY_KEY,
  categoryTime,
  latencyRing,
  median,
  readCategoryTime,
  recordCategoryLatency,
} from './category-latency.ts';
import { openRatchetDb, type RatchetDB } from './idb-schema.ts';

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

describe('the median', () => {
  test('the middle time of an odd count, the mean of the two middle ones of an even count', () => {
    expect(median([6_990])).toBe(6_990);
    expect(median([9_000, 3_000, 6_000])).toBe(6_000);
    expect(median([4_000, 1_000, 3_000, 2_000])).toBe(2_500);
    // One slow cold call doesn't move it the way a mean would.
    expect(median([3_300, 3_400, 3_500, 18_000])).toBe(3_450);
  });

  test('none without a time, and the count beside it', () => {
    expect(median([])).toBeNull();
    expect(categoryTime([])).toBeNull();
    expect(categoryTime([2_000, 6_000, 4_000])).toEqual({ medianMs: 4_000, n: 3 });
  });
});

describe('the ring of the last 50', () => {
  test('a time joins the end, and past 50 the oldest goes', () => {
    const full = Array.from({ length: CATEGORY_LATENCY_KEEP }, (_, index) => index);
    const next = appendLatency(full, 999);
    expect(next).toHaveLength(50);
    expect(next[0]).toBe(1);
    expect(next.at(-1)).toBe(999);
    expect(appendLatency([], 5)).toEqual([5]);
  });

  test('a stored value is read as numbers only: anything else is dropped', () => {
    expect(latencyRing(undefined)).toEqual([]);
    expect(latencyRing('6990')).toEqual([]);
    expect(latencyRing([1_200, '3', null, Number.NaN, -1, Infinity, 2_400])).toEqual([
      1_200, 2_400,
    ]);
    expect(latencyRing(Array.from({ length: 60 }, (_, index) => index))).toHaveLength(50);
  });
});

describe('meta latency:category', () => {
  test('each recorded time is kept in order, and Settings reads their median and count', async () => {
    const db = await database();
    expect(await readCategoryTime(db)).toBeNull();
    for (const ms of [7_100, 6_900, 6_990]) await recordCategoryLatency(db, ms);
    expect((await db.get('meta', CATEGORY_LATENCY_KEY))?.value).toEqual([7_100, 6_900, 6_990]);
    expect(await readCategoryTime(db)).toEqual({ medianMs: 6_990, n: 3 });
  });

  test('two pages recording at once both land', async () => {
    const name = `test-${crypto.randomUUID()}`;
    const one = await database(name);
    const two = await database(name);
    await Promise.all([
      recordCategoryLatency(one, 1_000),
      recordCategoryLatency(two, 2_000),
      recordCategoryLatency(one, 3_000),
    ]);
    const kept = (await one.get('meta', CATEGORY_LATENCY_KEY))?.value as number[];
    expect([...kept].sort((a, b) => a - b)).toEqual([1_000, 2_000, 3_000]);
  });

  // Code review IN-09: a read that fails rejects the call once, and the transaction's own abort is
  // observed, so nothing is left rejecting with no one listening.
  test('a read that fails rejects once, with no stray rejection from its transaction', async () => {
    const failure = new DOMException('The operation failed.', 'UnknownError');
    const db = {
      transaction: () => ({
        done: Promise.reject(new DOMException('The transaction was aborted.', 'AbortError')),
        store: { get: () => Promise.reject(failure), put: async () => {} },
      }),
    } as unknown as IDBPDatabase<RatchetDB>;
    const stray: unknown[] = [];
    const onStray = (reason: unknown) => stray.push(reason);
    // Node's process, which the web project's types leave out: the tests run under Node.
    type Rejections = Record<
      'on' | 'off',
      (event: 'unhandledRejection', fn: typeof onStray) => void
    >;
    const process = (globalThis as unknown as { process: Rejections }).process;
    process.on('unhandledRejection', onStray);
    try {
      await expect(recordCategoryLatency(db, 1_000)).rejects.toBe(failure);
      // Node reports a rejection nobody handled once the turn it happened in is over.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(stray).toEqual([]);
    } finally {
      process.off('unhandledRejection', onStray);
    }
  });

  test('a time that isn’t one is never stored', async () => {
    const db = await database();
    await recordCategoryLatency(db, Number.NaN);
    await recordCategoryLatency(db, -5);
    expect(await db.get('meta', CATEGORY_LATENCY_KEY)).toBeUndefined();
  });
});
