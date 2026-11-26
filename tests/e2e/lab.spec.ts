import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { openRecordings } from '../../packages/router/scripts/replay.ts';
import {
  createChannelTurn,
  eventDigest,
  planPair,
  replayPair,
} from '../../packages/router/src/index.ts';
import { expect, test } from './fixtures.ts';

// The replay lab in the test build (05-UI-SPEC §7, §11 L1; D-05, D-06, D-08, D-11; LAB-03): it
// replays Ratchet's recorded answers in the browser, through the same router, labeled as recorded
// from the verified stamps, with the digest the replay CLI's own code gives, and it opens no
// `ratchet` database and sends nothing to Google or Firebase. Run on RATCHET_UI_PORT=4301.
const LAB = '/app/lab';
const DATASETS = new URL('../../apps/web/public/datasets/recordings/', import.meta.url);

// A Google, Firebase or reCAPTCHA host (D-05, A11): recorded mode makes no request to any of them.
const GOOGLE_HOST =
  /googleapis\.com|firebaseio\.com|firebaseinstallations|firebaseappcheck|recaptcha|gstatic/i;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type Stamps = {
  at: string;
  macos: string;
  hardware: Record<string, string>;
  chrome: string;
  brand: string;
  nano: { version: string }[];
};

function stamps(phase: 'start' | 'end'): Stamps {
  return JSON.parse(readFileSync(new URL(`stamps-${phase}.json`, DATASETS), 'utf8')) as Stamps;
}

// What the head must say, computed here from the stamps files themselves, never from the lab's own
// words, so a drift in either shows.
function expectedHead(): string[] {
  const start = stamps('start');
  const end = stamps('end');
  const gigabytes = Math.round(Number(start.hardware['hw.memsize']) / 2 ** 30);
  const first = new Date(start.at);
  const last = new Date(end.at);
  const span =
    `${MONTHS[first.getUTCMonth()]} ${first.getUTCDate()}–${last.getUTCDate()}, ` +
    `${first.getUTCFullYear()}`;
  return [
    'Recorded outputs, replayed',
    `${start.hardware['machdep.cpu.brand_string']} Mac, ${gigabytes} GB, macOS ${start.macos}`,
    `${start.brand} ${start.chrome}`,
    `Gemini Nano ${start.nano[0]?.version}`,
    `recorded ${span}`,
  ];
}

// The digest the replay CLI's own code gives for Ratchet on the stream, computed in this process
// on a MessageChannel turn, closed after (an open port keeps Node alive).
async function nodeDigest(): Promise<string> {
  const recordings = await openRecordings(fileURLToPath(DATASETS));
  const plan = planPair(recordings, 'ratchet', 'stream', { kind: 'all' });
  const channel = createChannelTurn();
  try {
    const result = await replayPair(plan, { macrotask: channel.turn });
    return await eventDigest(result.events);
  } finally {
    channel.close();
  }
}

// Every request the page makes to a Google or Firebase host, or to the datasets folder Hosting
// never serves (the lab reads only /lab-pack/).
function watch(page: Page): { google: string[]; datasets: string[] } {
  const seen = { google: [] as string[], datasets: [] as string[] };
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (GOOGLE_HOST.test(url.hostname)) seen.google.push(url.hostname);
    if (url.pathname.startsWith('/datasets/')) seen.datasets.push(url.pathname);
  });
  return seen;
}

// The databases this origin holds, by name: the lab must leave no `ratchet` among them.
function databases(page: Page): Promise<string[]> {
  return page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name ?? ''));
}

// Slows the page's own work by a factor (Chrome's CPU throttling), so a replay that takes a second
// lasts long enough for a reload or a move away to land in the middle of it.
async function slowDown(page: Page, rate: number): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate });
}

// Records every text the status line shows, in order, from before the page's own scripts run.
async function logStatus(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const log: string[] = [];
    Object.assign(globalThis, { __labStatus: log });
    new MutationObserver(() => {
      const text = document.querySelector('.lab-status')?.textContent ?? '';
      if (text !== '' && log.at(-1) !== text) log.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (globalThis as { __labStatus?: string[] }).__labStatus ?? []);
}

const status = (page: Page) => page.locator('.lab-status');
const arm = (page: Page) => page.locator('section[data-arm="ratchet"]');

test.describe('the replay lab, recorded mode', () => {
  test('replays Ratchet on the stream, labeled as recorded, to the digest the CLI gives', async ({
    page,
  }) => {
    const seen = watch(page);
    const statuses = await logStatus(page);
    await page.goto(LAB);
    await expect(page).toHaveTitle('Replay lab · Ratchet');
    await expect(page.getByRole('heading', { name: 'Replay lab', level: 1 })).toBeVisible();

    // What plays is said as soon as the data is known, from the verified stamps.
    const playing = page.locator('.lab-playing');
    for (const part of expectedHead()) await expect(playing).toContainText(part);

    await expect(status(page)).toHaveText('Done', { timeout: 60_000 });
    // It said it was loading, then which ticket it was on, then Done.
    const said = await statuses();
    expect(said[0]).toBe('Loading and checking the replay data…');
    expect(said.some((line) => /^Replaying Ratchet · ticket \d+ of 300$/.test(line))).toBe(true);
    expect(said.at(-1)).toBe('Done');
    await expect(arm(page)).toContainText('Recorded · Arrival order');

    // The browser's digest is Node's.
    const digest = await arm(page).getAttribute('data-digest');
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(await nodeDigest());

    // How long the replay took in this browser (D-08: a pair should take about 1 to 2 s).
    const ms = await page.evaluate(
      () =>
        performance.getEntriesByName('ratchet-lab:ratchet:stream', 'measure')[0]?.duration ?? -1,
    );
    expect(ms).toBeGreaterThan(0);
    console.log(`lab: Ratchet x stream replayed in the browser in ${Math.round(ms)} ms`);
    test.info().annotations.push({
      type: 'replay-time',
      description: `${Math.round(ms)} ms in the browser`,
    });
    expect(ms, 'above 4 s a pair moves into a Worker (D-08)').toBeLessThan(4000);

    // Nothing was written or sent: no agent database, no Google or Firebase request, no datasets.
    expect(await databases(page)).not.toContain('ratchet');
    expect(seen.google).toEqual([]);
    expect(seen.datasets).toEqual([]);
  });

  test('leaves no agent database and sends nothing when reloaded mid-replay', async ({ page }) => {
    const seen = watch(page);
    await slowDown(page, 20);
    await page.goto(LAB);
    await expect(status(page)).toContainText('Replaying Ratchet');
    await page.reload();
    // The next visit starts a fresh run, from nothing carried over.
    await expect(status(page)).toContainText(
      /Loading and checking|Replaying Ratchet · ticket [1-9]\d? of 300/,
    );
    expect(await databases(page)).not.toContain('ratchet');
    await slowDown(page, 1);
    await expect(status(page)).toHaveText('Done', { timeout: 60_000 });
    expect(await databases(page)).not.toContain('ratchet');
    expect(seen.google).toEqual([]);
    expect(seen.datasets).toEqual([]);
  });

  test('leaves no agent database and sends nothing when left mid-replay', async ({ page }) => {
    const seen = watch(page);
    await slowDown(page, 20);
    await page.goto(LAB);
    await expect(status(page)).toContainText('Replaying Ratchet');
    // An in-app move to the front door, which opens no database and loads no Firebase.
    await page.evaluate(() => {
      history.pushState({}, '', '/');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(status(page)).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(await databases(page)).not.toContain('ratchet');
    expect(seen.google).toEqual([]);
    expect(seen.datasets).toEqual([]);
  });
});

// The service worker would answer a request from its precache, which page.route cannot see.
test.describe('the replay lab chunk', () => {
  test.use({ serviceWorkers: 'block' });
  const CHUNK = /\/assets\/lab-route-[^/]*\.js(\?.*)?$/;

  test('shows the strip with no on-device item, the h1 and a card of skeleton lines while it loads', async ({
    page,
  }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(CHUNK, async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(LAB, { waitUntil: 'commit' });
    const skeleton = page.locator('.lab-skeleton');
    await expect(skeleton).toHaveAttribute('aria-busy', 'true');
    await expect(skeleton.getByRole('heading', { name: 'Replay lab', level: 1 })).toBeVisible();
    await expect(skeleton.locator('.skeleton-line')).toHaveCount(3);
    // The lab never probes Nano, so the strip has nothing to say about it.
    await expect(page.getByText('Checking on-device AI…')).toHaveCount(0);
    await expect(page.locator('.strip-state')).toHaveCount(0);
    release();
    await expect(status(page)).toHaveText('Done', { timeout: 60_000 });
    await expect(page.locator('.lab-skeleton')).toHaveCount(0);
  });

  test('shows the page-load failure and Reload Ratchet when it fails to load', async ({ page }) => {
    let aborted = 0;
    await page.route(CHUNK, (route) => {
      aborted += 1;
      return route.abort();
    });
    await page.goto(LAB);
    await expect(page.locator('.notice-critical .notice-first')).toHaveText(
      'Ratchet couldn’t load this page.',
    );
    await expect(page.getByRole('button', { name: 'Reload Ratchet' })).toBeVisible();
    await expect(page.locator('.lab-skeleton')).toHaveCount(0);
    expect(aborted).toBeGreaterThan(0);
  });
});
