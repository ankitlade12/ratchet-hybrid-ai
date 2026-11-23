// Changed after review's list (UI-SPEC W15): a dismissal that couldn't be written says so on the
// item it was taken on, with "Try again", never above the list (E11; WINDOWS entry 19).
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { ChangedList, DISMISS_FAILED } from './changed-list.tsx';
import { type ReviewItem, reviewKey } from './review-items.ts';

function item(kind: ReviewItem['kind'], ticketId: string, at: number): ReviewItem {
  return {
    ticketId,
    seq: 4,
    kind,
    at,
    oldValues: kind === 'urgency_raise' ? { urgency: 'medium' } : { amount: '$89.00' },
    newValues: kind === 'urgency_raise' ? { urgency: 'high' } : { amount: '$178.00' },
    cue: kind === 'urgency_raise' ? 'charged twice' : null,
    identifier: `Billing charge · ${ticketId}`,
    copied: false,
    dismissed: false,
  };
}

const RAISE = item('urgency_raise', 't-raise', 200);
const DIFFERENCE = item('difference', 't-diff', 100);

function list(dismissFailed: string | null, interactive = true): string {
  return renderToString(
    h(ChangedList, {
      items: [RAISE, DIFFERENCE],
      layout: 'panel',
      now: 1_000,
      interactive,
      dismissFailed,
      onOpen: () => {},
      onDismiss: () => {},
    }),
  );
}

// Each item's own markup, in the list's order (the raise first): the list cut at each item's start.
function items(html: string): string[] {
  return html.split('<li class="changed-item ').slice(1);
}

describe('a dismissal that couldn’t be written (E11)', () => {
  test('the note and its Try again sit on that item, after its actions', () => {
    const [raise, difference] = items(list(reviewKey(DIFFERENCE)));
    expect(raise).not.toContain(DISMISS_FAILED);
    expect(difference).toContain(DISMISS_FAILED);
    expect(difference).toMatch(
      /Dismiss change[\s\S]*Ratchet couldn’t dismiss this item[\s\S]*Try again/,
    );
    expect(difference).toContain('role="status"');
  });

  test('nothing above the list, and no note once nothing failed', () => {
    const html = list(reviewKey(RAISE));
    expect(html.indexOf(DISMISS_FAILED)).toBeGreaterThan(html.indexOf('<ul class="changed-items"'));
    expect(list(null)).not.toContain(DISMISS_FAILED);
  });

  test('a fixture list never shows it', () => {
    expect(list(reviewKey(RAISE), false)).not.toContain(DISMISS_FAILED);
  });
});
