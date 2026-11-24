// T5, "Join a team" (04-UI-SPEC §12 T5; D-09, D-10, D-13): the invite code field with its live
// readout ("Reads as …", normalized as Crockford reads it), "Find team", and once the code is found
// the "Join {team}?" confirm with the name the team sees. The field and the readout work before any
// sign-in; looking a code up needs Google, so an anonymous "Find team" turns the button row into
// the sign-in form, and the lookup continues by itself once signed in. "Keep my sandbox" closes the
// confirm and keeps the code in the field.
import { useEffect, useId, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { TextField } from '../ui/text-field.tsx';
import type { StripSurface } from '../workspace/strip-items.ts';
import { GoogleSignIn } from './account-section.tsx';
import { firstNameFrom, type GoogleSignIn as SignedIn } from './auth-session.ts';
import type { ReadySession } from './create-team.tsx';
import { isInviteCode, normalizeInviteCode } from './invite-code.ts';
import type { TeamPlane } from './team-plane.ts';
import { findInvite, joinTeam, MEMBER_NAME_MAX, type TeamInvite } from './team-service.ts';
import {
  actionFailed,
  alreadyIn,
  CODE_NOT_FOUND,
  CODE_SHAPE,
  ENTER_MEMBER_NAME,
  FIND_TEAM,
  FINDING,
  INVITE_CODE_LABEL,
  INVITE_STOPPED,
  inviteExpired,
  JOIN_TEAM,
  JOINING,
  joinBody,
  joinQuestion,
  KEEP_SANDBOX,
  MEMBER_NAME_HELPER,
  MEMBER_NAME_LABEL,
  NEXT,
  readsAs,
  SIGN_IN_TO_JOIN,
  TRY_AGAIN,
} from './team-text.ts';

// More than a code with its separators could hold: longer input is no code (T5's long text).
const CODE_INPUT_MAX = 40;

export type JoinTeamProps = {
  plane: TeamPlane;
  session: ReadySession;
  // The field's text, kept by the page so ?join= and "Keep my sandbox" keep it.
  code: string;
  onCode(text: string): void;
  // Look the code up as soon as a Google session exists (?join= arrivals, an anonymous Find).
  autoFind: boolean;
  onAutoFind(on: boolean): void;
  firstName: string | null;
  appCheckBlocked: boolean;
  // The side panel links to a tab that finishes the join there, carrying the code (D-04).
  surface: StripSurface;
  // The tab the panel opened for this task: its Google button takes focus.
  focusSignIn?: boolean;
  onSignedIn(result: SignedIn): void;
  onJoined(teamName: string): void;
  // "Keep my sandbox": ?join leaves the URL.
  onKeepSandbox(): void;
};

type Lookup =
  | { kind: 'idle' }
  | { kind: 'finding' }
  | { kind: 'failed'; message: string }
  | { kind: 'found'; invite: TeamInvite };

export function JoinTeam(props: JoinTeamProps) {
  const { plane, session, code, onCode, autoFind, onAutoFind, appCheckBlocked } = props;
  const [lookup, setLookup] = useState<Lookup>({ kind: 'idle' });
  const normalized = normalizeInviteCode(code);
  const context = () => ({ online: navigator.onLine, appCheckBlocked });

  async function find(target: string): Promise<void> {
    setLookup({ kind: 'finding' });
    try {
      const port = await plane.data();
      const now = Date.now();
      const found = await findInvite(port, target, now);
      if (found.kind === 'not-found') setLookup({ kind: 'failed', message: CODE_NOT_FOUND });
      else if (found.kind === 'expired') {
        setLookup({ kind: 'failed', message: inviteExpired(found.expiresAt, now) });
      } else setLookup({ kind: 'found', invite: found.invite });
    } catch (error) {
      setLookup({
        kind: 'failed',
        message: actionFailed({ kind: 'join', team: 'the team' }, portCode(error), context()),
      });
    }
  }

  // A Google session with a lookup waiting: it runs now, once.
  useEffect(() => {
    if (!autoFind || session.isAnonymous) return;
    onAutoFind(false);
    if (isInviteCode(normalized)) void find(normalized);
    else setLookup({ kind: 'failed', message: CODE_SHAPE });
  }, [autoFind, session.isAnonymous]);

  function pressFind(): void {
    if (code.trim() === '' || lookup.kind === 'finding') return;
    if (!isInviteCode(normalized)) {
      setLookup({ kind: 'failed', message: CODE_SHAPE });
      return;
    }
    if (session.isAnonymous) {
      onAutoFind(true);
      return;
    }
    void find(normalized);
  }

  if (lookup.kind === 'found') {
    return (
      <JoinConfirm
        {...props}
        invite={lookup.invite}
        onKeep={() => {
          setLookup({ kind: 'idle' });
          props.onKeepSandbox();
        }}
        context={context}
      />
    );
  }

  const signingIn = session.isAnonymous && autoFind;
  const empty = code.trim() === '';
  return (
    <>
      <p class="team-next">{NEXT.code}</p>
      <TextField
        label={INVITE_CODE_LABEL}
        value={code}
        onInput={(text) => {
          onCode(text);
          if (lookup.kind === 'failed') setLookup({ kind: 'idle' });
        }}
        maxLength={CODE_INPUT_MAX}
        readout={empty ? null : readsAs(normalized)}
        error={lookup.kind === 'failed' ? lookup.message : null}
        autoComplete="off"
        autoCapitalize="characters"
        spellcheck={false}
        onEnter={pressFind}
      />
      {signingIn ? (
        <>
          <p class="team-line">{SIGN_IN_TO_JOIN}</p>
          <GoogleSignIn
            plane={plane}
            surface={props.surface}
            task={{ kind: 'join', code }}
            onSignedIn={props.onSignedIn}
            autoFocus={props.focusSignIn}
          />
        </>
      ) : (
        <div class="team-actions">
          <button
            type="button"
            class="button button-secondary"
            aria-disabled={empty || lookup.kind === 'finding' ? 'true' : undefined}
            aria-busy={lookup.kind === 'finding' ? 'true' : undefined}
            onClick={pressFind}
          >
            {lookup.kind === 'finding' ? FINDING : FIND_TEAM}
          </button>
        </div>
      )}
    </>
  );
}

type JoinConfirmProps = JoinTeamProps & {
  invite: TeamInvite;
  onKeep(): void;
  context(): { online: boolean; appCheckBlocked: boolean };
};

function JoinConfirm({
  plane,
  session,
  invite,
  firstName,
  onJoined,
  onKeep,
  context,
}: JoinConfirmProps) {
  const [memberName, setMemberName] = useState(
    () => firstName ?? firstNameFrom(undefined, session.displayName) ?? '',
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ message: string; retry: boolean } | null>(null);
  const reasonId = useId();
  const reason = memberName.trim() === '' ? ENTER_MEMBER_NAME : null;

  async function join(): Promise<void> {
    if (reason !== null || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const port = await plane.data();
      const outcome = await joinTeam(port, session.uid, {
        teamId: invite.teamId,
        code: invite.code,
        memberName,
      });
      await plane.refreshTeam();
      if (outcome === 'already-member') {
        setFailed({ message: alreadyIn(invite.teamName), retry: false });
        return;
      }
      onJoined(invite.teamName);
    } catch (error) {
      const code = portCode(error);
      setFailed(
        code === 'permission-denied' && context().online
          ? { message: INVITE_STOPPED, retry: false }
          : {
              message: actionFailed({ kind: 'join', team: invite.teamName }, code, context()),
              retry: true,
            },
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p class="team-next">{NEXT.confirm}</p>
      <h3 class="team-confirm-title team-name-text">{joinQuestion(invite.teamName)}</h3>
      <p class="team-line">{joinBody(invite.teamName)}</p>
      <TextField
        label={MEMBER_NAME_LABEL}
        value={memberName}
        onInput={setMemberName}
        maxLength={MEMBER_NAME_MAX}
        helper={MEMBER_NAME_HELPER}
        autoComplete="off"
        onEnter={() => void join()}
      />
      <div class="team-actions">
        <button
          type="button"
          class="button button-secondary"
          aria-disabled={reason === null && !busy ? undefined : 'true'}
          aria-busy={busy ? 'true' : undefined}
          aria-describedby={reason === null ? undefined : reasonId}
          onClick={() => void join()}
        >
          {busy ? JOINING : JOIN_TEAM}
        </button>
        <button type="button" class="text-button" onClick={onKeep}>
          {KEEP_SANDBOX}
        </button>
        {reason !== null && (
          <p id={reasonId} class="disabled-reason">
            {reason}
          </p>
        )}
      </div>
      {failed !== null && (
        <div class="team-error" role="status">
          <p>{failed.message}</p>
          {failed.retry && (
            <button type="button" class="text-button" onClick={() => void join()}>
              {TRY_AGAIN}
            </button>
          )}
        </div>
      )}
    </>
  );
}
