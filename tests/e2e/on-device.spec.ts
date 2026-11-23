import type { BrowserContext, Page } from '@playwright/test';
import { expect, fakeNanoCreates, type NanoConfig, test } from './fixtures.ts';

// On-device AI onboarding (UI-SPEC §12, §13; ONB-01 to ONB-04, D-26, D-27) in the test build
// without a script: the live adapter runs, and so does the SDK's real on-device branch, against the
// fixture's fake LanguageModel, whose create() plays a scripted download. Nothing here reaches
// Google: every request off this machine is refused, so App Check and Remote Config fail quietly,
// and the service worker is blocked so the routes see every request.
const CONSENT_BODY =
  'Ratchet can download Gemini Nano so tickets get answered on this device, even offline. The download is about 4 GB. Chrome needs 22 GB of free disk space and an unmetered connection, not a phone hotspot or metered Wi-Fi. The cloud answers every ticket meanwhile.';
const NO_NANO = 'unavailable';

async function stayOnDevice(context: BrowserContext): Promise<void> {
  await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => route.abort());
}

// The status strip's on-device state, as its link is named (§15.3).
function stripState(page: Page, state: string) {
  return page.getByRole('link', { name: `${state}. Open on-device AI settings` });
}

// One meta value from the app's own IndexedDB; call it only after the app has opened it.
function storedMeta(page: Page, key: string): Promise<unknown> {
  return page.evaluate(
    (name) =>
      new Promise<unknown>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const read = db.transaction('meta').objectStore('meta').get(name);
          read.onsuccess = () => {
            db.close();
            resolve((read.result as { value?: unknown } | undefined)?.value);
          };
          read.onerror = () => {
            db.close();
            reject(read.error);
          };
        };
      }),
    key,
  );
}

function nano(over: Partial<NanoConfig>): NanoConfig {
  return { availability: 'downloadable', chunks: [], delayMs: 0, ...over };
}

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ context }) => {
  await stayOnDevice(context);
});

test.describe('a consented download (O4, O5, O6, O11)', () => {
  test.use({
    nano: nano({
      becomeAvailableAfterCreate: true,
      downloadProgress: [0, 0.5, 1],
      downloadStepMs: 700,
    }),
  });

  test('nothing downloads before the click; then real progress, unpacking and ready', async ({
    page,
  }) => {
    await page.goto('/app');
    await expect(page).toHaveTitle('Ratchet');
    const consent = page.getByRole('region', { name: 'Run tickets on this device' });
    await expect(consent).toBeVisible();
    await expect(consent.getByText(CONSENT_BODY, { exact: true })).toBeVisible();
    await expect(stripState(page, 'On-device AI not downloaded')).toBeVisible();
    // The page has loaded and probed: still no download.
    expect(await fakeNanoCreates(page)).toBe(0);

    await consent.getByRole('button', { name: 'Enable on-device AI' }).click();
    const downloading = page.getByRole('region', { name: 'Downloading on-device AI' });
    await expect(
      downloading.getByText('50% · You can keep working; the cloud answers meanwhile.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(downloading.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    await expect(stripState(page, 'Downloading on-device AI: 50%')).toBeVisible();

    const unpacking = page.getByRole('region', { name: 'Unpacking on-device AI' });
    await expect(
      unpacking.getByText('Almost done. Chrome is unpacking the model.', { exact: true }),
    ).toBeVisible();
    await expect(unpacking.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Unpacking');
    await expect(stripState(page, 'Unpacking on-device AI…')).toBeVisible();

    const ready = page.getByRole('region', { name: 'On-device AI ready' });
    await expect(
      ready.getByText('Nano starts practicing on your next ticket.', { exact: true }),
    ).toBeVisible();
    await expect(stripState(page, 'On-device AI ready')).toBeVisible();
    expect(await fakeNanoCreates(page)).toBe(1);
    // O11 shows for its 6 s, then the Workspace leaves on-device AI to the strip.
    await expect(ready).toBeHidden({ timeout: 10_000 });
  });

  test('"Keep using the cloud" hides the offer on this device; Settings still offers it', async ({
    page,
  }) => {
    await page.goto('/app');
    const consent = page.getByRole('region', { name: 'Run tickets on this device' });
    await consent.getByRole('button', { name: 'Keep using the cloud' }).click();
    await expect(consent).toBeHidden();
    await expect(page.getByLabel('Ticket text')).toBeFocused();
    await expect.poll(() => storedMeta(page, 'pref:hideConsent')).toBe(true);
    await page.reload();
    await expect(stripState(page, 'On-device AI not downloaded')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Run tickets on this device' })).toHaveCount(0);

    await stripState(page, 'On-device AI not downloaded').click();
    await expect(page).toHaveURL(/\/app\/settings#on-device-ai$/);
    const section = page.getByRole('region', { name: 'On-device AI' });
    await expect(section.getByText('Run tickets on this device', { exact: true })).toBeVisible();
    await expect(section.getByRole('button', { name: 'Enable on-device AI' })).toBeVisible();
    await expect(section.getByRole('button', { name: 'Keep using the cloud' })).toHaveCount(0);
    expect(await fakeNanoCreates(page)).toBe(0);
  });
});

test.describe('a download that stops (O10)', () => {
  test.use({ nano: nano({ failCreate: true, downloadStepMs: 150 }) });

  test('says so, with what to check and a way to try again', async ({ page }) => {
    await page.goto('/app');
    await page.getByRole('button', { name: 'Enable on-device AI' }).click();
    const stopped = page.getByRole('region', { name: 'The download stopped' });
    await expect(
      stopped.getByText(
        'Check your connection and free disk space, then try again. The cloud answers meanwhile.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(stopped.getByRole('button', { name: 'Enable on-device AI' })).toBeVisible();
    await expect(stripState(page, 'On-device AI not downloaded')).toBeVisible();
  });
});

test.describe('a download another Ratchet tab or panel started (O7)', () => {
  test.use({
    nano: nano({
      availability: 'downloading',
      becomeAvailableAfterCreate: true,
      downloadProgress: [0.6, 1],
      downloadStepMs: 600,
    }),
  });

  test('shows it under way, and one click on Show progress follows it', async ({ page }) => {
    await page.goto('/app');
    const elsewhere = page.getByRole('region', { name: 'On-device AI is downloading' });
    await expect(
      elsewhere.getByText('The download started in another Ratchet tab or panel.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(stripState(page, 'Downloading on-device AI')).toBeVisible();
    expect(await fakeNanoCreates(page)).toBe(0);

    await elsewhere.getByRole('button', { name: 'Show progress' }).click();
    await expect(
      page
        .getByRole('region', { name: 'Downloading on-device AI' })
        .getByText('60% · You can keep working; the cloud answers meanwhile.', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('region', { name: 'On-device AI ready' })).toBeVisible();
    expect(await fakeNanoCreates(page)).toBe(1);
  });
});

test.describe('another context’s fresh download record (O7)', () => {
  test.use({ nano: nano({}) });

  test('shows the download under way here, not the offer, before Chrome says so', async ({
    page,
  }) => {
    await page.goto('/app');
    await expect(page.getByRole('region', { name: 'Run tickets on this device' })).toBeVisible();
    // The panel recorded its download a moment ago.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('ratchet');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('meta', 'readwrite');
            tx.objectStore('meta').put({
              key: 'download:owner',
              value: { surface: 'panel', at: performance.timeOrigin + performance.now() },
            });
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
    );
    await page.reload();
    await expect(page.getByRole('region', { name: 'On-device AI is downloading' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show progress' })).toBeVisible();
    expect(await fakeNanoCreates(page)).toBe(0);
  });
});

test.describe('a browser that can’t run on-device AI (O8; ONB-03)', () => {
  test.use({ nano: nano({ availability: NO_NANO }) });

  test('the Workspace keeps its layout, says so in one line, and disables Local only', async ({
    page,
  }) => {
    await page.goto('/app');
    await expect(stripState(page, 'On-device AI not available here')).toBeVisible();
    // No card: the paste well still leads the ticket column, and the samples follow it.
    await expect(page.locator('.workspace-ticket > *').first()).toHaveClass(/paste-well/);
    await expect(page.locator('.on-device-card')).toHaveCount(0);
    const toggle = page.getByRole('switch', { name: 'Local only' });
    await expect(toggle).toHaveAttribute('aria-disabled', 'true');
    await expect(toggle).toHaveAccessibleDescription(
      'Local only needs on-device AI, which this browser can’t run.',
    );
    await expect(
      page.getByText('This browser can’t run on-device AI, so the cloud answers every ticket.'),
    ).toBeVisible();

    await page.getByRole('link', { name: 'See requirements' }).click();
    await expect(page).toHaveURL(/\/app\/settings#on-device-ai$/);
    await expect(page).toHaveTitle('Settings · Ratchet');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    const section = page.getByRole('region', { name: 'On-device AI' });
    await expect(
      section.getByText('On-device AI isn’t available in this browser', { exact: true }),
    ).toBeVisible();
    // The requirements in their fixed order, then where to see why (edge ONB-01 ordering).
    const text = (await section.textContent()) ?? '';
    const order = [
      'desktop Chrome 148 or later',
      '22 GB of free disk space',
      '16 GB of RAM with 4 or more CPU cores or a GPU with more than 4 GB of memory',
      'chrome://on-device-internals',
      'The cloud answers every ticket meanwhile.',
    ].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    await expect(section.getByRole('button', { name: 'Check availability again' })).toBeVisible();
  });

  test('Copy address copies chrome://on-device-internals, which a page can’t link to', async ({
    context,
    page,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/app/settings');
    const section = page.getByRole('region', { name: 'On-device AI' });
    await section.getByRole('button', { name: 'Copy address' }).click();
    await expect(section.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'chrome://on-device-internals',
    );
    await expect(section.getByRole('button', { name: 'Copy address' })).toBeVisible();
  });
});

test.describe('Settings (§13)', () => {
  test.use({ nano: nano({ availability: 'available' }) });

  test('loads at /app/settings with its title, On-device AI, This build, and the way back', async ({
    page,
  }) => {
    await page.goto('/app/settings');
    await expect(page).toHaveTitle('Settings · Ratchet');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    const section = page.getByRole('region', { name: 'On-device AI' });
    await expect(
      section.getByText('Gemini Nano runs on this device.', { exact: true }),
    ).toBeVisible();
    const build = page.getByRole('region', { name: 'This build' });
    await expect(
      build.getByText('Live: answers come from Gemini Nano and Gemini through Firebase AI Logic.', {
        exact: true,
      }),
    ).toBeVisible();
    await build.getByRole('button', { name: 'Keyboard shortcuts' }).click();
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page
      .getByRole('navigation', { name: 'Ratchet' })
      .getByRole('link', { name: 'Workspace' })
      .click();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page).toHaveTitle('Ratchet');
    await expect(page.getByLabel('Ticket text')).toBeVisible();
  });
});
