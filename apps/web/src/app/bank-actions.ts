// What the agent can do to the example bank from the screen (BANK-03, D-17, D-18): clear it (the
// dialog in Settings) and exclude one example (the record card and Settings' list). Each writes
// IndexedDB first, then brings this page's index up to date and tells the other Ratchet tabs and
// panels with a type-only hint, so every open context agrees.
import type { ExcludeResult, TicketEvent } from '@ratchet/router';
import { createIdbExampleStore } from '../adapters/examples-store.ts';
import { TicketNotFound } from '../adapters/ticket-store.ts';
import { reportFailure } from '../platform/errors.ts';
import { reduce } from '../workspace/view-model.ts';
import type { WorkspaceRuntime } from './runtime.ts';
import { recordBankCleared } from './trust-notices.ts';

export type BankRuntime = Pick<
  WorkspaceRuntime,
  'db' | 'versionKeys' | 'bankIndex' | 'channel' | 'clock' | 'stores' | 'view' | 'eventsSettled'
>;

export type ClearOutcome = { kind: 'cleared'; count: number } | { kind: 'failed' };
// E11: 'failed' means the store was not written, so the example is still in the bank.
export type ExcludeOutcome = 'excluded' | 'failed';

// The example's own ticket learns it is out (W6's "Kept out of the example bank"): a bank.changed
// exclude event joins that ticket's log once its pending writes have landed, the view shows it if
// it is this page's current ticket, and the other pages re-read the ticket. A ticket whose row is
// gone (purged past the cap) has no log to note it in.
async function noteInLog(runtime: BankRuntime, ticketId: string): Promise<void> {
  await runtime.eventsSettled(ticketId);
  const event: TicketEvent = {
    v: 1,
    ticketId,
    seq: 0,
    at: runtime.clock.now(),
    type: 'bank.changed',
    op: 'exclude',
    exampleTicketId: ticketId,
    excluded: true,
  };
  let stored: TicketEvent;
  try {
    stored = await runtime.stores.tickets.appendEvent(ticketId, event);
  } catch (error) {
    if (!(error instanceof TicketNotFound)) reportFailure('ticket event save', error);
    return;
  }
  const shown = runtime.view.peek();
  if (shown?.ticketId === ticketId) runtime.view.value = reduce(shown, stored);
  runtime.channel.post({ type: 'ticket-changed', id: ticketId });
}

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

    // "Exclude example" (D-18): the store keeps the entry, sticky-excluded, in one transaction;
    // this page's index drops it at once and every other context on the bank-changed hint. An
    // example already out of the bank (excluded, or cleared meanwhile) changes nothing in the
    // store, and its ticket still learns it is out.
    async exclude(ticketId: string): Promise<ExcludeOutcome> {
      let result: ExcludeResult;
      try {
        result = await createIdbExampleStore(runtime.db).exclude(ticketId);
      } catch (error) {
        reportFailure('example exclusion', error);
        return 'failed';
      }
      if (result === 'excluded') {
        try {
          await runtime.bankIndex.apply(ticketId);
        } catch (error) {
          reportFailure('bank index', error);
        }
        runtime.channel.post({ type: 'bank-changed', ticketId });
      }
      await noteInLog(runtime, ticketId);
      return 'excluded';
    },
  };
}
