// RED stub (plan 02-08): the contract only.
import type { Clock } from '../ports.ts';

export type VirtualClock = Clock & {
  hold(promise: Promise<unknown>): void;
  runUntil<T>(promise: Promise<T>): Promise<T>;
};

export function createVirtualClock(start = 0): VirtualClock {
  return {
    now: () => start,
    sleep: async () => {},
    hold: (promise) => {
      promise.catch(() => {});
    },
    runUntil: async (promise) => {
      promise.catch(() => {});
      return undefined as never;
    },
  };
}
