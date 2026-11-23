// The inline confirm (UI-SPEC §9.8): it takes the place of the action it confirms, never a modal.
// A sentence, then the button that names the confirming action and the one that names the safe
// choice ("Keep …"), each described by the sentence, so a screen reader says it with the button
// that takes focus. Focus starts on the safe choice, and Esc picks it. Used by Exclude on the record
// card and in Settings' example bank list. Fixture-safe: preact only.
import { useEffect, useId, useRef } from 'preact/hooks';

export type InlineConfirmProps = {
  question: string;
  confirm: string;
  keep: string;
  // The confirming action is under way: its button says so and can't be pressed again.
  busy?: boolean;
  onConfirm(): void;
  onKeep(): void;
};

export function InlineConfirm({
  question,
  confirm,
  keep,
  busy = false,
  onConfirm,
  onKeep,
}: InlineConfirmProps) {
  const id = useId();
  const safe = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    safe.current?.focus();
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
      <div class="inline-confirm-actions">
        <button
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
