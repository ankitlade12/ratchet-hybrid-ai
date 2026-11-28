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
    // The confirm step has no "Next:" line: its question heads the panel (UI-SPEC Amendment 2).
    await expect(
      chooser(agent).getByRole('heading', { name: 'Join Northwind support?' }),
    ).toBeVisible();
    await expect(chooser(agent).getByText(/^Next: /)).toHaveCount(0);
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
    // The member document every member reads holds no code; the code is in the joins document only
    // the agent and the lead can read (A-WR-01).
    const member = joined.docs[`teams/${teamId}/members/${AGENT_UID}`];
    expect(member).toMatchObject({ role: 'agent', name: 'Maya' });
    expect(Object.keys(member ?? {}).sort()).toEqual(['joinedAt', 'name', 'role']);
    expect(joined.docs[`teams/${teamId}/joins/${AGENT_UID}`]).toEqual({ inviteCode: code });
    expect(joined.docs[`users/${AGENT_UID}`]).toMatchObject({ teamId });
    // Team data never holds an email (D-11): no field anywhere looks like one.
    expect(JSON.stringify(joined.docs)).not.toMatch(/@/);
    await agent.context().close();
  });
});

// A team as the tracer leaves it, seeded straight into the scripted store: Dana leads Northwind
// support, Maya joined with CODE yesterday (her joins document holds it, A-WR-01), and an older code
// expired two days ago.
const DAY = 86_400_000;
const LEAD_UID = 'leadUid'.padEnd(28, '0');
const TEAM_ID = 'TeamAutoId0000000001';
const CODE = '7K3M9QXR2B5T8VWZ';
const OLD_CODE = '9QXR7K3M8VWZ2B5T';
const DANA = { uid: LEAD_UID, isAnonymous: false, displayName: 'Dana Whitfield' };
const MAYA = { uid: AGENT_UID, isAnonymous: false, displayName: 'Maya Okafor' };

function seededTeam(): NonNullable<TeamScript['docs']> {
  const now = Date.now();
  return {
    [`teams/${LEAD_UID}`]: {
      name: 'Sandbox',
      createdBy: LEAD_UID,
      createdAt: now - 3 * DAY,
      sandbox: true,
    },
    [`teams/${LEAD_UID}/members/${LEAD_UID}`]: {
      role: 'lead',
      joinedAt: now - 3 * DAY,
      name: 'You',
    },
    [`teams/${AGENT_UID}`]: {
      name: 'Sandbox',
      createdBy: AGENT_UID,
      createdAt: now - 3 * DAY,
      sandbox: true,
    },
    [`teams/${AGENT_UID}/members/${AGENT_UID}`]: {
      role: 'lead',
      joinedAt: now - 3 * DAY,
      name: 'You',
    },
    [`teams/${TEAM_ID}`]: {
      name: 'Northwind support',
      createdBy: LEAD_UID,
      createdAt: now - 2 * DAY,
      sandbox: false,
    },
    [`teams/${TEAM_ID}/members/${LEAD_UID}`]: {
      role: 'lead',
      joinedAt: now - 2 * DAY,
      name: 'Dana',
    },
    [`teams/${TEAM_ID}/members/${AGENT_UID}`]: {
      role: 'agent',
      joinedAt: now - DAY,
      name: 'Maya',
    },
    [`teams/${TEAM_ID}/joins/${AGENT_UID}`]: { inviteCode: CODE },
    [`invites/${CODE}`]: {
      teamId: TEAM_ID,
      teamName: 'Northwind support',
      createdBy: LEAD_UID,
      createdAt: now - DAY,
    },
    [`invites/${OLD_CODE}`]: {
      teamId: TEAM_ID,
      teamName: 'Northwind support',
      createdBy: LEAD_UID,
      createdAt: now - 9 * DAY,
    },
    [`users/${LEAD_UID}`]: { teamId: TEAM_ID, updatedAt: now - 2 * DAY },
    [`users/${AGENT_UID}`]: { teamId: TEAM_ID, updatedAt: now - DAY },
  };
}

const section = (page: Page, name: string) => page.getByRole('region', { name });
// The page itself, without the live regions that repeat its status sentences.
const main = (page: Page) => page.getByRole('main');

test.describe('managing the team (T7, T8, TEAM-02)', () => {
  test('the lead removes Maya with “Also revoke their invite” checked by default, and her row stays struck', async ({
    page,
  }) => {
    await openTeam(page, { identity: DANA, docs: seededTeam() });
    const members = section(page, 'Members');
    await expect(members.getByText('2 members, including you.', { exact: true })).toBeVisible();
    await expect(members.getByText('Dana (you)', { exact: true })).toBeVisible();
    await expect(members.getByText('Lead', { exact: true })).toBeVisible();
    await expect(members.getByText('Agent', { exact: true })).toBeVisible();
    await members.getByRole('button', { name: 'Remove Maya from Northwind support' }).click();
    await expect(
      members.getByText(
        'Remove Maya from Northwind support? Their counts so far stay with the team.',
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    const revoke = members.getByRole('checkbox', {
      name: 'Also revoke their invite (7K3M-9QXR-2B5T-8VWZ)',
    });
    await expect(revoke).toBeChecked();
    await expect(members.getByRole('button', { name: 'Keep member' })).toBeFocused();
    await members.getByRole('button', { name: 'Remove member' }).click();
    // After the confirmed write: struck through, tagged, focused, and the code revoked with it.
    const removed = members.locator('.list-row.is-struck');
    await expect(removed).toContainText('Maya');
    await expect(removed.getByText('Removed', { exact: true })).toBeFocused();
    await expect(members.getByText('1 member, including you.', { exact: true })).toBeVisible();
    const docs = await teamDocs(page);
    expect(docs[`teams/${TEAM_ID}/members/${AGENT_UID}`]).toBeUndefined();
    expect(docs[`teams/${TEAM_ID}/joins/${AGENT_UID}`]).toBeUndefined();
    expect(docs[`invites/${CODE}`]).toBeUndefined();
  });

  test('the lead revokes a live invite after a confirm, and deletes an expired one at once', async ({
    page,
  }) => {
    await openTeam(page, { identity: DANA, docs: seededTeam() });
    const invites = section(page, 'Invites');
    // Newest first, each with its dates; the expired one tagged.
    const rows = invites.locator('.list-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('7K3M-9QXR-2B5T-8VWZ');
    await expect(rows.nth(0)).toContainText(/created [A-Z][a-z]{2} \d{1,2} · expires /);
    await expect(rows.nth(1)).toContainText('9QXR-7K3M-8VWZ-2B5T');
    await expect(rows.nth(1).getByText('Expired', { exact: true })).toBeVisible();
    await expect(rows.nth(1)).toContainText(/ · expired [A-Z][a-z]{2} \d{1,2}/);

    await invites.getByRole('button', { name: 'Delete invite 9QXR-7K3M-8VWZ-2B5T' }).click();
    await expect(rows.nth(1).getByText('Revoked', { exact: true })).toBeFocused();
    expect((await teamDocs(page))[`invites/${OLD_CODE}`]).toBeUndefined();

    await invites.getByRole('button', { name: 'Revoke invite 7K3M-9QXR-2B5T-8VWZ' }).click();
    await expect(
      invites.getByText(
        'Revoke 7K3M-9QXR-2B5T-8VWZ? Agents who haven’t joined yet can’t use it. Agents who already joined stay.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(invites.getByRole('button', { name: 'Keep invite' })).toBeFocused();
    await invites.getByRole('button', { name: 'Revoke invite', exact: true }).click();
    await expect(rows.nth(0).getByText('Revoked', { exact: true })).toBeFocused();
    expect((await teamDocs(page))[`invites/${CODE}`]).toBeUndefined();
    // With no live invite, the card offers a new one.
    await expect(
      section(page, 'Invite agents').getByText(
        'Agents join with a code you share. Each code works for 7 days.',
        { exact: true },
      ),
    ).toBeVisible();
  });

  test('an agent sees the members read-only and leaves for their sandbox', async ({ page }) => {
    await openTeam(page, { identity: MAYA, docs: seededTeam() });
    await expect(page.getByText(/^You’re an agent · joined /)).toBeVisible();
    const members = section(page, 'Members');
    await expect(
      members.getByText('Only the lead can add or remove members.', { exact: true }),
    ).toBeVisible();
    await expect(members.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Invites' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Leave Northwind support' }).click();
    await expect(
      page.getByText(
        'Leave Northwind support? Your reviewed tickets will count in your own sandbox. Counts already sent stay with Northwind support.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stay in team' })).toBeFocused();
    await page.getByRole('button', { name: 'Leave team' }).click();
    await expect(
      main(page).getByText(
        'You left Northwind support. Ratchet counts your tickets in your own sandbox.',
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    // State B: the chooser, its legend focused.
    await expect(page.locator('legend', { hasText: 'Create or join a team' })).toBeFocused();
    const docs = await teamDocs(page);
    expect(docs[`teams/${TEAM_ID}/members/${AGENT_UID}`]).toBeUndefined();
    expect(docs[`teams/${TEAM_ID}/joins/${AGENT_UID}`]).toBeUndefined();
    expect(docs[`users/${AGENT_UID}`]).toMatchObject({ teamId: AGENT_UID });
  });
});

test.describe('signing out (T11, D-05)', () => {
  test('“Keep me signed in” keeps the session; “Sign out” starts a fresh anonymous sandbox', async ({
    page,
  }) => {
    await openTeam(page, { identity: DANA, docs: seededTeam() });
    const account = section(page, 'Your account');
    await expect(
      account.getByText('Signed in with Google as Dana Whitfield.', { exact: true }),
    ).toBeVisible();
    await account.getByRole('button', { name: 'Sign out', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign out of Ratchet?' });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(
        'This browser goes back to an anonymous sandbox. Sign in again any time to get back to Northwind support. Your example bank and trust stay on this device unless you clear them.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Keep me signed in' })).toBeFocused();
    await expect(
      dialog.getByRole('checkbox', { name: 'Also clear this device’s example bank' }),
    ).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Keep me signed in' }).click();
    await expect(dialog).toBeHidden();
    await expect(account.getByRole('button', { name: 'Sign out', exact: true })).toBeFocused();
    expect((await teamStore(page)).user).toMatchObject({ uid: LEAD_UID });

    await account.getByRole('button', { name: 'Sign out', exact: true }).click();
    await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(
      main(page).getByText('Signed out. This browser now uses a new sandbox.', { exact: true }),
    ).toBeVisible();
    const after = await teamStore(page);
    expect(after.user).toMatchObject({ isAnonymous: true });
    expect(after.user?.uid).not.toBe(LEAD_UID);
    // A fresh sandbox of its own, and the chooser (state A).
    expect(after.docs[`teams/${after.user?.uid}`]).toMatchObject({ sandbox: true });
    await expect(page.getByRole('group', { name: 'Create or join a team' })).toBeVisible();
  });

  test('with “Also clear this device’s example bank”, the button turns destructive and the bank clears first', async ({
    page,
  }) => {
    await openTeam(page, { identity: DANA, docs: seededTeam() });
    await section(page, 'Your account')
      .getByRole('button', { name: 'Sign out', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Sign out of Ratchet?' });
    await expect(
      dialog.getByText('For shared computers. Deletes 0 examples and restarts trust at n=0.', {
        exact: true,
      }),
    ).toBeVisible();
    await dialog.getByRole('checkbox', { name: 'Also clear this device’s example bank' }).check();
    const confirm = dialog.getByRole('button', { name: 'Sign out and clear the example bank' });
    await expect(confirm).toHaveClass(/button-destructive/);
    await confirm.click();
    await expect(
      main(page).getByText(
        'Signed out. This browser now uses a new sandbox. Example bank cleared. Trust restarts at n=0.',
        { exact: true },
      ),
    ).toBeVisible();
    expect((await teamStore(page)).user).toMatchObject({ isAnonymous: true });
  });
});

test.describe('identity and membership changes (T12, T13, E16, E21)', () => {
  test('T12: the member document vanishes (the lead removed Maya elsewhere), and the page falls back to the sandbox', async ({
    page,
    context,
  }) => {
    await openTeam(page, { identity: MAYA, docs: seededTeam() });
    await expect(page.getByText(/^You’re an agent · joined /)).toBeVisible();
    // The lead's removal lands in the shared store from another page of this context.
    const elsewhere = await context.newPage();
    await elsewhere.goto('/');
    await elsewhere.evaluate((path) => {
      const store = JSON.parse(localStorage.getItem('ratchet-test:team') ?? '{}');
      delete store.docs[path];
      localStorage.setItem('ratchet-test:team', JSON.stringify(store));
    }, `teams/${TEAM_ID}/members/${AGENT_UID}`);
    const notice = page.locator('[data-notice="membership-lost"]');
    await expect(notice).toContainText(
      'You’re no longer in Northwind support. Ratchet counts your tickets in your own sandbox.',
    );
    await expect(page.getByRole('group', { name: 'Create or join a team' })).toBeVisible();
    await notice.getByRole('button', { name: 'Dismiss notice' }).click();
    await expect(notice).toHaveCount(0);
    await expect
      .poll(async () => (await teamDocs(page))[`users/${AGENT_UID}`]?.teamId)
      .toBe(AGENT_UID);
    await elsewhere.close();
  });

  test('T13: the Google account already had Ratchet, so the page switches to it and says so', async ({
    page,
  }) => {
    const anon = { uid: 'anonUid'.padEnd(28, '0'), isAnonymous: true, displayName: null };
    await openTeam(page, {
      identity: anon,
      docs: seededTeam(),
      link: 'credential-already-in-use',
      google: { uid: LEAD_UID, displayName: 'Dana Whitfield', givenName: 'Dana' },
    });
    await section(page, 'Your account')
      .getByRole('button', { name: 'Sign in with Google' })
      .click();
    const notice = page.locator('[data-notice="account-switched"]');
    await expect(notice).toContainText(
      'This Google account already used Ratchet, so you’re now signed in to that account. Counts from before you signed in stay with your earlier sandbox.',
    );
    // That account's state: Dana leads Northwind support.
    await expect(page.getByText(/^You’re the lead · created /)).toBeVisible();
    expect((await teamStore(page)).user).toMatchObject({ uid: LEAD_UID, isAnonymous: false });
  });

  test('E16: a blocked popup says what to do, under the button', async ({ page }) => {
    await openTeam(page, { identity: 'none', link: 'auth/popup-blocked' });
    const account = section(page, 'Your account');
    await account.getByRole('button', { name: 'Sign in with Google' }).click();
    await expect(
      account.getByText(
        'Chrome blocked the Google sign-in window. Allow pop-ups for this site, then try again.',
        { exact: true },
      ),
    ).toBeVisible();
    expect((await teamStore(page)).user).toMatchObject({ isAnonymous: true });
  });

  test('E21: the sandbox can’t start; the chooser waits, and “Try again” reads “Trying…” while it runs', async ({
    page,
  }) => {
    await openTeam(page, {
      identity: 'none',
      signIn: { code: 'auth/too-many-requests', delayMs: 400 },
    });
    const notice = page.locator('[data-notice="sandbox-failed"]');
    await expect(notice).toContainText(
      'Ratchet couldn’t start your sandbox, so team counts can’t load right now. The Workspace still works, and this device keeps its counts. Try again in a few minutes.',
    );
    await expect(page.getByRole('group', { name: 'Create or join a team' })).toHaveCount(0);
    await expect(
      section(page, 'Your account').getByText(
        'Sign-in with Google is available once your sandbox starts.',
        { exact: true },
      ),
    ).toBeVisible();
    await notice.getByRole('button', { name: 'Try again' }).click();
    await expect(notice.getByRole('button', { name: 'Trying…' })).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});

test.describe('one real team at a time (D-13)', () => {
  test('an agent who opens an invite to another team is told to leave first; their own team’s code says they’re in', async ({
    page,
  }) => {
    const docs = seededTeam();
    const OTHER_CODE = 'WD4RJH8N7K3M9QX2';
    docs[`invites/${OTHER_CODE}`] = {
      teamId: 'OtherTeamAutoId00003',
      teamName: 'Elsewhere',
      createdBy: 'someoneUid'.padEnd(28, '0'),
      createdAt: Date.now() - DAY,
    };
    await openTeam(page, { identity: MAYA, docs }, `/app/team?join=${OTHER_CODE}`);
    await expect(
      main(page).getByText(
        'You opened an invite to another team. Leave Northwind support before joining another.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByText(/^You’re an agent · joined /)).toBeVisible();
    expect(new URL(page.url()).searchParams.has('join')).toBe(false);

    await page.goto(`/app/team?join=${CODE.toLowerCase()}`);
    await expect(
      main(page).getByText('You’re already in Northwind support.', { exact: true }),
    ).toBeVisible();
  });

  test('a lead can’t join another team, and the page says why', async ({ page }) => {
    const docs = seededTeam();
    docs['invites/WD4RJH8N7K3M9QX2'] = {
      teamId: 'OtherTeamAutoId00003',
      teamName: 'Elsewhere',
      createdBy: 'someoneUid'.padEnd(28, '0'),
      createdAt: Date.now() - DAY,
    };
    await openTeam(page, { identity: DANA, docs }, '/app/team?join=WD4R-JH8N-7K3M-9QX2');
    await expect(
      main(page).getByText(
        'You opened an invite to another team. You lead Northwind support, and a lead can’t leave or hand over a team yet, so you can’t join another.',
        { exact: true },
      ),
    ).toBeVisible();
  });
});

// The side panel (D-04, TEAM-04): Chrome's side panel can't show Google's popup, so its sign-in opens
// a tab. The tab is another page of the same browser context, so it shares the scripted store, as a
// real tab shares the panel's IndexedDB; its sign-in reaches the panel through a `storage` event,
// as Firebase's 800 ms IndexedDB poll brings it (Pitfall 3). Every page of the context gets the
// scripts, the tab the panel opens included, so no page ever boots Firebase.
async function scriptContext(page: Page, team: TeamScript): Promise<void> {
  const context = page.context();
  await context.addInitScript((given) => Object.assign(globalThis, { __RATCHET_SCRIPT__: given }), {
    availability: 'unavailable',
    calls: [],
  });
  await context.addInitScript(
    (given) => Object.assign(globalThis, { __RATCHET_TEAM_SCRIPT__: given }),
    team,
  );
}

const PANEL_ANON = { uid: 'panelAnon'.padEnd(28, '0'), isAnonymous: true, displayName: null };
const NEW_TAB_LINK = 'Sign in with Google in a new tab (opens in a new tab)';

test.describe('signing in from the side panel (D-04, T2)', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('a link to a tab, “Waiting…”, the tab signs in, and the panel picks it up without a reload', async ({
    page,
  }) => {
    await scriptContext(page, {
      identity: PANEL_ANON,
      link: 'ok',
      google: { displayName: 'Dana Whitfield', givenName: 'Dana' },
    });
    await page.goto('/app/team?surface=panel');
    const account = section(page, 'Your account');
    await expect(
      account.getByText(
        'Chrome’s side panel can’t show Google’s sign-in window, so sign-in opens in a tab. This panel picks it up by itself.',
        { exact: true },
      ),
    ).toBeVisible();
    const link = account.getByRole('link', { name: NEW_TAB_LINK });
    await expect(link).toHaveAttribute('href', '/app/team?signin=1');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link.locator('.gsi-g')).toHaveCount(0);
    await page.evaluate(() => Object.assign(window, { __sameDocument: true }));

    const [tab] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await expect(
      account.getByText('Waiting for sign-in in the other tab…', { exact: true }),
    ).toBeVisible();

    // The tab: what to do, and focus on the Google button.
    await expect(
      main(tab).getByText(
        'Sign in here, then go back to the side panel. It picks up your sign-in by itself.',
        { exact: true },
      ),
    ).toBeVisible();
    const button = section(tab, 'Your account').getByRole('button', {
      name: 'Sign in with Google',
    });
    await expect(button).toBeFocused();
    await button.click();
    await expect(
      main(tab).getByText('Signed in. You can close this tab and go back to the side panel.', {
        exact: true,
      }),
    ).toBeVisible();
    expect(new URL(tab.url()).searchParams.has('signin')).toBe(false);

    // The panel, unreloaded, now signed in: same uid, no longer anonymous.
    await expect(
      account.getByText('Signed in with Google as Dana Whitfield.', { exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => (window as { __sameDocument?: boolean }).__sameDocument)).toBe(
      true,
    );
    await expect(page.locator('[data-notice="signed-in-elsewhere"]')).toHaveCount(0);
    expect((await teamStore(page)).user).toEqual({
      uid: PANEL_ANON.uid,
      isAnonymous: false,
      displayName: 'Dana Whitfield',
    });
    await tab.close();
  });

  test('Create’s link carries the task: the tab creates the team, and the panel shows it', async ({
    page,
  }) => {
    await scriptContext(page, {
      identity: PANEL_ANON,
      link: 'ok',
      google: { displayName: 'Dana Whitfield', givenName: 'Dana' },
    });
    await page.goto('/app/team?surface=panel');
    await chooser(page).getByText('Create a team', { exact: true }).click();
    const link = chooser(page).getByRole('link', { name: NEW_TAB_LINK });
    await expect(link).toHaveAttribute('href', '/app/team?signin=1&task=create');
    const [tab] = await Promise.all([page.waitForEvent('popup'), link.click()]);

    // The tab chose Create and finishes it there.
    const signIn = chooser(tab).getByRole('button', { name: 'Sign in with Google' });
    await expect(signIn).toBeFocused();
    await signIn.click();
    await chooser(tab).getByLabel('Team name').fill('Northwind support');
    await chooser(tab).getByRole('button', { name: 'Create team' }).click();
    await expect(
      main(tab).getByText(
        'Done. You can close this tab and go back to the side panel. It updates by itself.',
        { exact: true },
      ),
    ).toBeVisible();

    // The panel picks up the sign-in and, through its pointer listener, the new team.
    await expect(page.getByRole('heading', { name: 'Northwind support', level: 2 })).toBeVisible();
    await expect(page.getByText(/^You’re the lead · created /)).toBeVisible();
    await tab.close();
  });

  test('Join’s sign-in in the panel is a link carrying the code', async ({ page }) => {
    await scriptContext(page, { identity: PANEL_ANON, link: 'ok' });
    await page.goto('/app/team?surface=panel&join=7k3m-9qxr-2b5t-8vwz');
    await expect(
      chooser(page).getByText(
        'Sign in with Google to see the team and join. Ratchet checks the code after you sign in.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(chooser(page).getByRole('link', { name: NEW_TAB_LINK })).toHaveAttribute(
      'href',
      '/app/team?signin=1&join=7K3M9QXR2B5T8VWZ',
    );
  });

  test('back in the panel with no pickup, “Signed in in another tab?” offers “Reload Ratchet”', async ({
    page,
  }) => {
    await scriptContext(page, { identity: PANEL_ANON, link: 'ok' });
    await page.goto('/app/team?surface=panel');
    const link = section(page, 'Your account').getByRole('link', { name: NEW_TAB_LINK });
    const [tab] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await tab.close();
    // The panel comes back into view (Chrome's focus event), still anonymous.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const notice = page.locator('[data-notice="signed-in-elsewhere"]');
    await expect(notice).toContainText(
      'Signed in in another tab? Reload Ratchet to pick up your sign-in.',
    );
    await expect(notice.getByRole('button', { name: 'Reload Ratchet' })).toBeVisible();
  });
});

// The Team page links to the privacy page (04-UI-SPEC §7.2; the 04-06 sweep): its last line says what
// the team's data holds, in the privacy page's own words, and where to read the rest.
test.describe('the link to the privacy page', () => {
  const NOTE =
    'Your team’s data holds names, roles, invite codes, the team policy and counts, never ticket text.';

  test('the page ends with what its data holds and a link to the privacy page', async ({
    page,
  }) => {
    await openTeam(page, { identity: DANA, docs: seededTeam() });
    const foot = page.locator('.team-foot');
    await expect(foot).toHaveText(`${NOTE} What Ratchet stores where`);
    await expect(foot.getByRole('link', { name: 'What Ratchet stores where' })).toHaveAttribute(
      'href',
      '/app/privacy',
    );
    // Last in the page: after the account card.
    expect(await main(page).locator(':scope > *').last().getAttribute('class')).toContain(
      'team-foot',
    );
  });

  test('in the panel the link keeps the panel hint', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await openTeam(page, { identity: DANA, docs: seededTeam() }, '/app/team?surface=panel');
    await expect(
      page.locator('.team-foot').getByRole('link', { name: 'What Ratchet stores where' }),
    ).toHaveAttribute('href', '/app/privacy?surface=panel');
  });
});
