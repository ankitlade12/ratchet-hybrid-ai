/// <reference types="dom-chromium-ai" />
import { expect, test } from './fixtures.ts';

// The harness end to end: the test build loads in the installed Chrome, and the page sees the
// fixture's fake LanguageModel, so the real Prompt API was never reachable.
test('the test build renders with the fake Prompt API in place', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/^Ratchet/);
  await expect(page.locator('#app > *').first()).toBeVisible();
  expect(await page.evaluate(() => LanguageModel.availability())).toBe('unavailable');
});
