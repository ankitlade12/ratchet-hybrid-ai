import { describe, expect, test } from 'vitest';
import {
  type DocData,
  isIncrement,
  isServerTime,
  PortError,
  type PortScalar,
  type TeamDataPort,
} from '../platform/data-port.ts';
import {
  invitePath,
  leaveTeam,
  memberPath,
  removeMember,
  revokeInvite,
  userPath,
} from './team-service.ts';

// The lead's revoke and remove and an agent's leave, made idempotent (TEAM-02's edges), against an
// in-memory store with the one rule they lean on: deleting a document that doesn't exist is refused,
// because the rules read the document a delete removes. `refuses` names what else is refused: App
// Check refusing this browser refuses every read and write; an agent the lead removed can no longer
// read their own member document. tests/rules/team-service.test.ts runs the same calls against the
// real rules.

type Doc = Record<string, PortScalar>;
type Refuses = (op: 'get' | 'commit', path: string) => boolean;

function store(seed: Record<string, Doc>, refuses: Refuses = () => false) {
  const docs = new Map<string, Doc>(Object.entries(seed));
  const port: TeamDataPort = {
    async get(path) {
      if (refuses('get', path)) throw new PortError('permission-denied');
      const data = docs.get(path);
      return data === undefined ? null : ({ ...data } as DocData);
    },
    async query() {
      return [];
    },
    async commit(ops) {
      for (const op of ops) {
        if (refuses('commit', op.path) || (op.op === 'delete' && !docs.has(op.path))) {
          throw new PortError('permission-denied');
        }
      }
      for (const op of ops) {
        if (op.op === 'delete') {
          docs.delete(op.path);
          continue;
        }
        const next: Doc = {};
        for (const [key, value] of Object.entries(op.data)) {
          next[key] = isServerTime(value) ? 0 : isIncrement(value) ? value.$increment : value;
        }
        docs.set(op.path, next);
      }
    },
    listen: () => () => {},
    listenQuery: () => () => {},
    newId: () => 'x'.repeat(20),
  };
  return { port, docs };
}

const TEAM = 'TeamAutoId0000000001';
const AGENT = 'agentUid'.padEnd(28, '0');
const CODE = '7K3M9QXR2B5T8VWZ';
const MEMBER = memberPath(TEAM, AGENT);
const INVITE = invitePath(CODE);
const POINTER = userPath(AGENT);
const appCheckRefuses: Refuses = () => true;

// Review A CR-02: a refused batch is read back to learn what is already gone, and that read can be
// refused too. Then nothing is known to be deleted, so "Revoked" or "Removed" would be false: the
// invite would still work for its 7 days, and the agent would keep their membership.
describe('a read-back that is refused too fails the action', () => {
  test('revoking an invite while App Check refuses every request fails, and the invite stays', async () => {
    const { port, docs } = store({ [INVITE]: { teamId: TEAM } }, appCheckRefuses);
    await expect(revokeInvite(port, CODE)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(docs.has(INVITE)).toBe(true);
  });

  test('removing an agent while App Check refuses every request fails, and they and their code stay', async () => {
    const { port, docs } = store(
      { [MEMBER]: { role: 'agent' }, [INVITE]: { teamId: TEAM } },
      appCheckRefuses,
    );
    await expect(
      removeMember(port, { teamId: TEAM, uid: AGENT, inviteCode: CODE, revokeInvite: true }),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect([docs.has(MEMBER), docs.has(INVITE)]).toEqual([true, true]);
  });

  test('leaving while App Check refuses every request fails, and the membership and pointer stay', async () => {
    const { port, docs } = store(
      { [MEMBER]: { role: 'agent' }, [POINTER]: { teamId: TEAM } },
      appCheckRefuses,
    );
    await expect(leaveTeam(port, AGENT, TEAM)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(docs.has(MEMBER)).toBe(true);
    expect(docs.get(POINTER)?.teamId).toBe(TEAM);
  });
});

describe('a read-back the rules allow: what is gone stays gone, and the rest lands', () => {
  test('revoking a code already deleted ends the same, with no error', async () => {
    const { port, docs } = store({});
    await expect(revokeInvite(port, CODE)).resolves.toBeUndefined();
    expect(docs.has(INVITE)).toBe(false);
  });

  test('removing an agent who already left still revokes their code', async () => {
    const { port, docs } = store({ [INVITE]: { teamId: TEAM } });
    await expect(
      removeMember(port, { teamId: TEAM, uid: AGENT, inviteCode: CODE, revokeInvite: true }),
    ).resolves.toBeUndefined();
    expect(docs.has(INVITE)).toBe(false);
  });

  test('an agent the lead removed meanwhile can’t read their member document but still reads their pointer: the leave moves it to the sandbox', async () => {
    const { port, docs } = store(
      { [POINTER]: { teamId: TEAM } },
      (op, path) => op === 'get' && path === MEMBER,
    );
    await expect(leaveTeam(port, AGENT, TEAM)).resolves.toBeUndefined();
    expect(docs.get(POINTER)?.teamId).toBe(AGENT);
  });
});
