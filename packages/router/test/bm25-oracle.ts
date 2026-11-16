// Test-only oracle for D-38: a TypeScript port of spike 001's 40-line Okapi BM25 (bm25.mjs),
// keyed by document ID. It keeps its own verbatim STOP list and tokenize instead of importing the
// product's, so a drift in either copy fails the parity test rather than being shared by both.
// Parity is defined on positive scores only: the spike padded its top 3 with zero-score documents.

const STOP = new Set(
  (
    'a an the and or but if to of in on for with at by from is are was were be been it its this that these those ' +
    'i im you your we our my me us he she they them have has had do does did not no can could would should will ' +
    'just so as please hi hello thanks thank dear regards'
  ).split(' '),
);

export const ORACLE_STOP_WORDS: readonly string[] = [...STOP];

export function oracleTokenize(text: string): string[] {
  return String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export type OracleHit = { id: string; score: number };

type ScoredDoc = { id: string; tf: Map<string, number>; len: number };

export class OracleBm25 {
  private readonly k1 = 1.2;
  private readonly b = 0.75;
  private readonly docs: ScoredDoc[];
  private readonly avgdl: number;
  private readonly df = new Map<string, number>();

  constructor(docs: readonly { id: string; text: string }[]) {
    this.docs = docs.map(({ id, text }) => {
      const tf = new Map<string, number>();
      for (const term of oracleTokenize(text)) tf.set(term, (tf.get(term) ?? 0) + 1);
      let len = 0;
      for (const count of tf.values()) len += count;
      return { id, tf, len };
    });
    this.avgdl = this.docs.reduce((sum, d) => sum + d.len, 0) / Math.max(1, this.docs.length);
    for (const d of this.docs) {
      for (const term of d.tf.keys()) this.df.set(term, (this.df.get(term) ?? 0) + 1);
    }
  }

  private idf(term: string): number {
    const n = this.df.get(term) ?? 0;
    return Math.log(1 + (this.docs.length - n + 0.5) / (n + 0.5));
  }

  private score(query: string, d: ScoredDoc): number {
    let s = 0;
    for (const term of new Set(oracleTokenize(query))) {
      const f = d.tf.get(term);
      if (!f) continue;
      s +=
        (this.idf(term) * (f * (this.k1 + 1))) /
        (f + this.k1 * (1 - this.b + (this.b * d.len) / this.avgdl));
    }
    return s;
  }

  // The 3 best positive-score documents, excluding one ID, by score descending then ID ascending.
  search(query: string, excludeId?: string): OracleHit[] {
    return this.docs
      .filter((d) => d.id !== excludeId)
      .map((d) => ({ id: d.id, score: this.score(query, d) }))
      .filter((hit) => hit.score > 0)
      .sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .slice(0, 3);
  }
}
