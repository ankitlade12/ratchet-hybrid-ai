import { expect, test } from './fixtures.ts';
import { copySample, reviewedCount } from './team-cloud.ts';

// The team plane, live (plan 04-06 Task 3, step 3): vite dev on 5174 against production Firestore,
// after the rules and indexes deploy and before Hosting. vite dev serves /local-secrets.js, which
// hands the page this machine's App Check debug token, so real cloud calls go through (a few cents)
// while this spec never reads the token. A fresh profile gets a fresh anonymous sandbox; one sample,
// triaged and drafted in the cloud and copied after the dwell, must raise the sandbox dashboard's
// reviewed count by exactly 1, through the recorder, the outbox, the flusher and production rules.
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('@live a copied sample raises the anonymous sandbox’s dashboard count by 1', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto('/app/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  // The count before: none on a fresh profile, once the sandbox has started and its counts loaded.
  await expect.poll(() => reviewedCount(page), { timeout: 60_000 }).not.toBeNull();
  const before = (await reviewedCount(page)) ?? 0;

  await copySample(page, 'missing-order');

  // Opening the dashboard asks the flusher to run; one pass runs every 30 s while it is open.
  await page.goto('/app/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect.poll(() => reviewedCount(page), { timeout: 90_000 }).toBe(before + 1);
});
