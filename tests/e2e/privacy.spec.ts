import type { Page } from '@playwright/test';
import { expect, script, teamScript, test } from './fixtures.ts';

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
    await expect(page.locator('.privacy-updated')).toHaveText('Updated Nov 28, 2026.');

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

// Google's terms beside their sources, who processes data and what a reader can do (P3 to P5), with
// links that never take the side panel off Ratchet (UI-SPEC §9).
test.describe('Google’s terms, who processes data, and what you can do', () => {
  const TERMS = 'Google’s terms for cloud answers';

  test('P3: the paid tier’s sentence, with both sources beside it, each opening a new tab', async ({
    page,
  }) => {
    await page.goto(PRIVACY);
    const terms = page.getByRole('region', { name: TERMS });
    await expect(terms.getByRole('heading', { name: TERMS, level: 2 })).toBeVisible();
    await expect(terms.locator('.privacy-text')).toHaveText(
      'On the paid tier, Google doesn’t use prompts or responses to improve its products. Google keeps them for up to 55 days to detect abuse and for legal requirements, and may store them in any country where it has facilities.',
    );
    await expect(terms.locator('.privacy-sources')).toHaveText(
      'Sources: Gemini API Additional Terms of Service (opens in a new tab) (effective March 23, 2026) and the Gemini API usage policies, “Abuse monitoring” (opens in a new tab).',
    );
    for (const [name, href] of [
      [
        'Gemini API Additional Terms of Service (opens in a new tab)',
        'https://ai.google.dev/gemini-api/terms',
      ],
      [
        'Gemini API usage policies, “Abuse monitoring” (opens in a new tab)',
        'https://ai.google.dev/gemini-api/docs/usage-policies',
      ],
    ] as const) {
      const link = terms.getByRole('link', { name });
      await expect(link).toHaveAttribute('href', href);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      // The hidden words are for a screen reader: not drawn, but there.
      await expect(link.locator('.visually-hidden')).toHaveText(' (opens in a new tab)');
      expect((await link.locator('.visually-hidden').boundingBox())?.width).toBeLessThanOrEqual(1);
    }
  });

  test('P4: every Google processor, and the reCAPTCHA line with Google’s own two pages', async ({
    page,
  }) => {
    await page.goto(PRIVACY);
    const processors = page.getByRole('region', { name: 'Who processes data' });
    await expect(processors.locator('.privacy-text')).toHaveText(
      'Google runs everything Ratchet uses: Firebase Hosting, which serves Ratchet’s pages; Firebase Authentication; Cloud Firestore; Remote Config and Installations, which deliver Ratchet’s settings; App Check with reCAPTCHA Enterprise, which checks that requests come from Ratchet; and the Gemini API, through Firebase AI Logic. Ratchet runs no servers of its own and no analytics, and Firebase AI monitoring, which would log prompts, is off.',
    );
    await expect(processors.locator('.privacy-sources')).toHaveText(
      'reCAPTCHA Enterprise is covered by Google’s Privacy Policy (opens in a new tab) and Terms of Service (opens in a new tab).',
    );
    for (const [name, href] of [
      ['Privacy Policy (opens in a new tab)', 'https://policies.google.com/privacy'],
      ['Terms of Service (opens in a new tab)', 'https://policies.google.com/terms'],
    ] as const) {
      const link = processors.getByRole('link', { name });
      await expect(link).toHaveAttribute('href', href);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  test('P5: four things a reader can do, and the links to Settings’ example bank and the Team page', async ({
    page,
  }) => {
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto(PRIVACY);
    const actions = page.getByRole('region', { name: 'What you can do' });
    await expect(actions.getByRole('listitem')).toHaveText([
      'Turn on Local only before triage, and that ticket’s text stays on this device.',
      'Exclude an example so Nano stops using it, or clear the example bank to delete every example, in Settings.',
      'Sign out on the Team page, and clear this device’s example bank too if you like.',
      'Leave a team on the Team page. Counts already sent stay with the team. A lead can’t leave or hand over a team yet.',
    ]);
    await expect(actions.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/app/settings#example-bank',
    );
    await expect(actions.getByRole('link', { name: 'Team page' })).toHaveCount(2);
    for (const link of await actions.getByRole('link', { name: 'Team page' }).all()) {
      await expect(link).toHaveAttribute('href', '/app/team');
    }
    // The links are Ratchet's own: none opens a tab.
    await expect(actions.locator('a[target]')).toHaveCount(0);

    // "Settings" lands on the example bank, in Ratchet, with the card in view.
    await actions.getByRole('link', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/app\/settings#example-bank$/);
    const bank = page.getByRole('region', { name: 'Example bank' });
    await expect(bank).toBeVisible();
    await expect(bank).toHaveAttribute('id', 'example-bank');
    await expect(bank).toBeInViewport();
  });

  test('in the panel every link keeps the panel hint', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${PRIVACY}?surface=panel`);
    const actions = page.getByRole('region', { name: 'What you can do' });
    await expect(actions.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/app/settings?surface=panel#example-bank',
    );
    for (const link of await actions.getByRole('link', { name: 'Team page' }).all()) {
      await expect(link).toHaveAttribute('href', '/app/team?surface=panel');
    }
  });
});

// Deep links (§7.1, §13 P6): the place a link names is marked as the world marks a state, a flat
// sage-ground field across its heading's row inside a 1px outline-grey edge all round (04-UI-SPEC
// Amendment 4). The spec's 2px ink bar on the left is refused by DESIGN.md's No Side Stripe Rule, and
// a 2px ink ring read as the keyboard focus ring.
test.describe('deep links', () => {
  const marked = (page: Page) => page.locator('.inv-group[data-targeted="true"]');

  // A colour token as the browser resolves it, whatever the theme.
  const tokenColor = (page: Page, token: string) =>
    page.evaluate((name) => {
      const probe = document.createElement('i');
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      return resolved;
    }, token);

  test('#gemini marks that group’s heading row with a sage field in a 1px outline-grey edge, scrolls to it, and marks no other', async ({
    page,
  }) => {
    await page.goto(`${PRIVACY}#gemini`);
    const group = page.locator('#gemini');
    await expect(marked(page)).toHaveCount(1);
    await expect(group).toHaveAttribute('data-targeted', 'true');
    const title = group.locator('.inv-group-title');
    // The field is the page's own ground, and the edge is the outline grey, 1px all the way round.
    const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await expect(title).toHaveCSS('background-color', ground);
    const edge = await tokenColor(page, '--color-rule-strong');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      await expect(title).toHaveCSS(`border-${side}-width`, '1px');
      await expect(title).toHaveCSS(`border-${side}-style`, 'solid');
      await expect(title).toHaveCSS(`border-${side}-color`, edge);
    }
    // It never reads as keyboard focus, which is a 2px ink ring: no outline, and no offset ring.
    await expect(title).toHaveCSS('outline-style', 'none');
    await expect(title).toBeInViewport();
  });

  test('the mark spans the whole heading row and moves nothing', async ({ page }) => {
    // Unmarked: where the group's dot, its words and the heading row sit.
    await page.goto(PRIVACY);
    const geometry = async () => {
      const dot = await page.locator('#gemini .inv-dot').boundingBox();
      const title = await page.locator('#gemini .inv-group-title').boundingBox();
      const note = await page.locator('#gemini .inv-note').boundingBox();
      const table = await page.locator('table.inventory').boundingBox();
      if (dot === null || title === null || note === null || table === null) {
        throw new Error('the Gemini group is not drawn');
      }
      return { dot, title, note, table };
    };
    const before = await geometry();
    await page.evaluate(() => {
      location.hash = 'gemini';
    });
    await expect(page.locator('#gemini')).toHaveAttribute('data-targeted', 'true');
    // The page scrolled to the group, so compare each box with the same page's other boxes: the
    // heading's size, the dot's place inside it and the note's distance under it.
    const after = await geometry();
    expect(after.title.width).toBeCloseTo(before.title.width, 0);
    expect(after.title.height).toBeCloseTo(before.title.height, 0);
    expect(after.dot.x - after.title.x).toBeCloseTo(before.dot.x - before.title.x, 0);
    expect(after.dot.y - after.title.y).toBeCloseTo(before.dot.y - before.title.y, 0);
    expect(after.note.y - after.title.y).toBeCloseTo(before.note.y - before.title.y, 0);
    // The field runs the table's whole width and 8px past it on each side (the heading's room).
    expect(after.title.x).toBeCloseTo(after.table.x - 8, 0);
    expect(after.title.x + after.title.width).toBeCloseTo(after.table.x + after.table.width + 8, 0);
  });

  test('each of the four places is a deep link to itself', async ({ page }) => {
    for (const id of ['on-this-device', 'firestore', 'gemini', 'account']) {
      await page.goto(`${PRIVACY}#${id}`);
      await expect(marked(page)).toHaveCount(1);
      await expect(page.locator(`#${id}`)).toHaveAttribute('data-targeted', 'true');
      await expect(page.locator(`#${id} .inv-group-title`)).toBeInViewport();
    }
  });

  test('a link on the page moves the mark, and one that names no place marks none', async ({
    page,
  }) => {
    await page.goto(`${PRIVACY}#gemini`);
    await expect(page.locator('#gemini')).toHaveAttribute('data-targeted', 'true');
    await page.evaluate(() => {
      location.hash = 'firestore';
    });
    await expect(page.locator('#firestore')).toHaveAttribute('data-targeted', 'true');
    await expect(page.locator('#gemini')).not.toHaveAttribute('data-targeted', 'true');
    await expect(marked(page)).toHaveCount(1);
    await page.evaluate(() => {
      location.hash = 'nonsense';
    });
    await expect(marked(page)).toHaveCount(0);
  });

  test('“Google’s terms, below” lands on P3, which is no place, so no title is marked', async ({
    page,
  }) => {
    await page.goto(PRIVACY);
    await page.getByRole('link', { name: 'Google’s terms, below' }).click();
    await expect(page).toHaveURL(/#google-terms$/);
    await expect(
      page.getByRole('heading', { name: 'Google’s terms for cloud answers', level: 2 }),
    ).toBeInViewport();
    await expect(marked(page)).toHaveCount(0);
  });

  test('arriving from another page with a fragment lands on it, in the app, with no reload', async ({
    page,
  }) => {
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await page.evaluate(() => {
      history.pushState(null, '', '/app/privacy#account');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
    await expect(page.locator('#account')).toHaveAttribute('data-targeted', 'true');
    await expect(page.locator('#account .inv-group-title')).toBeInViewport();
  });
});

// The panel: at 360 px each row is a stacked block of the same four facts, and nothing scrolls
// sideways (UI-SPEC §19 E15 overflow and long-text, E16; SS4-34, SS4-35).
test.describe('at 360 × 800', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  // Every element of the page that sticks out past the viewport's width.
  const overflowing = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('.privacy *')]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && (box.right > innerWidth + 0.5 || box.left < -0.5);
        })
        .map((element) => `${element.tagName}.${element.className}`),
    );

  test('each row is a stacked block: its name, then Kept, Who can read it and How long', async ({
    page,
  }) => {
    await page.goto(`${PRIVACY}?surface=panel`);
    await expect(table(page)).toBeVisible();
    const rows = table(page).locator('tr.inv-row');
    await expect(rows).toHaveCount(16);
    for (const row of await rows.all()) {
      const labels = row.locator('.inv-label');
      await expect(labels).toHaveText(['Kept: ', 'Who can read it: ', 'How long: ']);
      for (const label of await labels.all()) await expect(label).toBeVisible();
      // Stacked, in this order, at one left edge.
      const boxes = await Promise.all(
        ['th', '.inv-where', '.inv-who', '.inv-how'].map((part) => row.locator(part).boundingBox()),
      );
      const [what, where, who, how] = boxes;
      expect(what && where && who && how).toBeTruthy();
      if (what && where && who && how) {
        expect(what.y).toBeLessThan(where.y);
        expect(where.y).toBeLessThan(who.y);
        expect(who.y).toBeLessThan(how.y);
        for (const box of [where, who, how]) expect(box.x).toBeCloseTo(what.x, 0);
      }
    }
    // The column heads give way to the labels: they stay for assistive technology, undrawn.
    expect((await table(page).locator('thead').boundingBox())?.width).toBeLessThanOrEqual(1);
  });

  test('long cells wrap, the Google terms and the processor list included: no sideways scroll', async ({
    page,
  }) => {
    await page.goto(PRIVACY);
    await expect(table(page)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Who processes data' })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    expect(await overflowing(page)).toEqual([]);
  });
});

test.describe('at 1280 × 800 (the tab)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the same rows are a table: the column heads drawn, the labels not, columns as the spec gives them', async ({
    page,
  }) => {
    await page.goto(PRIVACY);
    await expect(table(page)).toBeVisible();
    await expect(table(page).locator('thead')).toBeVisible();
    await expect(table(page).locator('.inv-label').first()).toBeHidden();
    await expect(table(page).locator('tr.inv-row').first()).toHaveCSS('display', 'table-row');
    // The table is at most 960px wide, in columns of 30%, 20%, 22% and 28%.
    const width = (await table(page).boundingBox())?.width ?? 0;
    expect(width).toBeLessThanOrEqual(960.5);
    const heads = await table(page)
      .locator('thead th')
      .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
    const total = heads.reduce((sum, w) => sum + w, 0);
    expect(heads.map((w) => Math.round((w / total) * 100))).toEqual([30, 20, 22, 28]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });
});

// A visitor's own case first (UIC E15 partial): the plane leaves the kind of session in meta, and the
// page, which starts no plane, reads it. A first visit has none, and the spec's order stands.
test.describe('the visitor’s own case', () => {
  const account = (page: Page) => page.locator('#account tr.inv-row .inv-lead');
  const session = (page: Page) => page.locator('tr.inv-row', { hasText: 'Your sign-in session' });

  // The session kind in the app's own IndexedDB; call it only after the app has opened the database.
  const keptKind = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<unknown>((resolve, reject) => {
          const open = indexedDB.open('ratchet');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction('meta').objectStore('meta').get('auth:kind');
            read.onsuccess = () => {
              db.close();
              resolve(read.result?.value ?? null);
            };
            read.onerror = () => {
              db.close();
              reject(read.error);
            };
          };
        }),
    );

  async function visit(page: Page, identity: 'anonymous' | 'google') {
    await script(page, { availability: 'unavailable', calls: [] });
    await teamScript(page, {
      identity:
        identity === 'anonymous'
          ? { uid: 'anonVisitor'.padEnd(28, '0'), isAnonymous: true, displayName: null }
          : { uid: 'googleVisitor'.padEnd(28, '0'), isAnonymous: false, displayName: 'Dana W.' },
    });
    // The Team page starts the plane, which records the kind of session. The plane starts after
    // the first paint, which under the full parallel suite took longer than poll's default 5 s once
    // (2026-11-24's Phase 4 regression), so this waits up to 15 s.
    await page.goto('/app/team');
    await expect(page.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
    await expect.poll(() => keptKind(page), { timeout: 15_000 }).toBe(identity);
    await page.goto(PRIVACY);
    await expect(table(page)).toBeVisible();
  }

  test('a first visit has no session on record: the spec’s order and the spec’s words', async ({
    page,
  }) => {
    await page.goto(PRIVACY);
    await expect(counts(page)).toHaveText(['none yet', 'none yet', 'none yet', 'none yet']);
    await expect(account(page)).toHaveText(['An anonymous account ID', 'With Google sign-in']);
    await expect(session(page)).toContainText(
      'Your sign-in session: an account ID and, with Google sign-in, your name, email and photo link',
    );
    await expect(session(page)).toContainText(
      'Until you sign out. An anonymous session stays until you clear this site’s data in Chrome.',
    );
  });

  test('an anonymous session: the anonymous account ID first, and the session row says so', async ({
    page,
  }) => {
    await visit(page, 'anonymous');
    await expect(account(page)).toHaveText(['An anonymous account ID', 'With Google sign-in']);
    await expect(session(page)).toContainText('Your sign-in session: an account ID');
    await expect(session(page)).not.toContainText('your name, email and photo link');
    await expect(session(page)).toContainText(
      'An anonymous session stays until you clear this site’s data in Chrome.',
    );
    // Both account rows are always there.
    await expect(page.locator('#account tr.inv-row')).toHaveCount(2);
  });

  test('a Google session: the Google account first, and the session row says so', async ({
    page,
  }) => {
    await visit(page, 'google');
    await expect(account(page)).toHaveText(['With Google sign-in', 'An anonymous account ID']);
    await expect(session(page)).toContainText(
      'Your sign-in session: an account ID, your name, email and photo link',
    );
    await expect(session(page)).toContainText('How long: Until you sign out.');
    await expect(page.locator('#account tr.inv-row')).toHaveCount(2);
    // "Not Firestore" stays with the row that holds a Google account's details.
    await expect(page.locator('#account tr.inv-row').first().locator('.inv-where')).toContainText(
      'Firebase Authentication, not Firestore',
    );
  });
});

// Settings S7 (§14): a card after "This build" that leads to the page.
test.describe('Settings leads to the page', () => {
  test('S7 comes after “This build”, says what the page holds, and links to it', async ({
    page,
  }) => {
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app/settings');
    await expect(page.getByRole('heading', { name: 'This build', level: 2 })).toBeVisible();
    await expect(page.locator('main.settings h2.card-title').last()).toHaveText('Privacy');
    const titles = await page.locator('main.settings h2.card-title').allTextContents();
    expect(titles.slice(-2).map((text) => text.trim())).toEqual(['This build', 'Privacy']);
    const privacy = page.getByRole('region', { name: 'Privacy' });
    await expect(privacy.locator('.settings-line')).toHaveText(
      'What Ratchet stores where, who can read it and how long it stays.',
    );
    const link = privacy.getByRole('link', { name: 'Read the privacy page' });
    await expect(link).toHaveAttribute('href', '/app/privacy');
    await expect(link).not.toHaveAttribute('target', /.*/);
    await link.click();
    await expect(page).toHaveURL(/\/app\/privacy$/);
    await expect(page).toHaveTitle('Privacy · Ratchet');
    // After an in-app navigation, the new page's h1 takes focus (04-UI-SPEC §7.2).
    await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeFocused();
  });

  test('in the panel, S7’s link keeps the panel hint', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app/settings?surface=panel');
    await expect(
      page.getByRole('region', { name: 'Privacy' }).getByRole('link', {
        name: 'Read the privacy page',
      }),
    ).toHaveAttribute('href', '/app/privacy?surface=panel');
  });

  test('S3 carries the example-bank anchor, and the address lands on it', async ({ page }) => {
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app/settings#example-bank');
    const bank = page.getByRole('region', { name: 'Example bank' });
    await expect(bank).toHaveAttribute('id', 'example-bank');
    await expect(bank).toBeInViewport();
  });
});

// The panel's Menu now has a page behind its Privacy link.
test('the Menu’s Privacy link opens this page, in the panel, keeping the hint', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await script(page, { availability: 'unavailable', calls: [] });
  await page.goto('/app?surface=panel');
  await page.getByRole('banner').getByRole('button', { name: 'Menu' }).click();
  await page
    .getByRole('navigation', { name: 'Ratchet' })
    .getByRole('link', { name: 'Privacy' })
    .click();
  await expect(page).toHaveURL(/\/app\/privacy\?surface=panel$/);
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeFocused();
  // The Menu marks its current page by weight and a check, as 03 §9.3's selected option does.
  await page.getByRole('banner').getByRole('button', { name: 'Menu' }).click();
  await expect(
    page.getByRole('navigation', { name: 'Ratchet' }).getByRole('link', { name: 'Privacy' }),
  ).toHaveAttribute('aria-current', 'page');
});

// 04-UI-SPEC Amendment 7: the privacy page probes nothing, so its strip prints the on-device state
// only when another page of this tab or panel has already learned it. After an in-app arrival the
// strip has the same shape as the page before it and the Menu sits where it sat; after a cold load
// there is nothing to print and it prints none.
test.describe('the strip’s on-device state and the Menu on the privacy page', () => {
  const strip = (page: Page) => page.getByRole('banner');
  const STATE = 'On-device AI not available here. Open on-device AI settings';

  async function box(locator: ReturnType<Page['locator']>) {
    const found = await locator.boundingBox();
    if (found === null) throw new Error('an element of the strip is not drawn');
    return found;
  }

  // Where the state and the Menu sit inside the strip. The test build's band sits above the strip on
  // the pages that boot a runtime and not on this static one, so the places are taken from the strip's
  // own top left.
  async function places(page: Page) {
    const frame = await box(strip(page));
    const at = async (locator: ReturnType<Page['locator']>) => {
      const found = await box(locator);
      return {
        x: found.x - frame.x,
        y: found.y - frame.y,
        width: found.width,
        height: found.height,
      };
    };
    return {
      strip: { width: frame.width, height: frame.height },
      state: await at(strip(page).getByRole('link', { name: STATE })),
      menu: await at(strip(page).getByRole('button', { name: 'Menu' })),
    };
  }

  test('in the panel, the Menu and the state sit where the page before had them', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app/settings?surface=panel');
    await expect(strip(page).getByRole('link', { name: STATE })).toBeVisible();
    const before = await places(page);
    // The long state wraps the pair under the lockup, as on the Dashboard and the Team page.
    expect(before.state.y).toBeGreaterThan(20);
    await strip(page).getByRole('button', { name: 'Menu' }).click();
    await page
      .getByRole('navigation', { name: 'Ratchet' })
      .getByRole('link', { name: 'Privacy' })
      .click();
    await expect(title(page)).toBeFocused();
    await expect(strip(page)).toHaveText(/^Ratchet\s+On-device AI not available here\s+Menu$/, {
      useInnerText: true,
    });
    const after = await places(page);
    expect(after).toEqual(before);
    // The state is a link to its settings, the panel hint kept.
    await expect(strip(page).getByRole('link', { name: STATE })).toHaveAttribute(
      'href',
      '/app/settings?surface=panel#on-device-ai',
    );
  });

  test('in a tab, the state sits at the strip’s far end after an in-app arrival', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await script(page, { availability: 'unavailable', calls: [] });
    await page.goto('/app/settings');
    await expect(strip(page).getByRole('link', { name: STATE })).toBeVisible();
    await page
      .getByRole('region', { name: 'Privacy' })
      .getByRole('link', { name: 'Read the privacy page' })
      .click();
    await expect(title(page)).toBeFocused();
    const state = await box(strip(page).getByRole('link', { name: STATE }));
    const nav = await box(strip(page).getByRole('navigation', { name: 'Ratchet' }));
    expect(state.x).toBeGreaterThan(nav.x + nav.width);
    expect(state.x + state.width).toBeGreaterThan(1280 - 48);
  });

  test('a cold load prints no state, because this page never probes Nano', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${PRIVACY}?surface=panel`);
    await expect(title(page)).toBeVisible();
    await expect(strip(page)).toHaveText(/^Ratchet\s+Menu$/, { useInnerText: true });
    await expect(strip(page).getByRole('link', { name: /On-device AI/ })).toHaveCount(0);
  });
});
