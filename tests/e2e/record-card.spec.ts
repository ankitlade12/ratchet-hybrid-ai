import type { Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// The record card in the test build, driven by the labeled scripted adapter (D-30): no Firebase and
// no model, so every answer is deterministic. Each test starts in a fresh browser profile.
type Answer = {
  category: string;
  urgency: string;
  sentiment: string;
  order_id: string;
  product: string;
  customer_name: string;
  amount: string;
};

const SHIPPING: Answer = {
  category: 'shipping_delay',
  urgency: 'medium',
  sentiment: 'neutral',
  order_id: 'NW-20417',
  product: 'Trail boots',
  customer_name: 'Ada Park',
  amount: '$64.50',
};
const TICKET =
  'Boots still not here\nHi, my Trail boots (order NW-20417, $64.50) have not arrived yet. Ada Park';

// A cloud answer for a browser without Nano: two pieces, the first completing the category.
async function scriptCloud(page: Page, answer: Answer) {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: JSON.stringify(answer), chunks: 2, delayMs: 50 },
    ],
  });
}

async function triage(page: Page, text: string) {
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(text);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  return page.getByRole('region', { name: 'Triage' });
}

// The example bank as stored in the app's IndexedDB: every entry's ticket, label and source.
function bankEntries(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ ticketId: string; source: string; output: Answer }[]>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('examples').objectStore('examples').getAll();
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

test('C then a digit corrects the category, and the example bank holds the agent’s label', async ({
  page,
}) => {
  await scriptCloud(page, SHIPPING);
  const card = await triage(page, TICKET);
  const chip = card.getByRole('button', { name: 'Category: Shipping delay. Change category' });
  await expect(chip).toBeVisible();
  // Triage moved focus to the card, so the key lands in the ticket region.
  await expect(card).toBeFocused();

  await page.keyboard.press('c');
  const picker = page.getByRole('listbox', { name: 'Change category' });
  await expect(picker).toBeFocused();
  await expect(picker.getByRole('option', { name: /^Shipping delay/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('3');

  await expect(picker).toHaveCount(0);
  const corrected = card.getByRole('button', {
    name: 'Category: Damaged item, edited. Change category',
  });
  await expect(corrected).toBeFocused();
  await expect(card.getByText(/^Corrected \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  await expect
    .poll(() => bankEntries(page))
    .toEqual([
      expect.objectContaining({
        source: 'agent',
        output: expect.objectContaining({ category: 'damaged_item' }),
      }),
    ]);
});
