import type { Page } from '@playwright/test';
import { expect, script, type TeamScript, teamDocs, teamScript, test } from './fixtures.ts';

// Real-time policy in the test build (D-29 to D-33; DASH-03, DASH-04): a lead's team policy saved
// from the dashboard's card reaches Settings and the next ticket; Settings says who set each value.
// Answers come from the labeled scripted adapter and team data from the scripted team store (D-30,
// D-40): no Gemini, no Firebase Auth, no Firestore, no Remote Config.

const DAY = 86_400_000;
const LEAD_UID = 'leadUid'.padEnd(28, '0');
const LEAD = { uid: LEAD_UID, isAnonymous: true, displayName: null };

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

// Nano is available but the example bank is empty, so tickets go to the cloud and Nano practices.
async function open(page: Page, team: TeamScript, path: string): Promise<void> {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: ANSWER },
      { task: 'triage', tier: 'cloud', text: ANSWER, firstDelayMs: 100 },
    ],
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
        .getByRole('region', { name: 'Nano practiced on this device' })
        .getByText(
          'No practice yet on this device (n=0). 44 matches in a row let Nano answer on its own.',
          { exact: true },
        ),
    ).toBeVisible();
    // The router's own snapshot for the ticket holds it (D-29: one snapshot per ticket).
    await expect.poll(() => readDb(page, 'routed-tau')).toBe(0.95);
  });
});
