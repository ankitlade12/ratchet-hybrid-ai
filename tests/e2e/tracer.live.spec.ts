import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The D-34 tracer, live: vite dev on 5174, the real cloud through this machine's App Check debug
// token (served by /local-secrets.js; this spec never reads it), and a fake Nano that is available
// and streams a valid, grounded triage answer through the SDK's on-device branch. Empty fields are
// grounded in any ticket. Four damaged-item tickets: the first two leave the example vote without a
// majority, and from the third the bank's similar past tickets agree with Nano, so Confirm adds a
// trust outcome. It costs four cloud triage calls, well under a cent.
const NANO_ANSWER = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
});
test.use({
  nano: { availability: 'available', chunks: NANO_ANSWER.match(/.{1,16}/gs) ?? [], delayMs: 5 },
});

const TICKETS = [
  'Desk lamp arrived broken\nHello, the desk lamp I ordered arrived today with its glass shade cracked and the base dented. The box was crushed on one side. Can you send a replacement?',
  'Mug set arrived broken\nHi, my mug set arrived this morning and two of the four mugs were cracked and chipped inside the box. Please help me get them replaced.',
  'Tent arrived damaged\nHello, the camping tent I ordered arrived with a cracked pole and a torn bag. The box was damaged when it came. I would like a replacement.',
  'Kettle arrived broken\nHi, my new kettle arrived today with a cracked lid and a dented side. The box looked crushed. Could you replace it?',
];

// The example bank's size, read from the app's own IndexedDB after the app has opened it.
function bankSize(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('examples').objectStore('examples').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => {
            db.close();
            reject(count.error);
          };
        };
      }),
  );
}

// Each trust record's field group and outcome count (n is the ring's length within the 200 window).
function trustRecords(page: Page): Promise<{ group: string; key: string; n: number }[]> {
  return page.evaluate(
    () =>
      new Promise<{ group: string; key: string; n: number }[]>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('trust').objectStore('trust').getAll();
          all.onsuccess = () => {
            db.close();
            resolve(
              all.result.map(
                (record: {
                  fieldGroup: string;
                  versionKey: string;
                  state: { ring: unknown[] };
                }) => ({
                  group: record.fieldGroup,
                  key: record.versionKey,
                  n: Math.min(record.state.ring.length, 200),
                }),
              ),
            );
          };
          all.onerror = () => {
            db.close();
            reject(all.error);
          };
        };
      }),
  );
}

// Milliseconds from the Triage click to the first category chip, measured in the page.
async function watchCategoryChip(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window as unknown as { __chipAt: number | null; __clickAt: number | null };
    state.__chipAt = null;
    state.__clickAt = null;
    const observer = new MutationObserver(() => {
      if (state.__chipAt === null && document.querySelector('.chip-category:not(.is-skeleton)')) {
        state.__chipAt = performance.now();
        observer.disconnect();
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    document.addEventListener(
      'click',
      () => {
        state.__clickAt ??= performance.now();
      },
      { capture: true, once: true },
    );
  });
}

function categoryChipMs(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const state = window as unknown as { __chipAt: number | null; __clickAt: number | null };
    return state.__chipAt === null || state.__clickAt === null
      ? null
      : Math.round(state.__chipAt - state.__clickAt);
  });
}

test('@live a pasted ticket streams its category, shows its receipt, and Confirm grows the bank and trust', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('/app');
  const field = page.getByLabel('Ticket text');
  await expect(field).toBeVisible();
  const card = page.getByRole('region', { name: 'Triage' });
  const timings: (number | null)[] = [];

  for (const [index, ticket] of TICKETS.entries()) {
    await field.fill(ticket);
    await watchCategoryChip(page);
    await page.getByRole('button', { name: /^Triage ticket/ }).click();
    await expect(card.getByText('Answered by Gemini in the cloud', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      card.getByText('Text sent to the cloud for triage', { exact: true }),
    ).toBeVisible();
    await expect(card.getByText(/^Why the cloud: /)).toBeVisible();
    timings.push(await categoryChipMs(page));
    await card.getByRole('button', { name: 'Confirm triage' }).click();
    await expect(card.getByText(/^Confirmed \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
    await expect.poll(() => bankSize(page)).toBe(index + 1);
  }

  // Remote Config's background fetch landed: trust_tau now reads as set remotely (research A4).
  // The dev-only debug global exposes source tags, never values.
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as {
                __ratchetDebug?: { policySources(): Record<string, string> };
              }
            ).__ratchetDebug?.policySources().trust_tau,
        ),
      { timeout: 20_000 },
    )
    .toBe('remote');

  const triage = (await trustRecords(page)).filter((record) => record.group === 'triage');
  expect(triage).toHaveLength(1);
  expect(triage[0]?.n ?? 0).toBeGreaterThanOrEqual(1);
  // Cloud time from the Triage click to the first category chip, for the plan's SUMMARY.
  console.log(
    `tracer: cloud category chip after ${timings.join(', ')} ms; triage n ${triage[0]?.n}`,
  );
});
