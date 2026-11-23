import type { Clock, JobDisposition, JobSpec, TicketSnapshot } from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbJobQueue, type IdbJobQueue, LEASE_MS } from '../adapters/job-queue.ts';
import { createIdbTicketStore } from '../adapters/ticket-store.ts';
import { type JobRunner, startJobRunner } from './job-runner.ts';

// The JobRunner (D-14; research P3) against the real IndexedDB queue on fake-indexeddb, with a
// scripted router, a clock the test moves by hand, and stand-ins for the page's window and
// document. Node 24's navigator.locks is shared by every runner here, as by a browser's pages.
const connections: IDBPDatabase<RatchetDB>[] = [];
const runners: JobRunner[] = [];
const names = new Set<string>();
afterEach(async () => {
  for (const runner of runners.splice(0)) runner.stop();
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

async function database(name = `runner-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}

// A clock whose time moves only when the test says so; sleeps resolve as it passes them.
function manualClock(start = 1_000) {
  let now = start;
  const sleeps = new Set<{ at: number; resolve: () => void }>();
  const clock: Clock & { advance(ms: number): void; sleeping(): number[] } = {
    now: () => now,
    sleep(ms, signal) {
      return new Promise<void>((resolve, reject) => {
        const entry = { at: now + Math.max(0, ms), resolve };
        sleeps.add(entry);
        signal?.addEventListener(
          'abort',
          () => {
            sleeps.delete(entry);
            reject(signal.reason);
          },
          { once: true },
        );
      });
    },
    advance(ms) {
      now += ms;
      for (const entry of [...sleeps]) {
        if (entry.at > now) continue;
        sleeps.delete(entry);
        entry.resolve();
      }
    },
    sleeping: () => [...sleeps].map((entry) => entry.at),
  };
  return clock;
}

function snapshot(ticketId: string): TicketSnapshot {
  return {
    stateVersion: 1,
    ticketId,
    revision: 1,
    input: { ticketId, text: 'Refund before my wedding', localOnly: false, online: true },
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
    urgencyState: 'high_check_pending',
    finalized: false,
    trustAtRouting: null,
  };
}

async function ticket(db: IDBPDatabase<RatchetDB>, id: string) {
  const store = createIdbTicketStore(db, { now: () => 0 });
  await store.createTicket({ id, text: 'Refund', source: { kind: 'paste' }, createdAt: 0 });
  await store.saveState(snapshot(id));
}

function job(ticketId: string, notBefore = 0): JobSpec {
  return { id: `${ticketId}:cue`, ticketId, kind: 'cue', notBefore, revision: 1, lane: 'cloud' };
}

type Page = {
  queue: IdbJobQueue;
  runner: JobRunner;
  ran: string[];
  online: { value: boolean };
  visible: { value: boolean };
  win: EventTarget;
  doc: EventTarget;
  // What the next runs return, in order; then done.
  dispositions: JobDisposition[];
  // A run that waits for the test before it returns.
  hold: { value: Promise<void> | null };
  laneIdle: { value: Promise<void> };
};

function page(
  db: IDBPDatabase<RatchetDB>,
  clock: ReturnType<typeof manualClock>,
  options: {
    online?: boolean;
    visible?: boolean;
    owner?: string;
    settled?: (ticketId: string) => Promise<void>;
  } = {},
): Page {
  const queue = createIdbJobQueue(db, { clock, rng: { next: () => 0.5 } });
  const state: Omit<Page, 'runner'> = {
    queue,
    ran: [],
    online: { value: options.online ?? true },
    visible: { value: options.visible ?? true },
    win: new EventTarget(),
    doc: new EventTarget(),
    dispositions: [],
    hold: { value: null },
    laneIdle: { value: Promise.resolve() },
  };
  const runner = startJobRunner({
    queue,
    router: {
      async runJob(claimed) {
        state.ran.push(claimed.ticketId);
        if (state.hold.value !== null) await state.hold.value;
        const next = state.dispositions.shift() ?? { kind: 'done' };
        // The router says blocked only when the connectivity the runner reads says offline too.
        if (next.kind === 'blocked') state.online.value = false;
        return next;
      },
      laneIdle: () => state.laneIdle.value,
    },
    sink: () => {},
    isOnline: () => state.online.value,
    isVisible: () => state.visible.value,
    locks: navigator.locks,
    clock,
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    ...(options.settled === undefined ? {} : { settled: options.settled }),
    events: { window: state.win, document: state.doc },
  });
  runners.push(runner);
  return { ...state, runner };
}

async function settle(...pages: Page[]) {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const p of pages) await p.runner.idle();
  }
}

describe('wake triggers (D-14)', () => {
  test('boot runs what is due; a hidden page claims nothing until it is visible again', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    await createIdbJobQueue(db, { clock, rng: { next: () => 0.5 } }).enqueue(job('T'));
    const hidden = page(db, clock, { visible: false });
    await settle(hidden);
    expect(hidden.ran).toEqual([]);
    hidden.visible.value = true;
    hidden.doc.dispatchEvent(new Event('visibilitychange'));
    await settle(hidden);
    expect(hidden.ran).toEqual(['T']);
  });

  test('offline it runs no cloud job; the online event runs it', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock, { online: false });
    await p.queue.enqueue(job('T'));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual([]);
    p.online.value = true;
    p.win.dispatchEvent(new Event('online'));
    await settle(p);
    expect(p.ran).toEqual(['T']);
  });

  test('focus wakes it', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock);
    await settle(p);
    await p.queue.enqueue(job('T'));
    await settle(p);
    expect(p.ran).toEqual([]);
    p.win.dispatchEvent(new Event('focus'));
    await settle(p);
    expect(p.ran).toEqual(['T']);
  });

  test('a pointerdown or keydown wakes it, at most once every 2 s', async () => {
    const db = await database();
    for (const id of ['T', 'U']) await ticket(db, id);
    const clock = manualClock();
    const p = page(db, clock);
    await settle(p);
    await p.queue.enqueue(job('T'));
    p.win.dispatchEvent(new Event('pointerdown'));
    await settle(p);
    expect(p.ran).toEqual(['T']);
    await p.queue.enqueue(job('U'));
    clock.advance(1_999);
    p.win.dispatchEvent(new Event('keydown'));
    await settle(p);
    expect(p.ran).toEqual(['T']);
    clock.advance(1);
    p.win.dispatchEvent(new Event('keydown'));
    await settle(p);
    expect(p.ran).toEqual(['T', 'U']);
  });

  test('a timer at the earliest notBefore wakes it, and no timer runs without work', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock);
    await settle(p);
    expect(clock.sleeping()).toEqual([]);
    await p.queue.enqueue(job('T', clock.now() + 5_000));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual([]);
    expect(clock.sleeping()).toEqual([clock.now() + 5_000]);
    clock.advance(5_000);
    await settle(p);
    expect(p.ran).toEqual(['T']);
    expect(clock.sleeping()).toEqual([]);
  });

  test('a job due again after a retry runs when its backoff ends', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock);
    p.dispositions.push({ kind: 'retry', notBefore: clock.now() });
    await p.queue.enqueue(job('T'));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual(['T']);
    // The first retry waits 30 s × (0.5 + 0.5).
    expect(clock.sleeping()).toEqual([clock.now() + 30_000]);
    clock.advance(30_000);
    await settle(p);
    expect(p.ran).toEqual(['T', 'T']);
  });

  test('the end of a foreground device call wakes it once the lane is idle', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock);
    await settle(p);
    await p.queue.enqueue(job('T'));
    const lane = Promise.withResolvers<void>();
    p.laneIdle.value = lane.promise;
    p.runner.afterForeground();
    await settle(p);
    expect(p.ran).toEqual([]);
    lane.resolve();
    await settle(p);
    expect(p.ran).toEqual(['T']);
  });

  test('a run blocked by a lost connection waits for the online event instead of looping', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock);
    p.dispositions.push({ kind: 'blocked', reason: 'offline' });
    await p.queue.enqueue(job('T'));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual(['T']);
    p.online.value = true;
    p.win.dispatchEvent(new Event('online'));
    await settle(p);
    expect(p.ran).toEqual(['T', 'T']);
  });
});

describe('two pages (D-14, D-18)', () => {
  test('two runners on two connections run one job once', async () => {
    const first = await database();
    const second = await database(first.name);
    await ticket(first, 'T');
    const clock = manualClock();
    await createIdbJobQueue(first, { clock, rng: { next: () => 0.5 } }).enqueue(job('T'));
    const a = page(first, clock, { owner: 'page-a' });
    const b = page(second, clock, { owner: 'page-b' });
    a.runner.wake();
    b.runner.wake();
    await settle(a, b);
    expect([...a.ran, ...b.ran]).toEqual(['T']);
  });

  test('a lease that runs out mid-run lets another page take the job, and the first page’s commit is refused', async () => {
    const first = await database();
    const second = await database(first.name);
    await ticket(first, 'T');
    const clock = manualClock();
    const a = page(first, clock, { owner: 'page-a' });
    const b = page(second, clock, { owner: 'page-b', visible: false });
    const release = Promise.withResolvers<void>();
    a.hold.value = release.promise;
    // Page A would put the job back for a retry, if its claim were still the job's lease.
    a.dispositions.push({ kind: 'retry', notBefore: clock.now() });
    await a.queue.enqueue(job('T'));
    a.runner.wake();
    await vi.waitFor(() => expect(a.ran).toEqual(['T']));
    clock.advance(LEASE_MS.cloud);
    b.visible.value = true;
    b.doc.dispatchEvent(new Event('visibilitychange'));
    await settle(b);
    expect(b.ran).toEqual(['T']);
    release.resolve();
    await settle(a, b);
    // Page B's commit deleted the row; page A's stale fence put nothing back.
    expect(await a.queue.counts(clock.now())).toEqual({ waiting: 0, retryWaiting: 0, running: 0 });
  });
});

describe('commits wait for the writes a job caused (D-14, D-13)', () => {
  test('a job’s fenced commit waits for settled(ticketId), so a slow capture lands before the row goes', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const writes = Promise.withResolvers<void>();
    const asked: string[] = [];
    const p = page(db, clock, {
      settled: (ticketId) => {
        asked.push(ticketId);
        return writes.promise;
      },
    });
    await p.queue.enqueue(job('T'));
    p.runner.wake();
    await vi.waitFor(() => expect(asked).toEqual(['T']));
    expect(p.ran).toEqual(['T']);
    // The run is over, but its writes have not landed: the job is still leased.
    expect(await p.queue.counts(clock.now())).toEqual({ waiting: 0, retryWaiting: 0, running: 1 });
    writes.resolve();
    await settle(p);
    expect(await p.queue.counts(clock.now())).toEqual({ waiting: 0, retryWaiting: 0, running: 0 });
  });
});

// Plan 03-10 (D-14, ROUTE-08): a retried trust sample runs on the device lane: only in a visible
// page, only while this page's router lane is idle (laneIdle() resolves at once), with or without a
// connection, and once across pages, since the claim leases it in one transaction.
function deviceJob(ticketId: string, notBefore = 0): JobSpec {
  return {
    id: `${ticketId}:device_sample`,
    ticketId,
    kind: 'device_sample',
    notBefore,
    revision: 1,
    lane: 'device',
  };
}

describe('the device lane (D-14)', () => {
  test('a visible page runs a due device job while the lane is idle, offline too', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock, { online: false });
    await p.queue.enqueue(deviceJob('T'));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual(['T']);
    expect(await p.queue.counts(clock.now())).toEqual({ waiting: 0, retryWaiting: 0, running: 0 });
  });

  test('a hidden page runs no device job until it is visible again', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock, { visible: false });
    await p.queue.enqueue(deviceJob('T'));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual([]);
    p.visible.value = true;
    p.doc.dispatchEvent(new Event('visibilitychange'));
    await settle(p);
    expect(p.ran).toEqual(['T']);
  });

  test('while the lane is busy nothing is claimed; the job runs once laneIdle() resolves', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock);
    // Boot's drain has run on an idle lane; then a device call takes the lane.
    await settle(p);
    const lane = Promise.withResolvers<void>();
    p.laneIdle.value = lane.promise;
    await p.queue.enqueue(deviceJob('T'));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual([]);
    // Still queued, never leased: another page may run it meanwhile.
    expect(await p.queue.counts(clock.now())).toEqual({ waiting: 1, retryWaiting: 0, running: 0 });
    lane.resolve();
    await settle(p);
    expect(p.ran).toEqual(['T']);
  });

  test('a device job due later wakes the runner when it falls due', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    const p = page(db, clock);
    await settle(p);
    await p.queue.enqueue(deviceJob('T', clock.now() + 15_000));
    p.runner.wake();
    await settle(p);
    expect(p.ran).toEqual([]);
    expect(clock.sleeping()).toEqual([clock.now() + 15_000]);
    clock.advance(15_000);
    await settle(p);
    expect(p.ran).toEqual(['T']);
  });

  test('two pages on two connections run one device job once', async () => {
    const first = await database();
    const second = await database(first.name);
    await ticket(first, 'T');
    const clock = manualClock();
    await createIdbJobQueue(first, { clock, rng: { next: () => 0.5 } }).enqueue(deviceJob('T'));
    const a = page(first, clock, { owner: 'page-a' });
    const b = page(second, clock, { owner: 'page-b' });
    a.runner.wake();
    b.runner.wake();
    await settle(a, b);
    expect([...a.ran, ...b.ran]).toEqual(['T']);
  });
});

// Plan 03-10 (D-13): a job's row keeps its ticket's text, so after each commit the runner asks the
// store to purge that ticket, whose own checks refuse while a jobs row, an open state or a
// current surface remains. The runtime hears each drain's end, to try the tickets it holds again.
describe('text retention after a commit (D-13)', () => {
  test('after each commit the runner purges the job’s ticket: refused while another jobs row is left, done once none is', async () => {
    const db = await database();
    const clock = manualClock();
    const store = createIdbTicketStore(db, clock);
    for (const id of ['T', 'V']) await ticket(db, id);
    const queue = createIdbJobQueue(db, { clock, rng: { next: () => 0.5 } });
    await queue.enqueue(job('T'));
    // T keeps a second job, due in an hour; V has only the one.
    await queue.enqueue({ ...job('T', clock.now() + 3_600_000), id: 'T:shadow', kind: 'shadow' });
    await queue.enqueue(job('V'));
    const purged: [string, boolean][] = [];
    const runner = startJobRunner({
      queue,
      // The agent confirms each ticket while its check runs (another page's Confirm).
      router: {
        async runJob(claimed) {
          await store.saveState({ ...snapshot(claimed.ticketId), finalized: true });
          return { kind: 'done' };
        },
        laneIdle: () => Promise.resolve(),
      },
      tickets: {
        async purge(id) {
          const done = await store.purge(id);
          purged.push([id, done]);
          return done;
        },
      },
      sink: () => {},
      isOnline: () => true,
      isVisible: () => true,
      locks: navigator.locks,
      clock,
      events: { window: new EventTarget(), document: new EventTarget() },
    });
    runners.push(runner);
    await vi.waitFor(() => expect(purged).toHaveLength(2));
    expect(purged.sort()).toEqual([
      ['T', false],
      ['V', true],
    ]);
    expect(await store.ticket('T')).toMatchObject({ text: 'Refund', purged: false });
    expect(await store.ticket('V')).toMatchObject({ text: '', purged: true });
  });

  test('each drain’s end is reported, so tickets held back by a job the claim dropped can go', async () => {
    const db = await database();
    await ticket(db, 'T');
    const clock = manualClock();
    let drains = 0;
    const queue = createIdbJobQueue(db, { clock, rng: { next: () => 0.5 } });
    const runner = startJobRunner({
      queue,
      router: { runJob: async () => ({ kind: 'done' }), laneIdle: () => Promise.resolve() },
      sink: () => {},
      isOnline: () => true,
      isVisible: () => true,
      locks: navigator.locks,
      clock,
      drained: () => {
        drains += 1;
      },
      events: { window: new EventTarget(), document: new EventTarget() },
    });
    runners.push(runner);
    await vi.waitFor(() => expect(drains).toBe(1));
    await queue.enqueue(job('T'));
    runner.wake();
    await vi.waitFor(() => expect(drains).toBe(2));
  });
});
