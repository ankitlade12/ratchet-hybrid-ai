import MiniSearch from 'minisearch';

// RED stub: the retrieval contract's names, with no tokenizing or ranking logic yet.

export type IndexedDoc = { id: string; text: string };
export type Hit = { id: string; score: number };

export const STOP_WORDS: ReadonlySet<string> = new Set<string>();

export function tokenize(_text: string): string[] {
  return [];
}

export function createIndex(): MiniSearch<IndexedDoc> {
  return new MiniSearch<IndexedDoc>({ fields: ['text'] });
}

export function upsertDoc(
  _index: MiniSearch<IndexedDoc>,
  _previous: IndexedDoc | undefined,
  _next: IndexedDoc,
): void {}

export function removeDoc(_index: MiniSearch<IndexedDoc>, _doc: IndexedDoc): void {}

export function top3(_index: MiniSearch<IndexedDoc>, _query: string, _excludeId?: string): Hit[] {
  return [];
}
