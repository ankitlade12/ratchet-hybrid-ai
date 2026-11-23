import type { BrowserContext, Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// Offline is normal, not broken (WORK-08, ROUTE-08, D-14, D-15): the test build loads /app from its
// service worker with the network off, Nano triages on the device, the urgency check waits in the
// IndexedDB queue, and the moment the page is back online it drains the queue. Connectivity is
// Playwright's own offline emulation (never the Mac's Wi-Fi), and the answers come from the
// labeled scripted adapter (D-30).
const STOVE = JSON.stringify({
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-30417',
  product: 'Alder Camp Stove',
  customer_name: 'Grace Whitfield',
  amount: '$89.00',
});

// The cloud's double-check on reconnect: the same ticket, with the amount read differently.
const STOVE_CLOUD = JSON.stringify({ ...JSON.parse(STOVE), amount: '$178.00' });

// The app shell and every chunk are precached once the service worker is active.
async function installOffline(page: Page, context: BrowserContext): Promise<void> {
  await page.goto('/app');
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.reload();
  // Served by the worker: the network is off.
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
}

test('an urgency check queued offline runs on reconnect and raises the urgency', async ({
  page,
  context,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: STOVE, chunks: 3, delayMs: 50 },
      // Slow enough to see the check pending once it starts.
      { task: 'urgency_check', tier: 'cloud', text: '{"urgency":"high"}', firstDelayMs: 1_500 },
      // Nano's answer offline is unverified, so it gets a cloud double-check too (D-43).
      { task: 'triage', tier: 'cloud', text: STOVE_CLOUD, firstDelayMs: 2_000 },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();

  const card = page.getByRole('region', { name: 'Triage' });
  await expect(
    card.getByText('Scripted: answered by Nano on this device', { exact: true }),
  ).toBeVisible();
  const unverified = card.getByRole('button', {
    name: 'Urgency: High, unverified. Change urgency',
  });
  await expect(unverified).toBeVisible();
  await expect(unverified).toContainText('High, unverified');
  await expect(card.getByText('says “charged twice” · check waits for connection')).toBeVisible();
  // Receipt R7a: the check is queued, not skipped.
  await expect(
    card.getByText(
      'Text stayed on this device; it will be checked in the cloud when you reconnect',
      { exact: true },
    ),
  ).toBeVisible();

  await context.setOffline(false);
  const pending = card.getByRole('button', {
    name: 'Urgency: High, check pending. Change urgency',
  });
  await expect(pending).toBeVisible();
  await expect(pending).toContainText('High? (check pending)');
  const raised = card.getByRole('button', { name: 'Urgency: High. Change urgency' });
  await expect(raised).toBeVisible();
  await expect(raised).toHaveAccessibleDescription('raised after urgency check');
});

test('Changed after review lists the raise first, and Dismiss change stays dismissed after a reload', async ({
  page,
  context,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: STOVE, chunks: 3, delayMs: 50 },
      { task: 'urgency_check', tier: 'cloud', text: '{"urgency":"high"}', firstDelayMs: 300 },
      { task: 'triage', tier: 'cloud', text: STOVE_CLOUD, firstDelayMs: 600 },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();
  const card = page.getByRole('region', { name: 'Triage' });
  await expect(
    card.getByRole('button', { name: 'Urgency: High, unverified. Change urgency' }),
  ).toBeVisible();
  await context.setOffline(false);

  // The raise moves the chip up; the double-check difference changes no chip, only adds a note.
  await expect(card.getByRole('button', { name: 'Urgency: High. Change urgency' })).toBeVisible();
  await expect(
    card.getByText(
      'Cloud double-check differs: the cloud says Amount $178.00 (shown: $89.00). If the cloud is right, change the chip.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: 'Amount: $89.00. Edit amount' })).toBeVisible();

  const changed = page.getByRole('region', { name: /^Changed after review/ });
  const items = changed.locator('.changed-item');
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText(/^Urgency raised: Medium\s*to\s*High/);
  await expect(items.first()).toContainText('Billing charge · NWO-30417');
  await expect(items.first()).toContainText('Urgency check after “charged twice”');
  await expect(items.nth(1)).toContainText('Cloud double-check differs');
  await expect(items.nth(1)).toContainText(/Amount: \$89\.00\s*to\s*\$178\.00/);

  await items.first().getByRole('button', { name: 'Dismiss change' }).click();
  await expect(items).toHaveCount(1);
  await expect(changed.getByText(/^Urgency raised/)).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole('region', { name: /^Changed after review/ }).locator('.changed-item'),
  ).toHaveCount(1);
  await expect(page.getByText(/^Urgency raised/)).toHaveCount(0);
});

test('offline without usable Nano, a ticket waits for connection, and the cloud answers it on reconnect', async ({
  page,
  context,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: STOVE, chunks: 2, delayMs: 50 }],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();
  const card = page.getByRole('region', { name: 'Triage' });
  await expect(card.getByText('Waiting for connection', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Confirm triage/ })).toHaveCount(0);
  // §15.4's "The ticket is waiting", said once in the polite region (code review B WR-06).
  await expect(page.locator('.visually-hidden[role="status"]')).toHaveText(
    'Ticket saved. It waits for a connection.',
  );

  await context.setOffline(false);
  await expect(
    card.getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(card.getByText('Waiting for connection', { exact: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Confirm triage/ })).toBeVisible();
});
