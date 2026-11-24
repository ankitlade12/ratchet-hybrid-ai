import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { DROPPED_KEY, emptyRow } from '../metrics/outbox.ts';
import { loadDeviceCounts, readDeviceCounts } from './device-counts.ts';

// This browser's own counts for the privacy page (04-UI-SPEC §13 P2, §21 item 8), read from the
// app's own IndexedDB schema on fake-indexeddb: examples, tickets whose text is still here, cloud
// checks waiting, and the reviewed tickets whose counts wait to send.
let names = 0;
const open: IDBPDatabase<RatchetDB>[] = [];
const opened: string[] = [];

async function fresh(): Promise<IDBPDatabase<RatchetDB>> {
  names += 1;
  const name = `privacy-counts-${names}`;
  opened.push(name);
  const db = await openRatchetDb(name);
  open.push(db);
  return db;
}

afterEach(async () => {
  for (const db of open.splice(0)) db.close();
  for (const name of opened.splice(0)) await deleteDB(name);
  vi.restoreAllMocks();
});

const NOW = Date.parse('2026-11-24T16:00:00Z');

async function putExample(db: IDBPDatabase<RatchetDB>, id: string, excluded = false) {
  // Only the store's key and indexes matter to a count; the rest is the bank's own business.
  await db.put('examples', {
    id,
    ticketId: id,
    task: 'triage',
    output: { category: 'billing_charge' },
    excluded,
  } as unknown as RatchetDB['examples']['value']);
}

async function putTicket(db: IDBPDatabase<RatchetDB>, id: string, purged: boolean) {
  await db.put('tickets', {
    id,
    createdAt: NOW,
    state: purged ? 'finalized' : 'open',
    text: purged ? '' : 'Two charges on my card',
    purged,
  });
}

async function putJob(
  db: IDBPDatabase<RatchetDB>,
  id: string,
  over: { state?: string; lane?: string; notBefore?: number },
) {
  await db.put('jobs', {
    id,
    ticketId: id.split(':')[0] ?? id,
    state: over.state ?? 'queued',
    notBefore: over.notBefore ?? NOW,
    lane: over.lane ?? 'cloud',
    kind: 'urgency_check',
  });
}

describe('a fresh browser', () => {
  test('counts nothing, in every store', async () => {
    const db = await fresh();
    expect(await readDeviceCounts(db, NOW)).toEqual({
      examples: 0,
      tickets: 0,
      checks: 0,
      waiting: { reviewed: 0, onlyLaterUpdates: false },
    });
  });
});

describe('the example bank', () => {
  test('counts every example, the excluded ones too, as Settings does', async () => {
    const db = await fresh();
    await putExample(db, 't1');
    await putExample(db, 't2');
    await putExample(db, 't3', true);
    expect((await readDeviceCounts(db, NOW)).examples).toBe(3);
  });
});

describe('tickets whose text is still on this device', () => {
  test('counts the rows not yet purged, open ones included, and not the ones whose text is gone', async () => {
    const db = await fresh();
    await putTicket(db, 'open-1', false);
    await putTicket(db, 'open-2', false);
    await putTicket(db, 'reviewed-1', true);
    await putTicket(db, 'reviewed-2', true);
    expect((await readDeviceCounts(db, NOW)).tickets).toBe(2);
  });

  test('a row from before the purged flag, with no flag at all, still holds its text', async () => {
    const db = await fresh();
    await db.put('tickets', { id: 'old', createdAt: NOW, state: 'open', text: 'Hello' });
    expect((await readDeviceCounts(db, NOW)).tickets).toBe(1);
  });
});

describe('queued checks', () => {
  test('counts the cloud lane’s queued jobs, the strip’s own definition of a check waiting', async () => {
    const db = await fresh();
    await putJob(db, 'a:urgency_check', { state: 'queued' });
    await putJob(db, 'b:shadow', { state: 'queued', notBefore: NOW + 60_000 });
    await putJob(db, 'c:urgency_check', { state: 'leased' });
    await putJob(db, 'd:device_sample', { state: 'queued', lane: 'device' });
    expect((await readDeviceCounts(db, NOW)).checks).toBe(2);
  });
});

describe('counts waiting to send to the team', () => {
  async function putRow(db: IDBPDatabase<RatchetDB>, hourKey: string, reviewed: number) {
    const row = emptyRow('team-1', hourKey);
    row.hours.reviewed = reviewed;
    await db.put('outbox', row);
  }

  test('sums the reviewed tickets of every outbox row, the dashboard’s pending count', async () => {
    const db = await fresh();
    await putRow(db, '2026112414', 3);
    await putRow(db, '2026112415', 2);
    expect((await readDeviceCounts(db, NOW)).waiting).toEqual({
      reviewed: 5,
      onlyLaterUpdates: false,
    });
  });

  test('later updates alone, with no reviewed ticket waiting, say so', async () => {
    const db = await fresh();
    const row = emptyRow('team-1', '2026112414');
    row.hours.afterSent = 1;
    await db.put('outbox', row);
    expect((await readDeviceCounts(db, NOW)).waiting).toEqual({
      reviewed: 0,
      onlyLaterUpdates: true,
    });
  });

  test('a row with nothing in it waits for nothing', async () => {
    const db = await fresh();
    await db.put('outbox', emptyRow('team-1', '2026112414'));
    await db.put('meta', { key: DROPPED_KEY, value: 2 });
    expect((await readDeviceCounts(db, NOW)).waiting).toEqual({
      reviewed: 0,
      onlyLaterUpdates: false,
    });
  });
});

describe('a store that can’t be read', () => {
  test('is null and leaves the other counts alone', async () => {
    const db = await fresh();
    await putExample(db, 't1');
    await putTicket(db, 'open-1', false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'count') return () => Promise.reject(new DOMException('', 'UnknownError'));
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const counts = await readDeviceCounts(broken, NOW);
    expect(counts.examples).toBeNull();
    expect(counts.tickets).toBe(1);
    expect(counts.checks).toBe(0);
    // The line names the failure by its code only, never what it carried.
    expect(console.error).toHaveBeenCalledWith('Ratchet: example count failed (UnknownError)');
  });
});

describe('loadDeviceCounts: opens, reads, closes', () => {
  test('closes the connection it opened, so a later upgrade is never blocked by this page', async () => {
    const db = await fresh();
    await putExample(db, 't1');
    const close = vi.spyOn(db, 'close');
    const counts = await loadDeviceCounts(async () => db);
    expect(counts.examples).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('rejects when storage can’t be opened', async () => {
    await expect(
      loadDeviceCounts(() => Promise.reject(new DOMException('', 'SecurityError'))),
    ).rejects.toMatchObject({ name: 'SecurityError' });
  });
});
