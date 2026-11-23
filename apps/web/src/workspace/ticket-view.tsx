// The current ticket (UI-SPEC W5): where it came from and when, its text exactly as received with
// every line break kept (WORK-01), the injection notice when the router flagged it, and New
// ticket. In the panel layout the text is cut hard at four lines, with no fade, behind "Show full
// ticket ({n} lines)"; the tab shows it all. It is part of the ticket region, so C, U, F, E and N
// work from here as from the record card (UI-SPEC §15.1). Text renders as a text node only, never
// as HTML (T-03-04). Fixture mode (interactive false, the front door's docked example panel) draws
// the panel's form at any width, its text cut at six lines (amendment A9) with the toggle's words
// as plain text under the cut, no New ticket and no focusable control (UI-SPEC §2). Fixture-safe:
// no Firebase or router import.
import type { ComponentChildren } from 'preact';
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatCount, formatTime } from './format.ts';
import type { WorkspaceView } from './view-model.ts';
import './ticket-view.css';

export type TicketViewProps = {
  view: WorkspaceView;
  now: number;
  // The text was removed from this device after review (D-13).
  purged: boolean;
  // Fixture mode: false draws the ticket with no control (UI-SPEC §2). Defaults to true.
  interactive?: boolean;
  onNewTicket?(): void;
  // The Local only switch while this ticket is current (W14, plan 03-13), beside New ticket.
  localOnlySwitch?: ComponentChildren;
};

// The injection notice's names for the router's pattern IDs (W5).
const PATTERN_NAMES: Readonly<Record<string, string>> = {
  ignore_instructions: 'ignore the instructions',
  system_note: 'a system note',
  you_are_now: '“you are now”',
  role_prefix: 'a line starting with system:, assistant: or developer:',
  ticket_tag: 'a ticket, answer or example tag',
  answer_tag: 'a ticket, answer or example tag',
  example_tag: 'a ticket, answer or example tag',
};

const LIST = new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' });

// "ignore the instructions and a system note": each name once, in the router's order.
export function patternNames(patterns: readonly string[]): string {
  const names = [...new Set(patterns.map((id) => PATTERN_NAMES[id]).filter((name) => name))];
  return LIST.format(names as string[]);
}

const CLAMP_LINES = 4;
// The front door's example shows more of its ticket, through the damage the record names.
const FIXTURE_LINES = 6;

export function TicketView({
  view,
  now,
  purged,
  interactive = true,
  onNewTicket,
  localOnlySwitch,
}: TicketViewProps) {
  const id = useId();
  const text = useRef<HTMLDivElement>(null);
  // The text's height in lines at the current width: the panel clamps it past four.
  const [lines, setLines] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const element = text.current;
    if (element === null) return;
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      // The clamp hides the overflow; scrollHeight is still the whole text's height.
      setLines(
        Number.isFinite(lineHeight) && lineHeight > 0
          ? Math.round(element.scrollHeight / lineHeight)
          : view.text.split('\n').length,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [view.text, purged, interactive]);

  const clampable = interactive && !purged && lines > CLAMP_LINES;
  // A fixture's cut, labeled as the panel labels its own.
  const cut = !interactive && !purged && lines > FIXTURE_LINES;
  const flagged = view.flagged.length > 0;

  return (
    <section
      class={interactive ? 'card ticket-view' : 'card ticket-view is-static'}
      aria-labelledby={`${id}-title`}
      data-ticket-region=""
    >
      <div class="ticket-head">
        <h2 id={`${id}-title`} class="card-title">
          Ticket
        </h2>
        {/* Spaces between the parts, so the line reads as words, not "Pasted10:42 AM". */}
        <p class="ticket-meta">
          {view.source.kind === 'paste' && <span>Pasted</span>}
          {view.source.kind === 'handoff' && <span class="tag">From a page</span>}
          {view.source.kind === 'sample' && <span class="tag">Sample</span>}{' '}
          <span class="ticket-time">{formatTime(view.createdAt, now)}</span>
          {view.localOnly && (
            <>
              {' '}
              <span class="tag">Local only</span>
            </>
          )}
        </p>
      </div>
      {purged ? (
        <p class="ticket-removed">Ticket text was removed from this device after review.</p>
      ) : (
        <div
          ref={text}
          id={`${id}-text`}
          class={`ticket-text${clampable && !expanded ? ' is-clamped' : ''}`}
        >
          {view.text}
        </div>
      )}
      {clampable && (
        <button
          type="button"
          class="text-button ticket-more"
          aria-controls={`${id}-text`}
          aria-expanded={expanded ? 'true' : 'false'}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? 'Show less' : `Show full ticket (${formatCount(lines)} lines)`}
        </button>
      )}
      {cut && (
        <span class="text-button ticket-more is-static">
          Show full ticket ({formatCount(lines)} lines)
        </span>
      )}
      {flagged && (
        <div class="notice notice-caution" role="status">
          <p>
            <strong>
              This ticket contains text that looks like instructions to an AI (
              {patternNames(view.flagged)}).
            </strong>{' '}
            Ratchet treats it as plain text and keeps it out of the example bank.
          </p>
        </div>
      )}
      {interactive && (
        <div class="ticket-actions">
          {localOnlySwitch}
          <button
            type="button"
            class="button button-secondary"
            aria-keyshortcuts="N"
            onClick={onNewTicket}
          >
            New ticket <kbd>N</kbd>
          </button>
        </div>
      )}
    </section>
  );
}
