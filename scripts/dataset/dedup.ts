// Near-duplicate detection for the dataset (D-32): Jaccard overlap of word 5-gram sets, on the
// lowercase [a-z0-9]+ words of each ticket's cleaned text. On spike 001's 128 generated tickets the
// largest pairwise value is 0.094, so 0.20 flags only real near-duplicates.

export const DEDUP_THRESHOLD = 0.2;
const GRAM = 5;

export type NearDuplicate = { a: string; b: string; jaccard: number };

export function fiveGramJaccard(a: string, b: string): number {
  return jaccard(grams(a), grams(b));
}

// Every pair at or above the threshold, each listed once as (earlier, later) in input order, so a
// caller passing R001–R300 then F01–F30 gets pairs within the stream and between stream and frozen.
export function findNearDuplicates(
  items: readonly { id: string; text: string }[],
  threshold: number = DEDUP_THRESHOLD,
): NearDuplicate[] {
  const sets = items.map((item) => grams(item.text));
  const pairs: NearDuplicate[] = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const value = jaccard(sets[i] ?? new Set(), sets[j] ?? new Set());
      if (value >= threshold) {
        pairs.push({ a: items[i]?.id ?? '', b: items[j]?.id ?? '', jaccard: value });
      }
    }
  }
  return pairs;
}

// A text shorter than one 5-gram counts as one gram of all its words, so two identical short
// tickets still match.
function grams(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length < GRAM) return new Set(words.length > 0 ? [words.join(' ')] : []);
  const out = new Set<string>();
  for (let i = 0; i + GRAM <= words.length; i += 1) out.add(words.slice(i, i + GRAM).join(' '));
  return out;
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const gram of small) if (large.has(gram)) shared += 1;
  return shared / (a.size + b.size - shared);
}
