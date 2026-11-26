import { bankEntryFor, shouldAutoExclude } from '../core/bank.ts';
import { mergeSnapshot } from '../core/snapshot.ts';
import { applyOutcome, emptyTrustState, type TrustState, trustSnapshot } from '../core/trust.ts';
// In-memory example and ticket stores for the lab (ARCHITECTURE §9: in memory for the Node replay).
// They implement the ports plan 02-12's IndexedDB adapters implement and, like those, hand out
// copies, so a caller that changes an entry it was given never changes the store.
//
// The example store keeps a MiniSearch index of every entry that is not excluded, through
// retrieval/bm25.ts (D-38): an update removes exactly the text indexed before and then adds the
// new text, so document frequencies and lengths always match the bank as it is now.
import type {
  BankEntry,
  Example,
  ExampleStore,
  FieldGroup,
  Retriever,
  SendLogEntry,
  TicketSnapshot,
  TicketStore,
  TrustStore,
} from '../ports.ts';
import { createIndex, removeDoc, top3, upsertDoc } from '../retrieval/bm25.ts';

// What "Exclude example" found (D-18): it excluded the entry, the entry was excluded already, or
// there is no entry for the ticket.
export type ExcludeResult = 'excluded' | 'already-excluded' | 'missing';

// Settings' example bank controls (BANK-03, D-18), which the lab never calls: clear() empties the
// bank, every consumer's contribution ledger and the index, resolving with how many entries it
// held; exclude() keeps the entry, sticky-excluded and out of the index.
export type MemoryExampleStore = ExampleStore & {
  retriever(): Retriever;
  clear(): Promise<number>;
  exclude(ticketId: string): Promise<ExcludeResult>;
};

export function createMemoryExampleStore(): MemoryExampleStore {
  const entries = new Map<string, BankEntry>();
  const contributions = new Map<string, Map<string, boolean>>();
  // The text each indexed entry was added with: MiniSearch removes a document by tokenizing
  // exactly the text it indexed.
  const indexed = new Map<string, string>();
  let index = createIndex();

  function reindex(entry: BankEntry): void {
    const text = indexed.get(entry.ticketId);
    const previous = text === undefined ? undefined : { id: entry.ticketId, text };
    if (entry.excluded) {
      if (previous !== undefined) removeDoc(index, previous);
      indexed.delete(entry.ticketId);
      return;
    }
    upsertDoc(index, previous, { id: entry.ticketId, text: entry.inputText });
    indexed.set(entry.ticketId, entry.inputText);
  }

  const retriever: Retriever = {
    // top3 gives at most 3 positive-score hits, best first, never the excluded ticket ID; an
    // excluded entry is not in the index, so it is never among them.
    topK(cleanedText, excludeTicketId) {
      return top3(index, cleanedText, excludeTicketId).flatMap((hit): Example[] => {
        const entry = entries.get(hit.id);
        if (entry === undefined) return [];
        return [
          {
            ticketId: entry.ticketId,
            inputText: entry.inputText,
            output: { ...entry.output },
            score: hit.score,
          },
        ];
      });
    },
  };

  return {
    async all() {
      return [...entries.values()].map(copyEntry);
    },
    async size() {
      return entries.size;
    },
    async byTicketId(ticketId) {
      const entry = entries.get(ticketId);
      return entry === undefined ? undefined : copyEntry(entry);
    },
    // Keyed by ticketId: a revision replaces the entry (D-37). The replaced entry is the store's
    // own copy, which it no longer holds, so it is handed back as it is.
    async upsert(entry) {
      const previous = entries.get(entry.ticketId);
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
        : copyEntry(entry);
      entries.set(entry.ticketId, next);
      reindex(next);
      return previous;
    },
    // No await inside this update: the ledger and counters change as one operation.
    async recordUse(ticketIds, agreed, consumerTicketId) {
      const previous = contributions.get(consumerTicketId) ?? new Map<string, boolean>();
      const next = new Map(ticketIds.filter((id) => entries.has(id)).map((id) => [id, agreed]));
      const changed: BankEntry[] = [];
      for (const ticketId of new Set([...previous.keys(), ...next.keys()])) {
        const entry = entries.get(ticketId);
        if (entry === undefined) continue;
        const before = previous.get(ticketId);
        const after = next.get(ticketId);
        if (before !== after) {
          entry.uses += Number(after !== undefined) - Number(before !== undefined);
          entry.agreeCount += Number(after === true) - Number(before === true);
          entry.disagreeCount += Number(after === false) - Number(before === false);
          const excluded = entry.excluded || shouldAutoExclude(entry);
          if (excluded !== entry.excluded) {
            entry.excluded = excluded;
            reindex(entry);
          }
        }
        changed.push(copyEntry(entry));
      }
      if (next.size === 0) contributions.delete(consumerTicketId);
      else contributions.set(consumerTicketId, next);
      return changed;
    },
    // No await inside: the entries, the ledgers and the index go as one operation.
    async clear() {
      const count = entries.size;
      entries.clear();
      contributions.clear();
      indexed.clear();
      index = createIndex();
      return count;
    },
    async exclude(ticketId) {
      const entry = entries.get(ticketId);
      if (entry === undefined) return 'missing';
      if (entry.excluded) return 'already-excluded';
      entry.excluded = true;
      reindex(entry);
      return 'excluded';
    },
    retriever: () => retriever,
  };
}

// The write-ahead send log (Pattern 3) in memory, in append order, and each ticket's routing
// snapshot (D-13), kept as the IndexedDB store keeps it: never moved back a revision, and Local only
// never turned off (mergeSnapshot). Snapshots are kept and handed out as structured clones, as
// IndexedDB keeps them, so neither the router nor a caller can change a saved one through a shared
// reference.
export function createMemoryTicketStore(): TicketStore {
  const log: SendLogEntry[] = [];
  const snapshots = new Map<string, TicketSnapshot>();
  return {
    async appendSend(entry) {
      log.push({ ...entry });
    },
    async sends(ticketId) {
      return log.filter((entry) => entry.ticketId === ticketId).map((entry) => ({ ...entry }));
    },
    async saveState(snapshot) {
      snapshots.set(
        snapshot.ticketId,
        structuredClone(mergeSnapshot(snapshots.get(snapshot.ticketId), snapshot)),
      );
    },
    async loadState(ticketId) {
      const snapshot = snapshots.get(ticketId);
      return snapshot === undefined ? undefined : structuredClone(snapshot);
    },
  };
}

function copyEntry(entry: BankEntry): BankEntry {
  return { ...entry, output: { ...entry.output } };
}

// reset() drops one field group's trust under one version key, so it reads n = 0 again (D-17); the
// lab never calls it.
export type MemoryTrustStore = TrustStore & {
  reset(group: FieldGroup, versionKey: string): Promise<void>;
  // Plan 05-01 (research Q7): the lab reads what a replay finished with, and starts a live batch from
  // the trust a recorded one earned. load puts a group's whole state under a version key, as a copy;
  // entries lists every state held, as copies.
  load(group: FieldGroup, versionKey: string, state: TrustState): void;
  entries(): { group: FieldGroup; versionKey: string; state: TrustState }[];
};

export function createMemoryTrustStore({ window }: { window: number }): MemoryTrustStore {
  const states = new Map<string, TrustState>();
  const key = (group: string, version: string) => JSON.stringify([group, version]);
  return {
    async snapshot(group, version) {
      return trustSnapshot(states.get(key(group, version)) ?? emptyTrustState(), window);
    },
    async apply(group, version, outcome) {
      const id = key(group, version);
      const next = applyOutcome(states.get(id) ?? emptyTrustState(), { ...outcome });
      states.set(id, next);
      return trustSnapshot(next, window);
    },
    async reset(group, version) {
      states.delete(key(group, version));
    },
    load(group, version, state) {
      states.set(key(group, version), structuredClone(state));
    },
    entries() {
      return [...states].map(([id, state]) => {
        const [group, versionKey] = JSON.parse(id) as [FieldGroup, string];
        return { group, versionKey, state: structuredClone(state) };
      });
    },
  };
}
