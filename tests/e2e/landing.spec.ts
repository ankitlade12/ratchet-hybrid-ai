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
  });

  test('the docked panel: 400 px at the right edge, full desk height, an example with no control', async ({
    page,
  }) => {
    await page.goto('/');
    const panel = page.getByRole('complementary', { name: 'Example of the Ratchet side panel' });
    await expect(panel).toBeVisible();
    expect(await panel.boundingBox()).toEqual({ x: 1040, y: 56, width: 400, height: 844 });

    // Its visual content is hidden from assistive technology behind one summary.
    await expect(panel.locator('.docked-panel-summary')).toHaveText(
      'Example: a damaged-item ticket answered by Nano on this device. The text stayed on this device. Trusted 96 percent from 180 tickets.',
    );
    await expect(panel.locator('.docked-panel-frame')).toHaveAttribute('aria-hidden', 'true');
    await expect(
      panel.locator('a, button, input, textarea, select, [tabindex], [popover]'),
    ).toHaveCount(0);

    // The band, the strip, the ticket cut at four lines, and the record card with receipt R1.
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
    expect(height).toBeCloseTo(4 * lineHeight, 0);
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
