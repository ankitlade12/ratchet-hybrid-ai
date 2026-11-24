import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The privacy page (04-UI-SPEC §13; PRIV-01, D-35, D-38) in the test build: the lede and the
// inventory, grouped from this device outward, with this browser's own counts read from its
// IndexedDB; a static page that makes no request to Firebase or Google and runs none of their code;
// and a page that works offline from the precache. Run on RATCHET_UI_PORT=4126.
const PRIVACY = '/app/privacy';

// A Firebase, Google API or reCAPTCHA host, and what a bundled Firebase module carries (as
// landing.spec.ts and scripts/check-build-graph.ts name them).
const GOOGLE_HOST = /firebase|googleapis\.com$|gstatic\.com$|recaptcha|(^|\.)google\.com$/i;
const FIREBASE_CODE = ['@firebase/', 'FirebaseError'];

const TABLE = 'What Ratchet keeps, and where';

function title(page: Page) {
  return page.getByRole('heading', { name: 'Privacy', level: 1 });
}

function table(page: Page) {
  return page.getByRole('table', { name: TABLE });
}

// The four live counts, in the order the table draws them.
function counts(page: Page) {
  return table(page).locator('.inv-count');
}

// What a browser that has used Ratchet holds, written into the app's own IndexedDB the way its
// stores write it: three examples (one excluded), two tickets with their text and one whose text is
// gone, a cloud check waiting, one running, and a device sample, and counts for five reviewed
// tickets waiting to send. Call it only after the page has opened the database, so this never makes
// an empty one that lacks the app's stores.
async function seedDevice(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['examples', 'tickets', 'jobs', 'outbox'], 'readwrite');
          const at = Date.now();
          for (const id of ['e1', 'e2', 'e3']) {
            tx.objectStore('examples').put({
              id,
              ticketId: id,
              task: 'triage',
              output: { category: 'billing_charge' },
              excluded: id === 'e3',
            });
          }
          for (const [id, purged] of [
            ['t1', false],
            ['t2', false],
            ['t3', true],
          ] as const) {
            tx.objectStore('tickets').put({
              id,
              createdAt: at,
              state: purged ? 'finalized' : 'open',
              text: purged ? '' : 'Two charges on my card',
              purged,
            });
          }
          for (const [id, state, lane] of [
            ['t1:urgency_check', 'queued', 'cloud'],
            ['t2:urgency_check', 'leased', 'cloud'],
            ['t2:device_sample', 'queued', 'device'],
          ] as const) {
            tx.objectStore('jobs').put({
              id,
              ticketId: id.split(':')[0],
              state,
              notBefore: at,
              lane,
              kind: 'urgency_check',
            });
          }
          tx.objectStore('outbox').put({
            teamId: 'team-1',
            hourKey: '2026112414',
            hours: { reviewed: 3 },
            hourDetail: {},
          });
          tx.objectStore('outbox').put({
            teamId: 'team-1',
            hourKey: '2026112415',
            hours: { reviewed: 2 },
            hourDetail: {},
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

test.describe('the tracer: a reader learns where Ratchet keeps data', () => {
  test('the lede, then four places from this device outward, with this browser’s own counts', async ({
    page,
  }) => {
    await page.goto(PRIVACY);
    await expect(page).toHaveTitle('Privacy · Ratchet');
    await expect(title(page)).toBeVisible();
    // P1: the lede in the spec's words, and the date the copy was reviewed.
    await expect(page.locator('.privacy-lede')).toHaveText(
      'Ratchet keeps ticket text in this browser. It goes to Google’s Gemini API only when an answer, a double-check, an urgency check or a draft runs in the cloud, and the answer’s receipt says when. Your team’s data in Firestore holds names, roles, invite codes, the team policy and counts, never ticket text or answers.',
    );
    await expect(page.locator('.privacy-updated')).toHaveText('Updated Nov 25, 2026.');

    // P2: the table and its places, in order from this device outward, each with its dot or none.
    await expect(table(page)).toBeVisible();
    await expect(table(page).getByRole('columnheader')).toHaveText([
      'What',
      'Where it’s kept',
      'Who can read it',
      'How long it stays',
    ]);
    await expect(table(page).locator('tbody th[scope="rowgroup"]')).toHaveText([
      'On this device',
      'In your team’s Firestore',
      'Sent to Google’s Gemini API',
      'Your account',
    ]);
    await expect(table(page).locator('tbody')).toHaveCount(4);
    await expect(table(page).locator('#on-this-device .inv-dot.is-device')).toHaveCount(1);
    await expect(table(page).locator('#gemini .inv-dot.is-cloud')).toHaveCount(1);
    await expect(table(page).locator('.inv-dot')).toHaveCount(2);
    // Every row has all four facts.
    const rows = table(page).locator('tr.inv-row');
    await expect(rows).toHaveCount(16);
    for (const row of await rows.all()) {
      await expect(row.locator('th[scope="row"], td')).toHaveCount(4);
    }

    // A browser that has kept nothing: every live count says so, and the rest of the table stands.
    await expect(counts(page)).toHaveText(['none yet', 'none yet', 'none yet', 'none yet']);

    // A browser that has used Ratchet: its own counts, from its own IndexedDB.
    await seedDevice(page);
    await page.reload();
    await expect(title(page)).toBeVisible();
    await expect(counts(page)).toHaveText([
      '3 examples now',
      '2 tickets now',
      '1 waiting now',
      '5 waiting now',
    ]);
    await expect(
      page.getByRole('row', { name: /^Example bank: reviewed tickets’ text and final answers/ }),
    ).toContainText('3 examples now');
  });

  test('makes no request to Firebase or Google, and runs none of their code', async ({
    page,
    context,
    baseURL,
  }) => {
    // Every request, the service worker's precache included, and every script the page itself ran.
    const requests: string[] = [];
    context.on('request', (request) => requests.push(request.url()));
    const scripts: Promise<string>[] = [];
    page.on('response', (response) => {
      if (response.request().resourceType() === 'script') scripts.push(response.text());
    });
    await page.goto(PRIVACY);
    await expect(title(page)).toBeVisible();
    await expect(counts(page)).toHaveText(['none yet', 'none yet', 'none yet', 'none yet']);
    await page.waitForLoadState('networkidle');

    const web = requests.filter((url) => /^https?:/.test(url)).map((url) => new URL(url));
    expect(web.length).toBeGreaterThan(0);
    expect(web.filter((url) => GOOGLE_HOST.test(url.hostname)).map(String)).toEqual([]);
    const origin = new URL(baseURL ?? '').origin;
    expect(web.filter((url) => url.origin !== origin).map(String)).toEqual([]);
    const ran = await Promise.all(scripts);
    expect(ran.length).toBeGreaterThan(0);
    for (const source of ran) {
      for (const marker of FIREBASE_CODE) expect(source.includes(marker), marker).toBe(false);
    }
  });

  test('works offline: a reload is served from the precache, and the counts still read', async ({
    page,
    context,
  }) => {
    await page.goto(PRIVACY);
    await expect(title(page)).toBeVisible();
    await expect(counts(page)).toHaveText(['none yet', 'none yet', 'none yet', 'none yet']);
    await seedDevice(page);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await context.setOffline(true);
    await page.reload();
    // Served by the worker: the network is off.
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(title(page)).toBeVisible();
    await expect(table(page)).toBeVisible();
    await expect(counts(page)).toHaveText([
      '3 examples now',
      '2 tickets now',
      '1 waiting now',
      '5 waiting now',
    ]);
  });
});
