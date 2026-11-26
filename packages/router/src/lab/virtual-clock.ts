// The lab's discrete-event clock (ARCHITECTURE §9, Pattern D; LAB-02). Virtual time moves only when
// runUntil fires the earliest pending sleep, so a replay's timings come from its recordings and
// never from the machine that runs it: the same inputs give the same event times.
//
// Real asynchronous work does not advance virtual time. The code that starts it registers it with
// hold (the recorded adapter's key digests, the lab's hasher, plan 02-15's recording tee around a
// live call), and runUntil waits for every hold before it fires another timer. Work that is not
// held must never overlap a pending timer, or the replay can reorder: so the router sends every
// digest, its nonces included, through its injected hasher, which the lab holds.
import type { Clock } from '../ports.ts';
import { type Macrotask, timeoutTurn } from './macrotask.ts';

// What the lab's composition needs of a clock (plan 05-01): the router's Clock plus a way to hold the
// clock still while real work settles and to drive time until a promise does. The virtual clock is the
// replay's; live mode passes the real clock, with hold doing nothing and runUntil returning the
// promise itself.
export type LabClock = Clock & {
  // Virtual time stays where it is until `promise` settles, whichever way it settles.
  hold(promise: Promise<unknown>): void;
  // Drives virtual time until `promise` settles, then resolves or rejects as it did.
  runUntil<T>(promise: Promise<T>): Promise<T>;
};

export type VirtualClock = LabClock;

// How many consecutive macrotasks with no timer and no hold runUntil waits before it declares a
// deadlock. Real work nobody held, such as a digest, settles within a few: measured with Node 24
// over 2,000 SHA-256 digests per run, 93 to 97% settled within 1 macrotask and none took more than
// 8, even beside 12 busy hashing threads. So 100 never mistakes one for a deadlock, and a real
// deadlock still fails in about a tenth of a second instead of hanging (T-02-18).
const DEADLOCK_TURNS = 100;

type Timer = { at: number; fire(): void };

// The turn between steps defaults to setTimeout(0), which keeps every Node replay, the golden digest
// and the committed reports as they were. A browser passes a MessageChannel turn (lab/macrotask.ts),
// because Chrome clamps a chain of nested zero-delay timers to 4 ms (plan 05-01, D-08).
export function createVirtualClock(
  start = 0,
  options: { macrotask?: Macrotask } = {},
): VirtualClock {
  const macrotask = options.macrotask ?? timeoutTurn;
  let now = start;
  let running = false;
  // Ordered by time, then by arming order: a new timer goes after every timer due at or before it.
  const timers: Timer[] = [];
  const holds = new Set<Promise<void>>();

  function arm(timer: Timer): void {
    const later = timers.findIndex((other) => other.at > timer.at);
    timers.splice(later === -1 ? timers.length : later, 0, timer);
  }

  function disarm(timer: Timer): void {
    const index = timers.indexOf(timer);
    if (index !== -1) timers.splice(index, 1);
  }

  // As with setTimeout, a delay that is not a positive finite number is 0.
  function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise<void>((resolve, reject) => {
      const timer: Timer = {
        at: now + (Number.isFinite(ms) && ms > 0 ? ms : 0),
        fire() {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        disarm(timer);
        reject(signal?.reason);
      };
      arm(timer);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function hold(promise: Promise<unknown>): void {
    const settled: Promise<void> = promise.then(release, release);
    holds.add(settled);
    function release(): void {
      holds.delete(settled);
    }
  }

  async function runUntil<T>(promise: Promise<T>): Promise<T> {
    // Two loops firing the same timers would advance time twice.
    if (running) throw new Error('virtual clock: runUntil is already running');
    running = true;
    let settled = false;
    const done = promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    try {
      let quiet = 0;
      for (;;) {
        await macrotask();
        if (settled) return await promise;
        if (holds.size > 0) {
          quiet = 0;
          await Promise.race([done, ...holds]);
          continue;
        }
        const timer = timers.shift();
        if (timer !== undefined) {
          quiet = 0;
          now = timer.at;
          timer.fire();
          continue;
        }
        quiet += 1;
        if (quiet >= DEADLOCK_TURNS) {
          throw new Error(
            `virtual clock deadlock at ${now} ms: no timer or hold is pending and the awaited promise has not settled`,
          );
        }
      }
    } finally {
      running = false;
    }
  }

  return { now: () => now, sleep, hold, runUntil };
}
