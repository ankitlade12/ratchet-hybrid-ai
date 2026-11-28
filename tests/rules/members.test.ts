// teams/{t}/members/{uid}: who belongs to a team and as what (D-08, D-10 to D-12). A user creates
// only their own membership: the lead only in the team's creation batch, an agent only with an
// invite of that team younger than 7 days, and only after a Google sign-in. Nobody updates one, so
// nobody grants a role, their own included. An agent leaves; the lead removes an agent; the lead
// cannot leave. Members read whole member documents, which hold no invite code: an agent's code is
// in its joins document (A-WR-01, tests/rules/joins.test.ts). Denied cases first (D-20), then the
// allowed ones, the removal sequence among them (RESEARCH outcome table, "join" and "remove").
import { hourKey } from '@ratchet/router';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { batchOps } from '../../apps/web/src/metrics/flusher.ts';
import { type PortValue, SERVER_TIME } from '../../apps/web/src/platform/data-port.ts';
import {
  AGENT,
  ANON,
  allowed,
  CLIENT_ID,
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
} from './helpers.ts';

const OTHER_TEAM = 'OtherTeamAutoId00003';

// The join batch (D-10): the member document, the joins document with the code, and the pointer.
const join = (uid: string, member: Record<string, PortValue> = {}, teamId: string = TEAM) =>
  joinBatch(uid, { member, teamId });

const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));
const leave = (uid: string, member: string) =>
  google(uid).commit([{ op: 'delete', path: `teams/${TEAM}/members/${member}` }]);
// The lead's removal as the app sends it: the member document and its joins document together.
const remove = (uid: string, member: string) =>
  google(uid).commit([
    { op: 'delete', path: `teams/${TEAM}/members/${member}` },
    { op: 'delete', path: `teams/${TEAM}/joins/${member}` },
  ]);

beforeAll(async () => {
  await loadRules();
});
beforeEach(async () => {
  await clearData();
  await seedTeam();
});
afterAll(async () => {
  await closeClients();
});

describe('denied', () => {
  it('a lead membership alone, with no team document in the batch', async () => {
    await denied(
      google(OUTSIDER).commit([
        {
          op: 'set',
          path: `teams/NewTeamAutoId0000004/members/${OUTSIDER}`,
          data: { role: 'lead', joinedAt: SERVER_TIME, name: 'Ola' },
        },
      ]),
    );
  });

  it('an outsider adding itself as lead of an existing team', async () => {
    await denied(
      google(OUTSIDER).commit([
        {
          op: 'set',
          path: `teams/${TEAM}/members/${OUTSIDER}`,
          data: { role: 'lead', joinedAt: SERVER_TIME, name: 'Ola' },
        },
      ]),
    );
  });

  it('an anonymous user joining with a valid code', async () => {
    await denied(portFor(client({ uid: ANON, provider: 'anonymous' })).commit(join(ANON)));
  });

  it('a join with an expired code (created 8 days ago)', async () => {
    await clearData();
    await seedTeam({ inviteAgeMs: 8 * DAY_MS });
    await denied(google(OUTSIDER).commit(join(OUTSIDER)));
  });

  it('a join with a revoked (deleted) code', async () => {
    await clearData();
    await seedTeam({ inviteAgeMs: null });
    await denied(google(OUTSIDER).commit(join(OUTSIDER)));
  });

  it('a join with a code that does not exist', async () => {
    await denied(
      google(OUTSIDER).commit(joinBatch(OUTSIDER, { join: { inviteCode: 'ZZZZZZZZZZZZZZZZ' } })),
    );
  });

  it('a join as lead with a valid code', async () => {
    await denied(google(OUTSIDER).commit(join(OUTSIDER, { role: 'lead' })));
  });

  it('a join with an extra key (an email)', async () => {
    await denied(google(OUTSIDER).commit(join(OUTSIDER, { email: 'ola@example.com' })));
  });

  it('the old join batch: the code in the member document, and no joins document (A-WR-01)', async () => {
    await denied(
      google(OUTSIDER).commit([
        {
          op: 'set',
          path: `teams/${TEAM}/members/${OUTSIDER}`,
          data: { role: 'agent', joinedAt: SERVER_TIME, name: 'Sam', inviteCode: CODE },
        },
        { op: 'set', path: `users/${OUTSIDER}`, data: { teamId: TEAM, updatedAt: SERVER_TIME } },
      ]),
    );
    expect(await read(`teams/${TEAM}/members/${OUTSIDER}`)).toBeNull();
  });

  it('a join of a different team than the code names', async () => {
    await seed(`teams/${OTHER_TEAM}`, {
      name: 'Other',
      createdBy: LEAD,
      createdAt: new Date(),
      sandbox: false,
    });
    await denied(google(OUTSIDER).commit(join(OUTSIDER, {}, OTHER_TEAM)));
  });

  it('a member name of 41 characters', async () => {
    await denied(google(OUTSIDER).commit(join(OUTSIDER, { name: 'n'.repeat(41) })));
  });

  it('a join in someone else’s name', async () => {
    await denied(google(OUTSIDER).commit(join(ANON).slice(0, 2)));
  });

  it('an agent promoting itself to lead (any member update)', async () => {
    await denied(
      google(AGENT).commit([
        { op: 'set', path: `teams/${TEAM}/members/${AGENT}`, data: { role: 'lead' }, merge: true },
      ]),
    );
  });

  it('an agent re-setting its member document with role lead (a set on an existing one)', async () => {
    await denied(
      google(AGENT).commit([
        {
          op: 'set',
          path: `teams/${TEAM}/members/${AGENT}`,
          data: { role: 'lead', joinedAt: SERVER_TIME, name: 'Maya' },
        },
      ]),
    );
  });

  it('the lead updating its own member document', async () => {
    await denied(
      google(LEAD).commit([
        { op: 'set', path: `teams/${TEAM}/members/${LEAD}`, data: { name: 'Dana R' }, merge: true },
      ]),
    );
  });

  it('an outsider listing a team’s members', async () => {
    await denied(google(OUTSIDER).query(`teams/${TEAM}/members`, []));
  });

  it('an agent removing the lead', async () => {
    await denied(leave(AGENT, LEAD));
  });

  it('the lead leaving its own team', async () => {
    await denied(leave(LEAD, LEAD));
  });

  it('an outsider removing an agent', async () => {
    await denied(leave(OUTSIDER, AGENT));
  });
});

describe('allowed', () => {
  it('a Google agent joining with a valid code: the member document, its joins document and the pointer', async () => {
    await allowed(google(OUTSIDER).commit(join(OUTSIDER)));
    const member = await read(`teams/${TEAM}/members/${OUTSIDER}`);
    expect(member).toMatchObject({ role: 'agent', name: 'Sam' });
    expect(Object.keys(member ?? {}).sort()).toEqual(['joinedAt', 'name', 'role']);
    expect(await read(`teams/${TEAM}/joins/${OUTSIDER}`)).toEqual({ inviteCode: CODE });
    expect(await read(`users/${OUTSIDER}`)).toMatchObject({ teamId: TEAM });
  });

  it('an agent reading its team and every member document', async () => {
    const port = google(AGENT);
    expect(await allowed(port.get(`teams/${TEAM}`))).toMatchObject({ name: 'Northwind support' });
    const members = await allowed(port.query(`teams/${TEAM}/members`, []));
    expect(members.map((m) => [m.id, m.data.role, m.data.name]).sort()).toEqual(
      [
        [AGENT, 'agent', 'Maya'],
        [LEAD, 'lead', 'Dana'],
      ].sort(),
    );
  });

  it('an agent leaving (deleting its own member document)', async () => {
    await allowed(leave(AGENT, AGENT));
    expect(await read(`teams/${TEAM}/members/${AGENT}`)).toBeNull();
  });

  it('the lead removing an agent; the removed agent’s flush is denied; it rejoins while the code lives', async () => {
    const flush = (seq: number) =>
      google(AGENT).commit(
        batchOps({
          teamId: TEAM,
          part: 'hours',
          hourKey: hourKey(Date.now()),
          sent: { reviewed: 1 },
          clientId: CLIENT_ID,
          uid: AGENT,
          seq,
        }),
      );
    // A member's flush lands; once removed, the same device's next one is refused.
    await allowed(flush(1));
    await allowed(remove(LEAD, AGENT));
    expect(await read(`teams/${TEAM}/members/${AGENT}`)).toBeNull();
    expect(await read(`teams/${TEAM}/joins/${AGENT}`)).toBeNull();
    await denied(flush(2));
    // By design, a still-valid code lets a removed agent back in (revoke it too, Pitfall 9).
    await allowed(google(AGENT).commit(join(AGENT, { name: 'Maya' })));
    expect(await read(`teams/${TEAM}/members/${AGENT}`)).toMatchObject({ role: 'agent' });
  });
});
