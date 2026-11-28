import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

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
    await expect(status(page)).toHaveText('Done', { timeout: 90_000 });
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
    await expect(status(page)).toHaveText('Done', { timeout: 90_000 });
    await expect(page.locator('section.arm-sheet .sheet-skeleton')).toHaveCount(0);
  });
});
