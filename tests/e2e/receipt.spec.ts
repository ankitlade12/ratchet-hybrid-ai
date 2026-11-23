import { expect, script, test } from './fixtures.ts';

// The route receipt and the practice meter in the test build (UI-SPEC W7, W10), driven by the
// labeled scripted adapter. Each test starts in a fresh profile, so trust is empty, and stays on
// cloud answers: reaching a trusted route in a browser needs 21 straight matches, and the unit
// tests own the answer-label strings.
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

test('a cloud answer says who answered, where the text went, why the cloud, and how Nano practiced', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: ANSWER, chunks: 2, delayMs: 50 },
      { task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Triage' });
  await expect(
    card.getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(card.getByText('Text sent to the cloud for triage', { exact: true })).toBeVisible();
  await expect(card.locator('.receipt-trust')).toHaveText(/^Why the cloud: /);

  const meter = card.getByRole('region', { name: 'Nano practiced on this device' });
  await expect(
    meter.getByText(
      'No practice yet on this device (n=0). 21 matches in a row let Nano answer on its own.',
      { exact: true },
    ),
  ).toBeVisible();
  // The card-wide whisker in its reset state: the prior clipped at the left edge.
  await expect(meter.locator('svg.whisker-meter .whisker-clip')).toHaveCount(1);
});
