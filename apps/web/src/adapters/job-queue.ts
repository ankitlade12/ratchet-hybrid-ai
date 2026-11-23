// The leased job queue (D-14, ROUTE-08; research P3): background work (urgency checks,
// double-checks, deferred cloud triage) as rows in IndexedDB, so it survives a closed panel, a
// reload and a lost connection, and any visible page of the origin can run it. A page claims a job
// by leasing it in one readwrite transaction over jobs and tickets, and commits its result only
// under the lease's fence, so a page whose lease ran out can never overwrite a newer claim.
import {
  CLOUD_LONG_BACKOFF_MS,
  CLOUD_SHORT_BACKOFF_MS,
  type JobDisposition,
  type JobKind,
  type JobLane,
  type JobQueue,
  type JobSpec,
  type Rng,
  type TicketSnapshot,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

// How long a claim holds a job before another page may take it (research A2). A cloud check ends
// within its 20 s deadline at most; a device job within the 20 s watchdog plus the lane's settle.
export const LEASE_MS: Readonly<Record<JobLane, number>> = { cloud: 30_000, device: 60_000 };

// One job, as stored. The ID stays `${ticketId}:${kind}`, one row per ticket and kind. While a job
// is leased its notBefore holds the lease's end, so the one state_notBefore index answers both
// "queued and due" and "lease expired" (research P3).
export type JobRecord = {
  id: string;
  ticketId: string;
  kind: JobKind;
  lane: JobLane;
  revision: number;
  state: 'queued' | 'leased';
  notBefore: number;
  createdAt: number;
  attempts: number;
  owner: string | null;
  fence: number;
  lastError: string | null;
};

// The one definition of pending work (D-25): waiting is every queued row, retryWaiting the queued
// rows due later than now, running the leased rows (never counted as waiting).
export type JobCounts = { waiting: number; retryWaiting: number; running: number };

export type IdbJobQueue = JobQueue & {
  readonly durable: true;
  // Leases the next job of this lane that is due now, or whose lease expired, or returns null.
  claimNext(owner: string, lane: JobLane, now: number): Promise<JobRecord | null>;
  // Applies a run's disposition under the claim's fence; false when the claim is no longer the
  // job's current lease (it expired and another page took the job, or the job was replaced).
  commit(job: JobRecord, disposition: JobDisposition): Promise<boolean>;
  // Every lane's rows, or one lane's: the strip's checks are the cloud lane's, since a queued
  // device_sample runs offline and is no check (plan 03-14, WINDOWS entry 22).
  counts(now: number, lane?: JobLane): Promise<JobCounts>;
  // The earliest time a queued job falls due or a lease runs out, of one lane or of any, or null
  // with no such row.
  earliestNotBefore(lane?: JobLane): Promise<number | null>;
  // Plan 03-13 (D-23): deletes the ticket's queued rows once it turned Local only, so no page
  // counts them as waiting; a leased row is left to its claim's fence. Returns how many went.
  cancelQueued(ticketId: string): Promise<number>;
};

// The delay before a failed job's next attempt (research A2): 30 s doubling per attempt up to 5
// minutes, times a jitter from 0.5 to 1.5 so pages that failed together don't retry together.
export function backoffMs(attempts: number, rng: Rng): number {
  const doublings = Math.max(0, Math.floor(attempts) - 1);
  return (
    Math.min(CLOUD_LONG_BACKOFF_MS, CLOUD_SHORT_BACKOFF_MS * 2 ** doublings) * (0.5 + rng.next())
  );
}

const QUEUED = 'queued';
const LEASED = 'leased';

// Double-checks are samples, so they may be shed (D-14, research P3): queued longer than a day, or
// beyond 50 queued, the oldest go first. Urgency checks and deferred triage are never shed.
export const SHADOW_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SHADOW_MAX_QUEUED = 50;

// Every row of one state, in notBefore order, up to `until` (inclusive).
function stateRange(state: JobRecord['state'], until = Number.POSITIVE_INFINITY): IDBKeyRange {
  return IDBKeyRange.bound([state, Number.NEGATIVE_INFINITY], [state, until]);
}

export function createIdbJobQueue(
  db: IDBPDatabase<RatchetDB>,
  deps: { clock: { now(): number }; rng: Rng },
): IdbJobQueue {
  function record(job: JobSpec, fence: number): JobRecord {
    return {
      id: job.id,
      ticketId: job.ticketId,
      kind: job.kind,
      lane: job.lane ?? 'cloud',
      revision: job.revision ?? 0,
      state: QUEUED,
      notBefore: job.notBefore,
      createdAt: deps.clock.now(),
      attempts: 0,
      owner: null,
      fence,
      lastError: null,
    };
  }

  return {
    durable: true,
    // Add semantics: a row already queued for this revision stays as it is, and a newer revision's
    // job replaces a stale one (an add would throw on it), with the fence moved on so a page still
    // holding the stale row's lease can never commit over the new one.
    async enqueue(job) {
      const tx = db.transaction('jobs', 'readwrite');
      void tx.done.catch(() => {});
      const existing = asJob(await tx.store.get(job.id));
      if (existing === undefined) await tx.store.add(record(job, 0));
      else if (existing.revision < (job.revision ?? 0))
        await tx.store.put(record(job, existing.fence + 1));
      await tx.done;
    },
    // One readwrite transaction over jobs and tickets that awaits only IndexedDB requests (idb:
    // anything else between the start and the end closes the transaction). A job whose ticket is
    // gone, finalized, on another revision or Local only is deleted, never run (D-14, D-23).
    async cancelQueued(ticketId) {
      const tx = db.transaction('jobs', 'readwrite');
      void tx.done.catch(() => {});
      let removed = 0;
      let cursor = await tx.store.index('ticketId').openCursor(ticketId);
      while (cursor !== null) {
        if (asJob(cursor.value)?.state === QUEUED) {
          await cursor.delete();
          removed += 1;
        }
        cursor = await cursor.continue();
      }
      await tx.done;
      return removed;
    },
    async claimNext(owner, lane, now) {
      const tx = db.transaction(['jobs', 'tickets'], 'readwrite');
      void tx.done.catch(() => {});
      const jobs = tx.objectStore('jobs');
      const tickets = tx.objectStore('tickets');
      // Shedding first, so a shed double-check is never the one claimed.
      const shadows: { id: string; createdAt: number }[] = [];
      let queued = await jobs.index('state_notBefore').openCursor(stateRange(QUEUED));
      while (queued !== null) {
        const job = asJob(queued.value);
        if (job?.kind === 'shadow') {
          if (now - job.createdAt > SHADOW_MAX_AGE_MS) await queued.delete();
          else shadows.push({ id: job.id, createdAt: job.createdAt });
        }
        queued = await queued.continue();
      }
      shadows.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
      for (const oldest of shadows.slice(0, Math.max(0, shadows.length - SHADOW_MAX_QUEUED)))
        await jobs.delete(oldest.id);
      for (const state of [QUEUED, LEASED] as const) {
        let cursor = await jobs.index('state_notBefore').openCursor(stateRange(state, now));
        while (cursor !== null) {
          const job = asJob(cursor.value);
          if (job !== undefined && job.lane === lane) {
            const row = await tickets.get(job.ticketId);
            const routing = (row?.routing ?? null) as TicketSnapshot | null;
            if (
              row === undefined ||
              routing === null ||
              row.state === 'finalized' ||
              routing.finalized ||
              routing.revision !== job.revision ||
              routing.input.localOnly
            ) {
              await cursor.delete();
            } else {
              const leased: JobRecord = {
                ...job,
                state: LEASED,
                owner,
                fence: job.fence + 1,
                notBefore: now + LEASE_MS[lane],
              };
              await cursor.update(leased);
              await tx.done;
              return leased;
            }
          }
          cursor = await cursor.continue();
        }
      }
      await tx.done;
      return null;
    },
    async commit(job, disposition) {
      const tx = db.transaction('jobs', 'readwrite');
      void tx.done.catch(() => {});
      const row = asJob(await tx.store.get(job.id));
      if (
        row === undefined ||
        row.state !== LEASED ||
        row.owner !== job.owner ||
        row.fence !== job.fence ||
        row.revision !== job.revision
      ) {
        await tx.done;
        return false;
      }
      const now = deps.clock.now();
      switch (disposition.kind) {
        case 'done':
        case 'cancelled':
          await tx.store.delete(job.id);
          break;
        case 'retry': {
          const attempts = row.attempts + 1;
          await tx.store.put({
            ...row,
            state: QUEUED,
            owner: null,
            attempts,
            notBefore: Math.max(disposition.notBefore, now + backoffMs(attempts, deps.rng)),
            lastError: 'unavailable',
          });
          break;
        }
        case 'blocked':
          // Waiting for connection is no failure: due again at once, its attempts unchanged.
          await tx.store.put({
            ...row,
            state: QUEUED,
            owner: null,
            notBefore: now,
            lastError: disposition.reason,
          });
          break;
      }
      await tx.done;
      return true;
    },
    async counts(now, lane) {
      const tx = db.transaction('jobs', 'readonly');
      void tx.done.catch(() => {});
      const index = tx.store.index('state_notBefore');
      if (lane !== undefined) {
        // The index holds no lane, so one lane's rows are counted row by row (the queue is capped).
        const counts: JobCounts = { waiting: 0, retryWaiting: 0, running: 0 };
        for (const state of [QUEUED, LEASED] as const) {
          let cursor = await index.openCursor(stateRange(state));
          while (cursor !== null) {
            const job = asJob(cursor.value);
            if (job !== undefined && (job.lane ?? 'cloud') === lane) {
              if (state === LEASED) counts.running += 1;
              else {
                counts.waiting += 1;
                if (job.notBefore > now) counts.retryWaiting += 1;
              }
            }
            cursor = await cursor.continue();
          }
        }
        return counts;
      }
      const waiting = await index.count(stateRange(QUEUED));
      const retryWaiting = await index.count(
        IDBKeyRange.bound([QUEUED, now], [QUEUED, Number.POSITIVE_INFINITY], true, false),
      );
      const running = await index.count(stateRange(LEASED));
      return { waiting, retryWaiting, running };
    },
    async earliestNotBefore(lane) {
      const tx = db.transaction('jobs', 'readonly');
      void tx.done.catch(() => {});
      const index = tx.store.index('state_notBefore');
      let earliest: number | null = null;
      for (const state of [QUEUED, LEASED] as const) {
        // Each state's rows come in notBefore order: the first of the lane is that state's earliest.
        let cursor = await index.openCursor(stateRange(state));
        while (cursor !== null) {
          const job = asJob(cursor.value);
          if (job !== undefined && (lane === undefined || job.lane === lane)) {
            if (earliest === null || job.notBefore < earliest) earliest = job.notBefore;
            break;
          }
          cursor = await cursor.continue();
        }
      }
      return earliest;
    },
  };
}

// The schema types a jobs value loosely (idb-schema.ts); every row in it was written above.
function asJob(value: RatchetDB['jobs']['value'] | undefined): JobRecord | undefined {
  return value as JobRecord | undefined;
}
