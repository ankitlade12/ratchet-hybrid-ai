// T2, "Your account" (04-UI-SPEC §12 T2; D-02 to D-05, TEAM-04), and the Google sign-in control
// every task on the Team page uses. In a tab, "Sign in with Google" links the anonymous user in
// place: the click handler's first call is linkWithPopup (through plane.linkGoogle), before any
// await, so the popup keeps the click's user activation; the uid, the sandbox and the pending counts
// stay. The button shows only once a session exists to link (D-02). Signed in, "Sign out" opens T11.
// In the side panel, which can't show Google's popup (Phase 1 D-19), sign-in is a link that opens
// /app/team?signin=1 in a tab, carrying the task; the panel then waits, and picks the session up
// through its ID-token listener, or offers "Reload Ratchet" if it comes back without one (D-04).
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { GoogleSignInButton } from '../ui/google-button.tsx';
import { announce } from '../workspace/live-regions.tsx';
import type { StripSurface } from '../workspace/strip-items.ts';
import type { GoogleSignIn as SignedIn } from './auth-session.ts';
import { normalizeInviteCode } from './invite-code.ts';
import { SignOutDialog, type SignOutResult } from './sign-out-dialog.tsx';
import type { CurrentTeam, SessionState, TeamPlane } from './team-plane.ts';
import {
  ACCOUNT_TITLE,
  ANONYMOUS_BODY,
  ANONYMOUS_HELPER_PANEL,
  ANONYMOUS_HELPER_TAB,
  NO_SESSION_SIGN_IN,
  OPENS_IN_NEW_TAB,
  SIGN_IN_IN_NEW_TAB,
  SIGN_OUT,
  STARTING_SANDBOX,
  sandboxWhileInTeam,
  signedInLine,
  signInFailed,
  WAITING_OTHER_TAB,
} from './team-text.ts';

// The task a sign-in is for, which the panel's tab finishes (T2, T3, T5).
export type SignInTask = { kind: 'create' } | { kind: 'join'; code: string } | null;

// The tab the panel opens: /app/team?signin=1, with &task=create or &join=<code>.
export function signInTabHref(task: SignInTask): string {
  const params = new URLSearchParams({ signin: '1' });
  if (task?.kind === 'create') params.set('task', 'create');
  if (task?.kind === 'join') params.set('join', normalizeInviteCode(task.code));
  return `/app/team?${params.toString()}`;
}

export type GoogleSignInProps = {
  plane: Pick<TeamPlane, 'linkGoogle' | 'awaitSignInElsewhere'>;
  surface: StripSurface;
  task?: SignInTask;
  // After the sign-in finished: linked in place, or switched to the account's own user (D-03).
  onSignedIn?(result: SignedIn): void;
  // The tab the panel opened (?signin=1): the button takes focus (T2).
  autoFocus?: boolean;
};

// In a tab, the Google button with its E16 line beneath it; in the side panel, the link to a tab,
// then "Waiting for sign-in in the other tab…".
export function GoogleSignIn(props: GoogleSignInProps) {
  return props.surface === 'panel' ? <PanelSignIn {...props} /> : <TabSignIn {...props} />;
}

function PanelSignIn({ plane, task = null }: GoogleSignInProps) {
  const [waiting, setWaiting] = useState(false);
  return (
    <div class="sign-in">
      <a
        class="button button-secondary"
        href={signInTabHref(task)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          setWaiting(true);
          plane.awaitSignInElsewhere();
        }}
      >
        {SIGN_IN_IN_NEW_TAB}
        <span class="visually-hidden">{OPENS_IN_NEW_TAB}</span>
      </a>
      {waiting && <p class="team-line is-secondary">{WAITING_OTHER_TAB}</p>}
    </div>
  );
}

function TabSignIn({ plane, onSignedIn, autoFocus }: GoogleSignInProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const errorId = useId();
  const own = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus === true) own.current?.focus();
  }, [autoFocus]);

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
        buttonRef={own}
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
  surface: StripSurface;
  // The tab the panel opened, with no task: this button takes focus.
  focusSignIn?: boolean;
  appCheckBlocked: boolean;
  onSignedIn?(result: SignedIn): void;
  // T11: the sign-out itself (the page runs the bank clear and the plane), and the bank's size.
  onSignOut(clearBank: boolean): Promise<SignOutResult>;
  bankSize(): Promise<number | null>;
  onSignedOut(bankCleared: boolean): void;
};

export function AccountSection({
  plane,
  session,
  team,
  surface,
  focusSignIn,
  appCheckBlocked,
  onSignedIn,
  onSignOut,
  bankSize,
  onSignedOut,
}: AccountSectionProps) {
  const titleId = useId();
  const ready = session?.kind === 'ready' ? session : null;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [examples, setExamples] = useState<number | null>(null);
  const signOutButton = useRef<HTMLButtonElement>(null);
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
          <p class="team-line is-secondary">
            {surface === 'panel' ? ANONYMOUS_HELPER_PANEL : ANONYMOUS_HELPER_TAB}
          </p>
          <GoogleSignIn
            plane={plane}
            surface={surface}
            onSignedIn={onSignedIn}
            autoFocus={focusSignIn}
          />
        </>
      ) : (
        <>
          <p class="team-line team-name-text">{signedInLine(ready.displayName)}</p>
          {team !== null && !team.sandbox && (
            <p class="team-line is-secondary team-name-text">{sandboxWhileInTeam(team.name)}</p>
          )}
          <div class="team-actions">
            <button
              ref={signOutButton}
              type="button"
              class="button button-secondary"
              onClick={() => {
                setDialogOpen(true);
                void bankSize().then(setExamples);
              }}
            >
              {SIGN_OUT}
            </button>
          </div>
        </>
      )}
      {/* Mounted whatever the session: signing out turns this section anonymous before the dialog
          closes, and the dialog must still report how it closed. */}
      <SignOutDialog
        open={dialogOpen}
        teamName={team !== null && !team.sandbox ? team.name : null}
        examples={examples}
        appCheckBlocked={appCheckBlocked}
        onSignOut={onSignOut}
        onClose={(outcome) => {
          setDialogOpen(false);
          if (outcome.signedOut) onSignedOut(outcome.bankCleared);
          else signOutButton.current?.focus();
        }}
      />
    </section>
  );
}
