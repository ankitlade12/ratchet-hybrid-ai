// RED stub: the contract's names only, with no math behind them.
import type { Outcome, TrustSnapshot } from '../ports.ts';
import type { Category } from '../prompts/taxonomy.ts';

export const RING_CAP: number = 0;
export const RECOVERY_STREAK: number = 0;

export type TrustState = {
  ring: Outcome[];
  byCategory: Record<string, Outcome[]>;
  demoted: Category[];
  streak: Record<string, number>;
};

export function lowerBound(_a: number, _d: number, _q = 0.1): number {
  return 0;
}

export function samplesNeeded(_p: number, _tau: number, _nMin = 20, _nCap = 5000): number | null {
  return 0;
}

export function emptyTrustState(): TrustState {
  return { ring: [], byCategory: {}, demoted: [], streak: {} };
}

export function applyOutcome(state: TrustState, _outcome: Outcome, _cap = RING_CAP): TrustState {
  return state;
}

export function trustSnapshot(_state: TrustState, _window: number): TrustSnapshot {
  return { bound: 0, n: 0, agree: 0, demoted: [] };
}
