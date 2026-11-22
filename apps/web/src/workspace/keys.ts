// The ticket region's shortcuts (UI-SPEC §15.1; WCAG 2.1.4). Letter keys act only with focus in the
// ticket region (the ticket view, the record card and the draft card) and never inside a text
// field: C, U and F once an answer is shown, E and N whenever there is a ticket. Alt+Enter confirms
// from anywhere in the Workspace while an answer is shown. Hints come from platform/keyboard.ts.
// Pure and fixture-safe: no imports.
export type TicketKeyAction =
  | 'change-category'
  | 'change-urgency'
  | 'edit-fields'
  | 'toggle-explainer'
  | 'new-ticket'
  | 'confirm';

// The parts of a KeyboardEvent the map reads.
export type KeyLike = {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey?: boolean;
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

const LETTERS: Readonly<Record<string, { action: TicketKeyAction; needsAnswer: boolean }>> = {
  c: { action: 'change-category', needsAnswer: true },
  u: { action: 'change-urgency', needsAnswer: true },
  f: { action: 'edit-fields', needsAnswer: true },
  e: { action: 'toggle-explainer', needsAnswer: false },
  n: { action: 'new-ticket', needsAnswer: false },
};

export function ticketKeyAction(event: KeyLike, context: TicketKeyContext): TicketKeyAction | null {
  if (event.isComposing === true || event.repeat === true) return null;
  if (context.inTextField || !context.hasTicket || context.focus === 'outside') return null;
  if (event.ctrlKey || event.metaKey) return null;
  if (event.altKey) {
    return event.key === 'Enter' && event.shiftKey !== true && context.answered ? 'confirm' : null;
  }
  const letter = Object.hasOwn(LETTERS, event.key.toLowerCase())
    ? LETTERS[event.key.toLowerCase()]
    : undefined;
  if (letter === undefined || context.focus !== 'ticket') return null;
  return letter.needsAnswer && !context.answered ? null : letter.action;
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
