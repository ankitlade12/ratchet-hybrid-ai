import type { Page } from '@playwright/test';
import { draftDone, expect, judgeToken, test } from './fixtures.ts';

// @deployed: a judge's path on the deployed site (D-33, D-10, APP-02, ONB-03), run with
// `npm run test:ui:cloud`. The Playwright browser has no Nano: the fixture's fake LanguageModel
// reports unavailable, so no real model is ever touched. The harness reads this machine's App Check
// debug token when the test runs (judgeToken) and types it into Settings → Judge access, as a judge
// pastes theirs; then it triages the missing-order sample in the cloud, reads the draft, copies it
// and regenerates once, for a few cents under the standing 25 USD-capped approval.
// The token never reaches a file, a log, a screenshot, a trace or an assertion message: the live
// config records nothing (trace, video and screenshots off), the token goes only into a password
// field that saving clears, and every check on it reports a count of matches, never text
// (Research Pitfall 2, T-03-43).

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// "No part of the token": none of its 8-character windows appears.
function windows(token: string): string[] {
  const size = Math.min(8, token.length);
  return Array.from({ length: token.length - size + 1 }, (_, at) => token.slice(at, at + size));
}

function leaks(texts: readonly string[], token: string): number {
  const parts = windows(token);
  return texts.filter((text) => parts.some((part) => text.includes(part))).length;
}

// The page's whole text, hidden parts included, and every input's and text area's value.
function pageTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    document.body.textContent ?? '',
    ...[
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
    ].map((field) => field.value),
  ]);
}

test('@deployed a judge without Nano adds the judge token, triages the missing-order ticket in the cloud, copies its draft and regenerates once', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const token = judgeToken();
  expect(token.length, 'an App Check debug token for the web app on this machine').toBeGreaterThan(
    0,
  );
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  page.on('pageerror', (error) => logged.push(`${error.name}: ${error.message}`));

  // Settings → Judge access: the token into the password field, then Save token and reload. A
  // failure here leaves the page blank and reports no detail, so no message or failure snapshot
  // can hold the token.
  await page.goto('/app/settings');
  const field = page.getByLabel('Judge token');
  await expect(field).toHaveAttribute('type', 'password');
  try {
    await field.fill(token);
    await page.getByRole('button', { name: 'Save token and reload' }).click();
    await expect(page.getByText('A judge token is in use.', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
  } catch {
    await page.goto('about:blank').catch(() => undefined);
    throw new Error('Saving the judge token in Settings did not finish.');
  }
  await expect(page.getByLabel('Judge token')).toHaveCount(0);
  expect(leaks(await pageTexts(page), token), 'token parts in Settings after the reload').toBe(0);

  // The missing-order sample, triaged in the cloud: R14 and Order ID "Not in ticket".
  await page.goto('/app');
  await page.getByRole('button', { name: /^Still waiting on my tent/ }).click();
  const record = page.getByRole('region', { name: 'Triage' });
  await expect(record.getByText('Answered by Gemini in the cloud', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    record.getByText('Why the cloud: Nano isn’t available in this browser', { exact: true }),
  ).toBeVisible();
  await expect(record.getByRole('button', { name: /^Order ID: Not in ticket\./ })).toBeVisible();

  // The draft streams from the cloud, asks for the order number and signs off with [your name].
  const draft = page.getByRole('region', { name: 'Draft reply' });
  await expect(draft.getByText('Drafted by Gemini in the cloud', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await draftDone(page, 60_000);
  const editor = draft.getByRole('textbox', { name: 'Draft reply' });
  const text = await editor.inputValue();
  expect(text).toMatch(/order number/i);
  expect(text.trimEnd().split('\n').at(-1)?.trim()).toBe('[your name]');

  // Copy: a placeholder still to fill asks for the one "Copy anyway"; the clipboard then holds it.
  await draft.getByRole('button', { name: /^Copy draft/ }).click();
  const anyway = draft.getByRole('button', { name: 'Copy anyway' });
  if (await anyway.isVisible()) await anyway.click();
  await expect(draft.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);

  // Regenerate once: the cloud again, and the receipt counts both drafts.
  const regenerate = draft.getByRole('button', { name: 'Regenerate in cloud' });
  await expect(regenerate).not.toHaveAttribute('aria-disabled', 'true');
  await regenerate.click();
  await expect(draft.getByText('Regenerated by Gemini in the cloud', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await draftDone(page, 60_000);
  await expect(
    record.getByText('Text sent to the cloud for triage and 2 drafts', { exact: true }),
  ).toBeVisible();

  // No part of the token anywhere the run can see: the Workspace's text, every field, the console.
  expect(leaks(await pageTexts(page), token), 'token parts in the Workspace').toBe(0);
  expect(leaks(logged, token), 'token parts in the console').toBe(0);
});
