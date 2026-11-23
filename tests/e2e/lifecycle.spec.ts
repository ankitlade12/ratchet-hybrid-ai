import type { Page } from '@playwright/test';
import { bankSize, expect, script, test } from './fixtures.ts';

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
  await expect(card.getByText('Text sent to the cloud for triage', { exact: true })).toBeVisible();
  // The answer and the routing snapshot are on the device before the page goes away.
  await expect.poll(() => storedTypes(page)).toContain('answer');
  await expect.poll(async () => (await storedTickets(page))[0]?.routing ?? null).not.toBeNull();
  const before = await card.textContent();

  await page.reload();
  await expect(confirm).toBeVisible();
  await expect(card.getByText('Text sent to the cloud for triage', { exact: true })).toBeVisible();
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
