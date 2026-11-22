// The record card (WORK-01 to WORK-03, WORK-05; UI-SPEC W6), in its tracer form: the category
// chip, urgency and sentiment, the field rows, the route receipt and Confirm. A chip stays
// provisional until the answer event turns it final. Fixture-safe: types from the router and the
// runtime, values only from dependency-free modules; interactive false renders no control.
import { useId, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { formatTime } from './format.ts';
import {
  CATEGORY_LABELS,
  FIELD_LABELS,
  labelFor,
  SENTIMENT_LABELS,
  URGENCY_LABELS,
} from './labels.ts';
import { Receipt } from './receipt.tsx';
import type { ChipState, WorkspaceView } from './view-model.ts';

export type RecordCardProps = {
  view: WorkspaceView;
  runtime: Pick<WorkspaceRuntime, 'adapterKind' | 'policy' | 'finalize' | 'clock'> | null;
  interactive: boolean;
};

const FIELD_ORDER = ['order_id', 'product', 'customer_name', 'amount'] as const;

function Chip(props: { name: string; state: ChipState; label: string | null; kind: string }) {
  const { name, state, label, kind } = props;
  if (state.status === 'skeleton' || label === null) {
    return <span class={`chip chip-${kind} is-skeleton`} aria-hidden="true" />;
  }
  const provisional = state.status === 'provisional';
  return (
    <span class={`chip-group chip-group-${kind}`}>
      <span class={`chip chip-${kind} is-${state.status}`}>
        <span class="visually-hidden">{`${name}: `}</span>
        {label}
        {provisional && <span class="visually-hidden">, provisional</span>}
      </span>
      {provisional && (
        <span class="chip-caption" aria-hidden="true">
          provisional
        </span>
      )}
    </span>
  );
}

const REVIEWED = { confirmed: 'Confirmed', corrected: 'Corrected', copied: 'Copied' } as const;

// The meta row's state: "Not reviewed", or "Confirmed 10:42 AM" and its siblings.
// UI-SPEC §9.4: sentiment is shown, never used, so it is a tag that invites no editing.
function SentimentTag({ state, label }: { state: ChipState; label: string | null }) {
  if (state.status === 'skeleton' || label === null) {
    return <span class="sentiment-tag is-skeleton" aria-hidden="true" />;
  }
  return (
    <span class={`sentiment-tag is-${state.status}`}>
      <span class="sentiment-tag-label">Sentiment</span>
      <span class="sentiment-tag-value">{label}</span>
      <span class="visually-hidden">
        . Shown only; Ratchet never uses it to decide who answers or to rank tickets.
      </span>
    </span>
  );
}

function reviewState(view: WorkspaceView, now: number): string {
  const finalized = view.finalized;
  if (finalized === null) return 'Not reviewed';
  return `${REVIEWED[finalized.reason]} ${formatTime(finalized.at, now)}`;
}

export function RecordCard({ view, runtime, interactive }: RecordCardProps) {
  const headingId = useId();
  const reasonId = useId();
  const [confirming, setConfirming] = useState(false);
  const { chips } = view;
  const answered = view.status === 'answered' && view.shown !== null;

  async function confirm() {
    const label = view.shown;
    if (runtime === null || label === null || !answered || confirming) return;
    setConfirming(true);
    try {
      await runtime.finalize({
        label,
        reason: 'confirmed',
        at: runtime.clock.now(),
        urgencyChanged: false,
      });
    } finally {
      setConfirming(false);
    }
  }

  return (
    <section class="card record-card" aria-labelledby={headingId} tabIndex={-1}>
      <div class="record-meta">
        <h2 id={headingId} class="record-title">
          Triage
        </h2>
        <span class="record-state">
          {reviewState(view, runtime?.clock.now() ?? view.finalized?.at ?? view.createdAt)}
        </span>
      </div>
      <div class="record-chips">
        <Chip
          name="Category"
          kind="category"
          state={chips.category}
          label={labelFor(CATEGORY_LABELS, chips.category.value)}
        />
        <div class="chip-row">
          <Chip
            name="Urgency"
            kind="urgency"
            state={chips.urgency}
            label={labelFor(URGENCY_LABELS, chips.urgency.value)}
          />
          <SentimentTag
            state={chips.sentiment}
            label={labelFor(SENTIMENT_LABELS, chips.sentiment.value)}
          />
        </div>
      </div>
      <dl class="record-fields">
        {FIELD_ORDER.map((key) => {
          const value = view.fields?.[key];
          return (
            <div class="field-row" key={key}>
              <dt>{FIELD_LABELS[key]}</dt>
              <dd>
                {value === undefined ? (
                  <span class="skeleton-bar" aria-hidden="true" />
                ) : value === '' ? (
                  <span class="field-empty">Not in ticket</span>
                ) : (
                  value
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <Receipt
        view={view}
        runtime={runtime}
        explainerOpen={false}
        onToggleExplainer={() => {}}
        interactive={interactive}
      />
      {interactive && view.finalized === null && (
        <div class="confirm-row">
          <button
            type="button"
            class="button button-secondary"
            aria-disabled={answered ? undefined : 'true'}
            aria-describedby={answered ? undefined : reasonId}
            aria-busy={confirming ? 'true' : undefined}
            onClick={() => void confirm()}
          >
            Confirm triage
          </button>
          {!answered && (
            <p id={reasonId} class="disabled-reason">
              Wait for the answer.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
