// The review strip (UI-SPEC §7, W15, W16): Changed after review, then the last tickets on this
// device, each a click away. Layout follows width: in the panel layout each is one collapsed strip
// whose disclosure reads "Changed after review ({n})" or "Recent ({n})"; from 900px each is an
// always-open section in the left column, titled with its count. An urgency raise among the
// changes puts its disclosure in critical ink with the critical bar. Opening an item or a row
// makes that ticket current; opening an item keeps it, and only "Dismiss change" removes it.
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { ChangedList } from './changed-list.tsx';
import { formatTime, plural } from './format.ts';
import type { RecentRow } from './recent.ts';
import { type ReviewItem, reviewKey } from './review-items.ts';

export type ReviewStripProps = {
  runtime: Pick<
    WorkspaceRuntime,
    'recent' | 'openTicket' | 'clock' | 'reviewItems' | 'dismissReview'
  >;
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

// The panel disclosure (W15): "Changed after review ({n})", or with the raises among them,
// "Changed after review ({n}, {u} urgency raise)", pluralized.
export function changedLabel(items: readonly ReviewItem[]): string {
  const raises = items.filter((item) => item.kind === 'urgency_raise').length;
  return raises === 0
    ? `Changed after review (${items.length})`
    : `Changed after review (${items.length}, ${plural(raises, 'urgency raise', 'urgency raises')})`;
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

// Changed after review (W15): the items, "Open ticket" and "Dismiss change", and E11 when a
// dismissal can't be written, with the item kept.
function Changed({ runtime }: ReviewStripProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<ReviewItem | null>(null);
  const body = useRef<HTMLDivElement>(null);
  // After a dismissal, focus moves to the item that took the dismissed one's place, or the list.
  const refocus = useRef<number | null>(null);
  const items = runtime.reviewItems.value;
  const raise = items.some((item) => item.kind === 'urgency_raise');
  const now = runtime.clock.now();

  useLayoutEffect(() => {
    const index = refocus.current;
    const element = body.current;
    if (index === null || element === null) return;
    refocus.current = null;
    const opens = element.querySelectorAll<HTMLButtonElement>('.changed-item-actions button');
    const next = opens[Math.min(index * 2, opens.length - 2)];
    (next ?? element).focus();
  }, [items]);

  async function dismiss(item: ReviewItem) {
    // Set before the list changes, so the render that drops the item moves focus on.
    refocus.current = Math.max(0, items.indexOf(item));
    if (await runtime.dismissReview(reviewKey(item))) {
      setFailed(null);
    } else {
      refocus.current = null;
      setFailed(item);
    }
  }

  return (
    <section class="review-group" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} class={`review-title${raise ? ' is-critical' : ''}`}>
        Changed after review <span class="review-count">{items.length}</span>
      </h2>
      <button
        type="button"
        class={`review-toggle${raise ? ' is-critical' : ''}`}
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={`${id}-list`}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span>{changedLabel(items)}</span>
        <Chevron />
      </button>
      <div
        ref={body}
        id={`${id}-list`}
        class={`review-body${open ? ' is-open' : ''}`}
        tabIndex={-1}
      >
        {failed !== null && (
          <div class="ticket-note is-caution" role="status">
            <p>Ratchet couldn’t dismiss this item. Try again.</p>
            <button type="button" class="text-button" onClick={() => void dismiss(failed)}>
              Try again
            </button>
          </div>
        )}
        <ChangedList
          items={items}
          layout="panel"
          now={now}
          interactive
          onOpen={(item) => void runtime.openTicket(item.ticketId)}
          onDismiss={(item) => void dismiss(item)}
        />
      </div>
    </section>
  );
}

function Recent({ runtime }: ReviewStripProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const rows = runtime.recent.value;
  const now = runtime.clock.now();
  return (
    <section class="review-group" aria-labelledby={`${id}-recent`}>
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

export function ReviewStrip({ runtime }: ReviewStripProps) {
  return (
    <div class="card review-strip">
      <Changed runtime={runtime} />
      <Recent runtime={runtime} />
    </div>
  );
}
