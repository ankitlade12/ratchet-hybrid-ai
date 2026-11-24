// users/{uid}: the current-team pointer (D-13, D-15). It is the user's own, holds only an ID shape
// (their own uid for the sandbox, or a real team's 20-character ID), and authorizes nothing: no path
// reads it to decide access. Denied cases first (D-20), then the allowed ones.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVER_TIME } from '../../apps/web/src/platform/data-port.ts';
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
} from './helpers.ts';

const pointer = (uid: string, teamId: string, more: Record<string, unknown> = {}) =>
  portFor(client({ uid, provider: 'google.com' })).commit([
    {
      op: 'set',
      path: `users/${uid}`,
      data: { teamId, updatedAt: SERVER_TIME, ...(more as Record<string, string>) },
    },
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
  it('writing another user’s pointer', async () => {
    await denied(
      portFor(client({ uid: OUTSIDER })).commit([
        { op: 'set', path: `users/${LEAD}`, data: { teamId: TEAM, updatedAt: SERVER_TIME } },
      ]),
    );
  });

  it('a pointer with an extra key', async () => {
    await denied(pointer(LEAD, TEAM, { email: 'dana@example.com' }));
  });

  it('a pointer holding ticket-like text', async () => {
    await denied(pointer(LEAD, TICKET_TEXT));
  });

  it('a pointer holding a 40-character random string', async () => {
    await denied(pointer(LEAD, 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5kL7n'));
  });

  it('a pointer holding another user’s uid', async () => {
    await denied(pointer(LEAD, AGENT));
  });

  it('a pointer whose time is the client’s, not the server’s', async () => {
    await denied(
      portFor(client({ uid: LEAD })).commit([
        { op: 'set', path: `users/${LEAD}`, data: { teamId: TEAM, updatedAt: Date.now() } },
      ]),
    );
  });

  it('an unauthenticated write', async () => {
    await denied(
      portFor(client(null)).commit([
        { op: 'set', path: `users/${ANON}`, data: { teamId: ANON, updatedAt: SERVER_TIME } },
      ]),
    );
  });

  it('a member reading another user’s pointer', async () => {
    await pointer(LEAD, TEAM);
    await denied(portFor(client({ uid: AGENT })).get(`users/${LEAD}`));
  });
});

describe('allowed', () => {
  it('a pointer to the user’s own sandbox, their own uid', async () => {
    await allowed(
      portFor(client({ uid: ANON, provider: 'anonymous' })).commit([
        { op: 'set', path: `users/${ANON}`, data: { teamId: ANON, updatedAt: SERVER_TIME } },
      ]),
    );
    expect(await read(`users/${ANON}`)).toMatchObject({ teamId: ANON });
  });

  it('a pointer to a real team’s 20-character ID, read back by its user', async () => {
    await allowed(pointer(LEAD, TEAM));
    expect(await allowed(portFor(client({ uid: LEAD })).get(`users/${LEAD}`))).toMatchObject({
      teamId: TEAM,
    });
  });

  it('the user deleting their own pointer', async () => {
    await pointer(LEAD, TEAM);
    await allowed(portFor(client({ uid: LEAD })).commit([{ op: 'delete', path: `users/${LEAD}` }]));
    expect(await read(`users/${LEAD}`)).toBeNull();
  });
});
