// RED stub (plan 03-06 Task 3): the contract only. The capture lands with GREEN.
import type { TicketEvent } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import type { ReviewItem } from '../workspace/review-items.ts';

export async function captureReviewItem(
  _db: IDBPDatabase<RatchetDB>,
  _event: TicketEvent,
): Promise<ReviewItem | null> {
  return null;
}

export async function loadReviewItems(_db: IDBPDatabase<RatchetDB>): Promise<ReviewItem[]> {
  return [];
}

export async function dismissReviewItem(
  _db: IDBPDatabase<RatchetDB>,
  _key: string,
): Promise<void> {}
