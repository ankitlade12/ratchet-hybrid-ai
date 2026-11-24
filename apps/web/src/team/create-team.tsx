// T4, "Create a team" (04-UI-SPEC §12 T4; D-08, D-11): signed out, one line and the Google button;
// signed in with Google, the team's name (1 to 60 characters) and the name the team sees (1 to 40,
// prefilled with the Google first name), as the rules allow them. "Create team" stays disabled with
// its reason until both have text, reads "Creating…" while the batch commits, and a failure keeps
// the typed names with E18 and its "Try again". A retry reuses the same team ID, so a batch that had
// already landed reads back as the team this user made (TEAM-01's idempotency edge).
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { TextField } from '../ui/text-field.tsx';
import type { StripSurface } from '../workspace/strip-items.ts';
import { GoogleSignIn } from './account-section.tsx';
import { firstNameFrom, type GoogleSignIn as SignedIn } from './auth-session.ts';
import type { TeamPlane } from './team-plane.ts';
import { type CreatedTeam, createTeam, MEMBER_NAME_MAX, TEAM_NAME_MAX } from './team-service.ts';
import {
  actionFailed,
  CREATE_TEAM,
  CREATING,
  ENTER_MEMBER_NAME,
  ENTER_TEAM_NAME,
  MEMBER_NAME_HELPER,
  MEMBER_NAME_LABEL,
  NEXT,
  SIGN_IN_TO_CREATE,
  TEAM_NAME_HELPER,
  TEAM_NAME_LABEL,
  TRY_AGAIN,
} from './team-text.ts';

export type ReadySession = { uid: string; isAnonymous: boolean; displayName: string | null };

export type CreateTeamProps = {
  plane: TeamPlane;
  session: ReadySession;
  // The first name the Google sign-in offered, for "Name your team sees".
  firstName: string | null;
  appCheckBlocked: boolean;
  // The side panel links to a tab that finishes the creation there (D-04).
  surface: StripSurface;
  // The tab the panel opened for this task: its Google button takes focus.
  focusSignIn?: boolean;
  onSignedIn(result: SignedIn): void;
  onCreated(team: CreatedTeam): void;
};

export function CreateTeam(props: CreateTeamProps) {
  if (props.session.isAnonymous) {
    return (
      <>
        <p class="team-next">{NEXT.signIn}</p>
        <p class="team-line">{SIGN_IN_TO_CREATE}</p>
        <GoogleSignIn
          plane={props.plane}
          surface={props.surface}
          task={{ kind: 'create' }}
          onSignedIn={props.onSignedIn}
          autoFocus={props.focusSignIn}
        />
      </>
    );
  }
  return <CreateForm {...props} />;
}

function CreateForm({ plane, session, firstName, appCheckBlocked, onCreated }: CreateTeamProps) {
  const [name, setName] = useState('');
  const [memberName, setMemberName] = useState(
    () => firstName ?? firstNameFrom(undefined, session.displayName) ?? '',
  );
  const touched = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // The ID this form's batch goes under, kept across retries.
  const attempt = useRef<string | null>(null);
  const reasonId = useId();
  const errorId = useId();

  // The Google first name can arrive after the form opens; it fills an untouched field.
  useEffect(() => {
    if (!touched.current && firstName !== null) setMemberName(firstName);
  }, [firstName]);

  const reason =
    name.trim() === '' ? ENTER_TEAM_NAME : memberName.trim() === '' ? ENTER_MEMBER_NAME : null;

  async function create(): Promise<void> {
    if (reason !== null || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const port = await plane.data();
      attempt.current ??= port.newId('teams');
      const team = await createTeam(port, session.uid, {
        name,
        memberName,
        teamId: attempt.current,
      });
      await plane.refreshTeam();
      onCreated(team);
    } catch (error) {
      setFailed(portCode(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p class="team-next">{NEXT.name}</p>
      <TextField
        label={TEAM_NAME_LABEL}
        value={name}
        onInput={setName}
        maxLength={TEAM_NAME_MAX}
        helper={TEAM_NAME_HELPER}
        autoComplete="off"
        onEnter={() => void create()}
      />
      <TextField
        label={MEMBER_NAME_LABEL}
        value={memberName}
        onInput={(value) => {
          touched.current = true;
          setMemberName(value);
        }}
        maxLength={MEMBER_NAME_MAX}
        helper={MEMBER_NAME_HELPER}
        autoComplete="off"
        onEnter={() => void create()}
      />
      <div class="team-actions">
        <button
          type="button"
          class="button button-secondary"
          aria-disabled={reason === null && !busy ? undefined : 'true'}
          aria-busy={busy ? 'true' : undefined}
          aria-describedby={reason !== null ? reasonId : failed !== null ? errorId : undefined}
          onClick={() => void create()}
        >
          {busy ? CREATING : CREATE_TEAM}
        </button>
        {reason !== null && (
          <p id={reasonId} class="disabled-reason">
            {reason}
          </p>
        )}
      </div>
      {failed !== null && (
        <div class="team-error" role="status">
          <p id={errorId}>
            {actionFailed({ kind: 'create-team' }, failed, {
              online: navigator.onLine,
              appCheckBlocked,
            })}
          </p>
          <button type="button" class="text-button" onClick={() => void create()}>
            {TRY_AGAIN}
          </button>
        </div>
      )}
    </>
  );
}
