// Team structure over the data port (D-07 to D-14, D-15): the sandbox, the current team, real
// teams, invites, joins, removal and leaving. Firestore's rules are the only authority; this module
// makes the writes the rules allow and reads back what membership says. It uses no import.meta.env,
// so the rules suite runs it against the emulator with two signed-in users.
import {
  type DocData,
  type DocEntry,
  portCode,
  SERVER_TIME,
  type TeamDataPort,
  type WriteOp,
} from '../platform/data-port.ts';
import { newInviteCode } from './invite-code.ts';

export type TeamRole = 'lead' | 'agent';

// The team this user's counts and dashboard go to now (D-13): membership decides it, never the
// pointer alone.
export type CurrentTeam = {
  teamId: string;
  name: string;
  sandbox: boolean;
  role: TeamRole;
  // When this user joined it, epoch ms (0 while the server time is unknown).
  since: number;
};

export const SANDBOX_NAME = 'Sandbox';
export const SANDBOX_MEMBER_NAME = 'You';

export const teamPath = (teamId: string) => `teams/${teamId}`;
export const memberPath = (teamId: string, uid: string) => `teams/${teamId}/members/${uid}`;
export const userPath = (uid: string) => `users/${uid}`;

// The sandbox's one batch: the team, its lead membership and the user's pointer to it (D-07).
export function sandboxBatch(uid: string): WriteOp[] {
  return [
    {
      op: 'set',
      path: teamPath(uid),
      data: { name: SANDBOX_NAME, createdBy: uid, createdAt: SERVER_TIME, sandbox: true },
    },
    {
      op: 'set',
      path: memberPath(uid, uid),
      data: { role: 'lead', joinedAt: SERVER_TIME, name: SANDBOX_MEMBER_NAME },
    },
    { op: 'set', path: userPath(uid), data: { teamId: uid, updatedAt: SERVER_TIME } },
  ];
}

// The document, or null when it doesn't exist or this user may not read it: a team's documents are
// readable only by its members, so "not a member" and "no such team" read alike.
async function readable(port: TeamDataPort, path: string): Promise<DocData | null> {
  try {
    return await port.get(path);
  } catch (error) {
    if (portCode(error) === 'permission-denied') return null;
    throw error;
  }
}

// A refusal on the user's own member document is the loss of that membership (D-14) only while the
// user can still read their own pointer. App Check refusing this browser refuses that read too, and
// so does Firestore once another context has signed this user out: neither says anything about the
// membership.
export async function refusalIsLoss(port: TeamDataPort, uid: string): Promise<boolean> {
  try {
    await port.get(userPath(uid));
    return true;
  } catch {
    return false;
  }
}

// Makes the user's sandbox, teams/{uid}, unless it exists. Two contexts racing make one: the
// loser's batch is denied (its member create needs the team not to exist yet), so it reads the
// team back and succeeds when it is there.
export async function ensureSandbox(
  port: TeamDataPort,
  uid: string,
): Promise<{ created: boolean }> {
  if ((await readable(port, teamPath(uid))) !== null) return { created: false };
  try {
    await port.commit(sandboxBatch(uid));
    return { created: true };
  } catch (error) {
    if (portCode(error) === 'permission-denied' && (await readable(port, teamPath(uid))) !== null) {
      return { created: false };
    }
    throw error;
  }
}

function asRole(value: unknown): TeamRole | null {
  return value === 'lead' || value === 'agent' ? value : null;
}

// The team, from the user's membership in it, or null when the user isn't a member.
async function teamOf(
  port: TeamDataPort,
  teamId: string,
  uid: string,
): Promise<CurrentTeam | null> {
  const member = await readable(port, memberPath(teamId, uid));
  const role = asRole(member?.role);
  if (member === null || role === null) return null;
  const team = await readable(port, teamPath(teamId));
  if (team === null) return null;
  return {
    teamId,
    name: typeof team.name === 'string' ? team.name : '',
    sandbox: team.sandbox === true,
    role,
    since: typeof member.joinedAt === 'number' ? member.joinedAt : 0,
  };
}

// The user's current team: the one the pointer names, if the user is still a member of it, else the
// sandbox. The pointer routes counts and the dashboard but never grants anything (D-13, D-14).
export async function readCurrentTeam(
  port: TeamDataPort,
  uid: string,
): Promise<CurrentTeam | null> {
  const pointer = await readable(port, userPath(uid));
  const named = typeof pointer?.teamId === 'string' ? pointer.teamId : null;
  if (named !== null && named !== uid) {
    const team = await teamOf(port, named, uid);
    if (team !== null) return team;
  }
  return teamOf(port, uid, uid);
}

// meta: the current team, for offline boots and the recorder's team key (D-27).
export const TEAM_CURRENT_KEY = 'team:current';
export type StoredTeam = CurrentTeam & { uid: string };

export function parseStoredTeam(value: unknown): StoredTeam | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.uid !== 'string' ||
    typeof v.teamId !== 'string' ||
    typeof v.name !== 'string' ||
    typeof v.sandbox !== 'boolean' ||
    (v.role !== 'lead' && v.role !== 'agent') ||
    typeof v.since !== 'number'
  ) {
    return null;
  }
  return {
    uid: v.uid,
    teamId: v.teamId,
    name: v.name,
    sandbox: v.sandbox,
    role: v.role,
    since: v.since,
  };
}

// Real teams (D-08 to D-12) ---------------------------------------------------------------------

export const TEAM_NAME_MAX = 60;
export const MEMBER_NAME_MAX = 40;
// An invite works for 7 days from its server-set createdAt (D-09, as the rules compute it).
export const INVITE_TTL_MS = 7 * 86_400_000;

export const invitePath = (code: string) => `invites/${code}`;
export const membersPath = (teamId: string) => `teams/${teamId}/members`;
// The code each agent joined with (review A-WR-01): readable only by that agent and the lead, and
// listed only by the lead, so teammates never receive each other's codes.
export const joinPath = (teamId: string, uid: string) => `teams/${teamId}/joins/${uid}`;
export const joinsPath = (teamId: string) => `teams/${teamId}/joins`;
export const INVITES = 'invites';

export type TeamMember = {
  uid: string;
  role: TeamRole;
  // What the member chose for their team to see (D-11); never an email.
  name: string;
  joinedAt: number;
  // The code an agent joined with, in the lead's view only (from the joins listing); null for the
  // lead, and for everyone in an agent's view.
  inviteCode: string | null;
};

export type TeamInvite = {
  code: string;
  teamId: string;
  teamName: string;
  createdBy: string;
  // Server time, epoch ms; the invite expires 7 days later.
  createdAt: number;
};

export const inviteExpiresAt = (invite: Pick<TeamInvite, 'createdAt'>) =>
  invite.createdAt + INVITE_TTL_MS;

// A member document holds no code; the lead's view adds codes with withJoinCodes.
export function parseMember(uid: string, data: DocData): TeamMember | null {
  const role = asRole(data.role);
  if (role === null || typeof data.name !== 'string') return null;
  return {
    uid,
    role,
    name: data.name,
    joinedAt: typeof data.joinedAt === 'number' ? data.joinedAt : 0,
    inviteCode: null,
  };
}

// The lead's view of the members: each agent's code from the lead's joins listing, by uid. A
// member with no joins document keeps null, so "Also revoke their invite" isn't offered for them.
export function withJoinCodes(
  members: readonly TeamMember[],
  joins: readonly DocEntry[],
): TeamMember[] {
  const codes = new Map<string, string>();
  for (const entry of joins) {
    if (typeof entry.data.inviteCode === 'string') codes.set(entry.id, entry.data.inviteCode);
  }
  return members.map((member) => ({ ...member, inviteCode: codes.get(member.uid) ?? null }));
}

export function parseInvite(code: string, data: DocData): TeamInvite | null {
  if (
    typeof data.teamId !== 'string' ||
    typeof data.teamName !== 'string' ||
    typeof data.createdBy !== 'string'
  ) {
    return null;
  }
  return {
    code,
    teamId: data.teamId,
    teamName: data.teamName,
    createdBy: data.createdBy,
    createdAt: typeof data.createdAt === 'number' ? data.createdAt : 0,
  };
}

const pointerTo = (uid: string, teamId: string): WriteOp => ({
  op: 'set',
  path: userPath(uid),
  data: { teamId, updatedAt: SERVER_TIME },
});

// Whether this user made the team and leads it: a retried creation batch reads back as success.
async function ledBy(port: TeamDataPort, teamId: string, uid: string): Promise<string | null> {
  const team = await readable(port, teamPath(teamId));
  const member = await readable(port, memberPath(teamId, uid));
  if (team === null || member === null) return null;
  if (team.createdBy !== uid || team.sandbox !== false || member.role !== 'lead') return null;
  return typeof team.name === 'string' ? team.name : null;
}

export type CreatedTeam = { teamId: string; name: string };

// A real team (D-08): its document, its lead's membership and the user's pointer, in one batch
// (the rules want all three together). The ID is a 20-character auto ID, never uid-shaped (Pitfall
// 7). Pass the same teamId to retry: a batch that already landed is refused as a whole (the team
// exists now), and the team this user made reads back, which is success (TEAM-01's edge).
export async function createTeam(
  port: TeamDataPort,
  uid: string,
  input: { name: string; memberName: string; teamId?: string },
): Promise<CreatedTeam> {
  const name = input.name.trim();
  const teamId = input.teamId ?? port.newId('teams');
  try {
    await port.commit([
      {
        op: 'set',
        path: teamPath(teamId),
        data: { name, createdBy: uid, createdAt: SERVER_TIME, sandbox: false },
      },
      {
        op: 'set',
        path: memberPath(teamId, uid),
        data: { role: 'lead', joinedAt: SERVER_TIME, name: input.memberName.trim() },
      },
      pointerTo(uid, teamId),
    ]);
    return { teamId, name };
  } catch (error) {
    if (portCode(error) !== 'permission-denied') throw error;
    const made = await ledBy(port, teamId, uid);
    if (made === null) throw error;
    return { teamId, name: made };
  }
}

// A new invite for the lead's real team (D-09): a fresh 80-bit code, the team's own name for the
// joiner's "Join {team}?", and the server's time, which the expiry counts from. Read back once so
// the card shows the server's createdAt; the local clock stands in if that read fails.
export async function createInvite(
  port: TeamDataPort,
  uid: string,
  team: { teamId: string; name: string },
  now: () => number = Date.now,
): Promise<TeamInvite> {
  const code = newInviteCode();
  await port.commit([
    {
      op: 'set',
      path: invitePath(code),
      data: { teamId: team.teamId, teamName: team.name, createdBy: uid, createdAt: SERVER_TIME },
    },
  ]);
  const fallback: TeamInvite = {
    code,
    teamId: team.teamId,
    teamName: team.name,
    createdBy: uid,
    createdAt: now(),
  };
  try {
    const stored = await port.get(invitePath(code));
    return (stored === null ? null : parseInvite(code, stored)) ?? fallback;
  } catch {
    return fallback;
  }
}

export type InviteLookup =
  | { kind: 'not-found' }
  | { kind: 'expired'; invite: TeamInvite; expiresAt: number }
  | { kind: 'found'; invite: TeamInvite; expiresAt: number };

// A code a Google user typed (D-09, D-10): absent (never made, or revoked), expired 7 days after its
// createdAt, or found with its team's name. Only a get: nobody can list invites but their lead.
export async function findInvite(
  port: TeamDataPort,
  code: string,
  now: number,
): Promise<InviteLookup> {
  const stored = await port.get(invitePath(code));
  const invite = stored === null ? null : parseInvite(code, stored);
  if (invite === null) return { kind: 'not-found' };
  const expiresAt = inviteExpiresAt(invite);
  return now >= expiresAt
    ? { kind: 'expired', invite, expiresAt }
    : { kind: 'found', invite, expiresAt };
}

export type JoinOutcome = 'joined' | 'already-member';

// The join (D-10): the member document (role agent, the server's joinedAt and the chosen name), the
// joins document with the code, and the pointer, in one batch; the rules check the code against its
// invite and create the two documents only together (A-WR-01). A member who joins again is told so
// and nothing is written; a retried join that already landed reads back as joined.
export async function joinTeam(
  port: TeamDataPort,
  uid: string,
  input: { teamId: string; code: string; memberName: string },
): Promise<JoinOutcome> {
  if ((await readable(port, memberPath(input.teamId, uid))) !== null) return 'already-member';
  try {
    await port.commit([
      {
        op: 'set',
        path: memberPath(input.teamId, uid),
        data: { role: 'agent', joinedAt: SERVER_TIME, name: input.memberName.trim() },
      },
      { op: 'set', path: joinPath(input.teamId, uid), data: { inviteCode: input.code } },
      pointerTo(uid, input.teamId),
    ]);
    return 'joined';
  } catch (error) {
    if (
      portCode(error) === 'permission-denied' &&
      (await readable(port, memberPath(input.teamId, uid))) !== null
    ) {
      return 'joined';
    }
    throw error;
  }
}

const ROLE_ORDER: Readonly<Record<TeamRole, number>> = { lead: 0, agent: 1 };

// The lead first, then agents in the order they joined.
export function sortMembers(members: readonly TeamMember[]): TeamMember[] {
  return [...members].sort(
    (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.joinedAt - b.joinedAt,
  );
}

// Newest first (T7).
export function sortInvites(invites: readonly TeamInvite[]): TeamInvite[] {
  return [...invites].sort((a, b) => b.createdAt - a.createdAt);
}

export async function listMembers(port: TeamDataPort, teamId: string): Promise<TeamMember[]> {
  const entries = await port.query(membersPath(teamId), []);
  return sortMembers(entries.flatMap((entry) => parseMember(entry.id, entry.data) ?? []));
}

// The lead's own list (D-09, research): a query constrained by teamId, the only list the rules allow.
export const invitesOf = (teamId: string) => [['teamId', '==', teamId]] as const;

export async function listInvites(port: TeamDataPort, teamId: string): Promise<TeamInvite[]> {
  const entries = await port.query(INVITES, invitesOf(teamId));
  return sortInvites(entries.flatMap((entry) => parseInvite(entry.id, entry.data) ?? []));
}

// A target of a refused delete, read again: still there, gone, or refused to this user.
async function readBack(port: TeamDataPort, path: string): Promise<'there' | 'gone' | 'refused'> {
  try {
    return (await port.get(path)) === null ? 'gone' : 'there';
  } catch (error) {
    if (portCode(error) === 'permission-denied') return 'refused';
    throw error;
  }
}

// Deletes as one batch, made idempotent (TEAM-02's edges): the rules read the document a delete
// removes, so deleting one that is already gone is refused. A refused batch reads each target again
// and sends only what is still there, with the rest of the batch; when every target is gone, it is
// done. A refusal with every target still there is real, and is thrown. So is a refused read-back
// (review A CR-02): App Check or a changed session may have refused it, and then nothing is known to
// be gone, unless `refusedIsGone` says this refusal means it is.
async function deleteIdempotent(
  port: TeamDataPort,
  paths: readonly string[],
  rest: readonly WriteOp[] = [],
  refusedIsGone: () => Promise<boolean> = async () => false,
): Promise<void> {
  const ops = (targets: readonly string[]): WriteOp[] => [
    ...targets.map((path): WriteOp => ({ op: 'delete', path })),
    ...rest,
  ];
  try {
    await port.commit(ops(paths));
    return;
  } catch (error) {
    if (portCode(error) !== 'permission-denied') throw error;
    const left: string[] = [];
    for (const path of paths) {
      const target = await readBack(port, path);
      if (target === 'refused' && !(await refusedIsGone())) throw error;
      if (target === 'there') left.push(path);
    }
    if (left.length === paths.length) throw error;
    if (left.length === 0 && rest.length === 0) return;
    await port.commit(ops(left));
  }
}

// The lead removes an agent (D-12): their member document and their joins document, and with
// `revokeInvite` the code they joined with, in the same batch (Pitfall 9): otherwise they could
// rejoin with it until it expires. Removing someone who is already gone, or revoking a code already
// deleted, ends in the same state with no error.
export async function removeMember(
  port: TeamDataPort,
  input: { teamId: string; uid: string; inviteCode: string | null; revokeInvite: boolean },
): Promise<void> {
  const paths = [memberPath(input.teamId, input.uid), joinPath(input.teamId, input.uid)];
  if (input.revokeInvite && input.inviteCode !== null) paths.push(invitePath(input.inviteCode));
  await deleteIdempotent(port, paths);
}

// The lead revokes (or deletes an expired) invite: agents who already joined stay.
export async function revokeInvite(port: TeamDataPort, code: string): Promise<void> {
  await deleteIdempotent(port, [invitePath(code)]);
}

// An agent leaves (D-12): their member document and their joins document go and their pointer goes
// back to the sandbox, in one batch. If the lead removed them meanwhile, the pointer still moves and
// nothing fails (TEAM-02's race): the member document they can no longer read counts as gone while
// their own pointer still reads (refusalIsLoss). A lead can't leave: the rules keep every lead's
// membership.
export async function leaveTeam(port: TeamDataPort, uid: string, teamId: string): Promise<void> {
  await deleteIdempotent(
    port,
    [memberPath(teamId, uid), joinPath(teamId, uid)],
    [pointerTo(uid, uid)],
    () => refusalIsLoss(port, uid),
  );
}
