import type { Page } from '@playwright/test';
import { enterJudgeToken, expect, judgeToken, pageTexts, test, tokenLeaks } from './fixtures.ts';
import { copySample, untilRoomInTheHour } from './team-cloud.ts';

// @deployed: a judge's sandbox on the deployed site (plan 04-06 Task 3 step 4 and Task 6; TEAM-05,
// D-21, D-42), run with `npm run test:ui:cloud`. A fresh profile types this machine's App Check debug
// token into Settings → Judge access at run time, as a judge pastes theirs (judgeToken: never into a
// file, a log, a title or an assertion message). It then copies one sample after the dwell and reads
// "1 reviewed ticket" once its flush lands, so production rules accept the dense create of both
// hour documents (hours, hourDetail); copies a second sample in the same UTC hour and reads
// "2 reviewed tickets" after the next pass (30 s apart), so they accept the update of both (RESEARCH
// assumption A1). The team chooser and the privacy page must load too. Cloud calls cost a few cents
// under the standing 25 USD-capped approval. The run starts only when at least 10 minutes remain in
// the UTC hour, so both copies share one hour; it waits for the next hour otherwise.
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const ROOM_MINUTES = 10;

// The count record reads the `hours` document; the Drafts group's "Drafted in the cloud" row reads
// `hourDetail` (drCopiedCloud). Its agreement cell ends in the group's n: "1 of 1", or "observed 0
// in 1" when the copy was not a light edit. Waiting for each n proves production accepted that
// document's dense create (the first flush) and its update (the second), not only the count's.
const draftsCloudRow = (page: Page) =>
  page
    .getByRole('main')
    .locator('section.forest tr.forest-row', { hasText: 'Drafted in the cloud' });

test('@deployed a judge’s sandbox counts two copied samples, created and then updated in one hour', async ({
  page,
}) => {
  test.setTimeout(20 * 60_000);
  const token = judgeToken();
  expect(token.length, 'an App Check debug token for the web app on this machine').toBeGreaterThan(
    0,
  );
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  page.on('pageerror', (error) => logged.push(`${error.name}: ${error.message}`));

  const hour = await untilRoomInTheHour(page, ROOM_MINUTES);
  await enterJudgeToken(page, token);

  // The first copy: both hour documents are created by the flush that follows.
  await copySample(page, 'missing-order');
  await page.goto('/app/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '1 reviewed ticket', exact: true })).toBeVisible({
    timeout: 90_000,
  });
  await expect(draftsCloudRow(page)).toHaveText(/(?:of|in) 1$/, { timeout: 60_000 });

  // The second copy, in the same UTC hour: both documents are updated by the next pass.
  await copySample(page, 'charged-twice');
  expect(new Date().getUTCHours(), 'both copies in one UTC hour').toBe(hour);
  await page.goto('/app/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '2 reviewed tickets', exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expect(draftsCloudRow(page)).toHaveText(/(?:of|in) 2$/, { timeout: 60_000 });

  // The team chooser and the privacy page load on the deployed site.
  await page.goto('/app/team');
  await expect(page.getByRole('group', { name: 'Create or join a team' })).toBeVisible({
    timeout: 30_000,
  });
  await page.goto('/app/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();

  // No part of the token anywhere the run can see: the page's text, every field, the console.
  expect(tokenLeaks(await pageTexts(page), token), 'token parts on the privacy page').toBe(0);
  expect(tokenLeaks(logged, token), 'token parts in the console').toBe(0);
});

// @enforced: with App Check enforced on Firestore (D-21), a visitor with no token. Run only with
// RATCHET_ENFORCED=1, after the console's Enforce click has had its 15 minutes, with
// `--grep @enforced`. The Workspace must still work, and the dashboard must say what it can: it shows
// the team's data (headless Chrome passed attestation), or the page says why it can't (E14, "Cloud
// blocked by App Check.", or E13, the team's data can't be reached). Which one is recorded in the
// output, as a word; neither is a failure, and a dashboard that shows neither is.
test('@enforced without a judge token the Workspace works and the dashboard loads or says why not', async ({
  page,
}) => {
  test.skip(process.env.RATCHET_ENFORCED !== '1', 'enforcement was not chosen');
  test.setTimeout(180_000);
  await page.goto('/app');
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Triage ticket/ })).toBeVisible();

  await page.goto('/app/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  const loaded = page.getByRole('main').getByText(/^Live · updated /);
  const blocked = page.locator('[data-notice="app-check"]');
  const unreachable = page.locator('[data-notice="team-unreachable"]');
  await expect(loaded.or(blocked).or(unreachable).first()).toBeVisible({ timeout: 90_000 });
  const outcome = (await loaded.isVisible())
    ? 'team data loaded without a token (attestation passed)'
    : (await blocked.isVisible())
      ? 'E14: Cloud blocked by App Check'
      : 'E13: the team’s data can’t be reached';
  console.log(`enforced, no token: ${outcome}`);
});
