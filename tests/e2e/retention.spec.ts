import type { BrowserContext, Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// Text retention (D-13, plan 03-10) in the test build with the labeled scripted adapter (D-30): a
// ticket's text leaves the device once it is reviewed, no surface shows it and no queued check
// still needs it, and never sooner. Its label, log and ledger stay, so Recent and the reopened
// ticket still say what it was and that its text is gone (UI-SPEC §18 partial, W5, W16).
const QUESTION = JSON.stringify({
  category: 'product_question',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
});
const STOVE = JSON.stringify({
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-30417',
  product: 'Alder Camp Stove',
  customer_name: 'Grace Whitfield',
  amount: '$89.00',
});

type StoredTicket = { id: string; text: string; purged: boolean; state: string };
type StoredJob = { id: string; ticketId: string };

// Every row of one store in the app's own IndexedDB; call it only after the app has opened it.
function stored<T>(page: Page, name: 'tickets' | 'jobs'): Promise<T[]> {
  return page.evaluate(
    (storeName) =>
      new Promise<T[]>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction(storeName).objectStore(storeName).getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result as T[]);
          };
          all.onerror = () => {
            db.close();
            reject(all.error);
          };
        };
      }),
    name,
  );
}

async function onlyTicket(page: Page): Promise<StoredTicket> {
  const rows = await stored<StoredTicket>(page, 'tickets');
  expect(rows).toHaveLength(1);
  return rows[0] as StoredTicket;
}

// The app shell and every chunk are precached once the service worker is active.
async function installOffline(page: Page, context: BrowserContext): Promise<void> {
  await page.goto('/app');
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
}

test('a reviewed ticket keeps its text while it is shown, and loses it once the agent moves on', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: QUESTION, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  await page
    .getByRole('button', { name: /^Is the Wren Packable Hammock machine washable/ })
    .click();
  const card = page.getByRole('region', { name: 'Triage' });
  await card.getByRole('button', { name: /^Confirm triage/ }).click();
  await expect(card.getByText(/^Confirmed \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  // Reviewed but still on screen: its text stays (WORK-11).
  await expect.poll(async () => (await onlyTicket(page)).state).toBe('finalized');
  expect(await onlyTicket(page)).toMatchObject({ purged: false });
  expect((await onlyTicket(page)).text).toContain('Wren Packable Hammock');

  await page.getByRole('button', { name: /^New ticket/ }).click();
  await expect.poll(async () => (await onlyTicket(page)).purged).toBe(true);
  expect((await onlyTicket(page)).text).toBe('');

  const recent = page.getByRole('region', { name: /^Recent/ });
  const row = recent.getByRole('listitem').first();
  await expect(row).toContainText(/^Product question · Low · Confirmed/);
  await expect(row).toContainText('Text removed after review');
  await row.getByRole('button').click();
  const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
  await expect(
    ticket.getByText('Ticket text was removed from this device after review.', { exact: true }),
  ).toBeVisible();
  // The review itself is still there.
  await expect(card.getByText(/^Confirmed \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
});

test('a ticket reviewed offline keeps its text while its checks wait, and loses it once they are gone on reconnect', async ({
  page,
  context,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: STOVE, chunks: 3, delayMs: 50 },
      { task: 'urgency_check', tier: 'cloud', text: '{"urgency":"high"}', firstDelayMs: 300 },
      { task: 'triage', tier: 'cloud', text: STOVE, firstDelayMs: 300 },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();
  const card = page.getByRole('region', { name: 'Triage' });
  await expect(
    card.getByRole('button', { name: 'Urgency: High, unverified. Change urgency' }),
  ).toBeVisible();
  // Confirm asks for the urgency first (D-19): the agent keeps High.
  await card.getByRole('button', { name: /^Confirm triage/ }).click();
  await expect(page.getByRole('listbox', { name: 'Change urgency' })).toBeFocused();
  await page.keyboard.press('3');
  await expect(card.getByText(/^Confirmed \d{1,2}:\d{2} [AP]M$/)).toBeVisible();

  // The agent moves on while the urgency check and the double-check wait for connection.
  await page.getByRole('button', { name: /^New ticket/ }).click();
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  const id = (await onlyTicket(page)).id;
  await expect
    .poll(async () => (await stored<StoredJob>(page, 'jobs')).map((job) => job.ticketId))
    .toContain(id);
  expect(await onlyTicket(page)).toMatchObject({ state: 'finalized', purged: false });
  expect((await onlyTicket(page)).text).not.toBe('');

  // Back online, the queue drops the reviewed ticket's checks, and its text goes with them.
  await context.setOffline(false);
  await expect.poll(async () => (await onlyTicket(page)).purged, { timeout: 15_000 }).toBe(true);
  expect((await onlyTicket(page)).text).toBe('');
  expect(await stored<StoredJob>(page, 'jobs')).toEqual([]);
});
