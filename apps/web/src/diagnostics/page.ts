import type { CheckId, CheckResult } from './run.ts';

// The checks the page runs on load, in order.
export const RUN_ORDER: readonly CheckId[] = ['idb-marker', 'anon-uid'];

// The page's cues, from the recorded checks alone: the checks done line renders only once every
// check of the run is recorded.
export function pageState({ checks }: { checks: readonly CheckResult[] }): {
  checksDone: boolean;
  passed: number;
  total: number;
} {
  const recorded = new Set(checks.map((check) => check.id));
  return {
    checksDone: RUN_ORDER.every((id) => recorded.has(id)),
    passed: checks.filter((check) => check.ok).length,
    total: checks.length,
  };
}
