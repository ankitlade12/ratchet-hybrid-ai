// The shell's state (UI-SPEC W1, W13; D-25, ONB-01): what the status strip reports, as signals.
// - Pending checks are the shared job queue's own count (IdbJobQueue.counts, over the jobs store's
//   state_notBefore index): queued rows wait, leased rows are running and never counted. The shell
//   recounts whenever this page's check events, another page's hints or a change of connectivity
//   say the count may have moved.
// - The on-device state follows the runtime's availability probe, and pauses while the device
//   lane holds a call it abandoned (a watchdog or zombie device.unavailable, until the next
//   device.done).
// The shell exists before the runtime does, so the strip shows from the first frame; attach()
// connects the runtime once the live root has it.
import { computed, effect, type ReadonlySignal, signal } from '@preact/signals';
import type { Availability, Clock, Router, TicketEvent } from '@ratchet/router';
import type { IdbJobQueue } from '../adapters/job-queue.ts';
import { reportFailure } from '../platform/errors.ts';
import { parseHint } from './runtime.ts';

export type PendingCounts = { queued: number; retryWaiting: number };
export type OnDeviceShell = { availability: Availability | 'checking'; paused: boolean };
export type StorageState = 'ok' | 'blocked' | 'blocking' | 'unavailable';
export type CloudHealth = { appCheckBlocked: boolean; busy: boolean; paused: boolean };

// One plain snapshot of the shell, what the strip's pure item list reads (strip-items.ts).
export type ShellView = {
  online: boolean;
  pending: PendingCounts;
  onDevice: OnDeviceShell;
  cloud: CloudHealth;
  storage: StorageState;
  updateReady: boolean;
  appCheckStuck: boolean;
};

// RED stub: the live root's facts, not yet wired.
export const bootFacts = {
  storage: signal<StorageState>('ok'),
  appCheckStuck: signal(false),
};

// Where another page's hints arrive: BroadcastChannel 'ratchet' (research P2).
export type HintSource = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

// What the shell reads from the runtime.
export type ShellRuntime = {
  onEvent(listener: (event: TicketEvent) => void): () => void;
  availability: ReadonlySignal<Availability | 'checking'>;
  clock: Clock;
  jobs: Pick<IdbJobQueue, 'counts' | 'earliestNotBefore'>;
  router: Pick<Router, 'health'>;
};

export type ShellDeps = {
  // The browser's connectivity, kept current by its online and offline events.
  online: ReadonlySignal<boolean>;
  clock: Clock;
  // Undefined: the page's own BroadcastChannel 'ratchet'; null: none.
  hints?: HintSource | null;
  storage?: ReadonlySignal<StorageState>;
  updateReady?: ReadonlySignal<boolean>;
  appCheckStuck?: ReadonlySignal<boolean>;
  report?: (where: string, error: unknown) => void;
};

export type ShellState = {
  online: ReadonlySignal<boolean>;
  pending: ReadonlySignal<PendingCounts>;
  onDevice: ReadonlySignal<OnDeviceShell>;
  cloud: ReadonlySignal<CloudHealth>;
  storage: ReadonlySignal<StorageState>;
  updateReady: ReadonlySignal<boolean>;
  appCheckStuck: ReadonlySignal<boolean>;
  // Connects the runtime: its events, its queue and its availability. Once per shell.
  attach(runtime: ShellRuntime): void;
  stop(): void;
};

// This page's events after which pending work may have moved: a check queued (the enqueue posts
// no hint), skipped, started (its cloud.send follows the claim) or settled, and a waiting ticket
// answered. A commit's own jobs-changed hint reaches the shell's channel too.
const RECOUNT_ON: ReadonlySet<TicketEvent['type']> = new Set([
  'check.queued',
  'check.skipped',
  'check.done',
  'check.failed',
  'cloud.send',
  'answer',
]);

const NOTHING_PENDING: PendingCounts = { queued: 0, retryWaiting: 0 };

export function createShellState(deps: ShellDeps): ShellState {
  const report = deps.report ?? reportFailure;
  const runtime = signal<ShellRuntime | null>(null);
  const pending = signal<PendingCounts>(NOTHING_PENDING);
  const devicePaused = signal(false);
  const onDevice = computed<OnDeviceShell>(() => ({
    availability: runtime.value?.availability.value ?? 'checking',
    paused: devicePaused.value,
  }));
  const cleanups: (() => void)[] = [];

  // One count in flight; a burst of reasons runs at most one more after it, as Recent does.
  let counting = false;
  let again = false;
  async function recount(): Promise<void> {
    const attached = runtime.peek();
    if (attached === null) return;
    if (counting) {
      again = true;
      return;
    }
    counting = true;
    do {
      again = false;
      try {
        const counts = await attached.jobs.counts(attached.clock.now());
        pending.value = { queued: counts.waiting, retryWaiting: counts.retryWaiting };
      } catch (error) {
        report('pending checks count', error);
      }
    } while (again);
    counting = false;
  }

  function onEvent(event: TicketEvent): void {
    if (event.type === 'device.unavailable') {
      if (event.detail === 'watchdog' || event.detail === 'zombie') devicePaused.value = true;
    } else if (event.type === 'device.done') {
      devicePaused.value = false;
    }
    if (RECOUNT_ON.has(event.type)) void recount();
  }

  // Another page queued, ran or finished work: a type-only hint, so the shell re-reads the queue.
  const channel =
    deps.hints === undefined && typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel('ratchet')
      : null;
  const hints = deps.hints === undefined ? channel : deps.hints;
  if (hints !== null) {
    const onHint = (event: Event) => {
      if (!(event instanceof MessageEvent)) return;
      const hint = parseHint(event.data);
      if (hint?.type === 'jobs-changed' || hint?.type === 'ticket-changed') void recount();
    };
    hints.addEventListener('message', onHint);
    cleanups.push(() => hints.removeEventListener('message', onHint));
  }
  if (channel !== null) cleanups.push(() => channel.close());

  // Each change of connectivity recounts: offline and online count different things.
  let seen = deps.online.peek();
  cleanups.push(
    effect(() => {
      const now = deps.online.value;
      if (now === seen) return;
      seen = now;
      void recount();
    }),
  );

  return {
    online: deps.online,
    pending,
    onDevice,
    // RED stub: inert until GREEN.
    cloud: signal<CloudHealth>({ appCheckBlocked: false, busy: false, paused: false }),
    storage: signal<StorageState>('ok'),
    updateReady: signal(false),
    appCheckStuck: signal(false),
    attach(next) {
      if (runtime.peek() !== null) return;
      runtime.value = next;
      cleanups.push(next.onEvent(onEvent));
      void recount();
    },
    stop() {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}

// The shell as one plain snapshot; inside a component, reading it subscribes to every part.
export function readShell(shell: ShellState): ShellView {
  return {
    online: shell.online.value,
    pending: shell.pending.value,
    onDevice: shell.onDevice.value,
    cloud: shell.cloud.value,
    storage: shell.storage.value,
    updateReady: shell.updateReady.value,
    appCheckStuck: shell.appCheckStuck.value,
  };
}
