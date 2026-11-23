// The one dialog in Ratchet (UI-SPEC §9.9, §13 S3, §15.2; D-18): "Clear the example bank?", a
// native <dialog> opened with showModal(). Focus starts on "Keep the example bank", the safe choice;
// Esc keeps the bank too, and focus goes back to the trigger. The destructive button clears the
// bank in one transaction, starts this page's index over and tells the other Ratchet tabs and
// panels (bankActions().clear()). Every way the dialog closes goes through its close event, so the
// section hears exactly once whether the agent kept the bank or what the clear did.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { type BankRuntime, bankActions, type ClearOutcome } from '../app/bank-actions.ts';
import { CLEAR_TITLE, clearDialogBody } from './settings-text.ts';

export type ClearBankDialogProps = {
  runtime: BankRuntime;
  // How many examples the body says it deletes.
  count: number;
  open: boolean;
  // The dialog closed: with the clear's outcome, or null when the agent kept the bank.
  onClose(outcome: ClearOutcome | null): void;
};

export function ClearBankDialog({ runtime, count, open, onClose }: ClearBankDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const outcome = useRef<ClearOutcome | null>(null);
  const [clearing, setClearing] = useState(false);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) {
      outcome.current = null;
      element.showModal();
      keep.current?.focus();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  async function clear() {
    if (clearing) return;
    setClearing(true);
    outcome.current = await bankActions(runtime).clear();
    setClearing(false);
    dialog.current?.close();
  }

  return (
    <dialog
      ref={dialog}
      class="clear-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // Esc means "Keep the example bank", except while a clear is under way.
      onCancel={(event) => {
        if (clearing) event.preventDefault();
      }}
      onClose={() => onClose(outcome.current)}
    >
      <h2 id={titleId} class="clear-dialog-title">
        {CLEAR_TITLE}
      </h2>
      <p id={bodyId} class="clear-dialog-body">
        {clearDialogBody(count)}
      </p>
      <div class="clear-dialog-actions">
        <button
          ref={keep}
          type="button"
          class="button button-secondary"
          aria-disabled={clearing ? 'true' : undefined}
          onClick={() => {
            if (!clearing) dialog.current?.close();
          }}
        >
          Keep the example bank
        </button>
        <button
          type="button"
          class="button button-destructive"
          aria-busy={clearing ? 'true' : undefined}
          onClick={() => void clear()}
        >
          {clearing ? 'Clearing the example bank…' : 'Clear the example bank'}
        </button>
      </div>
    </dialog>
  );
}
