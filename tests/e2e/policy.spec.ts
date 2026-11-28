import type { Page } from '@playwright/test';
import { expect, script, type TeamScript, teamDocs, teamScript, test } from './fixtures.ts';

// Real-time policy in the test build (D-29 to D-33; DASH-03, DASH-04): a lead's team policy saved
// from the dashboard's card reaches Settings and the next ticket; Settings says who set each value.
// Answers come from the labeled scripted adapter and team data from the scripted team store (D-30,
// D-40): no Gemini, no Firebase Auth, no Firestore, no Remote Config.

const DAY = 86_400_000;
const LEAD_UID = 'leadUid'.padEnd(28, '0');
const LEAD = { uid: LEAD_UID, isAnonymous: true, displayName: null };
const AGENT_UID = 'agentUid'.padEnd(28, '0');
const MAYA = { uid: AGENT_UID, isAnonymous: false, displayName: 'Maya Okafor' };
const TEAM_ID = 'TeamAutoId0000000001';
const policyPath = (teamId: string) => `teams/${teamId}/policy/current`;

const ANSWER = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const TICKET =
  'Kettle arrived cracked\nHi, my new kettle arrived cracked down the side. Order NW-20417.';

// A visitor's sandbox as the first visit leaves it: its team, the lead membership and the pointer.
function sandbox(uid = LEAD_UID): NonNullable<TeamScript['docs']> {
  const now = Date.now();
  return {
    [`teams/${uid}`]: { name: 'Sandbox', createdBy: uid, createdAt: now - DAY, sandbox: true },
    [`teams/${uid}/members/${uid}`]: { role: 'lead', joinedAt: now - DAY, name: 'You' },
    [`users/${uid}`]: { teamId: uid, updatedAt: now - DAY },
  };
}

// A real team as plan 04-03 leaves it: Dana leads Northwind support and Maya joined it; Maya's own
// sandbox stays hers. With `policy`, Dana has set the team policy.
function northwind(policy?: { tau: number; shadowRate: number; window: number }) {
  const now = Date.now();
  const docs: NonNullable<TeamScript['docs']> = {
    ...sandbox(AGENT_UID),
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
    // The code Maya joined with, readable only by her and the lead (A-WR-01).
    [`teams/${TEAM_ID}/joins/${AGENT_UID}`]: { inviteCode: '7K3M9QXR2B5T8VWZ' },
    [`users/${AGENT_UID}`]: { teamId: TEAM_ID, updatedAt: now - DAY },
  };
  if (policy !== undefined) {
    docs[policyPath(TEAM_ID)] = { ...policy, updatedBy: LEAD_UID, updatedAt: now - DAY };
  }
  return docs;
}

// Nano is available but the example bank is empty, so tickets go to the cloud and Nano practices.
// `policy` seeds the test build's Remote Config with raw values, as set remotely.
async function open(
  page: Page,
  team: TeamScript,
  path: string,
  policy?: Record<string, string>,
): Promise<void> {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: ANSWER },
      { task: 'triage', tier: 'cloud', text: ANSWER, firstDelayMs: 100 },
    ],
    ...(policy === undefined ? {} : { policy }),
  });
  await teamScript(page, team);
  await page.goto(path);
}

const card = (page: Page) => page.getByRole('region', { name: 'Team policy' });
// The page itself, without the live regions that repeat its status sentences.
const main = (page: Page) => page.getByRole('main');
const policyRows = (page: Page) =>
  page.getByRole('region', { name: 'How Ratchet decides' }).locator('.policy-row');

// A value from the app's own IndexedDB, read only after the app has opened it: the team policy the
// layer keeps for an offline boot, or the current tab ticket's routing snapshot.
function readDb(page: Page, what: 'cached-tau' | 'routed-tau'): Promise<number | null> {
  return page.evaluate(
    (which) =>
      new Promise<number | null>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['meta', 'tickets']);
          const done = (value: number | null) => {
            db.close();
            resolve(value);
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
          if (which === 'cached-tau') {
            const cached = tx.objectStore('meta').get('team:policy');
            cached.onsuccess = () => {
              const tau = (cached.result as { value?: { doc?: { tau?: unknown } } } | undefined)
                ?.value?.doc?.tau;
              done(typeof tau === 'number' ? tau : null);
            };
            return;
          }
          const current = tx.objectStore('meta').get('current:tab');
          current.onsuccess = () => {
            const id = (current.result as { value?: string } | undefined)?.value;
            if (id === undefined) return done(null);
            const row = tx.objectStore('tickets').get(id);
            row.onsuccess = () => {
              const tau = (row.result as { routing?: { policy?: { tau?: unknown } } } | undefined)
                ?.routing?.policy?.tau;
              done(typeof tau === 'number' ? tau : null);
            };
          };
        };
      }),
    what,
  );
}

test.describe('the tracer: a lead’s saved policy reaches the next ticket (DASH-03, D-31, D-32)', () => {
  test('a sandbox lead saves trust needed 95%; the store holds it, Settings says “set by you”, and the next ticket routes with it', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard');
    const policy = card(page);
    const trust = policy.getByLabel('Trust needed before Nano answers on its own');
    await expect(trust).toBeEnabled();
    await expect(trust).toHaveValue('0.9');
    await expect(policy.getByText('Applies to your own tickets in your sandbox.')).toBeVisible();

    // The live sentence follows the choice before anything is saved (D-32).
    await trust.selectOption({ label: '95%' });
    await expect(
      policy.getByText(/^At 95%, Nano answers on its own after about 44 matches in a row /),
    ).toBeVisible();
    await policy.getByRole('button', { name: 'Save team policy' }).click();
    await expect(
      main(page).getByText('Saved. Open Workspaces use it for their next ticket.', { exact: true }),
    ).toBeVisible();

    // The document holds the five keys the rules require, with the server's time (D-15).
    expect((await teamDocs(page))[`teams/${LEAD_UID}/policy/current`]).toEqual({
      tau: 0.95,
      shadowRate: 0.2,
      window: 200,
      updatedBy: LEAD_UID,
      updatedAt: expect.any(Number),
    });

    // Settings says where each value came from: the lead set the first three (04-UI-SPEC §14).
    await page.goto('/app/settings');
    const rows = policyRows(page);
    await expect(rows.nth(0)).toContainText('Trust needed to answer on device: 95%');
    await expect(rows.nth(0).locator('.policy-row-source')).toHaveText('set by you');
    await expect(rows.nth(1).locator('.policy-row-source')).toHaveText('set by you');
    await expect(rows.nth(2).locator('.policy-row-source')).toHaveText('set by you');
    await expect(rows.nth(3).locator('.policy-row-source')).toHaveText('built-in default');

    // This device keeps the policy for its next boot (D-31), so the Workspace routes with it at once.
    await expect.poll(() => readDb(page, 'cached-tau')).toBe(0.95);
    await page.goto('/app');
    await page.getByLabel('Ticket text').fill(TICKET);
    await page.getByRole('button', { name: /^Triage ticket/ }).click();
    const record = page.getByRole('region', { name: 'Triage' });
    await expect(
      record.getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
    ).toBeVisible();
    // The practice line reads the trust needed: 44 straight matches at 95% (UI-SPEC W10).
    await expect(
      record
        .getByRole('region', { name: 'Nano’s practice on this device' })
        .getByText(
          'No practice yet on this device (n=0). 44 matches in a row let Nano answer on its own.',
          { exact: true },
        ),
    ).toBeVisible();
    // The router's own snapshot for the ticket holds it (D-29: one snapshot per ticket).
    await expect.poll(() => readDb(page, 'routed-tau')).toBe(0.95);
  });
});

test.describe('the whole form and its readers (D-32, D-35; UI-SPEC D8, §14, §15 E17)', () => {
  const trustSelect = (page: Page) =>
    card(page).getByLabel('Trust needed before Nano answers on its own');

  test('an agent sees what applies, read-only, and Settings says the team lead set it', async ({
    page,
  }) => {
    await open(
      page,
      { identity: MAYA, docs: northwind({ tau: 0.95, shadowRate: 0.1, window: 300 }) },
      '/app/dashboard',
    );
    const policy = card(page);
    await expect(policy.getByText('Applies to everyone in Northwind support.')).toBeVisible();
    for (const line of [
      'Trust needed before Nano answers on its own: 95%',
      'Cloud double-checks: about 1 in 10',
      'Trust is based on the last 300 reviewed tickets',
      'Your team lead sets these.',
    ]) {
      await expect(policy.getByText(line, { exact: true })).toBeVisible();
    }
    await expect(
      policy.getByText(/^Now: set by your team lead on [A-Z][a-z]{2} \d{1,2}$/),
    ).toBeVisible();
    await expect(policy.getByRole('combobox')).toHaveCount(0);
    await expect(policy.getByRole('button', { name: 'Save team policy' })).toHaveCount(0);

    await page.goto('/app/settings');
    const rows = policyRows(page);
    await expect(rows.nth(0)).toContainText('Trust needed to answer on device: 95%');
    for (const index of [0, 1, 2]) {
      await expect(rows.nth(index).locator('.policy-row-source')).toHaveText(
        'set by your team lead',
      );
    }
    await expect(page.getByRole('region', { name: 'How Ratchet decides' })).toContainText(
      'Read-only. Your team lead sets the first three for Northwind support; Ratchet sets the rest remotely and keeps each within built-in limits.',
    );
    await expect(page.getByRole('link', { name: 'Change team policy' })).toHaveCount(0);
  });

  test('before a session exists, the values that apply show read-only with when the form opens', async ({
    page,
  }) => {
    await open(
      page,
      { identity: 'none', signIn: { code: 'auth/network-request-failed' } },
      '/app/dashboard',
    );
    const policy = card(page);
    await expect(
      policy.getByText('You can set a team policy once your sandbox starts.', { exact: true }),
    ).toBeVisible();
    await expect(
      policy.getByText('Trust needed before Nano answers on its own: 90%', { exact: true }),
    ).toBeVisible();
    await expect(policy.getByRole('combobox')).toHaveCount(0);
  });

  test('with no team document the controls show Ratchet’s defaults, tagged so, and Save waits for a change', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard');
    const policy = card(page);
    await expect(trustSelect(page)).toHaveValue('0.9');
    await expect(trustSelect(page).locator('option:checked')).toHaveText('90% (Ratchet’s default)');
    await expect(policy.getByText('Now: Ratchet’s defaults', { exact: true })).toBeVisible();
    await expect(policy.getByRole('button', { name: 'Save team policy' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(policy.getByText('No changes to save.', { exact: true })).toBeVisible();
    await expect(policy.getByRole('button', { name: 'Use Ratchet’s defaults' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(policy.getByText('Already on Ratchet’s defaults.', { exact: true })).toBeVisible();
    await expect(
      policy.getByText(
        'Open Workspaces use the new values for their next ticket, usually within seconds. Workspaces that are offline pick them up when they reconnect.',
        { exact: true },
      ),
    ).toBeVisible();
  });

  test('97% with the last 50 says Nano would never answer on its own, and saving stays allowed', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard');
    const policy = card(page);
    const never = policy.getByText(
      'With trust needed at 97%, Nano needs 75 matches in a row, more than the last 50 tickets can hold, so Nano would never answer on its own. Choose a bigger basis or lower trust needed.',
      { exact: true },
    );
    await trustSelect(page).selectOption({ label: '97%' });
    await expect(never).toHaveCount(0);
    await policy
      .getByLabel('Trust is based on')
      .selectOption({ label: 'the last 50 reviewed tickets' });
    await expect(never).toBeVisible();
    const save = policy.getByRole('button', { name: 'Save team policy' });
    await save.click();
    await expect(
      main(page).getByText('Saved. Open Workspaces use it for their next ticket.', { exact: true }),
    ).toBeVisible();
    // Focus stays on the button after saving (§16).
    await expect(save).toBeFocused();
    expect((await teamDocs(page))[policyPath(LEAD_UID)]).toMatchObject({ tau: 0.97, window: 50 });

    // Settings: the lead's footer, with the way back to this card.
    await page.goto('/app/settings');
    const section = page.getByRole('region', { name: 'How Ratchet decides' });
    await expect(section).toContainText(
      'Your team policy sets the first three. Ratchet sets the rest remotely and keeps each within built-in limits.',
    );
    await expect(section.getByRole('link', { name: 'Change team policy' })).toHaveAttribute(
      'href',
      '/app/dashboard#team-policy',
    );
  });

  test('“Use Ratchet’s defaults” confirms inline, deletes the document and moves focus to the first select', async ({
    page,
  }) => {
    await open(
      page,
      {
        identity: LEAD,
        docs: {
          ...sandbox(),
          [policyPath(LEAD_UID)]: {
            tau: 0.95,
            shadowRate: 0.2,
            window: 200,
            updatedBy: LEAD_UID,
            updatedAt: Date.now() - DAY,
          },
        },
      },
      '/app/dashboard',
    );
    const policy = card(page);
    await expect(trustSelect(page)).toHaveValue('0.95');
    await expect(policy.getByText(/^Now: set by you on [A-Z][a-z]{2} \d{1,2}$/)).toBeVisible();
    await policy.getByRole('button', { name: 'Use Ratchet’s defaults' }).click();
    await expect(
      policy.getByText('Go back to Ratchet’s defaults for your sandbox?', { exact: true }),
    ).toBeVisible();
    await expect(policy.getByRole('button', { name: 'Keep team policy' })).toBeFocused();
    await policy.getByRole('button', { name: 'Use Ratchet’s defaults' }).click();
    await expect(
      main(page).getByText('Back to Ratchet’s defaults.', { exact: true }),
    ).toBeVisible();
    expect((await teamDocs(page))[policyPath(LEAD_UID)]).toBeUndefined();
    await expect(policy.getByText('Now: Ratchet’s defaults', { exact: true })).toBeVisible();
    await expect(trustSelect(page)).toHaveValue('0.9');
    await expect(trustSelect(page)).toBeFocused();
  });

  test('a save that fails says why inline and keeps the choice (E17)', async ({ page }) => {
    await open(
      page,
      {
        identity: LEAD,
        docs: sandbox(),
        failures: [{ op: 'commit', path: `teams/${LEAD_UID}/policy`, code: 'permission-denied' }],
      },
      '/app/dashboard',
    );
    const policy = card(page);
    await trustSelect(page).selectOption({ label: '85%' });
    await policy.getByRole('button', { name: 'Save team policy' }).click();
    await expect(
      policy.getByText(
        'Ratchet couldn’t save the team policy: only the team lead can change it. Nothing changed.',
        { exact: true },
      ),
    ).toBeVisible();
    expect((await teamDocs(page))[policyPath(LEAD_UID)]).toBeUndefined();
    await expect(trustSelect(page)).toHaveValue('0.85');
  });

  test('a team snapshot that lands during unsaved edits says so, and saving replaces it', async ({
    page,
    context,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard');
    const policy = card(page);
    await trustSelect(page).selectOption({ label: '85%' });
    const note = policy.getByText(
      'The team policy changed in another tab or window. Saving replaces it with the values here.',
      { exact: true },
    );
    await expect(note).toHaveCount(0);

    // Another tab of this browser saves a different policy into the shared store.
    const other = await context.newPage();
    await other.goto('/');
    await other.evaluate(
      ([path, uid]) => {
        const store = JSON.parse(localStorage.getItem('ratchet-test:team') ?? '{}') as {
          docs: Record<string, unknown>;
        };
        store.docs[path] = {
          tau: 0.925,
          shadowRate: 0.5,
          window: 100,
          updatedBy: uid,
          updatedAt: Date.now(),
        };
        localStorage.setItem('ratchet-test:team', JSON.stringify(store));
      },
      [policyPath(LEAD_UID), LEAD_UID] as const,
    );
    await expect(note).toBeVisible();
    await expect(trustSelect(page)).toHaveValue('0.85');
    await policy.getByRole('button', { name: 'Save team policy' }).click();
    await expect(
      main(page).getByText('Saved. Open Workspaces use it for their next ticket.', { exact: true }),
    ).toBeVisible();
    await expect(note).toHaveCount(0);
    expect((await teamDocs(page))[policyPath(LEAD_UID)]).toMatchObject({
      tau: 0.85,
      shadowRate: 0.2,
      window: 200,
    });
  });
});

// The policy selects in the 300px rail: a long label wraps in the closed select, so the default's tag is
// never cut (finish round; 04-UI-SPEC §9 caps a select at 320px and §7.3 gives the rail 300px).
test.describe('a closed select shows its whole label', () => {
  test.use({ viewport: { width: 900, height: 800 } });

  test('the long default wraps to a second line, nothing cut, and a short one keeps the control height', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard');
    const supported = await page.evaluate(() => CSS.supports('appearance', 'base-select'));
    test.skip(!supported, 'this browser draws a closed select with an ellipsis');
    const policy = card(page);
    const basis = policy.getByLabel('Trust is based on');
    await expect(basis.locator('option:checked')).toHaveText(
      'the last 200 reviewed tickets (Ratchet’s default)',
    );
    const face = (select: ReturnType<typeof policy.getByLabel>) =>
      select.evaluate((element) => {
        const content = element.querySelector('selectedcontent');
        return {
          appearance: getComputedStyle(element).appearance,
          height: element.getBoundingClientRect().height,
          cut: content === null ? null : content.scrollWidth > content.clientWidth + 1,
          text: content?.textContent ?? null,
        };
      });
    const long = await face(basis);
    expect(long).toMatchObject({
      appearance: 'base-select',
      cut: false,
      text: 'the last 200 reviewed tickets (Ratchet’s default)',
    });
    // Two lines of 15px/1.5 and the padding: well above one control (36px in a tab).
    expect(long.height).toBeGreaterThan(48);
    const short = await face(policy.getByLabel('Trust needed before Nano answers on its own'));
    expect(short.text).toBe('90% (Ratchet’s default)');
    expect(short.height).toBeCloseTo(36, 0);
  });

  // 04-UI-SPEC Amendment 6: the open list marks its current option as DESIGN.md's popovers and the
  // panel's Menu do, weight 600 and a 12px ink check, never a bar, and no other option shows a check.
  test('the open list marks the current option with weight 600 and a 12px check, and no other', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard');
    const supported = await page.evaluate(() => CSS.supports('appearance', 'base-select'));
    test.skip(!supported, 'this browser draws the list natively, with its own check');
    const trust = card(page).getByLabel('Trust needed before Nano answers on its own');
    await trust.click();
    await expect(page.locator('select:open')).toHaveCount(1);
    const marks = await trust.evaluate((select) =>
      [...select.querySelectorAll('option')].map((option) => {
        const own = getComputedStyle(option);
        const check = getComputedStyle(option, '::checkmark');
        return {
          text: option.textContent,
          checked: option.selected,
          weight: own.fontWeight,
          checkVisibility: check.visibility,
          checkWidth: check.width,
          checkHeight: check.height,
          checkColor: check.backgroundColor,
          ink: own.color,
          borderLeft: own.borderInlineStartWidth,
        };
      }),
    );
    const current = marks.filter((mark) => mark.checked);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({
      text: '90% (Ratchet’s default)',
      weight: '600',
      checkVisibility: 'visible',
      checkWidth: '12px',
      checkHeight: '12px',
    });
    // The check is drawn in the row's own ink (a mask over currentColor), never a side border.
    expect(current[0]?.checkColor).toBe(current[0]?.ink);
    expect(current[0]?.borderLeft).toBe('0px');
    for (const other of marks.filter((mark) => !mark.checked)) {
      expect(other.weight).toBe('400');
      expect(other.checkVisibility).toBe('hidden');
    }
    await page.keyboard.press('Escape');
    await expect(page.locator('select:open')).toHaveCount(0);
  });
});

test.describe('real-time Remote Config and the kill switch (D-30, D-33; DASH-04)', () => {
  type Pushing = { __ratchetPolicyPush?: (values: Record<string, string>) => void };
  // The test build's stand-in for a real-time update: it reaches the policy source through the same
  // `next` the live stream calls, which activates and re-resolves (Pitfall 5).
  async function push(page: Page, values: Record<string, string>): Promise<void> {
    await expect
      .poll(() => page.evaluate(() => typeof (globalThis as Pushing).__ratchetPolicyPush))
      .toBe('function');
    await page.evaluate((given) => (globalThis as Pushing).__ratchetPolicyPush?.(given), values);
  }
  // Set before a push and read after it: the page never reloaded in between.
  const mark = (page: Page) => page.evaluate(() => Object.assign(globalThis, { __samePage: true }));
  const sameDocument = (page: Page) =>
    page.evaluate(() => (globalThis as { __samePage?: boolean }).__samePage === true);

  test('the kill switch and a changed trust needed reach Settings’ rows in place, with no reload', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/settings');
    const rows = policyRows(page);
    const kill = rows.nth(7);
    await expect(kill).toContainText('On-device answers: allowed');
    await expect(kill.locator('.policy-row-source')).toHaveText('built-in default');
    await mark(page);

    await push(page, { local_routing_kill_switch: 'true' });
    await expect(kill).toContainText('On-device answers: paused by Ratchet’s policy');
    await expect(kill.locator('.policy-row-source')).toHaveText('set remotely');

    await push(page, { trust_tau: '0.85' });
    await expect(rows.nth(0)).toContainText('Trust needed to answer on device: 85%');
    await expect(rows.nth(0).locator('.policy-row-source')).toHaveText('set remotely');

    await push(page, { local_routing_kill_switch: 'false' });
    await expect(kill).toContainText('On-device answers: allowed');
    expect(await sameDocument(page)).toBe(true);
  });

  test('while the kill switch is on, the policy card says its settings wait for on-device answers', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard');
    const policy = card(page);
    const note = policy.getByText(
      'On-device answers are paused by Ratchet right now, so these settings apply once they’re back.',
      { exact: true },
    );
    await expect(policy.getByLabel('Trust needed before Nano answers on its own')).toBeEnabled();
    await expect(note).toHaveCount(0);
    await push(page, { local_routing_kill_switch: 'true' });
    await expect(note).toBeVisible();
    await push(page, { local_routing_kill_switch: 'false' });
    await expect(note).toHaveCount(0);
  });

  test('a team value takes the place of Remote Config’s, and the form still names Ratchet’s default (D-29)', async ({
    page,
  }) => {
    await open(page, { identity: LEAD, docs: sandbox() }, '/app/dashboard', { trust_tau: '0.85' });
    const policy = card(page);
    const trust = policy.getByLabel('Trust needed before Nano answers on its own');
    await expect(trust).toHaveValue('0.85');
    await expect(trust.locator('option:checked')).toHaveText('85% (Ratchet’s default)');
    await trust.selectOption({ label: '95%' });
    await policy.getByRole('button', { name: 'Save team policy' }).click();
    await expect(
      main(page).getByText('Saved. Open Workspaces use it for their next ticket.', { exact: true }),
    ).toBeVisible();
    await expect(trust).toHaveValue('0.95');
    await expect(trust.locator('option', { hasText: '85% (Ratchet’s default)' })).toHaveCount(1);

    // Remote Config moving underneath changes Ratchet's default, not the team's value.
    await push(page, { trust_tau: '0.9' });
    await expect(trust.locator('option', { hasText: '90% (Ratchet’s default)' })).toHaveCount(1);
    await expect(trust).toHaveValue('0.95');
  });
});
