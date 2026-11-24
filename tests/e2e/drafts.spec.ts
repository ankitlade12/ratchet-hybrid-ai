import type { BrowserContext, Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// The draft reply (WORK-04; D-09, D-11, D-12, D-19; UI-SPEC W11, W12) in the test build: the draft
// starts after the triage answer, streams from the tier that answered into the draft card, the draft
// check flags what to fill in or look at before Copy, and Copy puts it on the clipboard. Answers and
// drafts come from the labeled scripted adapter (D-30); connectivity is Playwright's own offline
// emulation.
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
const CLOUD_DRAFT = [
  'Hi [customer name],',
  '',
  'I’m sorry your kettle arrived cracked. We’re checking order NW-20417 now.',
  '',
  'Best regards,',
  '[your name]',
].join('\n');
// A draft with nothing for the draft check to flag (D-12).
const CLEAN_DRAFT = [
  'Hi there,',
  '',
  'I’m sorry your kettle arrived cracked. We’re checking order NW-20417 now.',
  '',
  'Best regards,',
  'Sam',
].join('\n');
// A draft with two unfilled placeholders and a link the ticket never had (Pitfall 10).
const FLAGGED_DRAFT = [
  'Hi there,',
  '',
  'We’ll refund [refund amount] once you start the return at https://returns.example/start.',
  '',
  'Best regards,',
  '[your name]',
].join('\n');
const DEVICE_DRAFT = [
  'Hello [customer name],',
  '',
  'Thanks for letting us know about the two charges. Could you share the order number?',
  '',
  '[your name]',
].join('\n');

// The current tab's ticket row, read from the app's own IndexedDB; call it only after the app has
// opened the database, so this never creates an empty one.
function storedRow(page: Page): Promise<Record<string, unknown> | undefined> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['meta', 'tickets']);
          const current = tx.objectStore('meta').get('current:tab');
          current.onsuccess = () => {
            const id = (current.result as { value?: string } | undefined)?.value;
            if (id === undefined) {
              db.close();
              resolve(undefined);
              return;
            }
            const row = tx.objectStore('tickets').get(id);
            row.onsuccess = () => {
              db.close();
              resolve(row.result as Record<string, unknown> | undefined);
            };
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
}

// The text the draft editor has selected.
function selectedText(page: Page): Promise<string> {
  return page
    .getByRole('region', { name: 'Draft reply' })
    .getByRole('textbox', { name: 'Draft reply' })
    .evaluate((area: HTMLTextAreaElement) =>
      area.value.slice(area.selectionStart, area.selectionEnd),
    );
}

// The app shell and every chunk are precached once the service worker is active.
async function installOffline(page: Page, context: BrowserContext): Promise<void> {
  await page.goto('/app');
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
}

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('a cloud-answered ticket’s draft streams from the cloud, then Copy puts it on the clipboard', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      // Six pieces 300 ms apart, slow enough to see the draft stream.
      { task: 'draft', tier: 'cloud', text: CLEAN_DRAFT, chunks: 6, delayMs: 300 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(
    card.getByText('Scripted: Gemini is drafting in the cloud…', { exact: true }),
  ).toBeVisible();
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await expect(editor).toHaveAttribute('aria-busy', 'true');
  await expect(editor).toHaveAttribute('readonly', '');
  const copy = card.getByRole('button', { name: /^Copy draft/ });
  await expect(copy).toHaveAttribute('aria-disabled', 'true');
  await expect(card.getByText('Wait for the draft to finish.', { exact: true })).toBeVisible();

  await expect(
    card.getByText('Scripted: drafted by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(editor).toHaveValue(CLEAN_DRAFT);
  await expect(editor).not.toHaveAttribute('aria-busy', 'true');
  await expect(editor).toBeEditable();
  await expect(copy).not.toHaveAttribute('aria-disabled', 'true');
  // Nothing to fill in and no link, address or number the ticket lacks (UI-SPEC §18 empty).
  await expect(card.getByText('Draft check: nothing to flag.', { exact: true })).toBeVisible();
  // The triage receipt names the draft among the sends (D-21).
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text sent to the cloud for triage and the draft', { exact: true }),
  ).toBeVisible();

  await copy.click();
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CLEAN_DRAFT);
  await expect(card.getByText(/^Copied \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  // After 2 s the button reads Copy draft again.
  await expect(card.getByRole('button', { name: /^Copy draft/ })).toBeVisible({ timeout: 4_000 });
});

// §15.4: the same message said again after 5 s reaches the screen reader again: the polite region
// gets a new node with it, where writing the same text into the same node would change nothing
// (code review B WR-07).
test('a second Copy, 5 s after the first, says “Draft copied.” again in the polite region', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      { task: 'draft', tier: 'cloud', text: CLEAN_DRAFT, chunks: 2, delayMs: 50 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  const copy = card.getByRole('button', { name: /^Copy draft/ });
  await expect(copy).not.toHaveAttribute('aria-disabled', 'true');
  // Each change to the region, as the text it reads after the change: a message written into the
  // region again with nothing changed is no change at all.
  await page.evaluate(() => {
    const changes: string[] = [];
    Object.assign(window, { __politeChanges: changes });
    const region = document.querySelector('.visually-hidden[role="status"]');
    if (region === null) throw new Error('no polite region');
    new MutationObserver(() => changes.push(region.textContent ?? '')).observe(region, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  const said = () =>
    page.evaluate(() =>
      ((window as { __politeChanges?: string[] }).__politeChanges ?? []).filter(
        (text) => text === 'Draft copied.',
      ),
    );

  await copy.click();
  await expect.poll(said).toEqual(['Draft copied.']);
  await page.waitForTimeout(5_200);
  await card.getByRole('button', { name: /^Copy draft/ }).click();
  await expect.poll(said).toEqual(['Draft copied.', 'Draft copied.']);
});

// R1 under a tall record (finish verdict 2's remedy, the end-of-phase fix round): a cloud answer's
// practice meter makes the record taller. In the record column the meter's whisker sits beside its
// title, and when the Copy row would leave the viewport the editor shrinks to its minimum, the
// greeting and the first sentence in whole lines, and scrolls inside. At 1280 × 834 with the test
// band, the room the deployed page has at 1280 × 800, Copy draft and the check list are in view at
// the top of the page and no line of the draft is cut. With the band at 1280 × 800 the editor keeps
// that minimum and the row follows it in the page's flow, covering none of it (UI-SPEC A16: nothing
// sticks over the draft).
for (const height of [834, 800]) {
  test(`in a 1280 × ${height} tab under a tall record, the editor fits in whole lines above its Copy row (R1)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height });
    await script(page, {
      availability: 'available',
      calls: [
        { task: 'triage', tier: 'device', text: KETTLE },
        { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
        { task: 'draft', tier: 'cloud', text: CLOUD_DRAFT, chunks: 2, delayMs: 50 },
      ],
    });
    await page.goto('/app');
    await page.getByLabel('Ticket text').fill(TICKET);
    await page.getByRole('button', { name: /^Triage ticket/ }).click();
    const card = page.getByRole('region', { name: 'Draft reply' });
    const copy = card.getByRole('button', { name: /^Copy draft/ });
    await expect(copy).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
    await expect(
      page.getByRole('region', { name: 'Triage' }).locator('.practice-meter'),
    ).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));

    const editor = card.getByRole('textbox', { name: 'Draft reply' });
    const row = card.locator('.draft-copy-row');
    const clear = async () => {
      const [editorBox, rowBox] = await Promise.all([editor.boundingBox(), row.boundingBox()]);
      expect((editorBox?.y ?? 0) + (editorBox?.height ?? 0)).toBeLessThanOrEqual(rowBox?.y ?? 0);
    };
    // The fit: whole lines, at least the greeting and the first sentence, opened at the greeting;
    // under the last line only the next line's leading, where no letter starts.
    await expect(card.locator('.draft-editor-box')).toHaveAttribute('data-fit');
    const fit = await editor.evaluate((element) => {
      const style = getComputedStyle(element);
      const px = (value: string) => Number.parseFloat(value);
      const line = px(style.lineHeight);
      const inside =
        element.getBoundingClientRect().height -
        px(style.borderTopWidth) -
        px(style.paddingTop) -
        px(style.borderBottomWidth);
      return {
        lines: Math.floor(inside / line),
        peek: inside - Math.floor(inside / line) * line,
        leading: (line - px(style.fontSize)) / 2,
        scrollTop: element.scrollTop,
      };
    });
    expect(fit.lines).toBeGreaterThanOrEqual(4);
    expect(fit.peek).toBeLessThanOrEqual(fit.leading + 0.01);
    expect(fit.scrollTop).toBe(0);
    expect(await row.evaluate((element) => getComputedStyle(element).position)).toBe('static');
    await clear();

    if (height === 834) {
      await expect(card.getByText('Check before you copy', { exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(copy).toBeInViewport({ ratio: 1 });
    } else {
      // A few pixels short with the band: the page scrolls to the row, under the whole editor.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(copy).toBeInViewport({ ratio: 1 });
      await clear();
    }
  });
}

test('offline, a device-answered ticket drafts on the device', async ({ page, context }) => {
  await script(page, {
    availability: 'available',
    calls: [
      {
        task: 'triage',
        tier: 'device',
        text: JSON.stringify({
          category: 'billing_charge',
          urgency: 'medium',
          sentiment: 'negative',
          order_id: '',
          product: 'Alder Camp Stove',
          customer_name: 'Grace Whitfield',
          amount: '$89.00',
        }),
        chunks: 3,
        delayMs: 50,
      },
      { task: 'draft', tier: 'device', text: DEVICE_DRAFT, chunks: 5, delayMs: 300 },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(
    card.getByText('Scripted: Nano is drafting on this device…', { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText('Scripted: drafted by Nano on this device', { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(DEVICE_DRAFT);
  // The device draft sent nothing: the triage receipt still says the text stayed here.
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text stayed on this device; it will be checked in the cloud when you reconnect', {
        exact: true,
      }),
  ).toBeVisible();
});

// D-44 (code review B WR-05): a page that booted offline, whose App Check never answers once it is
// back online, says "Cloud blocked" in the strip; Regenerate is off with the same reason, so no
// draft is written ahead for a request App Check would refuse.
test('after an offline boot whose App Check never answers, Regenerate is off while the strip says Cloud blocked', async ({
  page,
  context,
}) => {
  const stove = JSON.stringify({
    category: 'billing_charge',
    urgency: 'medium',
    sentiment: 'negative',
    order_id: '',
    product: 'Alder Camp Stove',
    customer_name: 'Grace Whitfield',
    amount: '$89.00',
  });
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: stove, chunks: 3, delayMs: 50 },
      // The double-check queued for reconnect (D-43) waits out the test.
      { task: 'triage', tier: 'cloud', text: stove, firstDelayMs: 60_000 },
      { task: 'draft', tier: 'device', text: DEVICE_DRAFT, chunks: 2, delayMs: 50 },
    ],
  });
  await page.addInitScript(() => Object.assign(globalThis, { __RATCHET_APPCHECK__: 'hang' }));
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(
    card.getByText('Scripted: drafted by Nano on this device', { exact: true }),
  ).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Cloud blocked' })).toBeVisible(
    { timeout: 10_000 },
  );
  const regenerate = card.getByRole('button', { name: 'Regenerate in cloud' });
  await expect(regenerate).toHaveAttribute('aria-disabled', 'true');
  await expect(regenerate).toHaveAccessibleDescription(
    'Cloud blocked by App Check. Reload Ratchet to retry.',
  );
});

test('Regenerate always uses the cloud: the receipt says so and the sends count both drafts', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      { task: 'draft', tier: 'cloud', text: CLOUD_DRAFT, chunks: 3, delayMs: 200 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(
    card.getByText('Scripted: drafted by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  const regenerate = card.getByRole('button', { name: 'Regenerate in cloud' });
  await expect(regenerate).not.toHaveAttribute('aria-disabled', 'true');
  await regenerate.click();
  // While the new draft streams, Regenerate waits for it.
  await expect(regenerate).toHaveAttribute('aria-disabled', 'true');
  await expect(
    card.getByText('Scripted: regenerated by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(CLOUD_DRAFT);
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text sent to the cloud for triage and 2 drafts', { exact: true }),
  ).toBeVisible();
});

test('offline, a device draft that fails is unavailable on this device, with Retry and no cloud Regenerate', async ({
  page,
  context,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      {
        task: 'triage',
        tier: 'device',
        text: JSON.stringify({
          category: 'billing_charge',
          urgency: 'medium',
          sentiment: 'negative',
          order_id: '',
          product: 'Alder Camp Stove',
          customer_name: 'Grace Whitfield',
          amount: '$89.00',
        }),
        chunks: 3,
        delayMs: 50,
      },
      {
        task: 'draft',
        tier: 'device',
        text: '',
        firstDelayMs: 300,
        error: { tier: 'device', name: 'UnknownError', message: 'The on-device model failed' },
      },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();

  const card = page.getByRole('region', { name: 'Draft reply' });
  const notice = card.getByRole('status');
  await expect(notice).toContainText('Draft unavailable on this device');
  await expect(
    notice.getByText('You’re offline and Nano couldn’t draft this ticket.', { exact: true }),
  ).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Retry draft' })).toBeVisible();
  const regenerate = card.getByRole('button', { name: 'Regenerate in cloud' });
  await expect(regenerate).toHaveAttribute('aria-disabled', 'true');
  await expect(regenerate).toHaveAccessibleDescription('Regenerate needs a connection.');
  await expect(card.getByRole('button', { name: /^Copy draft/ })).toHaveCount(0);
  // Nothing went to the cloud for the draft.
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Text stayed on this device; it will be checked in the cloud when you reconnect', {
        exact: true,
      }),
  ).toBeVisible();
});

// The check lists a flagged draft's flags the moment the draft finishes; only an edit's check waits
// CHECK_DELAY_MS after the last change (code review B IN-02).
test('a flagged draft lists its flags as it finishes, never “nothing to flag” first', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      { task: 'draft', tier: 'cloud', text: FLAGGED_DRAFT, chunks: 3, delayMs: 300 },
    ],
  });
  await page.goto('/app');
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { __seenCheck: seen });
    new MutationObserver(() => {
      for (const element of document.querySelectorAll('.draft-clean, .draft-check-title')) {
        const text = element.textContent ?? '';
        if (seen.at(-1) !== text) seen.push(text);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(card.getByText('Check before you copy', { exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as { __seenCheck?: string[] }).__seenCheck)).toEqual([
    'Check before you copy',
  ]);
});

test('the draft check marks the placeholders, lists every flag, and Copy takes one Copy anyway (D-12)', async ({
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
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await expect(editor).toHaveValue(FLAGGED_DRAFT);
  await expect(card.getByText('Check before you copy', { exact: true })).toBeVisible();
  const items = card.locator('.draft-check-list').getByRole('button');
  await expect(items).toHaveText([
    '[refund amount] isn’t filled in',
    'Link not in the ticket: https://returns.example/start',
    '[your name] isn’t filled in',
  ]);
  // The placeholders are marked behind the text, which the backdrop never reads out.
  await expect(card.locator('.draft-backdrop')).toHaveAttribute('aria-hidden', 'true');
  await expect(card.locator('.draft-backdrop mark')).toHaveText(['[refund amount]', '[your name]']);
  // Each item selects its span in the editor.
  await items.nth(1).click();
  await expect(editor).toBeFocused();
  expect(await selectedText(page)).toBe('https://returns.example/start');

  // Copy asks first, with the counts, and the clipboard holds nothing new until the agent answers.
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  await card.getByRole('button', { name: /^Copy draft/ }).click();
  await expect(
    card.getByText(
      'This draft has 2 unfilled placeholders and 1 link, email or phone number that isn’t in the ticket. Copy it anyway?',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: 'Copy anyway' })).toBeFocused();
  await expect(card.getByRole('button', { name: 'Keep editing' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('before');
  await page.keyboard.press('Enter');
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  // The confirm gives way to the Copy button, and focus with it (code review B WR-10).
  await expect(card.getByRole('button', { name: /^(Copied|Copy draft)/ })).toBeFocused();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(FLAGGED_DRAFT);

  // The acknowledgment holds only for those flags: filling one in asks again, and Esc keeps editing
  // with the first flag left selected.
  await editor.fill(FLAGGED_DRAFT.replace('[refund amount]', '$42.00'));
  await expect(items).toHaveCount(2);
  await card.getByRole('button', { name: /^Copy draft/ }).click();
  await expect(
    card.getByText(
      'This draft has 1 unfilled placeholder and 1 link, email or phone number that isn’t in the ticket. Copy it anyway?',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: 'Copy anyway' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card.getByRole('button', { name: 'Copy anyway' })).toHaveCount(0);
  await expect(editor).toBeFocused();
  expect(await selectedText(page)).toBe('https://returns.example/start');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(FLAGGED_DRAFT);
});

test('an edited draft is kept on the ticket and comes back after a reload, marked Edited (D-02)', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 50 },
      { task: 'draft', tier: 'cloud', text: CLEAN_DRAFT, chunks: 2, delayMs: 50 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await expect(editor).toHaveValue(CLEAN_DRAFT);
  const edited = `${CLEAN_DRAFT}\nP.S. A new kettle can ship today.`;
  await editor.fill(edited);
  await expect(card.getByText('Edited', { exact: true })).toBeVisible();
  // Kept on the row once the agent pauses (debounced), never sooner than the edit itself.
  await expect.poll(async () => (await storedRow(page))?.draftEdit).toBe(edited);

  await page.reload();
  const again = page.getByRole('region', { name: 'Draft reply' });
  await expect(again.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(edited);
  await expect(again.getByText('Edited', { exact: true })).toBeVisible();
  await expect(again.getByText('Draft check: nothing to flag.', { exact: true })).toBeVisible();
});

// The charged-twice sample's answer on the device: Medium, with the urgency cue (W9).
const STOVE = JSON.stringify({
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-30417',
  product: 'Alder Camp Stove',
  customer_name: 'Grace Whitfield',
  amount: '$89.00',
});
const STOVE_DRAFT = [
  'Hello Grace,',
  '',
  'Thanks for letting us know about the two charges on order NWO-30417. We’re looking into it now.',
  '',
  'Best regards,',
  'Sam',
].join('\n');

test('a Copy within 5 s of the answer is kept on the ticket but doesn’t review it (D-19, W12)', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: KETTLE, chunks: 2, delayMs: 20 },
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 20 },
      { task: 'draft', tier: 'cloud', text: CLEAN_DRAFT, chunks: 2, delayMs: 20 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(card.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(CLEAN_DRAFT);
  // The draft receipt: who drafted, where its text went, and Nano's drafts so far.
  await expect(
    card.getByText('Scripted: drafted by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText('Text sent to the cloud for the draft', { exact: true }),
  ).toBeVisible();
  // Line 3's words wrap around the kept "?", so the line is read whole.
  await expect(card.locator('.receipt-trust')).toContainText('Nano’s drafts: learning (n=0)');

  await card.getByRole('button', { name: /^Copy draft/ }).click();
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  const record = page.getByRole('region', { name: 'Triage' });
  await expect(record.getByText('Not reviewed', { exact: true })).toBeVisible();
  await expect(record.getByText(/^Copied \d{1,2}:\d{2} [AP]M$/)).toBeVisible();
  await expect(
    record.getByText('This ticket doesn’t count yet: it was copied within 5 s of the answer.', {
      exact: true,
    }),
  ).toBeVisible();
  // Every Copy is on the ticket's row, with whether it counted and (plan 04-01, D-24) the draft's
  // numbers: how much of the shown draft was changed, and who drafted it.
  expect((await storedRow(page))?.copies).toEqual([
    { at: expect.any(Number), counted: false, editRatio: 0, tier: 'cloud' },
  ]);
});

test('a clipboard that refuses the draft selects it, and copying all of it by hand counts as Copy (W11)', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')),
    });
  });
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 20 },
      { task: 'draft', tier: 'cloud', text: CLEAN_DRAFT, chunks: 2, delayMs: 20 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await expect(editor).toHaveValue(CLEAN_DRAFT);
  await card.getByRole('button', { name: /^Copy draft/ }).click();
  await expect(
    card.getByText(
      /^Couldn’t copy automatically\. The draft is selected: press (⌘C|Ctrl\+C) to copy it\.$/,
    ),
  ).toBeVisible();
  await expect(editor).toBeFocused();
  expect(await selectedText(page)).toBe(CLEAN_DRAFT);
  expect((await storedRow(page))?.copies).toEqual([]);
  // §15.4: the polite region says it too, so a screen reader hears which keys to press (code
  // review B WR-06).
  await expect(page.locator('.visually-hidden[role="status"]')).toHaveText(
    /^Couldn’t copy automatically\. The draft is selected: press (⌘C|Ctrl\+C) to copy it\.$/,
  );

  // Part of the draft never counts.
  await editor.evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(0, 9));
  await page.keyboard.press('ControlOrMeta+KeyC');
  await page.waitForTimeout(300);
  expect((await storedRow(page))?.copies).toEqual([]);
  await expect(card.getByRole('button', { name: 'Copied' })).toHaveCount(0);

  // All of it does.
  await editor.evaluate((area: HTMLTextAreaElement) => area.select());
  await page.keyboard.press('ControlOrMeta+KeyC');
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  await expect.poll(async () => (await storedRow(page))?.copies).toHaveLength(1);
  await expect(card.getByText(/^Couldn’t copy automatically/)).toHaveCount(0);
});

// Copy anyway into a clipboard that refuses it: the fallback's selected draft keeps focus, so ⌘C
// copies it; Copy draft takes focus back only when nothing else has it (code review B WR-10).
test('Copy anyway into a refused clipboard leaves focus in the selected draft', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')),
    });
  });
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 20 },
      { task: 'draft', tier: 'cloud', text: FLAGGED_DRAFT, chunks: 2, delayMs: 20 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await expect(editor).toHaveValue(FLAGGED_DRAFT);
  await card.getByRole('button', { name: /^Copy draft/ }).click();
  await card.getByRole('button', { name: 'Copy anyway' }).click();
  await expect(card.getByText(/^Couldn’t copy automatically\./)).toBeVisible();
  await page.waitForTimeout(200);
  await expect(editor).toBeFocused();
  expect(await selectedText(page)).toBe(FLAGGED_DRAFT);
});

test('Regenerate over an edited draft asks first, and Keep my draft keeps the edit (W11)', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 20 },
      { task: 'draft', tier: 'cloud', text: CLEAN_DRAFT, chunks: 2, delayMs: 20 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  const card = page.getByRole('region', { name: 'Draft reply' });
  const editor = card.getByRole('textbox', { name: 'Draft reply' });
  await expect(editor).toHaveValue(CLEAN_DRAFT);
  // Explain this draft gives the route and what counts toward draft trust.
  await card.getByRole('button', { name: 'Explain this draft' }).click();
  await expect(
    card.getByText('Gemini drafted in the cloud because the cloud answered the triage.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(card.getByText(/^Only Nano’s drafts count toward draft trust\./)).toContainText(
    'with at most 30% of its words changed',
  );

  const edited = `${CLEAN_DRAFT}\nP.S. Thanks for your patience.`;
  await editor.fill(edited);
  await card.getByRole('button', { name: 'Regenerate in cloud' }).click();
  await expect(
    card.getByText('Replace your edited draft with a new cloud draft?', { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: 'Keep my draft' })).toBeFocused();
  await card.getByRole('button', { name: 'Keep my draft' }).click();
  await expect(editor).toHaveValue(edited);
  await expect(card.getByText('Edited', { exact: true })).toBeVisible();

  await card.getByRole('button', { name: 'Regenerate in cloud' }).click();
  await expect(card.getByRole('button', { name: 'Keep my draft' })).toBeVisible();
  await card.getByRole('button', { name: 'Regenerate in cloud' }).click();
  // The confirm gives way to the Regenerate button, and focus with it (code review B WR-10).
  await expect(card.getByRole('button', { name: 'Regenerate in cloud' })).toBeFocused();
  await expect(
    card.getByText('Scripted: regenerated by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  await expect(editor).toHaveValue(CLEAN_DRAFT);
  await expect(card.getByText('Edited', { exact: true })).toHaveCount(0);
  await expect(
    card.getByText('Text sent to the cloud for 2 drafts', { exact: true }),
  ).toBeVisible();
});

test('offline, a draft copied before its urgency check came back reads as copied in Changed after review, after the agent moved on (D-24)', async ({
  page,
  context,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      {
        task: 'triage',
        tier: 'device',
        match: 'charged twice',
        text: STOVE,
        chunks: 3,
        delayMs: 50,
      },
      { task: 'triage', tier: 'device', text: KETTLE, chunks: 2, delayMs: 50 },
      { task: 'draft', tier: 'device', text: STOVE_DRAFT, chunks: 2, delayMs: 30 },
      { task: 'urgency_check', tier: 'cloud', text: '{"urgency":"high"}', firstDelayMs: 300 },
      // Each answer Nano gave offline is unverified, so it gets a cloud double-check too (D-43).
      { task: 'triage', tier: 'cloud', match: 'charged twice', text: STOVE, firstDelayMs: 600 },
      { task: 'triage', tier: 'cloud', text: KETTLE, firstDelayMs: 600 },
    ],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();
  const record = page.getByRole('region', { name: 'Triage' });
  await expect(
    record.getByRole('button', { name: 'Urgency: High, unverified. Change urgency' }),
  ).toBeVisible();
  const card = page.getByRole('region', { name: 'Draft reply' });
  await expect(card.getByRole('textbox', { name: 'Draft reply' })).toHaveValue(STOVE_DRAFT);
  // Copied within 5 s of the answer: the ticket isn't reviewed, so its check still runs.
  await card.getByRole('button', { name: /^Copy draft/ }).click();
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  await expect(record.getByText('Not reviewed', { exact: true })).toBeVisible();

  // The agent moves on to another ticket.
  await page.getByRole('button', { name: /^New ticket/ }).click();
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect(
    page.getByRole('region', { name: 'Ticket' }).getByText('Kettle arrived broken'),
  ).toBeVisible();

  await context.setOffline(false);
  const changed = page.getByRole('region', { name: /^Changed after review/ });
  const raise = changed.locator('.changed-item').filter({ hasText: /^Urgency raised/ });
  await expect(raise).toHaveCount(1);
  await expect(raise).toContainText(/^Urgency raised: Medium\s*to\s*High/);
  await expect(raise).toContainText('Billing charge · NWO-30417');
  await expect(raise).toContainText('Draft already copied: update the priority in your help desk.');
});
