// The record card (WORK-01 to WORK-03, WORK-05; UI-SPEC W6). A chip stays provisional until the
// answer event turns it final; the final category chip opens its value picker on a click or C, and
// a different value finalizes the ticket as corrected through finalize-actions, the card's only way
// to runtime.finalize. Fixture-safe: types from the router and the runtime, values only from
// dependency-free modules; interactive false renders no control.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { confirmDecision, correctionDecision } from './finalize-actions.ts';
import { formatTime } from './format.ts';
import { isTextField, ticketKeyAction } from './keys.ts';
import {
  CATEGORY_DESCRIPTIONS,
  CATEGORY_KEYCAPS,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  FIELD_LABELS,
  labelFor,
  SENTIMENT_LABELS,
  URGENCY_LABELS,
} from './labels.ts';
import { announce } from './live-regions.tsx';
import { Receipt } from './receipt.tsx';
import { type PickerClose, type PickerOption, ValuePicker } from './value-picker.tsx';
import type { ChipState, WorkspaceView } from './view-model.ts';

export type RecordCardProps = {
  view: WorkspaceView;
  runtime: Pick<WorkspaceRuntime, 'adapterKind' | 'policy' | 'finalize' | 'clock'> | null;
  interactive: boolean;
};

const FIELD_ORDER = ['order_id', 'product', 'customer_name', 'amount'] as const;

const CATEGORY_OPTIONS: readonly PickerOption[] = CATEGORY_ORDER.map((value) => ({
  value,
  label: CATEGORY_LABELS[value],
  description: CATEGORY_DESCRIPTIONS[value],
  keycap: CATEGORY_KEYCAPS[value],
}));

// A dashed ident for CSS anchor positioning from a Preact useId value.
function anchorName(id: string, chip: string): string {
  return `--${id.replace(/[^A-Za-z0-9_-]/g, '')}-${chip}`;
}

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

// The meta row's state: "Not reviewed", or "Confirmed 10:42 AM" and its siblings.
function reviewState(view: WorkspaceView, now: number): string {
  const finalized = view.finalized;
  if (finalized === null) return 'Not reviewed';
  return `${REVIEWED[finalized.reason]} ${formatTime(finalized.at, now)}`;
}

export function RecordCard(props: RecordCardProps) {
  // A new ticket gets a fresh card: its picker, focus and explainer state start over.
  return <Card key={props.view.ticketId} {...props} />;
}

function Card({ view, runtime, interactive }: RecordCardProps) {
  const headingId = useId();
  const reasonId = useId();
  const anchorId = useId();
  const card = useRef<HTMLElement>(null);
  const categoryChip = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<'category' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { chips } = view;
  const answered = view.status === 'answered' && view.shown !== null;
  const live = interactive && runtime !== null;
  const categoryFinal = chips.category.status === 'final' || chips.category.status === 'edited';

  // UI-SPEC §15.2: triage moves focus to the record card when a new ticket's card first renders.
  useEffect(() => {
    if (live) card.current?.focus();
  }, []);

  async function finalizeWith(decision: ReturnType<typeof correctionDecision>, message: string) {
    if (runtime === null || decision === null) return;
    await runtime.finalize(decision);
    announce(message);
  }

  function openCategory() {
    if (!live || !answered || !categoryFinal) return;
    setPicker('category');
  }

  function closePicker(how: PickerClose) {
    setPicker(null);
    if (how === 'escape') categoryChip.current?.focus();
  }

  function chooseCategory(value: string) {
    setPicker(null);
    categoryChip.current?.focus();
    if (runtime === null) return;
    const decision = correctionDecision(view, { key: 'category', value }, runtime.clock.now());
    const label = labelFor(CATEGORY_LABELS, value);
    void finalizeWith(decision, `Category changed to ${label}.`);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!live) return;
    const target = event.target as HTMLElement | null;
    const action = ticketKeyAction(event, {
      focus: 'ticket',
      inTextField: isTextField(target),
      hasTicket: true,
      answered,
    });
    if (action === 'change-category' && categoryFinal) {
      event.preventDefault();
      openCategory();
    }
  }

  async function confirm() {
    if (runtime === null || !answered || confirming) return;
    const decision = confirmDecision(view, null, runtime.clock.now());
    if (decision === null) return;
    setConfirming(true);
    try {
      await runtime.finalize(decision);
    } finally {
      setConfirming(false);
    }
  }

  const categoryLabel = labelFor(CATEGORY_LABELS, chips.category.value);
  const edited = chips.category.status === 'edited';
  const categoryAnchor = anchorName(anchorId, 'category');

  return (
    <section
      ref={card}
      class="card record-card"
      aria-labelledby={headingId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div class="record-meta">
        <h2 id={headingId} class="record-title">
          Triage
        </h2>
        <span class="record-state">
          {reviewState(view, runtime?.clock.now() ?? view.finalized?.at ?? view.createdAt)}
        </span>
      </div>
      <div class="record-chips">
        {live && categoryFinal && categoryLabel !== null ? (
          <span class="chip-group chip-group-category">
            <button
              ref={categoryChip}
              type="button"
              class={`chip chip-category is-${chips.category.status}`}
              style={`anchor-name: ${categoryAnchor}`}
              aria-label={`Category: ${categoryLabel}${edited ? ', edited' : ''}. Change category`}
              aria-haspopup="listbox"
              aria-expanded={picker === 'category' ? 'true' : 'false'}
              onClick={() => (picker === 'category' ? closePicker('escape') : openCategory())}
            >
              <span class="chip-text">
                <span class="visually-hidden">Category: </span>
                {categoryLabel}
              </span>
              {edited && (
                <span class="chip-edited" aria-hidden="true">
                  edited
                </span>
              )}
            </button>
            {picker === 'category' && (
              <ValuePicker
                label="Change category"
                options={CATEGORY_OPTIONS}
                current={chips.category.value}
                anchor={categoryAnchor}
                onChoose={chooseCategory}
                onClose={closePicker}
              />
            )}
          </span>
        ) : (
          <Chip name="Category" kind="category" state={chips.category} label={categoryLabel} />
        )}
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
