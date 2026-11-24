// The page's metrics, wired once (D-24, D-27): the recorder the Workspace hands each committed event
// to, the flusher with its triggers, and what this device still has to send. It starts after the
// Workspace's first paint, beside the team plane, and loads no Firebase itself: the flusher asks the
// plane for its port only when a pass has something to send.
import { effect, type ReadonlySignal, signal } from '@preact/signals';
import { hourStartMs, POLICY } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import { isOnline } from '../platform/connectivity.ts';
import { portCode } from '../platform/data-port.ts';
import type { TeamPlane } from '../team/team-plane.ts';
import { createFlusher } from './flusher.ts';
import { asOutboxRow } from './outbox.ts';
import { type RecordOutcome, recordTicket } from './recorder.ts';

// What this device has recorded and not yet sent (UI-SPEC D1's pending line): reviewed tickets
// waiting, whether only later updates wait, the start of the oldest hour waiting, and rows dropped
// as too old (plan 04-02 fills `dropped`).
export type MetricsPending = {
  reviewed: number;
  onlyLaterUpdates: boolean;
  oldestAt: number | null;
  dropped: number;
};

export type MetricsHandle = {
  recordTicket(ticketId: string): Promise<RecordOutcome>;
  // Asks for a flush pass, within the one-pass-per-30-seconds limit (D-27; UI-SPEC D1).
  requestFlush(): void;
  pending: ReadonlySignal<MetricsPending>;
};

const report = (where: string, error: unknown) =>
  console.error(`Ratchet: ${where} failed (${portCode(error)})`);

const BUNDLED_POLICY = {
  draftHeavyEditRatio: POLICY.draft_heavy_edit_ratio.default,
  cloudModelId: POLICY.cloud_model_id.default,
};

export async function readPending(db: IDBPDatabase<RatchetDB>): Promise<MetricsPending> {
  const rows = (await db.getAll('outbox')).map(asOutboxRow).filter((row) => row !== null);
  const reviewed = rows.reduce((sum, row) => sum + row.hours.reviewed, 0);
  const starts = rows.map((row) => hourStartMs(row.hourKey)).filter((ms) => !Number.isNaN(ms));
  return {
    reviewed,
    onlyLaterUpdates: rows.length > 0 && reviewed === 0,
    oldestAt: starts.length === 0 ? null : Math.min(...starts),
    dropped: 0,
  };
}

let handle: MetricsHandle | null = null;

export function startMetrics({
  db,
  plane,
}: {
  db: IDBPDatabase<RatchetDB>;
  plane: TeamPlane;
}): MetricsHandle {
  if (handle !== null) return handle;
  const pending = signal<MetricsPending>({
    reviewed: 0,
    onlyLaterUpdates: false,
    oldestAt: null,
    dropped: 0,
  });
  const refresh = () =>
    readPending(db).then(
      (next) => {
        pending.value = next;
      },
      (error: unknown) => report('pending counts read', error),
    );
  const flusher = createFlusher({
    db,
    port: () => plane.data(),
    uid: () => {
      const session = plane.session.peek();
      return session.kind === 'ready' ? session.uid : null;
    },
    online: isOnline,
    locks: navigator.locks,
    clock: { now: () => Date.now() },
    report,
    afterPass: () => void refresh(),
  });
  // A pass as soon as the session and its team are known (boot), whenever the connection comes
  // back, and when the page is hidden, so counts leave before a closed panel takes them along.
  effect(() => {
    const session = plane.session.value;
    const team = plane.current.value;
    if (session.kind === 'ready' && team !== null) flusher.request(true);
  });
  window.addEventListener('online', () => flusher.request(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flusher.request(true);
  });
  void refresh();
  handle = {
    async recordTicket(ticketId) {
      const outcome = await recordTicket(db, ticketId, { policy: () => BUNDLED_POLICY });
      if (outcome === 'counted') {
        void refresh();
        flusher.request();
      }
      return outcome;
    },
    requestFlush: () => flusher.request(),
    pending,
  };
  return handle;
}
