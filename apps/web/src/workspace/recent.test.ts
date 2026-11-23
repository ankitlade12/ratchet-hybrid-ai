import { describe, expect, test } from 'vitest';
import { RECENT_LIMIT, recentRow, recentRows } from './recent.ts';
import {
  answered,
  cloudAnswered,
  deviceRun,
  gate,
  NANO,
  offlineWaiting,
  PRACTICING,
  received,
  retrieved,
  routed,
  trustAt,
  viewOf,
} from './test-views.ts';
import type { WorkspaceView } from './view-model.ts';

// Recent (UI-SPEC W16): each earlier ticket as two short lines and its time.
const kept = (view: WorkspaceView) => ({ view, purged: false });

function withId(view: WorkspaceView, id: string, createdAt: number): WorkspaceView {
  return { ...view, ticketId: id, createdAt };
}

// A device answer shown with this urgency display state.
function deviceAnswered(
  urgency: 'low' | 'medium' | 'high',
  state: 'as_answered' | 'high_unverified',
) {
  return viewOf([
    trustAt(PRACTICING),
    received(),
    retrieved(),
    gate(1),
    routed('local'),
    ...deviceRun({ ...NANO, urgency }),
    gate(3),
    answered('on_device', false, 'local', { ...NANO, urgency }, state),
  ]);
}

describe('a Recent row (W16)', () => {
  test('line 1 is the category, the urgency as the card shows it, and the review state', () => {
    expect(recentRow(kept(cloudAnswered()))).toMatchObject({
      id: 't-1',
      title: 'Damaged item',
      urgency: 'Medium',
      urgencyHigh: false,
      state: 'Not reviewed',
    });
    const confirmed = viewOf([
      trustAt(PRACTICING),
      received(),
      routed('cloud', ['trust_low']),
      answered('in_cloud', true, 'cloud'),
      { type: 'finalized', reason: 'confirmed', label: NANO },
    ]);
    expect(recentRow(kept(confirmed)).state).toBe('Confirmed');
    const corrected = viewOf([
      received(),
      routed('cloud', ['trust_low']),
      answered('in_cloud', true, 'cloud'),
      { type: 'finalized', reason: 'corrected', label: { ...NANO, category: 'wrong_item' } },
    ]);
    expect(recentRow(kept(corrected))).toMatchObject({ title: 'Wrong item', state: 'Corrected' });
  });

  test('an urgency that sorts as high is flagged, whether answered high or high unverified', () => {
    expect(recentRow(kept(deviceAnswered('high', 'as_answered')))).toMatchObject({
      urgency: 'High',
      urgencyHigh: true,
    });
    expect(recentRow(kept(deviceAnswered('medium', 'high_unverified')))).toMatchObject({
      urgency: 'High, unverified',
      urgencyHigh: true,
    });
    expect(recentRow(kept(deviceAnswered('low', 'as_answered')))).toMatchObject({
      urgency: 'Low',
      urgencyHigh: false,
    });
  });

  test('with no answer it reads Waiting for connection while a cloud triage waits, else Not answered', () => {
    expect(recentRow(kept(offlineWaiting()))).toMatchObject({
      title: 'Waiting for connection',
      urgency: null,
      urgencyHigh: false,
      state: 'Not reviewed',
    });
    const stopped = viewOf([trustAt(PRACTICING), received(), routed('cloud', ['trust_low'])]);
    expect(recentRow(kept(stopped))).toMatchObject({ title: 'Not answered', urgency: null });
  });

  test('line 2 is the subject, the ticket’s first line, while the text is kept', () => {
    expect(recentRow(kept(cloudAnswered()))).toMatchObject({
      line2: 'Kettle arrived cracked',
      removed: false,
    });
    const padded = viewOf([received()], { text: '\n  Order late  \nWhere is it?' });
    expect(recentRow(kept(padded)).line2).toBe('Order late');
  });

  test('after review removed the text, line 2 is the ticket’s identifier, or says the text is gone', () => {
    const removed = { ...cloudAnswered(), text: '' };
    expect(recentRow({ view: removed, purged: true })).toMatchObject({
      line2: 'NW-20417',
      removed: true,
    });
    const anonymous = viewOf(
      [
        received(),
        routed('cloud', ['trust_low']),
        answered('in_cloud', true, 'cloud', {
          ...NANO,
          order_id: '',
          product: '',
          customer_name: '',
        }),
      ],
      { text: '' },
    );
    expect(recentRow({ view: anonymous, purged: true })).toMatchObject({
      line2: 'Text removed after review',
      removed: true,
    });
  });

  test('its time is when the ticket arrived', () => {
    expect(recentRow(kept(withId(cloudAnswered(), 'a', 42_000))).at).toBe(42_000);
  });
});

describe('the Recent list (W16)', () => {
  test(`newest first, at most ${RECENT_LIMIT}, without this surface’s current ticket`, () => {
    const tickets = Array.from({ length: 12 }, (_, i) =>
      kept(withId(cloudAnswered(), `t${i + 1}`, 1_000 * (i + 1))),
    );
    const shuffled = [5, 0, 11, 3, 8, 1, 10, 6, 2, 9, 4, 7].map((i) => tickets[i] ?? tickets[0]);
    const rows = recentRows(shuffled as typeof tickets, 't12');
    expect(rows.map((row) => row.id)).toEqual([
      't11',
      't10',
      't9',
      't8',
      't7',
      't6',
      't5',
      't4',
      't3',
      't2',
    ]);
    expect(recentRows(shuffled as typeof tickets, null)).toHaveLength(RECENT_LIMIT);
    expect(recentRows([], null)).toEqual([]);
  });
});
