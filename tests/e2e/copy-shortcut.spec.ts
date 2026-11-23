import type { Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// WORK-04: the agent copies the draft "by button or shortcut". The shortcut is Mod+Shift+Enter, from
// anywhere in the Workspace once the draft is done (UI-SPEC §15.1). It must copy exactly as the Copy
// draft button does: the clipboard holds the draft, the record says when, and a draft the check
// flags asks the one "Copy anyway" first. Answers and drafts come from the labeled scripted adapter.
const KETTLE = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const TICKET = 'Kettle arrived broken\nHi, my new kettle arrived cracked. Order NW-20417.';
// Nothing for the draft check to flag.
const CLEAN_DRAFT = [
  'Hi there,',
  '',
  'I’m sorry your kettle arrived cracked. We’re checking order NW-20417 now.',
  '',
  'Best regards,',
  'Sam',
].join('\n');
// Two unfilled placeholders and a link the ticket never had.
const FLAGGED_DRAFT = [
  'Hi there,',
  '',
  'We’ll refund [refund amount] once you start the return at https://returns.example/start.',
  '',
  'Best regards,',
  '[your name]',
].join('\n');
const SHORTCUT = 'ControlOrMeta+Shift+Enter';

// The shortcut works from anywhere in the Workspace, so it is pressed with nothing focused.
async function pressShortcutOutsideTheEditor(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(
    page.getByRole('region', { name: 'Draft reply' }).getByRole('textbox', { name: 'Draft reply' }),
  ).not.toBeFocused();
  await page.keyboard.press(SHORTCUT);
}

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('Mod+Shift+Enter copies the finished draft as Copy draft does, and copies nothing while it streams', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      // Six pieces 400 ms apart, so the shortcut can be pressed while the draft streams.
      { task: 'draft', tier: 'cloud', text: CLEAN_DRAFT, chunks: 6, delayMs: 400 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  await expect(editor).toHaveAttribute('aria-busy', 'true');
  await pressShortcutOutsideTheEditor(page);

  await expect(
    card.getByText('Scripted: drafted by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(editor).toHaveValue(CLEAN_DRAFT);
  await expect(card.getByText('Draft check: nothing to flag.', { exact: true })).toBeVisible();
  // The press during the stream copied nothing and recorded nothing.
  expect(await clipboard(page)).toBe('before');
  await expect(card.getByText(/^Copied \d{1,2}:\d{2} [AP]M$/)).toHaveCount(0);

  await pressShortcutOutsideTheEditor(page);
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await clipboard(page)).toBe(CLEAN_DRAFT);
  await expect(card.getByText(/^Copied \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
});

test('on a draft the check flags, Mod+Shift+Enter asks the one Copy anyway first, as the button does', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      { task: 'draft', tier: 'cloud', text: FLAGGED_DRAFT, chunks: 2, delayMs: 50 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(card.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(FLAGGED_DRAFT);
  await expect(card.getByText('Check before you copy', { exact: true })).toBeVisible();
  await page.evaluate(() => navigator.clipboard.writeText('before'));

  await pressShortcutOutsideTheEditor(page);
  await expect(
    card.getByText(
      'This draft has 2 unfilled placeholders and 1 link, email or phone number that isn’t in the ticket. Copy it anyway?',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: 'Copy anyway' })).toBeFocused();
  expect(await clipboard(page)).toBe('before');
  await page.keyboard.press('Enter');
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await clipboard(page)).toBe(FLAGGED_DRAFT);
  await expect(card.getByText(/^Copied \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
});
