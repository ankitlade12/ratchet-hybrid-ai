// The page's metrics, wired once (D-24, D-27): the recorder the Workspace hands each committed event
// to, the boot sweep, the flusher with its triggers, the team plane's identity and membership hooks,
// and what this device still has to send. It starts after the Workspace's first paint, beside the
// team plane, and loads no Firebase itself: the flusher asks the plane for its port only when a pass
// has something to send, and it never blocks the Workspace.
//
// The plane's hooks (04-01 defines them, 04-03 fires them): before this page switches the identity
// itself, one best-effort pass under the identity still signed in (D-03); after any new identity, a
// new client ID and the rows still waiting move to the new user's current team (D-03, D-06); a lost
// membership moves that team's rows to the team current after the fallback, the sandbox (D-14).
import { effect, type ReadonlySignal, signal } from '@preact/signals';
import { POLICY } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import { isOnline } from '../platform/connectivity.ts';
import { portCode } from '../platform/data-port.ts';
import type { TeamPlane } from '../team/team-plane.ts';
import { createFlusher, type FlushLocks } from './flusher.ts';
import { type MetricsPending, readPending } from './outbox.ts';
import { type RecordOutcome, recordTicket, sweep } from './recorder.ts';

export type { MetricsPending } from './outbox.ts';
export { readPending } from './outbox.ts';

export type MetricsHandle = {
  recordTicket(ticketId: string): Promise<RecordOutcome>;
  // Asks for a flush pass, within the one-pass-per-30-seconds limit (D-27; UI-SPEC D1).
  requestFlush(): void;
  pending: ReadonlySignal<MetricsPending>;
  // Settles once the boot sweep has run.
  ready: Promise<void>;
  stop(): void;
};

// What the metrics use of the team plane.
export type MetricsPlane = Pick<
  TeamPlane,
  | 'session'
  | 'current'
  | 'data'
  | 'fallBackToSandbox'
  | 'onMembershipLost'
  | 'onIdentityChange'
  | 'beforeIdentityChange'
>;

export type MetricsDeps = {
  db: IDBPDatabase<RatchetDB>;
  plane: MetricsPlane;
  online(): boolean;
  locks: FlushLocks;
  clock: { now(): number };
  // Calls `run` whenever a pass should go at once (the connection came back, the page went hidden);
  // returns what stops it.
  wake(run: () => void): () => void;
  newClientId?(): string;
  report(where: string, error: unknown): void;
  log(code: string): void;
};

const BUNDLED_POLICY = {
  draftHeavyEditRatio: POLICY.draft_heavy_edit_ratio.default,
  cloudModelId: POLICY.cloud_model_id.default,
};

// How long the plane waits for the best-effort pass before a new identity: a commit can wait on a
// poor connection, and the sign-in never should. The pass itself goes on.
export const BEST_EFFORT_MS = 5_000;

const NOTHING_PENDING: MetricsPending = {
  reviewed: 0,
  onlyLaterUpdates: false,
  oldestAt: null,
  dropped: 0,
};

export function createMetrics(deps: MetricsDeps): MetricsHandle {
  const { db, plane } = deps;
  const recorderDeps = { policy: () => BUNDLED_POLICY };
  const pending = signal<MetricsPending>(NOTHING_PENDING);
  const refresh = () =>
    readPending(db).then(
      (next) => {
        pending.value = next;
      },
      (error: unknown) => deps.report('pending counts read', error),
    );
  const flusher = createFlusher({
    db,
    port: () => plane.data(),
    uid: () => {
      const session = plane.session.peek();
      return session.kind === 'ready' ? session.uid : null;
    },
    online: deps.online,
    locks: deps.locks,
    clock: deps.clock,
    newClientId: deps.newClientId,
    report: deps.report,
    log: deps.log,
    currentTeam: () => plane.current.peek()?.teamId ?? null,
    membershipLost: (teamId) => plane.fallBackToSandbox(teamId),
    afterPass: () => void refresh(),
  });
  const stops: (() => unknown)[] = [
    plane.beforeIdentityChange(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, BEST_EFFORT_MS);
      });
      const flushed = flusher.flushPass().then(
        () => {},
        (error: unknown) => deps.report('flush before identity change', error),
      );
      await Promise.race([flushed, waited]);
      clearTimeout(timer);
    }),
    plane.onIdentityChange(({ to }) => {
      flusher.identityChanged(to).then(
        () => flusher.request(true),
        (error: unknown) => deps.report('identity change', error),
      );
    }),
    plane.onMembershipLost((team) => {
      flusher.moveTeam(team.teamId).then(
        () => {
          void refresh();
          flusher.request(true);
        },
        (error: unknown) => deps.report('membership move', error),
      );
    }),
    // A pass as soon as the session and its team are known (boot, a new team).
    effect(() => {
      const session = plane.session.value;
      const team = plane.current.value;
      if (session.kind === 'ready' && team !== null) flusher.request(true);
    }),
    // Whenever the connection comes back, and when the page is hidden, so counts leave before a
    // closed panel takes them along.
    deps.wake(() => flusher.request(true)),
  ];
  void refresh();
  // The boot sweep (D-24): tickets a page reviewed but died before recording are counted now.
  const ready = sweep(db, recorderDeps).then(
    () => {
      void refresh();
      flusher.request(true);
    },
    (error: unknown) => deps.report('metrics sweep', error),
  );
  return {
    async recordTicket(ticketId) {
      const outcome = await recordTicket(db, ticketId, recorderDeps);
      if (outcome === 'counted') {
        void refresh();
        flusher.request();
      }
      return outcome;
    },
    requestFlush: () => flusher.request(),
    pending,
    ready,
    stop() {
      flusher.stop();
      for (const stop of stops.splice(0)) stop();
    },
  };
}

let handle: MetricsHandle | null = null;

// The page's one metrics handle, started on first call.
export function startMetrics({
  db,
  plane,
}: {
  db: IDBPDatabase<RatchetDB>;
  plane: TeamPlane;
}): MetricsHandle {
  if (handle !== null) return handle;
  handle = createMetrics({
    db,
    plane,
    online: isOnline,
    locks: navigator.locks,
    clock: { now: () => Date.now() },
    wake(run) {
      const hidden = () => {
        if (document.visibilityState === 'hidden') run();
      };
      window.addEventListener('online', run);
      document.addEventListener('visibilitychange', hidden);
      return () => {
        window.removeEventListener('online', run);
        document.removeEventListener('visibilitychange', hidden);
      };
    },
    report: (where, error) => console.error(`Ratchet: ${where} failed (${portCode(error)})`),
    log: (code) => console.warn(`Ratchet: ${code}`),
  });
  return handle;
}
