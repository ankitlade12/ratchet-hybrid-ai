import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { bankSize, expect, fakeNano, type NanoConfig, script, test } from './fixtures.ts';

// Export and import of the example bank (UI-SPEC §12; BANK-04, D-20 to D-23) in the test build,
// driven by the labeled scripted adapter. An agent fills the bank by confirming tickets, exports it
// from Settings (warned that it holds customer data), and imports the file into a fresh browser;
// nothing leaves the origin, and nothing is applied before the file is checked. Run on
// RATCHET_UI_PORT=4302.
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
];
const NO_NANO: NanoConfig = { availability: 'unavailable', chunks: [], delayMs: 0 };

function card(page: Page) {
  return page.getByRole('region', { name: 'Triage' });
}

async function triage(page: Page, text: string): Promise<void> {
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

// The agent's bank, filled the way an agent fills it: each ticket confirmed.
async function confirmedBank(page: Page, texts: readonly string[]): Promise<void> {
  await script(page, {
    availability: 'unavailable',
    calls: texts.map(() => ({ task: 'triage' as const, tier: 'cloud' as const, text: DAMAGED })),
  });
  await page.goto('/app');
  for (const [index, text] of texts.entries()) {
    await triage(page, text);
    await card(page).getByRole('button', { name: 'Confirm triage' }).click();
    await expect.poll(() => bankSize(page)).toBe(index + 1);
  }
}

// Another person's browser: its own context, with no example bank.
async function freshBrowser(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  await context.addInitScript(fakeNano, NO_NANO);
  const page = await context.newPage();
  await script(page, { availability: 'unavailable', calls: [] });
  return page;
}

function bank(page: Page) {
  return page.getByRole('region', { name: 'Example bank' });
}

// Every request that left the page's origin: blob: and data: URLs are the page's own.
function offOrigin(page: Page, origin: string): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== origin) seen.push(url.origin);
  });
  return seen;
}

test('exports the bank with its warning, then imports the file into a fresh browser', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const origin = new URL(baseURL ?? 'http://localhost:4302').origin;
  const sent = offOrigin(page, origin);
  await confirmedBank(page, TICKETS);
  await page.goto('/app/settings');
  await expect(
    bank(page).getByText('3 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();

  // The actions row, in order: export, import, clear.
  const buttons = bank(page).locator('.bank-actions').getByRole('button');
  await expect(buttons).toHaveText([
    'Export the example bank',
    'Import an example bank file',
    'Clear the example bank',
  ]);

  // The dialog says the file holds customers' ticket text, with the trust record off and its safe
  // button focused.
  await bank(page).getByRole('button', { name: 'Export the example bank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export the example bank' });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(
      'The file holds your customers’ ticket text: all 3 examples on this device, with their final answers. Keep it where you keep customer data, and delete it when you no longer need it.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    dialog.getByRole('checkbox', { name: 'Include the trust record' }),
  ).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Close without exporting' })).toBeFocused();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download the file' }).click(),
  ]);
  const name = download.suggestedFilename();
  expect(name).toMatch(/^ratchet-example-bank-\d{4}-\d{2}-\d{2}\.json$/);
  const saved = testInfo.outputPath(name);
  await download.saveAs(saved);
  const text = readFileSync(saved, 'utf8');
  const file = JSON.parse(text) as Record<string, unknown> & { examples: unknown[] };
  expect(file).toMatchObject({
    format: 'ratchet-example-bank',
    version: 1,
    containsCustomerData: true,
    source: 'export',
  });
  expect(file.examples).toHaveLength(3);
  expect('trust' in file).toBe(false);

  await expect(dialog).toBeHidden();
  await expect(
    bank(page).getByText(`Exported 3 examples to ${name}. The file holds customers’ ticket text.`, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator('.visually-hidden[role="status"]')).toHaveText(
    `Exported 3 examples to ${name}. The file holds customers’ ticket text.`,
  );

  // A fresh browser: the bank is empty, a second Settings tab of it is open, and the import is
  // checked before anything changes.
  const there = await freshBrowser(browser, baseURL);
  const thereSent = offOrigin(there, origin);
  await there.goto('/app/settings');
  await expect(
    bank(there).getByText('0 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  const sibling = await there.context().newPage();
  await script(sibling, { availability: 'unavailable', calls: [] });
  await sibling.goto('/app/settings');
  await expect(
    bank(sibling).getByText('0 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();

  await there
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
  const preview = there.getByRole('dialog', { name: 'Replace this device’s example bank?' });
  await expect(preview).toBeVisible();
  expect(await bankSize(there)).toBe(0);
  await expect(preview.getByText(/^3 examples, 0 of them excluded · exported /)).toBeVisible();
  await expect(preview.getByText('No trust record', { exact: true })).toBeVisible();
  await expect(preview.getByText('The example bank is empty.', { exact: true })).toBeVisible();
  await expect(
    preview.getByText('Trust restarts at n=0, and Nano re-proves itself on your tickets.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    preview.getByRole('button', { name: 'Keep this device’s example bank' }),
  ).toBeFocused();
  // An empty bank has nothing to lose: the confirm is not the destructive one.
  const replace = preview.getByRole('button', { name: 'Replace the example bank' });
  await expect(replace).not.toHaveClass(/button-destructive/);
  await replace.click();
  await expect(preview).toBeHidden();

  await expect(
    bank(there).getByText('Imported 3 examples. Trust restarts at n=0.', { exact: true }),
  ).toBeVisible();
  await expect(
    bank(there).getByText('3 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  expect(await bankSize(there)).toBe(3);
  await expect(there.locator('[data-notice^="notice:"]')).toContainText(
    'You imported an example bank, so Ratchet is re-proving Nano on this device (n=0).',
  );
  // The other tab of that browser follows, through the bank-cleared hint.
  await expect(
    bank(sibling).getByText('3 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();

  // Neither step sent anything off the app's own origin.
  expect(sent).toEqual([]);
  expect(thereSent).toEqual([]);
});
