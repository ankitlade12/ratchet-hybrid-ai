// T8, "Members" (04-UI-SPEC §12 T8; D-11, D-12, Pitfall 9): every member of the team, the lead first,
// each with the name they chose, their role and when they joined. The lead removes an agent through
// an inline confirm whose "Also revoke their invite ({code})" is checked by default, since a removed
// agent could otherwise rejoin with the same code until it expires; the box is hidden once that
// invite is gone. After the confirmed write the row stays struck through for the session and its tag
// takes focus. Agents see the list without actions. Names wrap, never truncated.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { portCode } from '../platform/data-port.ts';
import { Checkbox } from '../ui/checkbox.tsx';
import { ListRow, StruckRow } from '../ui/list-row.tsx';
import { InlineConfirm } from '../workspace/inline-confirm.tsx';
import { announce } from '../workspace/live-regions.tsx';
import { formatInviteCode } from './invite-code.ts';
import { SkeletonRows } from './invites-list.tsx';
import type { ListState, TeamPlane } from './team-plane.ts';
import {
  type CurrentTeam,
  removeMember,
  sortMembers,
  type TeamInvite,
  type TeamMember,
} from './team-service.ts';
import {
  ALSO_REVOKE_HELPER,
  actionFailed,
  alsoRevoke,
  joinedOn,
  KEEP_MEMBER,
  MEMBERS_TITLE,
  memberName,
  membersLine,
  ONLY_LEAD_MANAGES,
  REMOVE_MEMBER,
  REMOVED_TAG,
  removedStatus,
  removeLabel,
  removeName,
  removeQuestion,
  roleTag,
  TRY_AGAIN,
} from './team-text.ts';

export type MembersListProps = {
  plane: Pick<TeamPlane, 'data'>;
  team: CurrentTeam;
  uid: string;
  members: ListState<TeamMember>;
  // The lead's invites, to know whether a member's code still exists.
  invites: ListState<TeamInvite>;
  appCheckBlocked: boolean;
};

type Failure = { member: TeamMember; revoke: boolean; code: string };

export function MembersList({
  plane,
  team,
  uid,
  members,
  invites,
  appCheckBlocked,
}: MembersListProps) {
  const titleId = useId();
  const lead = team.role === 'lead';
  const [confirming, setConfirming] = useState<string | null>(null);
  const [revoke, setRevoke] = useState(true);
  const [busy, setBusy] = useState(false);
  const [struck, setStruck] = useState<readonly TeamMember[]>([]);
  const [failed, setFailed] = useState<Failure | null>(null);
  const [focusUid, setFocusUid] = useState<string | null>(null);
  const struckTag = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (focusUid === null) return;
    struckTag.current?.focus();
    setFocusUid(null);
  }, [focusUid]);

  // The member's code still exists while the lead's list holds it; unknown counts as there.
  const inviteLive = (code: string | null) =>
    code !== null &&
    (invites.kind !== 'ready' || invites.items.some((invite) => invite.code === code));

  async function remove(member: TeamMember, withRevoke: boolean): Promise<void> {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await removeMember(await plane.data(), {
        teamId: team.teamId,
        uid: member.uid,
        inviteCode: member.inviteCode,
        revokeInvite: withRevoke && inviteLive(member.inviteCode),
      });
      setConfirming(null);
      setStruck((before) => [...before.filter((s) => s.uid !== member.uid), member]);
      setFocusUid(member.uid);
      announce(removedStatus(member.name));
    } catch (error) {
      setFailed({ member, revoke: withRevoke, code: portCode(error) });
    } finally {
      setBusy(false);
    }
  }

  const now = Date.now();
  const struckUids = new Set(struck.map((member) => member.uid));
  const live = members.kind === 'ready' ? members.items.filter((m) => !struckUids.has(m.uid)) : [];
  const rows = sortMembers([...live, ...struck]);

  return (
    <section class="card team-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {MEMBERS_TITLE}
      </h2>
      {members.kind === 'loading' || members.kind === 'idle' ? (
        <SkeletonRows />
      ) : (
        <>
          {members.kind === 'ready' && <p class="team-line">{membersLine(live.length)}</p>}
          {!lead && <p class="team-line is-secondary">{ONLY_LEAD_MANAGES}</p>}
          <ul class="list-rows">
            {rows.map((member) => {
              const name = memberName(member.name, member.uid === uid);
              const facts = joinedOn(member.joinedAt, now);
              if (struckUids.has(member.uid)) {
                return (
                  <StruckRow
                    key={member.uid}
                    name={name}
                    tag={REMOVED_TAG}
                    facts={facts}
                    tagRef={focusUid === member.uid ? struckTag : undefined}
                  />
                );
              }
              const removable = lead && member.role === 'agent';
              const code = member.inviteCode;
              return (
                <ListRow
                  key={member.uid}
                  name={name}
                  tags={[roleTag(member.role)]}
                  facts={facts}
                  confirm={
                    confirming === member.uid ? (
                      <InlineConfirm
                        question={removeQuestion(member.name, team.name)}
                        confirm={REMOVE_MEMBER}
                        keep={KEEP_MEMBER}
                        busy={busy}
                        onConfirm={() => void remove(member, revoke)}
                        onKeep={() => setConfirming(null)}
                      >
                        {code !== null && inviteLive(code) && (
                          <Checkbox
                            label={alsoRevoke(formatInviteCode(code))}
                            checked={revoke}
                            onChange={setRevoke}
                            helper={ALSO_REVOKE_HELPER}
                            onEscape={() => setConfirming(null)}
                          />
                        )}
                      </InlineConfirm>
                    ) : undefined
                  }
                  actions={
                    removable ? (
                      <button
                        type="button"
                        class="text-button"
                        aria-label={removeName(member.name, team.name)}
                        onClick={() => {
                          setFailed(null);
                          setRevoke(true);
                          setConfirming(member.uid);
                        }}
                      >
                        {removeLabel(member.name)}
                      </button>
                    ) : undefined
                  }
                />
              );
            })}
          </ul>
        </>
      )}
      {failed !== null && (
        <div class="team-error" role="status">
          <p>
            {actionFailed({ kind: 'remove', name: failed.member.name }, failed.code, {
              online: navigator.onLine,
              appCheckBlocked,
            })}
          </p>
          <button
            type="button"
            class="text-button"
            onClick={() => void remove(failed.member, failed.revoke)}
          >
            {TRY_AGAIN}
          </button>
        </div>
      )}
    </section>
  );
}
