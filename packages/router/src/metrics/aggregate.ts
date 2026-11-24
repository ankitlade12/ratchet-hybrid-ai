// Dashboard sums over hour documents (D-36): pure, so the dashboard, the Phase 5 lab and the tests
// add counts the same way. Plan 04-05 adds the range aggregation and the series.
import { type CounterKey, HOUR_DETAIL_KEYS, HOURS_KEYS } from './schema.ts';

export type CounterTotals = Record<CounterKey, number>;

const ALL_KEYS: readonly CounterKey[] = [...HOURS_KEYS, ...HOUR_DETAIL_KEYS];

// Every counter key summed over the documents, in schema order: `hours` and `hourDetail` documents
// may be mixed, since their keys don't overlap. A key a document lacks, or holds as anything but a
// non-negative integer, adds 0, so a malformed document can only under-count.
export function sumCounters(docs: Iterable<Readonly<Record<string, unknown>>>): CounterTotals {
  const totals = Object.fromEntries(ALL_KEYS.map((key) => [key, 0])) as CounterTotals;
  for (const doc of docs) {
    for (const key of ALL_KEYS) {
      const value = doc[key];
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
        totals[key] += value;
      }
    }
  }
  return totals;
}
