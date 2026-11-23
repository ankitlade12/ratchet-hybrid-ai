import {
  type BankEntry,
  createIndex,
  type Example,
  type ExampleStore,
  type Retriever,
  removeDoc,
  top3,
  upsertDoc,
} from '@ratchet/router';

// The in-memory MiniSearch retriever over the IndexedDB example bank (D-04, D-38). It mirrors the
// lab's memory store (packages/router/src/lab/memory-stores.ts): each non-excluded entry is indexed
// as { id: ticketId, text: inputText }, and an update removes exactly the text indexed before, then
// adds the new text, so document frequencies and lengths always match the bank as it is now.
export type BankIndex = {
  retriever: Retriever;
  // Indexes every non-excluded entry in the bank.
  load(): Promise<void>;
  // Re-reads one entry: re-indexes it, or removes it when it is excluded or gone.
  apply(ticketId: string): Promise<void>;
  // Starts over from an empty index.
  rebuild(): Promise<void>;
  // Rebuilds only when the bank's revision is not the one this index last loaded: a context that
  // missed a hint (a frozen or hidden page) catches up. True when it rebuilt.
  syncRevision(): Promise<boolean>;
  // The number of indexed entries.
  size(): number;
};

// The bank as the index reads it; the IndexedDB store also says its revision.
export type IndexedBank = ExampleStore & { revision?(): Promise<number> };

export function createBankIndex(examples: IndexedBank): BankIndex {
  let index = createIndex();
  // The text each indexed entry was added with: MiniSearch removes a document by tokenizing exactly
  // the text it indexed.
  const indexed = new Map<string, string>();
  const entries = new Map<string, BankEntry>();
  // One operation at a time, each reading the store inside its turn, so a slow read can never put
  // an older copy of an entry over a newer one.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(step: () => Promise<T>): Promise<T> => {
    const run = queue.then(step);
    queue = run.catch(() => {});
    return run;
  };
  // The bank's revision when this index last read all of it; read before the entries, so a change
  // landing in between makes the next sync rebuild again rather than miss it.
  let loaded: number | null = null;
  const revision = async (): Promise<number | null> =>
    examples.revision === undefined ? null : examples.revision();

  function put(ticketId: string, entry: BankEntry | undefined): void {
    const text = indexed.get(ticketId);
    const previous = text === undefined ? undefined : { id: ticketId, text };
    if (entry === undefined || entry.excluded) {
      if (previous !== undefined) removeDoc(index, previous);
      indexed.delete(ticketId);
      entries.delete(ticketId);
      return;
    }
    upsertDoc(index, previous, { id: ticketId, text: entry.inputText });
    indexed.set(ticketId, entry.inputText);
    entries.set(ticketId, entry);
  }

  async function loadAll(): Promise<void> {
    loaded = await revision();
    for (const entry of await examples.all()) if (!entry.excluded) put(entry.ticketId, entry);
  }

  async function rebuildAll(): Promise<void> {
    const at = await revision();
    const all = await examples.all();
    index = createIndex();
    indexed.clear();
    entries.clear();
    for (const entry of all) if (!entry.excluded) put(entry.ticketId, entry);
    loaded = at;
  }

  const retriever: Retriever = {
    // At most 3 positive-score hits, best first, never the ticket itself; an excluded entry is not
    // in the index, so it is never among them.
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
    retriever,
    load: () => serial(loadAll),
    apply: (ticketId) => serial(async () => put(ticketId, await examples.byTicketId(ticketId))),
    rebuild: () => serial(rebuildAll),
    syncRevision: () =>
      serial(async () => {
        const now = await revision();
        if (now === null || now === loaded) return false;
        await rebuildAll();
        return true;
      }),
    size: () => indexed.size,
  };
}
