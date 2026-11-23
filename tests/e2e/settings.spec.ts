import type { Page } from '@playwright/test';
import { bankSize, expect, script, test } from './fixtures.ts';

// Settings' example bank and trust controls (UI-SPEC §13 S2 to S5, W18; BANK-03, TRUST-03, APP-02)
// in the test build, driven by the labeled scripted adapter. Each test starts in a fresh profile:
// it fills the example bank by confirming scripted tickets, as an agent would.
const DAMAGED = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const TICKETS = [
  'Kettle arrived cracked\nHi, the kettle I got arrived cracked along the base.',
  'Cracked kettle on arrival\nThe kettle arrived cracked and it leaks water.',
  'Kettle cracked in the box\nMy new kettle arrived with a crack down the side.',
  'Kettle arrived broken\nThe kettle arrived cracked and the lid is broken.',
];
const NEXT = 'Kettle arrived damaged\nMy kettle arrived cracked, please help.';

// Nano and the cloud agree, and the cloud answers after Nano has practiced, so a ticket confirmed
// with three examples in the bank teaches trust.
async function agreeing(page: Page): Promise<void> {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: DAMAGED },
      { task: 'triage', tier: 'cloud', text: DAMAGED, firstDelayMs: 150 },
    ],
  });
}

async function triage(page: Page, text: string): Promise<void> {
  // The paste well gives way to the ticket view; New ticket brings it back (UI-SPEC W4, W5).
  const well = page.getByLabel('Ticket text');
  const next = page.getByRole('button', { name: /^New ticket/ });
  await expect(well.or(next)).toBeVisible();
  if (!(await well.isVisible())) await next.click();
  await well.fill(text);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect(
    card(page).getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
}

function card(page: Page) {
  return page.getByRole('region', { name: 'Triage' });
}

// Confirms each ticket in turn; `start` is the bank's size before the first (a fresh profile's is
// 0, and the bank can be read only once the app has opened its database).
async function confirmAll(page: Page, texts: readonly string[], start = 0): Promise<void> {
  for (const [index, text] of texts.entries()) {
    await triage(page, text);
    await card(page).getByRole('button', { name: 'Confirm triage' }).click();
    await expect.poll(() => bankSize(page)).toBe(start + index + 1);
  }
}

// How many trust records the app's IndexedDB holds; call it only after the app has opened it.
function trustRecords(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('trust').objectStore('trust').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => {
            db.close();
            reject(count.error);
          };
        };
      }),
  );
}

test('clearing the example bank: one dialog, nothing left behind, and trust restarts at n=0', async ({
  page,
}) => {
  await agreeing(page);
  await page.goto('/app');
  await confirmAll(page, TICKETS);
  // The fourth ticket had three examples to agree with: Nano's practice counted.
  await expect(
    card(page).getByText('This ticket: Nano matched your final answer.', { exact: true }),
  ).toBeVisible();
  expect(await trustRecords(page)).toBeGreaterThan(0);

  await page.goto('/app/settings');
  const bank = page.getByRole('region', { name: 'Example bank' });
  await expect(
    bank.getByText('4 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  const trigger = bank.getByRole('button', { name: 'Clear the example bank' });
  const dialog = page.getByRole('dialog', { name: 'Clear the example bank?' });

  // Esc keeps the example bank, and focus goes back to the trigger.
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(
      'This deletes all 4 examples in this browser and resets trust for triage, urgency and drafts to n=0. Tickets go to the cloud until Nano re-proves itself. Other Ratchet tabs and panels on this device update too. This can’t be undone.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Keep the example bank' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(await bankSize(page)).toBe(4);

  await trigger.click();
  await dialog.getByRole('button', { name: 'Clear the example bank' }).click();
  await expect(dialog).toBeHidden();
  await expect(
    bank.getByText('Example bank cleared. Trust restarts at n=0.', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.visually-hidden[role="status"]')).toHaveText(
    'Example bank cleared. Trust restarts at n=0.',
  );
  await expect(
    bank.getByText('0 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  await expect(
    bank.getByText(
      'The example bank is empty. Tickets join it when you confirm, correct or copy them. Nano needs 3 before it can answer on its own.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-disabled', 'true');
  await expect(bank.getByText('The example bank is already empty.', { exact: true })).toBeVisible();
  expect(await bankSize(page)).toBe(0);
  expect(await trustRecords(page)).toBe(0);

  // The Workspace says why trust restarted, and the next answer's meter starts again at n=0.
  await page.goto('/app');
  const notice = page.locator('[data-notice^="notice:"]');
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText(
    'You cleared the example bank, so Ratchet is re-proving Nano on this device (n=0).',
  );
  await expect(notice).toContainText('Until trust is back, the cloud answers and Nano practices.');
  await expect(
    notice.getByRole('button', { name: 'What does re-proving trust mean?' }),
  ).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Dismiss notice' })).toBeVisible();
  await triage(page, NEXT);
  const meter = card(page).getByRole('region', { name: 'Nano practiced on this device' });
  await expect(
    meter.getByText(
      'Practice restarted after the example bank was cleared (n=0). 21 matches in a row let Nano answer on its own.',
      { exact: true },
    ),
  ).toBeVisible();
});
