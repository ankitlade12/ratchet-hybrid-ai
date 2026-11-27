// Export the example bank (UI-SPEC §9 Dialogs, §12.2; D-20, D-21): a native <dialog> opened with
// showModal(). It says the file holds customers' ticket text and where to keep it before any
// download; "Include the trust record" starts unchecked; "Close without exporting" has focus first,
// and Esc closes it too. "Download the file" builds the file from this device's example bank (and,
// when asked, its trust) and saves it through a Blob and an <a download>: nothing else leaves the
// device. While it works the button reads "Preparing the file…" and Esc does nothing; a failure
// keeps the dialog open with E30, and the button tries again.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { type BankFileRuntime, exportBankFile, localDate } from '../app/bank-file-actions.ts';
import { reportFailure } from '../platform/errors.ts';
import { Checkbox } from '../ui/checkbox.tsx';
import {
  EXPORT_CLOSE,
  EXPORT_DOWNLOAD,
  EXPORT_FAILED,
  EXPORT_PREPARING,
  EXPORT_TITLE,
  exportBody,
  exportFileLine,
  INCLUDE_TRUST,
  trustHelper,
} from './bank-file-text.ts';

// What a finished export tells the section, for its status line.
export type ExportDone = { name: string; count: number; total: number; trust: boolean };

export type ExportDialogProps = {
  runtime: BankFileRuntime;
  // How many examples the bank holds now, for the body.
  total: number;
  open: boolean;
  // The dialog closed: with what was exported, or null when the agent closed it without exporting.
  onClose(done: ExportDone | null): void;
};

// Hands the file to the browser: a Blob URL on a link that downloads. The link goes in the page for
// the click, as some browsers want, and the URL is released a little later.
function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ExportDialog({ runtime, total, open, onClose }: ExportDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const done = useRef<ExportDone | null>(null);
  const [includeTrust, setIncludeTrust] = useState(false);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [trustN, setTrustN] = useState({ triage: 0, urgency: 0 });
  const titleId = useId();
  const bodyId = useId();
  const errorId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) {
      done.current = null;
      setIncludeTrust(false);
      setFailed(false);
      element.showModal();
      close.current?.focus();
      // The helper names this device's trust, so the agent sees what "On" would carry.
      void Promise.all([
        runtime.stores.trust.snapshot('triage', runtime.versionKeys.triage),
        runtime.stores.trust.snapshot('urgency', runtime.versionKeys.urgency),
      ]).then(
        ([triage, urgency]) => setTrustN({ triage: triage.n, urgency: urgency.n }),
        (error: unknown) => reportFailure('trust read', error),
      );
    } else if (!open && element.open) {
      element.close();
    }
  }, [open, runtime]);

  async function download() {
    if (working) return;
    setWorking(true);
    setFailed(false);
    try {
      const file = await exportBankFile(runtime, { includeTrust });
      save(file.blob, file.name);
      done.current = {
        name: file.name,
        count: file.count,
        total: file.count + file.omitted,
        trust: file.trust,
      };
      setWorking(false);
      dialog.current?.close();
    } catch (error) {
      reportFailure('example bank export', error);
      setWorking(false);
      setFailed(true);
    }
  }

  const name = `ratchet-example-bank-${localDate(new Date(runtime.clock.now()))}.json`;

  return (
    <dialog
      ref={dialog}
      class="clear-dialog bank-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // Esc closes without exporting, except while the file is being made.
      onCancel={(event) => {
        if (working) event.preventDefault();
      }}
      onClose={() => onClose(done.current)}
    >
      <h2 id={titleId} class="clear-dialog-title">
        {EXPORT_TITLE}
      </h2>
      <p id={bodyId} class="clear-dialog-body">
        {exportBody(total)}
      </p>
      <div class="bank-dialog-option">
        <Checkbox
          label={INCLUDE_TRUST}
          checked={includeTrust}
          onChange={setIncludeTrust}
          helper={trustHelper(trustN.triage, trustN.urgency)}
          disabled={working}
        />
      </div>
      <p class="bank-dialog-note is-secondary">{exportFileLine(name)}</p>
      {failed && (
        <p id={errorId} class="bank-dialog-error" role="status">
          {EXPORT_FAILED}
        </p>
      )}
      <div class="clear-dialog-actions">
        <button
          ref={close}
          type="button"
          class="button button-secondary"
          aria-disabled={working ? 'true' : undefined}
          onClick={() => {
            if (!working) dialog.current?.close();
          }}
        >
          {EXPORT_CLOSE}
        </button>
        <button
          type="button"
          class="button button-secondary"
          aria-busy={working ? 'true' : undefined}
          aria-describedby={failed ? errorId : undefined}
          onClick={() => void download()}
        >
          {working ? EXPORT_PREPARING : EXPORT_DOWNLOAD}
        </button>
      </div>
    </dialog>
  );
}
