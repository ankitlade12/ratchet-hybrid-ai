// What the agent can do to the example bank from the screen (BANK-03, D-17, D-18): clear it (the
// dialog in Settings) and exclude one example (the record card and Settings' list). Each writes
// IndexedDB first, then brings this page's index up to date and tells the other Ratchet tabs and
// panels with a type-only hint, so every open context agrees.
import type { WorkspaceRuntime } from './runtime.ts';

export type BankRuntime = Pick<
  WorkspaceRuntime,
  'db' | 'versionKeys' | 'bankIndex' | 'channel' | 'clock' | 'stores' | 'view' | 'eventsSettled'
>;

export type ClearOutcome = { kind: 'cleared'; count: number } | { kind: 'failed' };

export function bankActions(_runtime: BankRuntime) {
  return {
    // Contract stub (03-11 Task 1 RED).
    async clear(): Promise<ClearOutcome> {
      return { kind: 'failed' };
    },
  };
}
