// teams/{t}/policy/current: the team's trust needed, cloud double-checks and trust basis (D-29 to
// D-32). Only the team's lead writes it, each value within POLICY's bounds (the generated policyOk),
// stamped with who saved it and the server's time; members read it; deleting it is "Use Ratchet's
// defaults". The edge cases sit exactly on and just past each bound (edge DASH-03). Denied cases
// first (D-20), then the allowed ones.
import { POLICY } from '@ratchet/router';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PortValue, SERVER_TIME } from '../../apps/web/src/platform/data-port.ts';
import { resetTeamPolicy, saveTeamPolicy } from '../../apps/web/src/platform/team-policy.ts';
import {
  AGENT,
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
} from './helpers.ts';

const POLICY_PATH = `teams/${TEAM}/policy/current`;
const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));

function save(
  uid: string,
  values: Record<string, PortValue> = {},
  path: string = POLICY_PATH,
): Promise<void> {
  return google(uid).commit([
    {
      op: 'set',
      path,
      data: {
        tau: POLICY.trust_tau.default,
        shadowRate: POLICY.shadow_rate.default,
        window: POLICY.trust_window.default,
        updatedBy: uid,
        updatedAt: SERVER_TIME,
        ...values,
      },
    },
  ]);
}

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
  it('an agent writing the policy', async () => {
    await denied(save(AGENT));
  });

  it('an outsider writing the policy', async () => {
    await denied(save(OUTSIDER));
  });

  it.each([
    ['trust needed just below its floor', { tau: 0.79 }],
    ['trust needed just above its ceiling', { tau: 0.971 }],
    ['trust needed far above its ceiling', { tau: 0.99 }],
    ['cloud double-checks just below their floor', { shadowRate: 0.049 }],
    ['cloud double-checks just above their ceiling', { shadowRate: 0.501 }],
    ['cloud double-checks far above their ceiling', { shadowRate: 0.6 }],
    ['a trust basis just below its floor', { window: 49 }],
    ['a trust basis just above its ceiling', { window: 501 }],
    ['a trust basis that is not a whole number', { window: 200.5 }],
    ['trust needed as a string', { tau: '0.9' }],
    ['an extra key', { note: 'tighter on Mondays' }],
    ['a saver other than the writer', { updatedBy: OUTSIDER }],
    ['a time that is the client’s, not the server’s', { updatedAt: 1_795_000_000_000 }],
  ])('the lead writing %s', async (_name, values) => {
    await denied(save(LEAD, values as Record<string, PortValue>));
  });

  it('the lead writing a policy document other than current', async () => {
    await denied(save(LEAD, {}, `teams/${TEAM}/policy/next`));
  });

  it('an outsider reading the policy', async () => {
    await save(LEAD);
    await denied(google(OUTSIDER).get(POLICY_PATH));
  });

  it('an agent deleting the policy', async () => {
    await save(LEAD);
    await denied(google(AGENT).commit([{ op: 'delete', path: POLICY_PATH }]));
  });
});

describe('allowed', () => {
  it('the lead writing every bound exactly: 0.8 and 0.97, 0.05 and 0.5, 50 and 500', async () => {
    expect([POLICY.trust_tau.min, POLICY.trust_tau.max]).toEqual([0.8, 0.97]);
    expect([POLICY.shadow_rate.min, POLICY.shadow_rate.max]).toEqual([0.05, 0.5]);
    expect([POLICY.trust_window.min, POLICY.trust_window.max]).toEqual([50, 500]);
    await allowed(save(LEAD, { tau: 0.8, shadowRate: 0.05, window: 50 }));
    expect(await read(POLICY_PATH)).toMatchObject({ tau: 0.8, shadowRate: 0.05, window: 50 });
    await allowed(save(LEAD, { tau: 0.97, shadowRate: 0.5, window: 500 }));
    expect(await read(POLICY_PATH)).toMatchObject({ tau: 0.97, shadowRate: 0.5, window: 500 });
  });

  it('the lead saving a policy, then updating it; an agent reads it', async () => {
    await allowed(save(LEAD, { tau: 0.92, shadowRate: 0.1, window: 300 }));
    await allowed(save(LEAD, { tau: 0.95 }));
    expect(await allowed(google(AGENT).get(POLICY_PATH))).toMatchObject({
      tau: 0.95,
      shadowRate: POLICY.shadow_rate.default,
      updatedBy: LEAD,
    });
  });

  // Plan 04-04: the app's own two writes, with the form's extreme options: 1 in 3 is stored as
  // exactly 1/3, and 1 in 20 and 1 in 2 as the bounds themselves (edge DASH-03 precision).
  it('the app’s own save and reset, with the form’s options at both ends', async () => {
    const lead = google(LEAD);
    await allowed(saveTeamPolicy(lead, TEAM, LEAD, { tau: 0.825, shadowRate: 1 / 3, window: 150 }));
    expect(await read(POLICY_PATH)).toMatchObject({ tau: 0.825, shadowRate: 1 / 3, window: 150 });
    await allowed(saveTeamPolicy(lead, TEAM, LEAD, { tau: 0.8, shadowRate: 1 / 20, window: 50 }));
    await allowed(saveTeamPolicy(lead, TEAM, LEAD, { tau: 0.97, shadowRate: 1 / 2, window: 500 }));
    expect(await read(POLICY_PATH)).toMatchObject({ tau: 0.97, shadowRate: 0.5, window: 500 });
    await denied(
      saveTeamPolicy(google(AGENT), TEAM, AGENT, { tau: 0.9, shadowRate: 0.2, window: 200 }),
    );
    await allowed(resetTeamPolicy(lead, TEAM));
    expect(await read(POLICY_PATH)).toBeNull();
  });

  it('the lead going back to Ratchet’s defaults (deleting the policy)', async () => {
    await save(LEAD);
    await allowed(google(LEAD).commit([{ op: 'delete', path: POLICY_PATH }]));
    expect(await read(POLICY_PATH)).toBeNull();
  });
});
