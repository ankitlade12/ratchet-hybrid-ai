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
