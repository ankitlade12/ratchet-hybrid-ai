import type { BrowserContext, Page } from '@playwright/test';
import { draftDone, expect, fakeNanoCreates, test } from './fixtures.ts';

// The warm-up on open (D-16, ROUTE-09) in the test build without a script: the live adapter runs,
// and so does the SDK's real on-device branch, against the fixture's fake LanguageModel, which
// streams one short answer 600 ms after each call starts. Nothing here reaches Google: every
// request off this machine is refused, and the service worker is blocked so the routes see every
// request. Real Nano's cold and warm times are measured in plan 03-14's live check, not here: this
// Chrome has no Nano, so these timings are the fake's.
const ANSWER = JSON.stringify({
  category: 'shipping_delay',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
});
const FAKE_DELAY_MS = 600;
const TICKET = 'Question about my order\nHi, when will my order ship?';

type WarmUp = { coldMs: number; warmFirstTextMs: number | null; at: number };

async function stayOnDevice(context: BrowserContext): Promise<void> {
  await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => route.abort());
}

// The status strip's on-device state, as its link is named (§15.3).
function stripState(page: Page, state: string) {
  return page.getByRole('link', { name: `${state}. Open on-device AI settings` });
}

// warmup:last from the app's own IndexedDB; call it only after the app has opened the database.
function warmUp(page: Page): Promise<WarmUp | undefined> {
  return page.evaluate(
    () =>
      new Promise<WarmUp | undefined>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const read = db.transaction('meta').objectStore('meta').get('warmup:last');
          read.onsuccess = () => {
            db.close();
            resolve((read.result as { value?: WarmUp } | undefined)?.value);
          };
          read.onerror = () => {
            db.close();
            reject(read.error);
          };
        };
      }),
  );
}

test.use({
  serviceWorkers: 'block',
  nano: { availability: 'available', chunks: [ANSWER], delayMs: FAKE_DELAY_MS },
});
test.beforeEach(async ({ context }) => {
  await stayOnDevice(context);
});

test('opening the Workspace warms Nano visibly, then reads ready, and keeps the warm-up’s time', async ({
  page,
}) => {
  await page.goto('/app');
  await expect(stripState(page, 'Warming up on-device AI…')).toBeVisible();
  await expect(stripState(page, 'On-device AI ready')).toBeVisible();
  await expect(stripState(page, 'Warming up on-device AI…')).toHaveCount(0);
  // The warm-up is no card in the Workspace (O3 belongs to the strip).
  await expect(page.getByRole('region', { name: 'Warming up on-device AI' })).toHaveCount(0);

  await expect.poll(() => warmUp(page)).toMatchObject({ warmFirstTextMs: null });
  const record = await warmUp(page);
  expect(record?.coldMs).toBeGreaterThanOrEqual(FAKE_DELAY_MS - 50);
  // One session, through the SDK's on-device branch: the warm-up's.
  expect(await fakeNanoCreates(page)).toBe(1);
});

test('the next triage’s first text completes the record, and Settings shows the last warm-up', async ({
  page,
}) => {
  await page.goto('/app');
  await expect(stripState(page, 'On-device AI ready')).toBeVisible();
  await expect.poll(() => warmUp(page)).toMatchObject({ warmFirstTextMs: null });

  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect
    .poll(async () => (await warmUp(page))?.warmFirstTextMs ?? null, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(FAKE_DELAY_MS - 50);
  // One session per call through the SDK's on-device branch: the warm-up's, the triage's, and the
  // draft's, which has a model of its own (plan 03-12). The refused cloud call answers only at its
  // 8 s deadline, so Nano's answer and its draft come after that.
  await draftDone(page, 20_000);
  expect(await fakeNanoCreates(page)).toBe(3);

  // The same page's runtime: Settings reads the record, with no second warm-up.
  await stripState(page, 'On-device AI ready').click();
  await expect(page).toHaveURL(/\/app\/settings#on-device-ai$/);
  const section = page.getByRole('region', { name: 'On-device AI' });
  await expect(
    section.getByText('Gemini Nano runs on this device.', { exact: true }),
  ).toBeVisible();
  await expect(
    section.getByText(/^Last warm-up: \d+(\.\d)? s cold, \d+(\.\d)? s warm\.$/),
  ).toBeVisible();
  // The live time to category (user decision, 2026-11-22): the triage's one on-device answer.
  await expect(
    section.getByText(/^Time to category: \d+\.\d s on the last on-device answer\.$/),
  ).toBeVisible();
});

test('before any on-device answer, Settings shows no time to category', async ({ page }) => {
  await page.goto('/app/settings');
  const section = page.getByRole('region', { name: 'On-device AI' });
  await expect(
    section.getByText('Gemini Nano runs on this device.', { exact: true }),
  ).toBeVisible();
  await expect(section.getByText(/^Time to category/)).toHaveCount(0);
});
