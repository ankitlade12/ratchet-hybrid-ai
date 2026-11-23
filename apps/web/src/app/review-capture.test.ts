import type { TicketEvent, TicketEventBody, TriageAnswer } from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTicketStore } from '../adapters/ticket-store.ts';
import { type ReviewItem, reviewKey } from '../workspace/review-items.ts';
import { captureReviewItem, dismissReviewItem, loadReviewItems } from './review-capture.ts';

// Changed after review persisted (WORK-09, D-24; plan 03-06): each item is built from the event's
// own ticket row, in one transaction over tickets and meta, never from what is on screen.
const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

async function database(name = `review-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}

const A_TEXT =
  'Two charges for one stove\nHello, my card was charged twice for order NWO-30417 ($89.00). Please refund one charge.';
const A_ANSWER: TriageAnswer = {
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-30417',
  product: '',
  customer_name: '',
  amount: '$89.00',
};
const B_TEXT = 'Tent pole arrived broken\nThe tent came with a cracked pole. Order NWO-11111.';
const B_ANSWER: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'low',
  sentiment: 'negative',
  order_id: 'NWO-11111',
  product: 'tent',
  customer_name: '',
  amount: '',
};

// One event as the router emits it; the store numbers it.
function event(ticketId: string, at: number, body: TicketEventBody): TicketEvent {
  return { ...body, v: 1, ticketId, seq: 0, at } as TicketEvent;
}

// A ticket triaged offline up to its answer and its queued urgency check, as the log holds it.
async function answered(
  db: IDBPDatabase<RatchetDB>,
  id: string,
  text: string,
  answer: TriageAnswer,
) {
  const store = createIdbTicketStore(db, { now: () => 0 });
  await store.createTicket({ id, text, source: { kind: 'paste' }, createdAt: 10 });
  const log: TicketEventBody[] = [
    { type: 'received', localOnly: false, online: false, chars: text.length },
    { type: 'routed', route: 'local', reasons: ['offline'] },
    {
      type: 'answer',
      source: 'on_device',
      verified: false,
      route: 'local',
      answer,
      urgencyState: 'high_unverified',
    },
    { type: 'check.queued', kind: 'cue' },
  ];
  for (const [i, body] of log.entries()) await store.appendEvent(id, event(id, 20 + i, body));
  return store;
}

// Appends the result as the runtime does, and returns it as stored: numbered by the row.
async function result(db: IDBPDatabase<RatchetDB>, id: string, at: number, body: TicketEventBody) {
  return createIdbTicketStore(db, { now: () => 0 }).appendEvent(id, event(id, at, body));
}

const RAISE: TicketEventBody = {
  type: 'check.done',
  kind: 'cue',
  result: 'changed',
  answer: null,
  urgency: 'high',
};

// Seeds the row's stored copies, as plan 03-13 will persist them.
async function copied(db: IDBPDatabase<RatchetDB>, id: string, at: number) {
  const row = await db.get('tickets', id);
  if (row === undefined) throw new Error(`no row ${id}`);
  await db.put('tickets', { ...row, copies: [{ at, counted: true }] });
}

async function stored(db: IDBPDatabase<RatchetDB>): Promise<ReviewItem[]> {
  const rows = await db.getAll('meta');
  return rows.filter((row) => row.key.startsWith('review:')).map((row) => row.value as ReviewItem);
}

describe('captureReviewItem (WORK-09, D-24)', () => {
  test('a cue check that came back high writes one urgency raise under its review key', async () => {
    const db = await database();
    await answered(db, 'A', A_TEXT, A_ANSWER);
    const done = await result(db, 'A', 100, RAISE);
    const item = await captureReviewItem(db, done);
    expect(item).toMatchObject({
      ticketId: 'A',
      seq: done.seq,
      kind: 'urgency_raise',
      at: 100,
      oldValues: { urgency: 'medium' },
      newValues: { urgency: 'high' },
      cue: 'charged twice',
      identifier: 'Billing charge · NWO-30417',
      copied: false,
      dismissed: false,
    });
    expect(await db.get('meta', reviewKey(done))).toEqual({ key: reviewKey(done), value: item });
  });

  test('the same event captured twice leaves one item; a double-check difference adds a second; a same result writes nothing', async () => {
    const db = await database();
    await answered(db, 'A', A_TEXT, A_ANSWER);
    const raise = await result(db, 'A', 100, RAISE);
    await captureReviewItem(db, raise);
    await captureReviewItem(db, raise);
    expect(await stored(db)).toHaveLength(1);
    const differs = await result(db, 'A', 200, {
      type: 'check.done',
      kind: 'shadow',
      result: 'changed',
      answer: { ...A_ANSWER, category: 'refund_request' },
      urgency: null,
    });
    expect(await captureReviewItem(db, differs)).toMatchObject({
      kind: 'difference',
      oldValues: { category: 'billing_charge' },
      newValues: { category: 'refund_request' },
    });
    const same = await result(db, 'A', 300, { ...RAISE, result: 'same', urgency: 'medium' });
    expect(await captureReviewItem(db, same)).toBeNull();
    expect((await stored(db)).map((item) => item.kind).sort()).toEqual([
      'difference',
      'urgency_raise',
    ]);
  });

  test('the item describes the event’s own ticket, not the one on screen, and copied comes from its stored copies', async () => {
    const db = await database();
    await answered(db, 'A', A_TEXT, A_ANSWER);
    await copied(db, 'A', 60);
    const b = await answered(db, 'B', B_TEXT, B_ANSWER);
    // The agent moved on: B is this surface's current ticket.
    await b.setCurrent('tab', 'B');
    const done = await result(db, 'A', 100, RAISE);
    const item = await captureReviewItem(db, done);
    expect(item).toMatchObject({
      ticketId: 'A',
      identifier: 'Billing charge · NWO-30417',
      oldValues: { urgency: 'medium' },
      cue: 'charged twice',
      copied: true,
    });
    const text = JSON.stringify(item);
    for (const fromB of ['NWO-11111', 'Damaged', 'tent', 'Low']) expect(text).not.toContain(fromB);

    // The same ticket with no stored copy: nothing says a reply went out.
    const other = await database();
    await answered(other, 'A', A_TEXT, A_ANSWER);
    expect(await captureReviewItem(other, await result(other, 'A', 100, RAISE))).toMatchObject({
      copied: false,
    });
  });

  test('a copy made after the result does not count as copied before it', async () => {
    const db = await database();
    await answered(db, 'A', A_TEXT, A_ANSWER);
    await copied(db, 'A', 150);
    expect(await captureReviewItem(db, await result(db, 'A', 100, RAISE))).toMatchObject({
      copied: false,
    });
  });

  test('an event whose ticket row is gone writes nothing', async () => {
    const db = await database();
    expect(await captureReviewItem(db, event('gone', 100, RAISE))).toBeNull();
    expect(await stored(db)).toEqual([]);
  });
});

describe('loading and dismissing (W15, E11)', () => {
  async function three(db: IDBPDatabase<RatchetDB>) {
    await answered(db, 'A', A_TEXT, A_ANSWER);
    await answered(db, 'B', B_TEXT, B_ANSWER);
    const raiseA = await captureReviewItem(db, await result(db, 'A', 100, RAISE));
    const differsA = await captureReviewItem(
      db,
      await result(db, 'A', 200, {
        type: 'check.done',
        kind: 'shadow',
        result: 'changed',
        answer: { ...A_ANSWER, amount: '$178.00' },
        urgency: null,
      }),
    );
    const raiseB = await captureReviewItem(db, await result(db, 'B', 300, RAISE));
    expect([raiseA, differsA, raiseB]).not.toContain(null);
    return {
      raiseA: raiseA as ReviewItem,
      differsA: differsA as ReviewItem,
      raiseB: raiseB as ReviewItem,
    };
  }

  test('loadReviewItems returns the undismissed items, urgency raises first, newest first', async () => {
    const db = await database();
    const { raiseA, differsA, raiseB } = await three(db);
    expect(await loadReviewItems(db)).toEqual([raiseB, raiseA, differsA]);
  });

  test('a dismissal persists: a later load, on another connection, omits the item, and capturing its event again keeps it dismissed', async () => {
    const db = await database();
    const { raiseA, differsA, raiseB } = await three(db);
    await dismissReviewItem(db, reviewKey(raiseA));
    expect(await loadReviewItems(db)).toEqual([raiseB, differsA]);
    const reopened = await database(db.name);
    expect(await loadReviewItems(reopened)).toEqual([raiseB, differsA]);
    const row = await reopened.get('tickets', 'A');
    const event = (row?.events as TicketEvent[] | undefined)?.find(
      (stored) => stored.seq === raiseA.seq,
    );
    if (event === undefined) throw new Error('expected the stored raise');
    await captureReviewItem(reopened, event);
    expect(await loadReviewItems(reopened)).toEqual([raiseB, differsA]);
  });

  test('a dismissal that cannot be written rejects, and the item stays', async () => {
    const db = await database();
    const { raiseA } = await three(db);
    db.close();
    await expect(dismissReviewItem(db, reviewKey(raiseA))).rejects.toThrow();
    const reopened = await database(db.name);
    expect((await loadReviewItems(reopened)).map(reviewKey)).toContain(reviewKey(raiseA));
  });
});
