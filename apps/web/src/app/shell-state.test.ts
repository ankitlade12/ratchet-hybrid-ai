import { signal } from '@preact/signals';
import type {
  Availability,
  Clock,
  RouterHealth,
  TicketEvent,
  TicketEventBody,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbJobQueue, type JobRecord } from '../adapters/job-queue.ts';
import { createShellState, type ShellState } from './shell-state.ts';

// The shell's state (UI-SPEC W1, W13; D-25) against the real IndexedDB queue on fake-indexeddb:
// pending work is the queue's own count, and the shell recounts it when this page's check events,
// another page's hints or a change of connectivity say it may have changed.
const NOW = 1_000_000;
const shells: ShellState[] = [];
const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();

afterEach(async () => {
  for (const shell of shells.splice(0)) shell.stop();
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

// A clock that stays at NOW unless the test moves it; nothing here sleeps.
function fixedClock(): Clock {
  return { now: () => NOW, sleep: () => new Promise(() => {}) };
}

async function rig(options: { availability?: Availability | 'checking' } = {}) {
  const name = `shell-${crypto.randomUUID()}`;
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  const clock = fixedClock();
  const jobs = createIdbJobQueue(db, { clock, rng: { next: () => 0.5 } });
  const listeners = new Set<(event: TicketEvent) => void>();
  const health: RouterHealth = {
    blockedUntil: 0,
    retry: true,
    shedShadowUntil: 0,
    deviceZombie: false,
  };
  const runtime = {
    onEvent(listener: (event: TicketEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    availability: signal<Availability | 'checking'>(options.availability ?? 'available'),
    clock,
    jobs,
    router: { health: () => health },
  };
  const hints = new EventTarget();
  const online = signal(true);
  const shell = createShellState({ online, clock, hints });
  shells.push(shell);
  let seq = 0;
  const emit = (body: TicketEventBody) => {
    const event = { ...body, v: 1, ticketId: 't1', seq: seq++, at: NOW } as TicketEvent;
    for (const listener of listeners) listener(event);
  };
  const hint = (data: unknown) => hints.dispatchEvent(new MessageEvent('message', { data }));
  return { db, runtime, shell, online, emit, hint };
}

function job(id: string, state: JobRecord['state'], notBefore: number): JobRecord {
  return {
    id: `${id}:cue`,
    ticketId: id,
    kind: 'cue',
    lane: 'cloud',
    revision: 1,
    state,
    notBefore,
    createdAt: NOW,
    attempts: 0,
    owner: state === 'leased' ? 'another-page' : null,
    fence: 0,
    lastError: null,
  };
}

async function seed(db: IDBPDatabase<RatchetDB>, rows: JobRecord[]): Promise<void> {
  const tx = db.transaction('jobs', 'readwrite');
  for (const row of rows) await tx.store.put(row);
  await tx.done;
}

describe('pending checks: the queue’s own count (D-25)', () => {
  test('counts only queued rows: 2 queued and 1 leased read 2, the leased one is running', async () => {
    const { db, runtime, shell } = await rig();
    await seed(db, [
      job('a', 'queued', NOW),
      job('b', 'queued', NOW - 5_000),
      job('c', 'leased', NOW + 30_000),
    ]);
    shell.attach(runtime);
    await vi.waitFor(() => expect(shell.pending.value).toEqual({ queued: 2, retryWaiting: 0 }));
  });

  test('retry-waiting rows are the queued ones due later than now', async () => {
    const { db, runtime, shell } = await rig();
    await seed(db, [
      job('a', 'queued', NOW + 30_000),
      job('b', 'queued', NOW + 60_000),
      job('c', 'queued', NOW + 90_000),
      job('d', 'queued', NOW),
    ]);
    shell.attach(runtime);
    await vi.waitFor(() => expect(shell.pending.value).toEqual({ queued: 4, retryWaiting: 3 }));
  });

  test('nothing is pending before a runtime attaches', async () => {
    const { db, shell } = await rig();
    await seed(db, [job('a', 'queued', NOW)]);
    expect(shell.pending.value).toEqual({ queued: 0, retryWaiting: 0 });
  });

  test('recounts on a jobs-changed hint from another page', async () => {
    const { db, runtime, shell, hint } = await rig();
    shell.attach(runtime);
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(0));
    await seed(db, [job('a', 'queued', NOW)]);
    hint({ type: 'jobs-changed' });
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(1));
  });

  test('recounts on a ticket-changed hint, which another page sends after it queues a check', async () => {
    const { db, runtime, shell, hint } = await rig();
    shell.attach(runtime);
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(0));
    await seed(db, [job('a', 'queued', NOW), job('b', 'queued', NOW)]);
    hint({ type: 'ticket-changed', id: 'a' });
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(2));
  });

  test('recounts on this page’s check events', async () => {
    const { db, runtime, shell, emit } = await rig();
    shell.attach(runtime);
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(0));
    await seed(db, [job('t1', 'queued', NOW)]);
    emit({ type: 'check.queued', kind: 'cue' });
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(1));
  });

  test('a malformed hint recounts nothing', async () => {
    const { db, runtime, shell, hint, emit } = await rig();
    shell.attach(runtime);
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(0));
    await seed(db, [job('a', 'queued', NOW)]);
    hint({ type: 'jobs-changed-later' });
    hint('jobs-changed');
    // A check event afterwards proves the shell was listening all along.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(shell.pending.value.queued).toBe(0);
    emit({ type: 'check.done', kind: 'cue', result: 'same', answer: null, urgency: null });
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(1));
  });
});

describe('connectivity (W13)', () => {
  test('follows the browser: offline and online flip it, and each flip recounts', async () => {
    const { db, runtime, shell, online } = await rig();
    shell.attach(runtime);
    expect(shell.online.value).toBe(true);
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(0));
    await seed(db, [job('a', 'queued', NOW), job('b', 'queued', NOW)]);
    online.value = false;
    expect(shell.online.value).toBe(false);
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(2));
    await seed(db, [job('c', 'queued', NOW)]);
    online.value = true;
    expect(shell.online.value).toBe(true);
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(3));
  });
});

describe('the on-device state (W1, ONB-01)', () => {
  test('reads checking until a runtime attaches, then follows its availability', async () => {
    const { runtime, shell } = await rig({ availability: 'checking' });
    expect(shell.onDevice.value).toEqual({ availability: 'checking', paused: false });
    shell.attach(runtime);
    expect(shell.onDevice.value.availability).toBe('checking');
    runtime.availability.value = 'unavailable';
    expect(shell.onDevice.value).toEqual({ availability: 'unavailable', paused: false });
  });

  test('pauses after a watchdog or zombie device.unavailable, until the next device.done', async () => {
    const { runtime, shell, emit } = await rig();
    shell.attach(runtime);
    for (const detail of ['watchdog', 'zombie'] as const) {
      emit({ type: 'device.unavailable', reason: 'nano_unavailable', detail, error: null });
      expect(shell.onDevice.value.paused).toBe(true);
      emit({ type: 'device.started', promptHash: 'h', examples: 0 });
      expect(shell.onDevice.value.paused).toBe(true);
      emit({ type: 'device.done', latencyMs: 900, firstTextMs: 300, categoryMs: 400 });
      expect(shell.onDevice.value.paused).toBe(false);
    }
  });

  test('a device error or a missing model is not a pause', async () => {
    const { runtime, shell, emit } = await rig();
    shell.attach(runtime);
    emit({ type: 'device.unavailable', reason: 'nano_unavailable', detail: 'error', error: null });
    emit({ type: 'device.unavailable', reason: 'nano_missing', detail: 'missing', error: null });
    expect(shell.onDevice.value.paused).toBe(false);
  });
});
