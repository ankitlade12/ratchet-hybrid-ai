// The JobRunner (D-14, ROUTE-08; research P3): one per visible page of the hosted origin, tab, PWA
// window or panel alike. It wakes on events, never on a polling loop (boot, online, visible again,
// focus, a throttled pointerdown or keydown, a local enqueue or a jobs-changed hint, one timer at
// the earliest notBefore, and the end of a foreground device call), claims due jobs from the
// shared IndexedDB queue, runs each through router.runJob and commits the disposition under the
// claim's fence. It runs nothing while its page is hidden, and cloud jobs only while online; at
// most two cloud jobs run at once across every page of the origin, each holding one of two Web
// Locks. Device jobs (plan 03-10's retried trust samples) run one at a time, online or not, and
// only while this page's router lane is idle; the adapter then takes ratchet:nano only if no other
// context holds it. No service or web worker runs jobs: App Check's reCAPTCHA needs a page
// (Anti-Pattern 7).
import type { Clock, EventSink, JobDisposition, Router } from '@ratchet/router';
import type { IdbJobQueue, JobRecord } from '../adapters/job-queue.ts';
import type { IdbTicketStore } from '../adapters/ticket-store.ts';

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
  // runJob runs a claimed job; laneIdle resolves once the device lane is idle (at once when it is).
  router: Pick<Router, 'runJob' | 'laneIdle'>;
  sink: EventSink;
  isOnline(): boolean;
  isVisible(): boolean;
  locks: LockManagerLike;
  clock: Clock;
  // This page's lease owner; a new one per runner.
  owner?: string;
  // Resolves once every write a job's events caused has landed (the runtime's eventsSettled for
  // the job's ticket: its event appends and any review capture). Each fenced commit waits for it,
  // so the job's row protects the ticket's text until then (D-14, D-13).
  settled?(ticketId: string): Promise<void>;
  // After each commit: the runtime tells the other pages (jobs-changed).
  committed?(): void;
  // Plan 03-10 (D-13): after each commit, the job's ticket may lose its text; the store refuses
  // while a jobs row, an open state or a current surface remains.
  tickets?: Pick<IdbTicketStore, 'purge'>;
  // At the end of each drain, once its claims have dropped the jobs of finished tickets.
  drained?(): void;
  // Where the wake events come from: the page's window and document unless a test passes its own.
  events?: { window?: Listenable; document?: Listenable };
  report?(where: string, error: unknown): void;
};

export type JobRunner = {
  // Runs every due job this page may run now; a wake during a drain runs one more pass after it.
  wake(): void;
  // Resolves once no drain, and no timer it schedules, is pending.
  idle(): Promise<void>;
  // Wakes the runner once the device lane is idle after a foreground call (a triage here).
  afterForeground(): void;
  stop(): void;
};

// The two cloud slots across the origin's pages (research P3).
export const CLOUD_SLOTS = ['ratchet:cloud:1', 'ratchet:cloud:2'] as const;

type Step = 'ran' | 'empty' | 'busy' | 'blocked' | 'failed';

// An agent's input wakes the runner at most once in this long (research P3).
export const INPUT_WAKE_MS = 2_000;

export function startJobRunner(options: JobRunnerOptions): JobRunner {
  const owner = options.owner ?? crypto.randomUUID();
  const report = options.report ?? (() => {});
  let stopped = false;
  let draining: Promise<void> | null = null;
  let again = false;
  // The one timer, at the earliest time a job falls due or a lease runs out.
  let timer: AbortController | null = null;
  let lastInput = Number.NEGATIVE_INFINITY;
  // The wait for a busy device lane to go idle, after which the runner wakes again.
  let laneWait: Promise<void> | null = null;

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
    try {
      await options.settled?.(job.ticketId);
    } catch (error) {
      // A write that failed was reported where it ran; the commit still settles the job.
      report('background job writes', error);
    }
    await options.queue.commit(job, disposition);
    options.committed?.();
    // The job's row kept its ticket's text (D-13); with the row gone the text may go too, if
    // nothing else needs it: the store's own checks refuse while anything still does.
    try {
      await options.tickets?.purge(job.ticketId);
    } catch (error) {
      report('ticket text purge', error);
    }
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

  // Whether the router's device lane is idle right now: laneIdle() then resolves within
  // microtasks, before any timer fires. While the lane is busy (a foreground ticket, the warm-up, or
  // a call it abandoned) the runner claims no device job, and wakes once laneIdle() resolves, with
  // one wait at a time.
  async function laneIdleNow(): Promise<boolean> {
    if (laneWait !== null) return false;
    let idle = false;
    const settled = options.router.laneIdle().then(() => {
      idle = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (idle) return true;
    laneWait = settled.then(
      () => {
        laneWait = null;
        wake();
      },
      (error: unknown) => {
        laneWait = null;
        report('device lane', error);
      },
    );
    return false;
  }

  // Claims and runs one device job, or says why it didn't. A device job needs no connection.
  async function deviceStep(): Promise<Step> {
    if (stopped || !options.isVisible()) return 'empty';
    if (!(await laneIdleNow())) return 'busy';
    if (stopped || !options.isVisible()) return 'empty';
    const job = await options.queue.claimNext(owner, 'device', options.clock.now());
    if (job === null) return 'empty';
    const disposition = await run(job);
    return disposition.kind === 'blocked' ? 'blocked' : 'ran';
  }

  // Runs one lane's jobs until none is due; a blocked run means connectivity went, so it waits for
  // `online`.
  async function worker(next: () => Promise<Step> = step): Promise<void> {
    for (;;) {
      let outcome: Step;
      try {
        outcome = await next();
      } catch (error) {
        report('background jobs', error);
        outcome = 'failed';
      }
      if (outcome !== 'ran') return;
    }
  }

  // After a drain: one timer for the next job that falls due later, or none. A job due now that
  // this page could not run waits for the event that lets it run (online, visible, jobs-changed),
  // so nothing ever spins.
  async function schedule(): Promise<void> {
    timer?.abort();
    timer = null;
    if (stopped) return;
    const lanes = await Promise.all([
      options.queue.earliestNotBefore('cloud'),
      options.queue.earliestNotBefore('device'),
    ]);
    const now = options.clock.now();
    const later = lanes.filter((at): at is number => at !== null && at > now);
    if (later.length === 0 || stopped) return;
    const at = Math.min(...later);
    const controller = new AbortController();
    timer = controller;
    options.clock.sleep(at - now, controller.signal).then(
      () => {
        if (timer === controller) timer = null;
        wake();
      },
      () => {},
    );
  }

  function wake(): void {
    if (stopped) return;
    if (draining !== null) {
      again = true;
      return;
    }
    draining = (async () => {
      for (;;) {
        again = false;
        // Two cloud workers, so this page can use both cloud slots when no other page holds one,
        // and one on the device lane.
        await Promise.all([worker(), worker(), worker(deviceStep)]);
        if (again && !stopped) continue;
        await schedule();
        if (!again || stopped) break;
      }
      // The claims above dropped the jobs of finished tickets, which may free their text.
      if (!stopped) options.drained?.();
    })()
      .catch((error: unknown) => report('background jobs', error))
      .finally(() => {
        draining = null;
      });
  }

  // Pointer and key input count once per INPUT_WAKE_MS: an agent at work keeps the queue moving.
  function onInput(): void {
    const now = options.clock.now();
    if (now - lastInput < INPUT_WAKE_MS) return;
    lastInput = now;
    wake();
  }

  const win = options.events?.window ?? (typeof window === 'undefined' ? undefined : window);
  const doc = options.events?.document ?? (typeof document === 'undefined' ? undefined : document);
  const onVisibility = () => {
    if (options.isVisible()) wake();
  };
  const passive = { passive: true } as const;
  win?.addEventListener('online', wake);
  win?.addEventListener('focus', wake);
  win?.addEventListener('pointerdown', onInput, passive);
  win?.addEventListener('keydown', onInput, passive);
  doc?.addEventListener('visibilitychange', onVisibility);
  // Boot: work another page or an earlier visit left behind runs as soon as this page can.
  wake();

  return {
    wake,
    idle: async () => {
      while (draining !== null) await draining;
    },
    afterForeground() {
      void options.router.laneIdle().then(wake, (error: unknown) => report('device lane', error));
    },
    stop() {
      stopped = true;
      timer?.abort();
      timer = null;
      win?.removeEventListener('online', wake);
      win?.removeEventListener('focus', wake);
      win?.removeEventListener('pointerdown', onInput);
      win?.removeEventListener('keydown', onInput);
      doc?.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
