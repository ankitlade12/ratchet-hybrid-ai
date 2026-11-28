// The lab's result cache (plan 05-05; 05-UI-SPEC §10.1, §11 L2, L8). Each replayed pair's result is
// kept in memory for the page's life, keyed policy|run, so switching the run or the other five
// renders a cached pair at once and replays only the pairs not yet replayed. A generation number marks
// which replays are current: a new view (a run switch, the checkbox, "Replay again") supersedes every
// replay in flight, which is stopped through its signal, and whose result never reaches the view and
// is never kept. "Replay again" bypasses the cache and keeps the fresh result.
//
// A failure is never kept: a pair that couldn't be replayed is tried again the next time a view asks
// for it (a missing recording misses again; an internal error may not). Nothing here outlasts the
// page: the cache is a Map, gone on reload.
import type { PolicyName, RunName } from '@ratchet/router';

export type LabCache<T> = {
  // A pair's kept result, or undefined when it hasn't been replayed (or its replay failed).
  get(policy: PolicyName, run: RunName): T | undefined;
  // The pair's result: the kept one, or a replay started with a signal that stops it. Resolves to
  // null when a newer generation superseded the replay before it settled.
  run(
    policy: PolicyName,
    run: RunName,
    start: (signal: AbortSignal) => Promise<T>,
    options?: { bypass?: boolean },
  ): Promise<T | null>;
  // Starts a new generation: every replay in flight is stopped and dropped.
  supersede(): void;
  readonly generation: number;
};

const keyOf = (policy: PolicyName, run: RunName): string => `${policy}|${run}`;

export function createLabCache<T>(): LabCache<T> {
  const kept = new Map<string, T>();
  const flying = new Set<AbortController>();
  let generation = 0;
  return {
    get: (policy, run) => kept.get(keyOf(policy, run)),
    async run(policy, run, start, { bypass = false } = {}) {
      const key = keyOf(policy, run);
      const found = kept.get(key);
      if (!bypass && found !== undefined) return found;
      const started = generation;
      const controller = new AbortController();
      flying.add(controller);
      try {
        const result = await start(controller.signal);
        if (started !== generation) return null;
        kept.set(key, result);
        return result;
      } catch (error) {
        if (started !== generation) return null;
        throw error;
      } finally {
        flying.delete(controller);
      }
    },
    supersede() {
      generation += 1;
      for (const controller of flying) controller.abort();
      flying.clear();
    },
    get generation() {
      return generation;
    },
  };
}
