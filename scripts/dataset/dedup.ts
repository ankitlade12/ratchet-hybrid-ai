// RED stubs (plan 02-01 Task 3): the word 5-gram deduplicator replaces them in the GREEN commit.
export const DEDUP_THRESHOLD = 0.2;

export type NearDuplicate = { a: string; b: string; jaccard: number };

export function fiveGramJaccard(_a: string, _b: string): number {
  return 0;
}

export function findNearDuplicates(
  _items: readonly { id: string; text: string }[],
  _threshold: number = DEDUP_THRESHOLD,
): NearDuplicate[] {
  return [];
}
