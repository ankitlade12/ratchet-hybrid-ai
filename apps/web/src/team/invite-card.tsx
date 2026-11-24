// T6, "Invite agents" (04-UI-SPEC §12 T6; D-09): the lead's newest active invite in the
// InviteCodeBlock with its expiry, from the team's live invite list, or, with none, one line and
// "Create invite". A new invite moves focus to "Copy code"; "Create a new invite" makes another
// while the current code keeps working.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { InviteCodeBlock } from '../ui/invite-code-block.tsx';
import type { ListState, TeamPlane } from './team-plane.ts';
import {
  type CurrentTeam,
  createInvite,
  inviteExpiresAt,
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
  plane: Pick<TeamPlane, 'data'>;
  uid: string;
  team: CurrentTeam;
  // The team's invites, kept live by the plane while the Team page watches them.
  invites: ListState<TeamInvite>;
  appCheckBlocked: boolean;
  // "Create invite" takes focus once the card shows (after the team was created, §16).
  focusCreate?: boolean;
};

// The newest invite that still works, or none.
export function activeInvite(invites: readonly TeamInvite[], now: number): TeamInvite | null {
  return invites.find((invite) => inviteExpiresAt(invite) > now) ?? null;
}

export function InviteCard({
  plane,
  uid,
  team,
  invites,
  appCheckBlocked,
  focusCreate,
}: InviteCardProps) {
  // The invite this card just made, shown at once, before the list brings it.
  const [made, setMade] = useState<TeamInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [created, setCreated] = useState(false);
  const titleId = useId();
  const helperId = useId();
  const createButton = useRef<HTMLButtonElement>(null);
  const copyCode = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (focusCreate === true) createButton.current?.focus();
  }, [focusCreate]);

  const now = Date.now();
  const listed = invites.kind === 'ready' ? invites.items : [];
  // The newest live invite: the list's, or the one just made until the list brings it. Once the
  // list has it, the list alone decides, so a revoked invite never lingers here.
  useEffect(() => {
    if (made !== null && listed.some((entry) => entry.code === made.code)) setMade(null);
  }, [made, listed]);
  const invite = activeInvite(made === null ? listed : [made, ...listed], now);

  useEffect(() => {
    if (created) copyCode.current?.focus();
  }, [created, invite?.code]);

  async function create(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const port = await plane.data();
      setMade(await createInvite(port, uid, team));
      setCreated(true);
    } catch (error) {
      setFailed(portCode(error));
    } finally {
      setBusy(false);
    }
  }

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
