import type { Browser, Page } from '@playwright/test';
import {
  expect,
  fakeNano,
  type NanoConfig,
  script,
  type TeamScript,
  teamDocs,
  teamScript,
  teamStore,
  test,
} from './fixtures.ts';

// The Team page in the test build (D-40, TEAM-01 to TEAM-04): answers come from the labeled scripted
// adapter and Auth and team data from the scripted team store, never Gemini, Firebase Auth or
// Firestore. The scripted store applies no rules; tests/rules/team-service.test.ts runs the same
// service against the real ones. The store is shared by the pages of one browser context, so a
// second person is a second context, seeded with the first one's documents.

const NO_NANO: NanoConfig = { availability: 'unavailable', chunks: [], delayMs: 0 };
const AGENT_UID = 'agentUid'.padEnd(28, '0');

async function openTeam(page: Page, team: TeamScript, path = '/app/team'): Promise<void> {
  await script(page, { availability: 'unavailable', calls: [] });
  await teamScript(page, team);
  await page.goto(path);
}

// A second person on another device: their own browser context and scripted store.
async function secondPerson(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  await context.addInitScript(fakeNano, NO_NANO);
  return context.newPage();
}

const chooser = (page: Page) => page.getByRole('group', { name: 'Create or join a team' });

// The code as the invite card shows it, read off the page: "7K3M-9QX2-WD4R-JH8N".
async function shownCode(page: Page): Promise<string> {
  const text = (await page.locator('.invite-code-value').textContent()) ?? '';
  expect(text).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  return text;
}

// A lead signs in, creates the team and its invite (the tracer's first half).
async function leadCreatesTeam(page: Page): Promise<string> {
  await openTeam(page, {
    identity: 'none',
    link: 'ok',
    google: { displayName: 'Dana Whitfield', givenName: 'Dana' },
  });
  await expect(page.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  await chooser(page).getByText('Create a team', { exact: true }).click();
  await expect(chooser(page).getByText('Next: sign in with Google', { exact: true })).toBeVisible();
  await chooser(page).getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(chooser(page).getByText('Next: name your team', { exact: true })).toBeVisible();
  // The Google first name prefills the name the team sees (D-11).
  await expect(chooser(page).getByLabel('Name your team sees')).toHaveValue('Dana');
  await chooser(page).getByLabel('Team name').fill('Northwind support');
  await chooser(page).getByRole('button', { name: 'Create team' }).click();
  await expect(
    page.getByText('Northwind support is ready. You’re its lead.', { exact: true }),
  ).toBeVisible();
  const createInvite = page.getByRole('button', { name: 'Create invite' });
  await expect(createInvite).toBeFocused();
  await createInvite.click();
  await expect(page.getByRole('button', { name: 'Copy invite code' })).toBeFocused();
  await expect(
    page.getByText(/^Expires [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M\. /),
  ).toBeVisible();
  return shownCode(page);
}

test.describe('the tracer: a lead creates a team and an agent joins it with the code', () => {
  test('sign in with Google, create “Northwind support”, invite, and a second person joins', async ({
    page,
    browser,
    baseURL,
  }) => {
    const shown = await leadCreatesTeam(page);
    const code = shown.replaceAll('-', '');

    // The lead's own sign-in kept the anonymous uid (linkWithPopup in place, D-02): one user, now
    // Google, who made the team, leads it and points at it, all in one batch.
    const lead = await teamStore(page);
    expect(lead.user).toMatchObject({ isAnonymous: false });
    const leadUid = lead.user?.uid ?? '';
    const teamPath = Object.keys(lead.docs).find(
      (path) => /^teams\/[A-Za-z0-9]{20}$/.test(path) && lead.docs[path]?.sandbox === false,
    );
    expect(teamPath).toBeDefined();
    const teamId = (teamPath ?? '').slice('teams/'.length);
    expect(lead.docs[`teams/${teamId}`]).toMatchObject({
      name: 'Northwind support',
      createdBy: leadUid,
    });
    expect(lead.docs[`teams/${teamId}/members/${leadUid}`]).toMatchObject({
      role: 'lead',
      name: 'Dana',
    });
    expect(lead.docs[`users/${leadUid}`]).toMatchObject({ teamId });
    expect(lead.docs[`invites/${code}`]).toMatchObject({ teamId, teamName: 'Northwind support' });
    // The lead's header (state C).
    await expect(page.getByRole('heading', { name: 'Northwind support', level: 2 })).toBeVisible();
    await expect(page.getByText(/^You’re the lead · created [A-Z][a-z]{2} \d{1,2}$/)).toBeVisible();

    // The agent, on another device, opens the invite link and signs in.
    const agent = await secondPerson(browser, baseURL);
    await openTeam(
      agent,
      {
        identity: { uid: AGENT_UID, isAnonymous: true, displayName: null },
        docs: (await teamDocs(page)) as TeamScript['docs'],
        link: 'ok',
        google: { displayName: 'Maya Okafor', givenName: 'Maya' },
      },
      `/app/team?join=${code}`,
    );
    // Join is chosen with the code filled in, and an anonymous visitor is asked to sign in first.
    await expect(chooser(agent).getByRole('textbox', { name: 'Invite code' })).toHaveValue(code);
    await expect(chooser(agent).getByText(`Reads as ${shown}`, { exact: true })).toBeVisible();
    await expect(
      chooser(agent).getByText(
        'Sign in with Google to see the team and join. Ratchet checks the code after you sign in.',
        { exact: true },
      ),
    ).toBeVisible();
    await chooser(agent).getByRole('button', { name: 'Sign in with Google' }).click();
    // The lookup continues by itself after sign-in.
    await expect(chooser(agent).getByText('Next: confirm the team', { exact: true })).toBeVisible();
    await expect(
      chooser(agent).getByRole('heading', { name: 'Join Northwind support?' }),
    ).toBeVisible();
    await expect(chooser(agent).getByLabel('Name your team sees')).toHaveValue('Maya');
    await chooser(agent).getByRole('button', { name: 'Join team' }).click();
    await expect(
      agent.getByText(
        'You joined Northwind support. Your reviewed tickets count there from now on.',
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await expect(agent.getByRole('heading', { name: 'Northwind support', level: 2 })).toBeFocused();
    await expect(agent.getByText(/^You’re an agent · joined [A-Z][a-z]{2} \d{1,2}$/)).toBeVisible();
    // ?join left the URL once handled.
    expect(new URL(agent.url()).searchParams.has('join')).toBe(false);

    const joined = await teamStore(agent);
    expect(joined.user).toEqual({ uid: AGENT_UID, isAnonymous: false, displayName: 'Maya Okafor' });
    expect(joined.docs[`teams/${teamId}/members/${AGENT_UID}`]).toMatchObject({
      role: 'agent',
      name: 'Maya',
      inviteCode: code,
    });
    expect(joined.docs[`users/${AGENT_UID}`]).toMatchObject({ teamId });
    // Team data never holds an email (D-11): no field anywhere looks like one.
    expect(JSON.stringify(joined.docs)).not.toMatch(/@/);
    await agent.context().close();
  });
});
