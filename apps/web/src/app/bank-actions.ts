// What the agent can do to the example bank from the screen (BANK-03, D-17, D-18): clear it (the
// dialog in Settings) and exclude one example (the record card and Settings' list). Each writes
// IndexedDB first, then brings this page's index up to date and tells the other Ratchet tabs and
// panels with a type-only hint, so every open context agrees.
import { reportFailure } from '../platform/errors.ts';
import type { WorkspaceRuntime } from './runtime.ts';
import { recordBankCleared } from './trust-notices.ts';

export type BankRuntime = Pick<
  WorkspaceRuntime,
  'db' | 'versionKeys' | 'bankIndex' | 'channel' | 'clock' | 'stores' | 'view' | 'eventsSettled'
>;

export type ClearOutcome = { kind: 'cleared'; count: number } | { kind: 'failed' };

export function bankActions(runtime: BankRuntime) {
  return {
    // One transaction clears the examples, their bank-use: records and this page's trust keys and
    // records the notice (E11: when it fails, nothing was deleted). This page's index starts over
    // at once; every other context rebuilds its own on the bank-cleared hint (runtime.ts).
    async clear(): Promise<ClearOutcome> {
      let count: number;
      try {
        count = await recordBankCleared(runtime.db, runtime.versionKeys, runtime.clock.now());
      } catch (error) {
        reportFailure('example bank clear', error);
        return { kind: 'failed' };
      }
      try {
        await runtime.bankIndex.rebuild();
      } catch (error) {
        reportFailure('bank index', error);
      }
      runtime.channel.post({ type: 'bank-cleared' });
      return { kind: 'cleared', count };
    },
  };
}
