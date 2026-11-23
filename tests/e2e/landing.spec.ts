import type { Page } from '@playwright/test';
import { ACTION_VARIANT } from '../../apps/web/src/brand/action.ts';
import { expect, script, test } from './fixtures.ts';

// The front door at / (D-36; UI-SPEC §24, SS44): the claim, the primary action, five sample chips
// that open the Workspace already triaging, and Ratchet's real panel docked at the right edge,
// drawn from fixtures. Loading it calls nothing off this machine: no Firebase, no Google API and
// no reCAPTCHA, so a visit spends no assessment (T-03-26).

// Sample 4's answer, for the scripted Workspace a chip opens.
const EXAMPLE = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-58210',
  product: 'Marlow Canvas Duffel',
  customer_name: 'Marisol Vega',
  amount: '$64.50',
});

// The chips in W3's order: the sample, what it shows, its subject.
const CHIPS = [
  ['charged-twice', 'Shows the urgency check', 'Two charges on my card for one order'],
  ['missing-order', 'Shows a missing order number', 'Still waiting on my tent'],
  [
    'messy-thread',
    'Shows a messy email thread',
    'Re: Re: Fwd: Return for my Kestrel trail runners',
  ],
  [
    'every-field',
    'Shows every field filled in',
    'Marlow Canvas Duffel arrived torn (order NWO-58210)',
  ],
  [
    'product-question',
    'Shows a calm product question',
    'Is the Wren Packable Hammock machine washable?',
  ],
] as const;

// A Firebase, Google API or reCAPTCHA host.
const GOOGLE_HOST = /firebase|googleapis\.com$|gstatic\.com$|recaptcha|(^|\.)google\.com$/i;
// What a bundled Firebase module carries (scripts/check-build-graph.ts ENTRY_MARKERS).
const FIREBASE_CODE = ['@firebase/', 'FirebaseError'];

test.describe('the first viewport at 1440 × 900 (SS44)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('loading / calls nothing off this machine and runs no Firebase code', async ({
    page,
    context,
    baseURL,
  }) => {
    // Every request, the service worker's precache included, and every script the page itself ran.
    const requests: string[] = [];
    context.on('request', (request) => requests.push(request.url()));
    const scripts: Promise<string>[] = [];
    page.on('response', (response) => {
      if (response.request().resourceType() === 'script') scripts.push(response.text());
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');

    const web = requests.filter((url) => /^https?:/.test(url)).map((url) => new URL(url));
    expect(web.length).toBeGreaterThan(0);
    expect(web.filter((url) => GOOGLE_HOST.test(url.hostname)).map(String)).toEqual([]);
    const origin = new URL(baseURL ?? '').origin;
    expect(web.filter((url) => url.origin !== origin).map(String)).toEqual([]);
    const ran = await Promise.all(scripts);
    expect(ran.length).toBeGreaterThan(0);
    for (const source of ran) {
      for (const marker of FIREBASE_CODE) expect(source.includes(marker), marker).toBe(false);
    }
  });

  test('the top bar, the claim, the primary action and the small print', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle('Ratchet: triage and draft support replies in seconds');

    const bar = page.getByRole('banner');
    await expect(bar.getByRole('link', { name: 'Ratchet home' })).toHaveAttribute('href', '/');
    await expect(bar.getByRole('link', { name: 'How it works' })).toHaveAttribute(
      'href',
      '#how-it-works',
    );
    await expect(bar.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      '#where-text-goes',
    );
    expect((await bar.boundingBox())?.height).toBe(56);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Triage and draft support replies in seconds.',
    );
    await expect(page.locator('.desk-subline')).toHaveText(
      'On-device where it has proven accurate, in the cloud where it hasn’t. Every answer shows which.',
    );
    const open = page.getByRole('link', { name: 'Open the Workspace' });
    await expect(open).toHaveCount(2);
    for (const link of await open.all()) await expect(link).toHaveAttribute('href', '/app');
    await expect(page.locator('.desk-small')).toContainText(
      'Free, no account. Works in desktop Chrome; on-device answers need Gemini Nano.',
    );
    await expect(page.getByRole('button', { name: 'What is on-device AI?' })).toBeVisible();
  });

  test('five sample chips, each a link to its sample with what it shows and its subject', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByText('Or try a sample ticket:', { exact: true })).toBeVisible();
    const chips = page.getByRole('list', { name: 'Or try a sample ticket:' }).getByRole('link');
    await expect(chips).toHaveCount(CHIPS.length);
    for (const [index, [id, shows, subject]] of CHIPS.entries()) {
      const chip = chips.nth(index);
      await expect(chip).toHaveAttribute('href', `/app?sample=${id}`);
      await expect(chip).toHaveAccessibleName(shows);
      await expect(chip).toHaveAccessibleDescription(subject);
      await expect(chip).toHaveText(`${shows}${subject}`);
    }
    // One link per row at the column's width, so the five read as one list (amendment A10).
    const column = await page.locator('.desk-column').boundingBox();
    const boxes = await Promise.all((await chips.all()).map((chip) => chip.boundingBox()));
    for (const [index, box] of boxes.entries()) {
      expect(box?.x).toBe(column?.x);
      expect(box?.width).toBe(column?.width);
      if (index > 0) expect(box?.y ?? 0).toBeGreaterThan(boxes[index - 1]?.y ?? 0);
    }
  });

  test('the docked panel: 400 px at the right edge, full desk height, an example with no control', async ({
    page,
  }) => {
    await page.goto('/');
    const panel = page.getByRole('complementary', { name: 'Example of the Ratchet side panel' });
    await expect(panel).toBeVisible();
    // The desk is the viewport under the top bar; the panel fills it down to its closing rule.
    expect(await page.locator('.desk').boundingBox()).toEqual({
      x: 0,
      y: 56,
      width: 1440,
      height: 844,
    });
    expect(await panel.boundingBox()).toEqual({ x: 1040, y: 56, width: 400, height: 843 });
    expect(await panel.evaluate((element) => getComputedStyle(element).overflowY)).toBe('clip');

    // Its visual content is hidden from assistive technology behind one summary, the draft
    // included (amendment A13).
    await expect(panel.locator('.docked-panel-summary')).toHaveText(
      'Example: a damaged-item ticket answered by Nano on this device. The text stayed on this device. Trusted 96 percent from 180 tickets. Its reply was drafted by Nano on this device.',
    );
    await expect(panel.locator('.docked-panel-frame')).toHaveAttribute('aria-hidden', 'true');
    await expect(
      panel.locator('a, button, input, textarea, select, [tabindex], [popover]'),
    ).toHaveCount(0);

    // The panel's ground, its cards white on it, as /app?surface=panel draws them (amendment A8).
    const fill = (locator: ReturnType<Page['locator']>) =>
      locator.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await fill(panel)).toBe('rgb(237, 241, 235)');
    expect(await fill(panel.locator('.record-card'))).toBe('rgb(255, 255, 255)');

    // The band, the strip, the ticket cut at six lines through the damage the record names
    // (amendment A9), the panel's toggle as plain text, and the record card with receipt R1.
    await expect(panel.locator('.example-band')).toHaveText(
      'ExampleIllustrative example. No model runs on this page.',
    );
    await expect(panel.locator('.status-strip')).toContainText('On-device AI ready');
    const text = panel.locator('.ticket-text');
    await expect(text).toContainText('Marlow Canvas Duffel arrived torn (order NWO-58210)');
    const [height, lineHeight] = await text.evaluate((element) => [
      element.getBoundingClientRect().height,
      Number.parseFloat(getComputedStyle(element).lineHeight),
    ]);
    expect(height).toBeCloseTo(6 * lineHeight, 0);
    // The sixth line reaches the torn shoulder strap.
    const strap = await text.evaluate((element) => {
      const node = element.firstChild;
      const at = node?.textContent?.indexOf('torn shoulder strap') ?? -1;
      if (node === null || at < 0) return null;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 'torn shoulder strap'.length);
      const box = range.getBoundingClientRect();
      return { bottom: box.bottom, end: element.getBoundingClientRect().bottom };
    });
    expect(strap?.bottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(strap?.end ?? 0);
    await expect(panel.locator('.ticket-more')).toHaveText(/^Show full ticket \(\d+ lines\)$/);
    const card = panel.locator('.record-card');
    await expect(card.locator('.chip-category')).toContainText('Damaged item');
    await expect(card.locator('.chip-urgency')).toContainText('Medium');
    await expect(card.locator('.sentiment-tag-label')).toHaveText('Sentiment');
    await expect(card.locator('.sentiment-tag-value')).toHaveText('Negative');
    for (const value of ['NWO-58210', 'Marlow Canvas Duffel', 'Marisol Vega', '$64.50']) {
      await expect(card.locator('.record-fields')).toContainText(value);
    }
    await expect(card.locator('.receipt-who')).toHaveText('Answered by Nano on this device');
    await expect(card.locator('.receipt-where')).toHaveText('Text stayed on this device');
    await expect(card.locator('.receipt-trust')).toContainText('trusted 96% (n=180) · verified');
    await expect(card.locator('.receipt-trust svg.whisker')).toBeVisible();

    // Then the top of Nano's draft, which the panel's bottom edge cuts (§24.1 item 5): its title
    // and who drafted it are whole above the edge (amendments A1 and A9 moved the rest under it).
    const draft = panel.locator('.draft-card');
    // The frame is hidden from assistive technology, so the title is found by its class.
    await expect(draft.locator('.card-title')).toHaveText('Draft reply');
    await expect(draft.locator('.receipt-who')).toHaveText('Drafted by Nano on this device');
    await expect(draft.locator('.receipt-where')).toHaveText('Text stayed on this device');
    await expect(draft.locator('.receipt-trust')).toContainText('Nano’s drafts: learning (n=4)');
    await expect(draft.locator('.draft-text')).toContainText('Hi Marisol,');
    const edge = (await panel.boundingBox()) ?? { y: 0, height: 0 };
    const top = (await draft.boundingBox()) ?? { y: 0, height: 0 };
    const recordBox = (await card.boundingBox()) ?? { y: 0, height: 0 };
    expect(top.y).toBeGreaterThan(recordBox.y + recordBox.height);
    for (const part of [draft.locator('.card-title'), draft.locator('.receipt-who')]) {
      const box = (await part.boundingBox()) ?? { y: 0, height: Number.POSITIVE_INFINITY };
      expect(box.y + box.height).toBeLessThanOrEqual(edge.y + edge.height);
    }
    expect(top.y + top.height).toBeGreaterThan(edge.y + edge.height);
  });
});

test('a sample chip opens the Workspace already triaging that sample, and the URL drops sample', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: EXAMPLE, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Shows every field filled in' }).click();

  const ticket = page.getByRole('region', { name: 'Ticket', exact: true });
  await expect(ticket.locator('.ticket-text')).toContainText('Marisol Vega');
  await expect(ticket.getByText('Sample', { exact: true })).toBeVisible();
  const card = page.getByRole('region', { name: 'Triage' });
  await expect(
    card.getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(card.getByText('Category: Damaged item', { exact: true })).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/app');
  expect(new URL(page.url()).searchParams.has('sample')).toBe(false);
  await expect(page).toHaveTitle('Ratchet');
});

// Below the fold (SS46): "How it works" holds three record entries, each with its deep link and a
// real component, then the footer.
test.describe('how it works (SS46)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  const ENTRY_TEXT = [
    [
      'where-text-goes',
      'Your ticket text stays put unless the answer says otherwise.',
      'Ratchet keeps its examples and its trust record in this browser. When a ticket is answered, double-checked or drafted in the cloud, the answer says so. Turn on Local only and the text never leaves this device.',
    ],
    [
      'nano-earns-it',
      'Nano earns its place on your tickets.',
      'Gemini Nano practices on every ticket in your browser. It answers on its own only after it has agreed with your final answers often enough. The answer shows how often, and how many tickets that’s based on.',
    ],
    [
      'offline',
      'Offline and cloud-only are normal.',
      'With Wi-Fi off, Nano still triages, marked ‘local, unverified’, and checks wait for your connection. Without Nano, every feature runs in the cloud.',
    ],
  ] as const;

  test('three numbered entries with their deep links, claims, paragraphs and examples, then the footer', async ({
    page,
  }) => {
    await page.goto('/');
    const section = page.getByRole('region', { name: 'How it works' });
    await expect(section.getByRole('heading', { level: 2 })).toHaveText('How it works');
    const entries = section.getByRole('listitem').filter({ has: page.getByRole('heading') });
    await expect(entries).toHaveCount(3);
    for (const [index, [anchor, claim, paragraph]] of ENTRY_TEXT.entries()) {
      const entry = page.locator(`#${anchor}`);
      await expect(entry).toHaveCount(1);
      // Each number is its own link in a links list: named with its entry's claim (code review B
      // IN-08, WCAG 2.4.4).
      const number = entry.getByRole('link', {
        name: `Link to this section: ${claim}`,
        exact: true,
      });
      await expect(number).toHaveText(String(index + 1));
      await expect(number).toHaveAttribute('href', `#${anchor}`);
      // The number's box, and its focus ring, keep to its one line beside the claim.
      expect((await number.boundingBox())?.height).toBeLessThan(30);
      await expect(entry.getByRole('heading', { level: 3 })).toHaveText(claim);
      await expect(entry.locator('.entry-text')).toHaveText(paragraph);
      await expect(entry.locator('figcaption')).toHaveText('Example');
      await expect(entry.locator('figure a, figure button, figure [tabindex]')).toHaveCount(0);
    }

    // 1: receipt R3, without the practice meter, which entry 2 shows.
    const one = page.locator('#where-text-goes figure');
    await expect(one.locator('.receipt-who')).toHaveText('Answered by Gemini in the cloud');
    await expect(one.locator('.receipt-where')).toHaveText('Text sent to the cloud for triage');
    await expect(one.locator('.receipt-trust')).toHaveText(
      'Why the cloud: Nano is still practicing',
    );
    await expect(one.locator('.practice-meter')).toHaveCount(0);

    // 2: the whisker practicing, then trusted, each with its words from trust.ts.
    const rows = page.locator('#nano-earns-it .whisker-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator('.whisker-row-label')).toHaveText('Practicing');
    await expect(rows.nth(0).locator('.whisker-row-words')).toHaveText(
      'matched 13 of 13 · trust 84% of the 90% needed · about 8 more matches to go',
    );
    await expect(rows.nth(0).locator('svg.whisker')).toHaveClass(/is-practicing/);
    await expect(rows.nth(1).locator('.whisker-row-label')).toHaveText('Trusted');
    await expect(rows.nth(1).locator('.whisker-row-words')).toHaveText('trusted 96% (n=180)');
    await expect(rows.nth(1).locator('svg.whisker')).toHaveClass(/is-trusted/);

    // 3: the strip offline with its waiting checks, and receipt R7.
    const three = page.locator('#offline figure');
    await expect(three.locator('.strip-more')).toHaveText(
      /^Offline\s*2 checks waiting for connection$/,
    );
    // "Offline" is a state, not a link: outlined as the "Example" tag is, 1px on every side, with
    // no rule under it (finish verdict 1; UI-SPEC A17).
    expect(
      await three
        .locator('.strip-state', { hasText: /^Offline$/ })
        .evaluate((element) =>
          ['Top', 'Right', 'Bottom', 'Left'].map((side) =>
            getComputedStyle(element).getPropertyValue(`border-${side.toLowerCase()}-width`),
          ),
        ),
    ).toEqual(['1px', '1px', '1px', '1px']);
    await expect(three.locator('.receipt-who')).toHaveText('Answered by Nano on this device');
    await expect(three.locator('.receipt-where')).toHaveText(
      'Text stayed on this device; it will be checked in the cloud when you reconnect',
    );
    await expect(three.locator('.receipt-trust')).toContainText(
      'practicing: 84% of 90% (n=13) · local, unverified · double-check waits for connection',
    );

    await expect(page.getByRole('contentinfo')).toHaveText(
      'Ratchet is a #BuildHybridAI 2026 entry, built on Firebase AI Logic with Gemini Nano and Gemini.',
    );
  });

  test('the anchors resolve: the top bar’s links, each number, and a deep link on load', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('banner').getByRole('link', { name: 'How it works' }).click();
    await expect(page).toHaveURL(/#how-it-works$/);
    await expect(page.getByRole('heading', { name: 'How it works' })).toBeInViewport();

    await page.getByRole('banner').getByRole('link', { name: 'Privacy' }).click();
    await expect(page).toHaveURL(/#where-text-goes$/);
    await expect(
      page.getByRole('heading', {
        name: 'Your ticket text stays put unless the answer says otherwise.',
      }),
    ).toBeInViewport();

    await page
      .locator('#offline')
      .getByRole('link', { name: /^Link to this section/ })
      .click();
    await expect(page).toHaveURL(/#offline$/);
    await expect(
      page.getByRole('heading', { name: 'Offline and cloud-only are normal.' }),
    ).toBeInViewport();

    await page.goto('/#nano-earns-it');
    await expect(
      page.getByRole('heading', { name: 'Nano earns its place on your tickets.' }),
    ).toBeInViewport();
  });

  test('with reduced motion, an anchor jump is instant', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
    ).toBe('auto');
    await page.getByRole('banner').getByRole('link', { name: 'How it works' }).click();
    // No smooth scroll to wait for: the section is in view at once.
    expect(
      await page
        .getByRole('heading', { name: 'How it works' })
        .evaluate((element) => element.getBoundingClientRect().top < innerHeight),
    ).toBe(true);
  });
});

test.describe('at 360 × 800 (SS45)', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('claim, actions and samples come first, then the panel card; the claim stays 36 px and nothing scrolls sideways', async ({
    page,
  }) => {
    await page.goto('/');
    const top = async (locator: ReturnType<Page['locator']>) =>
      (await locator.boundingBox())?.y ?? Number.NaN;
    const claim = page.getByRole('heading', { level: 1 });
    const action = page.locator('.desk-action');
    const chips = page.getByRole('list', { name: 'Or try a sample ticket:' });
    const panel = page.getByRole('complementary', { name: 'Example of the Ratchet side panel' });
    const order = [await top(claim), await top(action), await top(chips), await top(panel)];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(new Set(order).size).toBe(4);

    // The claim never shrinks, and wraps to at most four lines.
    const [size, lines] = await claim.evaluate((element) => {
      const style = getComputedStyle(element);
      return [
        style.fontSize,
        Math.round(element.getBoundingClientRect().height / Number.parseFloat(style.lineHeight)),
      ];
    });
    expect(size).toBe('36px');
    expect(lines).toBeLessThanOrEqual(4);

    // The top bar keeps only the lockup and the primary action.
    const bar = page.getByRole('banner');
    await expect(bar.getByRole('link', { name: 'Ratchet home' })).toBeVisible();
    await expect(bar.getByRole('link', { name: 'Open the Workspace' })).toBeVisible();
    await expect(bar.getByRole('link', { name: 'How it works' })).toBeHidden();
    await expect(bar.getByRole('link', { name: 'Privacy' })).toBeHidden();

    // The primary action and the chips go full width; the panel stacks at its natural height.
    const column = await page.locator('.desk-column').boundingBox();
    expect((await action.boundingBox())?.width).toBe(column?.width);
    for (const chip of await chips.getByRole('link').all()) {
      expect((await chip.boundingBox())?.width).toBe(column?.width);
    }
    expect(await panel.evaluate((element) => getComputedStyle(element).position)).toBe('static');
    // Stacked, the panel is a band of natural height on its own ground, between hairlines and
    // edge to edge below 640 px (amendment A8): the whole draft shows, nothing clipped.
    expect(await panel.boundingBox()).toMatchObject({ x: 0, width: 360 });
    expect(
      await panel.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.borderTopWidth, style.borderBottomWidth, style.borderLeftWidth];
      }),
    ).toEqual(['1px', '1px', '0px']);
    const draftTop = panel.locator('.docked-panel-draft');
    await expect(draftTop.locator('.card-title')).toHaveText('Draft reply');
    await expect(draftTop.locator('.draft-text')).toContainText('[your name]');
    const [card, draftBox] = await Promise.all([panel.boundingBox(), draftTop.boundingBox()]);
    expect((draftBox?.y ?? 0) + (draftBox?.height ?? 0)).toBeLessThanOrEqual(
      (card?.y ?? 0) + (card?.height ?? 0),
    );

    // Each entry number hangs in a narrow margin column, level with its claim's first line
    // (amendment A12).
    for (const id of ['where-text-goes', 'nano-earns-it', 'offline']) {
      const entry = page.locator(`#${id}`);
      const number = await entry.getByRole('link', { name: /^Link to this section/ }).boundingBox();
      const entryClaim = await entry.getByRole('heading', { level: 3 }).boundingBox();
      expect(Math.abs((number?.y ?? 0) - (entryClaim?.y ?? 100))).toBeLessThanOrEqual(1);
      expect((number?.x ?? 0) + (number?.width ?? 0)).toBeLessThanOrEqual(entryClaim?.x ?? 0);
    }

    // Chip 4's order ID stays whole (finish review L4).
    const id = page.locator('#sample-every-field-subject .keep-whole');
    await expect(id).toHaveText('NWO-58210');
    expect(await id.evaluate((element) => element.getClientRects().length)).toBe(1);

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });
});

test('dark mode renders the whole front door in the dark theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const colour = (selector: string, property: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
  // The dark ground behind the desk and the panel, the dark surface of the panel's cards, light
  // ink on the claim.
  expect(await colour('body', 'background-color')).toBe('rgb(14, 20, 17)');
  expect(await colour('.docked-panel', 'background-color')).toBe('rgb(14, 20, 17)');
  expect(await colour('.docked-panel .record-card', 'background-color')).toBe('rgb(21, 29, 25)');
  expect(await colour('.desk-claim', 'color')).toBe('rgb(228, 235, 230)');
  // The primary action takes the dark action pair (finish review W3): graphite ink, or the brand
  // green when brand/action.ts asks for buckram, with dark text either way; the mark keeps the
  // dark brand pair.
  expect(await colour('.desk-action', 'background-color')).toBe(
    ACTION_VARIANT === 'graphite' ? 'rgb(228, 235, 230)' : 'rgb(108, 198, 160)',
  );
  expect(await colour('.desk-action', 'color')).toBe('rgb(14, 20, 17)');
  expect(await colour('.landing-bar .mark-tile', 'fill')).toBe('rgb(108, 198, 160)');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('#offline figure .receipt')).toBeVisible();
});

test('the primary action fills from its own token: graphite ink, or buckram on one switch (W3)', async ({
  page,
}) => {
  // No transition to wait out between the two fills.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const graphite = 'rgb(23, 32, 27)';
  const buckram = 'rgb(29, 92, 71)';
  const style = (selector: string, property: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
  // The page carries the variant brand/action.ts names, and both primary actions fill from it.
  expect(await page.evaluate(() => document.documentElement.dataset.action)).toBe(ACTION_VARIANT);
  for (const selector of ['.landing-bar .button-primary', '.desk-action']) {
    expect(await style(selector, 'background-color')).toBe(
      ACTION_VARIANT === 'graphite' ? graphite : buckram,
    );
    expect(await style(selector, 'color')).toBe('rgb(255, 255, 255)');
  }
  // The one switch: buckram fills it with the brand green, graphite with ink.
  await page.evaluate(() => {
    document.documentElement.dataset.action = 'buckram';
  });
  expect(await style('.desk-action', 'background-color')).toBe(buckram);
  await page.evaluate(() => {
    document.documentElement.dataset.action = 'graphite';
  });
  expect(await style('.desk-action', 'background-color')).toBe(graphite);
  // The mark stays buckram either way.
  expect(await style('.landing-bar .mark-tile', 'fill')).toBe(buckram);
});

test('offline after a first visit, / and /app load from the service worker', async ({
  page,
  context,
}) => {
  // The Workspace answers from the scripted adapter, so nothing ever reaches for Firebase.
  await script(page, { availability: 'unavailable', calls: [] });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  try {
    await page.reload();
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Triage and draft support replies in seconds.',
    );
    await expect(
      page.getByRole('complementary', { name: 'Example of the Ratchet side panel' }),
    ).toBeVisible();

    // The primary action opens the Workspace from the precache, and so does a fresh load of /app.
    await page.locator('.desk-action').click();
    await expect(page.getByLabel('Ticket text')).toBeVisible();
    await page.goto('/app');
    await expect(page.getByLabel('Ticket text')).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});
