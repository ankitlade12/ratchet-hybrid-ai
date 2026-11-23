// Recent (UI-SPEC W16, D-02, WORK-11): the last tickets on this device, across surfaces, each as two
// short lines and its time. Built from the same views the record card shows, so a row never tells a
// different story than its ticket: line 1 is the category (or why there is none), the urgency as the
// card shows it, flagged when it sorts as high, and the review state; line 2 is the subject while
// the text is kept, else the ticket's identifier, else a note that the text is gone. Pure.
import { CATEGORY_LABELS, labelFor } from './labels.ts';
import { urgencyChip } from './record-text.ts';
import type { WorkspaceView } from './view-model.ts';

export const RECENT_LIMIT = 10;

export type RecentRow = {
  id: string;
  // The category, "Waiting for connection" or "Not answered".
  title: string;
  // The urgency as the card shows it, or null with no answer.
  urgency: string | null;
  // Pending, unverified and high all sort as high and read in critical ink.
  urgencyHigh: boolean;
  // "Not reviewed", "Confirmed", "Corrected" or "Copied".
  state: string;
  line2: string;
  // The text was removed from this device after review.
  removed: boolean;
  // When the ticket arrived.
  at: number;
};

export type RecentTicket = { view: WorkspaceView; purged: boolean };

const REVIEWED = { confirmed: 'Confirmed', corrected: 'Corrected', copied: 'Copied' } as const;
// What still names a ticket once its text is gone, in order (as in Changed after review).
const IDENTIFYING = ['order_id', 'customer_name', 'product'] as const;

// The first line with text: the subject, as a ticket is pasted.
function subjectOf(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
  );
}

export function recentRow({ view, purged }: RecentTicket): RecentRow {
  const label = view.finalized?.label ?? view.shown;
  const chip = urgencyChip(view);
  const title =
    label !== null
      ? (labelFor(CATEGORY_LABELS, label.category) ?? 'Not answered')
      : view.checks.cloud_triage?.state === 'queued'
        ? 'Waiting for connection'
        : 'Not answered';
  const identifier =
    label === null
      ? undefined
      : IDENTIFYING.map((key) => label[key].trim()).find((value) => value !== '');
  return {
    id: view.ticketId,
    title,
    urgency: chip?.label ?? null,
    urgencyHigh: chip?.sortsHigh ?? false,
    state: view.finalized === null ? 'Not reviewed' : REVIEWED[view.finalized.reason],
    line2: purged ? (identifier ?? 'Text removed after review') : subjectOf(view.text),
    removed: purged,
    at: view.createdAt,
  };
}

// Newest first, at most `limit`, without the surface's current ticket.
export function recentRows(
  tickets: readonly RecentTicket[],
  currentId: string | null,
  limit = RECENT_LIMIT,
): RecentRow[] {
  return tickets
    .filter(({ view }) => view.ticketId !== currentId)
    .sort((a, b) => b.view.createdAt - a.view.createdAt)
    .slice(0, limit)
    .map(recentRow);
}
