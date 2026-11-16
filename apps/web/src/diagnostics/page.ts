import type { Surface } from '../platform/embed.ts';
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

export type PageState = {
  checksDone: boolean;
  passed: number;
  total: number;
  signInEnabled: boolean;
};

// The checks only the panel records, from what the shell posts.
export const SHELL_CHECKS: readonly CheckId[] = ['selection-handoff', 'panel-gesture'];

// The page's cues, from the recorded checks alone:
// - checks done: on a panel surface only once both shell checks are recorded too, so a Copy made
//   after the line always carries them; on any other surface once the load checks are;
// - Sign in with Google: enabled only once anon-uid has finished with a current user, so an
//   early click can never record no-user and leave D-19 without an outcome.
export function pageState({
  surface,
  checks,
  hasUser,
}: {
  surface: Surface;
  checks: readonly CheckResult[];
  hasUser: boolean;
}): PageState {
  const recorded = new Set(checks.map((check) => check.id));
  const required = surface === 'panel' ? [...RUN_ORDER, ...SHELL_CHECKS] : RUN_ORDER;
  return {
    checksDone: required.every((id) => recorded.has(id)),
    passed: checks.filter((check) => check.ok).length,
    total: checks.length,
    signInEnabled: recorded.has('anon-uid') && hasUser,
  };
}

// Records a result, replacing an earlier one for the same check in place, so the payload holds
// one result per check, the latest.
export function upsertCheck(checks: readonly CheckResult[], check: CheckResult): CheckResult[] {
  const index = checks.findIndex((recorded) => recorded.id === check.id);
  if (index === -1) return [...checks, check];
  return checks.map((recorded, i) => (i === index ? check : recorded));
}
