// The keyboard map (UI-SPEC §15.1, §15.2, SS42): a popover titled "Keyboard shortcuts" listing
// every shortcut with this platform's keys (⌘ on macOS, Ctrl elsewhere). "?" opens it from anywhere
// but a text field, where "?" is just a character (WCAG 2.1.4), and the "Keyboard shortcuts" text
// button opens it through popovertarget. Opening moves focus into it; Esc, "Close shortcuts" or a
// click outside closes it, and focus goes back to whatever had it before.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { shortcutHint } from '../platform/keyboard.ts';
import { isTextField } from './keys.ts';
import './shortcuts-popover.css';

// The one popover on a page; the "Keyboard shortcuts" button names it in popovertarget.
export const SHORTCUTS_ID = 'keyboard-shortcuts';

type Row = { action: string; keys: readonly string[]; when: string };

const ON_TICKET = 'On the ticket, outside a text field';
const WITH_ANSWER = `${ON_TICKET}, with an answer shown`;

// §15.1's table, in its order, in the product's words.
function rows(): Row[] {
  return [
    {
      action: 'Triage ticket',
      keys: [shortcutHint('triage')],
      when: 'In the paste well, once it has text',
    },
    {
      action: 'Confirm triage',
      keys: [shortcutHint('confirm')],
      when: 'Anywhere, while an answer is shown and the ticket isn’t reviewed. With the urgency pending or unverified, it asks for the urgency first.',
    },
    {
      action: 'Copy draft',
      keys: [shortcutHint('copy')],
      when: 'Anywhere, the draft editor included, once the draft is done',
    },
    { action: 'Change category', keys: ['C'], when: WITH_ANSWER },
    { action: 'Change urgency', keys: ['U'], when: WITH_ANSWER },
    { action: 'Edit fields', keys: ['F'], when: `${WITH_ANSWER}. Opens the first field.` },
    { action: 'Explain this answer', keys: ['E'], when: ON_TICKET },
    { action: 'New ticket', keys: ['N'], when: ON_TICKET },
    { action: 'Keyboard shortcuts', keys: ['?'], when: 'Anywhere outside a text field' },
    { action: 'Choose a category', keys: ['1–9', '0', '-', '='], when: 'In the category picker' },
    { action: 'Choose urgency', keys: ['1', '2', '3'], when: 'In the urgency picker' },
    {
      action: 'Move in a picker',
      keys: ['↑', '↓', 'Home', 'End'],
      when: 'In a picker; Enter chooses',
    },
    { action: 'Move between chips', keys: ['←', '→'], when: 'On a chip' },
    {
      action: 'Open or close term help',
      keys: ['Enter', 'Space'],
      when: 'On a “?”; Esc closes it',
    },
    {
      action: 'Close a picker, the explanation, term help, a confirmation or a dialog',
      keys: ['Esc'],
      when: 'While it is open',
    },
    {
      action: 'Leave the draft editor',
      keys: ['Esc'],
      when: 'In the editor; focus moves to the draft card, so letter keys work',
    },
  ];
}

export function ShortcutsPopover() {
  const panel = useRef<HTMLDivElement>(null);
  // What had focus when the popover opened: the "Keyboard shortcuts" button, or where "?" was.
  const trigger = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const element = panel.current;
    if (element === null) return;
    const onBeforeToggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return;
      const active = document.activeElement;
      trigger.current = active instanceof HTMLElement && active !== document.body ? active : null;
    };
    const onToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === 'open') {
        element.focus();
        return;
      }
      // Closing leaves focus nowhere, or inside the closed popover: it goes back to the trigger.
      // A click outside that focused something else keeps that.
      const active = document.activeElement;
      if (active === null || active === document.body || element.contains(active)) {
        trigger.current?.focus();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.repeat || event.isComposing || event.defaultPrevented) return;
      if (isTextField(event.target instanceof HTMLElement ? event.target : null)) return;
      if (element.matches(':popover-open')) return;
      event.preventDefault();
      element.showPopover();
    };
    element.addEventListener('beforetoggle', onBeforeToggle);
    element.addEventListener('toggle', onToggle);
    document.addEventListener('keydown', onKey);
    return () => {
      element.removeEventListener('beforetoggle', onBeforeToggle);
      element.removeEventListener('toggle', onToggle);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <div
      ref={panel}
      id={SHORTCUTS_ID}
      popover="auto"
      role="dialog"
      aria-labelledby={`${SHORTCUTS_ID}-title`}
      tabIndex={-1}
      class="shortcuts-popover"
      // Keys stay inside, so the ticket's letter shortcuts stay quiet; Esc closes it.
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== 'Escape') return;
        event.preventDefault();
        panel.current?.hidePopover();
      }}
    >
      <h2 id={`${SHORTCUTS_ID}-title`} class="shortcuts-title">
        Keyboard shortcuts
      </h2>
      <ul class="shortcuts-list">
        {rows().map((row) => (
          <li key={row.action} class="shortcuts-row">
            <span class="shortcuts-action">{row.action}</span>
            <span class="shortcuts-keys">
              {row.keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </span>
            <span class="shortcuts-when">{row.when}</span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        class="text-button shortcuts-close"
        onClick={() => panel.current?.hidePopover()}
      >
        Close shortcuts
      </button>
    </div>
  );
}
