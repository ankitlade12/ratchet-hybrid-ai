// T2, "Your account" (04-UI-SPEC §12 T2; D-02 to D-05, TEAM-04), and the Google sign-in control
// every task on the Team page uses. In a tab, "Sign in with Google" links the anonymous user in
// place: the click handler's first call is linkWithPopup (through plane.linkGoogle), before any
// await, so the popup keeps the click's user activation; the uid, the sandbox and the pending counts
// stay. The button shows only once a session exists to link (D-02).
import type { Ref } from 'preact';
import { useId, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { GoogleSignInButton } from '../ui/google-button.tsx';
import { announce } from '../workspace/live-regions.tsx';
import type { GoogleSignIn as SignedIn } from './auth-session.ts';
import type { CurrentTeam, SessionState, TeamPlane } from './team-plane.ts';
import {
  ACCOUNT_TITLE,
  ANONYMOUS_BODY,
  ANONYMOUS_HELPER_TAB,
  NO_SESSION_SIGN_IN,
  STARTING_SANDBOX,
  sandboxWhileInTeam,
  signedInLine,
  signInFailed,
} from './team-text.ts';

export type GoogleSignInProps = {
  plane: Pick<TeamPlane, 'linkGoogle'>;
  // After the sign-in finished: linked in place, or switched to the account's own user (D-03).
  onSignedIn?(result: SignedIn): void;
  buttonRef?: Ref<HTMLButtonElement>;
};

// The Google button with its E16 line beneath it.
export function GoogleSignIn({ plane, onSignedIn, buttonRef }: GoogleSignInProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const errorId = useId();

  function signIn(): void {
    // D-02: linkWithPopup is this handler's first call (plane.linkGoogle makes it before anything
    // else), so Chrome opens the popup for this click. Nothing here awaits before it.
    const linking = plane.linkGoogle();
    setBusy(true);
    setFailed(null);
    linking.then(
      (result) => {
        setBusy(false);
        announce(signedInLine(result.user.displayName));
        onSignedIn?.(result);
      },
      (error: unknown) => {
        setBusy(false);
        setFailed(portCode(error));
      },
    );
  }

  return (
    <div class="sign-in">
      <GoogleSignInButton
        busy={busy}
        onClick={signIn}
        buttonRef={buttonRef}
        describedBy={failed === null ? undefined : errorId}
      />
      {failed !== null && (
        <p id={errorId} class="sign-in-error" role="status">
          {signInFailed(failed, navigator.onLine)}
        </p>
      )}
    </div>
  );
}

export type AccountSectionProps = {
  plane: TeamPlane | null;
  session: SessionState | null;
  team: CurrentTeam | null;
  onSignedIn?(result: SignedIn): void;
};

export function AccountSection({ plane, session, team, onSignedIn }: AccountSectionProps) {
  const titleId = useId();
  const ready = session?.kind === 'ready' ? session : null;
  return (
    <section class="card team-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {ACCOUNT_TITLE}
      </h2>
      {ready === null || plane === null ? (
        <p class="team-line is-secondary">
          {session?.kind === 'failed' ? NO_SESSION_SIGN_IN : STARTING_SANDBOX}
        </p>
      ) : ready.isAnonymous ? (
        <>
          <p class="team-line">{ANONYMOUS_BODY}</p>
          <p class="team-line is-secondary">{ANONYMOUS_HELPER_TAB}</p>
          <GoogleSignIn plane={plane} onSignedIn={onSignedIn} />
        </>
      ) : (
        <>
          <p class="team-line team-name-text">{signedInLine(ready.displayName)}</p>
          {team !== null && !team.sandbox && (
            <p class="team-line is-secondary">{sandboxWhileInTeam(team.name)}</p>
          )}
        </>
      )}
    </section>
  );
}
