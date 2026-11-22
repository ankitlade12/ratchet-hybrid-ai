// Changed after review (WORK-09, D-24; UI-SPEC W15, §15.4): one item for each check.done that came
// back changed, either a cue check that raised the urgency to High or a cloud double-check that
// differs. An item keeps its own words and values (identifier, old and new values, the trigger
// phrase, whether a Copy came first), so it outlives the ticket's text. Plan 03-06 captures items
// from the event stream and persists them; ChangedList shows them. Pure and fixture-safe: router
// values only from the dependency-free clean module.
import type { FieldKey, TicketEvent, TriageAnswer } from '@ratchet/router';
import { normalizeForMatch } from '../../../../packages/router/src/prompts/clean.ts';
import { CATEGORY_LABELS, FIELD_LABELS, labelFor, URGENCY_LABELS } from './labels.ts';
import type { WorkspaceView } from './view-model.ts';

export type ReviewPart = 'category' | 'urgency' | FieldKey;
export type ReviewItem = {
  ticketId: string;
  seq: number;
  kind: 'urgency_raise' | 'difference';
  // The check.done event's time.
  at: number;
  // The changed parts only: the values the agent saw, and the check's.
  oldValues: Partial<Record<ReviewPart, string>>;
  newValues: Partial<Record<ReviewPart, string>>;
  cue: string | null;
  identifier: string;
  // A Copy came before the result, so the reply may already carry the old answer.
  copied: boolean;
  dismissed: boolean;
};
export type ReviewLine = { part: string; shown: string; cloud: string };

// W15's part order.
const PARTS: readonly ReviewPart[] = [
  'category',
  'urgency',
  'order_id',
  'product',
  'customer_name',
  'amount',
];
const IDENTIFYING: readonly FieldKey[] = ['order_id', 'customer_name', 'product'];

// One key per check.done, so an event seen twice (a replayed log, two tabs) never adds two items.
export function reviewKey(event: { ticketId: string; seq: number }): string {
  return `review:${event.ticketId}:${event.seq}`;
}

// "{Category} · {first non-empty of order ID, customer, product}", else "{Category} ticket", from
// the label the agent last saw.
function identifierOf(label: TriageAnswer): string {
  const category = CATEGORY_LABELS[label.category];
  const detail = IDENTIFYING.map((key) => label[key]).find((value) => value.trim() !== '');
  return detail === undefined ? `${category} ticket` : `${category} · ${detail}`;
}

// A part's values compare as the router compares them: fields after normalizeForMatch.
function differs(part: ReviewPart, shown: TriageAnswer, cloud: TriageAnswer): boolean {
  if (part === 'category' || part === 'urgency') return shown[part] !== cloud[part];
  return normalizeForMatch(shown[part]) !== normalizeForMatch(cloud[part]);
}

// The item for a check.done event on the ticket this view shows, or null: for a same result, an
// event for another ticket, or a ticket with no answer shown.
export function reviewItemFromEvent(
  event: TicketEvent,
  view: WorkspaceView,
  copied: boolean,
): ReviewItem | null {
  if (event.type !== 'check.done' || event.result !== 'changed') return null;
  if (event.ticketId !== view.ticketId || view.shown === null) return null;
  const shown = view.shown;
  const base = {
    ticketId: event.ticketId,
    seq: event.seq,
    at: event.at,
    identifier: identifierOf(view.finalized?.label ?? shown),
    copied,
    dismissed: false,
  };
  if (event.kind === 'cue') {
    if (event.urgency !== 'high') return null;
    return {
      ...base,
      kind: 'urgency_raise',
      oldValues: { urgency: shown.urgency },
      newValues: { urgency: 'high' },
      cue: view.cuePhrase,
    };
  }
  if (event.kind !== 'shadow' || event.answer === null) return null;
  const cloud = event.answer;
  const changed = PARTS.filter((part) => differs(part, shown, cloud));
  return {
    ...base,
    kind: 'difference',
    oldValues: Object.fromEntries(changed.map((part) => [part, shown[part]])),
    newValues: Object.fromEntries(changed.map((part) => [part, cloud[part]])),
    cue: null,
  };
}

const KIND_ORDER: Record<ReviewItem['kind'], number> = { urgency_raise: 0, difference: 1 };

// W15: urgency raises first, newest first; then differences, newest first; equal times keep log
// order, by ticket, then seq. Returns a new list.
export function orderReviewItems(items: readonly ReviewItem[]): ReviewItem[] {
  return [...items].sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      b.at - a.at ||
      (a.ticketId < b.ticketId ? -1 : a.ticketId > b.ticketId ? 1 : 0) ||
      a.seq - b.seq,
  );
}

const PART_NAMES: Record<ReviewPart, string> = {
  category: 'Category',
  urgency: 'Urgency',
  ...FIELD_LABELS,
};

// A part's value as the list shows it: the human label, or "(empty)".
function display(part: ReviewPart, value: string): string {
  if (part === 'category') return labelFor(CATEGORY_LABELS, value) ?? value;
  if (part === 'urgency') return labelFor(URGENCY_LABELS, value) ?? value;
  return value.trim() === '' ? '(empty)' : value;
}

// The "{Part}: {shown} → {cloud}" lines, in W15 order: at most `max`, then how many more.
export function reviewLines(item: ReviewItem, max = 3): { lines: ReviewLine[]; more: number } {
  const all = PARTS.filter((part) => part in item.newValues).map((part) => ({
    part: PART_NAMES[part],
    shown: display(part, item.oldValues[part] ?? ''),
    cloud: display(part, item.newValues[part] ?? ''),
  }));
  return { lines: all.slice(0, max), more: Math.max(0, all.length - max) };
}

// The polite announcement when an item arrives (W15, §15.4).
export function arrivalMessage(item: ReviewItem): string {
  if (item.kind === 'difference') return 'A cloud double-check differs on a ticket you saw.';
  const old = display('urgency', item.oldValues.urgency ?? '');
  return `Urgency raised after a check: ${item.identifier}, ${old} to High.`;
}
