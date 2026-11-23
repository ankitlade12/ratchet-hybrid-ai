import type { Page } from '@playwright/test';
import { expect, script, test } from './fixtures.ts';

// The shell tells the truth (UI-SPEC W1, W13, §23; D-25, ONB-01): the status strip starts with the
// lockup, then the on-device state, then only what is present, such as Offline and the checks
// waiting for connection. Answers come from the labeled scripted adapter (D-30), and connectivity
// is Playwright's own offline emulation, never the Mac's Wi-Fi.
const TEETH = 'M6 25 L12 19 L12 25 L18 14 L18 25 L24 8 L24 25 Z';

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
    await expect(lockup.locator('.mark-teeth')).toHaveAttribute('d', TEETH);
    await expect(lockup.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    const ready = strip.getByRole('link', {
      name: 'On-device AI ready. Open on-device AI settings',
    });
    await expect(ready).toBeVisible();
    await expect(ready).toHaveAttribute('href', '/app/settings#on-device-ai');
    await expect(ready.locator('.strip-dot')).toBeVisible();
    // One row in a tab: the lockup, the nav with the Workspace current, then the states.
    const nav = strip.getByRole('navigation', { name: 'Ratchet' });
    await expect(nav.getByRole('link', { name: 'Workspace' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(strip).toHaveText(/^Ratchet\s+Workspace\s+Settings\s+On-device AI ready$/, {
      useInnerText: true,
    });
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
    // Row 1: the lockup, the on-device state and Settings.
    await expect(strip).toHaveText(/^Ratchet\s+On-device AI ready\s+Settings$/, {
      useInnerText: true,
    });
    await expect(strip.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute(
      'href',
      '/app/settings?surface=panel',
    );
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
  });
});
