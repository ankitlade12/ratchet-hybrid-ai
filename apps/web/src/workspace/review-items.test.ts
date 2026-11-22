// Changed after review (WORK-09, D-24; UI-SPEC W15, §15.4): one item per check.done that came back
// changed, keyed by its ticket and seq, self-contained so it outlives the ticket's text, and
// ordered urgency raises first, newest first.
import type { TicketEvent, TicketEventBody, TriageAnswer } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import {
  arrivalMessage,
  orderReviewItems,
  type ReviewItem,
  reviewItemFromEvent,
  reviewKey,
  reviewLines,
} from './review-items.ts';
import { initView, reduce, type WorkspaceView } from './view-model.ts';

const NANO: TriageAnswer = {
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-31877',
  product: 'Trail boots',
  customer_name: 'Ada Park',
  amount: '$42.00',
};
const TEXT =
  'Refund one of two payments\nHi, I was charged twice for order NW-31877 ($42.00). Ada Park';

// The ticket's view when the check comes back, and the check.done event itself.
function shown(answer: TriageAnswer = NANO, id = 't-1', text = TEXT): WorkspaceView {
  let seq = 0;
  let view = initView({ id, text, source: { kind: 'paste' }, localOnly: false, createdAt: 100 });
  for (const body of [
    { type: 'received', localOnly: false, online: true, chars: text.length },
    { type: 'routed', route: 'local', reasons: [] },
    {
      type: 'answer',
      source: 'on_device',
      verified: true,
      route: 'local',
      answer,
      urgencyState: 'high_check_pending',
    },
  ] satisfies TicketEventBody[]) {
    view = reduce(view, { ...body, v: 1, ticketId: id, seq: seq++, at: 200 } as TicketEvent);
  }
  return view;
}

function checkDone(
  body: Extract<TicketEventBody, { type: 'check.done' }>,
  seq = 7,
  at = 9_000,
  ticketId = 't-1',
): TicketEvent {
  return { ...body, v: 1, ticketId, seq, at };
}

const RAISE_BODY = {
  type: 'check.done',
  kind: 'cue',
  result: 'changed',
  answer: null,
  urgency: 'high',
} as const;
const RAISE = checkDone(RAISE_BODY);

describe('an item from a check that came back changed', () => {
  test('a cue check that says high is an urgency raise from the old urgency to High', () => {
    expect(reviewItemFromEvent(RAISE, shown(), false)).toEqual({
      ticketId: 't-1',
      seq: 7,
      kind: 'urgency_raise',
      at: 9_000,
      oldValues: { urgency: 'medium' },
      newValues: { urgency: 'high' },
      cue: 'charged twice',
      identifier: 'Billing charge · NW-31877',
      copied: false,
      dismissed: false,
    });
  });

  test('a cloud double-check that differs lists only the changed parts', () => {
    const cloud: TriageAnswer = {
      ...NANO,
      category: 'refund_request',
      order_id: '',
      amount: '$42.00 ',
    };
    const item = reviewItemFromEvent(
      checkDone({
        type: 'check.done',
        kind: 'shadow',
        result: 'changed',
        answer: cloud,
        urgency: null,
      }),
      shown(),
      true,
    );
    expect(item).toMatchObject({
      kind: 'difference',
      oldValues: { category: 'billing_charge', order_id: 'NW-31877' },
      newValues: { category: 'refund_request', order_id: '' },
      cue: null,
      copied: true,
    });
    expect(item === null ? [] : reviewLines(item)).toEqual({
      lines: [
        { part: 'Category', shown: 'Billing charge', cloud: 'Refund request' },
        { part: 'Order ID', shown: 'NW-31877', cloud: '(empty)' },
      ],
      more: 0,
    });
  });

  test('a check that came back the same gives no item', () => {
    const same = checkDone({
      type: 'check.done',
      kind: 'shadow',
      result: 'same',
      answer: NANO,
      urgency: null,
    });
    expect(reviewItemFromEvent(same, shown(), false)).toBeNull();
    const kept = checkDone({
      type: 'check.done',
      kind: 'cue',
      result: 'same',
      answer: null,
      urgency: 'medium',
    });
    expect(reviewItemFromEvent(kept, shown(), false)).toBeNull();
  });

  test('a cue raise and a double-check difference on one ticket are two items, two keys', () => {
    const difference = checkDone(
      {
        type: 'check.done',
        kind: 'shadow',
        result: 'changed',
        answer: { ...NANO, urgency: 'low' },
        urgency: null,
      },
      9,
    );
    const items = [RAISE, difference].map((event) => reviewItemFromEvent(event, shown(), false));
    expect(items.map((item) => item?.kind)).toEqual(['urgency_raise', 'difference']);
    expect([RAISE, difference].map(reviewKey)).toEqual(['review:t-1:7', 'review:t-1:9']);
  });

  test('one check.done event maps to exactly one key, however often it is seen', () => {
    expect(reviewKey(RAISE)).toBe('review:t-1:7');
    expect(reviewKey({ ...RAISE })).toBe(reviewKey(RAISE));
  });

  test('an event for another ticket, or a ticket with no answer shown, gives no item', () => {
    expect(reviewItemFromEvent(checkDone(RAISE_BODY, 7, 9_000, 't-2'), shown(), false)).toBeNull();
    const streaming = initView({
      id: 't-1',
      text: TEXT,
      source: { kind: 'paste' },
      localOnly: false,
      createdAt: 1,
    });
    expect(reviewItemFromEvent(RAISE, streaming, false)).toBeNull();
  });
});

describe('the identifier', () => {
  test('is the category and the first of order ID, customer and product, else “{Category} ticket”', () => {
    const id = (answer: TriageAnswer) =>
      reviewItemFromEvent(RAISE, shown(answer), false)?.identifier;
    expect(id(NANO)).toBe('Billing charge · NW-31877');
    expect(id({ ...NANO, order_id: '' })).toBe('Billing charge · Ada Park');
    expect(id({ ...NANO, order_id: '', customer_name: '' })).toBe('Billing charge · Trail boots');
    expect(id({ ...NANO, order_id: '', customer_name: '', product: '' })).toBe(
      'Billing charge ticket',
    );
  });
});

describe('a difference’s lines', () => {
  test('show at most three parts, in W15 order, then “+{n} more”', () => {
    const cloud: TriageAnswer = {
      category: 'refund_request',
      urgency: 'high',
      sentiment: 'neutral',
      order_id: 'NW-31878',
      product: 'Hiking boots',
      customer_name: 'Ada Parks',
      amount: '$42.00',
    };
    const item = reviewItemFromEvent(
      checkDone({
        type: 'check.done',
        kind: 'shadow',
        result: 'changed',
        answer: cloud,
        urgency: null,
      }),
      shown(),
      false,
    );
    expect(item === null ? null : reviewLines(item)).toEqual({
      lines: [
        { part: 'Category', shown: 'Billing charge', cloud: 'Refund request' },
        { part: 'Urgency', shown: 'Medium', cloud: 'High' },
        { part: 'Order ID', shown: 'NW-31877', cloud: 'NW-31878' },
      ],
      more: 2,
    });
  });
});

describe('the order', () => {
  const item = (
    kind: ReviewItem['kind'],
    at: number,
    ticketId: string,
    seq: number,
  ): ReviewItem => ({
    ticketId,
    seq,
    kind,
    at,
    oldValues: {},
    newValues: {},
    cue: null,
    identifier: `${ticketId}:${seq}`,
    copied: false,
    dismissed: false,
  });

  test('urgency raises first, newest first; then differences, newest first', () => {
    const items = [
      item('difference', 300, 't-a', 1),
      item('urgency_raise', 100, 't-b', 1),
      item('difference', 500, 't-c', 1),
      item('urgency_raise', 400, 't-d', 1),
    ];
    expect(orderReviewItems(items).map((entry) => entry.identifier)).toEqual([
      't-d:1',
      't-b:1',
      't-c:1',
      't-a:1',
    ]);
  });

  test('items with the same time keep log order: by ticket, then seq', () => {
    const items = [
      item('difference', 300, 't-b', 4),
      item('difference', 300, 't-a', 9),
      item('difference', 300, 't-b', 2),
    ];
    expect(orderReviewItems(items).map((entry) => entry.identifier)).toEqual([
      't-a:9',
      't-b:2',
      't-b:4',
    ]);
  });

  test('ordering copies the list and leaves the input as it was', () => {
    const items = [item('difference', 1, 't-a', 1), item('urgency_raise', 2, 't-b', 1)];
    const before = [...items];
    orderReviewItems(items);
    expect(items).toEqual(before);
  });
});

test('the arrival announcements (W15, §15.4)', () => {
  const raise = reviewItemFromEvent(RAISE, shown(), false);
  expect(raise === null ? '' : arrivalMessage(raise)).toBe(
    'Urgency raised after a check: Billing charge · NW-31877, Medium to High.',
  );
  const difference = reviewItemFromEvent(
    checkDone({
      type: 'check.done',
      kind: 'shadow',
      result: 'changed',
      answer: { ...NANO, urgency: 'low' },
      urgency: null,
    }),
    shown(),
    false,
  );
  expect(difference === null ? '' : arrivalMessage(difference)).toBe(
    'A cloud double-check differs on a ticket you saw.',
  );
});
