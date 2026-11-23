import type { Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// Local only before the first call (UI-SPEC §9.10, W14; WORK-07, D-23), in the test build with the
// labeled scripted adapter: the persisted switch is copied into each new ticket when it is created,
// so its very first event already says Local only and nothing follows that could send its text.
// Every check reads the app's own IndexedDB, not the receipt's words. Plan 03-13 adds Local only
// turned on mid-ticket.
const KETTLE = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const TICKET = 'Kettle arrived broken\nHi, my new kettle arrived cracked. Order NW-20417.';
const HAMMOCK = JSON.stringify({
  category: 'product_question',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: 'Wren Packable Hammock',
  customer_name: '',
  amount: '',
});
const ON_HELPER = 'On: new tickets stay on this device. No cloud answers, checks or drafts.';

type StoredTicket = {
  id: string;
  sends: unknown[];
  events: { type: string; localOnly?: boolean }[];
};

// One store of the app's IndexedDB, read whole; call it only after the app has opened the
// database, so this never creates an empty one.
function readStore<T>(page: Page, store: 'tickets' | 'jobs' | 'meta'): Promise<T[]> {
  return page.evaluate(
    (name) =>
      new Promise<T[]>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction(name).objectStore(name).getAll();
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
    store,
  );
}

async function storedPref(page: Page): Promise<unknown> {
  const rows = await readStore<{ key: string; value: unknown }>(page, 'meta');
  return rows.find((row) => row.key === 'pref:localOnly')?.value;
}

function localOnlySwitch(page: Page) {
  return page.getByRole('switch', { name: 'Local only' });
}

test('with Local only on, a pasted ticket says so from its first event, and nothing can send it', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    // No cloud call is scripted: one would be a script miss, a bug, never an answer.
    calls: [{ task: 'triage', tier: 'device', text: KETTLE, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  const toggle = localOnlySwitch(page);
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription('Off: tickets can use the cloud.');
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(ON_HELPER);
  await expect.poll(() => storedPref(page)).toBe(true);

  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect(
    page.getByRole('region', { name: 'Ticket' }).getByText('Local only', { exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      (await readStore<StoredTicket>(page, 'tickets'))[0]?.events.map((event) => event.type),
    )
    .toContain('answer');
  // Whatever could follow the answer (a check, a send) has had its moment.
  await page.waitForTimeout(500);

  const [ticket] = await readStore<StoredTicket>(page, 'tickets');
  expect(ticket?.events[0]).toMatchObject({ type: 'received', localOnly: true });
  expect(ticket?.sends).toEqual([]);
  expect(ticket?.events.map((event) => event.type)).not.toContain('cloud.send');
  const jobs = await readStore<{ ticketId: string }>(page, 'jobs');
  expect(jobs.filter((job) => job.ticketId === ticket?.id)).toEqual([]);
});

test('with no current ticket, turning it on changes only the preference, and the next sample is Local only (edge WORK-07 empty)', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [{ task: 'triage', tier: 'device', text: HAMMOCK }],
  });
  await page.goto('/app');
  await localOnlySwitch(page).click();
  await expect.poll(() => storedPref(page)).toBe(true);
  expect(await readStore(page, 'tickets')).toEqual([]);

  await page
    .getByRole('button', { name: /Is the Wren Packable Hammock machine washable\?/ })
    .click();
  await expect
    .poll(async () => (await readStore<StoredTicket>(page, 'tickets'))[0]?.events[0])
    .toMatchObject({ type: 'received', localOnly: true });
  await expect(
    page.getByRole('region', { name: 'Ticket' }).getByText('Local only', { exact: true }),
  ).toBeVisible();
});

test('the switch stays on after a reload', async ({ page }) => {
  await script(page, { availability: 'available', calls: [] });
  await page.goto('/app');
  await localOnlySwitch(page).click();
  await expect.poll(() => storedPref(page)).toBe(true);
  await page.reload();
  await expect(localOnlySwitch(page)).toBeChecked();
  await expect(localOnlySwitch(page)).toHaveAccessibleDescription(ON_HELPER);
});

for (const [availability, reason] of [
  ['unavailable', 'Local only needs on-device AI, which this browser can’t run.'],
  ['downloadable', 'Local only needs on-device AI. Set it up in Settings.'],
  ['downloading', 'Local only needs on-device AI, which is still downloading.'],
] as const) {
  test(`with on-device AI ${availability}, the switch is disabled and says why`, async ({
    page,
  }) => {
    await script(page, { availability, calls: [] });
    await page.goto('/app');
    const toggle = localOnlySwitch(page);
    await expect(toggle).toHaveAttribute('aria-disabled', 'true');
    await expect(toggle).toHaveAccessibleDescription(reason);
    // It stays focusable so its reason can be read, but nothing turns it on: a click on the switch
    // or its label (forced, because Playwright waits for aria-disabled to clear, and checks a
    // label through its control), or Space.
    await toggle.click({ force: true });
    await page.getByText('Local only', { exact: true }).click({ force: true });
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).not.toBeChecked();
    expect(await storedPref(page)).toBeUndefined();
  });
}
