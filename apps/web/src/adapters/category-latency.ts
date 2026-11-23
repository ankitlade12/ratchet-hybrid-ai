// The live time to category (the user's decision of 2026-11-22: Phase 3 measures on-device time to
// category in the shipped app, and the README reports it). Every device.done this page saves with a
// category time adds it to meta latency:category: the last 50 times in milliseconds, oldest first,
// numbers only (no ticket text and no ids), so the text purge never touches it. Settings shows
// their median next to the last warm-up.
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

export const CATEGORY_LATENCY_KEY = 'latency:category';
export const CATEGORY_LATENCY_KEEP = 50;

// What Settings shows: the median of the kept times, and how many there are.
export type CategoryTime = { medianMs: number; n: number };

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// The stored ring, read tolerantly: only finite, non-negative numbers, and only the newest 50.
export function latencyRing(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isTime).slice(-CATEGORY_LATENCY_KEEP);
}

// The ring with one more time at its end; past 50, the oldest goes.
export function appendLatency(ring: readonly number[], ms: number): number[] {
  return [...ring, ms].slice(-CATEGORY_LATENCY_KEEP);
}

// The middle time, or the mean of the two middle ones for an even count; null when there is none.
export function median(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  const upper = sorted[middle];
  if (upper === undefined) return null;
  if (sorted.length % 2 === 1) return upper;
  return ((sorted[middle - 1] ?? upper) + upper) / 2;
}

export function categoryTime(ring: readonly number[]): CategoryTime | null {
  const medianMs = median(ring);
  return medianMs === null ? null : { medianMs, n: ring.length };
}

// Adds one time. The read and the write share one readwrite transaction, so two pages saving at
// once both land.
export async function recordCategoryLatency(
  db: IDBPDatabase<RatchetDB>,
  ms: number,
): Promise<void> {
  if (!isTime(ms)) return;
  const tx = db.transaction('meta', 'readwrite');
  // Observe aborts at once, as every other store does: a failed request rejects this call, and the
  // transaction's own rejection then has a listener (code review IN-09).
  void tx.done.catch(() => {});
  const previous = await tx.store.get(CATEGORY_LATENCY_KEY);
  await tx.store.put({
    key: CATEGORY_LATENCY_KEY,
    value: appendLatency(latencyRing(previous?.value), ms),
  });
  await tx.done;
}

export async function readCategoryTime(db: IDBPDatabase<RatchetDB>): Promise<CategoryTime | null> {
  const record = await db.get('meta', CATEGORY_LATENCY_KEY);
  return categoryTime(latencyRing(record?.value));
}
