import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { openRecordings } from '../../packages/router/scripts/replay.ts';
import {
  createChannelTurn,
  eventDigest,
  type PolicyName,
  planPair,
  type Recordings,
  type RunName,
  replayPair,
} from '../../packages/router/src/index.ts';
import { expect, script, test } from './fixtures.ts';

// The replay lab's comparison in the test build (05-UI-SPEC §10, §11 L1 to L8; D-09, D-10, D-12;
// LAB-03, LAB-04): Ratchet against Always cloud and Prefer on device on one learning curve, with the
// three arm sheets that set D-10's measures upright, every figure from the shared report core; and
// the lab opens no `ratchet` database and sends nothing to Google or Firebase. Run on
// RATCHET_UI_PORT=4305.
const LAB = '/app/lab';

// A Google, Firebase or reCAPTCHA host (D-05, A11): recorded mode makes no request to any of them.
const GOOGLE_HOST =
  /googleapis\.com|firebaseio\.com|firebaseinstallations|firebaseappcheck|recaptcha|gstatic/i;

function watch(page: Page): { google: string[]; pack: string[] } {
  const seen = { google: [] as string[], pack: [] as string[] };
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (GOOGLE_HOST.test(url.hostname)) seen.google.push(url.hostname);
    if (url.pathname.startsWith('/lab-pack/')) seen.pack.push(url.pathname);
  });
  return seen;
}

function databases(page: Page): Promise<string[]> {
  return page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name ?? ''));
}

type ReportPoint = { triageAgree50: { rate: number | null } };

// A committed report's series: what the curve must draw, read here from the file itself.
function committed(name: string): ReportPoint[] {
  const file = new URL(`../../packages/router/reports/${name}.json`, import.meta.url);
  return (JSON.parse(readFileSync(file, 'utf8')) as { series: ReportPoint[] }).series;
}

const status = (page: Page) => page.locator('.lab-status');
const sheet = (page: Page, name: string): Locator =>
  page.getByRole('region', { name, exact: true });
const row = (section: Locator, id: string): Locator => section.locator(`[data-row="${id}"] dd`);

// The time each pair took in this browser, from the lab's own performance measures.
function replayTimes(page: Page): Promise<{ name: string; ms: number }[]> {
  return page.evaluate(() =>
    performance
      .getEntriesByType('measure')
      .filter((entry) => entry.name.startsWith('ratchet-lab:'))
      .map((entry) => ({ name: entry.name, ms: entry.duration })),
  );
}

test.describe('the default comparison', () => {
  test('replays Ratchet, Always cloud and Prefer on device, lead first, on one curve and three sheets', async ({
    page,
  }) => {
    const seen = watch(page);
    const started = Date.now();
    await page.goto(LAB);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    const wall = Date.now() - started;

    // The three sheets, in order, by name.
    const names = await page
      .locator('.arm-sheets > section.arm-sheet')
      .evaluateAll((sections) =>
        sections.map((section) => section.querySelector('.arm-name')?.textContent?.trim()),
      );
    expect(names).toEqual(['Ratchet', 'Always cloud', 'Prefer on device']);
    for (const name of names) {
      await expect(sheet(page, name ?? '').locator('.arm-state')).toHaveText(
        'Recorded · Arrival order',
      );
    }

    // Ratchet's measures, from the shared outcome row.
    const ratchet = sheet(page, 'Ratchet');
    await expect(row(ratchet, 'R1')).toContainText('107 on the device');
    await expect(row(ratchet, 'R1')).toContainText('193 in the cloud');
    await expect(row(ratchet, 'R2')).toContainText('34.3% · 103 of 300');
    await expect(row(ratchet, 'R3')).toContainText('Triage 95.8% · 160 of 167');
    await expect(row(ratchet, 'R3')).toContainText('likely 91.6–98.0%');
    await expect(row(ratchet, 'R4')).toContainText('3.9% · 4 of 103');
    await expect(row(ratchet, 'R5')).toContainText('observed 0 in 85');
    await expect(row(ratchet, 'R6')).toContainText('Triage: none, before or after the Volt line.');
    await expect(row(ratchet, 'R6')).toContainText(
      'Urgency: Billing charge from ticket 24 and Warranty claim from ticket 298; neither recovered.',
    );
    await expect(row(ratchet, 'R7')).toContainText('229 made · 77 fewer than Always cloud');
    await expect(row(ratchet, 'R7')).toContainText(
      'about $0.06 less, estimated at list price on Nov 21, 2026',
    );
    await expect(row(ratchet, 'R8')).toContainText(
      'On the device: 6.99 s median · 9 in 10 within 8.91 s (n=296)',
    );
    await expect(row(ratchet, 'R9')).toContainText(
      'Triage right: 100.0% · 30 of 30 · likely 88.6–100.0%',
    );
    await expect(row(ratchet, 'R9')).toContainText('Local share: 20 of 30');
    // An urgency mark routes nothing, so no urgency line says the cloud.
    const urgency = (await row(ratchet, 'R6').locator('.sheet-line').allTextContents()).find(
      (text) => text.startsWith('Urgency'),
    );
    expect(urgency).not.toMatch(/cloud/);

    // Always cloud never answers on the device, and has nothing to score.
    const cloud = sheet(page, 'Always cloud');
    await expect(row(cloud, 'R1')).toContainText('On the device: observed 0 in 300');
    await expect(row(cloud, 'R2')).toHaveText('observed 0 in 300');
    await expect(row(cloud, 'R3')).toHaveText('No on-device answers to score.');
    await expect(row(cloud, 'R7')).toContainText('306 made · the comparison for the others');

    // Prefer on device answers on the device on every ticket it can, with its unchecked urgency
    // downgrades shown and its fall in agreement in the last 50 tickets.
    const prefer = sheet(page, 'Prefer on device');
    await expect(row(prefer, 'R1')).toContainText('298 on the device');
    await expect(row(prefer, 'R5')).toContainText('22 of 85');
    await expect(row(prefer, 'R5')).toContainText('This policy has no urgency checks.');
    await expect(row(prefer, 'R6')).toContainText(
      'With no trust test, this policy kept answering them on the device.',
    );
    await expect(prefer.getByRole('button', { name: 'What is Prefer on device?' })).toBeVisible();

    // The curve: three arms, the shift and its label, the station at 128, and the summary.
    const curve = page.locator('section.lab-curve');
    await expect(curve.locator('[data-curve-arm]')).toHaveCount(3);
    await expect(curve.locator('svg').getByText('Volt line from ticket 201')).toBeVisible();
    await expect(curve.locator('svg [data-station]')).toHaveAttribute('data-station', '128');
    await expect(curve.locator('.lab-curve-summary')).toHaveText(
      'Ratchet’s local share was 103 of 300 tickets. Its trust reached the 90% needed at ticket 128, and over the last 50 tickets its local share was 33 of 50, with Nano matching 32 of 33 final answers. Prefer on device’s local share over the last 50 was 50 of 50, with Nano matching 39 of 50. Always cloud’s local share was observed 0 in 300.',
    );
    await expect(curve.locator('.lab-curve-note')).toHaveText(
      'Always cloud never asks Nano, so it has nothing to score here.',
    );
    // Always cloud's line has nothing to draw in panel B; Prefer on device's and Ratchet's do.
    await expect(
      curve.locator('[data-curve-arm="always-cloud|stream"] [data-series="matched"] path'),
    ).toHaveAttribute('data-points', '0');
    await expect(
      curve.locator('[data-curve-arm="firebase-default|zeroshot"] [data-series="matched"] path'),
    ).toHaveAttribute(
      'data-points',
      String(
        committed('firebase-default-zeroshot').filter((point) => point.triageAgree50.rate !== null)
          .length,
      ),
    );
    // Each arm keeps its marker shape: Ratchet's squares, Prefer on device's triangles, Always
    // cloud's diamonds, six on each line of panel A.
    await expect(
      curve.locator(
        '[data-curve-arm="ratchet|stream"] [data-series="local-share"] rect.curve-marker',
      ),
    ).toHaveCount(6);
    await expect(
      curve.locator(
        '[data-curve-arm="firebase-default|zeroshot"] [data-series="local-share"] polygon.curve-marker',
      ),
    ).toHaveCount(6);
    // In a wide tab each line carries its name in the end-label gutter.
    await expect(curve.locator('[data-end-label="ratchet|stream"]').first()).toContainText(
      'Ratchet66.0%',
    );

    // The method card's bases come from Always cloud's replay.
    await expect(page.locator('.lab-bases')).toHaveText(
      'Cloud calls are compared with Always cloud’s replay of the same tickets: 306 calls for 300 tickets, 6 of them retries after the 8 s deadline. Savings are estimated at list price on Nov 21, 2026. Ratchet scores Nano only on tickets whose similar past tickets agree on a category; Prefer on device is scored on every ticket Nano answered.',
    );

    // Six pairs replayed: the three arms, then their held-out pairs; each logged.
    const times = await replayTimes(page);
    expect(times.map((time) => time.name)).toEqual([
      'ratchet-lab:ratchet:stream',
      'ratchet-lab:always-cloud:stream',
      'ratchet-lab:firebase-default:zeroshot',
      'ratchet-lab:ratchet:frozen',
      'ratchet-lab:always-cloud:frozen',
      'ratchet-lab:firebase-default:frozen',
    ]);
    const total = times.reduce((sum, time) => sum + time.ms, 0);
    console.log(
      `lab: the default view replayed ${times.length} pairs in ${Math.round(total)} ms of replay (${times
        .map((time) => `${time.name.slice('ratchet-lab:'.length)} ${Math.round(time.ms)} ms`)
        .join(', ')}), ${wall} ms from navigation to Done`,
    );
    test.info().annotations.push({
      type: 'replay-time',
      description: `${times.length} pairs, ${Math.round(total)} ms of replay, ${wall} ms to Done`,
    });

    // Nothing was written or sent.
    expect(await databases(page)).not.toContain('ratchet');
    expect(seen.google).toEqual([]);
  });

  test('shows every sheet’s anatomy and the curve’s frame while the data loads, then values in place', async ({
    page,
  }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/lab-pack/ratchet-tickets-300.json', async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(LAB);
    await expect(status(page)).toHaveText('Loading and checking the replay data…');
    await expect(page.locator('.lab-playing')).toHaveText('Loading the recorded replay…');
    // Every sheet and every row are there with skeleton values, and the curve's frame and legend.
    await expect(page.locator('section.arm-sheet')).toHaveCount(3);
    await expect(page.locator('section.arm-sheet [data-row]')).toHaveCount(27);
    await expect(page.locator('section.arm-sheet .sheet-skeleton').first()).toBeVisible();
    await expect(page.locator('.lab-curve-legend')).toContainText('Volt line from ticket 201');
    await expect(page.locator('section.lab-curve svg .curve-grid').first()).toBeAttached();
    for (const name of ['Ratchet', 'Always cloud', 'Prefer on device'])
      await expect(sheet(page, name).locator('.arm-state')).toHaveText('Waiting');
    release();
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    await expect(page.locator('section.arm-sheet .sheet-skeleton')).toHaveCount(0);
  });
});

// ---- The rest of the comparison (plan 05-05 Task 2) ----

const DATASETS = fileURLToPath(
  new URL('../../apps/web/public/datasets/recordings/', import.meta.url),
);
const statusText = (page: Page) => page.locator('.lab-status-text');
const measures = (page: Page, name: string): Promise<number> =>
  page.evaluate(
    (entry) => performance.getEntriesByName(`ratchet-lab:${entry}`, 'measure').length,
    name,
  );
const curveArms = (page: Page): Promise<string[]> =>
  page
    .locator('section.lab-curve [data-curve-arm]')
    .evaluateAll((groups) => groups.map((group) => group.getAttribute('data-curve-arm') ?? ''));
const sheetNames = (page: Page, scope = '.arm-sheets') =>
  page
    .locator(`${scope} > section.arm-sheet .arm-name`)
    .evaluateAll((names) => names.map((name) => name.textContent?.trim() ?? ''));

// Slows the page's own work (Chrome's CPU throttling), so a switch lands in the middle of a replay.
async function slowDown(page: Page, rate: number): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate });
}

const OTHER_NAMES = [
  'Tests, no examples',
  'Examples, no tests',
  'Similar tickets only',
  'Ratchet, no double-checks',
  'Ratchet, inattentive agent',
];

test.describe('the other five, the runs and the cache', () => {
  test('shows the other five as compact sheets with small multiples, and serves them from the cache', async ({
    page,
  }) => {
    const seen = watch(page);
    await page.goto(LAB);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    const others = page.getByRole('checkbox', { name: 'Show the other 5 policies' });
    await others.check();
    await expect(page).toHaveURL(/\?all=1$/);
    const section = page.getByRole('region', { name: 'The other 5 policies' });
    await expect(section).toContainText(
      'Each small chart shows the local share, each point covering the last 50 tickets. Thick line: the policy. Thin line: Ratchet, for reference.',
    );
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await sheetNames(page, '.lab-others .arm-sheets')).toEqual(OTHER_NAMES);
    await expect(section.locator('.small-multiple svg')).toHaveCount(5);
    await expect(section.locator('.small-multiple-caption').first()).toContainText(
      /^Local share at ticket 300: .+ · Ratchet 66\.0%$/,
    );
    const inattentive = sheet(page, 'Ratchet, inattentive agent');
    await expect(row(inattentive, 'R9')).toHaveText('Not run on the held-out tickets.');
    await expect(row(inattentive, 'R4')).toContainText('Copied wrong answers: 5 of 228 copies.');
    await expect(row(sheet(page, 'Similar tickets only'), 'R4')).toContainText(
      'by category alone: similar past tickets answer with every field empty.',
    );
    // The main curve keeps its three arms: eight lines never share one plot.
    expect((await curveArms(page)).length).toBe(3);
    const before = await row(sheet(page, 'Tests, no examples'), 'R2').textContent();
    const requests = seen.pack.length;

    // Off and on again: the same rows at once, from the cache, with no second replay or request.
    await others.uncheck();
    await expect(page.getByRole('region', { name: 'The other 5 policies' })).toHaveCount(0);
    await expect(page).toHaveURL(/\/app\/lab$/);
    await others.check();
    await expect(status(page)).toHaveText(/^Done/);
    await expect(row(sheet(page, 'Tests, no examples'), 'R2')).toHaveText(before ?? '');
    for (const pair of [
      'cascade-no-learning:zeroshot',
      'bank-no-gates:stream',
      'vote-only:stream',
      'ratchet-no-shadow:stream',
      'inattentive:inattentive',
      'ratchet:stream',
    ])
      expect(await measures(page, pair), pair).toBe(1);
    expect(seen.pack.length).toBe(requests);
    expect(seen.google).toEqual([]);
  });

  test('shows Ratchet on the shuffled order against arrival order, with no shift, from the selector', async ({
    page,
  }) => {
    await page.goto(LAB);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    await page.getByRole('radio', { name: 'Shuffled order' }).check();
    await expect(page).toHaveURL(/\?run=shuffled$/);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await sheetNames(page)).toEqual(['Ratchet · shuffled order', 'Ratchet · arrival order']);
    expect(await curveArms(page)).toEqual(['ratchet|stream', 'ratchet|shuffled']);
    const curve = page.locator('section.lab-curve');
    await expect(curve.locator('svg [data-shift]')).toHaveCount(0);
    await expect(curve.locator('svg.curve-svg')).toContainText('Tickets, in shuffled order');
    await expect(curve.locator('.lab-curve-summary')).toHaveText(
      'In a shuffled order, Ratchet’s local share was 94 of 300 tickets (103 in arrival order). Its trust reached the 90% needed at ticket 140 (128 in arrival order).',
    );
    await expect(page.locator('.lab-controls')).toContainText(
      'The same 300 tickets in a shuffled order, so the Volt tickets are spread through the run: Ratchet against Ratchet in arrival order.',
    );
    const others = page.getByRole('checkbox', { name: 'Show the other 5 policies' });
    await expect(others).toBeDisabled();
    await expect(page.locator('.lab-controls')).toContainText(
      'Only Ratchet was recorded in this order.',
    );
    // The run views keep rows R1 to R8 and compare their calls with Always cloud.
    const shuffled = sheet(page, 'Ratchet · shuffled order');
    await expect(shuffled.locator('[data-row]')).toHaveCount(8);
    await expect(row(shuffled, 'R6')).toContainText('Triage: none.');
    await expect(row(shuffled, 'R7')).toContainText('fewer than Always cloud');
  });

  test('opens the second recording and the other five from the URL', async ({ page }) => {
    await page.goto(`${LAB}?run=second`);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await sheetNames(page)).toEqual([
      'Ratchet · second recording',
      'Ratchet · first recording',
    ]);
    await expect(page.locator('.lab-curve-legend')).toContainText('Second recording');
    await expect(page.locator('.lab-curve-legend')).toContainText('First recording');
    await expect(page.getByRole('radio', { name: 'Second recording' })).toBeChecked();
    await expect(page.locator('.lab-controls')).toContainText('Only Ratchet was recorded twice.');
    await expect(page.locator('section.lab-curve .lab-curve-summary')).toHaveText(
      'On a second recording, Ratchet’s local share was 103 of 300 tickets (103 on the first), with Nano matching 160 of 167 final answers (160 of 167).',
    );
    await page.goto(`${LAB}?all=1`);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await sheetNames(page, '.lab-others .arm-sheets')).toEqual(OTHER_NAMES);
    await expect(page.getByRole('checkbox', { name: 'Show the other 5 policies' })).toBeChecked();
    await page.goto(`${LAB}?run=elsewhere&all=1`);
    await expect(page.getByRole('radio', { name: 'Arrival order' })).toBeChecked();
  });

  test('switching to the shuffled order mid-replay shows only the shuffled view’s arms', async ({
    page,
  }) => {
    await slowDown(page, 20);
    await page.goto(LAB);
    await expect(status(page)).toContainText('Replaying Ratchet', { timeout: 60_000 });
    await page.getByRole('radio', { name: 'Shuffled order' }).check();
    // At once, and through the rest of the replay, only the shuffled view's two arms and sheets.
    expect(await curveArms(page)).toEqual(['ratchet|stream', 'ratchet|shuffled']);
    expect(await sheetNames(page)).toEqual(['Ratchet · shuffled order', 'Ratchet · arrival order']);
    await expect(page.getByRole('region', { name: 'Always cloud', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Prefer on device', exact: true })).toHaveCount(
      0,
    );
    await slowDown(page, 1);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await curveArms(page)).toEqual(['ratchet|stream', 'ratchet|shuffled']);
    await expect(sheet(page, 'Ratchet · shuffled order').locator('.arm-state')).toHaveText(
      'Recorded · Shuffled order',
    );
  });

  test('replays the shown pairs again from scratch, waiting while it runs', async ({ page }) => {
    await page.goto(LAB);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await measures(page, 'ratchet:stream')).toBe(1);
    await slowDown(page, 10);
    const again = page.getByRole('button', { name: 'Replay again' });
    await again.click();
    await expect(status(page)).toContainText('Replaying Ratchet');
    await expect(again).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('.lab-controls')).toContainText('Wait for this replay to finish.');
    await slowDown(page, 1);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await measures(page, 'ratchet:stream')).toBe(2);
    await expect(again).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('gives the curve and the sheets as tables', async ({ page }) => {
    await page.goto(LAB);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    const curve = page.locator('section.lab-curve');
    await curve.getByRole('button', { name: 'Show as table' }).click();
    const local = curve.getByRole('table', {
      name: 'Local share, each point covering the last 50 tickets',
    });
    await expect(local.locator('tbody tr')).toHaveCount(12);
    await expect(local.locator('thead th')).toHaveText([
      'Ticket',
      'Ratchet',
      'Always cloud',
      'Prefer on device',
    ]);
    await expect(local.locator('tbody tr').last()).toContainText('66.0%(33 of 50)');
    const agree = curve.getByRole('table', {
      name: 'Nano matched the final answer, each point covering the last 50 tickets',
    });
    await expect(agree.locator('tbody tr').last()).toContainText('no on-device answers');
    await curve.getByRole('button', { name: 'Show every ticket' }).click();
    await expect(local.locator('tbody tr')).toHaveCount(50);
    await curve.getByRole('button', { name: 'Show 50 more' }).click();
    await expect(local.locator('tbody tr')).toHaveCount(100);

    await page.getByRole('button', { name: 'Show as tables' }).click();
    const outcomes = page.getByRole('table', {
      name: 'Outcomes by policy · recorded · Arrival order',
    });
    await expect(outcomes.locator('tbody tr')).toHaveCount(3);
    await expect(outcomes.locator('tbody tr').first()).toContainText('34.3% · 103 of 300');
    await expect(outcomes.locator('tbody tr').first()).toContainText(
      'Triage: none · Urgency: Billing charge from ticket 24, Warranty claim from ticket 298',
    );
    const calls = page.getByRole('table', {
      name: 'Cloud calls and times by policy · recorded · Arrival order',
    });
    await expect(calls.locator('tbody tr').first()).toContainText('77 fewer');
    const held = page.getByRole('table', { name: 'On 30 held-out tickets' });
    await expect(held.locator('tbody tr')).toHaveCount(3);
  });
});

// A cloud record Always cloud asks for and no other pair of the default view does: removing it plants
// a miss in Always cloud alone. Found by replaying each pair in Node over a Map that logs its reads.
async function cloudKeys(recordings: Recordings, policy: PolicyName, run: RunName) {
  const plan = planPair(recordings, policy, run, { kind: 'all' });
  const used = new Set<string>();
  const cloud = new Map(plan.records.cloud);
  const logged = new Proxy(cloud, {
    get(target, property) {
      if (property === 'get')
        return (key: string) => {
          used.add(key);
          return target.get(key);
        };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const channel = createChannelTurn();
  try {
    await replayPair(
      { ...plan, records: { device: plan.records.device, cloud: logged } },
      { macrotask: channel.turn },
    );
  } finally {
    channel.close();
  }
  return used;
}

async function nodeDigest(recordings: Recordings, policy: PolicyName, run: RunName) {
  const plan = planPair(recordings, policy, run, { kind: 'all' });
  const channel = createChannelTurn();
  try {
    return await eventDigest((await replayPair(plan, { macrotask: channel.turn })).events);
  } finally {
    channel.close();
  }
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

type Manifest = { files: { name: string; bytes: number; sha256: string }[] };

// Serves the manifest with one file's entry replaced or added, and that file's bytes, consistently.
async function serveFile(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  const manifest = (await (await page.request.get('/lab-pack/manifest.json')).json()) as Manifest;
  const entry = { name, bytes: bytes.byteLength, sha256: sha256(bytes) };
  const files = manifest.files.some((file) => file.name === name)
    ? manifest.files.map((file) => (file.name === name ? entry : file))
    : [...manifest.files, entry];
  await page.route('**/lab-pack/manifest.json', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ ...manifest, files }),
    }),
  );
  await page.route(`**/lab-pack/${name}`, (route) =>
    route.fulfill({ contentType: 'application/json', body: Buffer.from(bytes) }),
  );
}

test.describe('the comparison’s honest states', () => {
  test.use({ serviceWorkers: 'block' });
  let recordings: Recordings;
  test.beforeAll(async () => {
    recordings = await openRecordings(DATASETS);
  });

  test('a missing recording shows E25 on Always cloud’s sheet only, and the other sheets keep their values', async ({
    page,
  }) => {
    const theirs = await cloudKeys(recordings, 'always-cloud', 'stream');
    const others = new Set([
      ...(await cloudKeys(recordings, 'ratchet', 'stream')),
      ...(await cloudKeys(recordings, 'ratchet', 'frozen')),
      ...(await cloudKeys(recordings, 'firebase-default', 'zeroshot')),
      ...(await cloudKeys(recordings, 'firebase-default', 'frozen')),
    ]);
    const planted = [...theirs].find((key) => !others.has(key));
    expect(planted).toBeDefined();
    const text = await (await page.request.get('/lab-pack/run-cloud-records.jsonl')).text();
    const kept = text
      .split('\n')
      .filter((line) => line === '' || (JSON.parse(line) as { key: string }).key !== planted)
      .join('\n');
    expect(kept.length).toBeLessThan(text.length);
    await serveFile(page, 'run-cloud-records.jsonl', new TextEncoder().encode(kept));
    await page.goto(LAB);
    await expect(statusText(page)).toHaveText('Done · Always cloud couldn’t be replayed', {
      timeout: 90_000,
    });
    const cloud = sheet(page, 'Always cloud');
    await expect(cloud.getByRole('status')).toContainText(
      'Ratchet couldn’t replay this policy: a recorded answer was missing, so nothing was made up to fill it. The other policies are unaffected.',
    );
    await expect(cloud.getByRole('button', { name: 'Replay again' })).toHaveCount(0);
    await expect(cloud.locator('[data-row]')).toHaveCount(0);
    await expect(page.locator('.lab-curve-legend')).toContainText('Always cloud · not replayed');
    expect(await curveArms(page)).toEqual(['firebase-default|zeroshot', 'ratchet|stream']);
    // The other sheets keep their own numbers; Ratchet's calls are counted without the comparison.
    await expect(row(sheet(page, 'Ratchet'), 'R2')).toContainText('34.3% · 103 of 300');
    await expect(row(sheet(page, 'Ratchet'), 'R7')).toContainText('229 made');
    await expect(row(sheet(page, 'Ratchet'), 'R7')).not.toContainText('Always cloud');
    await expect(row(sheet(page, 'Prefer on device'), 'R5')).toContainText('22 of 85');
  });

  test('a replay that differs from the published evaluation shows E26 and keeps its numbers', async ({
    page,
  }) => {
    const digests = {
      format: 'ratchet-eval-digests',
      version: 1,
      sourceCommit: { head: 'test', dirty: false },
      pairs: [
        { policy: 'ratchet', run: 'stream', events: '0'.repeat(64), report: 'a'.repeat(64) },
        {
          policy: 'always-cloud',
          run: 'stream',
          events: await nodeDigest(recordings, 'always-cloud', 'stream'),
          report: 'a'.repeat(64),
        },
        {
          policy: 'firebase-default',
          run: 'zeroshot',
          events: await nodeDigest(recordings, 'firebase-default', 'zeroshot'),
          report: 'a'.repeat(64),
        },
      ],
      seed: { name: 'seed.json', sha256: 'b'.repeat(64) },
    };
    await serveFile(page, 'digests.json', new TextEncoder().encode(JSON.stringify(digests)));
    await page.goto(LAB);
    await expect(statusText(page)).toHaveText(
      'Done · Ratchet differs from the published evaluation',
      { timeout: 90_000 },
    );
    const notice = page.locator('.lab-notice');
    await expect(notice).toContainText(
      'This replay differs from Ratchet’s published evaluation for Ratchet. The numbers below come from this browser’s replay. Reload Ratchet to try again.',
    );
    await expect(notice.getByRole('button', { name: 'Reload Ratchet' })).toBeVisible();
    await expect(row(sheet(page, 'Ratchet'), 'R2')).toContainText('34.3% · 103 of 300');
  });

  // Every replay the default view shows: the three arms, and the three held-out pairs their last rows
  // read. The digests the lab is served for them are what Node's own replay gives, so a replay that
  // went unchecked would show.
  const DEFAULT_PAIRS = [
    ['ratchet', 'stream'],
    ['always-cloud', 'stream'],
    ['firebase-default', 'zeroshot'],
    ['ratchet', 'frozen'],
    ['always-cloud', 'frozen'],
    ['firebase-default', 'frozen'],
  ] as const;

  // A digests file listing the pairs at Node's digest for each, or at the one `changed` gives.
  async function digestsFile(
    pairs: readonly (readonly [PolicyName, RunName])[],
    changed: Readonly<Record<string, string>> = {},
  ): Promise<Uint8Array> {
    const listed = await Promise.all(
      pairs.map(async ([policy, run]) => ({
        policy,
        run,
        events: changed[`${policy}|${run}`] ?? (await nodeDigest(recordings, policy, run)),
        report: 'a'.repeat(64),
      })),
    );
    return new TextEncoder().encode(
      JSON.stringify({
        format: 'ratchet-eval-digests',
        version: 1,
        sourceCommit: { head: 'test', dirty: false },
        pairs: listed,
        seed: { name: 'seed.json', sha256: 'b'.repeat(64) },
      }),
    );
  }

  test('reads Done with the match count when every shown replay matches the published evaluation', async ({
    page,
  }) => {
    await serveFile(page, 'digests.json', await digestsFile(DEFAULT_PAIRS));
    await page.goto(LAB);
    await expect(statusText(page)).toHaveText(
      'Done · 6 of 6 replays match the published evaluation',
      { timeout: 90_000 },
    );
    await expect(
      page.getByRole('button', { name: 'What does matching the published evaluation mean?' }),
    ).toBeVisible();
    await expect(page.locator('.lab-provenance')).toContainText(
      'every file matches the published list; 6 of 6 replays match the published evaluation',
    );
    await expect(page.locator('.lab-notice')).toHaveCount(0);
  });

  // The held-out pairs and Always cloud's comparison feed rows of every sheet, so they are checked
  // like the arms; a replay the digests don't list is never counted as matched.
  test('says how many of the shown replays match when the published digests list only some', async ({
    page,
  }) => {
    await serveFile(page, 'digests.json', await digestsFile(DEFAULT_PAIRS.slice(0, 3)));
    await page.goto(LAB);
    await expect(statusText(page)).toHaveText(
      'Done · 3 of 6 replays match the published evaluation',
      { timeout: 90_000 },
    );
    // The page claims no identical replays when some of what it shows was not checked.
    await expect(
      page.getByRole('button', { name: 'What does matching the published evaluation mean?' }),
    ).toHaveCount(0);
    await expect(page.locator('.lab-provenance')).toContainText(
      'every file matches the published list',
    );
    await expect(page.locator('.lab-provenance')).not.toContainText('replays match');
    await expect(page.locator('.lab-notice')).toHaveCount(0);
  });

  test('a held-out replay that differs from the published evaluation shows E26 and keeps its numbers', async ({
    page,
  }) => {
    await serveFile(
      page,
      'digests.json',
      await digestsFile(DEFAULT_PAIRS, { 'ratchet|frozen': '0'.repeat(64) }),
    );
    await page.goto(LAB);
    await expect(statusText(page)).toHaveText(
      'Done · Ratchet on the 30 held-out tickets differs from the published evaluation',
      { timeout: 90_000 },
    );
    await expect(page.locator('.lab-notice')).toContainText(
      'This replay differs from Ratchet’s published evaluation for Ratchet on the 30 held-out tickets. The numbers below come from this browser’s replay. Reload Ratchet to try again.',
    );
    await expect(
      page.getByRole('button', { name: 'What does matching the published evaluation mean?' }),
    ).toHaveCount(0);
    await expect(row(sheet(page, 'Ratchet'), 'R9')).toContainText('Local share: 20 of 30');
  });

  test('a run view checks Always cloud’s replay too, though no sheet there is Always cloud’s', async ({
    page,
  }) => {
    const run = [
      ['ratchet', 'shuffled'],
      ['ratchet', 'stream'],
      ['always-cloud', 'stream'],
    ] as const;
    await serveFile(
      page,
      'digests.json',
      await digestsFile(run, { 'always-cloud|stream': '0'.repeat(64) }),
    );
    await page.goto(`${LAB}?run=shuffled`);
    await expect(statusText(page)).toHaveText(
      'Done · Always cloud differs from the published evaluation',
      { timeout: 90_000 },
    );
    await expect(page.locator('.lab-notice')).toContainText(
      'This replay differs from Ratchet’s published evaluation for Always cloud.',
    );
  });

  // The real pack's digests list every replay each view shows, so each reads N of N.
  for (const { name, query, shown } of [
    { name: 'the default comparison', query: '', shown: 6 },
    { name: 'the other 5 policies', query: '?all=1', shown: 15 },
    { name: 'the shuffled order', query: '?run=shuffled', shown: 3 },
    { name: 'the second recording', query: '?run=second', shown: 3 },
  ]) {
    test(`matches the published evaluation on the real pack: ${name}`, async ({ page }) => {
      test.setTimeout(150_000);
      const manifest = (await (
        await page.request.get('/lab-pack/manifest.json')
      ).json()) as Manifest;
      test.skip(
        !manifest.files.some((file) => file.name === 'digests.json'),
        'no published digests in this build',
      );
      await page.goto(`${LAB}${query}`);
      await expect(statusText(page)).toHaveText(
        `Done · ${shown} of ${shown} replays match the published evaluation`,
        { timeout: 120_000 },
      );
      await expect(page.locator('.lab-notice')).toHaveCount(0);
    });
  }
});

// A chart watches its plot's width with one ResizeObserver for as long as it is on the page. A ref
// that is new on every render is torn down and set up again each time the chart redraws, which is
// every animation frame while the replays stream: a new observer, and a width read, per chart per
// frame. This counts the observers the page builds.
test.describe('the charts’ width observers', () => {
  test('are built once per chart, not once per redraw, while the replays stream', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const Native = globalThis.ResizeObserver;
      const seen = { built: 0 };
      Object.assign(globalThis, { __resizeObservers: seen });
      globalThis.ResizeObserver = class extends Native {
        constructor(callback: ResizeObserverCallback) {
          super(callback);
          seen.built += 1;
        }
      };
    });
    await page.goto(`${LAB}?all=1`);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    // The learning curve and the five small multiples.
    const charts = await page.locator('.lab-curve-plot, .small-multiple-plot').count();
    expect(charts).toBe(6);
    const built = await page.evaluate(
      () =>
        (globalThis as { __resizeObservers?: { built: number } }).__resizeObservers?.built ?? -1,
    );
    expect(built).toBe(charts);
  });
});

// ---- The lab is reachable and fits the panel (plan 05-05 Task 3; 05-UI-SPEC §7.2, §7.3, §8) ----

test.describe('the lab in the navs and the panel', () => {
  test('the tab nav’s Replay lab opens the lab from the Workspace, current and focused', async ({
    page,
  }) => {
    await script(page, { availability: 'available', calls: [] });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/app');
    const nav = page.getByRole('banner').getByRole('navigation', { name: 'Ratchet' });
    await expect(nav.getByRole('link')).toHaveText([
      'Workspace',
      'Dashboard',
      'Team',
      'Replay lab',
      'Settings',
    ]);
    const seen = watch(page);
    await nav.getByRole('link', { name: 'Replay lab' }).click();
    await expect(page).toHaveURL(/\/app\/lab$/);
    await expect(page.getByRole('heading', { name: 'Replay lab', level: 1 })).toBeFocused();
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'Replay lab' }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    // The lab's strip holds no on-device item: the lab never probes Nano.
    await expect(page.getByRole('banner').locator('.strip-state')).toHaveCount(0);
    await expect(page.getByRole('banner')).not.toContainText('On-device AI');
    expect(seen.google).toEqual([]);
  });

  test('fits the panel: the Run select, the summary in the first viewport, six links in the Menu', async ({
    page,
  }) => {
    const seen = watch(page);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${LAB}?surface=panel`);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    // The stacked controls: the run selector is a Select labeled "Run".
    const run = page.getByRole('combobox', { name: 'Run' });
    await expect(run).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Shuffled order' })).toHaveCount(0);
    // The curve's summary sentence ends inside the first viewport (§8: the panel's anchor).
    const summary = await page.locator('.lab-curve-summary').boundingBox();
    expect(summary).not.toBeNull();
    expect((summary?.y ?? 0) + (summary?.height ?? 0)).toBeLessThanOrEqual(800);
    // The sheets stack full width, and the table view is not offered in the panel.
    const boxes = await page
      .locator('.arm-sheets > section.arm-sheet')
      .evaluateAll((sections) => sections.map((section) => section.getBoundingClientRect().x));
    expect(new Set(boxes).size).toBe(1);
    await expect(page.getByRole('button', { name: 'Show as tables' })).toHaveCount(0);
    // The strip: no on-device item; the Menu's six links, Replay lab current, the panel hint kept.
    const strip = page.getByRole('banner');
    await expect(strip.locator('.strip-state')).toHaveCount(0);
    await strip.getByRole('button', { name: 'Menu' }).click();
    const links = page.getByRole('navigation', { name: 'Ratchet' });
    await expect(links.getByRole('link')).toHaveText([
      'Workspace',
      'Dashboard',
      'Team',
      'Replay lab',
      'Settings',
      'Privacy',
    ]);
    await expect(links.getByRole('link', { name: 'Replay lab' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(links.getByRole('link', { name: 'Replay lab' })).toHaveAttribute(
      'href',
      '/app/lab?surface=panel',
    );
    // Choosing another run from the Select keeps the panel hint in the URL.
    await page.keyboard.press('Escape');
    await run.selectOption('shuffled');
    await expect(page).toHaveURL(/\?surface=panel&run=shuffled$/);
    await expect(status(page)).toHaveText(/^Done/, { timeout: 90_000 });
    expect(await sheetNames(page)).toEqual(['Ratchet · shuffled order', 'Ratchet · arrival order']);
    expect(seen.google).toEqual([]);
  });
});
