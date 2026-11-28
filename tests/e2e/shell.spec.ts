import { appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type { ScriptedCall } from '../../apps/web/src/app/scripted-model.ts';
import { expect, script, test } from './fixtures.ts';

// The shell tells the truth (UI-SPEC W1, W2, W13, §14, §23; D-25, D-28, D-44, ONB-01, APP-01,
// APP-02): the status strip starts with the lockup, then the on-device state, then only what is
// present, and the notice stack says what failed, what still works and what to do. Answers come
// from the labeled scripted adapter (D-30), connectivity is Playwright's own offline emulation,
// never the Mac's Wi-Fi, and no update or notice ever reloads a page without a click.
// The user's D-29a mark (plan 03-14, 2026-11-23): the "R" monogram, its counter cut by evenodd.
const MONOGRAM =
  'M9 7 H18.5 A5.5 5.5 0 0 1 18.5 18 H18 L23.5 25 H18.9 L13.7 18 H13 V25 H9 Z M13 10.5 V14.5 H18.25 A2 2 0 0 0 18.25 10.5 Z';

// This run's test build, served by vite preview (playwright.config.ts): a spec can change the
// service worker script on disk, as a deploy would.
const SERVICE_WORKER = fileURLToPath(
  new URL(
    `../../apps/web/dist-test-${process.env.RATCHET_UI_PORT ?? '4179'}/sw.js`,
    import.meta.url,
  ),
);

const KETTLE =
  'Kettle arrived cracked\nHi, my new kettle arrived cracked down the side. Order NW-20417.';
const KETTLE_ANSWER = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
});

// Nano answers on the device while the cloud refuses the same ticket with this HTTP status.
function cloudRefuses(status: number): ScriptedCall[] {
  return [
    { task: 'triage', tier: 'device', text: KETTLE_ANSWER, chunks: 2, delayMs: 50 },
    {
      task: 'triage',
      tier: 'cloud',
      text: '',
      error: { tier: 'cloud', name: 'FirebaseError', code: 'fetch-error', status, message: '' },
    },
  ];
}

async function triage(page: Page, text: string): Promise<void> {
  await page.getByLabel('Ticket text').fill(text);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
}

// Wait for the page to be controlled by the service worker, as an agent's page is after the first
// visit.
async function controlledBy(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}

const markDocument = (page: Page) =>
  page.evaluate(() => Object.assign(window, { __sameDocument: true }));
const sameDocument = (page: Page) =>
  page.evaluate(() => (window as { __sameDocument?: boolean }).__sameDocument === true);

// Queued checks written straight into the app's jobs store, as another page would leave them.
// Call it only after the app has opened its database.
async function seedQueuedChecks(page: Page, count: number): Promise<void> {
  await page.evaluate(async (n) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('ratchet');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('jobs', 'readwrite');
      const now = Date.now();
      for (let i = 0; i < n; i += 1) {
        tx.objectStore('jobs').put({
          id: `seeded-${i}:cue`,
          ticketId: `seeded-${i}`,
          kind: 'cue',
          lane: 'cloud',
          revision: 1,
          state: 'queued',
          notBefore: now,
          createdAt: now,
          attempts: 0,
          owner: null,
          fence: 0,
          lastError: null,
        });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, count);
}

test.describe('the status strip (W1)', () => {
  test('starts with the lockup, then the on-device state: ready with a ready Nano', async ({
    page,
  }) => {
    await script(page, { availability: 'available', calls: [] });
    await page.goto('/app');
    const strip = page.getByRole('banner');
    const lockup = strip.getByRole('link', { name: 'Ratchet Workspace' });
    await expect(lockup).toBeVisible();
    await expect(lockup).toHaveAttribute('href', '/app');
    await expect(lockup.locator('.mark-teeth')).toHaveAttribute('d', MONOGRAM);
    await expect(lockup.locator('.mark-teeth')).toHaveAttribute('fill-rule', 'evenodd');
    await expect(lockup.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    const ready = strip.getByRole('link', {
      name: 'On-device AI ready. Open on-device AI settings',
    });
    await expect(ready).toBeVisible();
    await expect(ready).toHaveAttribute('href', '/app/settings#on-device-ai');
    await expect(ready.locator('.strip-dot')).toBeVisible();
    // One row in a tab: the lockup, the nav with the Workspace current, then the states. Phase 4
    // adds Dashboard and Team to the nav (04-UI-SPEC §7.2), Phase 5 the replay lab (05-UI-SPEC
    // §7.2); the panel's Menu is not shown here.
    const nav = strip.getByRole('navigation', { name: 'Ratchet' });
    await expect(nav.getByRole('link', { name: 'Workspace' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(nav.getByRole('link')).toHaveText([
      'Workspace',
      'Dashboard',
      'Team',
      'Replay lab',
      'Settings',
    ]);
    await expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
      'href',
      '/app/dashboard',
    );
    await expect(nav.getByRole('link', { name: 'Replay lab' })).toHaveAttribute('href', '/app/lab');
    await expect(nav.getByRole('link', { name: 'Team' })).toHaveAttribute('href', '/app/team');
    await expect(strip.getByRole('button', { name: 'Menu' })).toBeHidden();
    await expect(strip).toHaveText(
      /^Ratchet\s+Workspace\s+Dashboard\s+Team\s+Replay lab\s+Settings\s+On-device AI ready$/,
      { useInnerText: true },
    );
  });

  test('in the panel the lockup is plain, and the panel hint stays on its links', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await script(page, { availability: 'available', calls: [] });
    await page.goto('/app?surface=panel');
    const strip = page.getByRole('banner');
    await expect(
      strip.getByRole('link', { name: 'On-device AI ready. Open on-device AI settings' }),
    ).toHaveAttribute('href', '/app/settings?surface=panel#on-device-ai');
    await expect(strip.getByRole('link', { name: 'Ratchet Workspace' })).toBeHidden();
    await expect(strip.getByRole('navigation')).toBeHidden();
    const plain = strip.locator('.strip-lockup-plain');
    await expect(plain).toBeVisible();
    await expect(plain).toHaveText('Ratchet');
    // Row 1: the lockup, the on-device state and "Menu" (04-UI-SPEC §7.2, Phase 3's "Settings"
    // button replaced).
    await expect(strip).toHaveText(/^Ratchet\s+On-device AI ready\s+Menu$/, {
      useInnerText: true,
    });
    const menu = strip.getByRole('button', { name: 'Menu' });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    // Opening keeps focus on Menu; the popover nav lists every page, the panel hint kept.
    await expect(menu).toBeFocused();
    const pages = page.getByRole('navigation', { name: 'Ratchet' });
    await expect(pages.getByRole('link')).toHaveText([
      'Workspace',
      'Dashboard',
      'Team',
      'Replay lab',
      'Settings',
      'Privacy',
    ]);
    await expect(pages.getByRole('link', { name: 'Workspace' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(pages.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/app/settings?surface=panel',
    );
    await expect(pages.getByRole('link', { name: 'Team' })).toHaveAttribute(
      'href',
      '/app/team?surface=panel',
    );
    // Tab enters the list; Esc closes it and gives focus back to Menu.
    await page.keyboard.press('Tab');
    await expect(pages.getByRole('link', { name: 'Workspace' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(pages).toBeHidden();
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
  });

  test('the panel’s Menu takes the agent to another page, keeping the panel hint, and closes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await script(page, { availability: 'available', calls: [] });
    await page.goto('/app?surface=panel');
    await page.getByRole('banner').getByRole('button', { name: 'Menu' }).click();
    await page
      .getByRole('navigation', { name: 'Ratchet' })
      .getByRole('link', { name: 'Settings' })
      .click();
    await expect(page).toHaveURL(/\/app\/settings\?surface=panel$/);
    // After an in-app navigation, the page's h1 takes focus (04-UI-SPEC §7.2).
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeFocused();
    await page.getByRole('banner').getByRole('button', { name: 'Menu' }).click();
    const pages = page.getByRole('navigation', { name: 'Ratchet' });
    await expect(pages.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await pages.getByRole('link', { name: 'Workspace' }).click();
    await expect(page).toHaveURL(/\/app\?surface=panel$/);
    await expect(page.getByLabel('Ticket text')).toBeFocused();
  });

  test('says when on-device AI is not available here', async ({ page }) => {
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app');
    const strip = page.getByRole('banner');
    await expect(
      strip.getByRole('link', {
        name: 'On-device AI not available here. Open on-device AI settings',
      }),
    ).toBeVisible();
    await expect(strip.locator('.strip-dot')).toHaveCount(0);
  });

  test('offline, it shows Offline and the checks waiting for connection', async ({
    page,
    context,
  }) => {
    await script(page, { availability: 'available', calls: [] });
    await page.goto('/app');
    const strip = page.getByRole('banner');
    await expect(
      strip.getByRole('link', { name: 'On-device AI ready. Open on-device AI settings' }),
    ).toBeVisible();
    await expect(strip.getByText('Offline', { exact: true })).toHaveCount(0);
    await seedQueuedChecks(page, 2);
    await context.setOffline(true);
    await expect(strip.getByText('Offline', { exact: true })).toBeVisible();
    await expect(strip.getByText('2 checks waiting for connection', { exact: true })).toBeVisible();
    await expect(strip).toHaveText(
      /On-device AI ready\s*Offline\s*2 checks waiting for connection$/,
      { useInnerText: true },
    );

    // "Offline" is outlined as the "Sample" tag is, 1px in the caution mark (#B57800) on every
    // side, with no rule or underline under its words; the full-width test band keeps its one
    // bottom rule (finish verdict 1; UI-SPEC A17).
    const edges = (element: Element) => {
      const style = getComputedStyle(element);
      return {
        widths: [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ],
        colours: [...new Set([style.borderTopColor, style.borderBottomColor])],
        underline: style.textDecorationLine,
      };
    };
    expect(await strip.getByText('Offline', { exact: true }).evaluate(edges)).toEqual({
      widths: ['1px', '1px', '1px', '1px'],
      colours: ['rgb(181, 120, 0)'],
      underline: 'none',
    });
    expect(
      (await strip.getByText('2 checks waiting for connection', { exact: true }).evaluate(edges))
        .widths,
    ).toEqual(['0px', '0px', '0px', '0px']);
    expect((await page.locator('.test-band').evaluate(edges)).widths).toEqual([
      '0px',
      '0px',
      '1px',
      '0px',
    ]);
  });
});

test.describe('the notice stack (W2, §14)', () => {
  test('a cloud 403 blocks the cloud: Cloud blocked in the strip, and E1 with its judge line', async ({
    page,
  }) => {
    await script(page, { availability: 'available', calls: cloudRefuses(403) });
    await page.goto('/app');
    await triage(page, KETTLE);
    const blocked = page.getByRole('banner').getByRole('button', { name: 'Cloud blocked' });
    await expect(blocked).toBeVisible();
    // Outlined as a printed tag is, 1px in the critical mark (#C83A2E), with no underline at rest
    // (finish verdict 1; UI-SPEC A17).
    expect(
      await blocked.evaluate((element) => {
        const style = getComputedStyle(element);
        return [
          style.borderTopWidth,
          style.borderBottomWidth,
          style.borderLeftColor,
          style.textDecorationLine,
        ];
      }),
    ).toEqual(['1px', '1px', 'rgb(200, 58, 46)', 'none']);
    const e1 = page.locator('[data-notice="app-check"]');
    await expect(e1).toHaveAttribute('role', 'alert');
    await expect(
      e1.getByText(
        'Cloud blocked by App Check. On-device answers still work. Reload Ratchet to retry.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      e1.getByText('Judges: add your judge token in Settings, then reload.', { exact: true }),
    ).toBeVisible();
    await expect(e1.getByRole('button', { name: 'Reload Ratchet' })).toBeVisible();
    // Said once, by its own alert role: the assertive region doesn't say it a second time (code
    // review B WR-08). The strip's button moves focus to the notice.
    await expect(page.locator('.visually-hidden[role="alert"]')).toHaveText('');
    await blocked.click();
    await expect(e1).toBeFocused();
  });

  test('with a judge token stored, E1 says the token was refused and never shows it', async ({
    page,
  }) => {
    // A made-up value shaped like a judge token; only its presence may reach the screen.
    const token = '6f1e2d3c-4b5a-4c6d-8e7f-0a1b2c3d4e5f';
    await page.addInitScript((value) => localStorage.setItem('ratchet:judge-token', value), token);
    await script(page, { availability: 'available', calls: cloudRefuses(403) });
    await page.goto('/app');
    await triage(page, KETTLE);
    const e1 = page.locator('[data-notice="app-check"]');
    await expect(
      e1.getByText(
        'The judge token in use was refused. Check it in Settings, or remove it, then reload.',
        { exact: true },
      ),
    ).toBeVisible();
    expect(await page.content()).not.toContain(token);
    expect(await page.content()).not.toContain(token.slice(0, 8));
  });

  test('a cloud 429 makes it busy: Cloud busy in the strip, and E2 said once', async ({ page }) => {
    await script(page, { availability: 'available', calls: cloudRefuses(429) });
    await page.goto('/app');
    await triage(page, KETTLE);
    await expect(page.getByRole('banner').getByText('Cloud busy', { exact: true })).toBeVisible();
    const e2 = page.locator('[data-notice="cloud-busy"]');
    await expect(e2).toHaveAttribute('role', 'status');
    await expect(
      e2.getByText(
        'The cloud is over its request limit for now. On-device answers still work, and Ratchet retries checks automatically.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(e2.getByRole('button')).toHaveCount(0);
    await expect(page.locator('.visually-hidden[role="status"]')).toHaveText(
      'The cloud is over its request limit for now.',
    );
  });

  test('a page that booted offline says to reload when App Check never answers back online', async ({
    page,
    context,
  }) => {
    await script(page, { availability: 'available', calls: [] });
    await page.addInitScript(() => Object.assign(globalThis, { __RATCHET_APPCHECK__: 'hang' }));
    await page.goto('/app');
    await expect(page.getByLabel('Ticket text')).toBeVisible();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await context.setOffline(true);
    await page.reload();
    const strip = page.getByRole('banner');
    await expect(
      strip.getByRole('link', { name: 'On-device AI ready. Open on-device AI settings' }),
    ).toBeVisible();
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);

    const reconnected = Date.now();
    await context.setOffline(false);
    const stuck = page.locator('[data-notice="app-check-stuck"]');
    await expect(
      stuck.getByText(
        'Back online. Reload Ratchet to reconnect the cloud. On-device answers still work.',
        {
          exact: true,
        },
      ),
    ).toBeVisible({ timeout: 10_000 });
    // The race gave App Check its 5 s first.
    expect(Date.now() - reconnected).toBeGreaterThanOrEqual(4_500);
    await expect(stuck).toHaveAttribute('role', 'alert');
    await expect(stuck.getByRole('button', { name: 'Reload Ratchet' })).toBeVisible();
    await expect(strip.getByRole('button', { name: 'Cloud blocked' })).toBeVisible();
  });
});

test.describe('an update waits for a click (E6, APP-01)', () => {
  test('a new version shows Update ready, never reloads mid-ticket on its own, and comes in on Reload Ratchet', async ({
    page,
  }) => {
    await script(page, {
      availability: 'unavailable',
      calls: [{ task: 'triage', tier: 'cloud', text: KETTLE_ANSWER, chunks: 2, delayMs: 50 }],
    });
    await page.goto('/app');
    await expect(page.getByLabel('Ticket text')).toBeVisible();
    await controlledBy(page);
    // A ticket in progress, not yet reviewed.
    await triage(page, KETTLE);
    await expect(
      page.getByRole('region', { name: 'Triage' }).getByRole('button', { name: /^Confirm triage/ }),
    ).toBeVisible();
    await markDocument(page);

    // A deploy: the worker script changes on the server, and the page checks for it.
    await appendFile(SERVICE_WORKER, `\n// a new version, ${Date.now()}\n`);
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    const strip = page.getByRole('banner');
    const ready = strip.getByRole('button', { name: 'Update ready' });
    await expect(ready).toBeVisible({ timeout: 15_000 });
    // Mid-ticket the notice waits for the strip, and nothing reloads by itself.
    await expect(page.locator('[data-notice="update"]')).toHaveCount(0);
    await page.waitForTimeout(1_500);
    expect(await sameDocument(page)).toBe(true);

    await ready.click();
    const e6 = page.locator('[data-notice="update"]');
    await expect(
      e6.getByText(
        'A new version of Ratchet is ready. Reload Ratchet when you finish this ticket.',
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await expect(e6).toBeFocused();
    await page.waitForTimeout(500);
    expect(await sameDocument(page)).toBe(true);

    // The click is the only way in: the new version takes over and this page reloads.
    await Promise.all([
      page.waitForEvent('load'),
      e6.getByRole('button', { name: 'Reload Ratchet' }).click(),
    ]);
    await expect(page.getByRole('banner')).toBeVisible();
    expect(await sameDocument(page)).toBe(false);
    await expect(
      page.getByRole('banner').getByRole('button', { name: 'Update ready' }),
    ).toHaveCount(0);
    // The ticket was kept across the reload.
    await expect(page.getByRole('region', { name: 'Triage' })).toBeVisible();
  });
});

test.describe('keyboard shortcuts (§15.1)', () => {
  test('"?" opens them from outside a text field, and Esc closes them with focus back', async ({
    page,
  }) => {
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app');
    const well = page.getByLabel('Ticket text');
    await expect(well).toBeFocused();
    const popover = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    // In a text field "?" is just a character.
    await page.keyboard.press('?');
    await expect(well).toHaveValue('?');
    await expect(popover).toBeHidden();
    await well.fill('');

    const sample = page.getByRole('button', { name: /^Two charges on my card for one order/ });
    await sample.focus();
    await page.keyboard.press('?');
    await expect(popover).toBeVisible();
    await expect(popover).toBeFocused();
    await expect(popover.getByText('Triage ticket', { exact: true })).toBeVisible();
    await expect(popover.locator('kbd', { hasText: /^(⌘↩|Ctrl\+Enter)$/ })).toHaveCount(1);
    await expect(popover.getByText('Keyboard shortcuts', { exact: true }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(sample).toBeFocused();
  });

  test('the Keyboard shortcuts button opens them, and Close shortcuts closes them with focus back', async ({
    page,
  }) => {
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app');
    const open = page.getByRole('button', { name: 'Keyboard shortcuts', exact: true });
    await open.click();
    const popover = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(popover).toBeVisible();
    await expect(popover).toBeFocused();
    await popover.getByRole('button', { name: 'Close shortcuts' }).click();
    await expect(popover).toBeHidden();
    await expect(open).toBeFocused();
  });
});

test.describe('reconnecting (W13)', () => {
  test('back online, the strip says it is running the checks that waited, for 4 s', async ({
    page,
    context,
  }) => {
    await script(page, { availability: 'available', calls: [] });
    await page.goto('/app');
    const strip = page.getByRole('banner');
    await expect(
      strip.getByRole('link', { name: 'On-device AI ready. Open on-device AI settings' }),
    ).toBeVisible();
    await seedQueuedChecks(page, 2);
    await context.setOffline(true);
    await expect(strip.getByText('2 checks waiting for connection', { exact: true })).toBeVisible();
    const polite = page.locator('.visually-hidden[role="status"]');
    await expect(polite).toHaveText(
      'Offline. Nano answers on this device; checks wait for connection.',
    );

    await context.setOffline(false);
    const back = strip.getByText('Back online · running 2 waiting checks', { exact: true });
    await expect(back).toBeVisible();
    await expect(strip.getByText('Offline', { exact: true })).toHaveCount(0);
    await expect(polite).toHaveText('Back online · running 2 waiting checks');
    await expect(back).toBeHidden({ timeout: 6_000 });
  });
});

test.describe('at 320 px (UI-SPEC §18 overflow)', () => {
  test.use({ viewport: { width: 320, height: 800 } });

  test('the strip wraps to more rows and never cuts or scrolls a state', async ({
    page,
    context,
  }) => {
    // The longest on-device state, offline, with checks waiting.
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app?surface=panel');
    const strip = page.getByRole('banner');
    await expect(
      strip.getByRole('link', {
        name: 'On-device AI not available here. Open on-device AI settings',
      }),
    ).toBeVisible();
    await seedQueuedChecks(page, 2);
    await context.setOffline(true);
    await expect(strip.getByText('2 checks waiting for connection', { exact: true })).toBeVisible();

    const layout = await strip.evaluate((header) => {
      const box = header.getBoundingClientRect();
      const parts = [
        ...header.querySelectorAll<HTMLElement>('.lockup, .strip-state, .strip-menu'),
      ].filter((part) => part.offsetParent !== null);
      return {
        stripScrolls: header.scrollWidth > header.clientWidth,
        pageScrolls: document.documentElement.scrollWidth > window.innerWidth,
        cut: parts
          .filter((part) => {
            const rect = part.getBoundingClientRect();
            return (
              part.scrollWidth > part.clientWidth + 1 ||
              rect.left < box.left - 0.5 ||
              rect.right > box.right + 0.5
            );
          })
          .map((part) => part.textContent),
        rows: new Set(parts.map((part) => Math.round(part.getBoundingClientRect().top))).size,
        texts: parts.map((part) => part.textContent),
      };
    });
    expect(layout.stripScrolls).toBe(false);
    expect(layout.pageScrolls).toBe(false);
    expect(layout.cut).toEqual([]);
    expect(layout.rows).toBeGreaterThan(1);
    expect(layout.texts).toEqual([
      'Ratchet',
      'On-device AI not available here',
      'Menu',
      'Offline',
      '2 checks waiting for connection',
    ]);
  });
});
