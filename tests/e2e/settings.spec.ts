import type { Page } from '@playwright/test';
import { bankSize, expect, script, test } from './fixtures.ts';

// Settings' example bank and trust controls (UI-SPEC §13 S2 to S5, W18; BANK-03, TRUST-03, APP-02)
// in the test build, driven by the labeled scripted adapter. Each test starts in a fresh profile:
// it fills the example bank by confirming scripted tickets, as an agent would.
const DAMAGED = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const TICKETS = [
  'Kettle arrived cracked\nHi, the kettle I got arrived cracked along the base.',
  'Cracked kettle on arrival\nThe kettle arrived cracked and it leaks water.',
  'Kettle cracked in the box\nMy new kettle arrived with a crack down the side.',
  'Kettle arrived broken\nThe kettle arrived cracked and the lid is broken.',
];
const NEXT = 'Kettle arrived damaged\nMy kettle arrived cracked, please help.';

// Nano and the cloud agree, and the cloud answers after Nano has practiced, so a ticket confirmed
// with three examples in the bank teaches trust.
async function agreeing(page: Page): Promise<void> {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: DAMAGED },
      { task: 'triage', tier: 'cloud', text: DAMAGED, firstDelayMs: 150 },
    ],
  });
}

async function triage(page: Page, text: string): Promise<void> {
  // The paste well gives way to the ticket view; New ticket brings it back (UI-SPEC W4, W5).
  const well = page.getByLabel('Ticket text');
  const next = page.getByRole('button', { name: /^New ticket/ });
  await expect(well.or(next)).toBeVisible();
  if (!(await well.isVisible())) await next.click();
  await well.fill(text);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect(
    card(page).getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
}

function card(page: Page) {
  return page.getByRole('region', { name: 'Triage' });
}

// The status strip's on-device state once the runtime has booted and probed (§15.3).
function onDeviceReady(page: Page) {
  return page.getByRole('link', { name: 'On-device AI ready. Open on-device AI settings' });
}

// Confirms each ticket in turn; `start` is the bank's size before the first (a fresh profile's is
// 0, and the bank can be read only once the app has opened its database).
async function confirmAll(page: Page, texts: readonly string[], start = 0): Promise<void> {
  for (const [index, text] of texts.entries()) {
    await triage(page, text);
    await card(page).getByRole('button', { name: 'Confirm triage' }).click();
    await expect.poll(() => bankSize(page)).toBe(start + index + 1);
  }
}

// How many examples the agent excluded, from the app's own IndexedDB; call it only after the app
// has opened it.
function excludedCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const read = db.transaction('examples').objectStore('examples').getAll();
          read.onsuccess = () => {
            db.close();
            resolve(read.result.filter((entry: { excluded: boolean }) => entry.excluded).length);
          };
          read.onerror = () => {
            db.close();
            reject(read.error);
          };
        };
      }),
  );
}

// How many trust records the app's IndexedDB holds; call it only after the app has opened it.
function trustRecords(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('trust').objectStore('trust').count();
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

test('clearing the example bank: one dialog, nothing left behind, and trust restarts at n=0', async ({
  page,
}) => {
  await agreeing(page);
  await page.goto('/app');
  await confirmAll(page, TICKETS);
  // The fourth ticket had three examples to agree with: Nano's practice counted.
  await expect(
    card(page).getByText('This ticket: Nano matched your final answer.', { exact: true }),
  ).toBeVisible();
  expect(await trustRecords(page)).toBeGreaterThan(0);

  await page.goto('/app/settings');
  // Trust on this device (S2): Nano's counted matches on triage, under this browser's keys.
  const trust = page.getByRole('region', { name: 'Trust on this device' });
  const rows = trust.locator('.trust-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(/^Triage.*practicing: \d+% of 90% \(n=[1-9]\d*\)/);
  await expect(trust).toContainText('Now: Chrome');
  const bank = page.getByRole('region', { name: 'Example bank' });
  await expect(
    bank.getByText('4 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  const trigger = bank.getByRole('button', { name: 'Clear the example bank' });
  const dialog = page.getByRole('dialog', { name: 'Clear the example bank?' });

  // Esc keeps the example bank, and focus goes back to the trigger.
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(
      'This deletes all 4 examples in this browser and resets trust for triage, urgency and drafts to n=0. Tickets go to the cloud until Nano re-proves itself. Other Ratchet tabs and panels on this device update too. This can’t be undone.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Keep the example bank' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(await bankSize(page)).toBe(4);

  await trigger.click();
  await dialog.getByRole('button', { name: 'Clear the example bank' }).click();
  await expect(dialog).toBeHidden();
  await expect(
    bank.getByText('Example bank cleared. Trust restarts at n=0.', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.visually-hidden[role="status"]')).toHaveText(
    'Example bank cleared. Trust restarts at n=0.',
  );
  await expect(
    bank.getByText('0 examples on this device · 0 excluded', { exact: true }),
  ).toBeVisible();
  await expect(
    bank.getByText(
      'The example bank is empty. Tickets join it when you confirm, correct or copy them. Nano needs 3 before it can answer on its own.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-disabled', 'true');
  await expect(bank.getByText('The example bank is already empty.', { exact: true })).toBeVisible();
  expect(await bankSize(page)).toBe(0);
  expect(await trustRecords(page)).toBe(0);
  // Triage and urgency have not practiced; Nano's drafts are learning (n=0), as the draft card says.
  await expect(rows.nth(0)).toContainText('no practice yet (n=0)');
  await expect(rows.nth(1)).toContainText('no practice yet (n=0)');
  await expect(rows.nth(2)).toContainText('Nano’s drafts: learning (n=0)');

  // The Workspace says why trust restarted, and the next answer's meter starts again at n=0.
  await page.goto('/app');
  const notice = page.locator('[data-notice^="notice:"]');
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText(
    'You cleared the example bank, so Ratchet is re-proving Nano on this device (n=0).',
  );
  await expect(notice).toContainText('Until trust is back, the cloud answers and Nano practices.');
  await expect(
    notice.getByRole('button', { name: 'What does re-proving trust mean?' }),
  ).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Dismiss notice' })).toBeVisible();
  await triage(page, NEXT);
  const meter = card(page).getByRole('region', { name: 'Nano’s practice on this device' });
  await expect(
    meter.getByText(
      'Practice restarted after the example bank was cleared (n=0). 21 matches in a row let Nano answer on its own.',
      { exact: true },
    ),
  ).toBeVisible();
});

test('excluding a reviewed ticket from its record card keeps it out, and Settings says by whom', async ({
  page,
}) => {
  await agreeing(page);
  await page.goto('/app');
  await confirmAll(page, TICKETS.slice(0, 1));
  const record = card(page);
  const exclude = record.getByRole('button', { name: 'Exclude from example bank' });
  await expect(exclude).toBeVisible();
  await expect(record.getByRole('button', { name: 'What is the example bank?' })).toBeVisible();

  // The inline confirm puts focus on the safe choice, and Esc takes it.
  await exclude.click();
  await expect(
    record.getByText('Exclude this example? Nano won’t use it again. This can’t be undone.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(record.getByRole('button', { name: 'Keep example' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(exclude).toBeFocused();
  expect(await excludedCount(page)).toBe(0);

  await exclude.click();
  await record.getByRole('button', { name: 'Exclude example' }).click();
  await expect(record.getByText('Kept out of the example bank', { exact: true })).toBeVisible();
  await expect(exclude).toHaveCount(0);
  expect(await excludedCount(page)).toBe(1);
  // The ticket's own log says so, so a reload shows it the same way.
  await page.reload();
  await expect(card(page).getByText('Kept out of the example bank', { exact: true })).toBeVisible();

  await page.goto('/app/settings');
  const bank = page.getByRole('region', { name: 'Example bank' });
  await expect(
    bank.getByText('1 example on this device · 1 excluded', { exact: true }),
  ).toBeVisible();
  const row = bank.getByRole('listitem', { name: 'Damaged item' });
  await expect(row.getByText('Cloud answer', { exact: true })).toBeVisible();
  await expect(row.getByText('Excluded', { exact: true })).toBeVisible();
  await expect(row.getByText('by you', { exact: true })).toBeVisible();
  await expect(row.getByText('not used yet', { exact: true })).toBeVisible();
  await expect(row).toContainText('Kettle arrived cracked');
  // The row prints the ticket's own text, which Chrome's "Always translate" must never send to
  // Google (security audit N-9 for the Workspace; Phase 4 review CR-02 for Settings).
  await expect(row.getByText(/Kettle arrived cracked/)).toHaveAttribute('translate', 'no');
  // Exclusion is sticky: an excluded row has no action.
  await expect(row.getByRole('button', { name: 'Exclude example' })).toHaveCount(0);
});

// E11: an exclusion the store couldn't write gives way to the button and its note; focus goes back
// to the button, never to the page (code review B WR-10).
test('an exclusion that couldn’t be written leaves focus on Exclude, beside its note', async ({
  page,
}) => {
  await agreeing(page);
  await page.goto('/app');
  await confirmAll(page, TICKETS.slice(0, 1));
  const record = card(page);
  const exclude = record.getByRole('button', { name: 'Exclude from example bank' });
  await expect(exclude).toBeVisible();
  // The examples store refuses the write, as a full or failing disk would.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      ...args: [unknown, IDBValidKey?]
    ) {
      if (this.name === 'examples') throw new DOMException('The write failed.', 'UnknownError');
      return put.apply(this, args);
    };
  });
  await exclude.click();
  await record.getByRole('button', { name: 'Exclude example' }).click();
  const failed = 'Ratchet couldn’t remove this example. It’s still in the example bank.';
  await expect(record.getByText(failed, { exact: true })).toBeVisible();
  await expect(exclude).toBeFocused();

  // The same in Settings' example bank list, whose store refuses the write too.
  await page.goto('/app/settings');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      ...args: [unknown, IDBValidKey?]
    ) {
      if (this.name === 'examples') throw new DOMException('The write failed.', 'UnknownError');
      return put.apply(this, args);
    };
  });
  const row = page
    .getByRole('region', { name: 'Example bank' })
    .getByRole('listitem', { name: 'Damaged item' });
  const action = row.getByRole('button', { name: 'Exclude example' });
  await action.click();
  await row.getByRole('button', { name: 'Exclude example' }).click();
  await expect(row.getByText(failed, { exact: true })).toBeVisible();
  await expect(action).toBeFocused();
});

test('a new Chrome version restarts trust with a notice that stays until dismissed, and then for good', async ({
  page,
}) => {
  await agreeing(page);
  await page.goto('/app');
  // The paste well shows before the app has booted; the strip's ready state means it has opened
  // its database and kept this browser's version-key parts. Make the kept ones an older Chrome.
  await expect(onDeviceReady(page)).toBeVisible();
  const major = await page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('meta', 'readwrite');
          const store = tx.objectStore('meta');
          const read = store.get('versionKeys:lastSeen');
          let current = '';
          read.onsuccess = () => {
            const kept = read.result.value as Record<string, { chromeMajor: string }>;
            current = kept.triage?.chromeMajor ?? '';
            for (const parts of Object.values(kept)) parts.chromeMajor = '100';
            store.put({ key: 'versionKeys:lastSeen', value: kept });
          };
          tx.oncomplete = () => {
            db.close();
            resolve(current);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  expect(major).toMatch(/^\d+$/);

  await page.reload();
  const notice = page.locator('[data-notice^="notice:"]');
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText(
    `Chrome updated to ${major}, so Ratchet is re-proving Nano on this device (n=0).`,
  );
  await expect(notice).toContainText('Until trust is back, the cloud answers and Nano practices.');
  await expect(
    notice.getByRole('button', { name: 'What does re-proving trust mean?' }),
  ).toBeVisible();
  await notice.getByRole('button', { name: 'Dismiss notice' }).click();
  await expect(notice).toHaveCount(0);

  await page.reload();
  await expect(onDeviceReady(page)).toBeVisible();
  await expect(page.locator('[data-notice^="notice:"]')).toHaveCount(0);
});

// The strip's on-device link names #on-device-ai. On Settings itself the router pushes the URL with
// no jump of the browser's own, so the page scrolls to the section (code review B IN-10).
test('on Settings, the strip’s on-device link brings On-device AI into view', async ({ page }) => {
  await agreeing(page);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/app/settings');
  const section = page.locator('#on-device-ai');
  await expect(onDeviceReady(page)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(section).not.toBeInViewport();
  // From the keyboard, so nothing scrolls the strip back into view on the way.
  await onDeviceReady(page).evaluate((link: HTMLElement) => link.focus({ preventScroll: true }));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/app\/settings#on-device-ai$/);
  await expect(section).toBeInViewport();
});

// "Show 50 more" goes as the last page loads; focus moves to the first row it showed, never to the
// page (code review B IN-13).
test('Show 50 more moves focus to the first row it showed', async ({ page }) => {
  await agreeing(page);
  await page.goto('/app/settings');
  await expect(onDeviceReady(page)).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ratchet');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('examples', 'readwrite');
    for (let index = 0; index < 52; index += 1) {
      tx.objectStore('examples').put({
        id: `seed-${index}`,
        ticketId: `seed-${index}`,
        task: 'triage',
        inputText: `Kettle arrived cracked, number ${index}`,
        output: {
          category: 'damaged_item',
          urgency: 'medium',
          sentiment: 'negative',
          order_id: '',
          product: 'kettle',
          customer_name: '',
          amount: '',
        },
        source: 'agent',
        createdAt: index,
        uses: 0,
        agreeCount: 0,
        disagreeCount: 0,
        excluded: false,
        version: 'v1',
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  const rows = page.getByRole('list', { name: 'Examples, newest first' }).getByRole('listitem');
  await expect(rows).toHaveCount(50);
  const more = page.getByRole('button', { name: 'Show 50 more' });
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(52);
  await expect(more).toHaveCount(0);
  await expect(rows.nth(50)).toBeFocused();
});

test('How Ratchet decides reads the policy as sentences, each tagged with where it came from, and names no model ID', async ({
  page,
}) => {
  await agreeing(page);
  await page.goto('/app/settings');
  const policy = page.getByRole('region', { name: 'How Ratchet decides' });
  const rows = policy.locator('.policy-row');
  await expect(rows).toHaveCount(8);
  const sentences = [
    'Trust needed to answer on device: 90%',
    'Trust is based on your last 200 reviewed tickets',
    'Cloud double-checks: about 1 in 5 on-device answers',
    'Nano answers on its own once the example bank holds 3 tickets',
    'If the cloud takes longer than 8 s, Ratchet shows the on-device answer, unverified',
    'A draft counts as heavily edited when more than 30% of its words change',
    'Cloud model: Gemini 3.8 Flash',
    'On-device answers: allowed',
  ];
  for (const [index, sentence] of sentences.entries()) {
    await expect(rows.nth(index)).toContainText(sentence);
    await expect(rows.nth(index).locator('.policy-row-source')).toHaveText('built-in default');
  }
  await expect(policy).toContainText(
    'Read-only. Ratchet sets these remotely and keeps each within built-in limits.',
  );
  // Every word on the page, the term help's included.
  expect((await page.locator('main').textContent()) ?? '').not.toMatch(
    /gemini-\d|\bLOW\b|day0|p2-2026/,
  );
});

test('the page title stands a step above its section titles: 24 px over 18 px, both 600 (W6)', async ({
  page,
}) => {
  await agreeing(page);
  await page.goto('/app/settings');
  const type = (locator: ReturnType<Page['locator']>) =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.fontSize, style.fontWeight];
    });
  expect(await type(page.getByRole('heading', { name: 'Settings', level: 1 }))).toEqual([
    '24px',
    '600',
  ]);
  // Every section title, once the sections have drawn: On-device AI to This build.
  await expect(page.getByRole('heading', { name: 'This build', level: 2 })).toBeVisible();
  const titles = await page.locator('main .card-title').all();
  expect(titles.length).toBeGreaterThanOrEqual(6);
  for (const title of titles) expect(await type(title)).toEqual(['18px', '600']);
});

// The judge token (S4; APP-02, D-28, T-03-31) through the live boot, where the real App Check SDK
// starts in debug mode with it. Nothing here reaches Google: every request off this machine is
// refused and the service worker is blocked. The token is made up: no project has registered it.
test.describe('judge access', () => {
  const FAKE = '6f1c2a9e-4b7d-4c3a-9e21-7d5b8c0a1f3e';
  // Any 8-character run of the token counts as the token (Phase 1 decision 126).
  const leaks = (text: string) =>
    Array.from({ length: FAKE.length - 7 }, (_, at) => FAKE.slice(at, at + 8)).some((run) =>
      text.includes(run),
    );

  test.use({ serviceWorkers: 'block' });
  test.beforeEach(async ({ context }) => {
    await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => route.abort());
  });

  test('a judge pastes a token: it is checked, saved, applied before App Check, and never shown or logged', async ({
    page,
  }) => {
    const lines: string[] = [];
    page.on('console', (message) => lines.push(message.text()));
    await page.goto('/app/settings');
    const judge = page.getByRole('region', { name: 'Judge access' });
    const field = judge.getByLabel('Judge token');
    await expect(field).toHaveAttribute('type', 'password');
    await expect(field).toHaveAttribute('autocomplete', 'off');
    await expect(field).toHaveAttribute('spellcheck', 'false');
    await expect(field).toHaveAttribute('autocapitalize', 'off');
    const save = judge.getByRole('button', { name: 'Save token and reload' });
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(judge.getByText('Paste a token first.', { exact: true })).toBeVisible();

    await field.fill('not-a-token');
    await save.click();
    await expect(
      judge.getByText('This doesn’t look like a judge token. Check it and paste it again.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(await page.evaluate(() => localStorage.getItem('ratchet:judge-token'))).toBeNull();

    await field.fill(FAKE);
    await Promise.all([page.waitForEvent('load'), save.click()]);
    await expect(judge.getByText('A judge token is in use.', { exact: true })).toBeVisible();
    await expect(judge.getByRole('button', { name: 'Remove token and reload' })).toBeVisible();
    await expect(judge.getByLabel('Judge token')).toHaveCount(0);
    // The live boot handed it to App Check: the SDK runs in debug mode with it.
    await expect
      .poll(() =>
        page.evaluate(
          (token) => Reflect.get(globalThis, 'FIREBASE_APPCHECK_DEBUG_TOKEN') === token,
          FAKE,
        ),
      )
      .toBe(true);
    // ...and printed its debug-token line, which the filter dropped.
    await page.waitForTimeout(500);
    expect(leaks(await page.evaluate(() => document.documentElement.outerHTML))).toBe(false);
    const values = await page.evaluate(() =>
      [...document.querySelectorAll('input, textarea')].map(
        (element) => (element as HTMLInputElement).value,
      ),
    );
    expect(values.some(leaks)).toBe(false);
    expect(lines.filter(leaks)).toEqual([]);
    expect(lines.some((line) => line.startsWith('Firebase App Check debug token:'))).toBe(false);

    await Promise.all([
      page.waitForEvent('load'),
      judge.getByRole('button', { name: 'Remove token and reload' }).click(),
    ]);
    await expect(judge.getByLabel('Judge token')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('ratchet:judge-token'))).toBeNull();
    expect(lines.filter(leaks)).toEqual([]);
  });
});
