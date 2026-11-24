// invites/{code}: a real team's join codes (D-09, D-10). Only the team's lead creates one, for a
// real team, with the team's own name; a Google user who knows the code may read it with `get`, and
// nobody may list them except the lead, through a query constrained by the team's ID. The lead
// revokes a code by deleting it; nobody updates one. There is no mirror collection. Denied cases
// first (D-20), then the allowed ones.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVER_TIME, type WriteOp } from '../../apps/web/src/platform/data-port.ts';
import {
  AGENT,
  ANON,
  allowed,
  CODE,
  clearData,
  client,
  closeClients,
  denied,
  LEAD,
  loadRules,
  OUTSIDER,
  portFor,
  read,
  seedSandbox,
  seedTeam,
  TEAM,
  TEAM_NAME,
  TICKET_TEXT,
} from './helpers.ts';

const NEW_CODE = 'H4N6P8R0S2T4V6W8';

function invite(code: string, by: string, fields: Record<string, unknown> = {}): WriteOp[] {
  return [
    {
      op: 'set',
      path: `invites/${code}`,
      data: {
        teamId: TEAM,
        teamName: TEAM_NAME,
        createdBy: by,
        createdAt: SERVER_TIME,
        ...(fields as Record<string, string>),
      },
    },
  ];
}

const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));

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
  it('a non-member creating an invite for the team', async () => {
    await denied(google(OUTSIDER).commit(invite(NEW_CODE, OUTSIDER)));
  });

  it('an agent creating an invite for its team', async () => {
    await denied(google(AGENT).commit(invite(NEW_CODE, AGENT)));
  });

  it('the lead creating an invite for its sandbox', async () => {
    await seedSandbox(LEAD);
    await denied(
      google(LEAD).commit(invite(NEW_CODE, LEAD, { teamId: LEAD, teamName: 'Sandbox' })),
    );
  });

  it('the lead creating an invite with a wrong team name', async () => {
    await denied(google(LEAD).commit(invite(NEW_CODE, LEAD, { teamName: 'Someone else' })));
  });

  it('the lead creating an invite with a malformed code', async () => {
    await denied(google(LEAD).commit(invite('ILOU0000ILOU0000', LEAD)));
    await denied(google(LEAD).commit(invite('h4n6p8r0s2t4v6w8', LEAD)));
    await denied(google(LEAD).commit(invite('H4N6P8R0S2T4V6W', LEAD)));
  });

  it('the lead creating an invite with an extra key holding ticket-like text', async () => {
    await denied(google(LEAD).commit(invite(NEW_CODE, LEAD, { note: TICKET_TEXT })));
  });

  it('an anonymous user reading an invite', async () => {
    await denied(portFor(client({ uid: ANON, provider: 'anonymous' })).get(`invites/${CODE}`));
  });

  it('an unauthenticated read of an invite', async () => {
    await denied(portFor(client(null)).get(`invites/${CODE}`));
  });

  it('an outsider listing invites, unconstrained', async () => {
    await denied(google(OUTSIDER).query('invites', []));
  });

  it('an outsider listing a team’s invites by its ID', async () => {
    await denied(google(OUTSIDER).query('invites', [['teamId', '==', TEAM]]));
  });

  it('the lead listing invites, unconstrained', async () => {
    await denied(google(LEAD).query('invites', []));
  });

  it('an agent listing its team’s invites', async () => {
    await denied(google(AGENT).query('invites', [['teamId', '==', TEAM]]));
  });

  it('an outsider revoking an invite', async () => {
    await denied(google(OUTSIDER).commit([{ op: 'delete', path: `invites/${CODE}` }]));
  });

  it('the lead updating an invite', async () => {
    await denied(
      google(LEAD).commit([
        { op: 'set', path: `invites/${CODE}`, data: { teamName: TEAM_NAME }, merge: true },
      ]),
    );
  });
});

describe('allowed', () => {
  it('the lead creating an invite', async () => {
    await allowed(google(LEAD).commit(invite(NEW_CODE, LEAD)));
    expect(await read(`invites/${NEW_CODE}`)).toMatchObject({
      teamId: TEAM,
      teamName: TEAM_NAME,
      createdBy: LEAD,
    });
  });

  it('a Google outsider reading an invite by its code', async () => {
    expect(await allowed(google(OUTSIDER).get(`invites/${CODE}`))).toMatchObject({
      teamId: TEAM,
      teamName: TEAM_NAME,
    });
  });

  it('the lead listing its team’s invites by the team’s ID', async () => {
    await google(LEAD).commit(invite(NEW_CODE, LEAD));
    const listed = await allowed(google(LEAD).query('invites', [['teamId', '==', TEAM]]));
    expect(listed.map((entry) => entry.id).sort()).toEqual([CODE, NEW_CODE].sort());
  });

  it('the lead listing the invites of every team it leads, its sandbox included', async () => {
    await seedSandbox(LEAD);
    const listed = await allowed(google(LEAD).query('invites', [['teamId', 'in', [TEAM, LEAD]]]));
    expect(listed.map((entry) => entry.id)).toEqual([CODE]);
  });

  it('the lead revoking an invite', async () => {
    await allowed(google(LEAD).commit([{ op: 'delete', path: `invites/${CODE}` }]));
    expect(await read(`invites/${CODE}`)).toBeNull();
  });
});
