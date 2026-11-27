// Import an example bank file (UI-SPEC §9 Dialogs, §12.3; D-22): the preview of a file that has
// already passed the validator, a native <dialog> opened with showModal(). It names what the file
// holds and what it replaces, and what happens to trust, in plain words. "Keep this device's example
// bank" has focus first, and Esc keeps it too. "Replace the example bank" is destructive when this
// device has any example or any trust, and secondary when it has none. It replaces the bank in one
// transaction (applyImport); while it works the button reads "Replacing the example bank…" and Esc
// does nothing. A failure keeps the dialog open with E32, and the button tries again.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import {
  applyImport,
  type BankFileRuntime,
  type ImportOutcome,
  type ImportPreview,
} from '../app/bank-file-actions.ts';
import { trustText } from '../workspace/receipt-text.ts';
import { trustNumbers } from '../workspace/trust-numbers.ts';
import {
  CUSTOMER_DATA_STAYS,
  deviceLine,
  exportedOn,
  fileExamplesLine,
  fileTrustLine,
  IMPORT_FAILED,
  IMPORT_TITLE,
  KEEP_BANK,
  OTHER_TABS_UPDATE,
  PREVIEW_DEVICE,
  PREVIEW_FILE,
  REPLACE_BANK,
  REPLACING_BANK,
  replacesLine,
  TRUST_DIFFERS_LINE,
  TRUST_NONE_LINE,
  trustAppliesLine,
} from './bank-file-text.ts';

export type ImportDialogProps = {
  runtime: BankFileRuntime;
  // The checked file and what it would replace; null while no file is chosen.
  preview: ImportPreview | null;
  open: boolean;
  // The dialog closed: with the import's outcome, or null when the agent kept the bank.
  onClose(outcome: ImportOutcome | null): void;
};

export function ImportDialog({ runtime, preview, open, onClose }: ImportDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const outcome = useRef<ImportOutcome | null>(null);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const titleId = useId();
  const bodyId = useId();
  const errorId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) {
      outcome.current = null;
      setFailed(false);
      element.showModal();
      keep.current?.focus();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  async function replace() {
    if (working || preview === null) return;
    setWorking(true);
    setFailed(false);
    const result = await applyImport(runtime, preview);
    setWorking(false);
    if (result.kind === 'failed') {
      setFailed(true);
      return;
    }
    outcome.current = result;
    dialog.current?.close();
  }

  const { tau, window } = runtime.policy.snapshot();
  const text = (snapshot: ImportPreview['device']['triage']) =>
    trustText(trustNumbers(snapshot, tau, window), tau);
  const applied = preview?.trust.filter((record) => record.applies) ?? [];
  const holdsTrust = (preview?.trust.length ?? 0) > 0;
  const hasData =
    preview !== null &&
    (preview.device.examples > 0 || preview.device.triage.n > 0 || preview.device.urgency.n > 0);

  return (
    <dialog
      ref={dialog}
      class="clear-dialog bank-dialog bank-dialog-wide"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // Esc keeps the bank, except while the replace is under way.
      onCancel={(event) => {
        if (working) event.preventDefault();
      }}
      onClose={() => onClose(outcome.current)}
    >
      <h2 id={titleId} class="clear-dialog-title">
        {IMPORT_TITLE}
      </h2>
      {preview !== null && (
        <>
          <div id={bodyId} class="dialog-facts">
            <section class="dialog-facts-group" aria-label={PREVIEW_FILE}>
              <h3 class="dialog-facts-head">{PREVIEW_FILE}</h3>
              <p>
                {fileExamplesLine(
                  preview.file.examples.length,
                  preview.excludedInFile,
                  exportedOn(preview.file.exportedAt),
                )}
              </p>
              <p>
                {fileTrustLine(
                  preview.trust.map((record) => ({
                    group: record.group,
                    n: record.snapshot.n,
                  })),
                )}
              </p>
            </section>
            <section class="dialog-facts-group" aria-label={PREVIEW_DEVICE}>
              <h3 class="dialog-facts-head">{PREVIEW_DEVICE}</h3>
              <p>{deviceLine(preview.device.examples, text(preview.device.triage))}</p>
            </section>
          </div>
          <p class="clear-dialog-body">
            {!holdsTrust
              ? TRUST_NONE_LINE
              : applied.length > 0
                ? trustAppliesLine(
                    applied.map((record) => ({
                      group: record.group,
                      text: text(record.snapshot),
                    })),
                  )
                : TRUST_DIFFERS_LINE}
          </p>
          {preview.device.examples > 0 && (
            <p class="bank-dialog-note">{replacesLine(preview.device.examples)}</p>
          )}
          <p class="bank-dialog-note">{CUSTOMER_DATA_STAYS}</p>
          <p class="bank-dialog-note">{OTHER_TABS_UPDATE}</p>
        </>
      )}
      {failed && (
        <p id={errorId} class="bank-dialog-error" role="status">
          {IMPORT_FAILED}
        </p>
      )}
      <div class="clear-dialog-actions">
        <button
          ref={keep}
          type="button"
          class="button button-secondary"
          aria-disabled={working ? 'true' : undefined}
          onClick={() => {
            if (!working) dialog.current?.close();
          }}
        >
          {KEEP_BANK}
        </button>
        <button
          type="button"
          class={hasData ? 'button button-destructive' : 'button button-secondary'}
          aria-busy={working ? 'true' : undefined}
          aria-describedby={failed ? errorId : undefined}
          onClick={() => void replace()}
        >
          {working ? REPLACING_BANK : REPLACE_BANK}
        </button>
      </div>
    </dialog>
  );
}
