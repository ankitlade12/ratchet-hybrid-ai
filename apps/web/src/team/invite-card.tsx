// T6, "Invite agents" (04-UI-SPEC §12 T6; D-09): the lead's newest active invite in the
// InviteCodeBlock with its expiry, or, with none, one line and "Create invite". A new invite moves
// focus to "Copy code"; "Create a new invite" makes another while the current code keeps working.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { InviteCodeBlock } from '../ui/invite-code-block.tsx';
import type { TeamPlane } from './team-plane.ts';
import {
  type CurrentTeam,
  createInvite,
  inviteExpiresAt,
  listInvites,
  type TeamInvite,
} from './team-service.ts';
import {
  actionFailed,
  CREATE_INVITE,
  CREATE_NEW_INVITE,
  CREATING,
  INVITE_TITLE,
  inviteExpiry,
  NEW_INVITE_HELPER,
  NO_INVITE,
  TRY_AGAIN,
} from './team-text.ts';

export type InviteCardProps = {
  plane: TeamPlane;
  uid: string;
  team: CurrentTeam;
  appCheckBlocked: boolean;
  // "Create invite" takes focus once the card shows (after the team was created, §16).
  focusCreate?: boolean;
};

// The newest invite that still works, or none.
export function activeInvite(invites: readonly TeamInvite[], now: number): TeamInvite | null {
  return invites.find((invite) => inviteExpiresAt(invite) > now) ?? null;
}

export function InviteCard({ plane, uid, team, appCheckBlocked, focusCreate }: InviteCardProps) {
  const [invite, setInvite] = useState<TeamInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [created, setCreated] = useState(false);
  const titleId = useId();
  const helperId = useId();
  const createButton = useRef<HTMLButtonElement>(null);
  const copyCode = useRef<HTMLButtonElement>(null);

  // The newest invite that still works, read once when the card opens.
  useEffect(() => {
    let live = true;
    plane
      .data()
      .then((port) => listInvites(port, team.teamId))
      .then(
        (invites) => {
          if (live) setInvite((shown) => shown ?? activeInvite(invites, Date.now()));
        },
        (error: unknown) => console.error(`Ratchet: invites failed to load (${portCode(error)})`),
      );
    return () => {
      live = false;
    };
  }, [plane, team.teamId]);

  useEffect(() => {
    if (focusCreate === true) createButton.current?.focus();
  }, [focusCreate]);

  useEffect(() => {
    if (created) copyCode.current?.focus();
  }, [created, invite?.code]);

  async function create(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const port = await plane.data();
      setInvite(await createInvite(port, uid, team));
      setCreated(true);
    } catch (error) {
      setFailed(portCode(error));
    } finally {
      setBusy(false);
    }
  }

  const now = Date.now();
  return (
    <section class="card team-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {INVITE_TITLE}
      </h2>
      {invite === null ? (
        <>
          <p class="team-line">{NO_INVITE}</p>
          <div class="team-actions">
            <button
              ref={createButton}
              type="button"
              class="button button-secondary"
              aria-busy={busy ? 'true' : undefined}
              onClick={() => void create()}
            >
              {busy ? CREATING : CREATE_INVITE}
            </button>
          </div>
        </>
      ) : (
        <>
          <InviteCodeBlock code={invite.code} copyCodeRef={copyCode}>
            <p class="team-line">{inviteExpiry(inviteExpiresAt(invite), now)}</p>
          </InviteCodeBlock>
          <div class="team-actions is-stacked">
            <button
              ref={createButton}
              type="button"
              class="text-button"
              aria-describedby={helperId}
              aria-busy={busy ? 'true' : undefined}
              onClick={() => void create()}
            >
              {busy ? CREATING : CREATE_NEW_INVITE}
            </button>
            <p id={helperId} class="team-line is-secondary">
              {NEW_INVITE_HELPER}
            </p>
          </div>
        </>
      )}
      {failed !== null && (
        <div class="team-error" role="status">
          <p>
            {actionFailed({ kind: 'create-invite' }, failed, {
              online: navigator.onLine,
              appCheckBlocked,
            })}
          </p>
          <button type="button" class="text-button" onClick={() => void create()}>
            {TRY_AGAIN}
          </button>
        </div>
      )}
    </section>
  );
}
