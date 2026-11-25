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
import type { OnDeviceFacts } from '../workspace/on-device-state.ts';
import { stripItems } from '../workspace/strip-items.ts';
import {
  BACK_ONLINE_MS,
  bootFacts,
  createShellState,
  readShell,
  type ShellState,
  type StorageState,
} from './shell-state.ts';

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

// A clock whose time moves only when the test says so; sleeps resolve as it passes them.
function manualClock(start = NOW) {
  let now = start;
  const sleeps = new Set<{ at: number; resolve: () => void }>();
  const clock: Clock & { advance(ms: number): void } = {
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
  };
  return clock;
}

type RigOptions = {
  availability?: Availability | 'checking';
  online?: boolean;
  storage?: StorageState;
  updateReady?: boolean;
  appCheckStuck?: boolean;
  appCheckRefused?: boolean;
  // The resolved policy's kill switch when the runtime attaches (D-33).
  killSwitch?: boolean;
};

async function rig(options: RigOptions = {}) {
  const name = `shell-${crypto.randomUUID()}`;
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  const clock = manualClock();
  const jobs = createIdbJobQueue(db, { clock, rng: { next: () => 0.5 } });
  const listeners = new Set<(event: TicketEvent) => void>();
  const health: RouterHealth = {
    blockedUntil: 0,
    retry: true,
    shedShadowUntil: 0,
    deviceZombie: false,
  };
  // The runtime's policy source: what it resolves now, and its change listeners (D-30).
  const policyListeners = new Set<() => void>();
  let killSwitch = options.killSwitch ?? false;
  const policy = {
    snapshot: () => ({ killSwitch }),
    subscribe(listener: () => void) {
      policyListeners.add(listener);
      return () => {
        policyListeners.delete(listener);
      };
    },
  };
  // A Remote Config update or a team snapshot: every listener hears a change, whatever changed.
  const setKillSwitch = (on: boolean) => {
    killSwitch = on;
    for (const listener of policyListeners) listener();
  };
  const runtime = {
    policy,
    onEvent(listener: (event: TicketEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    availability: signal<Availability | 'checking'>(options.availability ?? 'available'),
    onDevice: signal<OnDeviceFacts>({
      progress: null,
      owner: null,
      startedHere: false,
      wasAvailable: false,
      hiddenInWorkspace: false,
      error: false,
      doneAt: null,
    }),
    clock,
    jobs,
    router: { health: () => health },
  };
  const hints = new EventTarget();
  const online = signal(options.online ?? true);
  const storage = signal<StorageState>(options.storage ?? 'ok');
  const updateReady = signal(options.updateReady ?? false);
  const appCheckStuck = signal(options.appCheckStuck ?? false);
  const appCheckRefused = signal(options.appCheckRefused ?? false);
  const said: string[] = [];
  const shell = createShellState({
    online,
    clock,
    hints,
    storage,
    updateReady,
    appCheckStuck,
    appCheckRefused,
    announce: (message) => said.push(message),
  });
  shells.push(shell);
  let seq = 0;
  const emit = (body: TicketEventBody) => {
    const event = { ...body, v: 1, ticketId: 't1', seq: seq++, at: clock.now() } as TicketEvent;
    for (const listener of listeners) listener(event);
  };
  const hint = (data: unknown) => hints.dispatchEvent(new MessageEvent('message', { data }));
  return {
    db,
    runtime,
    shell,
    setKillSwitch,
    online,
    emit,
    hint,
    clock,
    health,
    storage,
    updateReady,
    appCheckStuck,
    appCheckRefused,
    said,
  };
}

// A cloud call's failure as the router reports it: only its status and code matter.
function cloudFailed(status: number | undefined, code = 'fetch-error'): TicketEventBody {
  return {
    type: 'cloud.unavailable',
    kind: 'triage',
    error: {
      tier: 'cloud',
      name: 'FirebaseError',
      code,
      ...(status === undefined ? {} : { status }),
      message: 'whatever the service said, which the shell never shows',
    },
  };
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

  test('a queued device sample is no check: offline it never reads as waiting for connection', async () => {
    const { db, runtime, shell } = await rig();
    await seed(db, [
      job('a', 'queued', NOW),
      {
        ...job('b', 'queued', NOW + 30_000),
        id: 'b:device_sample',
        kind: 'device_sample',
        lane: 'device',
      },
    ]);
    shell.attach(runtime);
    await vi.waitFor(() => expect(shell.pending.value).toEqual({ queued: 1, retryWaiting: 0 }));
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

  test('back online with checks waiting, it says how many for 4 s', async () => {
    const { db, runtime, shell, online, clock } = await rig();
    shell.attach(runtime);
    await seed(db, [job('a', 'queued', NOW), job('b', 'queued', NOW)]);
    online.value = false;
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(2));
    expect(shell.backOnline.value).toBeNull();
    online.value = true;
    expect(shell.backOnline.value).toEqual({ count: 2 });
    clock.advance(BACK_ONLINE_MS - 1);
    await Promise.resolve();
    expect(shell.backOnline.value).toEqual({ count: 2 });
    clock.advance(1);
    await vi.waitFor(() => expect(shell.backOnline.value).toBeNull());
  });

  test('back online with nothing waiting, there is no moment to show', async () => {
    const { runtime, shell, online } = await rig();
    shell.attach(runtime);
    online.value = false;
    online.value = true;
    expect(shell.backOnline.value).toBeNull();
  });

  test('offline again ends the moment, and a later reconnect starts a full one', async () => {
    const { db, runtime, shell, online, clock } = await rig();
    shell.attach(runtime);
    await seed(db, [job('a', 'queued', NOW)]);
    online.value = false;
    await vi.waitFor(() => expect(shell.pending.value.queued).toBe(1));
    online.value = true;
    clock.advance(3_000);
    online.value = false;
    expect(shell.backOnline.value).toBeNull();
    online.value = true;
    clock.advance(3_000);
    await Promise.resolve();
    expect(shell.backOnline.value).toEqual({ count: 1 });
    clock.advance(1_000);
    await vi.waitFor(() => expect(shell.backOnline.value).toBeNull());
  });

  test('each change is said once in the polite region, with or without usable Nano', async () => {
    const withNano = await rig();
    withNano.shell.attach(withNano.runtime);
    await seed(withNano.db, [job('a', 'queued', NOW), job('b', 'queued', NOW)]);
    withNano.online.value = false;
    await vi.waitFor(() => expect(withNano.shell.pending.value.queued).toBe(2));
    withNano.online.value = true;
    expect(withNano.said).toEqual([
      'Offline. Nano answers on this device; checks wait for connection.',
      'Back online · running 2 waiting checks',
    ]);

    const without = await rig({ availability: 'unavailable' });
    without.shell.attach(without.runtime);
    without.online.value = false;
    without.online.value = true;
    expect(without.said).toEqual([
      'Offline. New tickets wait on this device until you reconnect.',
      'Back online.',
    ]);
  });

  test('a page that opens offline announces nothing until connectivity changes', async () => {
    const { runtime, shell, said, online } = await rig({ online: false });
    shell.attach(runtime);
    expect(shell.online.value).toBe(false);
    expect(said).toEqual([]);
    online.value = true;
    expect(said).toEqual(['Back online.']);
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

  test('follows this page’s download: its percent, then unpacking, then ready', async () => {
    const { runtime, shell } = await rig({ availability: 'downloadable' });
    shell.attach(runtime);
    expect(shell.onDevice.value.download).toBeUndefined();
    runtime.onDevice.value = { ...runtime.onDevice.value, startedHere: true, progress: 0.42 };
    expect(shell.onDevice.value).toEqual({
      availability: 'downloadable',
      paused: false,
      download: { phase: 'downloading', percent: 42 },
    });
    runtime.onDevice.value = { ...runtime.onDevice.value, progress: 1 };
    expect(shell.onDevice.value.download).toEqual({ phase: 'unpacking' });
    runtime.availability.value = 'available';
    runtime.onDevice.value = { ...runtime.onDevice.value, startedHere: false, progress: null };
    expect(shell.onDevice.value).toEqual({ availability: 'available', paused: false });
  });

  test('a download another context runs shows with no percent until this page attaches', async () => {
    const { runtime, shell } = await rig({ availability: 'downloading' });
    shell.attach(runtime);
    expect(shell.onDevice.value.download).toEqual({ phase: 'downloading', percent: null });
    runtime.onDevice.value = { ...runtime.onDevice.value, startedHere: true, progress: 0.6 };
    expect(shell.onDevice.value.download).toEqual({ phase: 'downloading', percent: 60 });
  });
});

describe('the strip’s pending checks come from the queue (D-25, WORK-08)', () => {
  test('offline, 2 queued rows and 1 leased read "2 checks waiting for connection"', async () => {
    const { db, runtime, shell } = await rig({ online: false });
    await seed(db, [
      job('a', 'queued', NOW),
      job('b', 'queued', NOW + 60_000),
      job('c', 'leased', NOW + 30_000),
    ]);
    shell.attach(runtime);
    await vi.waitFor(() =>
      expect(stripItems(readShell(shell), 'tab').map((item) => item.text)).toContain(
        '2 checks waiting for connection',
      ),
    );
  });

  test('online, 3 queued rows due later than now read "3 checks waiting to retry"', async () => {
    const { db, runtime, shell } = await rig();
    await seed(db, [
      job('a', 'queued', NOW + 10_000),
      job('b', 'queued', NOW + 20_000),
      job('c', 'queued', NOW + 30_000),
      job('d', 'leased', NOW + 30_000),
    ]);
    shell.attach(runtime);
    await vi.waitFor(() =>
      expect(stripItems(readShell(shell), 'tab').map((item) => item.text)).toContain(
        '3 checks waiting to retry',
      ),
    );
  });
});

describe('the cloud’s state, from the router’s events and health (D-28, Pitfall 4)', () => {
  const CLEAR = { appCheckBlocked: false, busy: false, paused: false };

  test('starts clear', async () => {
    const { runtime, shell } = await rig();
    shell.attach(runtime);
    expect(shell.cloud.value).toEqual(CLEAR);
  });

  test('a 401 or 403, or an appCheck/ code, blocks it by App Check', async () => {
    for (const failure of [
      cloudFailed(401),
      cloudFailed(403),
      cloudFailed(undefined, 'appCheck/throttled'),
    ]) {
      const { runtime, shell, emit } = await rig();
      shell.attach(runtime);
      emit(failure);
      expect(shell.cloud.value).toEqual({ ...CLEAR, appCheckBlocked: true });
    }
  });

  // Team and the Dashboard make no cloud call, so with Firestore enforced a refused browser's
  // dashboard waited in silence (seen live on 2026-11-24); a refusal App Check gave at boot blocks it
  // the same way, so E1, and on those pages E14, says why.
  test('App Check refusing this browser at boot blocks it too, before any cloud call (D-21)', async () => {
    const { runtime, shell, appCheckRefused } = await rig();
    shell.attach(runtime);
    expect(shell.cloud.value).toEqual(CLEAR);
    appCheckRefused.value = true;
    expect(shell.cloud.value).toEqual({ ...CLEAR, appCheckBlocked: true });
  });

  test('a 429 makes it busy and a 402 pauses it', async () => {
    const busy = await rig();
    busy.shell.attach(busy.runtime);
    // The router records a 429's short backoff before it emits the failure.
    busy.health.blockedUntil = NOW + 30_000;
    busy.emit(cloudFailed(429));
    expect(busy.shell.cloud.value).toEqual({ ...CLEAR, busy: true });
    const paused = await rig();
    paused.shell.attach(paused.runtime);
    paused.emit(cloudFailed(402));
    expect(paused.shell.cloud.value).toEqual({ ...CLEAR, paused: true });
  });

  test('other failures, and a skip during the router’s backoff, change nothing', async () => {
    const { runtime, shell, emit } = await rig();
    shell.attach(runtime);
    emit(cloudFailed(500));
    emit(cloudFailed(undefined, 'error'));
    emit({ type: 'cloud.unavailable', kind: 'cue', error: null });
    emit({ type: 'cloud.timeout', kind: 'triage', deadlineMs: 8_000 });
    expect(shell.cloud.value).toEqual(CLEAR);
  });

  test('a cloud answer clears blocked and busy; paused lasts as the router’s own block does', async () => {
    const { runtime, shell, emit, health } = await rig();
    shell.attach(runtime);
    // The router's backoffs as it records them: long for a 403, unending after a 402.
    health.blockedUntil = NOW + 300_000;
    emit(cloudFailed(403));
    emit(cloudFailed(429));
    health.blockedUntil = Number.POSITIVE_INFINITY;
    emit(cloudFailed(402));
    expect(shell.cloud.value).toEqual({ appCheckBlocked: true, busy: true, paused: true });
    emit({ type: 'cloud.done', kind: 'triage', latencyMs: 1_200 });
    expect(shell.cloud.value).toEqual({ ...CLEAR, paused: true });
  });

  test('busy ends when the router’s backoff does', async () => {
    const { runtime, shell, emit, clock, health } = await rig();
    shell.attach(runtime);
    health.blockedUntil = NOW + 30_000;
    emit(cloudFailed(429));
    expect(shell.cloud.value.busy).toBe(true);
    clock.advance(29_999);
    await Promise.resolve();
    expect(shell.cloud.value.busy).toBe(true);
    clock.advance(1);
    await vi.waitFor(() => expect(shell.cloud.value.busy).toBe(false));
  });

  test('a backoff the router extends keeps it busy until the new end', async () => {
    const { runtime, shell, emit, clock, health } = await rig();
    shell.attach(runtime);
    health.blockedUntil = NOW + 30_000;
    emit(cloudFailed(429));
    health.blockedUntil = NOW + 60_000;
    clock.advance(30_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shell.cloud.value.busy).toBe(true);
    clock.advance(30_000);
    await vi.waitFor(() => expect(shell.cloud.value.busy).toBe(false));
  });
});

describe('what the live root and the service worker report', () => {
  test('storage, a waiting update and a stuck App Check pass through as they change', async () => {
    const { shell, storage, updateReady, appCheckStuck } = await rig();
    expect(shell.storage.value).toBe('ok');
    expect(shell.updateReady.value).toBe(false);
    expect(shell.appCheckStuck.value).toBe(false);
    storage.value = 'blocking';
    updateReady.value = true;
    appCheckStuck.value = true;
    expect(shell.storage.value).toBe('blocking');
    expect(shell.updateReady.value).toBe(true);
    expect(shell.appCheckStuck.value).toBe(true);
  });

  test('the live root’s boot facts start clear', () => {
    expect(bootFacts.storage.value).toBe('ok');
    expect(bootFacts.appCheckStuck.value).toBe(false);
  });
});

// Phase 4 (04-03): the shell carries the team plane's notice state, so every page that reads the
// shell hands the shared notice function the same T12, T13 and E21 facts.
describe('the team plane’s notices in the shell (D-14, D-03, D-01)', () => {
  test('nothing until a plane attaches, then whatever its notices say, live', async () => {
    const { shell } = await rig();
    expect(readShell(shell).team).toEqual({
      lost: null,
      switched: false,
      signedInElsewhere: false,
      sandboxFailed: false,
      retrying: false,
      unreachable: false,
    });
    const notices = signal({
      lost: null as { teamId: string; name: string } | null,
      switched: false,
      signedInElsewhere: false,
      sandboxFailed: false,
      retrying: false,
      unreachable: false,
    });
    shell.attachTeam({ notices });
    notices.value = {
      ...notices.value,
      lost: { teamId: 'TeamAutoId0000000001', name: 'Northwind' },
    };
    expect(readShell(shell).team?.lost).toEqual({
      teamId: 'TeamAutoId0000000001',
      name: 'Northwind',
    });
    // Attached once per page, as the runtime is.
    shell.attachTeam({ notices: signal({ ...notices.value, switched: true }) });
    expect(readShell(shell).team?.switched).toBe(false);
  });
});

// The kill switch (D-33, 04-UI-SPEC §14, §16, §19 E18): the shell follows the runtime's resolved
// policy, which is the bundled default (off) until a runtime attaches, and says each change once.
describe('the kill switch from the resolved policy (D-33)', () => {
  const PAUSED =
    'On-device answers are paused by Ratchet. The cloud answers every ticket; Nano keeps practicing.';
  const BACK = 'On-device answers are back on.';

  test('before a runtime attaches: off, the bundled default, so the strip shows no item', async () => {
    const { shell } = await rig();
    expect(shell.killSwitch.value).toBe(false);
    expect(readShell(shell).killSwitch).toBe(false);
    expect(stripItems(readShell(shell), 'tab').map((item) => item.id)).not.toContain('kill-switch');
  });

  test('it follows the policy with no reload, and the polite region says each change once', async () => {
    const { shell, runtime, setKillSwitch, said } = await rig();
    shell.attach(runtime);
    expect(shell.killSwitch.value).toBe(false);
    setKillSwitch(true);
    expect(shell.killSwitch.value).toBe(true);
    expect(stripItems(readShell(shell), 'panel').map((item) => item.id)).toContain('kill-switch');
    // Another change while it stays on (a new trust needed, say) is no news.
    setKillSwitch(true);
    setKillSwitch(false);
    expect(shell.killSwitch.value).toBe(false);
    expect(said.filter((message) => message === PAUSED || message === BACK)).toEqual([
      PAUSED,
      BACK,
    ]);
  });

  test('a kill switch already on when the runtime attaches is shown, not announced', async () => {
    const { shell, runtime, said } = await rig({ killSwitch: true });
    shell.attach(runtime);
    expect(shell.killSwitch.value).toBe(true);
    expect(said).not.toContain(PAUSED);
  });

  test('once the shell stops, a later policy change reaches nothing', async () => {
    const { shell, runtime, setKillSwitch, said } = await rig();
    shell.attach(runtime);
    shell.stop();
    setKillSwitch(true);
    expect(said).not.toContain(PAUSED);
  });
});
