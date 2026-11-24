import type { Page } from '@playwright/test';
import { expect, script, type TeamScript, teamScript, test } from './fixtures.ts';

// The kill switch in the test build (D-33, DASH-04; 04-UI-SPEC §14, §16, D2, D8): Ratchet can turn
// on-device answers off for everyone through Remote Config, and the app says so in three places
// without a reload: a caution item in the status strip, the Dashboard's caution notice, and the team
// policy card's note. The polite region says each turn once. The test build's stand-in for the
// real-time stream is __ratchetPolicyPush (policy.spec.ts uses it the same way); team data comes from
// the scripted team store. No Gemini, no Firebase Auth, no Firestore, no Remote Config.

const DAY = 86_400_000;
const LEAD_UID = 'leadUid'.padEnd(28, '0');
const LEAD = { uid: LEAD_UID, isAnonymous: true, displayName: null };

const ITEM = 'On-device answers paused by Ratchet. See how Ratchet decides in Settings';
const NOTICE_FIRST = 'On-device answers are paused by Ratchet for everyone.';
const NOTICE_REST =
  'The cloud answers every ticket and Nano keeps practicing, so local share stays at 0 until they’re back.';
const CARD_NOTE =
  'On-device answers are paused by Ratchet right now, so these settings apply once they’re back.';
const SAID_ON =
  'On-device answers are paused by Ratchet. The cloud answers every ticket; Nano keeps practicing.';
const SAID_OFF = 'On-device answers are back on.';

// A visitor's sandbox as the first visit leaves it: its team, the lead membership and the pointer.
function sandbox(): NonNullable<TeamScript['docs']> {
  const now = Date.now();
  return {
    [`teams/${LEAD_UID}`]: {
      name: 'Sandbox',
      createdBy: LEAD_UID,
      createdAt: now - DAY,
      sandbox: true,
    },
    [`teams/${LEAD_UID}/members/${LEAD_UID}`]: { role: 'lead', joinedAt: now - DAY, name: 'You' },
    [`users/${LEAD_UID}`]: { teamId: LEAD_UID, updatedAt: now - DAY },
  };
}

// Nano is available and no ticket is routed, so only the policy moves. `policy` seeds the test
// build's Remote Config with raw values, as set remotely, before the page opens.
async function open(page: Page, path: string, policy?: Record<string, string>): Promise<void> {
  await script(page, {
    availability: 'available',
    calls: [],
    ...(policy === undefined ? {} : { policy }),
  });
  await teamScript(page, { identity: LEAD, docs: sandbox() });
  await page.goto(path);
}

type Pushing = { __ratchetPolicyPush?: (values: Record<string, string>) => void };
// A Remote Config update as the live stream would deliver it, through the same `next` it calls.
async function push(page: Page, values: Record<string, string>): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => typeof (globalThis as Pushing).__ratchetPolicyPush))
    .toBe('function');
  await page.evaluate((given) => (globalThis as Pushing).__ratchetPolicyPush?.(given), values);
}

// Set before a push and read after it: the page never reloaded in between.
const mark = (page: Page) => page.evaluate(() => Object.assign(globalThis, { __samePage: true }));
const sameDocument = (page: Page) =>
  page.evaluate(() => (globalThis as { __samePage?: boolean }).__samePage === true);

const polite = (page: Page) => page.locator('.visually-hidden[role="status"]');
// Each change the polite region goes through from now on, as the text it reads after the change.
async function watchPolite(page: Page): Promise<() => Promise<string[]>> {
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
  return () =>
    page.evaluate(() => (window as { __politeChanges?: string[] }).__politeChanges ?? []);
}

const strip = (page: Page) => page.getByRole('banner');
const main = (page: Page) => page.getByRole('main');
const card = (page: Page) => page.getByRole('region', { name: 'Team policy' });
const notice = (page: Page) => page.locator('[data-notice="kill-switch"]');

test.describe('the kill switch on the Dashboard (tab)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the strip item, the notice and the card’s note appear and go with no reload, each turn said once', async ({
    page,
  }) => {
    await open(page, '/app/dashboard');
    const item = strip(page).getByRole('link', { name: ITEM });
    const note = card(page).getByText(CARD_NOTE, { exact: true });
    await expect(
      card(page).getByLabel('Trust needed before Nano answers on its own'),
    ).toBeEnabled();
    // The bundled default (off) applies until Remote Config says otherwise: nothing shows.
    await expect(item).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await expect(note).toHaveCount(0);

    await mark(page);
    const changes = await watchPolite(page);
    await push(page, { local_routing_kill_switch: 'true' });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute('href', '/app/settings#how-ratchet-decides');
    await expect(item).toHaveClass(/is-caution/);
    await expect(notice(page)).toContainText(`${NOTICE_FIRST} ${NOTICE_REST}`);
    await expect(note).toBeVisible();
    await expect(polite(page)).toHaveText(SAID_ON);

    // A later change that carries the same kill switch is no news: the turn is said once.
    await push(page, { local_routing_kill_switch: 'true', trust_tau: '0.85' });
    await expect(card(page).getByLabel('Trust needed before Nano answers on its own')).toHaveValue(
      '0.85',
    );
    expect((await changes()).filter((text) => text === SAID_ON)).toEqual([SAID_ON]);

    await push(page, { local_routing_kill_switch: 'false', trust_tau: '0.85' });
    await expect(item).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await expect(note).toHaveCount(0);
    await expect(polite(page)).toHaveText(SAID_OFF);
    expect((await changes()).filter((text) => text === SAID_OFF)).toEqual([SAID_OFF]);
    expect(await sameDocument(page)).toBe(true);
  });

  test('a page that opens with the kill switch already on shows it as state, and says nothing', async ({
    page,
  }) => {
    await open(page, '/app/dashboard', { local_routing_kill_switch: 'true' });
    await expect(strip(page).getByRole('link', { name: ITEM })).toBeVisible();
    await expect(notice(page)).toContainText(NOTICE_FIRST);
    await expect(main(page).getByText(CARD_NOTE, { exact: true })).toBeVisible();
    // The polite region's turns are paced a second apart, so a turn said at start would be read by now.
    await page.waitForTimeout(1_500);
    await expect(polite(page)).not.toHaveText(SAID_ON);
  });

  test('on the Workspace the item shows too, and its link lands on “How Ratchet decides” saying paused', async ({
    page,
  }) => {
    await open(page, '/app');
    const item = strip(page).getByRole('link', { name: ITEM });
    await expect(page.getByLabel('Ticket text')).toBeVisible();
    await expect(item).toHaveCount(0);
    await push(page, { local_routing_kill_switch: 'true' });
    await expect(item).toBeVisible();
    // The notice belongs to the Dashboard alone.
    await expect(notice(page)).toHaveCount(0);

    await item.click();
    await expect(page).toHaveURL(/\/app\/settings#how-ratchet-decides$/);
    const rows = page.getByRole('region', { name: 'How Ratchet decides' }).locator('.policy-row');
    await expect(rows.filter({ hasText: 'On-device answers:' })).toContainText(
      'On-device answers: paused by Ratchet’s policy',
    );
  });
});

test.describe('the kill switch in the side panel (360 px)', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('the item sits in the strip’s second row inside the panel, and its link keeps the panel hint', async ({
    page,
  }) => {
    await open(page, '/app/dashboard?surface=panel', { local_routing_kill_switch: 'true' });
    const more = strip(page).locator('.strip-more');
    const item = more.getByRole('link', { name: ITEM });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute('href', '/app/settings?surface=panel#how-ratchet-decides');

    // Row 2 sits under row 1's lockup, the on-device state and the Menu, and nothing scrolls sideways.
    const layout = await page.evaluate(() => {
      const header = document.querySelector('header');
      const row2 = document.querySelector('.strip-more');
      const link = row2?.querySelector('a');
      const lockup = header?.querySelector('.lockup');
      if (!row2 || !link || !lockup) return null;
      const box = link.getBoundingClientRect();
      return {
        below: row2.getBoundingClientRect().top >= lockup.getBoundingClientRect().bottom - 1,
        inside: box.left >= 0 && box.right <= window.innerWidth,
        scrolls: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    expect(layout).toEqual({ below: true, inside: true, scrolls: false });
    await expect(notice(page)).toContainText(NOTICE_FIRST);
  });
});
