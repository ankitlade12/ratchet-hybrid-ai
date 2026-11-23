// The draft card (WORK-04; UI-SPEC W11, W12, §18 loading): the title "Draft reply", the draft
// receipt's first line, then the draft itself. Skeleton lines until the first text, the streaming
// text read-only and busy, then an editable draft with "Copy draft" (primary, Mod+Shift+Enter) and
// "Regenerate in cloud". Copy goes through the runtime, which writes the clipboard inside the click,
// finalizes with D-19's strongest reason and records the draft outcome (D-11). Fixture-safe: types
// from the router and the runtime, values only from dependency-free modules; with interactive false
// it draws the same marks with no button, input or tabindex.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { hasMod, isMac, shortcutHint } from '../platform/keyboard.ts';
import { formatTime } from './format.ts';
import { announce } from './live-regions.tsx';
import type { WorkspaceView } from './view-model.ts';
import './receipt.css';
import './draft-card.css';

export type DraftCardProps = {
  view: WorkspaceView;
  runtime: Pick<
    WorkspaceRuntime,
    'adapterKind' | 'clock' | 'copyDraft' | 'regenerateDraft' | 'retryDraft'
  > | null;
  interactive: boolean;
  // The ticket's text was removed from this device after review (D-13).
  purged?: boolean;
};

// The card's state (W11): before the answer, before the first text, streaming, done.
export type DraftCardState =
  | { kind: 'waiting' }
  | { kind: 'starting' }
  | { kind: 'streaming' }
  | { kind: 'done' };

export function draftCardState(view: WorkspaceView): DraftCardState {
  const draft = view.draft;
  if (view.answer === null || view.shown === null) return { kind: 'waiting' };
  if (draft?.done === true) return { kind: 'done' };
  // The draft follows the answer at once (D-09): until its first text, it is starting.
  if (draft === null || draft.text === '') return { kind: 'starting' };
  return { kind: 'streaming' };
}

export type DraftLine = { dot: 'device' | 'cloud' | null; text: string };

// The draft receipt's line 1 (W11): who is drafting or drafted, and why; null when there is no
// draft to name. A scripted draft never passes as a live one (AF-17).
export function draftLine1(view: WorkspaceView, scripted: boolean): DraftLine | null {
  const line = liveLine1(view);
  if (line === null || !scripted) return line;
  return {
    dot: line.dot,
    text: /^(Nano|Gemini)\b/.test(line.text)
      ? `Scripted: ${line.text}`
      : `Scripted: ${line.text.charAt(0).toLowerCase()}${line.text.slice(1)}`,
  };
}

function liveLine1(view: WorkspaceView): DraftLine | null {
  const draft = view.draft;
  const state = draftCardState(view);
  if (state.kind === 'waiting') return null;
  if (draft === null || draft.tier === null) return { dot: null, text: 'Starting the draft…' };
  if (!draft.done) {
    return draft.tier === 'device'
      ? { dot: 'device', text: 'Nano is drafting on this device…' }
      : { dot: 'cloud', text: 'Gemini is drafting in the cloud…' };
  }
  if (draft.tier === 'device') return { dot: 'device', text: 'Drafted by Nano on this device' };
  return { dot: 'cloud', text: 'Drafted by Gemini in the cloud' };
}

// Why "Copy draft" can't run now, or null when it can (W11).
export function copyBlocked(state: DraftCardState, text: string): string | null {
  if (state.kind === 'starting' || state.kind === 'streaming')
    return 'Wait for the draft to finish.';
  if (text.trim() === '') return 'The draft is empty.';
  return null;
}

// Why "Regenerate in cloud" can't run now, or null when it can (W11).
export function regenerateBlocked(state: DraftCardState): string | null {
  if (state.kind === 'starting' || state.kind === 'streaming')
    return 'Wait for the draft to finish.';
  return null;
}

// How long "Copied" replaces the button's label (W11).
export const COPIED_MS = 2_000;

function CheckGlyph() {
  return (
    <svg class="draft-copied-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M2 6.5 4.75 9.25 10 3.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="square"
      />
    </svg>
  );
}

export function DraftCard(props: DraftCardProps) {
  // A new ticket gets a fresh card: its edits and states start over.
  return <Card key={props.view.ticketId} {...props} />;
}

function Card({ view, runtime, interactive, purged = false }: DraftCardProps) {
  const titleId = useId();
  const copyReasonId = useId();
  const regenerateReasonId = useId();
  const card = useRef<HTMLElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const live = interactive && runtime !== null;
  const draft = view.draft;
  const state = draftCardState(view);
  const line1 = draftLine1(view, runtime?.adapterKind === 'scripted');
  // The agent's edits to the finished draft; null while unchanged.
  const [edited, setEdited] = useState<string | null>(null);
  const [copiedUntil, setCopiedUntil] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const text = edited ?? draft?.text ?? '';
  const copyReason = copyBlocked(state, text);
  const regenerateReason = regenerateBlocked(state);
  // One reason line when both buttons wait for the same thing.
  const regenerateReasonRef =
    regenerateReason === null
      ? undefined
      : regenerateReason === copyReason
        ? copyReasonId
        : regenerateReasonId;

  // A new draft (a Regenerate, a Retry, a new revision) replaces the agent's edits.
  const startedAt = draft?.startedAt ?? null;
  useEffect(() => {
    setEdited(null);
  }, [startedAt]);

  // "Draft ready." once a draft streaming here finishes (§15.4); a reopened one stays quiet.
  const previous = useRef(state.kind);
  useEffect(() => {
    if (live && state.kind === 'done' && previous.current !== 'done') announce('Draft ready.');
    previous.current = state.kind;
  }, [state.kind]);

  // While the draft streams, its newest text stays in view.
  useEffect(() => {
    const element = editor.current;
    if (element !== null && state.kind === 'streaming') element.scrollTop = element.scrollHeight;
  }, [draft?.text]);

  // "Copied" for 2 s, then the label again.
  useEffect(() => {
    if (copiedUntil === null) return;
    const timer = setTimeout(() => setCopiedUntil(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copiedUntil]);

  function copy() {
    if (runtime === null || copyReason !== null || busy) return;
    setBusy(true);
    // Synchronously inside the click: the runtime writes the clipboard before anything else.
    void runtime
      .copyDraft(text)
      .then((copied) => {
        if (!copied) return;
        setCopiedUntil(runtime.clock.now() + COPIED_MS);
        announce('Draft copied.');
      })
      .finally(() => setBusy(false));
  }

  function regenerate() {
    if (runtime === null || regenerateReason !== null) return;
    void runtime.regenerateDraft();
  }

  // Mod+Shift+Enter copies from anywhere in the Workspace once the draft is done (§15.1).
  const onKey = useRef<(event: KeyboardEvent) => void>(() => {});
  onKey.current = (event) => {
    if (event.key !== 'Enter' || !event.shiftKey || event.altKey || !hasMod(event)) return;
    if (event.repeat || event.isComposing || state.kind !== 'done') return;
    event.preventDefault();
    copy();
  };
  useEffect(() => {
    if (!live) return;
    const listener = (event: KeyboardEvent) => onKey.current(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, [live]);

  const meta =
    view.copies.length > 0
      ? `Copied ${formatTime(view.copies.at(-1)?.at ?? 0, runtime?.clock.now() ?? view.createdAt)}`
      : edited !== null
        ? 'Edited'
        : null;
  const copied = copiedUntil !== null;

  return (
    <section
      ref={card}
      class="card draft-card"
      aria-labelledby={titleId}
      tabIndex={live ? -1 : undefined}
      data-ticket-region=""
    >
      <h2 id={titleId} class="card-title">
        Draft reply
      </h2>
      {line1 !== null && (
        <div class="draft-receipt">
          <p class={`receipt-line receipt-who${line1.dot === null ? '' : ` is-${line1.dot}`}`}>
            {line1.dot !== null && <span class="receipt-dot" aria-hidden="true" />}
            <span>{line1.text}</span>
          </p>
        </div>
      )}
      {purged ? (
        <p class="draft-note">Draft removed from this device after review.</p>
      ) : state.kind === 'waiting' ? (
        <p class="draft-note">The draft starts after triage.</p>
      ) : state.kind === 'starting' ? (
        <div class="draft-skeleton" aria-hidden="true">
          <span class="skeleton-line" />
          <span class="skeleton-line" />
          <span class="skeleton-line" />
        </div>
      ) : !live ? (
        <div class="draft-text">{text}</div>
      ) : (
        <textarea
          ref={editor}
          class="draft-editor"
          aria-label="Draft reply"
          value={text}
          readOnly={state.kind !== 'done'}
          aria-readonly={state.kind === 'done' ? undefined : 'true'}
          aria-busy={state.kind === 'streaming' ? 'true' : undefined}
          spellcheck
          onInput={(event) => {
            const next = event.currentTarget.value;
            setEdited(next === draft?.text ? null : next);
          }}
          onKeyDown={(event) => {
            // Esc leaves the editor for the card, where the letter keys work (§15.1).
            if (event.key === 'Escape') {
              event.preventDefault();
              card.current?.focus();
            }
          }}
        />
      )}
      {live && !purged && state.kind !== 'waiting' && (
        <>
          <div class="draft-actions">
            <button
              type="button"
              class="button button-primary"
              aria-disabled={copyReason === null ? undefined : 'true'}
              aria-describedby={copyReason === null ? undefined : copyReasonId}
              aria-busy={busy ? 'true' : undefined}
              aria-keyshortcuts={isMac() ? 'Meta+Shift+Enter' : 'Control+Shift+Enter'}
              onClick={copy}
            >
              {copied ? (
                <>
                  <CheckGlyph />
                  Copied
                </>
              ) : (
                <>
                  Copy draft <kbd>{shortcutHint('copy')}</kbd>
                </>
              )}
            </button>
            <button
              type="button"
              class="button button-secondary"
              aria-disabled={regenerateReason === null ? undefined : 'true'}
              aria-describedby={regenerateReasonRef}
              onClick={regenerate}
            >
              Regenerate in cloud
            </button>
            {meta !== null && <span class="draft-meta">{meta}</span>}
          </div>
          {copyReason !== null && (
            <p id={copyReasonId} class="disabled-reason">
              {copyReason}
            </p>
          )}
          {regenerateReason !== null && regenerateReason !== copyReason && (
            <p id={regenerateReasonId} class="disabled-reason">
              {regenerateReason}
            </p>
          )}
        </>
      )}
    </section>
  );
}
