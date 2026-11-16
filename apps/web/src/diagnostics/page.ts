import type { CheckId, CheckResult } from './run.ts';

// The checks the page runs by itself on load, without a gesture or the shell.
export type LoadCheckId = Extract<
  CheckId,
  'fresh-load' | 'appcheck-token' | 'idb-marker' | 'anon-uid' | 'prompt-api' | 'framed-by'
>;

// The checks the page runs on load, in order.
export const RUN_ORDER: readonly LoadCheckId[] = ['idb-marker', 'anon-uid'];

// What one load of the page does: the probe mode runs no check and frames one child.
export type PagePlan = { probe: boolean; checks: readonly LoadCheckId[]; childFrames: number };

// RED stub: spike 002 had no probe mode, so every load runs the checks.
export function planPage(_search: string): PagePlan {
  return { probe: false, checks: RUN_ORDER, childFrames: 0 };
}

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
