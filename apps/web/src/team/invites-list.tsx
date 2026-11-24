// T7, "Invites" (04-UI-SPEC §12 T7; D-09, D-12), the lead's own: every invite of the team from the
// lead's constrained list, newest first, with its created and expiry dates. A live invite is revoked
// through an inline confirm ("Keep invite" takes focus); an expired one is deleted at once, since it
// already can't be used. After the confirmed write the row stays struck through for the session,
// and its tag takes focus. Codes show in full; the list grows with the page.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { ListRow, StruckRow } from '../ui/list-row.tsx';
import { InlineConfirm } from '../workspace/inline-confirm.tsx';
import { announce } from '../workspace/live-regions.tsx';
import { formatInviteCode } from './invite-code.ts';
import type { ListState, TeamPlane } from './team-plane.ts';
import { inviteExpiresAt, revokeInvite, sortInvites, type TeamInvite } from './team-service.ts';
import {
  actionFailed,
  DELETE_INVITE,
  deleteName,
  EXPIRED_TAG,
  INVITES_TITLE,
  inviteFacts,
  KEEP_INVITE,
  NO_INVITES,
  REVOKE_INVITE,
  REVOKED_TAG,
  revokedStatus,
  revokeName,
  revokeQuestion,
  TRY_AGAIN,
} from './team-text.ts';

export type InvitesListProps = {
  plane: Pick<TeamPlane, 'data'>;
  invites: ListState<TeamInvite>;
  appCheckBlocked: boolean;
};

type Failure = { invite: TeamInvite; expired: boolean; code: string };

export function SkeletonRows() {
  return (
    <ul class="list-rows" aria-hidden="true">
      {[0, 1, 2].map((row) => (
        <li key={row} class="list-row is-skeleton">
          <span class="skeleton-line" />
        </li>
      ))}
    </ul>
  );
}

export function InvitesList({ plane, invites, appCheckBlocked }: InvitesListProps) {
  const titleId = useId();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Invites this session revoked or deleted, after the confirmed write: they stay, struck through.
  const [struck, setStruck] = useState<readonly TeamInvite[]>([]);
  const [failed, setFailed] = useState<Failure | null>(null);
  const [focusCode, setFocusCode] = useState<string | null>(null);
  const struckTag = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (focusCode === null) return;
    struckTag.current?.focus();
    setFocusCode(null);
  }, [focusCode]);

  async function remove(invite: TeamInvite, expired: boolean): Promise<void> {
    if (busy !== null) return;
    setBusy(invite.code);
    setFailed(null);
    try {
      await revokeInvite(await plane.data(), invite.code);
      setConfirming(null);
      setStruck((before) => [...before.filter((s) => s.code !== invite.code), invite]);
      setFocusCode(invite.code);
      if (!expired) announce(revokedStatus(formatInviteCode(invite.code)));
    } catch (error) {
      setFailed({ invite, expired, code: portCode(error) });
    } finally {
      setBusy(null);
    }
  }

  const now = Date.now();
  const struckCodes = new Set(struck.map((invite) => invite.code));
  const live =
    invites.kind === 'ready' ? invites.items.filter((i) => !struckCodes.has(i.code)) : [];
  const rows = sortInvites([...live, ...struck]);

  return (
    <section class="card team-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {INVITES_TITLE}
      </h2>
      {invites.kind === 'loading' || invites.kind === 'idle' ? (
        <SkeletonRows />
      ) : rows.length === 0 ? (
        <p class="team-line">{NO_INVITES}</p>
      ) : (
        <ul class="list-rows">
          {rows.map((invite) => {
            const shown = formatInviteCode(invite.code);
            const expiresAt = inviteExpiresAt(invite);
            const facts = inviteFacts({ createdAt: invite.createdAt, expiresAt }, now);
            if (struckCodes.has(invite.code)) {
              return (
                <StruckRow
                  key={invite.code}
                  name={shown}
                  tag={REVOKED_TAG}
                  facts={facts}
                  tagRef={focusCode === invite.code ? struckTag : undefined}
                />
              );
            }
            const expired = now >= expiresAt;
            return (
              <ListRow
                key={invite.code}
                name={shown}
                tags={expired ? [EXPIRED_TAG] : []}
                facts={facts}
                confirm={
                  confirming === invite.code ? (
                    <InlineConfirm
                      question={revokeQuestion(shown)}
                      confirm={REVOKE_INVITE}
                      keep={KEEP_INVITE}
                      busy={busy === invite.code}
                      onConfirm={() => void remove(invite, false)}
                      onKeep={() => setConfirming(null)}
                    />
                  ) : undefined
                }
                actions={
                  expired ? (
                    <button
                      type="button"
                      class="text-button"
                      aria-label={deleteName(shown)}
                      aria-busy={busy === invite.code ? 'true' : undefined}
                      onClick={() => void remove(invite, true)}
                    >
                      {DELETE_INVITE}
                    </button>
                  ) : (
                    <button
                      type="button"
                      class="text-button"
                      aria-label={revokeName(shown)}
                      onClick={() => {
                        setFailed(null);
                        setConfirming(invite.code);
                      }}
                    >
                      {REVOKE_INVITE}
                    </button>
                  )
                }
              />
            );
          })}
        </ul>
      )}
      {failed !== null && (
        <div class="team-error" role="status">
          <p>
            {actionFailed(
              { kind: failed.expired ? 'delete-invite' : 'revoke-invite' },
              failed.code,
              { online: navigator.onLine, appCheckBlocked },
            )}
          </p>
          <button
            type="button"
            class="text-button"
            onClick={() => void remove(failed.invite, failed.expired)}
          >
            {TRY_AGAIN}
          </button>
        </div>
      )}
    </section>
  );
}
