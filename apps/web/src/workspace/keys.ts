// The ticket region's single-key shortcuts (UI-SPEC §15.1; WCAG 2.1.4). They act only with focus in
// the ticket region (the ticket view, the record card and the draft card), never inside a text
// field, and only once an answer is shown. Hints come from platform/keyboard.ts. Pure and
// fixture-safe: no imports.
export type TicketKeyAction = 'change-category';

// The parts of a KeyboardEvent the map reads.
export type KeyLike = {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
};

export type TicketKeyContext = {
  // Where focus is: in the ticket region, elsewhere in the Workspace, or outside it.
  focus: 'ticket' | 'workspace' | 'outside';
  inTextField: boolean;
  hasTicket: boolean;
  // An answer is shown on the record card.
  answered: boolean;
};

export function ticketKeyAction(event: KeyLike, context: TicketKeyContext): TicketKeyAction | null {
  if (event.isComposing === true || context.inTextField || !context.hasTicket) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat === true) return null;
  if (context.focus !== 'ticket' || !context.answered) return null;
  return event.key.toLowerCase() === 'c' ? 'change-category' : null;
}

// The input types where a letter key types text instead of acting.
const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

// Whether an event target is a text field: a textarea, a select, a text-like input or editable
// content.
export function isTextField(
  target: { tagName?: string; type?: string; isContentEditable?: boolean } | null,
): boolean {
  if (target === null) return false;
  if (target.isContentEditable === true) return true;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !NON_TEXT_INPUTS.has((target.type ?? 'text').toLowerCase());
}
