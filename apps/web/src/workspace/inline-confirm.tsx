// The inline confirm (UI-SPEC §9.8): it takes the place of the action it confirms, never a modal.
// A sentence, then the button that names the confirming action and the one that names the safe
// choice ("Keep …"), each described by the sentence, so a screen reader says it with the button
// that takes focus. Focus starts on the safe choice, and Esc picks it; the draft check's "Copy
// anyway" is the one acknowledgment D-12 asks for, so it takes focus there (§9.8). Used by Exclude on
// the record card and in Settings' example bank list, and by the draft card; Phase 4's team page
// adds an optional checkbox between the sentence and the buttons (04-UI-SPEC §9, T8's "Also revoke
// their invite"), whose own Esc the caller wires to the safe choice. Fixture-safe: preact only.
import type { ComponentChildren } from 'preact';
import { useId, useLayoutEffect, useRef } from 'preact/hooks';

export type InlineConfirmProps = {
  question: string;
  confirm: string;
  keep: string;
  // Between the sentence and the buttons: a Checkbox (04-UI-SPEC §9).
  children?: ComponentChildren;
  // The confirming action is under way: its button says so and can't be pressed again.
  busy?: boolean;
  // Which button takes focus when the confirm opens: the safe choice unless told otherwise.
  initialFocus?: 'confirm' | 'keep';
  onConfirm(): void;
  onKeep(): void;
};

export function InlineConfirm({
  question,
  confirm,
  keep,
  busy = false,
  initialFocus = 'keep',
  onConfirm,
  onKeep,
  children,
}: InlineConfirmProps) {
  const id = useId();
  const safe = useRef<HTMLButtonElement>(null);
  const confirming = useRef<HTMLButtonElement>(null);
  // Before paint: a key pressed the moment the confirm shows already lands on it.
  useLayoutEffect(() => {
    (initialFocus === 'confirm' ? confirming : safe).current?.focus();
  }, []);
  // The confirm keeps its keys: Esc is the safe choice, and no ticket shortcut fires.
  const keys = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key !== 'Escape') return;
    event.preventDefault();
    onKeep();
  };
  return (
    <div class="inline-confirm">
      <p id={id} class="inline-confirm-question">
        {question}
      </p>
      {children}
      <div class="inline-confirm-actions">
        <button
          ref={confirming}
          type="button"
          class="button button-secondary"
          aria-describedby={id}
          aria-busy={busy ? 'true' : undefined}
          onKeyDown={keys}
          onClick={() => {
            if (!busy) onConfirm();
          }}
        >
          {confirm}
        </button>
        <button
          ref={safe}
          type="button"
          class="button button-secondary"
          aria-describedby={id}
          onKeyDown={keys}
          onClick={onKeep}
        >
          {keep}
        </button>
      </div>
    </div>
  );
}
