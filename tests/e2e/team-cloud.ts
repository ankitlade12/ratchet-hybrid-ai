import type { Page } from '@playwright/test';
import { draftDone, expect } from './fixtures.ts';

// What the live and deployed team specs share (plan 04-06): a sample copied in the cloud after the
// dwell, the dashboard's reviewed count read as a number, and the wait for room in the UTC hour.
// Not a spec file: it registers no test.

// A Copy at least this long after the draft finished counts as a review (D-19, D-23: MIN_DWELL_MS).
const DWELL_MS = 5_500;

// Opens a sample through its deep link (the front door's chips do the same), waits for the cloud's
// answer and draft, lets the dwell pass and copies the draft. The one "Copy anyway" a placeholder
// asks for is taken.
export async function copySample(page: Page, sample: string): Promise<void> {
  await page.goto(`/app?sample=${sample}`);
  const draft = page.getByRole('region', { name: 'Draft reply' });
  await expect(draft.getByText('Drafted by Gemini in the cloud', { exact: true })).toBeVisible({
    timeout: 90_000,
  });
  await draftDone(page, 90_000);
  await page.waitForTimeout(DWELL_MS);
  await draft.getByRole('button', { name: /^Copy draft/ }).click();
  const anyway = draft.getByRole('button', { name: 'Copy anyway' });
  if (await anyway.isVisible()) await anyway.click();
  await expect(draft.getByRole('button', { name: 'Copied' })).toBeVisible();
}

// The dashboard's reviewed tickets for the range it shows: the number in the count record's title,
// 0 for the empty card, and null while the page is still loading its counts.
export async function reviewedCount(page: Page): Promise<number | null> {
  const main = page.getByRole('main');
  const title = main
    .locator('.count-record')
    .getByRole('heading', { name: /^[\d,]+ reviewed tickets?$/ });
  if ((await title.count()) > 0) {
    const text = (await title.first().textContent()) ?? '';
    return Number(text.replace(/\D/g, ''));
  }
  const empty = main.getByRole('region', { name: /^No reviewed tickets in the last \d+ days$/ });
  return (await empty.count()) > 0 ? 0 : null;
}

const HOUR_MS = 3_600_000;

// Waits until at least `minutes` remain in the current UTC hour, so two copies made one after the
// other land in the same hour documents (the first creates them, the second updates them).
export async function untilRoomInTheHour(page: Page, minutes: number): Promise<number> {
  const left = HOUR_MS - (Date.now() % HOUR_MS);
  if (left < minutes * 60_000) {
    console.log(`waiting ${Math.ceil(left / 1000)} s for the next UTC hour`);
    await page.waitForTimeout(left + 5_000);
  }
  return new Date().getUTCHours();
}
