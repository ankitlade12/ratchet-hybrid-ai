import { bankSize, draftDone, expect, script, test } from './fixtures.ts';

// The Workspace in the test build, driven by the labeled scripted adapter (D-30): no Firebase, no
// model, every answer deterministic. The cloud streams its answer category first.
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
const BAND = 'Test build: answers come from a scripted adapter, not Gemini.';

test('a scripted cloud answer streams a provisional category, is labeled scripted, and Confirm adds a bank row', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: ANSWER },
      // Four pieces 300 ms apart; the first completes the category.
      { task: 'triage', tier: 'cloud', text: ANSWER, chunks: 4, delayMs: 300 },
    ],
  });
  await page.goto('/app');
  await expect(page.getByText(BAND, { exact: true })).toBeVisible();
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  // The category chip reads as provisional, with its caption, until the answer makes it final.
  const card = page.getByRole('region', { name: 'Triage' });
  const provisional = card.getByText('Category: Damaged item, provisional', { exact: true });
  await expect(provisional).toBeVisible();
  await expect(card.getByText('provisional', { exact: true }).first()).toBeVisible();
  await expect(card.getByText('Category: Damaged item', { exact: true })).toBeVisible();
  await expect(provisional).toBeHidden();
  await expect(card.getByText('provisional', { exact: true })).toHaveCount(0);
  await expect(
    card.getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  // The cloud's draft follows the answer, so the sends name it too (plan 03-12).
  await draftDone(page);
  await expect(
    card.getByText('Text sent to the cloud for triage and the draft', { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText('Why the cloud: the example bank is still filling', { exact: true }),
  ).toBeVisible();

  await card.getByRole('button', { name: 'Confirm triage' }).click();
  await expect(card.getByText(/^Confirmed \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  await expect.poll(() => bankSize(page)).toBe(1);
});

test('a browser without Nano gets the cloud answer and says why', async ({ page }) => {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 100 }],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Triage' });
  await expect(
    card.getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText('Why the cloud: Nano isn’t available in this browser', { exact: true }),
  ).toBeVisible();
  await card.getByRole('button', { name: 'Confirm triage' }).click();
  await expect.poll(() => bankSize(page)).toBe(1);
});

test.describe('a Workspace chunk that fails to load', () => {
  // The service worker would answer a reload from its precache, which page.route cannot see.
  test.use({ serviceWorkers: 'block' });

  test('shows the E12 text and Reload Ratchet in place of the skeleton', async ({ page }) => {
    let aborted = 0;
    await page.route(/\/assets\/workspace-[^/]*\.js(\?.*)?$/, (route) => {
      aborted += 1;
      return route.abort();
    });
    await page.goto('/app');
    await expect(
      page.getByText(
        'Ratchet couldn’t load this page. Your tickets are safe on this device. Reload Ratchet to try again.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload Ratchet' })).toBeVisible();
    await expect(page.getByText('Checking on-device AI…')).toBeHidden();
    await expect(page.getByLabel('Ticket text')).toHaveCount(0);
    expect(aborted).toBeGreaterThan(0);
  });
});
