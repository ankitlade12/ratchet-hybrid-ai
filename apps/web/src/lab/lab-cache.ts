// The lab's result cache (plan 05-05; 05-UI-SPEC §10.1, §11 L2). RED stub: deliberately wrong, so
// the tests fail on their assertions before the cache is built.
import type { PolicyName, RunName } from '@ratchet/router';

export type LabCache<T> = {
  get(policy: PolicyName, run: RunName): T | undefined;
  run(
    policy: PolicyName,
    run: RunName,
    start: (signal: AbortSignal) => Promise<T>,
    options?: { bypass?: boolean },
  ): Promise<T | null>;
  supersede(): void;
  readonly generation: number;
};

export function createLabCache<T>(): LabCache<T> {
  return {
    get: () => undefined,
    run: (_policy, _run, start) => start(new AbortController().signal),
    supersede: () => {},
    generation: 0,
  };
}
