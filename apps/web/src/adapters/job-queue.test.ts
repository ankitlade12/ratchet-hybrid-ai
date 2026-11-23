import type { JobSpec, TicketSnapshot } from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { openRatchetDb, type RatchetDB } from './idb-schema.ts';
import { backoffMs, createIdbJobQueue, type JobRecord, LEASE_MS } from './job-queue.ts';
import { createIdbTicketStore } from './ticket-store.ts';

// Plan 03-06's leased queue (D-14, ROUTE-08; research P3), on fake-indexeddb: two connections to
// one database are two pages on one storage partition (D-18).
const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

async function database(name = `jobs-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}

// A routing snapshot with only what the claim reads set to something meaningful.
function snapshot(
  ticketId: string,
  extra: { revision?: number; finalized?: boolean; localOnly?: boolean } = {},
): TicketSnapshot {
  return {
    stateVersion: 1,
    ticketId,
    revision: extra.revision ?? 1,
    input: {
      ticketId,
      text: 'Refund before my wedding',
      localOnly: extra.localOnly ?? false,
      online: false,
    },
    cleaned: 'Refund before my wedding',
    flagged: false,
    exampleIds: [],
    vote: null,
    gate1: null,
    gate2: null,
    gate3: null,
    deviceAnswer: null,
    sampleStatus: 'completed',
    deviceCategory: null,
    answerAt: 1,
    source: 'on_device',
    policy: {
      tau: 0.9,
      window: 200,
      shadowRate: 0.2,
      bankMinSize: 20,
      cloudDeadlineMs: 8000,
      draftHeavyEditRatio: 0.3,
      cloudModelId: 'test-cloud',
      thinkingLevel: 'LOW',
      promptVersion: 'v1',
      killSwitch: false,
    },
    shown: null,
    urgencyState: 'high_unverified',
    finalized: extra.finalized ?? false,
    trustAtRouting: null,
  };
}

// A ticket row with its routing snapshot, as the router leaves it before it queues a job.
async function ticket(
  db: IDBPDatabase<RatchetDB>,
  id: string,
  extra: Parameters<typeof snapshot>[1] = {},
) {
  const store = createIdbTicketStore(db, { now: () => 0 });
  await store.createTicket({
    id,
    text: 'Refund before my wedding',
    source: { kind: 'paste' },
    createdAt: 0,
  });
  await store.saveState(snapshot(id, extra));
}

function job(ticketId: string, extra: Partial<JobSpec> = {}): JobSpec {
  return {
    id: `${ticketId}:${extra.kind ?? 'cue'}`,
    ticketId,
    kind: 'cue',
    notBefore: 0,
    revision: 1,
    lane: 'cloud',
    ...extra,
  };
}

// A claim the test needs, asserted rather than assumed.
function claimed(record: JobRecord | null): JobRecord {
  expect(record).not.toBeNull();
  return record as JobRecord;
}

function queueOn(db: IDBPDatabase<RatchetDB>, now: { value: number }, draw = 0.5) {
  return createIdbJobQueue(db, { clock: { now: () => now.value }, rng: { next: () => draw } });
}

describe('claims and leases (D-14)', () => {
  test('two pages claiming at once get the job once', async () => {
    const first = await database();
    const second = await database(first.name);
    await ticket(first, 'T');
    const now = { value: 1_000 };
    const a = queueOn(first, now);
    const b = queueOn(second, now);
    await a.enqueue(job('T'));
    const claims = await Promise.all([
      a.claimNext('page-a', 'cloud', now.value),
      b.claimNext('page-b', 'cloud', now.value),
    ]);
    const won = claims.filter((claim) => claim !== null);
    expect(won).toHaveLength(1);
    expect(won[0]).toMatchObject({
      id: 'T:cue',
      state: 'leased',
      fence: 1,
      notBefore: now.value + LEASE_MS.cloud,
    });
  });

  test('after a lease expires another page claims the job at fence + 1, and the first page’s commit is refused', async () => {
    const first = await database();
    const second = await database(first.name);
    await ticket(first, 'T');
    const now = { value: 1_000 };
    const a = queueOn(first, now);
    const b = queueOn(second, now);
    await a.enqueue(job('T'));
    const held = claimed(await a.claimNext('page-a', 'cloud', now.value));
    // Inside the lease nobody else can take it.
    expect(await b.claimNext('page-b', 'cloud', now.value + LEASE_MS.cloud - 1)).toBeNull();
    now.value += LEASE_MS.cloud;
    const taken = claimed(await b.claimNext('page-b', 'cloud', now.value));
    expect(taken).toMatchObject({ owner: 'page-b', fence: held.fence + 1 });
    expect(await a.commit(held, { kind: 'done' })).toBe(false);
    expect(await a.counts(now.value)).toEqual({ waiting: 0, retryWaiting: 0, running: 1 });
    expect(await b.commit(taken, { kind: 'done' })).toBe(true);
    expect(await b.counts(now.value)).toEqual({ waiting: 0, retryWaiting: 0, running: 0 });
  });

  test('a claim deletes, instead of running, a job whose ticket is gone, finalized, on another revision, or Local only', async () => {
    const db = await database();
    await ticket(db, 'finalized', { finalized: true });
    await ticket(db, 'retriaged', { revision: 2 });
    await ticket(db, 'private', { localOnly: true });
    await ticket(db, 'live');
    const now = { value: 1_000 };
    const queue = queueOn(db, now);
    for (const id of ['gone', 'finalized', 'retriaged', 'private', 'live'])
      await queue.enqueue(job(id, { notBefore: id === 'live' ? 10 : 0 }));
    expect(await queue.claimNext('page', 'cloud', now.value)).toMatchObject({ ticketId: 'live' });
    expect(await queue.counts(now.value)).toEqual({ waiting: 0, retryWaiting: 0, running: 1 });
  });

  // Code review CR-01: the row's Local only time holds even when the snapshot came from a page that
  // saved it before Local only was turned on.
  test('a claim deletes the job of a ticket turned Local only mid-ticket, whatever its snapshot said', async () => {
    const db = await database();
    await ticket(db, 'T');
    const tickets = createIdbTicketStore(db, { now: () => 0 });
    await tickets.setLocalOnlySince('T', 500);
    await tickets.saveState(snapshot('T'));
    const now = { value: 1_000 };
    const queue = queueOn(db, now);
    await queue.enqueue(job('T'));
    expect(await queue.claimNext('page', 'cloud', now.value)).toBeNull();
    expect(await queue.counts(now.value)).toEqual({ waiting: 0, retryWaiting: 0, running: 0 });
  });

  test('only the lane asked for is claimed, and nothing before it is due', async () => {
    const db = await database();
    await ticket(db, 'T');
    const now = { value: 1_000 };
    const queue = queueOn(db, now);
    await queue.enqueue(job('T', { notBefore: 2_000 }));
    expect(await queue.claimNext('page', 'device', 5_000)).toBeNull();
    expect(await queue.claimNext('page', 'cloud', 1_999)).toBeNull();
    expect(await queue.claimNext('page', 'cloud', 2_000)).toMatchObject({ id: 'T:cue' });
  });
});

describe('enqueue and commit', () => {
  test('a newer revision’s job replaces the stale row instead of failing, and the same revision queues nothing twice', async () => {
    const db = await database();
    await ticket(db, 'T', { revision: 2 });
    const now = { value: 1_000 };
    const queue = queueOn(db, now);
    await queue.enqueue(job('T', { revision: 1 }));
    await queue.enqueue(job('T', { revision: 2, notBefore: 50 }));
    await queue.enqueue(job('T', { revision: 2, notBefore: 900 }));
    const claimed = await queue.claimNext('page', 'cloud', now.value);
    expect(claimed).toMatchObject({ revision: 2, notBefore: now.value + LEASE_MS.cloud });
    expect(await queue.counts(now.value)).toEqual({ waiting: 0, retryWaiting: 0, running: 1 });
  });

  test('done deletes the row, retry queues it again after its backoff, blocked queues it due now', async () => {
    const db = await database();
    await ticket(db, 'T');
    await ticket(db, 'U');
    const now = { value: 1_000 };
    const queue = queueOn(db, now, 0.5);
    await queue.enqueue(job('T'));
    await queue.enqueue(job('U'));

    const t = claimed(await queue.claimNext('page', 'cloud', now.value));
    // The router says not before 5 s from now; the first retry's backoff is 30 s × (0.5 + 0.5).
    expect(await queue.commit(t, { kind: 'retry', notBefore: now.value + 5_000 })).toBe(true);
    const u = claimed(await queue.claimNext('page', 'cloud', now.value));
    expect(u.ticketId).toBe('U');
    expect(await queue.commit(u, { kind: 'blocked', reason: 'offline' })).toBe(true);
    expect(await queue.counts(now.value)).toEqual({ waiting: 2, retryWaiting: 1, running: 0 });
    expect(await queue.earliestNotBefore()).toBe(now.value);

    const again = claimed(await queue.claimNext('page', 'cloud', now.value));
    expect(again).toMatchObject({ ticketId: 'U', attempts: 0 });
    expect(await queue.commit(again, { kind: 'done' })).toBe(true);
    expect(await queue.earliestNotBefore()).toBe(now.value + backoffMs(1, { next: () => 0.5 }));
    const retried = await queue.claimNext('page', 'cloud', now.value + 30_000);
    expect(retried).toMatchObject({ ticketId: 'T', attempts: 1 });
  });

  test('counts: queued rows wait, the ones due later wait for a retry, leased rows run', async () => {
    const db = await database();
    for (const id of ['due', 'later', 'leased']) await ticket(db, id);
    const now = { value: 1_000 };
    const queue = queueOn(db, now);
    await queue.enqueue(job('leased', { notBefore: 0 }));
    expect(await queue.claimNext('page', 'cloud', now.value)).toMatchObject({ ticketId: 'leased' });
    await queue.enqueue(job('due', { notBefore: now.value }));
    await queue.enqueue(job('later', { notBefore: now.value + 60_000 }));
    expect(await queue.counts(now.value)).toEqual({ waiting: 2, retryWaiting: 1, running: 1 });
  });

  test('counts by lane: a queued device sample is no cloud check, and the cloud’s rows are', async () => {
    const db = await database();
    for (const id of ['cue', 'sample', 'leased']) await ticket(db, id);
    const now = { value: 1_000 };
    const queue = queueOn(db, now);
    await queue.enqueue(job('leased', { notBefore: 0 }));
    expect(await queue.claimNext('page', 'cloud', now.value)).toMatchObject({ ticketId: 'leased' });
    await queue.enqueue(job('cue', { notBefore: now.value + 60_000 }));
    await queue.enqueue(
      job('sample', { kind: 'device_sample', lane: 'device', notBefore: now.value + 30_000 }),
    );
    expect(await queue.counts(now.value, 'cloud')).toEqual({
      waiting: 1,
      retryWaiting: 1,
      running: 1,
    });
    expect(await queue.counts(now.value, 'device')).toEqual({
      waiting: 1,
      retryWaiting: 1,
      running: 0,
    });
    expect(await queue.counts(now.value)).toEqual({ waiting: 2, retryWaiting: 2, running: 1 });
  });
});

describe('backoff (research A2)', () => {
  test('doubles from 30 s per attempt up to 300 s, with jitter from 0.5 to 1.5 times', () => {
    const at = (draw: number) => ({ next: () => draw });
    expect(backoffMs(1, at(0.5))).toBe(30_000);
    expect(backoffMs(2, at(0.5))).toBe(60_000);
    expect(backoffMs(4, at(0.5))).toBe(240_000);
    expect(backoffMs(5, at(0.5))).toBe(300_000);
    expect(backoffMs(9, at(0.5))).toBe(300_000);
    expect(backoffMs(1, at(0))).toBe(15_000);
    expect(backoffMs(1, at(0.999))).toBeCloseTo(44_970, 0);
  });
});

describe('shedding (D-14, research P3)', () => {
  const DAY = 24 * 60 * 60 * 1000;

  test('a claim drops double-checks queued more than 24 h ago, and never an urgency check or a deferred triage', async () => {
    const db = await database();
    for (const id of ['old-shadow', 'old-cue', 'old-triage', 'new-shadow']) await ticket(db, id);
    const now = { value: 0 };
    const queue = queueOn(db, now);
    await queue.enqueue(job('old-shadow', { kind: 'shadow' }));
    await queue.enqueue(job('old-cue', { kind: 'cue' }));
    await queue.enqueue(job('old-triage', { kind: 'cloud_triage' }));
    now.value = DAY;
    await queue.enqueue(job('new-shadow', { kind: 'shadow' }));
    now.value = DAY + 1;
    const claimed: string[] = [];
    for (;;) {
      const next = await queue.claimNext('page', 'cloud', now.value);
      if (next === null) break;
      claimed.push(next.id);
    }
    expect(claimed.sort()).toEqual(['new-shadow:shadow', 'old-cue:cue', 'old-triage:cloud_triage']);
  });

  test('above 50 queued double-checks a claim drops the oldest until 50 remain', async () => {
    const db = await database();
    const now = { value: 0 };
    const queue = queueOn(db, now);
    for (let i = 0; i < 53; i += 1) {
      const id = `S${String(i).padStart(2, '0')}`;
      await ticket(db, id);
      now.value = i;
      await queue.enqueue(job(id, { kind: 'shadow', notBefore: 100 - i }));
    }
    await ticket(db, 'cue');
    await queue.enqueue(job('cue', { kind: 'cue', notBefore: 1_000 }));
    now.value = 1_000;
    const first = claimed(await queue.claimNext('page', 'cloud', now.value));
    // The three oldest double-checks are gone; the rest, and the urgency check, stay.
    expect(['S00', 'S01', 'S02']).not.toContain(first.ticketId);
    expect(await queue.counts(now.value)).toEqual({ waiting: 50, retryWaiting: 0, running: 1 });
    const left: string[] = [];
    for (;;) {
      const next = await queue.claimNext('page', 'cloud', now.value);
      if (next === null) break;
      left.push(next.ticketId);
    }
    expect([first.ticketId, ...left].sort()).toEqual(
      [...Array.from({ length: 50 }, (_, i) => `S${String(i + 3).padStart(2, '0')}`), 'cue'].sort(),
    );
  });
});
