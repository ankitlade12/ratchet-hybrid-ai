import type { BrowserContext } from '@playwright/test';
import { expect, fakeNanoCreates, test } from './fixtures.ts';

// On-device AI onboarding (UI-SPEC §12; ONB-01 to ONB-04, D-26, D-27) in the test build without a
// script: the live adapter runs, and so does the SDK's real on-device branch, against the
// fixture's fake LanguageModel, whose create() plays a scripted download. Nothing here reaches
// Google: every request off this machine is refused, so App Check and Remote Config fail quietly,
// and the service worker is blocked so the routes see every request.
const CONSENT_BODY =
  'Ratchet can download Gemini Nano so tickets get answered on this device, even offline. The download is about 4 GB. Chrome needs 22 GB of free disk space and an unmetered connection, not a phone hotspot or metered Wi-Fi. The cloud answers every ticket meanwhile.';

async function stayOnDevice(context: BrowserContext): Promise<void> {
  await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => route.abort());
}

test.use({ serviceWorkers: 'block' });

test.describe('a consented download (O4, O5, O6, O11)', () => {
  test.use({
    nano: {
      availability: 'downloadable',
      chunks: [],
      delayMs: 0,
      becomeAvailableAfterCreate: true,
      downloadProgress: [0, 0.5, 1],
      downloadStepMs: 700,
    },
  });

  test('nothing downloads before the click; then real progress, unpacking and ready', async ({
    context,
    page,
  }) => {
    await stayOnDevice(context);
    await page.goto('/app');
    const consent = page.getByRole('region', { name: 'Run tickets on this device' });
    await expect(consent).toBeVisible();
    await expect(consent.getByText(CONSENT_BODY, { exact: true })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'On-device AI not downloaded. Open on-device AI settings' }),
    ).toBeVisible();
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

    const unpacking = page.getByRole('region', { name: 'Unpacking on-device AI' });
    await expect(
      unpacking.getByText('Almost done. Chrome is unpacking the model.', { exact: true }),
    ).toBeVisible();
    await expect(unpacking.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Unpacking');

    const ready = page.getByRole('region', { name: 'On-device AI ready' });
    await expect(
      ready.getByText('Nano starts practicing on your next ticket.', { exact: true }),
    ).toBeVisible();
    expect(await fakeNanoCreates(page)).toBe(1);
  });
});
