import type { Page } from '@playwright/test';
import { bankSize, draftDone, expect, script, test } from './fixtures.ts';

// A ticket's life across page loads, in the test build with the labeled scripted adapter (D-30):
// the panel and the tab close and reopen all day, so a ticket must come back as it was (WORK-11).
// Each test starts in a fresh browser profile.
const ANSWER = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const TICKET = 'Kettle arrived broken\nHi, my new kettle arrived cracked. Order NW-20417.';

type StoredTicket = {
  id: string;
  text: string;
  source: { kind: string; id?: string };
  events: { type: string; seq: number }[];
  routing: unknown;
};

// The tickets as stored in the app's IndexedDB; call it only after the app has opened the
// database, so this never creates an empty one.
function storedTickets(page: Page): Promise<StoredTicket[]> {
  return page.evaluate(
    () =>
      new Promise<StoredTicket[]>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('tickets').objectStore('tickets').getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result);
          };
          all.onerror = () => {
            db.close();
            reject(all.error);
          };
        };
      }),
  );
}

// The event types of the one stored ticket, once there is exactly one.
async function storedTypes(page: Page): Promise<string[]> {
  const rows = await storedTickets(page);
  return rows.length === 1 ? (rows[0]?.events.map((event) => event.type) ?? []) : [];
}

async function triage(page: Page, text: string) {
  await page.getByLabel('Ticket text').fill(text);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
}

test('a triaged ticket comes back exactly as shown after a reload, and Confirm still teaches', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  await triage(page, TICKET);
  const card = page.getByRole('region', { name: 'Triage' });
  const confirm = card.getByRole('button', { name: /^Confirm triage/ });
  await expect(confirm).toBeVisible();
  // The cloud's draft follows the answer, so the sends name it too (plan 03-12).
  await draftDone(page);
  await expect(
    card.getByText('Text sent to the cloud for triage and the draft', { exact: true }),
  ).toBeVisible();
  // The answer and the routing snapshot are on the device before the page goes away.
  await expect.poll(() => storedTypes(page)).toContain('answer');
  await expect.poll(async () => (await storedTickets(page))[0]?.routing ?? null).not.toBeNull();
  const before = await card.textContent();

  await page.reload();
  await expect(confirm).toBeVisible();
  await expect(
    card.getByText('Text sent to the cloud for triage and the draft', { exact: true }),
  ).toBeVisible();
  expect(await card.textContent()).toBe(before);

  // This page never triaged the ticket: the router finalizes it from the saved snapshot.
  await confirm.click();
  await expect(card.getByText(/^Confirmed \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  await expect.poll(() => bankSize(page)).toBe(1);
});

test('a page closed mid-triage stores no answer, and reopens with no Confirm to press', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    // The cloud holds its answer for a minute: the page reloads while it streams.
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, firstDelayMs: 60_000 }],
  });
  await page.goto('/app');
  await triage(page, TICKET);
  await expect.poll(() => storedTypes(page)).toContain('cloud.send');

  await page.reload();
  const card = page.getByRole('region', { name: 'Triage' });
  await expect(card.getByText('Triage stopped when Ratchet closed', { exact: true })).toBeVisible();
  expect(await storedTypes(page)).not.toContain('answer');
  await expect(card.getByRole('button', { name: /^Confirm triage/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Triage again' })).toBeVisible();
});

// Three ways in (WORK-01, WORK-12): a paste, one click on a sample or /app?sample=<id>, and the
// panel's handoff (unit-tested in shell-bridge.test.ts; the real panel is checked in plan 03-14).
const SAMPLE_SUBJECTS = [
  'Two charges on my card for one order',
  'Still waiting on my tent',
  'Re: Re: Fwd: Return for my Kestrel trail runners',
  'Marlow Canvas Duffel arrived torn (order NWO-58210)',
  'Is the Wren Packable Hammock machine washable?',
];

async function cloudOnly(page: Page) {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 }],
  });
}

test('the empty Workspace shows the paste well, the hint lines and the five sample tickets', async ({
  page,
}) => {
  await cloudOnly(page);
  await page.goto('/app');
  await expect(page.getByLabel('Ticket text')).toBeFocused();
  await expect(
    page.getByText(/^Paste a ticket, subject line first, then press (⌘↩|Ctrl\+Enter) to triage\.$/),
  ).toBeVisible();
  await expect(
    page.getByText('This browser can’t run on-device AI, so the cloud answers every ticket.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Or try a sample ticket' })).toBeVisible();
  const samples = page.getByRole('region', { name: 'Or try a sample ticket' }).getByRole('button');
  await expect(samples).toHaveText(
    SAMPLE_SUBJECTS.map(
      (subject) => new RegExp(`^${subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    ),
  );
  await expect(page.getByRole('region', { name: 'Triage' })).toHaveCount(0);
});

test('a pasted ticket waits for Triage, and keeps every line break in the ticket view', async ({
  page,
}) => {
  await cloudOnly(page);
  await page.goto('/app');
  const text = 'Kettle arrived broken\nHi,\n\nmy new kettle arrived cracked.\nOrder NW-20417.';
  await page.getByLabel('Ticket text').fill(text);
  // Pastes never triage on their own, so the agent can choose Local only first (UIR 8).
  await page.waitForTimeout(500);
  await expect(page.getByRole('region', { name: 'Triage' })).toHaveCount(0);
  expect(await storedTickets(page)).toEqual([]);

  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
  await expect(ticket.getByText(/^Pasted \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  const shown = ticket.locator('.ticket-text');
  expect(await shown.textContent()).toBe(text);
  expect(await shown.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe('pre-wrap');
  await expect(page.getByRole('region', { name: 'Triage' })).toBeVisible();

  // New ticket clears the Workspace and puts the caret back in the paste well (§15.2).
  await ticket.getByRole('button', { name: /^New ticket/ }).click();
  await expect(page.getByLabel('Ticket text')).toBeFocused();
});

test('one click on a sample starts it as a Sample ticket and triages it at once', async ({
  page,
}) => {
  await cloudOnly(page);
  await page.goto('/app');
  await page
    .getByRole('button', { name: 'Marlow Canvas Duffel arrived torn (order NWO-58210)' })
    .click();
  const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
  await expect(ticket.getByText('Sample', { exact: true })).toBeVisible();
  await expect(ticket.locator('.ticket-text')).toContainText('Marisol Vega');
  await expect(
    page.getByRole('region', { name: 'Triage' }).getByRole('button', { name: /^Confirm triage/ }),
  ).toBeVisible();
  const [row] = await storedTickets(page);
  expect(row?.source).toEqual({ kind: 'sample', id: 'every-field' });
});

test('/app?sample=<id> triages that sample, then drops sample from the URL', async ({ page }) => {
  await cloudOnly(page);
  await page.goto('/app?surface=panel&sample=charged-twice');
  const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
  await expect(ticket.locator('.ticket-text')).toContainText('charged twice');
  await expect(ticket.getByText('Sample', { exact: true })).toBeVisible();
  const url = new URL(page.url());
  expect(url.pathname).toBe('/app');
  expect([...url.searchParams.keys()]).toEqual(['surface']);
  // A reload never starts it again.
  await expect.poll(async () => (await storedTickets(page)).length).toBe(1);
  await page.reload();
  await expect(ticket.locator('.ticket-text')).toContainText('charged twice');
  expect(await storedTickets(page)).toHaveLength(1);
});

test('/app?sample= with an unknown id creates no ticket and says so over the empty Workspace', async ({
  page,
}) => {
  await cloudOnly(page);
  await page.goto('/app?sample=nope');
  await expect(
    page.getByText('That sample ticket isn’t available. Pick one below.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Still waiting on my tent' })).toBeVisible();
  expect(await storedTickets(page)).toEqual([]);
  expect(new URL(page.url()).search).toBe('');
  await page.getByRole('button', { name: 'Dismiss notice' }).click();
  await expect(page.getByText('That sample ticket isn’t available.', { exact: false })).toHaveCount(
    0,
  );

  // With a ticket current, the notice still shows over the samples; the ticket stays stored.
  await triage(page, TICKET);
  await expect(page.getByRole('region', { name: 'Ticket', exact: true })).toBeVisible();
  await expect.poll(async () => (await storedTickets(page)).length).toBe(1);
  await page.goto('/app?sample=nope');
  await expect(
    page.getByText('That sample ticket isn’t available. Pick one below.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ticket', exact: true })).toHaveCount(0);
  expect(await storedTickets(page)).toHaveLength(1);
});

// Pastes one ticket after another, pressing New ticket between them, as the agent does.
async function pasteEach(page: Page, subjects: readonly string[]) {
  for (const subject of subjects) {
    const well = page.getByLabel('Ticket text');
    const next = page.getByRole('button', { name: /^New ticket/ });
    await expect(well.or(next)).toBeVisible();
    if (!(await well.isVisible())) await next.click();
    await well.fill(`${subject}\nHi, my kettle arrived cracked.`);
    await page.getByRole('button', { name: /^Triage ticket/ }).click();
    await expect(
      page.getByRole('region', { name: 'Triage' }).getByRole('button', { name: /^Confirm triage/ }),
    ).toBeVisible();
  }
}

test('Recent lists the earlier tickets newest first, and opening one makes it current', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await cloudOnly(page);
  await page.goto('/app');
  const recent = page.getByRole('region', { name: /^Recent/ });
  await expect(
    recent.getByText('No earlier tickets. Tickets you triage stay here, the last 10.', {
      exact: true,
    }),
  ).toBeVisible();

  await pasteEach(page, ['First kettle', 'Second kettle', 'Third kettle']);
  const rows = recent.getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Second kettle');
  await expect(rows.nth(1)).toContainText('First kettle');
  // Drawn with dots, read aloud as one sentence.
  await expect(rows.nth(0)).toContainText(/^Damaged item · Medium · Not reviewed/);
  await expect(rows.nth(0).getByRole('button')).toHaveAccessibleName(
    /^Damaged item, Medium, Not reviewed\. Second kettle, \d{1,2}:\d{2} [AP]M$/,
  );

  await rows.nth(1).getByRole('button').click();
  const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
  await expect(ticket.locator('.ticket-text')).toContainText('First kettle');
  await expect(rows.nth(0)).toContainText('Third kettle');
  await expect(rows.nth(1)).toContainText('Second kettle');
  await expect(rows).toHaveCount(2);

  // The opened ticket is this surface's current one: it is still there after a reload.
  await page.reload();
  await expect(ticket.locator('.ticket-text')).toContainText('First kettle');
  await expect(rows.nth(0)).toContainText('Third kettle');
});

test.describe('in the panel layout', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('Recent is one collapsed strip that opens to its rows', async ({ page }) => {
    await cloudOnly(page);
    await page.goto('/app');
    await pasteEach(page, ['First kettle', 'Second kettle']);
    const toggle = page.getByRole('button', { name: 'Recent (1)' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const recent = page.getByRole('region', { name: /^Recent/ });
    await expect(recent.getByRole('listitem')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(recent.getByRole('listitem')).toHaveCount(1);
    await recent.getByRole('button', { name: /First kettle/ }).click();
    await expect(
      page.getByRole('region', { name: 'Ticket', exact: true }).locator('.ticket-text'),
    ).toContainText('First kettle');
    await expect(page.getByRole('button', { name: 'Recent (1)' })).toBeVisible();
  });

  test('a long ticket clamps to four lines behind Show full ticket, with Show less', async ({
    page,
  }) => {
    await cloudOnly(page);
    await page.goto('/app');
    const text = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join('\n');
    await page.getByLabel('Ticket text').fill(text);
    await page.getByRole('button', { name: /^Triage ticket/ }).click();
    const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
    const more = ticket.getByRole('button', { name: 'Show full ticket (10 lines)' });
    await expect(more).toBeVisible();
    const shown = ticket.locator('.ticket-text');
    const lineHeight = await shown.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).lineHeight),
    );
    expect(Math.round((await shown.evaluate((element) => element.clientHeight)) / lineHeight)).toBe(
      4,
    );
    await more.click();
    await expect(ticket.getByRole('button', { name: 'Show less' })).toBeVisible();
    expect(Math.round((await shown.evaluate((element) => element.clientHeight)) / lineHeight)).toBe(
      10,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
  });
});

test('a wide tab shows a long ticket in full, with no clamp', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await cloudOnly(page);
  await page.goto('/app');
  await page
    .getByLabel('Ticket text')
    .fill(Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join('\n'));
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
  await expect(ticket.locator('.ticket-text')).toContainText('Line 10');
  await expect(ticket.getByRole('button', { name: /^Show full ticket/ })).toHaveCount(0);
});

test('the paste well counts from 15,000 characters and refuses more than 20,000', async ({
  page,
}) => {
  await cloudOnly(page);
  await page.goto('/app');
  const well = page.getByLabel('Ticket text');
  const triage = page.getByRole('button', { name: /^Triage ticket/ });
  await well.fill(`Long ticket\n${'a'.repeat(14_000)}`);
  await expect(page.getByText(/of 20,000 characters$/)).toHaveCount(0);
  await well.fill(`Long ticket\n${'a'.repeat(19_988)}`);
  await expect(page.getByText('20,000 of 20,000 characters', { exact: true })).toBeVisible();
  await expect(triage).not.toHaveAttribute('aria-disabled', 'true');
  await well.fill(`Long ticket\n${'a'.repeat(19_989)}`);
  await expect(page.getByText('20,001 of 20,000 characters', { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      'Too long: Ratchet takes up to 20,000 characters. Trim the quoted history and try again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(triage).toHaveAttribute('aria-disabled', 'true');
  // The button stays focusable so its reason is reachable; activating it does nothing.
  await triage.click({ force: true });
  await expect(page.getByRole('region', { name: 'Ticket', exact: true })).toHaveCount(0);
});
