// The JobRunner (D-14, ROUTE-08; research P3): one per visible page of the hosted origin, tab, PWA
// window or panel alike. It wakes on events, never on a polling loop, claims due jobs from the
// shared IndexedDB queue, runs each through router.runJob and commits the disposition under the
// claim's fence. It runs nothing while its page is hidden, and cloud jobs only while online; at
// most two cloud jobs run at once across every page of the origin, each holding one of two Web
// Locks. No service or web worker runs jobs: App Check's reCAPTCHA needs a page (Anti-Pattern 7).
import type { Clock, EventSink, JobDisposition, Router } from '@ratchet/router';
import type { IdbJobQueue, JobRecord } from '../adapters/job-queue.ts';

// The Web Locks surface the runner uses (navigator.locks; Node 24 has it for tests).
export type LockManagerLike = {
  request<T>(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
};

type Listenable = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

export type JobRunnerOptions = {
  queue: Pick<IdbJobQueue, 'claimNext' | 'commit' | 'earliestNotBefore'>;
  router: Pick<Router, 'runJob' | 'laneIdle'>;
  sink: EventSink;
  isOnline(): boolean;
  isVisible(): boolean;
  locks: LockManagerLike;
  clock: Clock;
  // This page's lease owner; a new one per runner.
  owner?: string;
  // After each commit: the runtime tells the other pages (jobs-changed).
  committed?(): void;
  // Where the wake events come from: the page's window and document unless a test passes its own.
  events?: { window?: Listenable; document?: Listenable };
  report?(where: string, error: unknown): void;
};

export type JobRunner = {
  // Runs every due job this page may run now; a wake during a drain runs one more pass after it.
  wake(): void;
  // Resolves once no drain is running.
  idle(): Promise<void>;
  // RED stub (plan 03-06 Task 2): the end of a foreground device call.
  afterForeground(): void;
  stop(): void;
};

// The two cloud slots across the origin's pages (research P3).
export const CLOUD_SLOTS = ['ratchet:cloud:1', 'ratchet:cloud:2'] as const;

type Step = 'ran' | 'empty' | 'busy' | 'blocked' | 'failed';

export function startJobRunner(options: JobRunnerOptions): JobRunner {
  const owner = options.owner ?? crypto.randomUUID();
  const report = options.report ?? (() => {});
  let stopped = false;
  let draining: Promise<void> | null = null;
  let again = false;

  // One claimed job, start to commit. A run that throws is due again after its backoff, so a
  // failing job can never be retried in a tight loop.
  async function run(job: JobRecord): Promise<JobDisposition> {
    let disposition: JobDisposition;
    try {
      disposition = await options.router.runJob(job, options.sink);
    } catch (error) {
      report('background job', error);
      disposition = { kind: 'retry', notBefore: options.clock.now() };
    }
    await options.queue.commit(job, disposition);
    options.committed?.();
    return disposition;
  }

  // Claims and runs one cloud job under a free slot, or says why it didn't.
  async function step(): Promise<Step> {
    for (const slot of CLOUD_SLOTS) {
      const outcome = await options.locks.request<Step>(
        slot,
        { ifAvailable: true },
        async (lock) => {
          if (lock === null) return 'busy';
          if (stopped || !options.isVisible() || !options.isOnline()) return 'empty';
          const job = await options.queue.claimNext(owner, 'cloud', options.clock.now());
          if (job === null) return 'empty';
          const disposition = await run(job);
          return disposition.kind === 'blocked' ? 'blocked' : 'ran';
        },
      );
      if (outcome !== 'busy') return outcome;
    }
    // Both slots are held, here or by other pages: their commits post jobs-changed, which wakes this.
    return 'busy';
  }

  // Runs jobs until none is due; a blocked run means connectivity went, so it waits for `online`.
  async function worker(): Promise<void> {
    for (;;) {
      let outcome: Step;
      try {
        outcome = await step();
      } catch (error) {
        report('background jobs', error);
        outcome = 'failed';
      }
      if (outcome !== 'ran') return;
    }
  }

  function wake(): void {
    if (stopped) return;
    if (draining !== null) {
      again = true;
      return;
    }
    draining = (async () => {
      do {
        again = false;
        // Two workers, so this page can use both cloud slots when no other page holds one.
        await Promise.all([worker(), worker()]);
      } while (again && !stopped);
    })().finally(() => {
      draining = null;
    });
  }

  const win = options.events?.window ?? (typeof window === 'undefined' ? undefined : window);
  const doc = options.events?.document ?? (typeof document === 'undefined' ? undefined : document);
  const onVisibility = () => {
    if (options.isVisible()) wake();
  };
  win?.addEventListener('online', wake);
  doc?.addEventListener('visibilitychange', onVisibility);
  // Boot: work another page or an earlier visit left behind runs as soon as this page can.
  wake();

  return {
    wake,
    idle: async () => {
      while (draining !== null) await draining;
    },
    afterForeground() {},
    stop() {
      stopped = true;
      win?.removeEventListener('online', wake);
      doc?.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
