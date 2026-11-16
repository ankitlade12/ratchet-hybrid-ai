import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanTicket, ticketText } from '../src/prompts/clean.ts';
import {
  createIndex,
  type IndexedDoc,
  removeDoc,
  STOP_WORDS,
  tokenize,
  top3,
  upsertDoc,
} from '../src/retrieval/bm25.ts';
import { ORACLE_STOP_WORDS, OracleBm25, oracleTokenize } from './bm25-oracle.ts';

// D-38 parity: MiniSearch behind the parity recipe returns exactly spike 001's BM25 neighbors.
// Items 1, 4 and 5 of the research parity spec run on the spike 001 dev fixture (D-35); items 2
// and 3 run on the cleaned text of the released ratchet-tickets-300.

type Ticket = { id: string; subject: string; body: string };
type NeighborRecord = { id: string; neighbors: { id: string; score: number }[] };
type Index = ReturnType<typeof createIndex>;

const readFixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/spike-001/${name}`, import.meta.url), 'utf8'));
const tickets: Ticket[] = readFixture('tickets.json').tickets;
const records: NeighborRecord[] = readFixture('latest.json').records;
const recordedNeighbors = new Map(records.map((record) => [record.id, record.neighbors]));

// Raw subject and body, as spike 001 indexed them (its taxonomy.mjs ticketText).
const devDocs: IndexedDoc[] = tickets.map((t) => ({
  id: t.id,
  text: ticketText(t.subject, t.body),
}));

const ids = (hits: readonly { id: string }[] | undefined) => (hits ?? []).map((hit) => hit.id);
const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

function at<T>(items: readonly T[], position: number): T {
  const item = items[position];
  if (item === undefined) throw new Error(`no item at position ${position}`);
  return item;
}

function indexOf(docs: readonly IndexedDoc[]): Index {
  const index = createIndex();
  for (const doc of docs) upsertDoc(index, undefined, doc);
  return index;
}

// Every leave-one-out top-3 that differs from an oracle built on the same corpus.
function oracleMismatches(index: Index, docs: readonly IndexedDoc[]) {
  const oracle = new OracleBm25(docs);
  return docs.flatMap((doc) => {
    const got = ids(top3(index, doc.text, doc.id));
    const want = ids(oracle.search(doc.text, doc.id));
    return sameIds(got, want) ? [] : [{ id: doc.id, got, want }];
  });
}

// A seeded linear congruential generator, so the upsert and removal draws repeat on every run.
function seededRandom(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return Math.floor((state / 4294967296) * n);
  };
}

const SUFFIXES = [
  'Following up again because the replacement still has not shipped.',
  'The tracking page shows the parcel stuck at the regional warehouse.',
  'I was charged twice for the same subscription renewal this month.',
  'Please confirm the warranty covers the cracked zipper on the jacket.',
  'Can you send a prepaid return label for the hiking boots?',
];

// 30 upserts: each replaces one ticket's text with another ticket's text plus a suffix sentence.
// Returns the corpus the index should now hold.
function applySeededUpserts(index: Index): Map<string, IndexedDoc> {
  const current = new Map(devDocs.map((doc) => [doc.id, doc]));
  const draw = seededRandom(20261116);
  for (let step = 0; step < 30; step++) {
    const targetAt = draw(devDocs.length);
    const sourceAt = (targetAt + 1 + draw(devDocs.length - 1)) % devDocs.length;
    const target = at(devDocs, targetAt).id;
    const next = {
      id: target,
      text: `${at(devDocs, sourceAt).text}\n${at(SUFFIXES, draw(SUFFIXES.length))}`,
    };
    upsertDoc(index, current.get(target), next);
    current.set(target, next);
  }
  return current;
}

describe('the spike 001 dev fixture', () => {
  it('holds 128 dev tickets, each with its 3 recorded spike neighbors', () => {
    expect(devDocs).toHaveLength(128);
    expect(devDocs.filter((doc) => recordedNeighbors.get(doc.id)?.length !== 3)).toEqual([]);
  });
});

describe('tokenize and STOP_WORDS', () => {
  it('STOP_WORDS is the spike stop list, verbatim and in order', () => {
    expect([...STOP_WORDS]).toEqual(ORACLE_STOP_WORDS);
  });

  it('tokenize matches the spike tokenizer on every dev ticket', () => {
    const differing = devDocs.filter(
      (doc) => !sameIds(tokenize(doc.text), oracleTokenize(doc.text)),
    );
    expect(ids(differing)).toEqual([]);
  });
});

describe('top3 leave-one-out over the 128 dev tickets', () => {
  const index = indexOf(devDocs);
  const oracle = new OracleBm25(devDocs);
  for (const doc of devDocs) {
    it(`${doc.id} returns the recorded spike neighbors and the oracle IDs, in order`, () => {
      const got = ids(top3(index, doc.text, doc.id));
      expect(got).toEqual(ids(recordedNeighbors.get(doc.id)));
      expect(got).toEqual(ids(oracle.search(doc.text, doc.id)));
    });
  }
});

describe('top3 scores', () => {
  it('match the oracle within 1e-9 relative, and the recorded spike scores to 3 decimals', () => {
    const index = indexOf(devDocs);
    const oracle = new OracleBm25(devDocs);
    let worstRelative = 0;
    let worstRecorded = 0;
    for (const doc of devDocs) {
      const got = new Map(top3(index, doc.text, doc.id).map((hit) => [hit.id, hit.score]));
      for (const want of oracle.search(doc.text, doc.id)) {
        const score = got.get(want.id);
        const relative =
          score === undefined
            ? Number.POSITIVE_INFINITY
            : Math.abs(score - want.score) / want.score;
        worstRelative = Math.max(worstRelative, relative);
      }
      for (const neighbor of recordedNeighbors.get(doc.id) ?? []) {
        const score = got.get(neighbor.id) ?? Number.POSITIVE_INFINITY;
        worstRecorded = Math.max(worstRecorded, Math.abs(score - neighbor.score));
      }
    }
    expect(worstRelative).toBeLessThan(1e-9);
    expect(worstRecorded).toBeLessThanOrEqual(0.0005 + 1e-9);
  });

  it('are positive, and at most 3 come back for a query that matches many tickets', () => {
    const index = indexOf(devDocs);
    const query = 'order refund shipping package delivery';
    const hits = top3(index, query);
    expect(hits).toHaveLength(3);
    expect(hits.filter((hit) => !(hit.score > 0))).toEqual([]);
    expect(ids(hits)).toEqual(ids(new OracleBm25(devDocs).search(query)));
  });

  it('give no hits for stop words, unseen terms or one-character tokens, never zero-score padding', () => {
    const index = indexOf(devDocs);
    const oracle = new OracleBm25(devDocs);
    const queries = ['', 'Hi, thanks and please: the regards to you', 'qzxv wjkpq', 'a b c 1 2 3'];
    for (const query of [...queries, 'Dear qzxv, thank you']) {
      expect(top3(index, query)).toEqual([]);
      expect(oracle.search(query)).toEqual([]);
    }
  });

  it('order equal scores by ticket ID ascending, whatever the insertion order', () => {
    const index = createIndex();
    upsertDoc(index, undefined, { id: 'T200', text: 'Zipper broke on my rain jacket' });
    upsertDoc(index, undefined, { id: 'T100', text: 'Zipper broke on my rain jacket' });
    upsertDoc(index, undefined, { id: 'T150', text: 'Refund for a late parcel' });
    const hits = top3(index, 'zipper jacket');
    expect(ids(hits)).toEqual(['T100', 'T200']);
    expect(hits[0]?.score).toBe(hits[1]?.score);
  });
});

describe('index updates', () => {
  it('after 30 seeded remove-then-add upserts, every top-3 equals an oracle on the current corpus', () => {
    const index = indexOf(devDocs);
    const docs = [...applySeededUpserts(index).values()];
    expect(index.documentCount).toBe(128);
    expect(oracleMismatches(index, docs)).toEqual([]);
    // The upserts moved rankings, so the parity above is not vacuous.
    const after = new OracleBm25(docs);
    const moved = docs.filter(
      (doc) => !sameIds(ids(after.search(doc.text, doc.id)), ids(recordedNeighbors.get(doc.id))),
    );
    expect(moved.length).toBeGreaterThan(0);
  });

  it('after the upserts, removeDoc on 10 tickets drops them from every result and the oracle agrees', () => {
    const index = indexOf(devDocs);
    const current = applySeededUpserts(index);
    const draw = seededRandom(1116);
    const removed = new Set<string>();
    while (removed.size < 10) removed.add(at(devDocs, draw(devDocs.length)).id);
    for (const id of removed) {
      const doc = current.get(id);
      if (doc === undefined) throw new Error(`no current document for ${id}`);
      removeDoc(index, doc);
    }
    const remaining = [...current.values()].filter((doc) => !removed.has(doc.id));

    // Parity runs the first searches after the removals: a search purges postings that a discard
    // left behind, so any later check would miss the document-frequency skew they cause.
    expect(oracleMismatches(index, remaining)).toEqual([]);
    expect(index.documentCount).toBe(118);
    expect([...removed].filter((id) => index.has(id))).toEqual([]);
    const leaked = [...current.values()].flatMap((doc) =>
      ids(top3(index, doc.text)).filter((id) => removed.has(id)),
    );
    expect(leaked).toEqual([]);
  });
});

// Parity items 2 and 3 on the released evaluation stream, indexed by its cleaned text: the text the
// router indexes and queries (D-25).
const released: Ticket[] = JSON.parse(
  readFileSync(
    new URL('../../../apps/web/public/datasets/ratchet-tickets-300.json', import.meta.url),
    'utf8',
  ),
).tickets;
const streamDocs: IndexedDoc[] = released.map((t) => ({
  id: t.id,
  text: cleanTicket(ticketText(t.subject, t.body)),
}));

describe('parity on the released ratchet-tickets-300', () => {
  it('reads 300 cleaned tickets, R001 to R300 in stream order', () => {
    expect(streamDocs.map((doc) => doc.id)).toEqual(
      Array.from({ length: 300 }, (_, i) => `R${String(i + 1).padStart(3, '0')}`),
    );
  });

  // Each case below makes 300 searches over tickets of up to 27,060 cleaned characters, a few
  // seconds in Node, so they get room beyond Vitest's 5 s default.
  const HEAVY = 60_000;

  it(
    'leave-one-out: every ticket top-3 equals the oracle positive-score top-3, scores within 1e-9 relative',
    () => {
      const index = indexOf(streamDocs);
      const oracle = new OracleBm25(streamDocs);
      const mismatches: { id: string; got: string[]; want: string[] }[] = [];
      let worst = 0;
      for (const doc of streamDocs) {
        const got = top3(index, doc.text, doc.id);
        const want = oracle.search(doc.text, doc.id);
        if (!sameIds(ids(got), ids(want))) {
          mismatches.push({ id: doc.id, got: ids(got), want: ids(want) });
        }
        for (const hit of want) {
          const score = got.find((g) => g.id === hit.id)?.score ?? Number.POSITIVE_INFINITY;
          worst = Math.max(worst, Math.abs(score - hit.score) / hit.score);
        }
      }
      expect(mismatches).toEqual([]);
      expect(worst).toBeLessThan(1e-9);
    },
    HEAVY,
  );

  it(
    'stream growth: ticket i against tickets 0 to i-1, added by upsertDoc, equals the oracle on those tickets',
    () => {
      const index = createIndex();
      upsertDoc(index, undefined, at(streamDocs, 0));
      const mismatches: { id: string; got: string[]; want: string[] }[] = [];
      for (let i = 1; i < streamDocs.length; i++) {
        const doc = at(streamDocs, i);
        const got = ids(top3(index, doc.text));
        const want = ids(new OracleBm25(streamDocs.slice(0, i)).search(doc.text));
        if (!sameIds(got, want)) mismatches.push({ id: doc.id, got, want });
        upsertDoc(index, undefined, doc);
      }
      expect(index.documentCount).toBe(300);
      expect(mismatches).toEqual([]);
    },
    HEAVY,
  );
});
