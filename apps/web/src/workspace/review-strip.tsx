// The review strip (UI-SPEC §7, W16): the last tickets on this device, a click away. Layout follows
// width: in the panel layout it is one collapsed strip whose disclosure reads "Recent ({n})"; from
// 900px it is an always-open section titled "Recent" in the left column. Opening a row makes that
// ticket current, and the ticket that was current joins the list. Plan 03-06 adds "Changed after
// review" to this strip.
import { useId, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { formatTime } from './format.ts';
import type { RecentRow } from './recent.ts';

export type ReviewStripProps = {
  runtime: Pick<WorkspaceRuntime, 'recent' | 'openTicket' | 'clock'>;
};

function Chevron() {
  return (
    <svg class="review-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    </svg>
  );
}

const DOT = ' · ';

// The row read as one sentence, with the whole subject however the line is cut (W16). It is an
// explicit name, as on the record card's chips: grid items would put spaces before its commas.
export function recentName(row: RecentRow, time: string): string {
  const urgency = row.urgency === null ? '' : `, ${row.urgency}`;
  return `${row.title}${urgency}, ${row.state}. ${row.line2}, ${time}`;
}

function Row({ row, now, onOpen }: { row: RecentRow; now: number; onOpen(id: string): void }) {
  const time = formatTime(row.at, now);
  return (
    <button
      type="button"
      class="recent-row"
      aria-label={recentName(row, time)}
      onClick={() => onOpen(row.id)}
    >
      <span class="recent-line1">
        <span class="recent-title">{row.title}</span>
        {row.urgency !== null && (
          <>
            {DOT}
            <span class={`recent-urgency${row.urgencyHigh ? ' is-high' : ''}`}>{row.urgency}</span>
          </>
        )}
        {DOT}
        <span class="recent-state">{row.state}</span>
      </span>
      {/* One line with an ellipsis; the button's name keeps the whole subject. */}
      <span class={`recent-line2${row.removed ? ' is-removed' : ''}`}>{row.line2}</span>
      <span class="recent-time">{time}</span>
    </button>
  );
}

export function ReviewStrip({ runtime }: ReviewStripProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const rows = runtime.recent.value;
  const now = runtime.clock.now();
  return (
    <section class="card review-strip" aria-labelledby={`${id}-recent`}>
      <h2 id={`${id}-recent`} class="review-title">
        Recent <span class="review-count">{rows.length}</span>
      </h2>
      <button
        type="button"
        class="review-toggle"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={`${id}-recent-list`}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span>Recent ({rows.length})</span>
        <Chevron />
      </button>
      <div id={`${id}-recent-list`} class={`review-body${open ? ' is-open' : ''}`}>
        {rows.length === 0 ? (
          <p class="review-empty">No earlier tickets. Tickets you triage stay here, the last 10.</p>
        ) : (
          <ul class="recent-rows">
            {rows.map((row) => (
              <li key={row.id}>
                <Row row={row} now={now} onOpen={(ticketId) => void runtime.openTicket(ticketId)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
