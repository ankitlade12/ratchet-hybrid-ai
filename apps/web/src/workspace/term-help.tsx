// The term explainer, TermHelp (UI-SPEC §9.13, D-37): a 24 px "?" button right after a technical
// term, named as a question, that opens its glossary entry in a popover anchored to it and flipped
// to stay on screen. Enter, Space or a click toggles it; opening moves focus into it; Esc, a click
// outside or the button again closes it, and focus returns to the "?". It is never hover-only.
// Fixture mode (interactive false) draws the same mark with no focusable control. Fixture-safe: no
// Firebase or router import.
import { useId, useLayoutEffect, useRef } from 'preact/hooks';
import {
  type GlossaryEntry,
  type GlossaryTerm,
  type GlossaryValues,
  glossaryEntry,
} from './glossary.ts';
import './term-help.css';

// A glossary term (its values filled from the policy in force), or an entry a page keeps with the
// rest of its copy (the dashboard's, in dashboard/dashboard-text.ts).
export type TermHelpProps = (
  | { term: GlossaryTerm; values?: GlossaryValues; entry?: never }
  | { entry: GlossaryEntry; term?: never; values?: never }
) & { interactive?: boolean };

function entryOf(props: TermHelpProps): GlossaryEntry {
  return props.entry !== undefined ? props.entry : glossaryEntry(props.term, props.values);
}

export function TermHelp(props: TermHelpProps) {
  const { interactive = true } = props;
  const id = useId();
  const popoverId = `${id}-help`;
  // A dashed ident for CSS anchor positioning from the useId value.
  const anchor = `--help-${id.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const element = popover.current;
    if (element === null) return;
    const onToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === 'open') {
        element.focus();
        return;
      }
      // A light dismiss that leaves focus nowhere, or inside the closed popover, returns it.
      const active = document.activeElement;
      if (active === null || active === document.body || element.contains(active)) {
        button.current?.focus();
      }
    };
    element.addEventListener('toggle', onToggle);
    return () => element.removeEventListener('toggle', onToggle);
  }, [interactive]);

  const entry = entryOf(props);
  if (!interactive) {
    return (
      <span class="term-help is-static" aria-hidden="true">
        ?
      </span>
    );
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        class="term-help"
        popovertarget={popoverId}
        aria-label={entry.question}
        style={`anchor-name: ${anchor}`}
      >
        ?
      </button>
      <span
        ref={popover}
        id={popoverId}
        popover="auto"
        role="dialog"
        aria-label={entry.label}
        tabIndex={-1}
        class="term-help-popover"
        style={`position-anchor: ${anchor}`}
        // The popover keeps its keys to itself, so the ticket's letter shortcuts stay quiet.
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key !== 'Escape') return;
          event.preventDefault();
          popover.current?.hidePopover();
          button.current?.focus();
        }}
      >
        <strong class="term-help-title">{entry.title}</strong> {entry.body}
      </span>
    </>
  );
}
