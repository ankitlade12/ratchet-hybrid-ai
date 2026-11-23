// RED stub (plan 03-06 Task 1): the contract only. The leased queue lands with GREEN.
import type { JobDisposition, JobLane, JobQueue, JobSpec, Rng } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

export const LEASE_MS: Record<JobLane, number> = { cloud: 30_000, device: 60_000 };

export type JobRecord = JobSpec & {
  lane: JobLane;
  revision: number;
  state: 'queued' | 'leased';
  createdAt: number;
  attempts: number;
  owner: string | null;
  fence: number;
  lastError: string | null;
};

export type JobCounts = { waiting: number; retryWaiting: number; running: number };

export type IdbJobQueue = JobQueue & {
  readonly durable: true;
  claimNext(owner: string, lane: JobLane, now: number): Promise<JobRecord | null>;
  commit(job: JobRecord, disposition: JobDisposition): Promise<boolean>;
  counts(now: number): Promise<JobCounts>;
  earliestNotBefore(): Promise<number | null>;
};

export function backoffMs(_attempts: number, _rng: Rng): number {
  return 0;
}

export function createIdbJobQueue(
  _db: IDBPDatabase<RatchetDB>,
  _deps: { clock: { now(): number }; rng: Rng },
): IdbJobQueue {
  return {
    durable: true,
    async enqueue() {},
    async claimNext() {
      return null;
    },
    async commit() {
      return false;
    },
    async counts() {
      return { waiting: 0, retryWaiting: 0, running: 0 };
    },
    async earliestNotBefore() {
      return null;
    },
  };
}
