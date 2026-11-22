// The ticket region's key map (UI-SPEC §15.1, WCAG 2.1.4): letter keys act only with focus in the
// ticket region and never inside a text field; C, U and F wait for the answer; E and N need only a
// ticket; Alt+Enter confirms from anywhere in the Workspace.
import { describe, expect, test } from 'vitest';
import { isTextField, type KeyLike, type TicketKeyContext, ticketKeyAction } from './keys.ts';

const press = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});
const ANSWERED: TicketKeyContext = {
  focus: 'ticket',
  inTextField: false,
  hasTicket: true,
  answered: true,
};
const ALT_ENTER = press('Enter', { altKey: true });

describe('in the ticket region with an answer shown', () => {
  test.each([
    ['c', 'change-category'],
    ['C', 'change-category'],
    ['u', 'change-urgency'],
    ['U', 'change-urgency'],
    ['f', 'edit-fields'],
    ['e', 'toggle-explainer'],
    ['n', 'new-ticket'],
  ] as const)('%s maps to %s', (key, action) => {
    expect(ticketKeyAction(press(key), ANSWERED)).toBe(action);
  });

  test('Alt+Enter confirms', () => {
    expect(ticketKeyAction(ALT_ENTER, ANSWERED)).toBe('confirm');
  });

  test('other keys and modified letters do nothing', () => {
    expect(ticketKeyAction(press('x'), ANSWERED)).toBeNull();
    expect(ticketKeyAction(press('Enter'), ANSWERED)).toBeNull();
    // ⌘C and Ctrl+C copy; Alt with a letter types a character on macOS.
    for (const mods of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      expect(ticketKeyAction(press('c', mods), ANSWERED)).toBeNull();
    }
    expect(ticketKeyAction(press('Enter', { altKey: true, metaKey: true }), ANSWERED)).toBeNull();
    expect(ticketKeyAction(press('c', { repeat: true }), ANSWERED)).toBeNull();
    expect(ticketKeyAction(press('c', { isComposing: true }), ANSWERED)).toBeNull();
  });
});

test('no shortcut fires inside a textarea or an input', () => {
  const typing = { ...ANSWERED, inTextField: true };
  for (const key of ['c', 'u', 'f', 'e', 'n'])
    expect(ticketKeyAction(press(key), typing)).toBeNull();
  expect(ticketKeyAction(ALT_ENTER, typing)).toBeNull();
});

test('C, U and F do nothing before the answer; E and N need only a ticket', () => {
  const streaming = { ...ANSWERED, answered: false };
  expect(['c', 'u', 'f'].map((key) => ticketKeyAction(press(key), streaming))).toEqual([
    null,
    null,
    null,
  ]);
  expect(ticketKeyAction(ALT_ENTER, streaming)).toBeNull();
  expect(ticketKeyAction(press('e'), streaming)).toBe('toggle-explainer');
  expect(ticketKeyAction(press('n'), streaming)).toBe('new-ticket');
  const none = { ...streaming, hasTicket: false };
  expect(['e', 'n'].map((key) => ticketKeyAction(press(key), none))).toEqual([null, null]);
});

test('letter keys need focus in the ticket region; Alt+Enter works anywhere in the Workspace', () => {
  const elsewhere = { ...ANSWERED, focus: 'workspace' as const };
  for (const key of ['c', 'u', 'f', 'e', 'n'])
    expect(ticketKeyAction(press(key), elsewhere)).toBeNull();
  expect(ticketKeyAction(ALT_ENTER, elsewhere)).toBe('confirm');
  expect(ticketKeyAction(ALT_ENTER, { ...ANSWERED, focus: 'outside' })).toBeNull();
});

test('a text field is a textarea, a select, a text-like input or editable content', () => {
  expect(isTextField({ tagName: 'TEXTAREA' })).toBe(true);
  expect(isTextField({ tagName: 'SELECT' })).toBe(true);
  expect(isTextField({ tagName: 'INPUT' })).toBe(true);
  expect(isTextField({ tagName: 'input', type: 'search' })).toBe(true);
  expect(isTextField({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  expect(isTextField({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
  expect(isTextField({ tagName: 'BUTTON' })).toBe(false);
  expect(isTextField({ tagName: 'SECTION' })).toBe(false);
  expect(isTextField(null)).toBe(false);
});
