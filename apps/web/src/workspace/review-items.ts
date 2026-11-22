// RED stub: the Changed after review items, not yet built.
import type { FieldKey, TicketEvent } from '@ratchet/router';
import type { WorkspaceView } from './view-model.ts';

export type ReviewPart = 'category' | 'urgency' | FieldKey;
export type ReviewItem = {
  ticketId: string;
  seq: number;
  kind: 'urgency_raise' | 'difference';
  at: number;
  oldValues: Partial<Record<ReviewPart, string>>;
  newValues: Partial<Record<ReviewPart, string>>;
  cue: string | null;
  identifier: string;
  copied: boolean;
  dismissed: boolean;
};
export type ReviewLine = { part: string; shown: string; cloud: string };

export function reviewKey(_event: { ticketId: string; seq: number }): string {
  return '';
}

export function reviewItemFromEvent(
  _event: TicketEvent,
  _view: WorkspaceView,
  _copied: boolean,
): ReviewItem | null {
  return null;
}

export function orderReviewItems(items: readonly ReviewItem[]): ReviewItem[] {
  return [...items];
}

export function reviewLines(_item: ReviewItem, _max = 3): { lines: ReviewLine[]; more: number } {
  return { lines: [], more: 0 };
}

export function arrivalMessage(_item: ReviewItem): string {
  return '';
}
