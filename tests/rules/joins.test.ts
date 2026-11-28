// teams/{t}/joins/{uid}: the code each agent joined with (review A-WR-01, threat T-04-12). It was
// in the member document, which every member reads, so a removed agent could rejoin with a code a
// teammate joined with. Now only that agent and the team's lead may read it, and only the lead may
// list them. A member document and its joins document are only ever created together, in the join
// batch, with a code of this team that is still valid; nobody updates one; and one goes only with
// its membership, so the lead's "Also revoke their invite" always knows the code. Denied cases first
// (D-20), then the allowed ones, the A-WR-01 scenario among them.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVER_TIME } from '../../apps/web/src/platform/data-port.ts';
import {
  AGENT,
  ANON,
  allowed,
  CODE,
  clearData,
  client,
  closeClients,
  DAY_MS,
  denied,
  joinBatch,
  LEAD,
  loadRules,
  OUTSIDER,
  portFor,
  read,
  seed,
  seedTeam,
  TEAM,
  TEAM_NAME,
  uidFor,
} from './helpers.ts';

const OTHER_TEAM = 'OtherTeamAutoId00003';
// A second live code of the team, the one Sam joins with in the A-WR-01 scenario.
const SAM_CODE = 'H4N6P8R0S2T4V6W8';
const EXPIRED_CODE = '9QXR7K3M8VWZ2B5T';
const OTHER_TEAM_CODE = 'WD4RJH8N7K3M9QX2';
// A member from before the joins documents: a member document and no joins document.
const OLD_MEMBER = uidFor('oldMemberUid');

const JOINS = `teams/${TEAM}/joins`;
const joinOf = (uid: string) => `${JOINS}/${uid}`;
const memberOf = (uid: string) => `teams/${TEAM}/members/${uid}`;

const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));
const anonymous = (uid: string) => portFor(client({ uid, provider: 'anonymous' }));

// The join batch's three writes by name, for the cases that send only some of them.
function joinParts(uid: string, options?: Parameters<typeof joinBatch>[1]) {
  const [member, join, pointer] = joinBatch(uid, options);
  if (member === undefined || join === undefined || pointer === undefined) {
    throw new Error('the join batch no longer holds three writes');
  }
  return { member, join, pointer };
}

async function seedInvite(code: string, teamId: string, ageMs: number): Promise<void> {
  await seed(`invites/${code}`, {
    teamId,
    teamName: teamId === TEAM ? TEAM_NAME : 'Elsewhere',
    createdBy: LEAD,
    createdAt: new Date(Date.now() - ageMs),
  });
}

beforeAll(async () => {
  await loadRules();
});
// Dana leads Northwind support; Maya (AGENT) joined it with CODE.
beforeEach(async () => {
  await clearData();
  await seedTeam();
});
afterAll(async () => {
  await closeClients();
});

describe('denied', () => {
  it('an agent reading a teammate’s joins document', async () => {
    await allowed(google(OUTSIDER).commit(joinBatch(OUTSIDER)));
    await denied(google(AGENT).get(joinOf(OUTSIDER)));
    await denied(google(OUTSIDER).get(joinOf(AGENT)));
  });

  it('an agent listing the joins', async () => {
    await denied(google(AGENT).query(JOINS, []));
  });

  it('a Google user outside the team reading or listing the joins', async () => {
    await denied(google(OUTSIDER).get(joinOf(AGENT)));
    await denied(google(OUTSIDER).query(JOINS, []));
  });

  it('an anonymous user creating either document', async () => {
    const { member, join, pointer } = joinParts(ANON);
    await denied(anonymous(ANON).commit([member, join, pointer]));
    await denied(anonymous(ANON).commit([member, pointer]));
    await denied(anonymous(ANON).commit([join, pointer]));
  });

  it('an agent member document that carries a code key, with its joins document', async () => {
    await denied(google(OUTSIDER).commit(joinBatch(OUTSIDER, { member: { inviteCode: CODE } })));
  });

  it('an agent member document with no joins document in its batch', async () => {
    const { member, pointer } = joinParts(OUTSIDER);
    await denied(google(OUTSIDER).commit([member, pointer]));
    expect(await read(memberOf(OUTSIDER))).toBeNull();
  });

  it('a joins document with no member document in its batch', async () => {
    const { join, pointer } = joinParts(OUTSIDER);
    await denied(google(OUTSIDER).commit([join, pointer]));
    expect(await read(joinOf(OUTSIDER))).toBeNull();
  });

  it('a member attaching a code later: a joins document for a membership that already exists', async () => {
    await seed(memberOf(OLD_MEMBER), {
      role: 'agent',
      joinedAt: new Date(Date.now() - DAY_MS),
      name: 'Ola',
    });
    await denied(
      google(OLD_MEMBER).commit([
        { op: 'set', path: joinOf(OLD_MEMBER), data: { inviteCode: CODE } },
      ]),
    );
  });

  it('a joins document with an expired, a deleted or another team’s code', async () => {
    await seedInvite(EXPIRED_CODE, TEAM, 8 * DAY_MS);
    await seed(`teams/${OTHER_TEAM}`, {
      name: 'Elsewhere',
      createdBy: LEAD,
      createdAt: new Date(),
      sandbox: false,
    });
    await seedInvite(OTHER_TEAM_CODE, OTHER_TEAM, DAY_MS);
    for (const code of [EXPIRED_CODE, 'ZZZZZZZZZZZZZZZZ', OTHER_TEAM_CODE]) {
      await denied(google(OUTSIDER).commit(joinBatch(OUTSIDER, { join: { inviteCode: code } })));
    }
    expect(await read(memberOf(OUTSIDER))).toBeNull();
    expect(await read(joinOf(OUTSIDER))).toBeNull();
  });

  it('a joins document with an extra key, or a code that isn’t a string', async () => {
    await denied(google(OUTSIDER).commit(joinBatch(OUTSIDER, { join: { teamId: TEAM } })));
    await denied(google(OUTSIDER).commit(joinBatch(OUTSIDER, { join: { inviteCode: 7 } })));
  });

  it('a joins document in someone else’s name, in the batch that makes their membership', async () => {
    const { member, join } = joinParts(ANON);
    await denied(google(OUTSIDER).commit([member, join]));
  });

  it('any update to a joins document: its agent’s or the lead’s', async () => {
    await seedInvite(SAM_CODE, TEAM, DAY_MS);
    await denied(
      google(AGENT).commit([
        { op: 'set', path: joinOf(AGENT), data: { inviteCode: SAM_CODE }, merge: true },
      ]),
    );
    await denied(
      google(AGENT).commit([{ op: 'set', path: joinOf(AGENT), data: { inviteCode: SAM_CODE } }]),
    );
    await denied(
      google(LEAD).commit([{ op: 'set', path: joinOf(AGENT), data: { inviteCode: SAM_CODE } }]),
    );
    expect(await read(joinOf(AGENT))).toEqual({ inviteCode: CODE });
  });

  it('an agent deleting another member’s joins document', async () => {
    await allowed(google(OUTSIDER).commit(joinBatch(OUTSIDER)));
    await denied(google(AGENT).commit([{ op: 'delete', path: joinOf(OUTSIDER) }]));
    expect(await read(joinOf(OUTSIDER))).toEqual({ inviteCode: CODE });
  });

  it('a joins document deleted while its membership stays, by its agent or the lead', async () => {
    await denied(google(AGENT).commit([{ op: 'delete', path: joinOf(AGENT) }]));
    await denied(google(LEAD).commit([{ op: 'delete', path: joinOf(AGENT) }]));
    expect(await read(joinOf(AGENT))).toEqual({ inviteCode: CODE });
  });
});

describe('allowed', () => {
  it('the join batch: the member document with no code, the joins document with it, and the pointer', async () => {
    await allowed(google(OUTSIDER).commit(joinBatch(OUTSIDER)));
    const member = await read(memberOf(OUTSIDER));
    expect(Object.keys(member ?? {}).sort()).toEqual(['joinedAt', 'name', 'role']);
    expect(member).toMatchObject({ role: 'agent', name: 'Sam' });
    expect(await read(joinOf(OUTSIDER))).toEqual({ inviteCode: CODE });
    expect(await read(`users/${OUTSIDER}`)).toMatchObject({ teamId: TEAM });
  });

  it('an agent reading its own joins document', async () => {
    expect(await allowed(google(AGENT).get(joinOf(AGENT)))).toEqual({ inviteCode: CODE });
  });

  it('the lead getting and listing the joins', async () => {
    await allowed(google(OUTSIDER).commit(joinBatch(OUTSIDER)));
    const lead = google(LEAD);
    expect(await allowed(lead.get(joinOf(AGENT)))).toEqual({ inviteCode: CODE });
    const listed = await allowed(lead.query(JOINS, []));
    expect(listed.map((entry) => [entry.id, entry.data.inviteCode]).sort()).toEqual(
      [
        [AGENT, CODE],
        [OUTSIDER, CODE],
      ].sort(),
    );
  });

  it('the lead’s removal batch: the member document, the joins document and the invite', async () => {
    await allowed(
      google(LEAD).commit([
        { op: 'delete', path: memberOf(AGENT) },
        { op: 'delete', path: joinOf(AGENT) },
        { op: 'delete', path: `invites/${CODE}` },
      ]),
    );
    expect(await read(memberOf(AGENT))).toBeNull();
    expect(await read(joinOf(AGENT))).toBeNull();
    expect(await read(`invites/${CODE}`)).toBeNull();
  });

  it('the agent’s leave batch: the member document, the joins document and the pointer', async () => {
    await seed(`users/${AGENT}`, { teamId: TEAM, updatedAt: new Date() });
    await allowed(
      google(AGENT).commit([
        { op: 'delete', path: memberOf(AGENT) },
        { op: 'delete', path: joinOf(AGENT) },
        { op: 'set', path: `users/${AGENT}`, data: { teamId: AGENT, updatedAt: SERVER_TIME } },
      ]),
    );
    expect(await read(memberOf(AGENT))).toBeNull();
    expect(await read(joinOf(AGENT))).toBeNull();
    expect(await read(`users/${AGENT}`)).toMatchObject({ teamId: AGENT });
  });

  it('a joins document left without its membership (an older client’s removal) goes, by its agent or the lead', async () => {
    await allowed(google(OUTSIDER).commit(joinBatch(OUTSIDER)));
    // An older client's removals delete the member documents only.
    await allowed(google(LEAD).commit([{ op: 'delete', path: memberOf(AGENT) }]));
    await allowed(google(LEAD).commit([{ op: 'delete', path: memberOf(OUTSIDER) }]));
    await allowed(google(AGENT).commit([{ op: 'delete', path: joinOf(AGENT) }]));
    await allowed(google(LEAD).commit([{ op: 'delete', path: joinOf(OUTSIDER) }]));
    expect(await read(joinOf(AGENT))).toBeNull();
    expect(await read(joinOf(OUTSIDER))).toBeNull();
  });

  it('A-WR-01: two agents join; the first reads every member document and finds no code, and is refused the second’s', async () => {
    await clearData();
    await seedTeam({ agent: false });
    await seedInvite(SAM_CODE, TEAM, DAY_MS);
    // Maya (AGENT) joins with CODE, then Sam (OUTSIDER) with SAM_CODE.
    await allowed(google(AGENT).commit(joinBatch(AGENT, { member: { name: 'Maya' } })));
    await allowed(google(OUTSIDER).commit(joinBatch(OUTSIDER, { join: { inviteCode: SAM_CODE } })));
    const maya = google(AGENT);
    const members = await allowed(maya.query(`teams/${TEAM}/members`, []));
    expect(members.map((entry) => entry.id).sort()).toEqual([AGENT, LEAD, OUTSIDER].sort());
    for (const entry of members) {
      expect(Object.keys(entry.data).sort(), entry.id).toEqual(['joinedAt', 'name', 'role']);
    }
    expect(JSON.stringify(members)).not.toContain(SAM_CODE);
    await denied(maya.get(joinOf(OUTSIDER)));
    await denied(maya.query(JOINS, []));
    // The lead still knows each agent's code, for "Also revoke their invite".
    expect(await allowed(google(LEAD).get(joinOf(OUTSIDER)))).toEqual({ inviteCode: SAM_CODE });
  });
});
