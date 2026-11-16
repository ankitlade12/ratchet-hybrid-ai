import MiniSearch from 'minisearch';

// Retrieval of the 3 nearest bank examples (D-38, BANK-02): MiniSearch 7.2.0 behind the recipe
// that reproduces spike 001's Okapi BM25 ranking exactly.
// - Index tokens are unique per occurrence (`term#n`), so MiniSearch's field length, which counts
//   unique tokens, equals the spike's total token count; processTerm strips the suffix, so term
//   frequencies stay right.
// - A search uses the unique query tokens and BM25 with k 1.2, b 0.75 and no BM25+ delta, then
//   divides out MiniSearch's quality multiplier (the score times the matched query terms).
// - Hits are positive-score matches only, at most 3, by score descending then ID ascending.
// - An update removes the exact previously indexed document and then adds the next one. discard
//   and replace leave postings that skew document frequencies until a vacuum, so neither is used,
//   and auto-vacuum is off because nothing is ever discarded.

export type IndexedDoc = { id: string; text: string };
export type Hit = { id: string; score: number };

// Verbatim from spike 001's bm25.mjs: the same words in the same order.
export const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'a an the and or but if to of in on for with at by from is are was were be been it its this that these those ' +
    'i im you your we our my me us he she they them have has had do does did not no can could would should will ' +
    'just so as please hi hello thanks thank dear regards'
  ).split(' '),
);

// Verbatim from spike 001's bm25.mjs.
export function tokenize(text: string): string[] {
  return String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
}

// Each occurrence of a term becomes its own index token: refund#1, refund#2, ...
function occurrenceTokens(text: string): string[] {
  const seen = new Map<string, number>();
  return tokenize(text).map((term) => {
    const n = (seen.get(term) ?? 0) + 1;
    seen.set(term, n);
    return `${term}#${n}`;
  });
}

const OCCURRENCE_SUFFIX = /#\d+$/;

export function createIndex(): MiniSearch<IndexedDoc> {
  return new MiniSearch<IndexedDoc>({
    fields: ['text'],
    tokenize: occurrenceTokens,
    processTerm: (term) => term.replace(OCCURRENCE_SUFFIX, ''),
    autoVacuum: false,
    searchOptions: {
      tokenize: (query) => [...new Set(tokenize(query))],
      processTerm: (term) => term,
      bm25: { k: 1.2, b: 0.75, d: 0 },
    },
  });
}

// `previous` must be the document exactly as it was indexed (the bank's stored inputText).
export function upsertDoc(
  index: MiniSearch<IndexedDoc>,
  previous: IndexedDoc | undefined,
  next: IndexedDoc,
): void {
  if (previous && index.has(previous.id)) index.remove(previous);
  index.add(next);
}

// `doc` must be the document exactly as it was indexed.
export function removeDoc(index: MiniSearch<IndexedDoc>, doc: IndexedDoc): void {
  index.remove(doc);
}

export function top3(index: MiniSearch<IndexedDoc>, query: string, excludeId?: string): Hit[] {
  return index
    .search(query, { filter: (result) => result.id !== excludeId })
    .map((result) => ({ id: String(result.id), score: result.score / result.queryTerms.length }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 3);
}
