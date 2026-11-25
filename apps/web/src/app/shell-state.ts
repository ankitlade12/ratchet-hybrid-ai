// The shell's state (UI-SPEC W1, W2, W13, §14; D-25, D-28, D-44, ONB-01): what the status strip and
// the notice stack report, as signals.
// - Pending checks are the shared job queue's own count (IdbJobQueue.counts, over the jobs store's
//   state_notBefore index): queued rows wait, leased rows are running and never counted. The shell
//   recounts whenever this page's check events, another page's hints or a change of connectivity
//   say the count may have moved.
// - The on-device state follows the runtime's availability probe and its download (onDeviceState,
//   so the strip and the card agree), and pauses while the device lane holds a call it abandoned
//   (a watchdog or zombie device.unavailable, until the next device.done).
// - The cloud's state comes from the router: which way it failed from the status and code of its
//   cloud.unavailable events (never the message), and how long a 429 holds from its health.
// - Storage problems and a stuck App Check come from the live root (bootFacts), a waiting update
//   from the service worker; both can arrive before a runtime does, or instead of one.
// The shell exists before the runtime, so the strip shows from the first frame; attach() connects
// the runtime once the live root has it.
import { computed, effect, type ReadonlySignal, signal } from '@preact/signals';
import type { Availability, CapturedError, Clock, Router, TicketEvent } from '@ratchet/router';
import type { IdbJobQueue } from '../adapters/job-queue.ts';
import { reportFailure } from '../platform/errors.ts';
import { announce } from '../workspace/live-regions.tsx';
import {
  downloadPercent,
  type OnDeviceFacts,
  type OnDeviceId,
  onDeviceState,
} from '../workspace/on-device-state.ts';
import { backOnlineMessage, killSwitchMessage, offlineMessage } from '../workspace/strip-items.ts';
import { parseHint } from './runtime.ts';

export type PendingCounts = { queued: number; retryWaiting: number };
// A download the strip reports: this page's, with its percent, or another context's, without one
// until this page attaches; then Chrome unpacking the model.
export type DownloadShell =
  | { phase: 'downloading'; percent: number | null }
  | { phase: 'unpacking' };
export type OnDeviceShell = {
  availability: Availability | 'checking';
  paused: boolean;
  download?: DownloadShell;
  // The model is warming up (O3, D-16): the strip says so until the warm-up settles.
  warming?: boolean;
};
export type StorageState = 'ok' | 'blocked' | 'blocking' | 'unavailable';
export type CloudHealth = { appCheckBlocked: boolean; busy: boolean; paused: boolean };

// The team plane's notice state (Phase 4: D-01, D-03, D-04, D-14), as the plane keeps it: the team
// this device was dropped from (T12), the switch to an account that already had Ratchet (T13), a
// sign-in in another tab the panel didn't pick up (T2), the sandbox that couldn't start (E21) with
// whether "Try again" is running, and the team's data out of reach (E13).
export type TeamShell = {
  lost: { teamId: string; name: string } | null;
  switched: boolean;
  signedInElsewhere: boolean;
  sandboxFailed: boolean;
  retrying: boolean;
  unreachable: boolean;
};

export const NO_TEAM_SHELL: TeamShell = {
  lost: null,
  switched: false,
  signedInElsewhere: false,
  sandboxFailed: false,
  retrying: false,
  unreachable: false,
};

// One plain snapshot of the shell, what the pure item and notice lists read.
export type ShellView = {
  online: boolean;
  pending: PendingCounts;
  // For 4 s after reconnecting with checks waiting: how many waited (W13).
  backOnline: { count: number } | null;
  onDevice: OnDeviceShell;
  cloud: CloudHealth;
  storage: StorageState;
  updateReady: boolean;
  appCheckStuck: boolean;
  // The team plane's notices, once a page started the plane (Phase 4).
  team?: TeamShell;
  // The resolved policy pauses on-device answers for everyone (D-33); off until a runtime attaches,
  // the bundled default. A fixture view leaves it out.
  killSwitch?: boolean;
};

// What the live root learns while it boots (E7 to E9, D-44, D-21): IndexedDB blocked, blocking or
// not opening, App Check never loading after an offline boot, and App Check refusing this browser.
export const bootFacts = {
  storage: signal<StorageState>('ok'),
  appCheckStuck: signal(false),
  appCheckRefused: signal(false),
};

// Where another page's hints arrive: BroadcastChannel 'ratchet' (research P2).
export type HintSource = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

// What the shell reads from the runtime.
export type ShellRuntime = {
  onEvent(listener: (event: TicketEvent) => void): () => void;
  availability: ReadonlySignal<Availability | 'checking'>;
  // This page's download and what other contexts recorded (UI-SPEC §12).
  onDevice: ReadonlySignal<OnDeviceFacts>;
  clock: Clock;
  jobs: Pick<IdbJobQueue, 'counts' | 'earliestNotBefore'>;
  router: Pick<Router, 'health'>;
  // The page's policy source (D-29, D-30): what it resolves now, and a way to hear it change.
  policy: {
    snapshot(): { readonly killSwitch: boolean };
    subscribe(listener: () => void): () => void;
  };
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
  // App Check refused this browser at boot (appcheck-health.ts watchAppCheckRefusal).
  appCheckRefused?: ReadonlySignal<boolean>;
  // The polite live region (§15.4); the page uses the shared one.
  announce?: (message: string) => void;
  report?: (where: string, error: unknown) => void;
};

export type ShellState = {
  online: ReadonlySignal<boolean>;
  pending: ReadonlySignal<PendingCounts>;
  backOnline: ReadonlySignal<{ count: number } | null>;
  onDevice: ReadonlySignal<OnDeviceShell>;
  cloud: ReadonlySignal<CloudHealth>;
  storage: ReadonlySignal<StorageState>;
  updateReady: ReadonlySignal<boolean>;
  appCheckStuck: ReadonlySignal<boolean>;
  team: ReadonlySignal<TeamShell>;
  killSwitch: ReadonlySignal<boolean>;
  // Connects the runtime: its events, its queue, its availability and its policy. Once per shell.
  attach(runtime: ShellRuntime): void;
  // Connects the page's team plane: its notices. Once per shell, as the plane is one per page.
  attachTeam(plane: { notices: ReadonlySignal<TeamShell> }): void;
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
const CLOUD_CLEAR: CloudHealth = { appCheckBlocked: false, busy: false, paused: false };

// How long the strip says it is running the checks that waited for connection (W13).
export const BACK_ONLINE_MS = 4_000;

// What the strip says of a download, in the states the card shows (§12, §18): this page's with its
// percent (O5), then unpacking (O6); another context's with no percent (O7).
function downloadOf(id: OnDeviceId, facts: OnDeviceFacts): DownloadShell | undefined {
  switch (id) {
    case 'O5':
      return { phase: 'downloading', percent: downloadPercent(facts.progress) };
    case 'O6':
      return { phase: 'unpacking' };
    case 'O7':
      return { phase: 'downloading', percent: null };
    default:
      return undefined;
  }
}

// Which way a cloud call failed, from its status and code alone (Pitfall 4, T-03-23): App Check
// refused it (401, 403 or an appCheck/ code), the project is over its request limit (429), or its
// cloud calls are paused (402). Anything else is the ticket's own story (E4), not the shell's.
export function cloudFailure(
  error: Pick<CapturedError, 'status' | 'code'>,
): 'app-check' | 'busy' | 'paused' | null {
  if (error.status === 401 || error.status === 403 || error.code?.startsWith('appCheck/')) {
    return 'app-check';
  }
  if (error.status === 429) return 'busy';
  if (error.status === 402) return 'paused';
  return null;
}

export function createShellState(deps: ShellDeps): ShellState {
  const report = deps.report ?? reportFailure;
  const say = deps.announce ?? ((message: string) => announce(message));
  const runtime = signal<ShellRuntime | null>(null);
  const teamSource = signal<ReadonlySignal<TeamShell> | null>(null);
  const team = computed(() => teamSource.value?.value ?? NO_TEAM_SHELL);
  const pending = signal<PendingCounts>(NOTHING_PENDING);
  // Off until a runtime brings its resolved policy: the bundled default, so nothing flashes.
  const killSwitch = signal(false);
  const backOnline = signal<{ count: number } | null>(null);
  const devicePaused = signal(false);
  const cloud = signal<CloudHealth>(CLOUD_CLEAR);
  const onDevice = computed<OnDeviceShell>(() => {
    const attached = runtime.value;
    const availability = attached?.availability.value ?? 'checking';
    const paused = devicePaused.value;
    if (attached === null) return { availability, paused };
    const facts = attached.onDevice.value;
    // One state for the card and the strip (§12): a download, or a warm-up (O3, D-16).
    const { id } = onDeviceState({ ...facts, availability, now: deps.clock.now() });
    const download = downloadOf(id, facts);
    return {
      availability,
      paused,
      ...(download === undefined ? {} : { download }),
      ...(id === 'O3' ? { warming: true } : {}),
    };
  });
  const cleanups: (() => void)[] = [];

  // App Check refused this browser at boot (appcheck-health.ts): blocked as a refused cloud call
  // would block it, so E1, and on Team and the Dashboard E14, says why the team's data waits.
  const appCheckRefused = deps.appCheckRefused;
  if (appCheckRefused !== undefined) {
    cleanups.push(
      effect(() => {
        if (appCheckRefused.value) cloud.value = { ...cloud.peek(), appCheckBlocked: true };
      }),
    );
  }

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
        // The cloud lane's: a queued device_sample runs offline and is no check (WINDOWS entry 22).
        const counts = await attached.jobs.counts(attached.clock.now(), 'cloud');
        pending.value = { queued: counts.waiting, retryWaiting: counts.retryWaiting };
      } catch (error) {
        report('pending checks count', error);
      }
    } while (again);
    counting = false;
  }

  // A 429 holds while the router holds the cloud back: until its backoff ends, which a later
  // failure can move out. One wait at a time, re-armed until the backoff is over.
  let busyWait: AbortController | null = null;
  function endBusyWithBackoff(attached: ShellRuntime): void {
    if (busyWait !== null) return;
    const wait = new AbortController();
    busyWait = wait;
    const check = (): void => {
      if (wait.signal.aborted) return;
      const until = attached.router.health().blockedUntil;
      const now = deps.clock.now();
      if (now >= until) {
        busyWait = null;
        if (cloud.peek().busy) cloud.value = { ...cloud.peek(), busy: false };
        return;
      }
      // A block with no end (a 402) leaves busy to the next cloud answer.
      if (!Number.isFinite(until)) {
        busyWait = null;
        return;
      }
      deps.clock.sleep(until - now, wait.signal).then(check, () => {});
    };
    check();
  }
  cleanups.push(() => busyWait?.abort());

  function onCloud(event: TicketEvent, attached: ShellRuntime): void {
    if (event.type === 'cloud.done') {
      // The cloud answered: whatever blocked or slowed it is over. A 402 lasts as the router's own
      // block does, for this page's life.
      const now = cloud.peek();
      if (now.appCheckBlocked || now.busy) {
        cloud.value = { ...now, appCheckBlocked: false, busy: false };
      }
      busyWait?.abort();
      busyWait = null;
      return;
    }
    if (event.type !== 'cloud.unavailable' || event.error === null) return;
    switch (cloudFailure(event.error)) {
      case 'app-check':
        cloud.value = { ...cloud.peek(), appCheckBlocked: true };
        break;
      case 'busy':
        cloud.value = { ...cloud.peek(), busy: true };
        endBusyWithBackoff(attached);
        break;
      case 'paused':
        cloud.value = { ...cloud.peek(), paused: true };
        break;
      default:
        break;
    }
  }

  function onEvent(event: TicketEvent): void {
    const attached = runtime.peek();
    if (event.type === 'device.unavailable') {
      if (event.detail === 'watchdog' || event.detail === 'zombie') devicePaused.value = true;
    } else if (event.type === 'device.done') {
      devicePaused.value = false;
    }
    if (attached !== null) onCloud(event, attached);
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

  // W13's moments on each change of connectivity, said once each: offline, with or without usable
  // Nano; back online, with the count of checks that waited for connection shown for 4 s.
  let backOnlineWait: AbortController | null = null;
  function onConnectivity(isOnline: boolean): void {
    backOnlineWait?.abort();
    backOnlineWait = null;
    if (!isOnline) {
      backOnline.value = null;
      say(offlineMessage(onDevice.peek().availability === 'available'));
      return;
    }
    // The checks counted while offline: the runner starts claiming them as soon as it is online.
    const waited = pending.peek().queued;
    say(backOnlineMessage(waited));
    if (waited === 0) return;
    backOnline.value = { count: waited };
    const wait = new AbortController();
    backOnlineWait = wait;
    deps.clock.sleep(BACK_ONLINE_MS, wait.signal).then(
      () => {
        if (backOnlineWait === wait) backOnline.value = null;
      },
      () => {},
    );
  }
  cleanups.push(() => backOnlineWait?.abort());

  // Each change of connectivity is announced and recounts: offline and online count different
  // things.
  let seen = deps.online.peek();
  cleanups.push(
    effect(() => {
      const now = deps.online.value;
      if (now === seen) return;
      seen = now;
      onConnectivity(now);
      void recount();
    }),
  );

  return {
    online: deps.online,
    pending,
    backOnline,
    onDevice,
    cloud,
    storage: deps.storage ?? signal<StorageState>('ok'),
    updateReady: deps.updateReady ?? signal(false),
    appCheckStuck: deps.appCheckStuck ?? signal(false),
    team,
    killSwitch,
    attach(next) {
      if (runtime.peek() !== null) return;
      runtime.value = next;
      cleanups.push(next.onEvent(onEvent));
      // The kill switch as the policy resolves it now is state, not news; each later turn, on or
      // off, is said once (§16), whatever else a policy change carried.
      killSwitch.value = next.policy.snapshot().killSwitch;
      cleanups.push(
        next.policy.subscribe(() => {
          const on = next.policy.snapshot().killSwitch;
          if (on === killSwitch.peek()) return;
          killSwitch.value = on;
          say(killSwitchMessage(on));
        }),
      );
      void recount();
    },
    attachTeam(plane) {
      if (teamSource.peek() !== null) return;
      teamSource.value = plane.notices;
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
    backOnline: shell.backOnline.value,
    onDevice: shell.onDevice.value,
    cloud: shell.cloud.value,
    storage: shell.storage.value,
    updateReady: shell.updateReady.value,
    appCheckStuck: shell.appCheckStuck.value,
    team: shell.team.value,
    killSwitch: shell.killSwitch.value,
  };
}
