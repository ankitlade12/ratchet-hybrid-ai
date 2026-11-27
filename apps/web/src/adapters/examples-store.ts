import {
  type BankEntry,
  bankEntryFor,
  type ExampleStore,
  type ExcludeResult,
  type FieldGroup,
  shouldAutoExclude,
  type TrustState,
} from '@ratchet/router';
import type { SeedProvenance } from '@ratchet/router/bank-file';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

// meta: each consumer ticket's contribution ledger; clearing the bank removes every one.
export const BANK_USE_PREFIX = 'bank-use:';
// meta: the examples the agent excluded, by ticket ID, so Settings can say "by you" (D-18).
export const BANK_EXCLUDED_PREFIX = 'bank-excluded:';
// meta: a number bumped inside every bank transaction (research P2), so a context that missed a
// hint can tell its index is out of date (bank-index.ts syncRevision).
export const BANK_REVISION_KEY = 'bankRevision';

// meta: when Ratchet's sample inbox was loaded and what came with it (D-26): the example IDs that
// carry the tag "Sample inbox", the IDs of the outcomes in its trust, the version keys the trust was
// re-keyed to and the replay's provenance. A clear or an import that isn't the sample inbox deletes
// it.
export const SEED_META_KEY = 'seed:current';

export type SeedRecord = {
  loadedAt: number;
  versionKeys: { triage: string; urgency: string };
  exampleIds: string[];
  outcomeTicketIds: string[];
  provenance: SeedProvenance;
};

// What clearing the bank resets with it, in the same transaction (D-17, D-18): the trust records
// under the current version keys, and the re-proving notice to write.
export type BankClear = {
  versionKeys: Record<FieldGroup, string>;
  notice: { key: string; value: unknown };
};

// The IndexedDB bank with Settings' controls (BANK-03). The router's port stays as it is; these
// extra methods are the web app's.
export type IdbExampleStore = ExampleStore & {
  // Deletes every example, every bank-use: and bank-excluded: record and the trust of the current
  // version keys, bumps
  // bankRevision and writes the notice, all in one transaction: a failure anywhere leaves
  // everything as it was. Resolves with how many examples there were.
  clear(reset: BankClear): Promise<number>;
  // Import (D-22): replaces everything clear() deletes with the file's examples and the trust that
  // applies, writes or deletes the sample inbox's record, bumps bankRevision and writes the notice,
  // in one transaction: a failure anywhere, or a tab closed mid-import, leaves the previous bank and
  // trust as they were. Resolves with how many examples it replaced.
  replaceAll(replace: BankReplace): Promise<number>;
  // "Exclude example": the entry stays, sticky-excluded, and the agent's choice is kept beside it;
  // bankRevision moves on. An entry already excluded, or none, changes nothing.
  exclude(ticketId: string): Promise<ExcludeResult>;
  // Every entry, and which of them the agent excluded, read together.
  listing(): Promise<BankListing>;
  // bankRevision as stored; 0 before the first bank transaction.
  revision(): Promise<number>;
};

// What an import replaces the bank with (D-22), all in one transaction: the validated examples, the
// trust records that apply under this device's current keys, the sample inbox's record (or none),
// the examples the file excluded that the agent had excluded themselves, and the notice to write
// when trust restarts.
export type BankReplace = {
  examples: readonly BankEntry[];
  trust: readonly { group: FieldGroup; versionKey: string; state: TrustState }[];
  seed: SeedRecord | null;
  excludedByYou?: ReadonlySet<string>;
  versionKeys: Record<FieldGroup, string>;
  notice: { key: string; value: unknown } | null;
};

export type BankListing = { entries: BankEntry[]; excludedByYou: ReadonlySet<string> };

export function createIdbExampleStore(db: IDBPDatabase<RatchetDB>): IdbExampleStore {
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
        await bump(tx.objectStore('meta'));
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
        await bump(meta);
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
    async clear({ versionKeys, notice }) {
      const tx = db.transaction(['examples', 'meta', 'trust'], 'readwrite');
      void tx.done.catch(() => {});
      try {
        const examples = tx.objectStore('examples');
        const meta = tx.objectStore('meta');
        const trust = tx.objectStore('trust');
        const count = await examples.count();
        await examples.clear();
        await meta.delete(prefixed(BANK_USE_PREFIX));
        await meta.delete(prefixed(BANK_EXCLUDED_PREFIX));
        await meta.delete(SEED_META_KEY);
        for (const group of GROUPS) await trust.delete([group, versionKeys[group]]);
        await bump(meta);
        await meta.put(notice);
        await tx.done;
        return count;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* Already aborted or complete. */
        }
        throw error;
      }
    },
    async replaceAll({
      examples: entries,
      trust: records,
      seed,
      excludedByYou,
      versionKeys,
      notice,
    }) {
      const tx = db.transaction(['examples', 'meta', 'trust'], 'readwrite');
      void tx.done.catch(() => {});
      try {
        const examples = tx.objectStore('examples');
        const meta = tx.objectStore('meta');
        const trust = tx.objectStore('trust');
        const count = await examples.count();
        await examples.clear();
        await meta.delete(prefixed(BANK_USE_PREFIX));
        await meta.delete(prefixed(BANK_EXCLUDED_PREFIX));
        for (const group of GROUPS) await trust.delete([group, versionKeys[group]]);
        for (const entry of entries) await examples.put({ ...entry });
        for (const { group, versionKey, state } of records) {
          await trust.put({ fieldGroup: group, versionKey, state });
        }
        for (const ticketId of excludedByYou ?? []) {
          await meta.put({ key: BANK_EXCLUDED_PREFIX + ticketId, value: true });
        }
        if (seed === null) await meta.delete(SEED_META_KEY);
        else await meta.put({ key: SEED_META_KEY, value: seed });
        await bump(meta);
        if (notice !== null) await meta.put(notice);
        await tx.done;
        return count;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* Already aborted or complete. */
        }
        throw error;
      }
    },
    async exclude(ticketId) {
      const tx = db.transaction(['examples', 'meta'], 'readwrite');
      void tx.done.catch(() => {});
      try {
        const examples = tx.objectStore('examples');
        const entry = await examples.index('ticketId').get(ticketId);
        let result: ExcludeResult = 'missing';
        if (entry?.excluded === true) result = 'already-excluded';
        else if (entry !== undefined) {
          const meta = tx.objectStore('meta');
          await examples.put({ ...entry, excluded: true });
          await meta.put({ key: BANK_EXCLUDED_PREFIX + ticketId, value: true });
          await bump(meta);
          result = 'excluded';
        }
        await tx.done;
        return result;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* Already aborted or complete. */
        }
        throw error;
      }
    },
    async listing() {
      const tx = db.transaction(['examples', 'meta'], 'readonly');
      void tx.done.catch(() => {});
      const entries = await tx.objectStore('examples').getAll();
      const keys = await tx.objectStore('meta').getAllKeys(prefixed(BANK_EXCLUDED_PREFIX));
      const excludedByYou = new Set(keys.map((key) => key.slice(BANK_EXCLUDED_PREFIX.length)));
      return { entries, excludedByYou };
    },
    async revision() {
      return revisionOf((await db.get('meta', BANK_REVISION_KEY))?.value);
    },
  };
}

const GROUPS = ['triage', 'urgency', 'draft'] as const satisfies readonly FieldGroup[];

// Every meta key that starts with the prefix.
function prefixed(prefix: string): IDBKeyRange {
  return IDBKeyRange.bound(prefix, `${prefix}\uffff`);
}

// A stored bankRevision, or 0 when there is none yet (or it isn't a count).
function revisionOf(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

// The meta store as a bank transaction holds it.
type MetaWrites = {
  get(key: string): Promise<{ key: string; value: unknown } | undefined>;
  put(row: { key: string; value: unknown }): Promise<unknown>;
};

// bankRevision moves on inside the transaction that changed the bank.
async function bump(meta: MetaWrites): Promise<void> {
  const current = revisionOf((await meta.get(BANK_REVISION_KEY))?.value);
  await meta.put({ key: BANK_REVISION_KEY, value: current + 1 });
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
