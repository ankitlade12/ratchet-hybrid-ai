// The app's own team service against the committed rules (D-40, TEAM-01, TEAM-02): a Google lead
// and a Google agent, each with their own mockUserToken, run createTeam, createInvite, findInvite
// and joinTeam exactly as the Team page does, through the same data port the app uses. Denied cases
// first (D-20), then the allowed flow and its edges: a retried creation batch, a repeat join.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isInviteCode } from '../../apps/web/src/team/invite-code.ts';
import {
  createInvite,
  createTeam,
  findInvite,
  INVITE_TTL_MS,
  joinTeam,
  readCurrentTeam,
} from '../../apps/web/src/team/team-service.ts';
import {
  allowed,
  clearData,
  client,
  closeClients,
  DAY_MS,
  denied,
  loadRules,
  portFor,
  read,
  seed,
  uidFor,
} from './helpers.ts';

const LEAD = uidFor('serviceLead');
const AGENT = uidFor('serviceAgent');
const STRANGER = uidFor('serviceStranger');
const ANON = uidFor('serviceAnon');

const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));
const anonymous = (uid: string) => portFor(client({ uid, provider: 'anonymous' }));

beforeAll(async () => {
  await loadRules();
});
beforeEach(async () => {
  await clearData();
});
afterAll(async () => {
  await closeClients();
});

describe('denied', () => {
  it('an anonymous visitor cannot create a real team', async () => {
    await denied(
      createTeam(anonymous(ANON), ANON, { name: 'Northwind support', memberName: 'Dana' }),
    );
  });

  it('an anonymous visitor cannot look up an invite', async () => {
    const lead = google(LEAD);
    const team = await createTeam(lead, LEAD, { name: 'Northwind support', memberName: 'Dana' });
    const invite = await createInvite(lead, LEAD, team);
    await denied(findInvite(anonymous(ANON), invite.code, Date.now()));
  });

  it('nobody but the lead can make an invite for the team', async () => {
    const team = await createTeam(google(LEAD), LEAD, {
      name: 'Northwind support',
      memberName: 'Dana',
    });
    await denied(createInvite(google(STRANGER), STRANGER, team));
  });

  it('a join with an expired code is refused, and nothing is written', async () => {
    const lead = google(LEAD);
    const team = await createTeam(lead, LEAD, { name: 'Northwind support', memberName: 'Dana' });
    await seed('invites/7K3M9QXR2B5T8VWZ', {
      teamId: team.teamId,
      teamName: 'Northwind support',
      createdBy: LEAD,
      createdAt: new Date(Date.now() - 8 * DAY_MS),
    });
    await denied(
      joinTeam(google(AGENT), AGENT, {
        teamId: team.teamId,
        code: '7K3M9QXR2B5T8VWZ',
        memberName: 'Maya',
      }),
    );
    expect(await read(`teams/${team.teamId}/members/${AGENT}`)).toBeNull();
    expect(await read(`users/${AGENT}`)).toBeNull();
  });
});

describe('allowed', () => {
  it('a lead creates a team and an invite, and a second Google user joins with the code', async () => {
    const lead = google(LEAD);
    const team = await allowed(
      createTeam(lead, LEAD, { name: '  Northwind support ', memberName: ' Dana ' }),
    );
    // A 20-character auto ID, never uid-shaped (Pitfall 7), in one batch with the lead and pointer.
    expect(team.teamId).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(team.name).toBe('Northwind support');
    expect(await read(`teams/${team.teamId}`)).toMatchObject({
      name: 'Northwind support',
      createdBy: LEAD,
      sandbox: false,
    });
    expect(await read(`teams/${team.teamId}/members/${LEAD}`)).toMatchObject({
      role: 'lead',
      name: 'Dana',
    });
    expect(await read(`users/${LEAD}`)).toMatchObject({ teamId: team.teamId });
    expect(await readCurrentTeam(lead, LEAD)).toMatchObject({
      teamId: team.teamId,
      name: 'Northwind support',
      sandbox: false,
      role: 'lead',
    });

    const before = Date.now();
    const invite = await allowed(createInvite(lead, LEAD, team));
    expect(isInviteCode(invite.code)).toBe(true);
    expect(invite).toMatchObject({
      teamId: team.teamId,
      teamName: 'Northwind support',
      createdBy: LEAD,
    });
    // The server's time, read back: the expiry counts from it.
    expect(invite.createdAt).toBeGreaterThan(before - 60_000);
    expect(invite.createdAt).toBeLessThan(Date.now() + 60_000);

    const agent = google(AGENT);
    const found = await allowed(findInvite(agent, invite.code, Date.now()));
    expect(found).toMatchObject({
      kind: 'found',
      invite: { teamId: team.teamId, teamName: 'Northwind support' },
      expiresAt: invite.createdAt + INVITE_TTL_MS,
    });
    expect(
      await allowed(
        joinTeam(agent, AGENT, { teamId: team.teamId, code: invite.code, memberName: 'Maya' }),
      ),
    ).toBe('joined');
    expect(await read(`teams/${team.teamId}/members/${AGENT}`)).toMatchObject({
      role: 'agent',
      name: 'Maya',
      inviteCode: invite.code,
    });
    const joinedAt = (await read(`teams/${team.teamId}/members/${AGENT}`))?.joinedAt;
    expect(typeof joinedAt).toBe('number');
    expect(await read(`users/${AGENT}`)).toMatchObject({ teamId: team.teamId });
    expect(await readCurrentTeam(agent, AGENT)).toMatchObject({
      teamId: team.teamId,
      name: 'Northwind support',
      role: 'agent',
    });
  });

  it('a code nobody made reads as not found, and one past its 7 days as expired, with its date', async () => {
    const lead = google(LEAD);
    const team = await createTeam(lead, LEAD, { name: 'Northwind support', memberName: 'Dana' });
    const agent = google(AGENT);
    expect(await findInvite(agent, '0000000000000000', Date.now())).toEqual({
      kind: 'not-found',
    });
    const createdAt = new Date(Date.now() - 8 * DAY_MS);
    await seed('invites/7K3M9QXR2B5T8VWZ', {
      teamId: team.teamId,
      teamName: 'Northwind support',
      createdBy: LEAD,
      createdAt,
    });
    expect(await findInvite(agent, '7K3M9QXR2B5T8VWZ', Date.now())).toMatchObject({
      kind: 'expired',
      expiresAt: createdAt.getTime() + INVITE_TTL_MS,
    });
  });

  it('a retried creation batch is refused by the rules, leaves one team, and reads back as success', async () => {
    const lead = google(LEAD);
    const first = await createTeam(lead, LEAD, {
      name: 'Northwind support',
      memberName: 'Dana',
    });
    // The same batch again, as a retry after a lost response would send it: the team exists, so
    // the rules refuse it whole, and the client finds the team it made.
    const again = await allowed(
      createTeam(lead, LEAD, {
        name: 'Northwind support',
        memberName: 'Dana',
        teamId: first.teamId,
      }),
    );
    expect(again).toEqual(first);
    expect(await read(`teams/${first.teamId}`)).toMatchObject({ createdBy: LEAD });
    // Someone else reusing that ID is still refused: only the team's own creator reads it back.
    await denied(
      createTeam(google(STRANGER), STRANGER, {
        name: 'Squatters',
        memberName: 'Eve',
        teamId: first.teamId,
      }),
    );
    expect(await read(`teams/${first.teamId}`)).toMatchObject({ name: 'Northwind support' });
  });

  it('a member who joins again is told so, and nothing is written', async () => {
    const lead = google(LEAD);
    const team = await createTeam(lead, LEAD, { name: 'Northwind support', memberName: 'Dana' });
    const invite = await createInvite(lead, LEAD, team);
    const agent = google(AGENT);
    await joinTeam(agent, AGENT, { teamId: team.teamId, code: invite.code, memberName: 'Maya' });
    const joined = await read(`teams/${team.teamId}/members/${AGENT}`);
    expect(
      await allowed(
        joinTeam(agent, AGENT, { teamId: team.teamId, code: invite.code, memberName: 'Maya 2' }),
      ),
    ).toBe('already-member');
    expect(await read(`teams/${team.teamId}/members/${AGENT}`)).toEqual(joined);
  });
});
