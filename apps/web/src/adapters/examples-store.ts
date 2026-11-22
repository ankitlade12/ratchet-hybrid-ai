import {
  type BankEntry,
  bankEntryFor,
  type ExampleStore,
  shouldAutoExclude,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

// Bank clearing must also remove meta keys with this prefix (Phase 3).
export const BANK_USE_PREFIX = 'bank-use:';

export function createIdbExampleStore(db: IDBPDatabase<RatchetDB>): ExampleStore {
  return {
    all: () => db.getAll('examples'),
    // The router awaits this count in triage before any route label (WR-03's limit), so it observes
    // its transaction as the writes do: a failed read rejects once, with no stray abort rejection.
    async size() {
      const tx = db.transaction('examples', 'readonly');
      void tx.done.catch(() => {});
      return tx.store.count();
    },
    byTicketId: (ticketId) => db.getFromIndex('examples', 'ticketId', ticketId),
    async upsert(entry) {
      const tx = db.transaction(['examples', 'meta'], 'readwrite');
      // Observe aborts immediately, including those caused by a failed request.
      void tx.done.catch(() => {});
      try {
        const store = tx.objectStore('examples');
        const previous = await store.index('ticketId').get(entry.ticketId);
        const next = previous
          ? bankEntryFor({
              ticketId: entry.ticketId,
              cleaned: entry.inputText,
              label: entry.output,
              source: entry.source,
              version: entry.version,
              flagged: entry.excluded,
              at: entry.createdAt,
              previous,
            })
          : entry;
        await store.put(next);
        await tx.done;
        return previous;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* Already aborted or complete. */
        }
        throw error;
      }
    },
    async recordUse(ticketIds, agreed, consumerTicketId) {
      const tx = db.transaction(['examples', 'meta'], 'readwrite');
      void tx.done.catch(() => {});
      try {
        const examples = tx.objectStore('examples');
        const meta = tx.objectStore('meta');
        const key = BANK_USE_PREFIX + consumerTicketId;
        const previous = contribution((await meta.get(key))?.value);
        const next = new Map<string, boolean>();
        const entries = new Map<string, BankEntry>();
        for (const id of new Set([...previous.keys(), ...ticketIds])) {
          const entry = await examples.index('ticketId').get(id);
          if (entry) entries.set(id, entry);
        }
        for (const id of ticketIds) if (entries.has(id)) next.set(id, agreed);
        const changed: BankEntry[] = [];
        for (const id of new Set([...previous.keys(), ...next.keys()])) {
          const entry = entries.get(id);
          if (!entry) continue;
          const before = previous.get(id);
          const after = next.get(id);
          if (before !== after) {
            entry.uses += Number(after !== undefined) - Number(before !== undefined);
            entry.agreeCount += Number(after === true) - Number(before === true);
            entry.disagreeCount += Number(after === false) - Number(before === false);
            entry.excluded ||= shouldAutoExclude(entry);
            await examples.put(entry);
          }
          changed.push(entry);
        }
        if (next.size) await meta.put({ key, value: [...next] });
        else await meta.delete(key);
        await tx.done;
        return changed;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* Already aborted or complete. */
        }
        throw error;
      }
    },
  };
}

function contribution(value: unknown): Map<string, boolean> {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) throw new Error('Invalid bank contribution ledger');
  const result = new Map<string, boolean>();
  for (const pair of value) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== 'string' ||
      typeof pair[1] !== 'boolean'
    ) {
      throw new Error('Invalid bank contribution ledger');
    }
    result.set(pair[0], pair[1]);
  }
  return result;
}
