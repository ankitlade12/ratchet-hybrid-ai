import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { openRecordings } from '../../packages/router/scripts/replay.ts';
import {
  createChannelTurn,
  eventDigest,
  LAB_CONVENTION,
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

type ReportPoint = {
  index: number;
  route: string | null;
  source: string;
  verified: boolean;
  localShare50: number;
  triageBound: number | null;
  triageAgree50: { agree: number; n: number; rate: number | null };
};

// The committed Ratchet x stream report: the numbers the curve and its sentence must agree with,
// read here from the file and counted by this spec's own rules, never by the lab's.
function committedSeries(): ReportPoint[] {
  const file = new URL('../../packages/router/reports/ratchet-stream.json', import.meta.url);
  return (JSON.parse(readFileSync(file, 'utf8')) as { series: ReportPoint[] }).series;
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

    await expect(status(page)).toHaveText(/^Done/, { timeout: 60_000 });
    // It said it was loading, then which ticket it was on, then Done.
    const said = await statuses();
    expect(said[0]).toBe('Loading and checking the replay data…');
    expect(said.some((line) => /^Replaying Ratchet · ticket \d+ of 300$/.test(line))).toBe(true);
    expect(said.at(-1)).toMatch(/^Done/);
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

    // The curve card: its title, the Volt shift, the station where trust reached 90%, and the
    // sentence that is the figure's text, every figure the committed report's own.
    const series = committedSeries();
    const local = series.filter(
      (point) =>
        point.route === 'local' && point.verified && ['on_device', 'vote'].includes(point.source),
    ).length;
    const station = series.findIndex((point) => (point.triageBound ?? 0) >= 0.9) + 1;
    const final = series.at(-1);
    expect(final).toBeDefined();
    const recent = Math.round((final?.localShare50 ?? 0) * 50);
    const curve = page.locator('section.lab-curve');
    await expect(curve.getByRole('heading', { name: 'Learning curve', level: 2 })).toBeVisible();
    await expect(curve).toContainText(
      'Recorded · Arrival order · each point covers the last 50 tickets',
    );
    await expect(curve.locator('svg').getByText('Volt line from ticket 201')).toBeVisible();
    await expect(curve.locator('svg [data-station]')).toHaveAttribute(
      'data-station',
      String(station),
    );
    expect(station).toBe(128);
    // The sentence opens with the lead arm; the two baselines' sentences follow it (plan 05-05).
    await expect(curve.locator('.lab-curve-summary')).toContainText(
      `Ratchet’s local share was ${local} of 300 tickets. Its trust reached the 90% needed at ticket ${station}, ` +
        `and over the last 50 tickets its local share was ${recent} of 50, with Nano matching ` +
        `${final?.triageAgree50.agree} of ${final?.triageAgree50.n} final answers.`,
    );
    // The drawn lines end where the report's series ends.
    // The lead arm's lines: the curve draws each arm in its own group (plan 05-05).
    const lead = curve.locator('[data-curve-arm="ratchet|stream"]');
    const share = lead.locator('[data-series="local-share"] path');
    await expect(share).toHaveAttribute('data-points', '300');
    expect(Number(await share.getAttribute('data-last'))).toBe(final?.localShare50);
    const scored = series.filter((point) => point.triageAgree50.rate !== null);
    const matched = lead.locator('[data-series="matched"] path');
    await expect(matched).toHaveAttribute('data-points', String(scored.length));
    expect(Number(await matched.getAttribute('data-last'))).toBe(final?.triageAgree50.rate);
    // The method card prints the report core's own method statement, and where it was recorded.
    const method = page.locator('section.lab-method');
    await expect(
      method.getByRole('heading', { name: 'How this replay works', level: 2 }),
    ).toBeVisible();
    // The method note first; Prefer on device's own note follows it, since its arm is shown.
    await expect(method.locator('.lab-method-note').first()).toHaveText(LAB_CONVENTION);
    const start = stamps('start');
    const memory = Math.round(Number(start.hardware['hw.memsize']) / 2 ** 30);
    const rows = await method
      .locator('.lab-provenance-row')
      .evaluateAll((items) =>
        items.map((item) => [
          item.querySelector('dt')?.textContent,
          item.querySelector('dd')?.textContent,
        ]),
      );
    expect(rows).toEqual([
      [
        'Recorded on',
        `${start.hardware['machdep.cpu.brand_string']} (${start.hardware['hw.model']}), ${memory} GB, macOS ${start.macos}`,
      ],
      ['Browser', `${start.brand} ${start.chrome}`],
      ['On-device model', expect.stringContaining(`Gemini Nano ${start.nano[0]?.version} (base `)],
      ['Cloud model', 'Gemini 3.8 Flash'],
      ['Recorded', expect.stringMatching(/^Nov 21, 10:30 PM – Nov 22, 2:08 AM, 2026 \(UTC\)$/)],
      ['Tickets', 'ratchet-tickets-300 and 30 held-out tickets, synthetic'],
      [
        'Checked',
        'every file matches the published list; 6 of 6 replays match the published evaluation',
      ],
    ]);
    await expect(method.locator('.lab-bases')).toContainText(
      'Savings are estimated at list price on Nov 21, 2026. Ratchet scores Nano only on tickets whose similar past tickets agree on a category',
    );

    // The shift sits between tickets 200 and 201: at x(200.5) of a plot whose last marker, ticket 300,
    // is at its right edge.
    const markers = lead.locator('[data-series="local-share"] .curve-marker');
    const markerX = async (nth: number) => Number(await markers.nth(nth).getAttribute('x')) + 4;
    const plotWidth = await markerX(5);
    const shiftX = Number(await curve.locator('svg [data-shift]').first().getAttribute('x1'));
    expect(await markerX(3)).toBeCloseTo((199 / 299) * plotWidth, 1);
    expect(shiftX).toBeCloseTo((199.5 / 299) * plotWidth, 1);

    // Nothing was written or sent: no agent database, no Google or Firebase request, no datasets.
    expect(await databases(page)).not.toContain('ratchet');
    expect(seen.google).toEqual([]);
    expect(seen.datasets).toEqual([]);
  });

  test('draws the curve in the panel’s layout: the shift’s label inside the plot, the station without its label', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${LAB}?surface=panel`);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 60_000 });
    const curve = page.locator('section.lab-curve');
    const svg = curve.locator('svg.curve-svg');
    const label = svg.getByText('Volt line from ticket 201');
    await expect(label).toBeVisible();
    const box = await label.boundingBox();
    const frame = await svg.boundingBox();
    expect(box).not.toBeNull();
    expect(frame).not.toBeNull();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(frame?.x ?? 0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
      (frame?.x ?? 0) + (frame?.width ?? 0),
    );
    // The station's square always draws; its label is skipped where it would cross the edge, and
    // the summary and the legend carry it.
    await expect(svg.locator('[data-station]')).toHaveCount(1);
    await expect(svg.getByText('Trust reached 90% at ticket 128')).toHaveCount(0);
    await expect(curve.locator('.lab-curve-summary')).toContainText('at ticket 128');
    await expect(curve.getByText('Ratchet’s trust reached 90%')).toBeVisible();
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
    await expect(status(page)).toHaveText(/^Done/, { timeout: 60_000 });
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
    await expect(status(page)).toHaveText(/^Done/, { timeout: 60_000 });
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

// The honest states (§11 L8, §16 E22 to E24): the page's requests are answered or refused by the
// spec, so the service worker is blocked and page.route sees each one.
test.describe('the replay lab’s honest states', () => {
  test.use({ serviceWorkers: 'block' });
  const MANIFEST = '**/lab-pack/manifest.json';

  test('says the replay data isn’t published when the manifest answers with the app shell, and plays nothing', async ({
    page,
  }) => {
    await page.route(MANIFEST, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>Ratchet</title>',
      }),
    );
    await page.goto(LAB);
    const card = page
      .getByRole('status')
      .filter({ hasText: 'The replay data isn’t published yet' });
    await expect(card.getByRole('heading', { level: 2 })).toHaveText(
      'The replay data isn’t published yet',
    );
    await expect(card).toContainText(
      'The lab replays Ratchet’s recorded answers on 300 synthetic support tickets. That data isn’t on this site yet, so there’s nothing to replay here.',
    );
    await expect(card).toContainText(
      'Meanwhile, the Workspace’s sample tickets show Ratchet at work.',
    );
    await expect(card.getByRole('link', { name: 'Open the Workspace' })).toHaveAttribute(
      'href',
      '/app',
    );
    // No playing line, no status, no curve, no arm and no method card.
    for (const gone of [
      '.lab-playing',
      '.lab-status',
      'section.lab-curve',
      '.arm-sheet',
      '.lab-method',
    ])
      await expect(page.locator(gone)).toHaveCount(0);
    await page.goto(`${LAB}?surface=panel`);
    await expect(page.getByRole('link', { name: 'Open the Workspace' })).toHaveAttribute(
      'href',
      '/app?surface=panel',
    );
  });

  test('refuses a file that doesn’t match its manifest, runs nothing, and replays after Try again', async ({
    page,
  }) => {
    let tampered = true;
    await page.route('**/lab-pack/run-stream-progress.json', (route) =>
      tampered
        ? route.fulfill({ status: 200, contentType: 'application/json', body: '{"changed":true}' })
        : route.continue(),
    );
    await page.goto(LAB);
    const card = page.getByRole('alert').filter({ hasText: 'doesn’t match its manifest' });
    await expect(card.getByRole('heading', { level: 2 })).toHaveText(
      'The replay data on this site doesn’t match its manifest',
    );
    await expect(card).toContainText(
      'Ratchet checks every file before it replays anything, and one didn’t match, so nothing ran.',
    );
    await expect(page.locator('section.lab-curve')).toHaveCount(0);
    await expect(page.locator('.lab-playing')).toHaveCount(0);
    tampered = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(status(page)).toHaveText(/^Done/, { timeout: 60_000 });
    await expect(page.getByRole('alert').filter({ hasText: 'manifest' })).toHaveCount(0);
  });

  test('says it couldn’t reach the replay data, waits when offline, and fetches again on reconnecting', async ({
    page,
    context,
  }) => {
    const seen = watch(page);
    await page.route(MANIFEST, (route) => route.abort('connectionrefused'));
    await page.goto(LAB);
    const online = page
      .getByRole('status')
      .filter({ hasText: 'Ratchet couldn’t reach the replay data' });
    await expect(online).toContainText('Check your connection, then try again.');
    await expect(online.getByRole('button', { name: 'Try again' })).toBeVisible();
    await context.setOffline(true);
    const offline = page.getByRole('status').filter({ hasText: 'You’re offline' });
    await expect(offline).toContainText('The lab loads its replay data when you reconnect.');
    await expect(offline.getByRole('button')).toHaveCount(0);
    const strip = page.locator('header.status-strip');
    await expect(strip.getByText('Offline', { exact: true })).toBeVisible();
    await page.unroute(MANIFEST);
    await context.setOffline(false);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 60_000 });
    await expect(strip.getByText('Offline', { exact: true })).toHaveCount(0);
    expect(seen.google).toEqual([]);
  });
});
