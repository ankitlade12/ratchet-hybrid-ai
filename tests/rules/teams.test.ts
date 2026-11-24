// teams/{t}: created once, in one batch with its lead's membership (and the user's pointer); a
// sandbox by its own user, a real team only by a Google user and only under a 20-character ID; no
// updates or deletes in v1; read by members only (D-07, D-08, D-15, Pitfall 7). Denied cases first
// (D-20), then the allowed ones.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVER_TIME, type WriteOp } from '../../apps/web/src/platform/data-port.ts';
import { ensureSandbox, sandboxBatch } from '../../apps/web/src/team/team-service.ts';
import {
  AGENT,
  ANON,
  allowed,
  clearData,
  client,
  closeClients,
  denied,
  LEAD,
  loadRules,
  OUTSIDER,
  portFor,
  read,
  seedTeam,
  TEAM,
  TICKET_TEXT,
  uidFor,
} from './helpers.ts';

const NEW_TEAM = 'NewTeamAutoId0000002';

// The team-creation batch (D-08): the team, the creator's lead membership and their pointer.
function creation(
  uid: string,
  teamId: string,
  team: Record<string, unknown> = {},
  parts: { member?: boolean; pointer?: boolean } = {},
): WriteOp[] {
  const ops: WriteOp[] = [
    {
      op: 'set',
      path: `teams/${teamId}`,
      data: {
        name: 'Northwind returns',
        createdBy: uid,
        createdAt: SERVER_TIME,
        sandbox: false,
        ...(team as Record<string, string | boolean>),
      },
    },
  ];
  if (parts.member !== false) {
    ops.push({
      op: 'set',
      path: `teams/${teamId}/members/${uid}`,
      data: { role: 'lead', joinedAt: SERVER_TIME, name: 'Dana' },
    });
  }
  if (parts.pointer !== false) {
    ops.push({ op: 'set', path: `users/${uid}`, data: { teamId, updatedAt: SERVER_TIME } });
  }
  return ops;
}

const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));
const anonymous = (uid: string) => portFor(client({ uid, provider: 'anonymous' }));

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
  it('an anonymous user creating a sandbox whose ID is not its uid', async () => {
    await denied(
      anonymous(ANON).commit(
        creation(
          ANON,
          'NotMyUid000000000000',
          { name: 'Sandbox', sandbox: true },
          { pointer: false },
        ),
      ),
    );
  });

  it('an anonymous user creating a real team', async () => {
    await denied(anonymous(ANON).commit(creation(ANON, NEW_TEAM, {}, { pointer: false })));
  });

  it('a team document with no lead membership in the batch', async () => {
    await denied(google(LEAD).commit(creation(LEAD, NEW_TEAM, {}, { member: false })));
  });

  it('a team name of 61 characters', async () => {
    await denied(google(LEAD).commit(creation(LEAD, NEW_TEAM, { name: 'n'.repeat(61) })));
  });

  it('a team document with an extra key holding ticket-like text', async () => {
    await denied(google(LEAD).commit(creation(LEAD, NEW_TEAM, { note: TICKET_TEXT })));
  });

  it('a team name holding ticket text longer than a name', async () => {
    await denied(google(LEAD).commit(creation(LEAD, NEW_TEAM, { name: TICKET_TEXT })));
  });

  it('a real team under a 28-character, uid-shaped ID (squatting a sandbox)', async () => {
    const victim = uidFor('victimUid');
    await denied(google(LEAD).commit(creation(LEAD, victim)));
  });

  it('a team whose createdBy names someone else', async () => {
    await denied(google(LEAD).commit(creation(LEAD, NEW_TEAM, { createdBy: OUTSIDER })));
  });

  it('an outsider re-sending the team document and a lead membership for an existing team', async () => {
    await denied(google(OUTSIDER).commit(creation(OUTSIDER, TEAM, { name: 'Taken over' })));
  });

  it('the lead renaming the team (no team updates in v1)', async () => {
    await denied(
      google(LEAD).commit([
        { op: 'set', path: `teams/${TEAM}`, data: { name: 'Renamed' }, merge: true },
      ]),
    );
  });

  it('the lead deleting the team', async () => {
    await denied(google(LEAD).commit([{ op: 'delete', path: `teams/${TEAM}` }]));
  });

  it('an outsider reading another team’s document', async () => {
    await denied(google(OUTSIDER).get(`teams/${TEAM}`));
  });
});

describe('allowed', () => {
  it('an anonymous visitor’s sandbox batch: teams/{uid}, its lead membership and the pointer', async () => {
    const port = anonymous(ANON);
    await allowed(port.commit(sandboxBatch(ANON)));
    expect(await read(`teams/${ANON}`)).toMatchObject({
      name: 'Sandbox',
      sandbox: true,
      createdBy: ANON,
    });
    expect(await read(`teams/${ANON}/members/${ANON}`)).toMatchObject({
      role: 'lead',
      name: 'You',
    });
    expect(await read(`users/${ANON}`)).toMatchObject({ teamId: ANON });
  });

  it('a Google user’s sandbox, made twice at once, is one team', async () => {
    const results = await Promise.all([
      ensureSandbox(google(OUTSIDER), OUTSIDER),
      ensureSandbox(google(OUTSIDER), OUTSIDER),
    ]);
    expect(results.map((r) => r.created).sort()).toEqual([false, true]);
    expect(await read(`teams/${OUTSIDER}`)).toMatchObject({ sandbox: true });
  });

  it('a Google lead creating a real team: the team, the lead membership and the pointer', async () => {
    await allowed(google(LEAD).commit(creation(LEAD, NEW_TEAM)));
    expect(await read(`teams/${NEW_TEAM}`)).toMatchObject({
      name: 'Northwind returns',
      sandbox: false,
    });
    expect(await read(`teams/${NEW_TEAM}/members/${LEAD}`)).toMatchObject({ role: 'lead' });
    expect(await read(`users/${LEAD}`)).toMatchObject({ teamId: NEW_TEAM });
  });

  it('a member reading its team’s document', async () => {
    expect(await allowed(google(AGENT).get(`teams/${TEAM}`))).toMatchObject({
      name: 'Northwind support',
    });
    expect(await allowed(google(LEAD).get(`teams/${TEAM}`))).toMatchObject({ sandbox: false });
  });
});
