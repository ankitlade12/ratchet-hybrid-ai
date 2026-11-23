import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { POLICY } from '../../packages/router/src/policy.ts';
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

// The entries the agent's own tickets added, without the seeded examples.
async function ticketEntries(page: Page) {
  return (await bankEntries(page)).filter((entry) => !entry.ticketId.startsWith('seed-'));
}

const LOCK = JSON.parse(
  readFileSync(new URL('../../packages/router/prompts.lock.json', import.meta.url), 'utf8'),
) as { groups: { triage: { hash: string } } };

// Makes Nano trusted on this device, so a ticket routes to it (gate 1): three example-bank entries
// of one category and 25 straight agreements under the triage version key the app derives
// (platform/version-keys.ts: the lock's triage hash, the teacher model and this browser). The app
// opens and creates the database first; the next navigation reads the seeded stores.
async function seedTrusted(page: Page, category: string, texts: readonly string[]) {
  await page.goto('/app');
  // Only the app opens the database, so once it is listed its own open (and upgrade) comes first.
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await indexedDB.databases()).some((entry) => entry.name === 'ratchet'),
      ),
    )
    .toBe(true);
  await page.evaluate(
    async ({ category, texts, triageHash, teacher }) => {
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
      const major = part(
        entry?.version.split('.')[0] ?? /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1],
      );
      const brand = entry === undefined ? 'unknown' : part(entry.brand);
      const key = [
        'triage',
        part(teacher),
        triageHash,
        major,
        brand,
        'modelVersion-unreported',
      ].join('|');
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const tx = db.transaction(['examples', 'trust'], 'readwrite');
      texts.forEach((inputText, index) => {
        tx.objectStore('examples').put({
          id: `seed-${index}`,
          ticketId: `seed-${index}`,
          task: 'triage',
          inputText,
          output: {
            category,
            urgency: 'medium',
            sentiment: 'negative',
            order_id: '',
            product: '',
            customer_name: '',
            amount: '',
          },
          source: 'agent',
          createdAt: index,
          uses: 0,
          agreeCount: 0,
          disagreeCount: 0,
          excluded: false,
          version: key,
        });
      });
      const ring = Array.from({ length: 25 }, (_, index) => ({
        ticketId: `seed-outcome-${index}`,
        category,
        agree: true,
        at: index,
      }));
      tx.objectStore('trust').put({
        fieldGroup: 'triage',
        versionKey: key,
        state: { ring, byCategory: {}, demoted: [], streak: {} },
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    {
      category,
      texts,
      triageHash: LOCK.groups.triage.hash,
      teacher: POLICY.cloud_model_id.default,
    },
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

const BILLING: Answer = {
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-31877',
  product: '',
  customer_name: '',
  amount: '$42.00',
};
const CUE_TICKET =
  'Refund one of two payments\nHi, my card was charged twice for order NW-31877 ($42.00). Please refund one charge.';
const BILLING_SEEDS = [
  'Charged twice for one order. My card shows two charges for the same order, please refund one.',
  'Double charge on my card. I was charged twice for one order and want one charge refunded.',
  'Billing error on my order. The card was charged twice, please refund the extra charge.',
];
// The queued checks run as soon as they are queued (plan 03-06's JobRunner). The cloud holds its
// urgency check, and any sampled double-check, past these tests, so the check stays pending.
const SLOW_CLOUD_CHECKS = [
  { task: 'urgency_check', tier: 'cloud', text: '{"urgency":"high"}', firstDelayMs: 60_000 },
  { task: 'triage', tier: 'cloud', text: JSON.stringify(BILLING), firstDelayMs: 60_000 },
] as const;

test('a cue ticket answered medium shows High? (check pending); Alt+Enter asks for the urgency with High preselected, and Enter confirms High', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: JSON.stringify(BILLING), chunks: 3, delayMs: 50 },
      ...SLOW_CLOUD_CHECKS,
    ],
  });
  await seedTrusted(page, 'billing_charge', BILLING_SEEDS);
  const card = await triage(page, CUE_TICKET);
  await expect(
    card.getByText('Scripted: answered by Nano on this device', { exact: true }),
  ).toBeVisible();
  const chip = card.getByRole('button', { name: 'Urgency: High, check pending. Change urgency' });
  await expect(chip).toBeVisible();
  await expect(chip).toContainText('High? (check pending)');
  await expect(chip).toHaveAccessibleDescription('urgency check in the cloud');
  // The printed "pending" mark: the critical field inside a 1px dashed outline in the caution mark,
  // never a side stripe (finish review W2).
  expect(
    await chip.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        styles: [style.borderTopStyle, style.borderLeftStyle, style.borderBottomStyle],
        width: style.borderLeftWidth,
        colour: style.borderLeftColor,
        before: getComputedStyle(element, '::before').content,
      };
    }),
  ).toEqual({
    styles: ['dashed', 'dashed', 'dashed'],
    width: '1px',
    colour: 'rgb(181, 120, 0)',
    before: 'none',
  });
  await expect(card.getByText('Confirm asks you to choose the urgency first.')).toBeVisible();

  await page.keyboard.press('Alt+Enter');
  const picker = page.getByRole('listbox', { name: 'Change urgency' });
  await expect(picker).toBeFocused();
  const active = await picker.getAttribute('aria-activedescendant');
  await expect(page.locator(`[id="${active}"]`)).toContainText(/^3High/);
  await page.keyboard.press('Enter');

  await expect(card.getByText(/^Confirmed \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  await expect(
    card.getByRole('button', { name: 'Urgency: High, edited. Change urgency' }),
  ).toHaveAccessibleDescription('set by you');
  await expect(card.getByRole('button', { name: /^Confirm triage/ })).toHaveCount(0);
  await expect
    .poll(() => ticketEntries(page))
    .toEqual([
      expect.objectContaining({
        source: 'device',
        output: expect.objectContaining({ category: 'billing_charge', urgency: 'high' }),
      }),
    ]);
});

test('Esc in the urgency picker that Confirm opened cancels the Confirm and records nothing', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: JSON.stringify(BILLING), chunks: 2, delayMs: 50 },
      ...SLOW_CLOUD_CHECKS,
    ],
  });
  await seedTrusted(page, 'billing_charge', BILLING_SEEDS);
  const card = await triage(page, CUE_TICKET);
  const confirm = card.getByRole('button', { name: /^Confirm triage/ });
  await expect(confirm).toBeVisible();
  await confirm.click();
  const picker = page.getByRole('listbox', { name: 'Change urgency' });
  await expect(picker).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(
    card.getByRole('button', { name: 'Urgency: High, check pending. Change urgency' }),
  ).toBeFocused();
  await expect(card.getByText('Not reviewed', { exact: true })).toBeVisible();
  expect(await ticketEntries(page)).toEqual([]);
});

test('U then 1 on a ticket answered High finalizes corrected with urgency Low, set by you', async ({
  page,
}) => {
  await scriptCloud(page, { ...SHIPPING, urgency: 'high' });
  const card = await triage(page, TICKET);
  await expect(card.getByRole('button', { name: 'Urgency: High. Change urgency' })).toBeVisible();
  await page.keyboard.press('u');
  await expect(page.getByRole('listbox', { name: 'Change urgency' })).toBeFocused();
  await page.keyboard.press('1');
  const low = card.getByRole('button', { name: 'Urgency: Low, edited. Change urgency' });
  await expect(low).toBeFocused();
  await expect(low).toHaveAccessibleDescription('set by you');
  await expect(card.getByText(/^Corrected \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  await expect
    .poll(() => bankEntries(page))
    .toEqual([
      expect.objectContaining({
        source: 'agent',
        output: expect.objectContaining({ urgency: 'low' }),
      }),
    ]);
});

test('F opens the Order ID editor; Esc keeps the value; a new ID and Enter finalizes corrected', async ({
  page,
}) => {
  await scriptCloud(page, SHIPPING);
  const card = await triage(page, TICKET);
  const field = card.getByRole('button', { name: 'Order ID: NW-20417. Edit order ID' });
  await expect(field).toBeVisible();

  await page.keyboard.press('f');
  const editor = card.getByRole('textbox', { name: 'Order ID' });
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('NW-20417');
  await expect(editor).toHaveAccessibleDescription('Enter to apply · Esc to cancel');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(card.getByText('Not reviewed', { exact: true })).toBeVisible();

  await page.keyboard.press('f');
  await editor.fill('  NW-20418 ');
  await page.keyboard.press('Enter');
  await expect(
    card.getByRole('button', { name: 'Order ID: NW-20418. Edit order ID' }),
  ).toBeFocused();
  await expect(card.getByText('edited', { exact: true })).toBeVisible();
  await expect(card.getByText(/^Corrected \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  await expect
    .poll(() => bankEntries(page))
    .toEqual([
      expect.objectContaining({
        source: 'agent',
        output: expect.objectContaining({ order_id: 'NW-20418', amount: '$64.50' }),
      }),
    ]);
});

test('an answer with all four fields empty shows four Not in ticket rows, each editable', async ({
  page,
}) => {
  await scriptCloud(page, {
    ...SHIPPING,
    order_id: '',
    product: '',
    customer_name: '',
    amount: '',
  });
  const card = await triage(page, 'Where is my order\nHi, it has been two weeks and nothing came.');
  await expect(card.getByText('Not in ticket', { exact: true })).toHaveCount(4);
  for (const [label, lower] of [
    ['Order ID', 'order ID'],
    ['Product', 'product'],
    ['Customer', 'customer'],
    ['Amount', 'amount'],
  ]) {
    await expect(
      card.getByRole('button', { name: `${label}: Not in ticket. Edit ${lower}` }),
    ).toBeVisible();
  }
});

const DAMAGED: Answer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
};
const KETTLE =
  'Kettle arrived broken\nHello, my kettle arrived cracked and the lid is broken. Order NW-20417.';
const DAMAGED_SEEDS = [
  'Lamp arrived broken. The glass shade of my desk lamp arrived cracked in the box.',
  'Mug set arrived damaged. Two of the four mugs arrived chipped and cracked.',
  'Tent pole arrived broken. The tent arrived with a cracked pole and a torn bag.',
];

test('a device answer escalated to the cloud strikes its provisional chips through, then shows the cloud’s', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      {
        task: 'triage',
        tier: 'device',
        text: JSON.stringify({ ...DAMAGED, category: 'wrong_item' }),
        chunks: 4,
        delayMs: 150,
      },
      {
        task: 'triage',
        tier: 'cloud',
        text: JSON.stringify(DAMAGED),
        chunks: 3,
        firstDelayMs: 700,
        delayMs: 100,
      },
    ],
  });
  // Every chip that is ever struck through, as the card draws it.
  await page.addInitScript(() => {
    const struck: string[] = [];
    Object.assign(window, { __struck: struck });
    new MutationObserver(() => {
      for (const chip of document.querySelectorAll('.chip.is-retracted')) {
        const text = chip.textContent ?? '';
        if (!struck.includes(text)) struck.push(text);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await seedTrusted(page, 'damaged_item', DAMAGED_SEEDS);
  const card = await triage(page, KETTLE);

  await expect(
    card.getByText('Scripted: Gemini is answering in the cloud…', { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByRole('button', { name: 'Category: Damaged item. Change category' }),
  ).toBeVisible();
  await expect(
    card.getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as Window & { __struck?: string[] }).__struck),
  ).toContain('Category: Wrong item');
  await expect(card.locator('.chip.is-retracted')).toHaveCount(0);
});

test('N moves on to a new ticket and records nothing', async ({ page }) => {
  await scriptCloud(page, SHIPPING);
  const card = await triage(page, TICKET);
  await expect(card.getByRole('button', { name: /^Category: Shipping delay/ })).toBeVisible();
  await page.keyboard.press('n');
  await expect(card).toHaveCount(0);
  expect(await bankEntries(page)).toEqual([]);
});

test('sentiment is a tag: shown with its accessible sentence, never focusable', async ({
  page,
}) => {
  await scriptCloud(page, SHIPPING);
  const card = await triage(page, TICKET);
  const tag = card.locator('.sentiment-tag');
  await expect(tag).toHaveText(
    'SentimentNeutral. Shown only; Ratchet never uses it to decide who answers or to rank tickets.',
  );
  expect(
    await tag.evaluate((element) => element.matches(':is(a, button, input, [tabindex])')),
  ).toBe(false);
  await expect(tag.locator('a, button, input, [tabindex]')).toHaveCount(0);
  // No box on a final record: the outline is the chip grammar's "provisional" (amendment A3).
  expect(
    await tag.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.borderTopWidth, style.borderLeftWidth, style.backgroundColor];
    }),
  ).toEqual(['0px', '0px', 'rgba(0, 0, 0, 0)']);
});

test('a 64-character order ID and a long product name wrap at 320 px, never cut or scrolled sideways', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const id = `NW-${'7'.repeat(61)}`;
  const product =
    'Northwind Outfitters Ultralight Waterproof Four-Season Expedition Mountaineering Tent';
  await scriptCloud(page, { ...SHIPPING, order_id: id, product });
  const card = await triage(page, `Tent order\nOrder ${id} for the ${product} has not arrived.`);
  const value = card.getByRole('button', { name: `Order ID: ${id}. Edit order ID` });
  await expect(value).toHaveText(id);
  await expect(card.getByRole('button', { name: `Product: ${product}. Edit product` })).toHaveText(
    product,
  );
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBe(client);
  const box = await value.boundingBox();
  const cardBox = await card.boundingBox();
  expect(box !== null && cardBox !== null && box.x + box.width <= cardBox.x + cardBox.width).toBe(
    true,
  );
});

test('in an 800 px panel the category picker stays within min(60vh, 528px), scrolls inside and never covers its chip', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await scriptCloud(page, SHIPPING);
  const card = await triage(page, TICKET);
  const chip = card.getByRole('button', { name: /^Category: Shipping delay/ });
  await expect(chip).toBeVisible();
  await page.keyboard.press('c');
  await expect(page.getByRole('listbox', { name: 'Change category' })).toBeFocused();
  const picker = page.locator('.picker');
  const box = await picker.boundingBox();
  const chipBox = await chip.boundingBox();
  if (box === null || chipBox === null)
    throw new Error('expected the picker and its chip on screen');
  expect(box.height).toBeLessThanOrEqual(Math.min(800 * 0.6, 528) + 1);
  expect(box.y + box.height <= chipBox.y || box.y >= chipBox.y + chipBox.height).toBe(true);
  expect(await picker.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  );
});
