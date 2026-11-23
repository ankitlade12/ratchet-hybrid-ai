// The draft card (WORK-04; UI-SPEC W11, W12, §18 loading and partial): the title "Draft reply", the
// draft receipt (who drafted it, where its text went, Nano's draft trust beside a small whisker) with
// "Explain this draft", then the draft itself. Skeleton lines until the first text, the streaming
// text read-only and busy, then an editable draft with its unfilled placeholders marked, the draft
// check 150 ms after each edit (D-12), "Copy draft" (primary, Mod+Shift+Enter) and "Regenerate in
// cloud". Copying a flagged draft takes the one "Copy anyway" acknowledgment, which holds until the
// flags change; a Regenerate over the agent's edits asks first. The agent's edits are kept on the
// ticket's row, debounced (D-02). When the clipboard refuses the text, the draft is selected and a
// copy of the whole of it by hand counts as Copy. A draft that couldn't run says why, with "Retry
// draft"; one that stopped when Ratchet closed offers "Restart draft". Copy goes through the
// runtime, which writes the clipboard inside the click, keeps the Copy on the ticket's row,
// finalizes with D-19's strongest reason and records the draft outcome (D-11). Fixture-safe: types
// from the router and the runtime, values only from dependency-free modules; with interactive false
// it draws the same marks with no button, input or tabindex.
import type { ReasonCode, TrustSnapshot } from '@ratchet/router';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { POLICY } from '../../../../packages/router/src/policy.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import type { ShellView } from '../app/shell-state.ts';
import { reportFailure } from '../platform/errors.ts';
import { hasMod, isMac, shortcutHint } from '../platform/keyboard.ts';
import { copyQuestion, type DraftFlag, draftFlags, flagLabel, flagsKey } from './draft-check.ts';
import { DraftEditor, MarkedText } from './draft-editor.tsx';
import { draftExplain, draftReceiptLines, draftSentence } from './draft-text.ts';
import { recordPolicy } from './explain-text.ts';
import { formatNeeded, formatTime } from './format.ts';
import { InlineConfirm } from './inline-confirm.tsx';
import { announce } from './live-regions.tsx';
import { cloudBlocked } from './strip-items.ts';
import { TermHelp } from './term-help.tsx';
import { TrustWhisker } from './trust-whisker.tsx';
import { TrustWords } from './trust-words.tsx';
import type { WorkspaceView } from './view-model.ts';

export { type DraftLine, draftLine1 } from './draft-text.ts';

import './receipt.css';
import './draft-card.css';

// What the shell knows now about the connection and the cloud (W1), for Regenerate's reasons.
export type DraftCloudState = {
  online: boolean;
  appCheckBlocked: boolean;
  busy: boolean;
  paused: boolean;
};

const CLOUD_OPEN: DraftCloudState = {
  online: true,
  appCheckBlocked: false,
  busy: false,
  paused: false,
};

// The shell's state as Regenerate reads it: blocked whenever the strip says "Cloud blocked", an App
// Check that never loaded after an offline boot included (D-44; code review B WR-05).
export function draftCloud(shell: ShellView): DraftCloudState {
  return { online: shell.online, ...shell.cloud, appCheckBlocked: cloudBlocked(shell) };
}

export type DraftCardProps = {
  view: WorkspaceView;
  runtime: Pick<
    WorkspaceRuntime,
    | 'adapterKind'
    | 'clock'
    | 'copyDraft'
    | 'regenerateDraft'
    | 'retryDraft'
    | 'editDraft'
    | 'draftEditFailed'
    | 'copiedByHand'
    | 'stores'
    | 'versionKeys'
    | 'policy'
    | 'availability'
  > | null;
  // Fixture mode is interactive false: the same card with no focusable control, and nothing read
  // from the runtime's stores (the front door's docked panel, plan 03-14). Defaults to true.
  interactive?: boolean;
  // The ticket's text was removed from this device after review (D-13).
  purged?: boolean;
  cloud?: DraftCloudState;
  // Fixture mode (no runtime): the draft trust a live card would read (W11 line 3).
  trust?: Pick<TrustSnapshot, 'bound' | 'n' | 'agree'> | null;
};

// The card's state (W11): before the answer, before the first text, streaming, done, a draft that
// couldn't run, one that stopped before it finished, and one removed after review.
export type DraftCardState =
  | { kind: 'waiting' }
  | { kind: 'starting' }
  | { kind: 'streaming' }
  | { kind: 'done' }
  | { kind: 'unavailable'; reason: ReasonCode }
  | { kind: 'interrupted'; started: boolean }
  | { kind: 'removed' };

export function draftCardState(view: WorkspaceView, purged = false): DraftCardState {
  if (purged) return { kind: 'removed' };
  const draft = view.draft;
  if (view.answer === null || view.shown === null) return { kind: 'waiting' };
  if (draft?.done === true) return { kind: 'done' };
  if (draft !== null && draft.unavailable !== null) {
    return { kind: 'unavailable', reason: draft.unavailable };
  }
  if (draft?.interrupted === true)
    return { kind: 'interrupted', started: draft.startedAt !== null };
  // The draft follows the answer at once (D-09): until its first text, it is starting.
  if (draft === null || draft.text === '') return { kind: 'starting' };
  return { kind: 'streaming' };
}

// A draft that couldn't run (W11): the notice's title and reason, and why "Retry draft" can't help
// when it can't. Offline or Local only, Nano was the only way to draft; the cloud's failures say so.
export function unavailableText(reason: ReasonCode): {
  title: string;
  body: string;
  retryBlocked: string | null;
} {
  const device = 'Draft unavailable on this device';
  switch (reason) {
    case 'offline':
      return {
        title: device,
        body: 'You’re offline and Nano couldn’t draft this ticket.',
        retryBlocked: null,
      };
    case 'local_only':
      return {
        title: device,
        body: 'This ticket is Local only, and Nano couldn’t draft it.',
        retryBlocked: null,
      };
    case 'too_long_for_device':
      return {
        title: device,
        body: 'The ticket is too long for Nano’s draft limit.',
        retryBlocked: 'Nano can’t draft a ticket this long.',
      };
    case 'cloud_timeout':
      return {
        title: 'Draft unavailable',
        body: 'Gemini didn’t finish the draft in time.',
        retryBlocked: null,
      };
    case 'cloud_unavailable':
      return {
        title: 'Draft unavailable',
        body: 'Gemini couldn’t draft this ticket in the cloud.',
        retryBlocked: null,
      };
    default:
      return { title: device, body: 'Nano couldn’t draft this ticket.', retryBlocked: null };
  }
}

// Why "Copy draft" can't run now, or null when it can (W11).
export function copyBlocked(state: DraftCardState, text: string): string | null {
  if (state.kind === 'starting' || state.kind === 'streaming')
    return 'Wait for the draft to finish.';
  if (text.trim() === '') return 'The draft is empty.';
  return null;
}

// Why "Regenerate in cloud" can't run now, or null when it can (W11, D-09): never for a Local only
// ticket, never offline or while the cloud is blocked, and never while a draft streams.
export function regenerateBlocked(
  view: WorkspaceView,
  state: DraftCardState,
  cloud: DraftCloudState,
): string | null {
  if (view.localOnly)
    return 'Regenerate is off for Local only tickets: it would send the text to the cloud.';
  if (!cloud.online) return 'Regenerate needs a connection.';
  if (cloud.appCheckBlocked) return 'Cloud blocked by App Check. Reload Ratchet to retry.';
  if (cloud.busy) return 'The cloud is busy. Try again in a minute.';
  if (cloud.paused) return 'Cloud calls are paused for this project.';
  if (state.kind === 'starting' || state.kind === 'streaming')
    return 'Wait for the draft to finish.';
  return null;
}

// How long "Copied" replaces the button's label (W11).
export const COPIED_MS = 2_000;

// The heavy-edit ratio a fixture's explainer reads, with no runtime (the bundled default).
const DRAFT_HEAVY_EDIT_RATIO = POLICY.draft_heavy_edit_ratio.default;

// The draft check runs this long after the last edit (W11 [UIR]).
export const CHECK_DELAY_MS = 150;

// The Copy row's meta (W11, W12): "Edited" when the agent's last edit came after the last Copy,
// else the last Copy's time, else nothing.
export function draftMeta(
  copies: readonly { at: number }[],
  editedAt: number | null,
  now: number,
): string | null {
  const last = copies.at(-1);
  if (editedAt !== null && (last === undefined || editedAt > last.at)) return 'Edited';
  return last === undefined ? null : `Copied ${formatTime(last.at, now)}`;
}

// E11 for the agent's edits (W11, UI-SPEC §18).
export const UNSAVED_EDITS =
  'Your latest draft edits weren’t saved on this device. Copy the draft before closing the panel.';

// W11's clipboard fallback: what the card says once the draft is selected for a copy by hand.
export function clipboardFallback(mac = isMac()): string {
  return `Couldn’t copy automatically. The draft is selected: press ${mac ? '⌘C' : 'Ctrl+C'} to copy it.`;
}

// A copy by hand counts only when its selection covers the whole draft, trimmed (W11).
export function coversDraft(value: string, start: number, end: number): boolean {
  const whole = value.trim();
  return whole !== '' && value.slice(start, end).trim() === whole;
}

// W11's Regenerate over the agent's edits (UI-SPEC §17.1).
export const REGENERATE_OVER_EDITS = {
  question: 'Replace your edited draft with a new cloud draft?',
  confirm: 'Regenerate in cloud',
  keep: 'Keep my draft',
} as const;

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

// Draft trust (D-11) as it stands now: read from the trust store on mount and again whenever this
// ticket's draft trust changes, as the practice meter reads triage's.
function useDraftTrust(view: WorkspaceView, runtime: DraftCardProps['runtime']) {
  const [snapshot, setSnapshot] = useState<TrustSnapshot | null>(null);
  const changed = view.trust.draft;
  useEffect(() => {
    if (runtime === null) return;
    let current = true;
    runtime.stores.trust.snapshot('draft', runtime.versionKeys.draft).then(
      (next) => {
        if (current) setSnapshot(next);
      },
      (error: unknown) => reportFailure('draft trust read', error),
    );
    return () => {
      current = false;
    };
  }, [runtime, changed]);
  return snapshot;
}

// Focus back on the control an inline confirm gave way to, in the next frame, unless something
// else has taken it meanwhile: the clipboard fallback's selected draft keeps it (code review B
// WR-10).
function refocus(target: { current: HTMLElement | null }): void {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) target.current?.focus();
  });
}

function Chevron() {
  return (
    <svg class="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.75 4.5 6 7.75 9.25 4.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    </svg>
  );
}

function Card({
  view,
  runtime,
  interactive = true,
  purged = false,
  cloud = CLOUD_OPEN,
  trust = null,
}: DraftCardProps) {
  const titleId = useId();
  const copyReasonId = useId();
  const regenerateReasonId = useId();
  const retryReasonId = useId();
  const explainerId = useId();
  const card = useRef<HTMLElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  // The buttons an inline confirm gives way to: focus goes back to them (code review B WR-10).
  const copyButton = useRef<HTMLButtonElement>(null);
  const regenerateButton = useRef<HTMLButtonElement>(null);
  const live = interactive && runtime !== null;
  const draft = view.draft;
  const state = draftCardState(view, purged);
  // W11's draft receipt: who drafted, where the text went, and Nano's draft trust where Nano exists.
  // A fixture reads nothing: its line 3 comes from the trust it is given.
  const liveTrust = useDraftTrust(view, live ? runtime : null);
  const policy = recordPolicy(runtime?.policy.snapshot() ?? null);
  const availability = live ? (runtime?.availability.value ?? null) : null;
  const receipt = draftReceiptLines({
    view,
    scripted: runtime?.adapterKind === 'scripted',
    trust: live ? liveTrust : trust,
    policy,
    nano:
      availability === null
        ? trust !== null
        : availability !== 'unavailable' && availability !== 'checking',
  });
  const line1 = receipt.line1;
  const explained = draftExplain(view, {
    draftHeavyEditRatio: runtime?.policy.snapshot().draftHeavyEditRatio ?? DRAFT_HEAVY_EDIT_RATIO,
  });
  const [explainerOpen, setExplainerOpen] = useState(false);
  // The clipboard refused the text: the draft is selected for a copy by hand (W11).
  const [fallback, setFallback] = useState(false);
  // Regenerate over the agent's edits asks first (W11 [UIR]).
  const [replacing, setReplacing] = useState(false);
  // The agent's edits to the finished draft, null while unchanged, and when the last was made; a
  // reopened card starts from the edit its ticket's row kept (D-02).
  const [edited, setEdited] = useState<string | null>(view.draftEdit?.text ?? null);
  const [editedAt, setEditedAt] = useState<number | null>(view.draftEdit?.at ?? null);
  const [copiedUntil, setCopiedUntil] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // The Copy row's inline confirm for a flagged draft, and the flags its "Copy anyway" accepted.
  const [confirming, setConfirming] = useState(false);
  const [accepted, setAccepted] = useState<string | null>(null);
  const text = edited ?? draft?.text ?? '';
  const writing = state.kind === 'starting' || state.kind === 'streaming' || state.kind === 'done';
  // The draft check (D-12), against the ticket text the agent can see: the flags as of now, and
  // the list on screen. The draft as drafted lists its flags the moment it finishes; after an edit
  // the list follows CHECK_DELAY_MS after the last change (code review B IN-02).
  const flags = useMemo(
    () => (state.kind === 'done' ? draftFlags(text, view.text) : []),
    [state.kind, text, view.text],
  );
  const [debounced, setDebounced] = useState<DraftFlag[]>(flags);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(flags), CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [flags]);
  const listed = edited === null ? flags : debounced;
  // The acknowledgment holds only for the flags it was given (D-12).
  const key = flagsKey(flags);
  useEffect(() => {
    if (accepted !== null && accepted !== key) setAccepted(null);
    if (confirming && flags.length === 0) setConfirming(false);
  }, [key]);
  const copyReason = copyBlocked(state, text);
  const regenerateReason = regenerateBlocked(view, state, cloud);
  // One reason line when both buttons wait for the same thing.
  const regenerateReasonRef =
    regenerateReason === null
      ? undefined
      : writing && regenerateReason === copyReason
        ? copyReasonId
        : regenerateReasonId;
  const unavailable = state.kind === 'unavailable' ? unavailableText(state.reason) : null;

  // A new draft (a Regenerate, a Retry, a new revision) replaces the agent's edits; the draft the
  // card opened with keeps the edit its row kept.
  const startedAt = draft?.startedAt ?? null;
  const openedWith = useRef(startedAt);
  useEffect(() => {
    if (openedWith.current === startedAt) return;
    openedWith.current = startedAt;
    setEdited(null);
    setEditedAt(null);
    setConfirming(false);
    setReplacing(false);
    setFallback(false);
  }, [startedAt]);

  // "Draft ready." once a draft running here finishes, and the notice's title once one can't run
  // (§15.4); a reopened ticket's draft stays quiet.
  const previous = useRef(state.kind);
  useEffect(() => {
    const before = previous.current;
    previous.current = state.kind;
    if (!live || before === state.kind) return;
    if (state.kind === 'done') announce('Draft ready.');
    else if (unavailable !== null) announce(`${unavailable.title}.`);
  }, [state.kind]);

  // While the draft streams, its newest text stays in view.
  useEffect(() => {
    const element = editor.current;
    if (element !== null && state.kind === 'streaming') element.scrollTop = element.scrollHeight;
  }, [draft?.text]);

  // Once it is done, the editor opens at the greeting: the agent reads the reply from its top, and
  // in the tab's fitted box the first paragraph is what shows (finish verdict 1, R1).
  useEffect(() => {
    const element = editor.current;
    if (element !== null && state.kind === 'done') element.scrollTop = 0;
  }, [state.kind]);

  // "Copied" for 2 s, then the label again.
  useEffect(() => {
    if (copiedUntil === null) return;
    const timer = setTimeout(() => setCopiedUntil(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copiedUntil]);

  // Focus in the editor with a flag's span selected: the check's items and "Keep editing".
  function selectFlag(flag: DraftFlag | undefined) {
    const element = editor.current;
    if (element === null) return;
    element.focus();
    if (flag !== undefined) {
      element.setSelectionRange(Math.min(flag.start, text.length), Math.min(flag.end, text.length));
    }
  }

  // Copy draft: a flagged draft first asks the one "Copy anyway" (D-12), unless the agent already
  // gave it for these same flags; "Copy anyway" itself copies, inside its own click.
  function copy(acknowledged = false) {
    if (runtime === null || copyReason !== null || busy) return;
    if (!acknowledged && flags.length > 0 && accepted !== key) {
      setConfirming(true);
      return;
    }
    if (acknowledged) {
      setAccepted(key);
      // "Copy anyway" goes with the click; focus goes to Copy draft, back in its place.
      refocus(copyButton);
    }
    setConfirming(false);
    setBusy(true);
    // Synchronously inside the click: the runtime writes the clipboard before anything else.
    void runtime
      .copyDraft(text)
      .then((copied) => {
        if (copied) {
          setFallback(false);
          showCopied();
          return;
        }
        // The clipboard refused it: the whole draft is selected for the agent to copy by hand, and
        // the polite region says which keys to press (§15.4; code review B WR-06).
        setFallback(true);
        const element = editor.current;
        element?.focus();
        element?.select();
        announce(clipboardFallback());
      })
      .finally(() => setBusy(false));
  }

  function showCopied() {
    if (runtime === null) return;
    setCopiedUntil(runtime.clock.now() + COPIED_MS);
    announce('Draft copied.');
  }

  // W11's clipboard fallback: a copy event from the editor whose selection covers the whole draft
  // counts as Copy; a partial one never does.
  function copiedFromEditor(event: ClipboardEvent) {
    const element = event.currentTarget as HTMLTextAreaElement | null;
    if (runtime === null || !fallback || element === null) return;
    if (!coversDraft(element.value, element.selectionStart, element.selectionEnd)) return;
    setFallback(false);
    void runtime.copiedByHand(element.value).then(showCopied);
  }

  function regenerate(confirmed = false) {
    if (runtime === null || regenerateReason !== null) return;
    if (!confirmed && edited !== null) {
      setReplacing(true);
      return;
    }
    setReplacing(false);
    // The confirm goes with the click; focus goes to Regenerate, back in its place.
    if (confirmed) refocus(regenerateButton);
    void runtime.regenerateDraft();
  }

  function keepDraft() {
    setReplacing(false);
    requestAnimationFrame(() => editor.current?.focus());
  }

  function retry() {
    if (runtime === null || unavailable?.retryBlocked != null) return;
    void runtime.retryDraft();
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

  function keepEditing() {
    setConfirming(false);
    selectFlag(flags[0]);
  }

  function edit(next: string) {
    const value = next === draft?.text ? null : next;
    setEdited(value);
    setEditedAt(value === null ? null : (runtime?.clock.now() ?? null));
    runtime?.editDraft(value);
  }

  // The card has actions: a live card past the answer whose draft wasn't removed.
  const acting = live && state.kind !== 'waiting' && state.kind !== 'removed';
  const meta = draftMeta(view.copies, editedAt, runtime?.clock.now() ?? view.createdAt);
  const copied = copiedUntil !== null;
  const unsaved =
    interactive && runtime !== null && runtime.draftEditFailed.value === view.ticketId;
  const stoppedByError = view.bugs.some((bug) => bug.where === 'draft');

  function body() {
    switch (state.kind) {
      case 'removed':
        return <p class="draft-note">Draft removed from this device after review.</p>;
      case 'waiting':
        return <p class="draft-note">The draft starts after triage.</p>;
      case 'starting':
        return (
          <div class="draft-skeleton" aria-hidden="true">
            <span class="skeleton-line" />
            <span class="skeleton-line" />
            <span class="skeleton-line" />
          </div>
        );
      case 'unavailable':
        return (
          <div class="notice notice-caution draft-unavailable" role="status">
            <p>
              <strong>{unavailable?.title}</strong>
            </p>
            <p>{unavailable?.body}</p>
            {live && (
              <>
                <button
                  type="button"
                  class="button button-secondary"
                  aria-disabled={unavailable?.retryBlocked == null ? undefined : 'true'}
                  aria-describedby={unavailable?.retryBlocked == null ? undefined : retryReasonId}
                  onClick={retry}
                >
                  Retry draft
                </button>
                {unavailable?.retryBlocked != null && (
                  <p id={retryReasonId} class="disabled-reason">
                    {unavailable.retryBlocked}
                  </p>
                )}
              </>
            )}
          </div>
        );
      case 'interrupted':
        return (
          <>
            {draft !== null && draft.text !== '' && editorOrText(true)}
            <div class="draft-stopped">
              <p class="draft-note">
                {!state.started
                  ? 'This ticket has no draft yet.'
                  : stoppedByError
                    ? 'The draft stopped because of an internal error.'
                    : 'The draft stopped when Ratchet closed.'}
              </p>
              {live && (
                <button type="button" class="button button-secondary" onClick={retry}>
                  {state.started ? 'Restart draft' : 'Start draft'}
                </button>
              )}
            </div>
          </>
        );
      default:
        return editorOrText(state.kind !== 'done');
    }
  }

  // The draft's text: the editor in the Workspace (read-only until done), plain text with the same
  // marks in a fixture.
  function editorOrText(readOnly: boolean) {
    if (!live) {
      return (
        <div class="draft-text">
          <MarkedText text={text} />
        </div>
      );
    }
    return (
      <DraftEditor
        value={text}
        readOnly={readOnly}
        busy={state.kind === 'streaming'}
        editorRef={editor}
        onInput={edit}
        onEscape={() => card.current?.focus()}
        onCopy={copiedFromEditor}
        fitWithin={card}
      />
    );
  }

  // W11's draft check, once the draft is done: what to look at before copying, or that there is
  // nothing to flag. Each item selects its span in the editor.
  function check() {
    if (state.kind !== 'done') return null;
    if (listed.length === 0) return <p class="draft-clean">Draft check: nothing to flag.</p>;
    return (
      <div class="draft-check">
        <p class="draft-check-title">Check before you copy</p>
        <ul class="draft-check-list">
          {listed.map((flag) => (
            <li key={`${flag.kind}-${flag.start}`}>
              {live ? (
                <button type="button" class="text-button" onClick={() => selectFlag(flag)}>
                  {flagLabel(flag)}
                </button>
              ) : (
                flagLabel(flag)
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }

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
          <p class="visually-hidden">{draftSentence(receipt)}</p>
          <p
            class={`receipt-line receipt-who${line1.dot === null ? '' : ` is-${line1.dot}`}`}
            aria-hidden="true"
          >
            {line1.dot !== null && <span class="receipt-dot" />}
            <span>{line1.text}</span>
          </p>
          {receipt.line2 !== null && (
            <p class="receipt-line receipt-where" aria-hidden="true">
              {receipt.line2}
            </p>
          )}
          {receipt.line3 !== null && (
            <p class="receipt-line receipt-trust">
              <TrustWhisker numbers={receipt.line3.whisker} tau={policy.tau} size="receipt" />
              <span class="receipt-trust-words">
                {/* One unit, its "?" with it: it never wraps inside "learning (n=4)". */}
                <TrustWords
                  text={receipt.line3.text}
                  tags={[]}
                  help={
                    <TermHelp
                      term="Trust"
                      values={{ needed: formatNeeded(policy.tau) }}
                      interactive={live}
                    />
                  }
                />
              </span>
            </p>
          )}
          {live && explained.route !== null && (
            <button
              type="button"
              class="text-button receipt-explain"
              aria-expanded={explainerOpen ? 'true' : 'false'}
              // Only while the explainer is there to name (code review B IN-09).
              aria-controls={explainerOpen ? explainerId : undefined}
              onClick={() => setExplainerOpen((open) => !open)}
            >
              Explain this draft
              <Chevron />
            </button>
          )}
        </div>
      )}
      {explainerOpen && explained.route !== null && (
        <div id={explainerId} class="draft-explainer">
          <p>{explained.route}</p>
          <p>{explained.trust}</p>
        </div>
      )}
      {body()}
      {/* The Copy row: the check, its notes, and Copy and Regenerate or their inline confirm. In
          the tab the editor above it fits the viewport, so the row is in view under the draft
          and covers none of it (finish verdict 1, R1; UI-SPEC A16). */}
      {(state.kind === 'done' || unsaved || (live && fallback) || acting) && (
        <div class="draft-copy-row">
          {check()}
          {unsaved && (
            <div class="notice notice-caution draft-unsaved" role="status">
              <p>{UNSAVED_EDITS}</p>
            </div>
          )}
          {live && fallback && (
            <div class="notice notice-caution draft-fallback" role="status">
              <p>{clipboardFallback()}</p>
            </div>
          )}
          {acting && replacing && (
            <InlineConfirm
              question={REGENERATE_OVER_EDITS.question}
              confirm={REGENERATE_OVER_EDITS.confirm}
              keep={REGENERATE_OVER_EDITS.keep}
              onConfirm={() => regenerate(true)}
              onKeep={keepDraft}
            />
          )}
          {acting && confirming && (
            <InlineConfirm
              question={copyQuestion(flags)}
              confirm="Copy anyway"
              keep="Keep editing"
              initialFocus="confirm"
              busy={busy}
              onConfirm={() => copy(true)}
              onKeep={keepEditing}
            />
          )}
          {acting && !confirming && !replacing && (
            <>
              <div class="draft-actions">
                {writing && (
                  <button
                    ref={copyButton}
                    type="button"
                    class="button button-primary"
                    aria-disabled={copyReason === null ? undefined : 'true'}
                    aria-describedby={copyReason === null ? undefined : copyReasonId}
                    aria-busy={busy ? 'true' : undefined}
                    aria-keyshortcuts={isMac() ? 'Meta+Shift+Enter' : 'Control+Shift+Enter'}
                    onClick={() => copy()}
                  >
                    {/* Both labels share one cell, so "Copied" never changes the button's width. */}
                    <span class="draft-copy-label">
                      <span class={copied ? 'is-hidden' : undefined}>
                        Copy draft <kbd>{shortcutHint('copy')}</kbd>
                      </span>
                      <span class={copied ? undefined : 'is-hidden'}>
                        <CheckGlyph />
                        Copied
                      </span>
                    </span>
                  </button>
                )}
                <button
                  ref={regenerateButton}
                  type="button"
                  class="button button-secondary"
                  aria-disabled={regenerateReason === null ? undefined : 'true'}
                  aria-describedby={regenerateReasonRef}
                  onClick={() => regenerate()}
                >
                  Regenerate in cloud
                </button>
                {writing && meta !== null && <span class="draft-meta">{meta}</span>}
              </div>
              {writing && copyReason !== null && (
                <p id={copyReasonId} class="disabled-reason">
                  {copyReason}
                </p>
              )}
              {regenerateReason !== null && regenerateReasonRef === regenerateReasonId && (
                <p id={regenerateReasonId} class="disabled-reason">
                  {regenerateReason}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
