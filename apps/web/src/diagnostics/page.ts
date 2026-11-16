import type { CheckId, CheckResult } from './run.ts';

// The checks the page runs on load, in order.
export const RUN_ORDER: readonly CheckId[] = ['idb-marker', 'anon-uid'];

// RED stub with spike 002's behavior: the passed line shows whatever has run so far.
export function pageState({ checks }: { checks: readonly CheckResult[] }): {
  checksDone: boolean;
  passed: number;
  total: number;
} {
  return { checksDone: true, passed: checks.filter((c) => c.ok).length, total: checks.length };
}
