import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enterJudgeToken, expect, judgeToken, pageTexts, test, tokenLeaks } from './fixtures.ts';

// @deployed: the Remote Config kill switch reaches a deployed Workspace that was already open when
// it was published (plan 04-06 Task 5; D-33, DASH-04, SC4). The two modes are one environment
// variable, RATCHET_EXPECT_KILL_SWITCH:
//   on  - opens /app with the judge token (typed at run time, never printed), asserts the strip's
//         "On-device answers paused by Ratchet" item is absent, then writes $TMPDIR/p4-rc/ready.
//         The caller publishes the scratch template and writes the publish's epoch seconds to
//         $TMPDIR/p4-rc/published; the item must appear within 60 s of that time, and the spec
//         prints only the seconds it took.
//   off - after the restore, opens /app and asserts the item is absent.
// The Workspace keeps its real-time Remote Config listener open while the page is, so no reload
// happens. Trace, video and screenshots are off; the token never reaches a file, a log or a message.
const WORK = join(process.env.TMPDIR ?? tmpdir(), 'p4-rc');
const READY = join(WORK, 'ready');
const PUBLISHED = join(WORK, 'published');
const WITHIN_MS = 60_000;
const PUBLISH_WAIT_MS = 6 * 60_000;

// The publish's epoch seconds, once the caller has written them after this page said it was ready.
function publishedAt(readyAt: number): number | null {
  if (!existsSync(PUBLISHED)) return null;
  const seconds = Number(readFileSync(PUBLISHED, 'utf8').trim());
  // A file left from an earlier run names a time before this page was ready: not this publish.
  return Number.isInteger(seconds) && seconds * 1000 >= readyAt - 1_000 ? seconds * 1000 : null;
}

test('@deployed the paused item reaches an open Workspace, or is absent after the restore', async ({
  page,
}) => {
  test.setTimeout(12 * 60_000);
  const mode = process.env.RATCHET_EXPECT_KILL_SWITCH;
  expect(mode === 'on' || mode === 'off', 'RATCHET_EXPECT_KILL_SWITCH is "on" or "off"').toBe(true);
  const token = judgeToken();
  expect(token.length, 'an App Check debug token for the web app on this machine').toBeGreaterThan(
    0,
  );
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  page.on('pageerror', (error) => logged.push(`${error.name}: ${error.message}`));

  await enterJudgeToken(page, token);
  await page.goto('/app');
  const strip = page.getByRole('banner');
  await expect(strip.getByRole('link', { name: /^On-device AI/ })).toBeVisible({ timeout: 30_000 });
  const item = strip.getByRole('link', { name: /^On-device answers paused by Ratchet/ });

  if (mode === 'off') {
    // The restore has landed; a fresh page fetches the live template on load. Give its first fetch
    // time to apply before asserting.
    await page.waitForTimeout(15_000);
    await expect(item).toHaveCount(0);
    console.log('kill switch: the item is absent after the restore');
  } else {
    // Absent before the publish, then ready: the Workspace stays open.
    await page.waitForTimeout(5_000);
    await expect(item).toHaveCount(0);
    mkdirSync(WORK, { recursive: true });
    const readyAt = Date.now();
    writeFileSync(READY, `${Math.floor(readyAt / 1000)}\n`);

    let published: number | null = null;
    const waitUntil = Date.now() + PUBLISH_WAIT_MS;
    while (published === null && Date.now() < waitUntil) {
      await page.waitForTimeout(250);
      published = publishedAt(readyAt);
    }
    expect(published, 'the caller wrote the publish time').not.toBeNull();
    const at = published ?? 0;

    // The item must show within 60 s of the publish: no reload, the page just stays open.
    let seen: number | null = null;
    while (Date.now() < at + WITHIN_MS) {
      if (await item.isVisible()) {
        seen = Date.now();
        break;
      }
      await page.waitForTimeout(250);
    }
    expect(seen, 'the paused item appeared within 60 s of the publish').not.toBeNull();
    console.log(
      `kill switch: the item appeared ${(((seen ?? at) - at) / 1000).toFixed(1)} s after the publish`,
    );
  }

  expect(tokenLeaks(await pageTexts(page), token), 'token parts in the Workspace').toBe(0);
  expect(tokenLeaks(logged, token), 'token parts in the console').toBe(0);
});
