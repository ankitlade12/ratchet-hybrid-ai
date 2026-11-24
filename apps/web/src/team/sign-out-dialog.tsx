// T11, the sign-out dialog (04-UI-SPEC §12 T11; D-05, TS-16): Ratchet's second dialog, a stated
// extension of 03 §9.9, because its destructive path is the same example-bank clear as Settings'
// one dialog. A native <dialog> opened with showModal(): focus starts on "Keep me signed in", Esc
// keeps the session (unless a sign-out is under way), and focus goes back to "Sign out". With "Also
// clear this device's example bank" checked, the confirming button turns destructive and the clear
// runs first; when it fails the dialog stays open with 03 E11's words and nobody is signed out.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { Checkbox } from '../ui/checkbox.tsx';
import {
  ALSO_CLEAR_BANK,
  actionFailed,
  BANK_CLEAR_FAILED,
  clearBankHelper,
  KEEP_SIGNED_IN,
  SIGN_OUT_TITLE,
  SIGNING_OUT,
  signOutBody,
  signOutButton,
} from './team-text.ts';

export type SignOutResult = 'signed-out' | 'bank-failed' | { failed: string };

export type SignOutDialogProps = {
  open: boolean;
  // The real team the user is in, or null in the sandbox.
  teamName: string | null;
  // How many examples the bank holds, for the checkbox's helper; null until read.
  examples: number | null;
  appCheckBlocked: boolean;
  onSignOut(clearBank: boolean): Promise<SignOutResult>;
  // The dialog closed: signed out (with or without the bank cleared) or kept.
  onClose(outcome: { signedOut: boolean; bankCleared: boolean }): void;
};

export function SignOutDialog({
  open,
  teamName,
  examples,
  appCheckBlocked,
  onSignOut,
  onClose,
}: SignOutDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const outcome = useRef({ signedOut: false, bankCleared: false });
  const [clearBank, setClearBank] = useState(false);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) {
      outcome.current = { signedOut: false, bankCleared: false };
      setClearBank(false);
      setFailure(null);
      element.showModal();
      keep.current?.focus();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  async function signOut(): Promise<void> {
    if (running) return;
    setRunning(true);
    setFailure(null);
    const result = await onSignOut(clearBank);
    setRunning(false);
    if (result === 'signed-out') {
      outcome.current = { signedOut: true, bankCleared: clearBank };
      dialog.current?.close();
    } else if (result === 'bank-failed') {
      setFailure(BANK_CLEAR_FAILED);
    } else {
      setFailure(
        actionFailed({ kind: 'sign-out' }, result.failed, {
          online: navigator.onLine,
          appCheckBlocked,
        }),
      );
    }
  }

  return (
    <dialog
      ref={dialog}
      class="team-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // Esc keeps the session, except while a sign-out is under way.
      onCancel={(event) => {
        if (running) event.preventDefault();
      }}
      onClose={() => onClose(outcome.current)}
    >
      <h2 id={titleId} class="team-dialog-title">
        {SIGN_OUT_TITLE}
      </h2>
      <p id={bodyId} class="team-dialog-body team-name-text">
        {signOutBody(teamName)}
      </p>
      <Checkbox
        label={ALSO_CLEAR_BANK}
        checked={clearBank}
        onChange={setClearBank}
        helper={examples === null ? null : clearBankHelper(examples)}
        disabled={running}
      />
      {failure !== null && (
        <p class="team-dialog-error" role="status">
          {failure}
        </p>
      )}
      <div class="team-dialog-actions">
        <button
          ref={keep}
          type="button"
          class="button button-secondary"
          aria-disabled={running ? 'true' : undefined}
          onClick={() => {
            if (!running) dialog.current?.close();
          }}
        >
          {KEEP_SIGNED_IN}
        </button>
        <button
          type="button"
          class={`button ${clearBank ? 'button-destructive' : 'button-secondary'}`}
          aria-busy={running ? 'true' : undefined}
          onClick={() => void signOut()}
        >
          {running ? SIGNING_OUT : signOutButton(clearBank)}
        </button>
      </div>
    </dialog>
  );
}
