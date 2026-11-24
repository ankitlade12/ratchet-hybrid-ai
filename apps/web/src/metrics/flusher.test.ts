import { HOUR_DETAIL_KEYS, HOURS_KEYS, zeroPart } from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import {
  type DocData,
  isIncrement,
  isServerTime,
  PortError,
  type PortScalar,
  type TeamDataPort,
  type WriteOp,
} from '../platform/data-port.ts';
import {
  CLIENT_KEY,
  createFlusher,
  FLUSH_GAP_MS,
  type FlusherDeps,
  parseClient,
} from './flusher.ts';
import { asOutboxRow, emptyRow, type OutboxRow } from './outbox.ts';

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database() {
  const name = `flusher-${crypto.randomUUID()}`;
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}
afterEach(async () => {
  vi.useRealTimers();
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

const UID = 'anonUser00000000000000000001';
const SANDBOX = UID;
const TEAM = 'TeamAutoId0000000001';
const HOUR = '2026112214';

// An in-memory Firestore with the one rule the flusher relies on: a receipt's seq rises by exactly
// 1, or the whole batch is refused.
function fakePort(seed: Record<string, Record<string, PortScalar>> = {}) {
  const docs = new Map<string, Record<string, PortScalar>>(Object.entries(seed));
  const commits: WriteOp[][] = [];
  const reads: string[] = [];
  let failNext: 'network' | 'after-commit' | null = null;
  const port: TeamDataPort = {
    async get(path) {
      reads.push(path);
      const data = docs.get(path);
      return data === undefined ? null : ({ ...data } as DocData);
    },
    async query() {
      return [];
    },
    async commit(ops) {
      commits.push([...ops]);
      if (failNext === 'network') {
        failNext = null;
        throw new PortError('unavailable');
      }
      for (const op of ops) {
        if (op.op !== 'set' || !op.path.includes('/clients/')) continue;
        const before = docs.get(op.path)?.seq;
        const seq = op.data.seq;
        const expected = typeof before === 'number' ? before + 1 : 1;
        if (seq !== expected) throw new PortError('permission-denied');
      }
      for (const op of ops) {
        if (op.op === 'delete') {
          docs.delete(op.path);
          continue;
        }
        const next = op.merge === true ? { ...(docs.get(op.path) ?? {}) } : {};
        for (const [key, value] of Object.entries(op.data)) {
          if (isIncrement(value))
            next[key] = ((next[key] as number | undefined) ?? 0) + value.$increment;
          else if (isServerTime(value)) next[key] = 0;
          else next[key] = value;
        }
        docs.set(op.path, next);
      }
      if (failNext === 'after-commit') {
        failNext = null;
        throw new PortError('deadline-exceeded');
      }
    },
    listen: () => () => {},
    listenQuery: () => () => {},
    newId: () => 'x'.repeat(20),
  };
  return {
    port,
    docs,
    commits,
    reads,
    failOnce(kind: 'network' | 'after-commit') {
      failNext = kind;
    },
  };
}

// A batch write's data, for reading what a commit carried.
function dataOf(op: WriteOp | undefined): Readonly<Record<string, unknown>> {
  if (op?.op !== 'set') throw new Error('expected a set');
  return op.data;
}

const freeLocks = {
  request: <T>(
    _name: string,
    _options: { ifAvailable: true },
    run: (lock: unknown) => Promise<T>,
  ) => run({}),
};

async function putRow(db: IDBPDatabase<RatchetDB>, teamId: string, edit: (row: OutboxRow) => void) {
  const row = emptyRow(teamId, HOUR);
  edit(row);
  await db.put('outbox', row);
}

function flusher(db: IDBPDatabase<RatchetDB>, port: TeamDataPort, more: Partial<FlusherDeps> = {}) {
  return createFlusher({
    db,
    port: async () => port,
    uid: () => UID,
    online: () => true,
    locks: freeLocks,
    clock: { now: () => Date.now() },
    newClientId: () => 'client_0123456789abcdef',
    ...more,
  });
}

describe('flushPass', () => {
  test('one batch per hour document, dense, each with the receipt at seq + 1; then the row is gone', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
      row.hourDetail.latCloud1 = 1;
    });
    const fake = fakePort();
    expect(await flusher(db, fake.port).flushPass()).toEqual({
      kind: 'done',
      batches: 2,
      failed: 0,
    });
    // The receipt is read before the first batch to the team.
    expect(fake.reads).toEqual([`teams/${SANDBOX}/clients/client_0123456789abcdef`]);
    const [hours, detail] = fake.commits as [WriteOp[], WriteOp[]];
    const [hoursDoc, receipt1] = hours as [WriteOp & { op: 'set' }, WriteOp & { op: 'set' }];
    expect(hoursDoc.path).toBe(`teams/${SANDBOX}/hours/${HOUR}`);
    expect(hoursDoc.merge).toBe(true);
    expect(Object.keys(hoursDoc.data)).toEqual(['v', ...HOURS_KEYS]);
    expect(hoursDoc.data.reviewed).toEqual({ $increment: 1 });
    expect(hoursDoc.data.localOnly).toEqual({ $increment: 0 });
    expect(receipt1).toEqual({
      op: 'set',
      path: `teams/${SANDBOX}/clients/client_0123456789abcdef`,
      data: { uid: UID, seq: 1 },
      merge: true,
    });
    const [detailDoc, receipt2] = detail as [WriteOp & { op: 'set' }, WriteOp & { op: 'set' }];
    expect(Object.keys(detailDoc.data)).toEqual(['v', ...HOUR_DETAIL_KEYS]);
    expect(detailDoc.data.latCloud1).toEqual({ $increment: 1 });
    expect(receipt2.data).toEqual({ seq: 2 });
    expect(await db.getAll('outbox')).toEqual([]);
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)?.seqByTeam).toEqual({
      [SANDBOX]: 3,
    });
  });

  test('an all-zero part is never sent', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 2;
    });
    const fake = fakePort();
    expect(await flusher(db, fake.port).flushPass()).toMatchObject({ batches: 1 });
    expect(fake.commits).toHaveLength(1);
    expect(fake.commits[0]?.[0]?.path).toBe(`teams/${SANDBOX}/hours/${HOUR}`);
  });

  test('the next seq is per team, continued from each team’s receipt (absent reads 0)', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
    });
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort({
      [`teams/${SANDBOX}/clients/client_0123456789abcdef`]: { uid: UID, seq: 5 },
    });
    await flusher(db, fake.port).flushPass();
    const seqs = fake.commits.map((ops) => [ops[1]?.path, dataOf(ops[1]).seq]);
    expect(seqs).toEqual(
      expect.arrayContaining([
        [`teams/${SANDBOX}/clients/client_0123456789abcdef`, 6],
        [`teams/${TEAM}/clients/client_0123456789abcdef`, 1],
      ]),
    );
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)?.seqByTeam).toEqual({
      [SANDBOX]: 7,
      [TEAM]: 2,
    });
  });

  test('a key above its cap goes in several batches, each within the cap', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 300;
    });
    const fake = fakePort();
    expect(await flusher(db, fake.port).flushPass()).toMatchObject({ batches: 2 });
    expect(fake.commits.map((ops) => dataOf(ops[0]).reviewed)).toEqual([
      { $increment: 240 },
      { $increment: 60 },
    ]);
    expect(fake.docs.get(`teams/${SANDBOX}/hours/${HOUR}`)?.reviewed).toBe(300);
  });

  test('a commit that failed keeps the row and its inflight batch; the next pass resends it once', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort();
    const f = flusher(db, fake.port);
    fake.failOnce('network');
    expect(await f.flushPass()).toMatchObject({ batches: 0, failed: 1 });
    const kept = asOutboxRow((await db.getAll('outbox'))[0]);
    expect(kept?.hours.reviewed).toBe(1);
    expect(kept?.inflight).toMatchObject({ teamId: SANDBOX, part: 'hours', seq: 1 });
    expect(await f.flushPass()).toMatchObject({ batches: 1, failed: 0 });
    expect(fake.docs.get(`teams/${SANDBOX}/hours/${HOUR}`)?.reviewed).toBe(1);
    expect(await db.getAll('outbox')).toEqual([]);
  });

  test('a commit that landed before the page heard back is reconciled from the receipt, never resent', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort();
    const f = flusher(db, fake.port);
    fake.failOnce('after-commit');
    await f.flushPass();
    expect(await f.flushPass()).toMatchObject({ batches: 0, failed: 0 });
    expect(fake.commits).toHaveLength(1);
    expect(fake.docs.get(`teams/${SANDBOX}/hours/${HOUR}`)?.reviewed).toBe(1);
    expect(await db.getAll('outbox')).toEqual([]);
  });

  test('offline, without a session, or while another context flushes, a pass sends nothing', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort();
    expect(await flusher(db, fake.port, { online: () => false }).flushPass()).toEqual({
      kind: 'skipped',
      reason: 'offline',
    });
    expect(await flusher(db, fake.port, { uid: () => null }).flushPass()).toEqual({
      kind: 'skipped',
      reason: 'no-session',
    });
    const held = {
      request: <T>(_n: string, _o: { ifAvailable: true }, run: (lock: unknown) => Promise<T>) =>
        run(null),
    };
    expect(await flusher(db, fake.port, { locks: held }).flushPass()).toEqual({
      kind: 'skipped',
      reason: 'busy',
    });
    expect(fake.commits).toEqual([]);
  });

  test('a new uid gets a new client ID and an empty seqByTeam', async () => {
    const db = await database();
    await db.put('meta', {
      key: CLIENT_KEY,
      value: {
        id: 'old_client_0123456789',
        uid: 'someoneElse0000000000000000',
        seqByTeam: { x: 9 },
      },
    });
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort();
    await flusher(db, fake.port).flushPass();
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)).toEqual({
      id: 'client_0123456789abcdef',
      uid: UID,
      seqByTeam: { [SANDBOX]: 2 },
    });
  });
});

describe('the flush schedule (D-27)', () => {
  test('at most one pass every 30 s; an urgent ask (boot, online, hidden) runs at once', async () => {
    // fake-indexeddb runs on real timers: open it first, then take the clock. An offline pass reads
    // nothing, so the schedule is all that runs.
    const db = await database();
    vi.useFakeTimers();
    let passes = 0;
    const f = flusher(db, fakePort().port, {
      online: () => false,
      afterPass: () => {
        passes += 1;
      },
    });
    f.request(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(passes).toBe(1);
    f.request();
    f.request();
    await vi.advanceTimersByTimeAsync(FLUSH_GAP_MS - 1);
    expect(passes).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(passes).toBe(2);
    f.request(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(passes).toBe(3);
    f.stop();
  });
});

// The rows the zero-part test leaves: every key present and integer.
test('emptyRow holds every key at 0', () => {
  const row = emptyRow(SANDBOX, HOUR);
  expect(row.hours).toEqual(zeroPart('hours'));
  expect(row.hourDetail).toEqual(zeroPart('hourDetail'));
});
