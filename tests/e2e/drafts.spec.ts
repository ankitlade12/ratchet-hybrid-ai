import type { BrowserContext, Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// The draft reply (WORK-04; D-09, D-11, D-19; UI-SPEC W11, W12) in the test build: the draft starts
// after the triage answer, streams from the tier that answered into the draft card, and Copy puts it
// on the clipboard. Answers and drafts come from the labeled scripted adapter (D-30); connectivity
// is Playwright's own offline emulation.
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
const CLOUD_DRAFT = [
  'Hi [customer name],',
  '',
  'I’m sorry your kettle arrived cracked. We’re checking order NW-20417 now.',
  '',
  'Best regards,',
  '[your name]',
].join('\n');
const DEVICE_DRAFT = [
  'Hello [customer name],',
  '',
  'Thanks for letting us know about the two charges. Could you share the order number?',
  '',
  '[your name]',
].join('\n');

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

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('a cloud-answered ticket’s draft streams from the cloud, then Copy puts it on the clipboard', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      // Six pieces 300 ms apart, slow enough to see the draft stream.
      { task: 'draft', tier: 'cloud', text: CLOUD_DRAFT, chunks: 6, delayMs: 300 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(
    card.getByText('Scripted: Gemini is drafting in the cloud…', { exact: true }),
  ).toBeVisible();
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await expect(editor).toHaveAttribute('aria-busy', 'true');
  await expect(editor).toHaveAttribute('readonly', '');
  const copy = card.getByRole('button', { name: /^Copy draft/ });
  await expect(copy).toHaveAttribute('aria-disabled', 'true');
  await expect(card.getByText('Wait for the draft to finish.', { exact: true })).toBeVisible();

  await expect(
    card.getByText('Scripted: drafted by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(editor).toHaveValue(CLOUD_DRAFT);
  await expect(editor).not.toHaveAttribute('aria-busy', 'true');
  await expect(editor).toBeEditable();
  await expect(copy).not.toHaveAttribute('aria-disabled', 'true');
  // The triage receipt names the draft among the sends (D-21).
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text sent to the cloud for triage and the draft', { exact: true }),
  ).toBeVisible();

  await copy.click();
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CLOUD_DRAFT);
  await expect(card.getByText(/^Copied \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  // After 2 s the button reads Copy draft again.
  await expect(card.getByRole('button', { name: /^Copy draft/ })).toBeVisible({ timeout: 4_000 });
});

test('offline, a device-answered ticket drafts on the device', async ({ page, context }) => {
  await script(page, {
    availability: 'available',
    calls: [
      {
        task: 'triage',
        tier: 'device',
        text: JSON.stringify({
          category: 'billing_charge',
          urgency: 'medium',
          sentiment: 'negative',
          order_id: '',
          product: 'Alder Camp Stove',
          customer_name: 'Grace Whitfield',
          amount: '$89.00',
        }),
        chunks: 3,
        delayMs: 50,
      },
      { task: 'draft', tier: 'device', text: DEVICE_DRAFT, chunks: 5, delayMs: 300 },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(
    card.getByText('Scripted: Nano is drafting on this device…', { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText('Scripted: drafted by Nano on this device', { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(DEVICE_DRAFT);
  // The device draft sent nothing: the triage receipt still says the text stayed here.
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text stayed on this device; it will be checked in the cloud when you reconnect', {
        exact: true,
      }),
  ).toBeVisible();
});

test('Regenerate always uses the cloud: the receipt says so and the sends count both drafts', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      { task: 'draft', tier: 'cloud', text: CLOUD_DRAFT, chunks: 3, delayMs: 200 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(
    card.getByText('Scripted: drafted by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  const regenerate = card.getByRole('button', { name: 'Regenerate in cloud' });
  await expect(regenerate).not.toHaveAttribute('aria-disabled', 'true');
  await regenerate.click();
  // While the new draft streams, Regenerate waits for it.
  await expect(regenerate).toHaveAttribute('aria-disabled', 'true');
  await expect(
    card.getByText('Scripted: regenerated by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(CLOUD_DRAFT);
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text sent to the cloud for triage and 2 drafts', { exact: true }),
  ).toBeVisible();
});

test('offline, a device draft that fails is unavailable on this device, with Retry and no cloud Regenerate', async ({
  page,
  context,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      {
        task: 'triage',
        tier: 'device',
        text: JSON.stringify({
          category: 'billing_charge',
          urgency: 'medium',
          sentiment: 'negative',
          order_id: '',
          product: 'Alder Camp Stove',
          customer_name: 'Grace Whitfield',
          amount: '$89.00',
        }),
        chunks: 3,
        delayMs: 50,
      },
      {
        task: 'draft',
        tier: 'device',
        text: '',
        firstDelayMs: 300,
        error: { tier: 'device', name: 'UnknownError', message: 'The on-device model failed' },
      },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  const notice = card.getByRole('status');
  await expect(notice).toContainText('Draft unavailable on this device');
  await expect(
    notice.getByText('You’re offline and Nano couldn’t draft this ticket.', { exact: true }),
  ).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Retry draft' })).toBeVisible();
  const regenerate = card.getByRole('button', { name: 'Regenerate in cloud' });
  await expect(regenerate).toHaveAttribute('aria-disabled', 'true');
  await expect(regenerate).toHaveAccessibleDescription('Regenerate needs a connection.');
  await expect(card.getByRole('button', { name: /^Copy draft/ })).toHaveCount(0);
  // Nothing went to the cloud for the draft.
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text stayed on this device; it will be checked in the cloud when you reconnect', {
        exact: true,
      }),
  ).toBeVisible();
});
