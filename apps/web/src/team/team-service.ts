// Team structure over the data port (D-07, D-13, D-15): the sandbox and the current team. Firestore's
// rules are the only authority; this module just makes the writes the rules allow and reads back
// what membership says. It uses no import.meta.env, so the rules suite runs it against the emulator.
import {
  type DocData,
  portCode,
  SERVER_TIME,
  type TeamDataPort,
  type WriteOp,
} from '../platform/data-port.ts';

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
