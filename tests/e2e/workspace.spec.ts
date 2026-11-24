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
// UI-SPEC §14 (plan 04-01): the band names the scripted team data too (AF-17).
const BAND = 'Test build: answers and team data are scripted, not Gemini or Firestore.';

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

// Finish review W5 (amendment A4): the empty panel shows the paste well and the samples first,
// with the test band on, and the hint lines after them.
test.describe('the empty panel’s first viewport holds the samples', () => {
  for (const { width, least } of [
    { width: 360, least: 5 },
    { width: 320, least: 3 },
  ]) {
    test(`at ${width} × 800, at least ${least} of the five samples are whole on screen`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await script(page, { availability: 'available', calls: [] });
      await page.goto('/app?surface=panel');
      // The booted panel: the band, and the paste well's Local only switch.
      await expect(page.getByText(BAND, { exact: true })).toBeVisible();
      await expect(page.getByRole('switch', { name: 'Local only' })).toBeVisible();
      const rows = page.getByRole('region', { name: 'Or try a sample ticket' }).getByRole('button');
      await expect(rows).toHaveCount(5);
      const whole = await rows.evaluateAll((buttons) =>
        buttons.filter((button) => {
          const box = button.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight;
        }),
      );
      expect(whole.length).toBeGreaterThanOrEqual(least);
      // The hint lines follow the samples.
      const last = await rows.last().boundingBox();
      const hint = await page.getByRole('button', { name: 'Keyboard shortcuts' }).boundingBox();
      expect(hint?.y ?? 0).toBeGreaterThan((last?.y ?? 0) + (last?.height ?? 0));
    });
  }
});

// A judge's cloud-only browser, with no test band: the strip wraps and Local only gives its
// reason, and all five samples still sit in the first viewport (amendment A4).
test('a cloud-only panel at 360 × 800 with no test band shows all five samples whole', async ({
  page,
  context,
}) => {
  await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => route.abort());
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/app?surface=panel');
  await expect(page.getByText('On-device AI not available here').first()).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Local only' })).toBeVisible();
  await expect(page.getByText(BAND, { exact: true })).toHaveCount(0);
  const rows = page.getByRole('region', { name: 'Or try a sample ticket' }).getByRole('button');
  await expect(rows).toHaveCount(5);
  expect(
    await rows.evaluateAll((buttons) =>
      buttons.every((button) => button.getBoundingClientRect().bottom <= innerHeight),
    ),
  ).toBe(true);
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

  // The failed chunk's own stylesheet never loads, so the screen keeps what the entry chunk has: the
  // strip, and the critical notice's field, outline and ink (finish polish, GSD UI audit item 2).
  test('draws the strip and a critical notice, its first sentence in critical ink', async ({
    page,
  }) => {
    await page.route(/\/assets\/workspace-[^/]*\.js(\?.*)?$/, (route) => route.abort());
    await page.goto('/app');
    await expect(page.getByRole('banner').getByText('Ratchet', { exact: true })).toBeVisible();
    const notice = page.locator('.notice.notice-critical');
    await expect(notice).toHaveAttribute('role', 'alert');
    const first = notice.locator('.notice-first');
    await expect(first).toHaveText('Ratchet couldn’t load this page.');
    const style = await notice.evaluate((element) => {
      const edge = getComputedStyle(element);
      return {
        outline: edge.borderTopWidth,
        field: edge.backgroundColor,
        ink: getComputedStyle(element.querySelector('.notice-first') as Element).color,
      };
    });
    // --color-critical-field #FCE6E3 and --color-critical-ink #A8231B, in the light theme.
    expect(style).toEqual({
      outline: '1px',
      field: 'rgb(252, 230, 227)',
      ink: 'rgb(168, 35, 27)',
    });
    await expect(notice.getByRole('button', { name: 'Reload Ratchet' })).toBeVisible();
  });
});

// "Paste a ticket first." belongs to the Triage button above it, not to the Local only switch beside
// it: it sits under the button, at its right edge (finish polish, GSD UI audit item 4).
for (const viewport of [
  { width: 360, height: 800 },
  { width: 1280, height: 800 },
]) {
  test(`the reason Triage is off sits under the button at its right edge, at ${viewport.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await script(page, { availability: 'available', calls: [] });
    await page.goto(viewport.width < 900 ? '/app?surface=panel' : '/app');
    const reason = page.getByText('Paste a ticket first.', { exact: true });
    const button = page.getByRole('button', { name: /^Triage ticket/ });
    // The row settles once the runtime has booted and the Local only switch is in it.
    await expect(page.getByRole('switch', { name: 'Local only' })).toBeVisible();
    await expect(reason).toBeVisible();
    const [under, above] = [await reason.boundingBox(), await button.boundingBox()];
    expect(under).not.toBeNull();
    expect(above).not.toBeNull();
    if (under === null || above === null) return;
    expect(under.y).toBeGreaterThanOrEqual(above.y + above.height);
    expect(Math.abs(under.x + under.width - (above.x + above.width))).toBeLessThanOrEqual(1);
    expect(await reason.evaluate((element) => getComputedStyle(element).textAlign)).toBe('end');
  });
}

// Chrome's Enhanced spell check sends what is typed in a spellchecked field to Google, so no field
// that holds ticket text or a value read from it is ever spellchecked: the paste well, the draft
// editor and a field's editor (code review B WR-03; Local only's "never leaves this device").
test('the paste well, the draft editor and a field’s editor are never spellchecked', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  const well = page.getByLabel('Ticket text');
  await expect(well).toHaveAttribute('spellcheck', 'false');
  await well.fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await draftDone(page);
  await expect(
    page.getByRole('region', { name: 'Draft reply' }).getByRole('textbox', { name: 'Draft reply' }),
  ).toHaveAttribute('spellcheck', 'false');
  const card = page.getByRole('region', { name: 'Triage' });
  await card.getByRole('button', { name: 'Order ID: NW-20417. Edit order ID' }).click();
  await expect(card.getByRole('textbox', { name: 'Order ID' })).toHaveAttribute(
    'spellcheck',
    'false',
  );
});

// Security audit N-9: Chrome's opt-in "Always translate" would send what it translates to Google,
// so the Workspace, the ticket text, its fields and the draft included, is never translated.
test('the ticket text, the record and the draft sit in a part of the page that is never translated', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await draftDone(page);
  const main = page.getByRole('main');
  await expect(main).toHaveAttribute('translate', 'no');
  for (const region of [
    main.getByRole('region', { name: 'Ticket', exact: true }),
    main.getByRole('region', { name: 'Triage' }),
    main.getByRole('region', { name: 'Draft reply' }),
  ]) {
    await expect(region).toBeVisible();
  }
});

// "Keep using the cloud" while a ticket is current: the card goes with the click and focus goes to
// the record, as there is no paste well to take it (code review B WR-10).
test('Keep using the cloud with a ticket open moves focus to the record, not the page', async ({
  page,
}) => {
  await script(page, {
    availability: 'downloadable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await draftDone(page);
  const consent = page.getByRole('region', { name: 'Run tickets on this device' });
  await consent.getByRole('button', { name: 'Keep using the cloud' }).click();
  await expect(consent).toBeHidden();
  await expect(page.getByRole('region', { name: 'Triage' })).toBeFocused();
});
