import { fc, test as prop } from '@fast-check/vitest';
import { signal } from '@preact/signals';
import {
  CAPS,
  type CounterKey,
  deriveDeltas,
  HOUR_DETAIL_KEYS,
  HOURS_KEYS,
  hourKey,
  NEW_MARKER,
  PART_KEYS,
  type TicketEvent,
  type TicketEventBody,
  type TriageAnswer,
  zeroPart,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTicketStore } from '../adapters/ticket-store.ts';
import {
  type DocData,
  isIncrement,
  isServerTime,
  PortError,
  type PortScalar,
  type TeamDataPort,
  type WriteOp,
} from '../platform/data-port.ts';
import type { CurrentTeam, SessionState } from '../team/team-plane.ts';
import { TEAM_CURRENT_KEY } from '../team/team-service.ts';
import {
  BACKOFF_FIRST_MS,
  BACKOFF_MAX_MS,
  buildBatch,
  CLIENT_KEY,
  createFlusher,
  FLUSH_GAP_MS,
  type FlusherDeps,
  parseClient,
} from './flusher.ts';
import { createMetrics, type MetricsPlane } from './metrics-root.ts';
import { addDeltas, asOutboxRow, emptyRow, type OutboxRow, readPending } from './outbox.ts';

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
const CLIENT = 'client_0123456789abcdef';
const HOUR = '2026112214';
const DAY = 86_400_000;

type FakeOptions = {
  // The rules' membership check: every team read or write needs teams/{t}/members/{uid}.
  members?: boolean;
  // Who Auth says is calling. Given, the rules check it: a receipt is created with this uid, and
  // only this uid's own pointer, users/{uid}, can be read.
  uid?: string;
};

// An in-memory Firestore with the rules the flusher relies on: a receipt is created at seq 1 with
// its uid and then rises by exactly 1, or the whole batch is refused; with `members`, a team's
// receipts and hour documents need a membership.
function fakePort(
  seed: Record<string, Record<string, PortScalar>> = {},
  options: FakeOptions = {},
) {
  const docs = new Map<string, Record<string, PortScalar>>(Object.entries(seed));
  const commits: WriteOp[][] = [];
  const reads: string[] = [];
  const denied = new Set<string>();
  let lockedOut = false;
  let failNext: 'network' | 'after-commit' | null = null;
  const uid = options.uid ?? UID;
  const checksUid = options.uid !== undefined;
  const teamOf = (path: string) => /^teams\/([^/]+)\//.exec(path)?.[1] ?? null;
  const member = (teamId: string | null) =>
    teamId === null || options.members !== true || docs.has(`teams/${teamId}/members/${uid}`);
  const ownPointer = (path: string) =>
    !checksUid || !path.startsWith('users/') || path === `users/${uid}`;
  const port: TeamDataPort = {
    async get(path) {
      reads.push(path);
      if (lockedOut || !member(teamOf(path)) || !ownPointer(path))
        throw new PortError('permission-denied');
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
      if (lockedOut) throw new PortError('permission-denied');
      for (const op of ops) {
        const teamId = teamOf(op.path);
        if (!member(teamId) || (teamId !== null && denied.has(teamId)))
          throw new PortError('permission-denied');
        if (op.op !== 'set' || !op.path.includes('/clients/')) continue;
        const before = docs.get(op.path)?.seq;
        const seq = op.data.seq;
        const expected = typeof before === 'number' ? before + 1 : 1;
        if (seq !== expected || (checksUid && before === undefined && op.data.uid !== uid))
          throw new PortError('permission-denied');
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
    // Every write to the team is refused, whatever it carries (a clock far ahead of the rules' hour
    // window), while reads still answer: a denial the flusher can't explain.
    deny(teamId: string) {
      denied.add(teamId);
    },
    // App Check refusing this browser: every read and every write is refused, the user's own
    // pointer included.
    lockOut() {
      lockedOut = true;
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

async function putRow(
  db: IDBPDatabase<RatchetDB>,
  teamId: string,
  edit: (row: OutboxRow) => void,
  hour = HOUR,
) {
  const row = emptyRow(teamId, hour);
  edit(row);
  await db.put('outbox', row);
}

async function outbox(db: IDBPDatabase<RatchetDB>) {
  return (await db.getAll('outbox')).map(asOutboxRow);
}

function flusher(db: IDBPDatabase<RatchetDB>, port: TeamDataPort, more: Partial<FlusherDeps> = {}) {
  return createFlusher({
    db,
    port: async () => port,
    uid: () => UID,
    online: () => true,
    locks: freeLocks,
    clock: { now: () => Date.now() },
    newClientId: () => CLIENT,
    ...more,
  });
}

const receipt = (teamId: string) => `teams/${teamId}/clients/${CLIENT}`;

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
    // The receipt is read before the first batch to a team this client has no seq for.
    expect(fake.reads).toEqual([receipt(SANDBOX)]);
    const [hours, detail] = fake.commits as [WriteOp[], WriteOp[]];
    const [hoursDoc, receipt1] = hours as [WriteOp & { op: 'set' }, WriteOp & { op: 'set' }];
    expect(hoursDoc.path).toBe(`teams/${SANDBOX}/hours/${HOUR}`);
    expect(hoursDoc.merge).toBe(true);
    expect(Object.keys(hoursDoc.data)).toEqual(['v', ...HOURS_KEYS]);
    expect(hoursDoc.data.reviewed).toEqual({ $increment: 1 });
    expect(hoursDoc.data.localOnly).toEqual({ $increment: 0 });
    expect(receipt1).toEqual({
      op: 'set',
      path: receipt(SANDBOX),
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
    const fake = fakePort({ [receipt(SANDBOX)]: { uid: UID, seq: 5 } });
    await flusher(db, fake.port).flushPass();
    const seqs = fake.commits.map((ops) => [ops[1]?.path, dataOf(ops[1]).seq]);
    expect(seqs).toEqual(
      expect.arrayContaining([
        [receipt(SANDBOX), 6],
        [receipt(TEAM), 1],
      ]),
    );
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)?.seqByTeam).toEqual({
      [SANDBOX]: 7,
      [TEAM]: 2,
    });
  });

  test('a known seq is used without reading the receipt again', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort();
    const f = flusher(db, fake.port);
    await f.flushPass();
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
    });
    fake.reads.length = 0;
    expect(await f.flushPass()).toMatchObject({ batches: 1, failed: 0 });
    expect(fake.reads).toEqual([]);
    expect(fake.docs.get(receipt(SANDBOX))?.seq).toBe(2);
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
      id: CLIENT,
      uid: UID,
      seqByTeam: { [SANDBOX]: 2 },
    });
  });
});

describe('crashes (D-27, D-40)', () => {
  test('a crash before the commit lands: the next pass reads the receipt, finds the old seq and resends once', async () => {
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
    fake.reads.length = 0;
    expect(await f.flushPass()).toMatchObject({ batches: 1, failed: 0 });
    expect(fake.reads).toEqual([receipt(SANDBOX)]);
    expect(fake.commits.map((ops) => dataOf(ops[1]).seq)).toEqual([1, 1]);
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

  test('a crash between the commit and the clear: the receipt at the inflight seq means sent, so the pass subtracts and sends nothing', async () => {
    const db = await database();
    // What the page left: the batch committed (receipt at 3), the row still holds it in flight,
    // and the cached seq is behind.
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 2;
      row.inflight = { teamId: TEAM, part: 'hours', seq: 3, sent: { reviewed: 2 } };
    });
    await db.put('meta', {
      key: CLIENT_KEY,
      value: { id: CLIENT, uid: UID, seqByTeam: { [TEAM]: 3 } },
    });
    const fake = fakePort({
      [receipt(TEAM)]: { uid: UID, seq: 3 },
      [`teams/${TEAM}/hours/${HOUR}`]: { v: 1, reviewed: 2 },
    });
    expect(await flusher(db, fake.port).flushPass()).toEqual({
      kind: 'done',
      batches: 0,
      failed: 0,
    });
    expect(fake.commits).toEqual([]);
    expect(await db.getAll('outbox')).toEqual([]);
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)?.seqByTeam[TEAM]).toBe(4);
  });
});

describe('chunking to the caps (D-18, Pitfall 2)', () => {
  test('a callTriage delta of 2,000 against a cap of 960 goes out as 960, 960 and 80; no batch exceeds any cap', async () => {
    const db = await database();
    await putRow(db, SANDBOX, (row) => {
      row.hours.callTriage = 2_000;
      row.hours.reviewed = 300;
      row.hours.costMicro = 1_786_000;
    });
    const fake = fakePort();
    expect(CAPS.callTriage).toBe(960);
    expect(await flusher(db, fake.port).flushPass()).toMatchObject({ batches: 3, failed: 0 });
    const sent = fake.commits.map((ops) => dataOf(ops[0]));
    expect(sent.map((data) => data.callTriage)).toEqual([
      { $increment: 960 },
      { $increment: 960 },
      { $increment: 80 },
    ]);
    for (const data of sent) {
      for (const key of PART_KEYS.hours) {
        const n = (data[key] as { $increment: number }).$increment;
        expect(n).toBeLessThanOrEqual(CAPS[key as CounterKey]);
      }
    }
    expect(fake.docs.get(`teams/${SANDBOX}/hours/${HOUR}`)).toMatchObject({
      callTriage: 2_000,
      reviewed: 300,
      costMicro: 1_786_000,
    });
  });
});

describe('age (D-18, Pitfall 2)', () => {
  test('a row 30 days old is dropped with metrics.row-too-old and counted in pending.dropped; a row 29 days old flushes', async () => {
    const db = await database();
    const now = Date.UTC(2026, 10, 23, 12, 20);
    const old = hourKey(now - 30 * DAY);
    const kept = hourKey(now - 29 * DAY);
    await putRow(
      db,
      SANDBOX,
      (row) => {
        row.hours.reviewed = 1;
      },
      old,
    );
    await putRow(
      db,
      SANDBOX,
      (row) => {
        row.hours.reviewed = 1;
      },
      kept,
    );
    const fake = fakePort();
    const codes: string[] = [];
    const f = flusher(db, fake.port, {
      clock: { now: () => now },
      log: (code) => codes.push(code),
    });
    expect(await f.flushPass()).toMatchObject({ batches: 1, failed: 0 });
    expect(codes).toEqual(['metrics.row-too-old']);
    expect(fake.commits.map((ops) => ops[0]?.path)).toEqual([`teams/${SANDBOX}/hours/${kept}`]);
    expect(await db.getAll('outbox')).toEqual([]);
    expect((await readPending(db)).dropped).toBe(1);
  });
});

describe('unassigned rows (D-27)', () => {
  test('counts recorded before any team wait, then move to the first current team and flush there', async () => {
    const db = await database();
    await putRow(db, '~unassigned', (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort();
    let team: string | null = null;
    const f = flusher(db, fake.port, { currentTeam: () => team });
    expect(await f.flushPass()).toMatchObject({ batches: 0 });
    expect(fake.commits).toEqual([]);
    team = TEAM;
    expect(await f.flushPass()).toMatchObject({ batches: 1, failed: 0 });
    expect(fake.docs.get(`teams/${TEAM}/hours/${HOUR}`)?.reviewed).toBe(1);
    expect(await db.getAll('outbox')).toEqual([]);
  });
});

describe('identity changes (D-03, D-06, D-27)', () => {
  test('a new uid gets a new client with an empty seqByTeam, and pending rows move to the new user’s current team once it is known', async () => {
    const db = await database();
    const NEW_UID = 'googleUser000000000000000001';
    await db.put('meta', {
      key: CLIENT_KEY,
      value: { id: 'old_client_0123456789', uid: UID, seqByTeam: { [SANDBOX]: 9 } },
    });
    // The anonymous sandbox's rows: one with a review, one with only a later send of a review
    // already flushed to the sandbox.
    await putRow(db, SANDBOX, (row) => {
      row.hours.reviewed = 1;
      row.hours.neverSent = 1;
    });
    await putRow(
      db,
      SANDBOX,
      (row) => {
        row.hours.afterSent = 1;
        row.hours.callShadow = 1;
      },
      '2026112215',
    );
    const fake = fakePort({}, { uid: NEW_UID });
    let uid = UID;
    let team: string | null = null;
    const codes: string[] = [];
    const ids = ['client_new_0123456789'];
    const f = flusher(db, fake.port, {
      uid: () => uid,
      currentTeam: () => team,
      newClientId: () => ids.shift() ?? 'client_extra_0123456789',
      log: (code) => codes.push(code),
    });
    uid = NEW_UID;
    await f.identityChanged(NEW_UID);
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)).toEqual({
      id: 'client_new_0123456789',
      uid: NEW_UID,
      seqByTeam: {},
    });
    // The new user's team isn't known yet: nothing is sent anywhere.
    expect(await f.flushPass()).toEqual({ kind: 'skipped', reason: 'no-team' });
    expect(fake.commits).toEqual([]);
    team = TEAM;
    expect(await f.flushPass()).toMatchObject({ batches: 2, failed: 0 });
    expect(codes).toEqual(['metrics.after-sent-dropped']);
    expect(fake.docs.get(`teams/${TEAM}/hours/${HOUR}`)).toMatchObject({
      reviewed: 1,
      neverSent: 1,
    });
    expect(fake.docs.get(`teams/${TEAM}/hours/2026112215`)).toMatchObject({
      afterSent: 0,
      callShadow: 1,
    });
    expect(fake.docs.get(`teams/${TEAM}/clients/client_new_0123456789`)).toEqual({
      uid: NEW_UID,
      seq: 2,
    });
  });
});

describe('the denied-flush diagnosis (RESEARCH Pattern 2, D-14, D-27)', () => {
  test('a stale cached seq (the receipt is ahead) is denied once, re-based from the receipt and resent in the same pass, with no backoff', async () => {
    const db = await database();
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
    });
    await db.put('meta', {
      key: CLIENT_KEY,
      value: { id: CLIENT, uid: UID, seqByTeam: { [TEAM]: 3 } },
    });
    const fake = fakePort({ [receipt(TEAM)]: { uid: UID, seq: 7 } });
    const f = flusher(db, fake.port);
    expect(await f.flushPass()).toEqual({ kind: 'done', batches: 1, failed: 0 });
    expect(fake.commits.map((ops) => dataOf(ops[1]).seq)).toEqual([3, 8]);
    expect(fake.docs.get(receipt(TEAM))?.seq).toBe(8);
    // No backoff: the next row goes at once.
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
    });
    expect(await f.flushPass()).toMatchObject({ batches: 1, failed: 0 });
  });

  test('a cached seq for a receipt that doesn’t exist is re-based to 1 and creates the receipt', async () => {
    const db = await database();
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
    });
    await db.put('meta', {
      key: CLIENT_KEY,
      value: { id: CLIENT, uid: UID, seqByTeam: { [TEAM]: 5 } },
    });
    const fake = fakePort();
    expect(await flusher(db, fake.port).flushPass()).toEqual({
      kind: 'done',
      batches: 1,
      failed: 0,
    });
    expect(fake.commits.map((ops) => dataOf(ops[1]))).toEqual([{ seq: 5 }, { uid: UID, seq: 1 }]);
  });

  test('a denial with the membership gone hands the rows to the sandbox through fallBackToSandbox; they flush there on the next pass', async () => {
    const db = await database();
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
      row.hours.neverSent = 1;
    });
    await db.put('meta', {
      key: CLIENT_KEY,
      value: { id: CLIENT, uid: UID, seqByTeam: { [TEAM]: 2 } },
    });
    // Removed from the team: its receipt and member document can't be read, its hours not written.
    const fake = fakePort(
      {
        [receipt(TEAM)]: { uid: UID, seq: 1 },
        [`teams/${SANDBOX}/members/${UID}`]: { role: 'lead' },
      },
      { members: true },
    );
    let team = TEAM;
    const lost: string[] = [];
    const f = flusher(db, fake.port, {
      currentTeam: () => team,
      membershipLost: async (teamId) => {
        lost.push(teamId);
        team = SANDBOX;
      },
    });
    expect(await f.flushPass()).toEqual({ kind: 'done', batches: 0, failed: 1 });
    expect(lost).toEqual([TEAM]);
    const moved = await outbox(db);
    expect(moved.map((row) => row?.teamId)).toEqual([SANDBOX]);
    expect(moved[0]?.inflight).toBeNull();
    expect(await f.flushPass()).toEqual({ kind: 'done', batches: 1, failed: 0 });
    expect(fake.docs.get(`teams/${SANDBOX}/hours/${HOUR}`)).toMatchObject({
      reviewed: 1,
      neverSent: 1,
    });
  });

  // Review A CR-01: a refused member read means the membership is gone only while the user can
  // still read their own pointer, the plane's confirmLost rule. App Check refusing this browser
  // refuses that read too, and so does Firestore once Auth runs as someone else (another context
  // signed out or switched accounts while this page still flushes as the uid before).
  test.each([
    ['App Check refuses this browser', null, 'locked out'],
    ['App Check refuses this browser', 3, 'locked out'],
    ['Auth already runs as another user', null, 'another user'],
    ['Auth already runs as another user', 3, 'another user'],
  ] as const)(
    '%s (cached seq %s): the team backs off, keeps its rows, and no fallback runs',
    async (_why, cachedSeq, refusal) => {
      const db = await database();
      await putRow(db, TEAM, (row) => {
        row.hours.reviewed = 1;
        row.hours.neverSent = 1;
      });
      if (cachedSeq !== null) {
        await db.put('meta', {
          key: CLIENT_KEY,
          value: { id: CLIENT, uid: UID, seqByTeam: { [TEAM]: cachedSeq } },
        });
      }
      const fake = fakePort(
        {
          [receipt(TEAM)]: { uid: UID, seq: 2 },
          [`teams/${TEAM}/members/${UID}`]: { role: 'agent' },
          [`users/${UID}`]: { teamId: TEAM },
        },
        refusal === 'another user'
          ? { members: true, uid: 'someoneElse0000000000000001' }
          : { members: true },
      );
      if (refusal === 'locked out') fake.lockOut();
      let now = Date.UTC(2026, 10, 23, 12);
      const lost: string[] = [];
      const f = flusher(db, fake.port, {
        clock: { now: () => now },
        currentTeam: () => TEAM,
        membershipLost: async (teamId) => {
          lost.push(teamId);
        },
      });
      expect(await f.flushPass()).toEqual({ kind: 'done', batches: 0, failed: 1 });
      expect(lost).toEqual([]);
      expect((await outbox(db)).map((row) => [row?.teamId, row?.hours, row?.inflight])).toEqual([
        [TEAM, expect.objectContaining({ reviewed: 1, neverSent: 1 }), null],
      ]);
      // It waits like any denial it can't explain: nothing is read or sent for 30 s.
      const asked = [fake.reads.length, fake.commits.length];
      now += BACKOFF_FIRST_MS - 1;
      expect(await f.flushPass()).toEqual({ kind: 'done', batches: 0, failed: 1 });
      expect([fake.reads.length, fake.commits.length]).toEqual(asked);
    },
  );

  test('a well-formed row with a matching receipt and a membership, denied again and again, waits 30 s, 60 s, 120 s, up to 30 minutes', async () => {
    const db = await database();
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
    });
    const fake = fakePort(
      {
        [receipt(TEAM)]: { uid: UID, seq: 4 },
        [`teams/${TEAM}/members/${UID}`]: { role: 'agent' },
      },
      { members: true },
    );
    fake.deny(TEAM);
    let now = Date.UTC(2026, 10, 23, 12);
    const f = flusher(db, fake.port, { clock: { now: () => now } });
    const attempt = async () => {
      const before = fake.commits.length;
      const outcome = await f.flushPass();
      expect(outcome).toMatchObject({ kind: 'done', batches: 0, failed: 1 });
      return fake.commits.length > before;
    };
    expect(BACKOFF_FIRST_MS).toBe(30_000);
    expect(BACKOFF_MAX_MS).toBe(30 * 60_000);
    expect(await attempt()).toBe(true);
    const waits = [30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000];
    for (const wait of waits) {
      now += wait - 1;
      expect(await attempt()).toBe(false);
      now += 1;
      expect(await attempt()).toBe(true);
    }
    // Each denied batch left nothing in flight and the counts in place.
    expect((await outbox(db))[0]).toMatchObject({ inflight: null, hours: { reviewed: 1 } });
    expect(fake.docs.has(`teams/${TEAM}/hours/${HOUR}`)).toBe(false);
  });
});

// A ticket's log with the ticket's text wherever events carry text: the answer's and the label's
// fields, the draft and its stream, a check's answer, an error's message.
function ticketCarrying(text: string, start: number): TicketEvent[] {
  const answer: TriageAnswer = {
    category: 'damaged_item',
    urgency: 'medium',
    sentiment: 'negative',
    order_id: text.slice(0, 30),
    product: text.slice(5, 90),
    customer_name: text.slice(-40),
    amount: '',
  };
  const bodies: [number, TicketEventBody][] = [
    [0, { type: 'received', localOnly: false, online: true, chars: text.length }],
    [5, { type: 'cloud.send', kind: 'triage', promptHash: 'p' }],
    [900, { type: 'cloud.field', key: 'category', value: 'damaged_item' }],
    [
      1_000,
      {
        type: 'answer',
        source: 'in_cloud',
        verified: true,
        route: 'cloud',
        answer,
        urgencyState: 'as_answered',
      },
    ],
    [1_100, { type: 'draft.started', tier: 'cloud', reason: 'auto', promptHash: 'd' }],
    [1_200, { type: 'draft.delta', text: text.slice(0, 300) }],
    [1_900, { type: 'draft.done', tier: 'cloud', text, latencyMs: 800 }],
    [
      9_000,
      { type: 'finalized', reason: 'corrected', label: { ...answer, product: text.slice(-70) } },
    ],
    [9_001, { type: 'urgency.state', state: 'agent_confirmed' }],
    [60_000, { type: 'check.done', kind: 'shadow', result: 'changed', answer, urgency: null }],
    [
      61_000,
      {
        type: 'cloud.unavailable',
        kind: 'cue',
        error: { tier: 'cloud', name: 'Error', message: text.slice(0, 120) },
      },
    ],
  ];
  return bodies.map(
    ([offset, body], seq) =>
      ({ v: 1, ticketId: 't', seq, at: start + offset, ...body }) as TicketEvent,
  );
}

const textArb = fc.oneof(
  fc.string({ unit: 'grapheme', minLength: 8, maxLength: 400 }),
  fc
    .array(fc.constantFrom('&amp;', '&quot;', '&#x27;', '<script>', '</b>', 'ü', '\\n', '"'), {
      minLength: 4,
      maxLength: 200,
    })
    .map((parts) => parts.join('')),
  fc.string({ unit: 'grapheme-ascii', minLength: 20_000, maxLength: 27_000 }),
);

describe('no ticket text in any flush operation (PRIV-02)', () => {
  prop.prop([textArb], { seed: 2406, numRuns: 40 })(
    'no 8-character run of the text reaches the JSON of any batch built from its deltas',
    (text) => {
      const start = Date.UTC(2026, 10, 23, 9, 15);
      const result = deriveDeltas({
        events: ticketCarrying(text, start),
        sends: [
          { ticketId: 't', kind: 'triage', at: start + 5, promptHash: 'p' },
          { ticketId: 't', kind: 'shadow', at: start + 59_000, promptHash: 's' },
        ],
        copies: [{ at: start + 30_000, counted: true, editRatio: 0.2, tier: 'cloud' }],
        marker: NEW_MARKER,
        policy: { draftHeavyEditRatio: 0.3, cloudModelId: 'gemini-3.8-flash' },
      });
      const ops: WriteOp[] = [];
      for (const delta of result.rows) {
        const row = addDeltas(emptyRow(TEAM, delta.hourKey), delta);
        for (const part of ['hours', 'hourDetail'] as const)
          ops.push(...buildBatch(row, part, row[part], { clientId: CLIENT, uid: UID, seq: 1 }));
      }
      expect(ops.length).toBeGreaterThan(0);
      const payload = JSON.stringify(ops);
      const inPayload = new Set<string>();
      for (let i = 0; i + 8 <= payload.length; i += 1) inPayload.add(payload.slice(i, i + 8));
      const leaked: string[] = [];
      for (let i = 0; i + 8 <= text.length; i += 1) {
        const window = text.slice(i, i + 8);
        if (inPayload.has(window)) leaked.push(window);
      }
      expect(leaked).toEqual([]);
    },
  );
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

// A plane as the metrics see it: its session and current team as signals, the hooks 04-01 defined.
function fakePlane(port: TeamDataPort) {
  const session = signal<SessionState>({
    kind: 'ready',
    uid: UID,
    isAnonymous: true,
    displayName: null,
  });
  const current = signal<CurrentTeam | null>({
    teamId: TEAM,
    name: 'Northwind',
    sandbox: false,
    role: 'agent',
    since: 0,
  });
  const before = new Set<() => Promise<void>>();
  const changed = new Set<(change: { from: string; to: string }) => void>();
  const lost = new Set<(team: CurrentTeam) => void>();
  const plane: MetricsPlane = {
    session,
    current,
    data: async () => port,
    async fallBackToSandbox(teamId) {
      const team = current.peek();
      if (team?.teamId !== teamId) return;
      current.value = { teamId: UID, name: 'Sandbox', sandbox: true, role: 'lead', since: 0 };
      for (const listener of lost) listener(team);
    },
    onMembershipLost(listener) {
      lost.add(listener);
      return () => lost.delete(listener);
    },
    onIdentityChange(listener) {
      changed.add(listener);
      return () => changed.delete(listener);
    },
    beforeIdentityChange(handler) {
      before.add(handler);
      return () => before.delete(handler);
    },
  };
  return { plane, session, current, before, changed };
}

describe('the page’s metrics (metrics-root)', () => {
  test('the boot sweep counts a review its page never recorded, and a pass sends it', async () => {
    const db = await database();
    await db.put('meta', {
      key: TEAM_CURRENT_KEY,
      value: { uid: UID, teamId: TEAM, name: 'Northwind', sandbox: false, role: 'agent', since: 0 },
    });
    const tickets = createIdbTicketStore(db, { now: () => Date.now() });
    await tickets.createTicket({
      id: 'T1',
      text: 'x',
      source: { kind: 'paste' },
      createdAt: Date.now(),
    });
    for (const event of ticketCarrying('A kettle that arrived cracked', Date.now() - 120_000).slice(
      0,
      9,
    ))
      await tickets.appendEvent('T1', { ...event, ticketId: 'T1' });
    const fake = fakePort();
    const { plane } = fakePlane(fake.port);
    const metrics = createMetrics({
      db,
      plane,
      online: () => true,
      locks: freeLocks,
      clock: { now: () => Date.now() },
      wake: () => () => {},
      newClientId: () => CLIENT,
      report: () => {},
      log: () => {},
    });
    await metrics.ready;
    await vi.waitFor(() => expect(fake.docs.get(receipt(TEAM))?.seq).toBeGreaterThan(0));
    const hours = [...fake.docs].filter(([path]) => path.startsWith(`teams/${TEAM}/hours/`));
    expect(hours.reduce((n, [, doc]) => n + (doc.reviewed as number), 0)).toBe(1);
    metrics.stop();
  });

  test('before an identity change, one best-effort pass; after it, a new client and the rows move to the new team', async () => {
    const db = await database();
    const fake = fakePort();
    const { plane, session, current, before, changed } = fakePlane(fake.port);
    const ids = ['client_first_0123456789', 'client_second_012345678'];
    // Offline while the page starts, so only the passes this test asks for send anything.
    let online = false;
    const metrics = createMetrics({
      db,
      plane,
      online: () => online,
      locks: freeLocks,
      clock: { now: () => Date.now() },
      wake: () => () => {},
      newClientId: () => ids.shift() ?? 'client_extra_0123456789',
      report: () => {},
      log: () => {},
    });
    await metrics.ready;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
    });
    await putRow(
      db,
      TEAM,
      (row) => {
        row.hours.reviewed = 1;
      },
      '2026112215',
    );
    online = true;
    // The identity is about to change: the handler flushes what waits, under the old one.
    expect(before.size).toBe(1);
    for (const handler of before) await handler();
    expect(fake.commits).toHaveLength(2);
    expect(fake.docs.get(`teams/${TEAM}/clients/client_first_0123456789`)).toEqual({
      uid: UID,
      seq: 2,
    });
    // The plane takes the new identity in one go: the session, no current team yet, the listeners.
    const NEW_UID = 'googleUser000000000000000001';
    session.value = { kind: 'ready', uid: NEW_UID, isAnonymous: false, displayName: 'Dana' };
    current.value = null;
    for (const listener of changed) listener({ from: UID, to: NEW_UID });
    await putRow(
      db,
      TEAM,
      (row) => {
        row.hours.reviewed = 1;
      },
      '2026112216',
    );
    await vi.waitFor(async () =>
      expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)).toEqual({
        id: 'client_second_012345678',
        uid: NEW_UID,
        seqByTeam: {},
      }),
    );
    // Until the new user's team is known, the row waits.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.commits).toHaveLength(2);
    current.value = {
      teamId: 'NewTeamAutoId0000001',
      name: 'New',
      sandbox: false,
      role: 'lead',
      since: 0,
    };
    await vi.waitFor(async () => expect((await outbox(db)).map((row) => row?.teamId)).toEqual([]));
    expect(fake.docs.get('teams/NewTeamAutoId0000001/hours/2026112216')?.reviewed).toBe(1);
    expect(fake.docs.get('teams/NewTeamAutoId0000001/clients/client_second_012345678')).toEqual({
      uid: NEW_UID,
      seq: 1,
    });
    metrics.stop();
  });

  test('a lost membership moves the team’s rows to the sandbox', async () => {
    const db = await database();
    const fake = fakePort();
    const { plane } = fakePlane(fake.port);
    const metrics = createMetrics({
      db,
      plane,
      online: () => false,
      locks: freeLocks,
      clock: { now: () => Date.now() },
      wake: () => () => {},
      newClientId: () => CLIENT,
      report: () => {},
      log: () => {},
    });
    await metrics.ready;
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 1;
    });
    await plane.fallBackToSandbox(TEAM);
    await vi.waitFor(async () =>
      expect((await outbox(db)).map((row) => row?.teamId)).toEqual([SANDBOX]),
    );
    metrics.stop();
  });

  test('pending reads two unsent reviewed tickets and a later update as 2 reviewed', async () => {
    const db = await database();
    await putRow(db, TEAM, (row) => {
      row.hours.reviewed = 2;
    });
    await putRow(
      db,
      TEAM,
      (row) => {
        row.hours.afterSent = 1;
      },
      '2026112215',
    );
    const fake = fakePort();
    const { plane } = fakePlane(fake.port);
    const metrics = createMetrics({
      db,
      plane,
      online: () => false,
      locks: freeLocks,
      clock: { now: () => Date.now() },
      wake: () => () => {},
      newClientId: () => CLIENT,
      report: () => {},
      log: () => {},
    });
    await metrics.ready;
    await vi.waitFor(() =>
      expect(metrics.pending.value).toMatchObject({ reviewed: 2, onlyLaterUpdates: false }),
    );
    metrics.stop();
  });
});

// The rows the zero-part test leaves: every key present and integer.
test('emptyRow holds every key at 0', () => {
  const row = emptyRow(SANDBOX, HOUR);
  expect(row.hours).toEqual(zeroPart('hours'));
  expect(row.hourDetail).toEqual(zeroPart('hourDetail'));
});
