// The record card (WORK-01 to WORK-03, WORK-05; UI-SPEC W6, W9, W12): the meta row, the category
// chip, the urgency chip with the sentiment tag, the four field rows, ticket notes, the receipt and
// the Confirm row. Chips are printed marks: skeletons, then provisional outlines while streaming,
// ink when final, "edited" after a correction, struck through and removed when retracted. One click
// or one key changes a chip or a field, and every change and Confirm builds its decision through
// finalize-actions, the card's only way to runtime.finalize; changing a chip never re-runs triage.
// Fixture-safe: types from the router and the runtime, values only from dependency-free modules;
// with interactive false it draws the same marks with no button, picker, input or tabindex.
import type { FieldKey, Urgency } from '@ratchet/router';
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { ExcludeOutcome } from '../app/bank-actions.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { reportFailure } from '../platform/errors.ts';
import { shortcutHint } from '../platform/keyboard.ts';
import {
  confirmDecision,
  correctionDecision,
  needsUrgencyChoice,
  shownUrgency,
} from './finalize-actions.ts';
import { InlineConfirm } from './inline-confirm.tsx';
import { isTextField, type TicketKeyAction, ticketKeyAction } from './keys.ts';
import {
  CATEGORY_DESCRIPTIONS,
  CATEGORY_KEYCAPS,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  FIELD_LABELS,
  labelFor,
  SENTIMENT_LABELS,
  URGENCY_DESCRIPTIONS,
  URGENCY_LABELS,
} from './labels.ts';
import { announce } from './live-regions.tsx';
import { Receipt } from './receipt.tsx';
import { localOnlyNote } from './receipt-text.ts';
import {
  bankNote,
  EXCLUDE_COPY,
  fieldName,
  metaText,
  noAnswerBlock,
  urgencyChip,
} from './record-text.ts';
import { reviewItemFromEvent, reviewLines } from './review-items.ts';
import { TermHelp } from './term-help.tsx';
import { type PickerClose, type PickerOption, ValuePicker } from './value-picker.tsx';
import type { ChipState, WorkspaceView } from './view-model.ts';
import './record-card.css';

export type RecordCardProps = {
  view: WorkspaceView;
  runtime: Pick<
    WorkspaceRuntime,
    | 'adapterKind'
    | 'policy'
    | 'finalize'
    | 'clock'
    | 'retriage'
    | 'newTicket'
    | 'stores'
    | 'versionKeys'
    | 'availability'
    | 'db'
  > | null;
  interactive: boolean;
  // Why triage trust last restarted, for the practice meter's n=0 line (W10, W18).
  resetCause?: string | null;
  // Keeps this ticket's example out of the example bank (D-18); with it, a ticket that joined the
  // bank offers "Exclude from example bank".
  onExclude?: () => Promise<ExcludeOutcome>;
  // The Local-only block's "Turn off Local only and start over" (W6, plan 03-13): the Workspace
  // turns the switch off and puts the same text back in the paste well, untriaged.
  onStartOver?: () => void;
};

const FIELD_ORDER = ['order_id', 'product', 'customer_name', 'amount'] as const;

const CATEGORY_OPTIONS: readonly PickerOption[] = CATEGORY_ORDER.map((value) => ({
  value,
  label: CATEGORY_LABELS[value],
  description: CATEGORY_DESCRIPTIONS[value],
  keycap: CATEGORY_KEYCAPS[value],
}));

const URGENCY_OPTIONS: readonly PickerOption[] = (['low', 'medium', 'high'] as const).map(
  (value, index) => ({
    value,
    label: URGENCY_LABELS[value],
    description: URGENCY_DESCRIPTIONS[value],
    keycap: String(index + 1),
  }),
);

type Picker = { kind: 'category' } | { kind: 'urgency'; confirm: boolean } | null;
type ChipKind = 'category' | 'urgency';

// A dashed ident for CSS anchor positioning from a Preact useId value.
function anchorName(id: string, chip: ChipKind): string {
  return `--${id.replace(/[^A-Za-z0-9_-]/g, '')}-${chip}`;
}

// --dur-base in milliseconds, as the stylesheet sets it (0 under reduced motion).
function durBaseMs(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--dur-base').trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return 200;
  return raw.endsWith('ms') ? value : raw.endsWith('s') ? value * 1000 : value;
}

// A retracted chip shows struck through for --dur-base, then gives way to its skeleton (§9.2, §16).
function useStillStruck(state: ChipState): boolean {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    setGone(false);
    if (state.status !== 'retracted') return;
    const timer = setTimeout(() => setGone(true), durBaseMs());
    return () => clearTimeout(timer);
  }, [state.status, state.value]);
  return state.status === 'retracted' && !gone;
}

function Skeleton({ kind }: { kind: ChipKind }) {
  return <span class={`chip chip-${kind} is-skeleton`} aria-hidden="true" />;
}

// A chip that opens no picker: a skeleton, a provisional or struck-through mark while streaming, or
// the final mark in fixture mode.
function ChipMark(props: {
  name: string;
  kind: ChipKind;
  state: ChipState;
  label: string | null;
  tone?: string;
  edited?: boolean;
  caption?: string | null;
  // The term help that follows the caption (UI-SPEC §9.13), drawn without a control here.
  help?: boolean;
}) {
  const { name, kind, state, label } = props;
  const struck = useStillStruck(state);
  if (state.status === 'skeleton' || label === null || (state.status === 'retracted' && !struck)) {
    return <Skeleton kind={kind} />;
  }
  const provisional = state.status === 'provisional';
  const caption = provisional ? 'provisional' : (props.caption ?? null);
  return (
    <span class={`chip-group chip-group-${kind}`}>
      <span class={`chip chip-${kind} is-${state.status}${props.tone ?? ''}`}>
        <span class="visually-hidden">{`${name}: `}</span>
        {label}
        {provisional && <span class="visually-hidden">, provisional</span>}
        {props.edited === true && <span class="chip-edited">edited</span>}
      </span>
      {caption !== null && (
        <Caption
          text={caption}
          hidden={provisional}
          help={
            props.help === true && !provisional ? (
              <TermHelp term="Urgency check" interactive={false} />
            ) : null
          }
        />
      )}
    </span>
  );
}

// A chip's caption with the "?" that explains it kept on the caption's last line, beside its last
// word (§9.13), as receipt lines keep theirs. With an id, the chip's description reads the caption
// from its two parts (`${id}-head` and `${id}-tail`), so the "?" is never part of it.
function Caption(props: {
  text: string;
  help: ComponentChildren | null;
  id?: string;
  hidden?: boolean;
}) {
  const { text, help, id } = props;
  const hidden = props.hidden === true ? 'true' : undefined;
  if (help === null) {
    return (
      <span id={id} class="chip-caption" aria-hidden={hidden}>
        {text}
      </span>
    );
  }
  const cut = text.lastIndexOf(' ') + 1;
  return (
    <span class="chip-caption">
      <span id={id === undefined ? undefined : `${id}-head`}>{text.slice(0, cut)}</span>
      <span class="chip-caption-keep">
        <span id={id === undefined ? undefined : `${id}-tail`}>{text.slice(cut)}</span>
        {help}
      </span>
    </span>
  );
}

// W6's ticket note for this ticket's cloud double-check that came back different: what the cloud
// says for each part that differs, against what the card shows now, the agent's decision once there
// is one, so a chip already set to the cloud's value is no longer asked for (code review B IN-05).
// The chips stay as shown (D-24).
export function doubleCheckNote(view: WorkspaceView): string | null {
  const check = view.checks.shadow;
  if (check?.state !== 'done' || check.result !== 'changed' || check.answer === null) return null;
  const now = { ...view, shown: view.finalized?.label ?? view.shown };
  const item = reviewItemFromEvent(
    {
      v: 1,
      ticketId: view.ticketId,
      seq: 0,
      at: 0,
      type: 'check.done',
      kind: 'shadow',
      result: 'changed',
      answer: check.answer,
      urgency: null,
    },
    now,
    false,
  );
  if (item === null) return null;
  const { lines } = reviewLines(item, Number.POSITIVE_INFINITY);
  if (lines.length === 0) return null;
  const says = lines.map((line) => `${line.part} ${line.cloud} (shown: ${line.shown})`).join(', ');
  return `the cloud says ${says}. If the cloud is right, change the chip.`;
}

// UI-SPEC §9.4: sentiment is shown, never used, so it is a tag that is never focusable and invites
// no editing.
function SentimentTag({ state }: { state: ChipState }) {
  const label = labelFor(SENTIMENT_LABELS, state.value);
  if (state.status === 'skeleton' || state.status === 'retracted' || label === null) {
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

export function RecordCard(props: RecordCardProps) {
  // A new ticket gets a fresh card: its picker, editor, explainer and focus start over.
  return <Card key={props.view.ticketId} {...props} />;
}

// Exclude from the example bank: the text button, its inline confirm, the exclusion under way, or
// E11 after one that couldn't be written.
type Excluding = 'idle' | 'confirming' | 'busy' | 'failed';

function Card({
  view,
  runtime,
  interactive,
  resetCause = null,
  onExclude,
  onStartOver,
}: RecordCardProps) {
  const headingId = useId();
  const reasonId = useId();
  const confirmHintId = useId();
  const urgencyCaptionId = useId();
  const fieldHintId = useId();
  const anchorId = useId();
  const card = useRef<HTMLElement>(null);
  const chipRefs = {
    category: useRef<HTMLButtonElement>(null),
    urgency: useRef<HTMLButtonElement>(null),
  };
  const fieldRefs = useRef<Partial<Record<FieldKey, HTMLButtonElement | null>>>({});
  // The field whose button takes focus when it renders again after its editor closes.
  const refocus = useRef<FieldKey | null>(null);
  const [picker, setPicker] = useState<Picker>(null);
  const [editing, setEditing] = useState<FieldKey | null>(null);
  const [explainerOpen, setExplainerOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [roving, setRoving] = useState<ChipKind>('category');
  const [excluding, setExcluding] = useState<Excluding>('idle');
  const excludeButton = useRef<HTMLButtonElement>(null);
  const { chips } = view;
  const live = interactive && runtime !== null;
  const answered = view.status === 'answered' && view.shown !== null;
  const block = noAnswerBlock(view);
  const urgency = urgencyChip(view);
  const meta = metaText(view, runtime?.clock.now() ?? view.finalized?.at ?? view.createdAt);
  const note = bankNote(view);
  const differs = doubleCheckNote(view);
  // W14: Local only turned on mid-ticket, with what was sent before (D-23).
  const localNote = localOnlyNote(view, runtime?.clock.now() ?? view.localOnlySince ?? 0);
  const localCut = localNote === null ? 0 : localNote.indexOf('. ') + 1;
  // Whenever the urgency isn't as answered, its caption ends with the check's explainer (§9.13).
  const urgencyHelp = view.urgencyState !== 'as_answered';
  const urgencyDescribedBy = urgencyHelp
    ? `${urgencyCaptionId}-head ${urgencyCaptionId}-tail`
    : urgencyCaptionId;
  const final = (state: ChipState) => state.status === 'final' || state.status === 'edited';
  const changeable = live && answered && block === null;
  // Once the ticket has joined the example bank, and while its example is still in it (W6).
  const canExclude = live && onExclude !== undefined && note === null && view.bank.inBank;

  async function exclude() {
    if (onExclude === undefined) return;
    setExcluding('busy');
    const outcome = await onExclude();
    setExcluding(outcome === 'failed' ? 'failed' : 'idle');
    // The button gave way to "Kept out of the example bank": focus stays on the card. One that
    // couldn't be written comes back beside its note, and focus with it (code review B WR-10).
    if (outcome === 'excluded') card.current?.focus();
    else requestAnimationFrame(() => excludeButton.current?.focus());
  }

  function keepExample() {
    setExcluding('idle');
    // The text button comes back on the next render; focus returns to it.
    requestAnimationFrame(() => excludeButton.current?.focus());
  }

  // UI-SPEC §15.2: triage moves focus to the record card when a new ticket's card first renders;
  // a handoff never takes focus from a text field.
  useEffect(() => {
    if (!live) return;
    if (view.source.kind === 'handoff' && isTextField(document.activeElement as HTMLElement))
      return;
    card.current?.focus();
  }, []);

  // §15.4's "The ticket is waiting": said once, when this ticket starts waiting for a connection
  // (code review B WR-06).
  const waiting = live && block?.kind === 'waiting';
  const saidWaiting = useRef(false);
  useEffect(() => {
    if (!waiting || saidWaiting.current) return;
    saidWaiting.current = true;
    announce('Ticket saved. It waits for a connection.');
  }, [waiting]);

  // E10: an internal error shows only as a ticket note; its name and where go to the console.
  const logged = useRef(0);
  useEffect(() => {
    if (!live) return;
    for (const bug of view.bugs.slice(logged.current)) reportFailure(bug.where, { name: bug.name });
    logged.current = view.bugs.length;
  }, [view.bugs.length]);

  // When Confirm gives way to the meta row's state, focus stays on the card instead of the page.
  useEffect(() => {
    if (!live || view.finalized === null) return;
    const active = document.activeElement;
    if (active === null || active === document.body) card.current?.focus();
  }, [view.finalized !== null]);

  function focusChip(kind: ChipKind) {
    setRoving(kind);
    chipRefs[kind].current?.focus();
  }

  // Said only once the decision is recorded: a finalize that failed shows its ticket note instead
  // (code review B WR-09).
  async function send(decision: ReturnType<typeof correctionDecision>, message: string) {
    if (runtime === null || decision === null) return;
    if (await runtime.finalize(decision)) announce(message);
  }

  async function confirmWith(chosen: Urgency | null) {
    if (runtime === null || confirming) return;
    const decision = confirmDecision(view, chosen, runtime.clock.now());
    if (decision === null) return;
    setConfirming(true);
    try {
      await send(decision, 'Triage confirmed.');
    } finally {
      setConfirming(false);
    }
  }

  // "Confirm triage": while urgency is pending or unverified it asks for the urgency first (D-19).
  function confirm() {
    if (!changeable || view.finalized !== null) return;
    if (needsUrgencyChoice(view)) {
      setPicker({ kind: 'urgency', confirm: true });
      return;
    }
    void confirmWith(null);
  }

  function openPicker(kind: ChipKind) {
    if (!changeable || !final(chips[kind])) return;
    setEditing(null);
    setPicker(kind === 'category' ? { kind } : { kind, confirm: false });
  }

  function closePicker(how: PickerClose) {
    const kind = picker?.kind;
    setPicker(null);
    if (how === 'escape' && kind !== undefined) focusChip(kind);
  }

  function choose(kind: ChipKind, value: string) {
    const forConfirm = picker?.kind === 'urgency' && picker.confirm;
    setPicker(null);
    focusChip(kind);
    if (runtime === null) return;
    if (forConfirm) {
      void confirmWith(value as Urgency);
      return;
    }
    const decision = correctionDecision(view, { key: kind, value }, runtime.clock.now());
    void send(
      decision,
      kind === 'category'
        ? `Category changed to ${labelFor(CATEGORY_LABELS, value)}.`
        : `Urgency set to ${labelFor(URGENCY_LABELS, value)}.`,
    );
  }

  function applyField(key: FieldKey, value: string) {
    setEditing(null);
    refocus.current = key;
    if (runtime === null) return;
    const decision = correctionDecision(view, { key, value }, runtime.clock.now());
    const cleared = value.trim() === '';
    void send(
      decision,
      cleared
        ? `${FIELD_LABELS[key]} cleared.`
        : `${FIELD_LABELS[key]} changed to ${value.trim()}.`,
    );
  }

  function cancelField(key: FieldKey, returnFocus: boolean) {
    setEditing(null);
    if (returnFocus) refocus.current = key;
  }

  function act(action: TicketKeyAction): boolean {
    switch (action) {
      case 'change-category':
      case 'change-urgency': {
        const kind = action === 'change-category' ? 'category' : 'urgency';
        if (!changeable || !final(chips[kind])) return false;
        openPicker(kind);
        return true;
      }
      case 'edit-fields':
        if (!changeable) return false;
        setPicker(null);
        setEditing('order_id');
        return true;
      case 'toggle-explainer':
        setExplainerOpen((open) => !open);
        return true;
      case 'new-ticket':
        runtime?.newTicket();
        return true;
      case 'confirm':
        if (!changeable || view.finalized !== null) return false;
        confirm();
        return true;
    }
  }

  // The keys listen on the document, so Alt+Enter works anywhere in the Workspace; letter keys act
  // only from the ticket region (UI-SPEC §15.1). An open picker keeps its keys to itself.
  const onKey = useRef<(event: KeyboardEvent) => void>(() => {});
  onKey.current = (event) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const action = ticketKeyAction(event, {
      focus: target?.closest('[data-ticket-region]') ? 'ticket' : 'workspace',
      inTextField: isTextField(target),
      hasTicket: true,
      answered,
    });
    if (action !== null && act(action)) event.preventDefault();
  };
  useEffect(() => {
    if (!live) return;
    const listener = (event: KeyboardEvent) => onKey.current(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, [live]);

  // ← → move between the two chips (a roving tabindex).
  function onChipKey(kind: ChipKind, event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    focusChip(kind === 'category' ? 'urgency' : 'category');
  }

  function chipButton(kind: ChipKind, ariaLabel: string, content: ComponentChildren) {
    const anchor = anchorName(anchorId, kind);
    const state = chips[kind];
    const tone = kind === 'urgency' && urgency !== null ? ` tone-${urgency.tone}` : '';
    const open = picker?.kind === kind;
    return (
      <>
        <button
          ref={chipRefs[kind]}
          type="button"
          class={`chip chip-${kind} chip-button is-${state.status}${tone}`}
          style={`anchor-name: ${anchor}`}
          tabIndex={roving === kind ? 0 : -1}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open ? 'true' : 'false'}
          aria-describedby={kind === 'urgency' && urgency?.caption ? urgencyDescribedBy : undefined}
          onClick={() => (open ? closePicker('escape') : openPicker(kind))}
          onKeyDown={(event) => onChipKey(kind, event)}
          onFocus={() => setRoving(kind)}
        >
          {content}
        </button>
        {open && (
          <ValuePicker
            label={kind === 'category' ? 'Change category' : 'Change urgency'}
            options={kind === 'category' ? CATEGORY_OPTIONS : URGENCY_OPTIONS}
            current={kind === 'category' ? state.value : shownUrgency(view)}
            initial={picker?.kind === 'urgency' && picker.confirm ? 'high' : null}
            anchor={anchor}
            onChoose={(value) => choose(kind, value)}
            onClose={closePicker}
          />
        )}
      </>
    );
  }

  function categoryChip() {
    const label = labelFor(CATEGORY_LABELS, chips.category.value);
    const edited = chips.category.status === 'edited';
    if (!changeable || !final(chips.category) || label === null) {
      return (
        <ChipMark
          name="Category"
          kind="category"
          state={chips.category}
          label={label}
          edited={edited}
        />
      );
    }
    return (
      <span class="chip-group chip-group-category">
        {chipButton(
          'category',
          `Category: ${label}${edited ? ', edited' : ''}. Change category`,
          <>
            <span class="chip-text">
              <span class="visually-hidden">Category: </span>
              {label}
            </span>
            {edited && (
              <span class="chip-edited" aria-hidden="true">
                edited
              </span>
            )}
          </>,
        )}
      </span>
    );
  }

  function urgencyChipView() {
    // The agent's own urgency is marked edited; a fail-safe High is not.
    const edited = chips.urgency.status === 'edited' && view.urgencyState === 'agent_confirmed';
    if (urgency === null || !final(chips.urgency)) {
      return (
        <ChipMark
          name="Urgency"
          kind="urgency"
          state={chips.urgency}
          label={labelFor(URGENCY_LABELS, chips.urgency.value)}
        />
      );
    }
    if (!changeable) {
      return (
        <ChipMark
          name="Urgency"
          kind="urgency"
          state={chips.urgency}
          label={urgency.label}
          tone={` tone-${urgency.tone}`}
          edited={edited}
          caption={urgency.caption}
          help={view.urgencyState !== 'as_answered'}
        />
      );
    }
    return (
      <span class="chip-group chip-group-urgency">
        {chipButton(
          'urgency',
          `Urgency: ${urgency.spoken}${edited ? ', edited' : ''}. Change urgency`,
          <>
            <span class="chip-text">{urgency.label}</span>
            {edited && (
              <span class="chip-edited" aria-hidden="true">
                edited
              </span>
            )}
          </>,
        )}
        {urgency.caption !== null && (
          <Caption
            id={urgencyCaptionId}
            text={urgency.caption}
            help={urgencyHelp ? <TermHelp term="Urgency check" interactive={live} /> : null}
          />
        )}
      </span>
    );
  }

  function fieldRow(key: FieldKey) {
    const value = view.fields?.[key];
    const edited =
      view.finalized !== null &&
      view.shown !== null &&
      value !== undefined &&
      value !== view.shown[key];
    let content: ComponentChildren;
    if (value === undefined) {
      content = <span class="skeleton-bar" aria-hidden="true" />;
    } else if (editing === key && changeable) {
      content = (
        <FieldEditor
          label={FIELD_LABELS[key]}
          value={value}
          hintId={fieldHintId}
          onApply={(next) => applyField(key, next)}
          onCancel={(returnFocus) => cancelField(key, returnFocus)}
        />
      );
    } else if (changeable) {
      content = (
        <button
          ref={(element) => {
            fieldRefs.current[key] = element;
            if (element !== null && refocus.current === key) {
              refocus.current = null;
              element.focus();
            }
          }}
          type="button"
          class="field-value"
          aria-label={fieldName(key, value)}
          onClick={() => {
            setPicker(null);
            setEditing(key);
          }}
        >
          {value === '' ? <span class="field-empty">Not in ticket</span> : value}
        </button>
      );
    } else {
      content = value === '' ? <span class="field-empty">Not in ticket</span> : value;
    }
    return (
      <div class="field-row" key={key}>
        <dt>{FIELD_LABELS[key]}</dt>
        <dd>
          {content}
          {edited && editing !== key && <span class="field-edited">edited</span>}
        </dd>
      </div>
    );
  }

  const confirmHint = shortcutHint('confirm');
  const askUrgency = answered && needsUrgencyChoice(view);
  const confirmReason = answered ? null : 'Wait for the answer.';
  const describedBy = [confirmReason === null ? null : reasonId, askUrgency ? confirmHintId : null]
    .filter((id) => id !== null)
    .join(' ');

  return (
    <section
      ref={card}
      class="card record-card"
      aria-labelledby={headingId}
      tabIndex={live ? -1 : undefined}
      data-ticket-region=""
    >
      <div class="record-meta">
        <h2 id={headingId} class="record-title">
          Triage
        </h2>
        <span class="record-state">{meta.review}</span>
        {meta.copied !== null && <span class="record-state">{meta.copied}</span>}
        {view.source.kind === 'sample' && <span class="tag">Sample</span>}
        {view.localOnly && <span class="tag">Local only</span>}
        {note !== null && <span class="record-meta-note">{note}</span>}
        {canExclude && (excluding === 'idle' || excluding === 'failed') && (
          <span class="record-meta-note record-meta-action">
            <button
              ref={excludeButton}
              type="button"
              class="text-button"
              onClick={() => setExcluding('confirming')}
            >
              Exclude from example bank
            </button>
            <TermHelp term="Example bank" />
          </span>
        )}
      </div>
      {canExclude && (excluding === 'confirming' || excluding === 'busy') && (
        <InlineConfirm
          question={EXCLUDE_COPY.question}
          confirm={EXCLUDE_COPY.confirm}
          keep={EXCLUDE_COPY.keep}
          busy={excluding === 'busy'}
          onConfirm={() => void exclude()}
          onKeep={keepExample}
        />
      )}
      {canExclude && excluding === 'failed' && (
        <div class="ticket-note is-caution" role="status">
          <p>{EXCLUDE_COPY.failed}</p>
          <button type="button" class="text-button" onClick={() => setExcluding('confirming')}>
            Try again
          </button>
        </div>
      )}
      {block !== null && (
        <div class={`no-answer is-${block.tone}`}>
          <p class="no-answer-title">{block.title}</p>
          <p class="no-answer-body">{block.body}</p>
          {live &&
            block.action !== null &&
            (block.action.does !== 'start-over' || onStartOver !== undefined) && (
              <button
                type="button"
                class={block.action.style === 'text' ? 'text-button' : 'button button-secondary'}
                onClick={() => {
                  const does = block.action?.does;
                  if (does === 'reload') location.reload();
                  else if (does === 'start-over') onStartOver?.();
                  else void runtime?.retriage();
                }}
              >
                {block.action.label}
              </button>
            )}
        </div>
      )}
      {(view.status === 'streaming' || view.status === 'answered') && (
        <>
          <div class="record-chips">
            {categoryChip()}
            <div class="chip-row">
              {urgencyChipView()}
              <SentimentTag state={chips.sentiment} />
            </div>
          </div>
          <dl class="record-fields">{FIELD_ORDER.map(fieldRow)}</dl>
        </>
      )}
      {differs !== null && (
        <div class="ticket-note is-caution">
          <p class="ticket-note-text">
            <strong>Cloud double-check differs:</strong> {differs}
          </p>
        </div>
      )}
      {localNote !== null && (
        <div class="ticket-note is-neutral" role="status">
          <p>
            <strong>{localNote.slice(0, localCut)}</strong>
            {localNote.slice(localCut)}
          </p>
        </div>
      )}
      {view.bugs.length > 0 && (
        <div class="ticket-note is-caution" role="status">
          <p>Ratchet hit an internal error on this ticket. Start a new ticket to try again.</p>
          {live && (
            <button
              type="button"
              class="button button-secondary"
              onClick={() => runtime?.newTicket()}
            >
              Start a new ticket
            </button>
          )}
        </div>
      )}
      <Receipt
        view={view}
        runtime={runtime}
        explainerOpen={explainerOpen}
        onToggleExplainer={() => setExplainerOpen((open) => !open)}
        interactive={interactive}
        resetCause={resetCause}
      />
      {live && view.finalized === null && block === null && (
        <div class="confirm-row">
          <button
            type="button"
            class="button button-secondary"
            aria-disabled={confirmReason === null ? undefined : 'true'}
            aria-describedby={describedBy === '' ? undefined : describedBy}
            aria-busy={confirming ? 'true' : undefined}
            aria-keyshortcuts="Alt+Enter"
            onClick={confirm}
          >
            Confirm triage <kbd>{confirmHint}</kbd>
          </button>
          {confirmReason !== null && (
            <p id={reasonId} class="disabled-reason">
              {confirmReason}
            </p>
          )}
          {askUrgency && (
            <p id={confirmHintId} class="confirm-hint">
              Confirm asks you to choose the urgency first.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

// The field editor (§9.5): a single-line input, prefilled; Enter applies, Esc or blur cancels.
function FieldEditor(props: {
  label: string;
  value: string;
  hintId: string;
  onApply(value: string): void;
  onCancel(returnFocus: boolean): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  function finish(apply: boolean, returnFocus: boolean) {
    if (done.current) return;
    done.current = true;
    if (apply) props.onApply(input.current?.value ?? props.value);
    else props.onCancel(returnFocus);
  }
  return (
    <span class="field-editor">
      <input
        ref={input}
        type="text"
        class="field-input"
        // A value read from the ticket: never spellchecked, so Enhanced spell check never sends it
        // (code review B WR-03).
        spellcheck={false}
        defaultValue={props.value}
        aria-label={props.label}
        aria-describedby={props.hintId}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            finish(true, true);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            finish(false, true);
          }
        }}
        onBlur={() => finish(false, false)}
      />
      <span id={props.hintId} class="field-hint">
        Enter to apply · Esc to cancel
      </span>
    </span>
  );
}
