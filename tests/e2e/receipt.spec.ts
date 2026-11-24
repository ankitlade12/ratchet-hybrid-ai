import type { Page } from '@playwright/test';
import type { RatchetScript } from '../../apps/web/src/app/scripted-model.ts';
import { bankSize, draftDone, expect, script, test } from './fixtures.ts';

// The route receipt, tap-to-explain and the practice meter in the test build (UI-SPEC W7, W8, W10,
// §9.13), driven by the labeled scripted adapter. Each test starts in a fresh profile, so trust is
// empty, and stays on cloud answers: reaching a trusted route in a browser needs 21 straight
// matches, and the unit tests own the answer-label strings.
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

// The bank's answers and the one Nano gets wrong: every field grounded in every ticket below.
const DAMAGED = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const WRONG = JSON.stringify({ ...JSON.parse(DAMAGED), category: 'wrong_item' });
const EARLIER = [
  'Kettle arrived cracked\nHi, the kettle I got arrived cracked along the base.',
  'Cracked kettle on arrival\nThe kettle arrived cracked and it leaks water.',
  'Kettle cracked in the box\nMy new kettle arrived with a crack down the side.',
];
const DISAGREED =
  'Kettle arrived cracked again\nThe zebra kettle arrived cracked, and the lid is the wrong colour.';

// D-37: no internal identifier in anything the card shows or reads out.
const FORBIDDEN: readonly RegExp[] = [
  /τ/,
  /\btau\b/i,
  /\bgate\b/i,
  /\bshadow\b/i,
  /\bcue\b/i,
  /\b(trust_low|bank_too_small|category_demoted|vote_disagreed|vote_no_majority|invalid_output|ungrounded_value|kill_switch|local_only|nano_missing|nano_unavailable|too_long_for_device|cloud_unavailable|cloud_timeout)\b/,
  /\b(device|cloud|check|trust|bank|error|urgency)\.[a-z]+\b/,
  /gemini-\d/,
];

async function triage(page: Page, text: string): Promise<void> {
  // The paste well gives way to the ticket view; New ticket brings it back (UI-SPEC W4, W5).
  const well = page.getByLabel('Ticket text');
  const next = page.getByRole('button', { name: /^New ticket/ });
  await expect(well.or(next)).toBeVisible();
  if (!(await well.isVisible())) await next.click();
  await well.fill(text);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
}

function card(page: Page) {
  return page.getByRole('region', { name: 'Triage' });
}

async function cloudAnswer(
  page: Page,
  availability: RatchetScript['availability'] = 'available',
): Promise<void> {
  await script(page, {
    availability,
    calls: [
      { task: 'triage', tier: 'device', text: ANSWER, chunks: 2, delayMs: 50 },
      { task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 },
    ],
  });
  await page.goto('/app');
  await triage(page, TICKET);
  await expect(
    card(page).getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
}

test('a cloud answer says who answered, where the text went, why the cloud, and how Nano practiced', async ({
  page,
}) => {
  await cloudAnswer(page);
  // The answer is announced once, politely, before the draft that follows it (plan 03-12).
  await expect(page.locator('.visually-hidden[role="status"]')).toHaveText(
    /^Triage ready: Damaged item, urgency Medium\. Scripted: answered by Gemini in the cloud\. /,
  );
  const record = card(page);
  await draftDone(page);
  await expect(
    record.getByText('Text sent to the cloud for triage and the draft', { exact: true }),
  ).toBeVisible();
  await expect(record.locator('.receipt-trust')).toHaveText(/^Why the cloud: /);

  const meter = record.getByRole('region', { name: 'Nano’s practice on this device' });
  await expect(
    meter.getByText(
      'No practice yet on this device (n=0). 21 matches in a row let Nano answer on its own.',
      { exact: true },
    ),
  ).toBeVisible();
  // The card-wide whisker in its reset state: the prior clipped at the left edge.
  await expect(meter.locator('svg.whisker-meter .whisker-clip')).toHaveCount(1);

  // The receipt reads as one sentence.
  await expect(record.locator('.receipt > p.visually-hidden')).toHaveText(
    /^Scripted: answered by Gemini in the cloud\. Text sent to the cloud for triage and the draft\. Why the cloud: .+\.$/,
  );
});

test('the explainer on a cloud answer whose similar past tickets disagreed tells the record in plain words', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', match: 'zebra', text: WRONG },
      { task: 'triage', tier: 'device', text: DAMAGED },
      { task: 'triage', tier: 'cloud', text: DAMAGED, firstDelayMs: 100 },
    ],
  });
  await page.goto('/app');
  // Three earlier tickets fill the example bank.
  for (const [index, text] of EARLIER.entries()) {
    await triage(page, text);
    await expect(
      card(page).getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
    ).toBeVisible();
    await card(page).getByRole('button', { name: 'Confirm triage' }).click();
    await expect.poll(() => bankSize(page)).toBe(index + 1);
  }

  await triage(page, DISAGREED);
  const record = card(page);
  await expect(
    record.getByText('Why the cloud: Nano is still practicing', { exact: true }),
  ).toBeVisible();
  const toggle = record.getByRole('button', { name: 'Explain this answer' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeFocused();

  const explainer = record.locator('.explainer');
  for (const heading of [
    'Why the cloud answered',
    'The three tests',
    'Similar past tickets',
    'Where the text went',
    'Trust',
  ]) {
    await expect(explainer.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
  for (const line of [
    'Nano also answered in the background for practice. That practice answer wasn’t shown.',
    'Trusted and ready · not passed: Nano is still practicing',
    'Agrees with similar past tickets · not passed: similar past tickets disagreed with Nano',
    'Complete, and every value is in the ticket · passed',
    'The first test sent this ticket to the cloud; the other two ran on Nano’s practice answer.',
    'The 3 most similar past tickets on this device:',
    'Most are Damaged item. Nano said Wrong item.',
    'Verified: Gemini in the cloud answered. Ratchet uses cloud answers as the reference it checks Nano against.',
    'Ratchet records each cloud send just before it starts, so this list can include a send that was cancelled at the last moment. It never leaves a send out.',
    'Ratchet builds this explanation from its own record. No model writes it.',
  ]) {
    await expect(explainer.getByText(line, { exact: true })).toBeVisible();
  }
  // The three similar past tickets, each with its category and snippet.
  await expect(explainer.locator('.explainer-quote')).toHaveCount(3);
  await expect(explainer.getByText(/^Damaged item · “Kettle/)).toHaveCount(2);
  await expect(explainer.getByText(/^\d{1,2}:\d{2} [AP]M · triage · answered$/)).toBeVisible();

  // The rendered text, line by line, the hidden sentence included.
  const text = (await record.allInnerTexts()).join('\n');
  for (const pattern of FORBIDDEN) expect(text, String(pattern)).not.toMatch(pattern);
});

// §15.4: "Triage ready" is said once, for an answer that comes in while the agent waits; a
// reopened ticket's answer (a reload, a row from Recent) stays quiet, as a reopened draft does
// (code review B IN-01).
test('“Triage ready” is said for an answer as it comes in, not again when the ticket reopens', async ({
  page,
}) => {
  await cloudAnswer(page);
  const polite = page.locator('.visually-hidden[role="status"]');
  await expect(polite).toHaveText(/^Triage ready: Damaged item, urgency Medium\./);
  await draftDone(page);
  await page.reload();
  await expect(
    card(page).getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(polite).not.toHaveText(/^Triage ready/);
});

test('E toggles the explainer, and a click on the receipt opens it too', async ({ page }) => {
  await cloudAnswer(page);
  const record = card(page);
  const explainer = record.locator('.explainer');
  await expect(record).toBeFocused();
  await page.keyboard.press('e');
  await expect(explainer).toBeVisible();
  await page.keyboard.press('e');
  await expect(explainer).toHaveCount(0);

  await draftDone(page);
  await record
    .getByText('Text sent to the cloud for triage and the draft', { exact: true })
    .click();
  await expect(explainer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(explainer).toHaveCount(0);

  // aria-controls names the explainer only while it is there to name (code review B IN-09), on
  // the triage receipt and on the draft's.
  for (const [where, name] of [
    [record, 'Explain this answer'],
    [page.getByRole('region', { name: 'Draft reply' }), 'Explain this draft'],
  ] as const) {
    const toggle = where.getByRole('button', { name });
    await expect(toggle).not.toHaveAttribute('aria-controls');
    await toggle.click();
    const id = await toggle.getAttribute('aria-controls');
    expect(id).not.toBeNull();
    await expect(page.locator(`[id="${id}"]`)).toBeVisible();
    await toggle.click();
    await expect(toggle).not.toHaveAttribute('aria-controls');
  }
});

test('term help opens with Enter, takes focus, and closes with Esc back to its “?”', async ({
  page,
}) => {
  await cloudAnswer(page);
  const meter = card(page).getByRole('region', { name: 'Nano’s practice on this device' });
  const help = meter.getByRole('button', { name: 'What does trust mean?' });
  await help.focus();
  await page.keyboard.press('Enter');
  const popover = page.getByRole('dialog', { name: 'Trust' });
  await expect(popover).toBeVisible();
  await expect(popover).toBeFocused();
  await expect(popover).toHaveText(
    'Trust needed: 90%. Ratchet uses the low end of what Nano’s recent agreement with your final answers could be. Nano answers on its own when that low end reaches 90%. The number after n is how many reviewed tickets it’s based on.',
  );
  // A letter key inside the popover stays there: the explainer does not open.
  await page.keyboard.press('e');
  await expect(card(page).locator('.explainer')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await expect(help).toBeFocused();
});

test('a browser without Nano says so in the meter, with no whisker and no progress', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  await triage(page, TICKET);
  const meter = card(page).getByRole('region', { name: 'Nano’s practice on this device' });
  await expect(
    meter.getByText(
      'Nano isn’t available in this browser, so it can’t practice here. The cloud answers every ticket.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(meter.locator('svg.whisker')).toHaveCount(0);
});

// The side panel's links keep its ?surface=panel hint, the meter's included, so Settings and the
// way back keep the panel's hint lines and layout (§7; code review B WR-13).
test('in the panel, the meter’s “Set up on-device AI” keeps the panel’s hint, and Settings keeps it', async ({
  page,
}) => {
  await script(page, {
    availability: 'downloadable',
    calls: [{ task: 'triage', tier: 'cloud', text: ANSWER, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app?surface=panel');
  await triage(page, TICKET);
  const meter = card(page).getByRole('region', { name: 'Nano’s practice on this device' });
  await expect(
    meter.getByText('Nano isn’t downloaded on this device, so it can’t practice yet.', {
      exact: true,
    }),
  ).toBeVisible();
  const setUp = meter.getByRole('link', { name: 'Set up on-device AI' });
  await expect(setUp).toHaveAttribute('href', '/app/settings?surface=panel#on-device-ai');
  await setUp.click();
  await expect(page).toHaveURL(/\/app\/settings\?surface=panel#on-device-ai$/);
  await expect(
    page.getByRole('banner').getByRole('link', { name: 'Workspace', exact: true }),
  ).toHaveAttribute('href', '/app?surface=panel');
});

test.describe('at 320 px', () => {
  test.use({ viewport: { width: 320, height: 800 } });

  test('the receipt, the explainer and term help wrap with no horizontal scroll', async ({
    page,
  }) => {
    await cloudAnswer(page);
    const record = card(page);
    await record.getByRole('button', { name: 'Explain this answer' }).click();
    await expect(record.locator('.explainer')).toBeVisible();
    await record.getByRole('button', { name: 'What does trust mean?' }).click();
    const popover = page.getByRole('dialog', { name: 'Trust' });
    await expect(popover).toBeVisible();

    const box = await popover.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320);
    expect(box?.width ?? 0).toBeLessThanOrEqual(280);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
