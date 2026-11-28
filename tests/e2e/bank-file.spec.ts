import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { buildSeedFile, serializeBankFile } from '../../packages/router/src/bank-file/index.ts';
import { versionKey } from '../../packages/router/src/core/version-key.ts';
import { POLICY } from '../../packages/router/src/policy.ts';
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

const LOCK = JSON.parse(
  readFileSync(new URL('../../packages/router/prompts.lock.json', import.meta.url), 'utf8'),
) as { groups: { triage: { hash: string }; urgency: { hash: string } } };

type Held = { examples: number; trust?: { triage: number; urgency: number } };

// Writes this browser's example bank straight into the app's IndexedDB: `examples` confirmed
// examples and, when asked, Nano's triage and urgency trust with every outcome agreeing, under the
// version keys the app derives (platform/version-keys.ts), as screens.spec.ts's seedTrust does. The
// app opens the database first; the next navigation reads what was written.
async function writeBank(page: Page, held: Held): Promise<void> {
  await script(page, { availability: 'unavailable', calls: [] });
  await page.goto('/app');
  await expect
    .poll(() =>
      page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === 'ratchet')),
    )
    .toBe(true);
  await page.evaluate(
    async ({ held, hashes, teacher }) => {
      type Brands = { userAgentData?: { brands?: { brand: string; version: string }[] } };
      const part = (value: string | undefined) => {
        const text = (value ?? '').trim().replaceAll('|', '-');
        return text === '' ? 'unknown' : text;
      };
      const brands = (navigator as Navigator & Brands).userAgentData?.brands ?? [];
      const entry =
        brands.find((item) => item.brand === 'Google Chrome') ??
        brands.find((item) => item.brand === 'Chromium') ??
        brands.find((item) => !item.brand.trim().startsWith('Not'));
      const major = part(entry?.version.split('.')[0]);
      const brand = entry === undefined ? 'unknown' : part(entry.brand);
      const key = (group: 'triage' | 'urgency') =>
        [group, part(teacher), hashes[group], major, brand, 'modelVersion-unreported'].join('|');
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('ratchet');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(['examples', 'trust'], 'readwrite');
      for (let index = 0; index < held.examples; index += 1) {
        tx.objectStore('examples').put({
          id: `held-${index}`,
          ticketId: `held-${index}`,
          task: 'triage',
          inputText: `Parcel ${index} arrived damaged\nHi, order ${index} came with a dented box and a cracked lid.`,
          output: {
            category: 'damaged_item',
            urgency: 'medium',
            sentiment: 'negative',
            order_id: '',
            product: 'kettle',
            customer_name: '',
            amount: '',
          },
          source: 'agent',
          createdAt: index,
          uses: 0,
          agreeCount: 0,
          disagreeCount: 0,
          excluded: false,
          version: key('triage'),
        });
      }
      for (const group of ['triage', 'urgency'] as const) {
        const n = held.trust?.[group] ?? 0;
        if (n === 0) continue;
        const ring = Array.from({ length: n }, (_, index) => ({
          ticketId: `held-outcome-${index}`,
          category: 'damaged_item',
          agree: true,
          at: index,
        }));
        tx.objectStore('trust').put({
          fieldGroup: group,
          versionKey: key(group),
          state: { ring, byCategory: {}, demoted: [], streak: {} },
        });
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    {
      held,
      hashes: { triage: LOCK.groups.triage.hash, urgency: LOCK.groups.urgency.hash },
      teacher: POLICY.cloud_model_id.default,
    },
  );
}

// Exports from Settings with the trust record on or off, and returns the file's name and text.
async function exportFile(
  page: Page,
  includeTrust: boolean,
  outputPath: (name: string) => string,
): Promise<{ name: string; text: string }> {
  await bank(page).getByRole('button', { name: 'Export the example bank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export the example bank' });
  await expect(dialog).toBeVisible();
  if (includeTrust)
    await dialog.getByRole('checkbox', { name: 'Include the trust record' }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download the file' }).click(),
  ]);
  const name = download.suggestedFilename();
  const saved = outputPath(name);
  await download.saveAs(saved);
  await expect(dialog).toBeHidden();
  return { name, text: readFileSync(saved, 'utf8') };
}

function pick(page: Page, name: string, text: string): Promise<void> {
  return page
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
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

test('refuses a file that is not JSON and a version 2 file, each with its reason, changing nothing', async ({
  page,
}) => {
  await writeBank(page, { examples: 3 });
  await page.goto('/app/settings');
  await expect(
    bank(page).getByText('3 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();

  await pick(page, 'notes.json', 'These are my notes, not an example bank.');
  const refusal = bank(page).locator('.notice[role="status"]');
  await expect(refusal).toContainText(
    'This file can’t be imported: it isn’t a Ratchet example bank file. Nothing changed.',
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await bankSize(page)).toBe(3);

  // "Choose another file" opens the picker again; a file from a newer Ratchet is refused too.
  const newer = JSON.stringify({
    format: 'ratchet-example-bank',
    version: 2,
    exportedAt: '2026-11-25T18:00:00.000Z',
    containsCustomerData: true,
    warning: 'This file holds customers’ ticket text.',
    source: 'export',
    examples: [],
  });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    refusal.getByRole('button', { name: 'Choose another file' }).click(),
  ]);
  await chooser.setFiles({
    name: 'newer.json',
    mimeType: 'application/json',
    buffer: Buffer.from(newer),
  });
  await expect(refusal).toContainText(
    'This file can’t be imported: it was made by a newer version of Ratchet. Nothing changed.',
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await bankSize(page)).toBe(3);
  await expect(
    bank(page).getByText('3 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
});

test('an export with the trust record, imported on the same browser, takes its trust from the file', async ({
  page,
}, testInfo) => {
  await writeBank(page, { examples: 3, trust: { triage: 13, urgency: 5 } });
  await page.goto('/app/settings');
  await expect(
    bank(page).getByText('3 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();

  const { name, text } = await exportFile(page, true, (n) => testInfo.outputPath(n));
  const file = JSON.parse(text) as { trust?: { group: string; state: { ring: unknown[] } }[] };
  expect(file.trust?.map((record) => [record.group, record.state.ring.length])).toEqual([
    ['triage', 13],
    ['urgency', 5],
  ]);
  await expect(
    bank(page).getByText(
      `Exported 3 examples to ${name}, with the trust record. The file holds customers’ ticket text.`,
      { exact: true },
    ),
  ).toBeVisible();

  await pick(page, name, text);
  const preview = page.getByRole('dialog', { name: 'Replace this device’s example bank?' });
  await expect(preview).toBeVisible();
  await expect(
    preview.getByText('Trust record for triage (n=13) and urgency (n=5)', { exact: true }),
  ).toBeVisible();
  await expect(
    preview.getByText(/^Trust comes from the file: triage .+ \(n=13\), urgency .+ \(n=5\)\.$/),
  ).toBeVisible();
  await expect(
    preview.getByText('3 examples here are deleted and replaced.', { exact: true }),
  ).toBeVisible();
  // This device holds examples and trust: replacing them is the destructive choice.
  const replace = preview.getByRole('button', { name: 'Replace the example bank' });
  await expect(replace).toHaveClass(/button-destructive/);
  await replace.click();
  await expect(preview).toBeHidden();

  await expect(
    bank(page).getByText('Imported 3 examples. Trust came from the file (triage n=13).', {
      exact: true,
    }),
  ).toBeVisible();
  expect(await bankSize(page)).toBe(3);
  // Trust came from the file, so nothing is re-proved.
  await expect(page.getByText(/You imported an example bank/)).toHaveCount(0);
});

test('a 2,000-example bank exports, and imports into a fresh browser with all 2,000', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  await writeBank(page, { examples: 2000 });
  await page.goto('/app/settings');
  await expect(
    bank(page).getByText('2,000 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();

  const { name, text } = await exportFile(page, false, (n) => testInfo.outputPath(n));
  expect((JSON.parse(text) as { examples: unknown[] }).examples).toHaveLength(2000);
  await expect(
    bank(page).getByText(
      `Exported 2,000 examples to ${name}. The file holds customers’ ticket text.`,
      {
        exact: true,
      },
    ),
  ).toBeVisible();

  const there = await freshBrowser(browser, baseURL);
  await there.goto('/app/settings');
  await expect(
    bank(there).getByText('0 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  await pick(there, name, text);
  const preview = there.getByRole('dialog', { name: 'Replace this device’s example bank?' });
  await expect(preview).toBeVisible({ timeout: 15_000 });
  await expect(preview.getByText(/^2,000 examples, 0 of them excluded · exported /)).toBeVisible();
  await preview.getByRole('button', { name: 'Replace the example bank' }).click();
  await expect(
    bank(there).getByText('Imported 2,000 examples. Trust restarts at n=0.', { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    bank(there).getByText('2,000 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  expect(await bankSize(there)).toBe(2000);
});

// Ratchet's sample inbox, as 05-04's builder will write it: recorded on Chrome 100 with this build's
// cloud model and instructions, so the import re-keys its trust to this browser (D-24).
function sampleInbox(): string {
  const teacherModelId = POLICY.cloud_model_id.default;
  const recorded = (group: 'triage' | 'urgency') =>
    versionKey(group, {
      teacherModelId,
      groupHash: LOCK.groups[group].hash,
      chromeMajor: '100',
      browserBrand: 'Google Chrome',
    });
  const ring = (n: number) =>
    Array.from({ length: n }, (_, index) => ({
      ticketId: `R${String(index + 1).padStart(3, '0')}`,
      category: 'damaged_item' as const,
      agree: true,
      at: index,
    }));
  const examples = ['R001', 'R002', 'R003'].map((ticketId, index) => ({
    id: ticketId,
    ticketId,
    task: 'triage' as const,
    inputText: `Kettle ${ticketId} arrived cracked\nHi, the kettle arrived cracked along the base.`,
    output: {
      category: 'damaged_item' as const,
      urgency: 'medium' as const,
      sentiment: 'negative' as const,
      order_id: '',
      product: 'kettle',
      customer_name: '',
      amount: '',
    },
    source: 'cloud' as const,
    createdAt: index,
    uses: 4,
    agreeCount: 4,
    disagreeCount: 0,
    excluded: false,
    version: recorded('triage'),
  }));
  const state = (n: number) => ({ ring: ring(n), byCategory: {}, demoted: [], streak: {} });
  return serializeBankFile(
    buildSeedFile(
      {
        examples,
        trust: [
          { group: 'triage', versionKey: recorded('triage'), state: state(13) },
          { group: 'urgency', versionKey: recorded('urgency'), state: state(5) },
        ],
      },
      {
        device: 'Apple M4 Mac',
        chrome: 'Google Chrome 100.0.0.0',
        nano: '2025.8.8.1141',
        nanoBase: 'v3Nano 2025.06.30.1229',
        recorded: { start: '2026-11-21T22:30:00.000Z', end: '2026-11-22T02:08:12.796Z' },
        recordedVersionKeys: { triage: recorded('triage'), urgency: recorded('urgency') },
      },
      '2026-11-22T02:08:12.796Z',
    ),
  );
}

// Settings shows trust rows only where on-device AI is available, so this case has the fake Nano.
test.describe('with on-device AI available', () => {
  test.use({ nano: { availability: 'available', chunks: [], delayMs: 0 } });

  test('a sample inbox imports re-keyed, and Settings labels its trust and its examples as seeded', async ({
    page,
  }) => {
    await script(page, { availability: 'available', calls: [] });
    await page.goto('/app/settings');
    await expect(
      bank(page).getByText('0 examples on this device · 0 excluded', { exact: true }),
    ).toBeVisible();

    await pick(page, 'ratchet-sample-inbox.json', sampleInbox());
    const preview = page.getByRole('dialog', { name: 'Replace this device’s example bank?' });
    await expect(preview).toBeVisible();
    await expect(
      preview.getByText(/^Trust comes from the file: triage .+ \(n=13\), urgency .+ \(n=5\)\.$/),
    ).toBeVisible();
    await preview.getByRole('button', { name: 'Replace the example bank' }).click();
    await expect(
      bank(page).getByText('Imported 3 examples. Trust came from the file (triage n=13).', {
        exact: true,
      }),
    ).toBeVisible();

    // S3: the sample inbox's line, and its rows tagged as its own, with this device's uses only.
    await expect(
      bank(page).getByText(
        /^Includes Ratchet’s sample inbox, loaded [A-Z][a-z]{2} \d{1,2}, \d{4}: 3 examples\.$/,
      ),
    ).toBeVisible();
    await expect(bank(page).locator('.bank-row .tag', { hasText: 'Sample inbox' })).toHaveCount(3);
    await expect(bank(page).getByText('not used yet', { exact: true })).toHaveCount(3);

    // S2: Triage and Urgency say seeded, Drafts don't, and the note says how many and until when.
    const trust = page.getByRole('region', { name: 'Trust on this device' });
    await expect(trust.locator('.trust-row-text').nth(0)).toHaveText(
      /^practicing: \d+% of 90% \(n=13\) · seeded/,
    );
    await expect(trust.locator('.trust-row-text').nth(1)).toHaveText(
      /^practicing: \d+% of 90% \(n=5\) · seeded/,
    );
    await expect(trust.locator('.trust-row-text').nth(2)).not.toContainText('seeded');
    await expect(
      trust.getByText(
        /^Seeded: 13 of 13 triage outcomes and 5 of 5 urgency outcomes come from Ratchet’s sample inbox, loaded .+\. Trust counts only its last 200 outcomes, so after 200 reviewed tickets that count toward trust, none of these remain\.$/,
      ),
    ).toBeVisible();

    // Clearing the bank clears the label with it.
    await bank(page).getByRole('button', { name: 'Clear the example bank' }).click();
    const clear = page.getByRole('dialog', { name: 'Clear the example bank?' });
    await clear.getByRole('button', { name: 'Clear the example bank' }).click();
    await expect(clear).toBeHidden();
    await expect(
      bank(page).getByText('Example bank cleared. Trust restarts at n=0.', { exact: true }),
    ).toBeVisible();
    await expect(bank(page).getByText(/^Includes Ratchet’s sample inbox/)).toHaveCount(0);
    await expect(trust.getByText(/^Seeded:/)).toHaveCount(0);
    await expect(trust.locator('.trust-row-text').nth(0)).not.toContainText('seeded');
  });
});
