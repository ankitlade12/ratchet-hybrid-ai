// Changed after review (WORK-09, D-24; UI-SPEC W15): late check results that disagree with an
// answer the agent saw, urgency raises first in critical ink, then cloud double-check differences.
// Each item offers "Open ticket", which keeps it, and "Dismiss change"; a dismissal that couldn't
// be written says so on its own item, with "Try again" (E11). The panel layout is the list inside
// the review strip's disclosure; the tab layout is its own section with a title and the count. No
// data access: plan 03-06 passes the items and the handlers. Fixture-safe: no Firebase or router
// import; interactive false renders no control.
import { useId } from 'preact/hooks';
import { formatTime } from './format.ts';
import { orderReviewItems, type ReviewItem, reviewKey, reviewLines } from './review-items.ts';
import './changed-list.css';

export type ChangedListProps = {
  items: readonly ReviewItem[];
  layout: 'panel' | 'tab';
  onOpen(item: ReviewItem): void;
  onDismiss(item: ReviewItem): void;
  interactive: boolean;
  // The time "{time}" is read against; defaults to now.
  now?: number;
  // The review key of the item whose dismissal couldn't be written, or null (E11).
  dismissFailed?: string | null;
};

// E11 for a dismissal, on the item it was taken on.
export const DISMISS_FAILED = 'Ratchet couldn’t dismiss this item. Try again.';

// The old-to-new arrow (§9.12): the latin subset has no U+2192, so it is drawn, with " to " for
// screen readers.
function Arrow() {
  return (
    <>
      <svg class="changed-arrow" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path
          d="M1.5 6h8M6.5 2.75 9.75 6 6.5 9.25"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        />
      </svg>
      <span class="visually-hidden"> to </span>
    </>
  );
}

function Item(props: {
  item: ReviewItem;
  now: number;
  interactive: boolean;
  dismissFailed: boolean;
  onOpen(item: ReviewItem): void;
  onDismiss(item: ReviewItem): void;
}) {
  const { item, now, interactive } = props;
  const when = `${item.identifier} · ${formatTime(item.at, now)}`;
  const raise = item.kind === 'urgency_raise';
  const { lines, more } = reviewLines(item);
  return (
    <li class={`changed-item ${raise ? 'is-raise' : 'is-difference'}`}>
      {raise ? (
        <>
          <p class="changed-item-title">
            Urgency raised: {lines[0]?.shown ?? ''} <Arrow /> High
          </p>
          <p class="changed-item-meta">{when}</p>
          <p class="changed-item-detail">
            {item.cue === null ? 'Urgency check in the cloud' : `Urgency check after “${item.cue}”`}
          </p>
          {item.copied && (
            <p class="changed-item-copied">
              Draft already copied: update the priority in your help desk.
            </p>
          )}
        </>
      ) : (
        <>
          <p class="changed-item-title">Cloud double-check differs</p>
          <ul class="changed-parts">
            {lines.map((line) => (
              <li key={line.part}>
                {line.part}: {line.shown} <Arrow /> {line.cloud}
              </li>
            ))}
            {more > 0 && <li>{`+${more} more`}</li>}
          </ul>
          <p class="changed-item-meta">{when}</p>
          {item.copied && (
            <p class="changed-item-copied">Draft already copied: check the reply you sent.</p>
          )}
        </>
      )}
      {interactive && (
        <div class="changed-item-actions">
          <button type="button" class="text-button" onClick={() => props.onOpen(item)}>
            Open ticket
          </button>
          <button type="button" class="text-button" onClick={() => props.onDismiss(item)}>
            Dismiss change
          </button>
        </div>
      )}
      {interactive && props.dismissFailed && (
        <div class="ticket-note is-caution changed-item-error" role="status">
          <p>{DISMISS_FAILED}</p>
          <button type="button" class="text-button" onClick={() => props.onDismiss(item)}>
            Try again
          </button>
        </div>
      )}
    </li>
  );
}

export function ChangedList(props: ChangedListProps) {
  const { layout, interactive } = props;
  const titleId = useId();
  const now = props.now ?? Date.now();
  const visible = orderReviewItems(props.items.filter((item) => !item.dismissed));
  const list =
    visible.length === 0 ? (
      <p class="changed-empty">
        Nothing changed after review. When a cloud check disagrees with an answer you saw, it shows
        up here.
      </p>
    ) : (
      <ul class="changed-items">
        {visible.map((item) => (
          <Item
            key={`${item.ticketId}:${item.seq}`}
            item={item}
            now={now}
            interactive={interactive}
            dismissFailed={props.dismissFailed === reviewKey(item)}
            onOpen={props.onOpen}
            onDismiss={props.onDismiss}
          />
        ))}
      </ul>
    );
  if (layout === 'panel') return <div class="changed-list is-panel">{list}</div>;
  return (
    <section class="changed-list is-tab" aria-labelledby={titleId}>
      <h2 id={titleId} class="changed-title">
        Changed after review <span class="changed-count">{visible.length}</span>
      </h2>
      {list}
    </section>
  );
}
