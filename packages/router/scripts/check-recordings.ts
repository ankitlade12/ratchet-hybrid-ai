// The recordings coverage check (D-42). Not implemented yet: plan 02-18 Task 3 writes the tests
// first, against these shapes.
import type { PolicyName } from '../src/index.ts';
import type { Output, RunName } from './replay.ts';

export const COVERAGE: readonly { policy: PolicyName; run: RunName }[] = [];

export async function checkCoverage(
  _options: { recordings: string; partial: boolean },
  _io: Output,
): Promise<number> {
  return 2;
}
