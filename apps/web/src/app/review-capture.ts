// Changed after review, persisted (WORK-09, D-24; UI-SPEC W15): each check.done that came back
// changed becomes plan 03-03's ReviewItem in meta under its reviewKey, built from the event's own
// ticket row and never from the view on screen, so the identifier, the old values, the trigger
// phrase and the copied flag describe that ticket even when another ticket is current or another
// page ran the check. The item is self-contained, so it outlives the ticket's text (plan 03-10's
// purge). Every transaction here awaits only IndexedDB requests.
import type { TicketEvent } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import type { TicketRow } from '../adapters/ticket-store.ts';
import {
  orderReviewItems,
  type ReviewItem,
  reviewItemFromEvent,
  reviewKey,
} from '../workspace/review-items.ts';
import { initView, reduce } from '../workspace/view-model.ts';

// reviewKey's prefix: every item lives under review:<ticketId>:<seq>.
const REVIEW_PREFIX = 'review:';
const REVIEW_RANGE = (): IDBKeyRange => IDBKeyRange.bound(REVIEW_PREFIX, `${REVIEW_PREFIX}￿`);

// The row as plan 03-13 extends it: the Copies made on the ticket, kept with it.
type RowWithCopies = TicketRow & { copies?: ReadonlyArray<{ at: number; counted: boolean }> };

function isItem(value: unknown): value is ReviewItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<ReviewItem>;
  return (
    typeof item.ticketId === 'string' &&
    typeof item.seq === 'number' &&
    (item.kind === 'urgency_raise' || item.kind === 'difference')
  );
}

// Stores the item for a stored check.done event (its ticketId and the seq the row gave it), or
// returns null for a result of same, an event that is no check result, or a ticket with no row.
// A second capture of the same event rewrites the same key, keeping a dismissal.
export async function captureReviewItem(
  db: IDBPDatabase<RatchetDB>,
  event: TicketEvent,
): Promise<ReviewItem | null> {
  if (event.type !== 'check.done' || event.result !== 'changed') return null;
  const tx = db.transaction(['tickets', 'meta'], 'readwrite');
  void tx.done.catch(() => {});
  const row = (await tx.objectStore('tickets').get(event.ticketId)) as RowWithCopies | undefined;
  if (row === undefined) {
    await tx.done;
    return null;
  }
  // The ticket's own view up to the result, from its text, source and time and then its log
  // before the event: what its agent saw when the check came back.
  let view = initView({
    id: row.id,
    text: row.text,
    source: row.source,
    localOnly: row.routing?.input.localOnly ?? false,
    createdAt: row.createdAt,
  });
  for (const stored of row.events) if (stored.seq < event.seq) view = reduce(view, stored);
  // A Copy before the result means the reply may already carry the old answer.
  const copied = (row.copies ?? []).some((copy) => copy.at <= event.at);
  const built = reviewItemFromEvent(event, view, copied);
  if (built === null) {
    await tx.done;
    return null;
  }
  const meta = tx.objectStore('meta');
  const key = reviewKey(event);
  const previous = (await meta.get(key))?.value;
  const item: ReviewItem = { ...built, dismissed: isItem(previous) && previous.dismissed };
  await meta.put({ key, value: item });
  await tx.done;
  return item;
}

// The items not dismissed, urgency raises first, newest first (W15).
export async function loadReviewItems(db: IDBPDatabase<RatchetDB>): Promise<ReviewItem[]> {
  const rows = await db.getAll('meta', REVIEW_RANGE());
  return orderReviewItems(
    rows
      .map((row) => row.value)
      .filter((value): value is ReviewItem => isItem(value) && !value.dismissed),
  );
}

// Persists the dismissal (W15); rejects when it can't be written, so the item stays (E11).
export async function dismissReviewItem(db: IDBPDatabase<RatchetDB>, key: string): Promise<void> {
  const tx = db.transaction('meta', 'readwrite');
  void tx.done.catch(() => {});
  const value = (await tx.store.get(key))?.value;
  if (isItem(value) && !value.dismissed)
    await tx.store.put({ key, value: { ...value, dismissed: true } });
  await tx.done;
}
