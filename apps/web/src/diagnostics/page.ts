import type { CheckId, CheckResult } from './run.ts';

// The checks the page runs by itself on load, without a gesture or the shell.
export type LoadCheckId = Extract<
  CheckId,
  'fresh-load' | 'appcheck-token' | 'idb-marker' | 'anon-uid' | 'prompt-api' | 'framed-by'
>;

// The checks the page runs on load, in order. App Check comes first after Firebase starts, so its
// latency reflects where the token came from, not a fetch another check started.
export const RUN_ORDER: readonly LoadCheckId[] = [
  'fresh-load',
  'appcheck-token',
  'idb-marker',
  'anon-uid',
  'prompt-api',
  'framed-by',
];

// What one load of the page does: the probe mode runs no check and frames one child.
export type PagePlan = { probe: boolean; checks: readonly LoadCheckId[]; childFrames: number };

// ?probe=frame is the target of plan 01-07's localhost frame-ancestors probe: it starts no
// Firebase service, runs no check, posts nothing, and appends exactly one child frame, whose
// presence the embedder can count across origins (research Pattern 14).
export function planPage(search: string): PagePlan {
  if (new URLSearchParams(search).get('probe') === 'frame') {
    return { probe: true, checks: [], childFrames: 1 };
  }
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
