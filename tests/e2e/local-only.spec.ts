import type { BrowserContext, Page } from '@playwright/test';
import { draftDone, expect, script, test } from './fixtures.ts';

// Local only (UI-SPEC §9.10, W6, W14; WORK-07, D-23), in the test build with the labeled scripted
// adapter. Before the first call: the persisted switch is copied into each new ticket when it is
// created, so its very first event already says Local only and nothing follows that could send its
// text. Mid-ticket (plan 03-13): the switch in the ticket view makes the current ticket Local only
// from then on, says what was sent before, cancels its queued checks and turns Regenerate off. Every
// check reads the app's own IndexedDB, not the receipt's words.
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
const HAMMOCK = JSON.stringify({
  category: 'product_question',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: 'Wren Packable Hammock',
  customer_name: '',
  amount: '',
});
const ON_HELPER = 'On: new tickets stay on this device. No cloud answers, checks or drafts.';

type StoredTicket = {
  id: string;
  createdAt: number;
  sends: { kind: string }[];
  events: { type: string; localOnly?: boolean }[];
  localOnlySince?: number | null;
  routing: { input: { localOnly: boolean } } | null;
};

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
}

// One store of the app's IndexedDB, read whole; call it only after the app has opened the
// database, so this never creates an empty one.
function readStore<T>(page: Page, store: 'tickets' | 'jobs' | 'meta'): Promise<T[]> {
  return page.evaluate(
    (name) =>
      new Promise<T[]>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction(name).objectStore(name).getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result as T[]);
          };
          all.onerror = () => {
            db.close();
            reject(all.error);
          };
        };
      }),
    store,
  );
}

async function storedPref(page: Page): Promise<unknown> {
  const rows = await readStore<{ key: string; value: unknown }>(page, 'meta');
  return rows.find((row) => row.key === 'pref:localOnly')?.value;
}

function localOnlySwitch(page: Page) {
  return page.getByRole('switch', { name: 'Local only' });
}

// The ticket header's "Local only" tag (W5), not the switch's label beside New ticket.
function localOnlyTag(page: Page) {
  return page
    .getByRole('region', { name: 'Ticket' })
    .locator('.tag')
    .filter({ hasText: /^Local only$/ });
}

test('with Local only on, a pasted ticket says so from its first event, and nothing can send it', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    // No cloud call is scripted: one would be a script miss, a bug, never an answer.
    calls: [{ task: 'triage', tier: 'device', text: KETTLE, chunks: 2, delayMs: 50 }],
  });
  await page.goto('/app');
  const toggle = localOnlySwitch(page);
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription('Off: tickets can use the cloud.');
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(ON_HELPER);
  await expect.poll(() => storedPref(page)).toBe(true);

  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect(localOnlyTag(page)).toBeVisible();
  await expect
    .poll(async () =>
      (await readStore<StoredTicket>(page, 'tickets'))[0]?.events.map((event) => event.type),
    )
    .toContain('answer');
  // Whatever could follow the answer (a check, a send) has had its moment.
  await page.waitForTimeout(500);

  const [ticket] = await readStore<StoredTicket>(page, 'tickets');
  expect(ticket?.events[0]).toMatchObject({ type: 'received', localOnly: true });
  expect(ticket?.sends).toEqual([]);
  expect(ticket?.events.map((event) => event.type)).not.toContain('cloud.send');
  const jobs = await readStore<{ ticketId: string }>(page, 'jobs');
  expect(jobs.filter((job) => job.ticketId === ticket?.id)).toEqual([]);
});

test('with no current ticket, turning it on changes only the preference, and the next sample is Local only (edge WORK-07 empty)', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [{ task: 'triage', tier: 'device', text: HAMMOCK }],
  });
  await page.goto('/app');
  await localOnlySwitch(page).click();
  await expect.poll(() => storedPref(page)).toBe(true);
  expect(await readStore(page, 'tickets')).toEqual([]);

  await page
    .getByRole('button', { name: /Is the Wren Packable Hammock machine washable\?/ })
    .click();
  await expect
    .poll(async () => (await readStore<StoredTicket>(page, 'tickets'))[0]?.events[0])
    .toMatchObject({ type: 'received', localOnly: true });
  await expect(localOnlyTag(page)).toBeVisible();
});

test('the switch stays on after a reload', async ({ page }) => {
  await script(page, { availability: 'available', calls: [] });
  await page.goto('/app');
  await localOnlySwitch(page).click();
  await expect.poll(() => storedPref(page)).toBe(true);
  await page.reload();
  await expect(localOnlySwitch(page)).toBeChecked();
  await expect(localOnlySwitch(page)).toHaveAccessibleDescription(ON_HELPER);
});

for (const [availability, reason] of [
  ['unavailable', 'Local only needs on-device AI, which this browser can’t run.'],
  ['downloadable', 'Local only needs on-device AI. Set it up in Settings.'],
  ['downloading', 'Local only needs on-device AI, which is still downloading.'],
] as const) {
  test(`with on-device AI ${availability}, the switch is disabled and says why`, async ({
    page,
  }) => {
    await script(page, { availability, calls: [] });
    await page.goto('/app');
    const toggle = localOnlySwitch(page);
    await expect(toggle).toHaveAttribute('aria-disabled', 'true');
    await expect(toggle).toHaveAccessibleDescription(reason);
    // It stays focusable so its reason can be read, but nothing turns it on: a click on the switch
    // or its label (forced, because Playwright waits for aria-disabled to clear, and checks a
    // label through its control), or Space.
    await toggle.click({ force: true });
    await page.getByText('Local only', { exact: true }).click({ force: true });
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).not.toBeChecked();
    expect(await storedPref(page)).toBeUndefined();
  });
}

test('a cloud-answered ticket turned Local only says what was sent before, reads R15, and turns Regenerate off (D-23)', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: KETTLE, chunks: 2, delayMs: 20 },
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 20 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await draftDone(page);
  const record = page.getByRole('region', { name: 'Triage' });
  await expect(
    record.getByText('Text sent to the cloud for triage and the draft', { exact: true }),
  ).toBeVisible();

  // The switch sits in the ticket view while a ticket is current, with its "?".
  const toggle = localOnlySwitch(page);
  const ticket = page.getByRole('region', { name: 'Ticket' });
  await expect(ticket.getByRole('switch', { name: 'Local only' })).toBeVisible();
  await expect(ticket.getByRole('button', { name: 'What does Local only mean?' })).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(localOnlyTag(page)).toBeVisible();
  await expect(
    record.getByText(
      /^Local only from \d{1,2}:\d{2} [AP]M\. Already sent before that: triage and the draft, \d{1,2}:\d{2} [AP]M\.$/,
    ),
  ).toBeVisible();
  await expect(
    record.getByText(
      'Text sent to the cloud for triage and the draft before you turned on Local only. Nothing more will be sent.',
      { exact: true },
    ),
  ).toBeVisible();
  const regenerate = page
    .getByRole('region', { name: 'Draft reply' })
    .getByRole('button', { name: 'Regenerate in cloud' });
  await expect(regenerate).toHaveAttribute('aria-disabled', 'true');
  await expect(regenerate).toHaveAccessibleDescription(
    'Regenerate is off for Local only tickets: it would send the text to the cloud.',
  );
  // The ticket's row and snapshot keep it, and the switch is the default for new tickets now.
  await expect
    .poll(async () => (await readStore<StoredTicket>(page, 'tickets'))[0]?.localOnlySince)
    .toEqual(expect.any(Number));
  const [row] = await readStore<StoredTicket>(page, 'tickets');
  expect(row?.routing?.input.localOnly).toBe(true);
  expect(row?.sends.map((entry) => entry.kind)).toEqual(['triage', 'draft']);
  await expect.poll(() => storedPref(page)).toBe(true);

  // Off again: only the default changes; this ticket stays Local only, and says so.
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(
    'This ticket stays Local only. New tickets can use the cloud.',
  );
  await expect.poll(() => storedPref(page)).toBe(false);
  await expect(regenerate).toHaveAttribute('aria-disabled', 'true');

  // A reload shows it as it was: the note and R15 come back from the stored ticket.
  await page.reload();
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText(/^Local only from \d{1,2}:\d{2} [AP]M\./),
  ).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText(
        'Text sent to the cloud for triage and the draft before you turned on Local only. Nothing more will be sent.',
        { exact: true },
      ),
  ).toBeVisible();
});

// The switch beside New ticket is the default for new tickets. With it on over a ticket that can
// still use the cloud (one opened from Recent, or a default another tab changed), it says so, and
// one click makes this ticket Local only (code review B WR-02; W14's "Turned on mid-ticket").
test('with the default on over a ticket that can still use the cloud, the switch says so, and one click makes it Local only', async ({
  page,
}) => {
  await script(page, {
    availability: 'available',
    calls: [
      { task: 'triage', tier: 'device', text: KETTLE, chunks: 2, delayMs: 20 },
      { task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 20 },
    ],
  });
  await page.goto('/app');
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await draftDone(page);
  await page.getByRole('button', { name: /^New ticket/ }).click();
  const toggle = localOnlySwitch(page);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => storedPref(page)).toBe(true);

  // The cloud ticket, opened from Recent: the default is on, the ticket isn't Local only.
  await page
    .getByRole('region', { name: /^Recent/ })
    .getByRole('listitem')
    .first()
    .getByRole('button')
    .click();
  await expect(page.getByRole('region', { name: 'Ticket', exact: true })).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(
    'On: new tickets stay on this device. This ticket can still use the cloud.',
  );
  await expect(localOnlyTag(page)).toHaveCount(0);

  const make = page.getByRole('button', { name: 'Make this ticket Local only' });
  await make.click();
  await expect(localOnlyTag(page)).toBeVisible();
  await expect(make).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAccessibleDescription(ON_HELPER);
  const record = page.getByRole('region', { name: 'Triage' });
  await expect(
    record.getByText(
      /^Local only from \d{1,2}:\d{2} [AP]M\. Already sent before that: triage and the draft, \d{1,2}:\d{2} [AP]M\.$/,
    ),
  ).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Draft reply' })
      .getByRole('button', { name: 'Regenerate in cloud' }),
  ).toHaveAttribute('aria-disabled', 'true');
  await expect
    .poll(async () =>
      (await readStore<StoredTicket>(page, 'tickets')).some(
        (row) => typeof row.localOnlySince === 'number',
      ),
    )
    .toBe(true);
});

test('turned Local only offline, a ticket’s queued checks go and never run after reconnect (D-23, D-14)', async ({
  page,
  context,
}) => {
  // No cloud call is scripted: one would be a script miss, and its ledger entry would show.
  await script(page, {
    availability: 'available',
    calls: [{ task: 'triage', tier: 'device', text: STOVE, chunks: 3, delayMs: 50 }],
  });
  await installOffline(page, context);
  await page.getByRole('button', { name: /^Two charges on my card for one order/ }).click();
  const record = page.getByRole('region', { name: 'Triage' });
  await expect(
    record.getByRole('button', { name: 'Urgency: High, unverified. Change urgency' }),
  ).toBeVisible();
  await expect(record.getByText('says “charged twice” · check waits for connection')).toBeVisible();
  await expect
    .poll(async () => (await readStore<{ ticketId: string }>(page, 'jobs')).length)
    .toBeGreaterThan(0);

  await localOnlySwitch(page).click();
  await expect(
    record.getByText(/^Local only from \d{1,2}:\d{2} [AP]M\. Nothing was sent to the cloud\.$/),
  ).toBeVisible();
  await expect(
    record.getByText('says “charged twice” · no cloud check (local only)'),
  ).toBeVisible();
  await expect(
    record.getByText('Text stayed on this device (local only)', { exact: true }),
  ).toBeVisible();
  // Its queued checks went at once, so no page counts them as waiting.
  await expect.poll(async () => readStore<{ ticketId: string }>(page, 'jobs')).toEqual([]);

  await context.setOffline(false);
  await page.waitForTimeout(1_500);
  const [row] = await readStore<StoredTicket>(page, 'tickets');
  expect(row?.sends).toEqual([]);
  expect(row?.events.map((event) => event.type)).not.toContain('cloud.send');
  expect(await readStore(page, 'jobs')).toEqual([]);
  await expect(
    record.getByRole('button', { name: 'Urgency: High, unverified. Change urgency' }),
  ).toBeVisible();
});

test('Local only with no usable Nano: “Turn off Local only and start over” brings the text back untriaged (W6)', async ({
  page,
}) => {
  // Local only was turned on while Nano was here; then Chrome removed it.
  await script(page, { availability: 'available', calls: [] });
  await page.goto('/app');
  await localOnlySwitch(page).click();
  await expect.poll(() => storedPref(page)).toBe(true);
  await script(page, {
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: KETTLE, chunks: 2, delayMs: 20 }],
  });
  await page.reload();
  await expect(localOnlySwitch(page)).toBeChecked();
  await page.getByLabel('Ticket text').fill(TICKET);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();

  const record = page.getByRole('region', { name: 'Triage' });
  await expect(record.getByText('Local only needs on-device AI', { exact: true })).toBeVisible();
  await record.getByRole('button', { name: 'Turn off Local only and start over' }).click();

  // The same text waits in the paste well, with Local only off; nothing new is triaged yet.
  await expect(page.getByLabel('Ticket text')).toHaveValue(TICKET);
  await expect(localOnlySwitch(page)).not.toBeChecked();
  await expect.poll(() => storedPref(page)).toBe(false);
  await page.waitForTimeout(500);
  const before = await readStore<StoredTicket>(page, 'tickets');
  expect(before).toHaveLength(1);
  expect(before[0]?.sends).toEqual([]);

  // Only the explicit click sends it to the cloud, as a new ticket that isn't Local only.
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect(
    page
      .getByRole('region', { name: 'Triage' })
      .getByText('Scripted: answered by Gemini in the cloud', { exact: true }),
  ).toBeVisible();
  const after = await readStore<StoredTicket>(page, 'tickets');
  expect(after).toHaveLength(2);
  const fresh = after.find((row) => row.id !== before[0]?.id);
  expect(fresh?.events[0]).toMatchObject({ type: 'received', localOnly: false });
  await expect
    .poll(async () =>
      (await readStore<StoredTicket>(page, 'tickets'))
        .find((row) => row.id === fresh?.id)
        ?.sends.map((entry) => entry.kind),
    )
    .toContain('triage');
});
