import { appendFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import type { RatchetScript, ScriptedCall } from '../../apps/web/src/app/scripted-model.ts';
import { expect, fakeNano, type NanoConfig, type TeamScript, test } from './fixtures.ts';

// The Phase 4 screenshot round (04-UI-SPEC §22, 04-DESIGN.md §6; plan 04-06): every SS4-01 to SS4-47
// state of the test build, driven by the labeled scripted adapter and the scripted team store
// (D-30, D-40) and saved as PNGs under .work/ui/p4-round-<RATCHET_UI_ROUND>/ (git-ignored) for the
// batched review. Every state is captured at 360 × 800 (the panel) and 1280 × 800 (a tab), light
// and dark; the starred rows also at 1440 × 900, and SS4-12 at 900 × 800. A tall page is cut into
// its sections, one viewport each. No baselines: the captures are for eyes, and each test asserts
// only that its state is on screen. Every capture also records mechanical findings in
// captures.jsonl: sideways overflow, clipped text, closed selects that cut their value, elements
// past the viewport edge. Connectivity is Playwright's offline emulation, never the Mac's Wi-Fi;
// no request leaves this machine. Run on RATCHET_UI_PORT=4127.
const ROUND = process.env.RATCHET_UI_ROUND ?? '1';
const OUT = fileURLToPath(new URL(`../../.work/ui/p4-round-${ROUND}/`, import.meta.url));
const MANIFEST = `${OUT}captures.jsonl`;
mkdirSync(OUT, { recursive: true });

type Variant = {
  key: string;
  width: number;
  height: number;
  scheme: 'light' | 'dark';
  panel: boolean;
};
function variant(width: number, height: number, scheme: 'light' | 'dark', panel: boolean): Variant {
  return { key: `${width}-${scheme}`, width, height, scheme, panel };
}
const P_LIGHT = variant(360, 800, 'light', true);
const P_DARK = variant(360, 800, 'dark', true);
const T_LIGHT = variant(1280, 800, 'light', false);
const T_DARK = variant(1280, 800, 'dark', false);
const W_LIGHT = variant(1440, 900, 'light', false);
const W_DARK = variant(1440, 900, 'dark', false);
const M_LIGHT = variant(900, 800, 'light', false);
const M_DARK = variant(900, 800, 'dark', false);
const FOUR = [P_LIGHT, P_DARK, T_LIGHT, T_DARK] as const;
const STAR = [...FOUR, W_LIGHT, W_DARK] as const;
// A tab as narrow as the panel, with no panel hint: where Google's popup can open, the panel's own
// sign-in is a link to a tab (SS4-18, SS4-19), so a sign-in button can't show in the panel.
const N_LIGHT = variant(360, 800, 'light', false);
const N_DARK = variant(360, 800, 'dark', false);
const TABISH = [N_LIGHT, N_DARK, T_LIGHT, T_DARK] as const;
const PANEL = [P_LIGHT, P_DARK] as const;
const TAB = [T_LIGHT, T_DARK] as const;

// The page's clock is Sunday, Nov 22, 9:30 AM in Chicago, so every date it prints is fixed.
const NOW = Date.parse('2026-11-22T15:30:00Z');
const DAY = 86_400_000;
const NO_NANO: NanoConfig = { availability: 'unavailable', chunks: [], delayMs: 0 };

type Options = {
  script?: RatchetScript;
  team?: TeamScript;
  reducedMotion?: 'reduce' | 'no-preference';
};

async function open(browser: Browser, baseURL: string | undefined, v: Variant, o: Options = {}) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: v.width, height: v.height },
    colorScheme: v.scheme,
    reducedMotion: o.reducedMotion ?? 'no-preference',
    serviceWorkers: 'block',
    timezoneId: 'America/Chicago',
    locale: 'en-US',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => route.abort());
  await context.addInitScript(fakeNano, NO_NANO);
  await context.clock.install({ time: NOW });
  await context.addInitScript(
    (given) => Object.assign(globalThis, { __RATCHET_SCRIPT__: given }),
    o.script ?? { availability: 'unavailable', calls: [] },
  );
  if (o.team !== undefined) {
    await context.addInitScript(
      (given) => Object.assign(globalThis, { __RATCHET_TEAM_SCRIPT__: given }),
      o.team,
    );
  }
  const page = await context.newPage();
  return { context, page };
}

// What a capture finds without looking: sideways overflow, text a box cuts (an ellipsis, a hidden
// overflow), a closed select whose chosen option is wider than its well, and elements drawn past
// the viewport's edge. Findings are listed per capture in captures.jsonl.
function audit(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const name = (el: Element): string => {
      const cls =
        typeof el.className === 'string'
          ? el.className.trim().split(/\s+/).slice(0, 2).join('.')
          : '';
      return `${el.tagName.toLowerCase()}${cls === '' ? '' : `.${cls}`}`;
    };
    const measure = document.createElement('canvas').getContext('2d');
    // The shorthand `font` reads empty when a variant such as tabular-nums is set: use the longhands.
    const fontOf = (style: CSSStyleDeclaration) =>
      `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const clipped: string[] = [];
    const outside: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      if (el.closest('.visually-hidden, [hidden], svg, dialog:not([open])') !== null) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      // Nothing drawn, or clipped to a pixel on purpose (a visually hidden header row).
      if (rect.width <= 1 || rect.height <= 1) continue;
      if (el instanceof HTMLSelectElement) {
        // Chrome's customizable select wraps its closed label (select.css), so nothing is cut.
        if (style.appearance === 'base-select') continue;
        const text = el.selectedOptions[0]?.text ?? '';
        if (measure !== null) {
          measure.font = fontOf(style);
          const inner =
            el.clientWidth -
            Number.parseFloat(style.paddingLeft) -
            Number.parseFloat(style.paddingRight);
          const wide = measure.measureText(text).width;
          if (wide > inner + 0.5)
            clipped.push(`select "${text}" ${Math.round(wide)} > ${Math.round(inner)}`);
        }
        continue;
      }
      const cuts =
        style.textOverflow === 'ellipsis' ||
        style.overflowX === 'hidden' ||
        style.overflowX === 'clip';
      if (cuts && el.scrollWidth > el.clientWidth + 1 && /\S/.test(el.textContent ?? '')) {
        clipped.push(`${name(el)} ${el.scrollWidth} > ${el.clientWidth}`);
      }
      if (style.position !== 'fixed' && (rect.right > window.innerWidth + 1 || rect.left < -1)) {
        outside.push(`${name(el)} ${Math.round(rect.left)}..${Math.round(rect.right)}`);
      }
    }
    // Reading text that sets lines longer than the craft floor's 65 to 75 characters: a block of
    // more than one line whose width holds over 80 of its own average characters.
    const long: string[] = [];
    if (measure !== null) {
      for (const el of document.querySelectorAll<HTMLElement>('main p, main li, main dd')) {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        const style = getComputedStyle(el);
        if (text.length < 90 || style.display === 'none' || style.display === 'flex') continue;
        const line = Number.parseFloat(style.lineHeight);
        if (!(line > 0) || el.clientHeight < line * 1.5) continue;
        measure.font = fontOf(style);
        const sample = text.slice(0, 200);
        const average = measure.measureText(sample).width / sample.length;
        const width =
          el.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight);
        const perLine = width / average;
        if (perLine > 80) long.push(`${name(el)} ~${Math.round(perLine)}`);
      }
    }
    return {
      overflow: root.scrollWidth - root.clientWidth,
      clipped: clipped.slice(0, 8),
      outside: outside.slice(0, 8),
      long: long.slice(0, 8),
      animations: document.getAnimations().length,
    };
  });
}

type ShotOptions = {
  // Scrolled to the top of the viewport (or the center) before the capture.
  focus?: Locator;
  block?: 'start' | 'center' | 'end';
  // A capture of this element alone, after it is scrolled into view.
  element?: Locator;
  // The pointer stays where the test left it (a tooltip, a hover).
  keepPointer?: boolean;
};

async function shot(
  page: Page,
  id: string,
  sub: string,
  v: Variant,
  options: ShotOptions = {},
): Promise<void> {
  if (options.focus !== undefined) {
    await options.focus.evaluate((element, block) => {
      element.scrollIntoView({ block, behavior: 'instant' });
    }, options.block ?? 'start');
  }
  // The pointer rests on the test band, so no control shows its hover state by accident.
  if (options.keepPointer !== true) await page.mouse.move(1, 1);
  await page.waitForTimeout(250);
  const name = `${id}__${sub}__${v.key}.png`;
  if (options.element !== undefined) {
    await options.element.scrollIntoViewIfNeeded();
    await options.element.screenshot({
      path: `${OUT}${name}`,
      animations: 'disabled',
      caret: 'hide',
    });
  } else {
    await page.screenshot({ path: `${OUT}${name}`, animations: 'disabled', caret: 'hide' });
  }
  const found = await audit(page);
  appendFileSync(MANIFEST, `${JSON.stringify({ name, id, sub, variant: v.key, ...found })}\n`);
}

type Ctx = {
  v: Variant;
  // A new browser context with the state's scripts; the page is not navigated.
  open(options?: Options): Promise<Page>;
  // The path with the panel hint where this capture is a panel.
  path(path: string): string;
  shot(page: Page, sub: string, options?: ShotOptions): Promise<void>;
};

// One test per state and size: "SS4-03 360-light".
function states(
  id: string,
  title: string,
  variants: readonly Variant[],
  run: (ctx: Ctx) => Promise<void>,
): void {
  for (const v of variants) {
    test(`${id} ${title} ${v.key}`, async ({ browser, baseURL }) => {
      test.setTimeout(90_000);
      const contexts: BrowserContext[] = [];
      const ctx: Ctx = {
        v,
        async open(options) {
          const opened = await open(browser, baseURL, v, options);
          contexts.push(opened.context);
          return opened.page;
        },
        path: (path) => {
          if (!v.panel) return path;
          const [base = path, hash] = path.split('#');
          const hint = `${base}${base.includes('?') ? '&' : '?'}surface=panel`;
          return hash === undefined ? hint : `${hint}#${hash}`;
        },
        shot: (page, sub, options) => shot(page, id, sub, v, options),
      };
      try {
        await run(ctx);
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    });
  }
}

// ---- The team and its counts --------------------------------------------------------------------

type Counts = Record<string, number>;
type Docs = NonNullable<TeamScript['docs']>;

const LEAD_UID = 'leadUid'.padEnd(28, '0');
const MAYA_UID = 'mayaUid'.padEnd(28, '0');
const JOINER_UID = 'joinerUid'.padEnd(28, '0');
const TEAM_ID = 'TeamAutoId0000000001';
const CODE = '7K3M9QXR2B5T8VWZ';
const OLD_CODE = '9QXR7K3M8VWZ2B5T';
const CODE_SHOWN = '7K3M-9QXR-2B5T-8VWZ';

// The anonymous sandbox lead, a lead signed in with Google, an agent signed in with Google, and a
// visitor signed in with Google who has no team yet.
const ANON = { uid: LEAD_UID, isAnonymous: true, displayName: null };
const DANA = { uid: LEAD_UID, isAnonymous: false, displayName: 'Dana Whitfield' };
const MAYA = { uid: MAYA_UID, isAnonymous: false, displayName: 'Maya Okafor' };
const JOINER = { uid: JOINER_UID, isAnonymous: false, displayName: 'Priya Raman' };

const LONG_TEAM = 'Northwind customer support and fulfilment operations team EU';
const LONG_MEMBER = 'Maya-Okafor-Whitfield-Lindgren-Abernathy';
const LONG_GOOGLE_NAME = 'Alexandria Montgomery-Featherstonehaugh Wolfeschlegelstein';

// A visitor's sandbox as the first visit leaves it, plus its hour documents.
function sandbox(
  uid: string,
  hours: Record<string, Counts> = {},
  details: Record<string, Counts> = {},
): Docs {
  const docs: Docs = {
    [`teams/${uid}`]: { name: 'Sandbox', createdBy: uid, createdAt: NOW - 9 * DAY, sandbox: true },
    [`teams/${uid}/members/${uid}`]: { role: 'lead', joinedAt: NOW - 9 * DAY, name: 'You' },
    [`users/${uid}`]: { teamId: uid, updatedAt: NOW - 9 * DAY },
  };
  for (const [key, counts] of Object.entries(hours))
    docs[`teams/${uid}/hours/${key}`] = { v: 1, ...counts };
  for (const [key, counts] of Object.entries(details)) {
    docs[`teams/${uid}/hourDetail/${key}`] = { v: 1, ...counts };
  }
  return docs;
}

// Northwind support as plan 04-03 leaves it: Dana leads it, Maya joined yesterday with CODE (her
// joins document holds it, A-WR-01), an older code expired two days ago, and each keeps a sandbox of
// their own.
function northwind(
  options: {
    teamName?: string;
    agentName?: string;
    hours?: Record<string, Counts>;
    details?: Record<string, Counts>;
    policy?: { tau: number; shadowRate: number; window: number };
  } = {},
): Docs {
  const docs: Docs = {
    ...sandbox(LEAD_UID),
    ...sandbox(MAYA_UID),
    [`teams/${TEAM_ID}`]: {
      name: options.teamName ?? 'Northwind support',
      createdBy: LEAD_UID,
      createdAt: NOW - 5 * DAY,
      sandbox: false,
    },
    [`teams/${TEAM_ID}/members/${LEAD_UID}`]: {
      role: 'lead',
      joinedAt: NOW - 5 * DAY,
      name: 'Dana',
    },
    [`teams/${TEAM_ID}/members/${MAYA_UID}`]: {
      role: 'agent',
      joinedAt: NOW - DAY,
      name: options.agentName ?? 'Maya',
    },
    [`teams/${TEAM_ID}/joins/${MAYA_UID}`]: { inviteCode: CODE },
    [`invites/${CODE}`]: {
      teamId: TEAM_ID,
      teamName: options.teamName ?? 'Northwind support',
      createdBy: LEAD_UID,
      createdAt: NOW - DAY,
    },
    [`invites/${OLD_CODE}`]: {
      teamId: TEAM_ID,
      teamName: options.teamName ?? 'Northwind support',
      createdBy: LEAD_UID,
      createdAt: NOW - 9 * DAY,
    },
    [`users/${LEAD_UID}`]: { teamId: TEAM_ID, updatedAt: NOW - 5 * DAY },
    [`users/${MAYA_UID}`]: { teamId: TEAM_ID, updatedAt: NOW - DAY },
  };
  for (const [key, counts] of Object.entries(options.hours ?? {})) {
    docs[`teams/${TEAM_ID}/hours/${key}`] = { v: 1, ...counts };
  }
  for (const [key, counts] of Object.entries(options.details ?? {})) {
    docs[`teams/${TEAM_ID}/hourDetail/${key}`] = { v: 1, ...counts };
  }
  if (options.policy !== undefined) {
    docs[`teams/${TEAM_ID}/policy/current`] = {
      ...options.policy,
      updatedBy: LEAD_UID,
      updatedAt: NOW - DAY,
    };
  }
  return docs;
}

// Seven days in Chicago (UTC−6): one hour each at 10 AM, two this morning, nothing on Nov 18 and 19.
const WEEK: Record<string, Counts> = {
  '2026111616': {
    reviewed: 30,
    byNanoV: 12,
    byNanoU: 3,
    byCloud: 15,
    triAgNanoV: 12,
    triAgNanoU: 2,
    triAgCloud: 15,
    finConfirmed: 10,
    finCorrected: 1,
    neverSent: 15,
  },
  '2026111716': {
    reviewed: 40,
    byNanoV: 20,
    byNanoU: 4,
    byCloud: 16,
    triAgNanoV: 20,
    triAgNanoU: 3,
    triAgCloud: 15,
    finConfirmed: 12,
    finCorrected: 2,
    neverSent: 24,
    afterSent: 1,
  },
  '2026112016': {
    reviewed: 50,
    byNanoV: 26,
    byNanoU: 4,
    byCloud: 20,
    triAgNanoV: 26,
    triAgNanoU: 3,
    triAgCloud: 19,
    finConfirmed: 15,
    finCorrected: 2,
    neverSent: 30,
    afterSent: 2,
  },
  '2026112116': {
    reviewed: 60,
    byNanoV: 33,
    byNanoU: 3,
    byCloud: 24,
    triAgNanoV: 33,
    triAgNanoU: 2,
    triAgCloud: 23,
    finConfirmed: 20,
    finCorrected: 2,
    neverSent: 36,
    afterSent: 1,
    urgAgNanoV: 20,
    urgDisNanoV: 1,
    urgAgCloud: 9,
    urgDisCloud: 2,
    callTriage: 89,
    callShadow: 20,
    callCue: 6,
    callDraft: 60,
    baseTriage: 221,
    baseDraft: 150,
    costMicro: 41_234_500,
    baseCostMicro: 102_500_000,
  },
  '2026112214': {
    reviewed: 25,
    byNanoV: 15,
    byNanoU: 1,
    byCloud: 9,
    triAgNanoV: 15,
    triAgNanoU: 1,
    triAgCloud: 8,
    finConfirmed: 8,
    finCorrected: 1,
    neverSent: 16,
  },
  '2026112215': {
    reviewed: 16,
    byNanoV: 10,
    byNanoU: 1,
    byCloud: 5,
    triAgNanoV: 10,
    triAgNanoU: 1,
    triAgCloud: 5,
    finConfirmed: 5,
    neverSent: 11,
  },
};
const WEEK_DETAILS: Record<string, Counts> = {
  '2026112116': {
    drShownDev: 40,
    drShownCloud: 110,
    drCopiedDev: 30,
    drCopiedCloud: 80,
    drLightDev: 24,
    drLightCloud: 66,
    drRegenCloud: 5,
    latDev2: 2,
    latDev3: 10,
    latDev4: 30,
    latDev5: 40,
    latDev6: 46,
    latDev7: 4,
    latCloud1: 30,
    latCloud2: 40,
    latCloud3: 10,
    latCloud4: 5,
    latCloud5: 2,
    latCloud6: 2,
  },
};
// A judge's sandbox after one copied sample answered and drafted in the cloud.
const ONE_SAMPLE: Record<string, Counts> = {
  '2026112215': {
    reviewed: 1,
    byCloud: 1,
    triAgCloud: 1,
    callTriage: 1,
    callDraft: 1,
    baseTriage: 1,
    baseDraft: 1,
    costMicro: 2_483,
    baseCostMicro: 2_483,
  },
};
// The cloud's category for that sample arrived in 2 to 3 s. The record and the tile read one story:
// the count record says the cloud answered, so the time-to-category tile has its time (a capture of
// "observed 0 cloud answers" beside "1 answered in the cloud" would contradict itself).
const ONE_SAMPLE_DETAILS: Record<string, Counts> = {
  '2026112215': { latCloud2: 1 },
};
// More calls than a cloud-only setup: the "Extra cloud calls" tile.
const NEGATIVE: Record<string, Counts> = {
  '2026112215': {
    reviewed: 2,
    byCloud: 2,
    triAgCloud: 2,
    callTriage: 2,
    callShadow: 2,
    callCue: 1,
    baseTriage: 2,
    costMicro: 4_464,
    baseCostMicro: 1_786,
  },
};
// Both of those two tickets were answered in the cloud, one within 2 s and one within 3 s.
const NEGATIVE_DETAILS: Record<string, Counts> = {
  '2026112215': { latCloud1: 1, latCloud2: 1 },
};

// ---- Pages and helpers ----------------------------------------------------------------------------

const main = (page: Page) => page.getByRole('main');
const strip = (page: Page) => page.getByRole('banner');
const section = (page: Page, name: string) => page.getByRole('region', { name });
const record = (page: Page) => main(page).locator('.count-record');
const timeline = (page: Page) => main(page).locator('section.timeline');
const forest = (page: Page) => main(page).locator('section.forest');
const tiles = (page: Page) => main(page).locator('.tiles');
const dayLog = (page: Page) => main(page).locator('section.day-log');
const policyCard = (page: Page) => page.getByRole('region', { name: 'Team policy' });
const chooser = (page: Page) => page.getByRole('group', { name: 'Create or join a team' });
const trustSelect = (page: Page) =>
  policyCard(page).getByLabel('Trust needed before Nano answers on its own');

const BAND = 'Test build: answers and team data are scripted, not Gemini or Firestore.';

async function openDashboard(
  ctx: Ctx,
  team: TeamScript,
  path = '/app/dashboard',
  script?: RatchetScript,
): Promise<Page> {
  const page = await ctx.open({ team, ...(script === undefined ? {} : { script }) });
  await page.goto(ctx.path(path));
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  return page;
}

async function live(page: Page): Promise<void> {
  await expect(main(page).getByText(/^Live · updated /)).toBeVisible();
}

async function openTeam(ctx: Ctx, team: TeamScript, path = '/app/team'): Promise<Page> {
  const page = await ctx.open({ team });
  await page.goto(ctx.path(path));
  await expect(page.getByRole('heading', { level: 1, name: 'Team' })).toBeVisible();
  return page;
}

// Navigates in the app: the strip's nav in a tab, the Menu in the panel.
async function navigate(page: Page, ctx: Ctx, name: string): Promise<void> {
  if (ctx.v.panel) {
    await strip(page).getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('navigation', { name: 'Ratchet' }).getByRole('link', { name }).click();
  } else {
    await strip(page)
      .getByRole('navigation', { name: 'Ratchet' })
      .getByRole('link', { name })
      .click();
  }
}

// What a browser that has kept counts waiting to send holds: one outbox row for the team, written
// into the app's own IndexedDB after the page has opened it.
async function seedOutbox(page: Page, teamId: string, hourKey: string): Promise<void> {
  await page.evaluate(
    ({ team, key }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('outbox', 'readwrite');
          tx.objectStore('outbox').put({
            teamId: team,
            hourKey: key,
            hours: { reviewed: 1 },
            hourDetail: {},
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { team: teamId, key: hourKey },
  );
}

// Every write of an hour document is refused as unavailable, so a seeded row stays pending.
const HOURS_REFUSED: NonNullable<TeamScript['failures']> = [
  { op: 'commit', path: `teams/${LEAD_UID}/hours`, code: 'unavailable' },
];

// A second page of the same browser context removes a member document from the shared store, as the
// lead's removal does from another device.
async function removeMember(page: Page, uid: string): Promise<void> {
  const elsewhere = await page.context().newPage();
  await elsewhere.goto('/');
  await elsewhere.evaluate((path) => {
    const store = JSON.parse(localStorage.getItem('ratchet-test:team') ?? '{}');
    delete store.docs[path];
    localStorage.setItem('ratchet-test:team', JSON.stringify(store));
  }, `teams/${TEAM_ID}/members/${uid}`);
  await elsewhere.close();
}

type Pushing = { __ratchetPolicyPush?: (values: Record<string, string>) => void };
async function pushPolicy(page: Page, values: Record<string, string>): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => typeof (globalThis as Pushing).__ratchetPolicyPush))
    .toBe('function');
  await page.evaluate((given) => (globalThis as Pushing).__ratchetPolicyPush?.(given), values);
}

const KETTLE_TEXT =
  'Kettle arrived cracked\nHi, my new kettle arrived cracked down the side. Order NW-20417.';
const KETTLE_ANSWER = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
});

const NEW_TAB_LINK = 'Sign in with Google in a new tab (opens in a new tab)';

// ==== The dashboard =================================================================================

states('SS4-01', 'dashboard loading', FOUR, async (ctx) => {
  // The sign-in takes two minutes, so the page stays on its skeletons and its first status line.
  const page = await openDashboard(ctx, {
    identity: 'none',
    signIn: { uid: LEAD_UID, delayMs: 120_000 },
  });
  await expect(main(page).getByText('Starting your sandbox…', { exact: true })).toBeVisible();
  for (const card of [
    'section.count-record',
    'section.timeline',
    'section.forest',
    'section.day-log',
  ]) {
    await expect(main(page).locator(`${card}[aria-busy="true"]`)).toBeVisible();
  }
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'policy', { focus: main(page).locator('#team-policy') });
});

states('SS4-02', 'empty sandbox with pending counts', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID),
    failures: HOURS_REFUSED,
  });
  await expect(main(page).getByText(/^Live · updated /)).toBeVisible();
  await seedOutbox(page, LEAD_UID, '2026112215');
  await page.reload();
  await expect(
    main(page).getByRole('region', { name: 'No reviewed tickets in the last 7 days' }),
  ).toBeVisible();
  await expect(
    main(page).getByText(
      'This device has counts for 1 reviewed ticket waiting to send. They send within a minute.',
      { exact: true },
    ),
  ).toBeVisible();
  await ctx.shot(page, 'empty');
});

states('SS4-03', 'live, 7 days, lead', STAR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await expect(
    record(page).getByRole('heading', { name: '221 reviewed tickets', exact: true }),
  ).toBeVisible();
  await live(page);
  await ctx.shot(page, 'top');
  const wide = ctx.v.width >= 1440;
  if (!wide) await ctx.shot(page, 'timeline', { focus: timeline(page) });
  await ctx.shot(page, 'task', { focus: forest(page) });
  if (!wide) await ctx.shot(page, 'tiles', { focus: tiles(page) });
  await ctx.shot(page, 'days', { focus: dayLog(page) });
  if (!wide) await ctx.shot(page, 'policy', { focus: main(page).locator('#team-policy') });
});

states('SS4-04', 'live, 30 days', FOUR, async (ctx) => {
  const page = await openDashboard(
    ctx,
    { identity: ANON, docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS) },
    '/app/dashboard?range=30',
  );
  await expect(
    main(page).getByRole('group', { name: 'Range' }).getByRole('radio', { name: 'Last 30 days' }),
  ).toBeChecked();
  await expect(record(page).getByText('Oct 24 – Nov 22', { exact: true })).toBeVisible();
  await live(page);
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'timeline', { focus: timeline(page) });
  await ctx.shot(page, 'days', { focus: dayLog(page) });
});

states('SS4-05', 'a judge’s sandbox, one copied sample', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, ONE_SAMPLE, ONE_SAMPLE_DETAILS),
  });
  await expect(
    record(page).getByRole('heading', { name: '1 reviewed ticket', exact: true }),
  ).toBeVisible();
  await live(page);
  // The count record and the time-to-category tile tell one story: the cloud answered the ticket.
  await expect(record(page).locator('.arm-line').nth(1)).toHaveText('1 of 1 answered in the cloud');
  await expect(tiles(page).locator('.latency-row .stat-tile-line')).toHaveText([
    'observed 0 on-device answers in 1 reviewed ticket',
    '1 ticket, within 3 s',
  ]);
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'task', { focus: forest(page) });
});

states('SS4-06', 'negative calls avoided', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, NEGATIVE, NEGATIVE_DETAILS),
  });
  await expect(tiles(page).getByRole('region', { name: 'Extra cloud calls' })).toBeVisible();
  await live(page);
  // Both tickets were answered in the cloud, so the tile has their times, and its zero for Nano
  // names the 2 reviewed tickets it is out of.
  await expect(tiles(page).locator('.latency-row .stat-tile-line')).toHaveText([
    'observed 0 on-device answers in 2 reviewed tickets',
    '2 tickets, the slowest within 3 s',
  ]);
  await ctx.shot(page, 'tiles', { focus: tiles(page) });
});

states('SS4-07', 'E13, the team’s data can’t be reached', FOUR, async (ctx) => {
  const docs = sandbox(LEAD_UID, WEEK, WEEK_DETAILS);
  const page = await openDashboard(ctx, { identity: ANON, docs });
  await expect(record(page).getByRole('heading', { name: '221 reviewed tickets' })).toBeVisible();
  // The first visit leaves the sandbox cached on this device; the second can't reach the team's data.
  await page.addInitScript(() => {
    const given = (globalThis as { __RATCHET_TEAM_SCRIPT__?: object }).__RATCHET_TEAM_SCRIPT__;
    Object.assign(globalThis, {
      __RATCHET_TEAM_SCRIPT__: { ...given, failures: [{ op: 'get', code: 'unavailable' }] },
    });
  });
  await page.reload();
  await expect(page.locator('[data-notice="team-unreachable"]')).toContainText(
    'Ratchet couldn’t reach your team’s data.',
  );
  await expect(main(page).getByText(/^Paused · counts as of 9:3\d AM$/)).toBeVisible();
  await ctx.shot(page, 'top');
});

states('SS4-08', 'E14, the cloud refused the request', FOUR, async (ctx) => {
  const refused: ScriptedCall[] = [
    { task: 'triage', tier: 'device', text: KETTLE_ANSWER, chunks: 2, delayMs: 50 },
    {
      task: 'triage',
      tier: 'cloud',
      text: '',
      error: {
        tier: 'cloud',
        name: 'FirebaseError',
        code: 'fetch-error',
        status: 403,
        message: '',
      },
    },
  ];
  const page = await ctx.open({
    team: { identity: ANON, docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS) },
    script: { availability: 'available', calls: refused },
  });
  await page.goto(ctx.path('/app'));
  await page.getByLabel('Ticket text').fill(KETTLE_TEXT);
  await page.getByRole('button', { name: /^Triage ticket/ }).click();
  await expect(strip(page).getByRole('button', { name: 'Cloud blocked' })).toBeVisible();
  await navigate(page, ctx, 'Dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('[data-notice="app-check"]')).toHaveAttribute('role', 'alert');
  await expect(main(page).getByText(/^Paused · counts as of 9:3\d AM$/)).toBeVisible();
  await ctx.shot(page, 'top');
});

states('SS4-09', 'offline', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
    failures: HOURS_REFUSED,
  });
  await live(page);
  await seedOutbox(page, LEAD_UID, '2026112215');
  await page.reload();
  await live(page);
  await page.context().setOffline(true);
  await expect(main(page).getByText(/^Offline · counts as of 9:3\d AM$/)).toBeVisible();
  await expect(strip(page).getByText('Offline', { exact: true })).toBeVisible();
  await expect(main(page).getByText(/They send when you reconnect\.$/)).toBeVisible();
  await ctx.shot(page, 'top');
});

states('SS4-10', 'agent', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: MAYA,
    docs: northwind({ hours: WEEK, details: WEEK_DETAILS }),
  });
  await expect(
    main(page).getByText('Northwind support · 2 members · you’re an agent', { exact: true }),
  ).toBeVisible();
  await expect(
    main(page).locator('#team-policy').getByText('Your team lead sets these.'),
  ).toBeVisible();
  await expect(main(page).locator('#team-policy select')).toHaveCount(0);
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'policy', { focus: main(page).locator('#team-policy') });
});

states('SS4-11', 'kill switch on', FOUR, async (ctx) => {
  const page = await openDashboard(
    ctx,
    { identity: ANON, docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS) },
    '/app/dashboard',
    { availability: 'available', calls: [] },
  );
  await live(page);
  await pushPolicy(page, { local_routing_kill_switch: 'true' });
  await expect(
    strip(page).getByRole('link', {
      name: 'On-device answers paused by Ratchet. See how Ratchet decides in Settings',
    }),
  ).toBeVisible();
  await expect(page.locator('[data-notice="kill-switch"]')).toContainText(
    'On-device answers are paused by Ratchet for everyone.',
  );
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'policy', { focus: main(page).locator('#team-policy') });
});

states('SS4-12', 'policy form being edited', [...FOUR, M_LIGHT, M_DARK], async (ctx) => {
  const page = await openDashboard(ctx, { identity: ANON, docs: sandbox(LEAD_UID, WEEK) });
  await live(page);
  const card = policyCard(page);
  await trustSelect(page).selectOption({ label: '97%' });
  await card
    .getByLabel('Trust is based on')
    .selectOption({ label: 'the last 50 reviewed tickets' });
  await expect(
    card.getByText(
      /^With trust needed at 97%, Nano needs 75 matches in a row, more than the last 50/,
    ),
  ).toBeVisible();
  await ctx.shot(page, 'form', { focus: card });
  await ctx.shot(page, 'form-end', { focus: card, block: 'end' });
  // The open list (finish round 3, fix 6): the current option in 600 with its 12px ink check at the
  // end of its row, as the panel's Menu marks its current page. Chrome's customizable select draws
  // the list in the page, so the capture holds it.
  const trust = trustSelect(page);
  await trust.scrollIntoViewIfNeeded();
  await trust.click();
  await expect(page.locator('select:open')).toHaveCount(1);
  const current = trust.locator('option:checked');
  await expect(current).toHaveText('97%');
  // 600 for the current option, and its check drawn (the picker's other rows keep their check hidden).
  await expect(current).toHaveCSS('font-weight', '600');
  await expect(trust.locator('option:not(:checked)').first()).toHaveCSS('font-weight', '400');
  await ctx.shot(page, 'picker', { focus: trust, block: 'start' });
  await page.keyboard.press('Escape');
  await expect(page.locator('select:open')).toHaveCount(0);
});

states('SS4-13', 'saved, and save failed', FOUR, async (ctx) => {
  const saved = await openDashboard(ctx, { identity: ANON, docs: sandbox(LEAD_UID, WEEK) });
  await live(saved);
  await trustSelect(saved).selectOption({ label: '95%' });
  await policyCard(saved).getByRole('button', { name: 'Save team policy' }).click();
  await expect(
    main(saved).getByText('Saved. Open Workspaces use it for their next ticket.', { exact: true }),
  ).toBeVisible();
  await ctx.shot(saved, 'saved', { focus: policyCard(saved), block: 'end' });

  const failed = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK),
    failures: [{ op: 'commit', path: `teams/${LEAD_UID}/policy`, code: 'permission-denied' }],
  });
  await live(failed);
  await trustSelect(failed).selectOption({ label: '85%' });
  await policyCard(failed).getByRole('button', { name: 'Save team policy' }).click();
  await expect(
    policyCard(failed).getByText(
      'Ratchet couldn’t save the team policy: only the team lead can change it. Nothing changed.',
      { exact: true },
    ),
  ).toBeVisible();
  await ctx.shot(failed, 'failed', { focus: policyCard(failed), block: 'end' });
});

states('SS4-14', 'timeline tooltip near the right edge', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await live(page);
  const hit = timeline(page).locator('rect.timeline-hit');
  await hit.scrollIntoViewIfNeeded();
  await timeline(page).evaluate((card) =>
    card.scrollIntoView({ block: 'start', behavior: 'instant' }),
  );
  const box = await hit.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) return;
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
  const tip = timeline(page).locator('.chart-tooltip');
  await expect(tip.locator('.chart-tooltip-line')).toHaveText([
    'Sun, Nov 22 · 9–10 AM',
    '63% local share (10 of 16)',
    '100% agreement (16 of 16)',
    'That day: 61% local share (25 of 41) · 98% agreement (40 of 41)',
  ]);
  await ctx.shot(page, 'tooltip', { keepPointer: true });
});

states('SS4-15', 'show as table', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await live(page);
  await timeline(page).getByRole('button', { name: 'Show as table' }).click();
  await expect(
    timeline(page).getByRole('table', { name: 'Local share and agreement by hour' }),
  ).toBeVisible();
  await ctx.shot(page, 'table', {
    focus: timeline(page).getByRole('button', { name: 'Hide table' }),
  });
});

states('SS4-16', 'membership lost', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: MAYA,
    docs: northwind({ hours: WEEK, details: WEEK_DETAILS }),
  });
  await expect(
    main(page).getByText('Northwind support · 2 members · you’re an agent', { exact: true }),
  ).toBeVisible();
  await removeMember(page, MAYA_UID);
  await expect(page.locator('[data-notice="membership-lost"]')).toContainText(
    'You’re no longer in Northwind support. Ratchet counts your tickets in your own sandbox.',
  );
  await expect(
    main(page).getByText('Your sandbox · only your own tickets count here', { exact: false }),
  ).toBeVisible();
  await ctx.shot(page, 'top');
});

// ==== The team page =================================================================================

states('SS4-17', 'team, anonymous', [...TABISH, W_LIGHT, W_DARK], async (ctx) => {
  const page = await openTeam(ctx, { identity: ANON, docs: sandbox(LEAD_UID), link: 'ok' });
  await expect(chooser(page)).toBeVisible();
  await expect(section(page, 'Your sandbox')).toBeVisible();
  await expect(
    section(page, 'Your account').getByRole('button', { name: 'Sign in with Google' }),
  ).toBeVisible();
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'sandbox', { focus: section(page, 'Your sandbox') });
  await ctx.shot(page, 'account', { focus: section(page, 'Your account') });
});

states('SS4-18', 'team in the panel, anonymous', PANEL, async (ctx) => {
  const page = await openTeam(ctx, { identity: ANON, docs: sandbox(LEAD_UID), link: 'ok' });
  const account = section(page, 'Your account');
  await expect(account.getByRole('link', { name: NEW_TAB_LINK })).toHaveAttribute(
    'href',
    '/app/team?signin=1',
  );
  await expect(account.locator('.gsi-g')).toHaveCount(0);
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'account', { focus: account });
});

states('SS4-19', 'team in the panel, waiting and the fallback', PANEL, async (ctx) => {
  const page = await openTeam(ctx, { identity: ANON, docs: sandbox(LEAD_UID), link: 'ok' });
  const account = section(page, 'Your account');
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    account.getByRole('link', { name: NEW_TAB_LINK }).click(),
  ]);
  await expect(
    account.getByText('Waiting for sign-in in the other tab…', { exact: true }),
  ).toBeVisible();
  await ctx.shot(page, 'waiting', { focus: account });
  await tab.close();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const notice = page.locator('[data-notice="signed-in-elsewhere"]');
  await expect(notice).toContainText(
    'Signed in in another tab? Reload Ratchet to pick up your sign-in.',
  );
  await ctx.shot(page, 'fallback');
});

states('SS4-20', 'tab with ?signin=1', FOUR, async (ctx) => {
  const page = await ctx.open({ team: { identity: ANON, docs: sandbox(LEAD_UID), link: 'ok' } });
  await page.goto('/app/team?signin=1');
  await expect(
    main(page).getByText(
      'Sign in here, then go back to the side panel. It picks up your sign-in by itself.',
      { exact: true },
    ),
  ).toBeVisible();
  const button = section(page, 'Your account').getByRole('button', { name: 'Sign in with Google' });
  await expect(button).toBeFocused();
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'account', { focus: section(page, 'Your account') });
});

states('SS4-21', 'create chosen', FOUR, async (ctx) => {
  const page = await openTeam(ctx, {
    identity: { ...DANA, uid: 'dana0Uid'.padEnd(28, '0') },
    docs: sandbox('dana0Uid'.padEnd(28, '0')),
    link: 'ok',
    google: { displayName: 'Dana Whitfield', givenName: 'Dana' },
  });
  await chooser(page).getByText('Create a team', { exact: true }).click();
  await expect(chooser(page).getByText('Next: name your team', { exact: true })).toBeVisible();
  await expect(chooser(page).getByLabel('Name your team sees')).toHaveValue('Dana');
  await expect(chooser(page).getByRole('button', { name: 'Create team' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await ctx.shot(page, 'create', { focus: chooser(page) });
});

states('SS4-22', 'join: the readout and the error', FOUR, async (ctx) => {
  const page = await openTeam(ctx, {
    identity: JOINER,
    docs: { ...northwind(), ...sandbox(JOINER_UID) },
    link: 'ok',
  });
  await chooser(page).getByText('Join a team', { exact: true }).click();
  await chooser(page).getByRole('textbox', { name: 'Invite code' }).fill('7k3m 9qx2 wd4r jh8n');
  await expect(
    chooser(page).getByText('Reads as 7K3M-9QX2-WD4R-JH8N', { exact: true }),
  ).toBeVisible();
  await ctx.shot(page, 'readout', { focus: chooser(page) });
  await chooser(page).getByRole('button', { name: 'Find team' }).click();
  await expect(chooser(page).getByText(/^No team uses this code\./)).toBeVisible();
  await ctx.shot(page, 'error', { focus: chooser(page) });
});

states('SS4-23', 'join: the confirm', FOUR, async (ctx) => {
  const page = await openTeam(ctx, {
    identity: JOINER,
    docs: { ...northwind(), ...sandbox(JOINER_UID) },
    link: 'ok',
  });
  await chooser(page).getByText('Join a team', { exact: true }).click();
  await chooser(page).getByRole('textbox', { name: 'Invite code' }).fill(CODE);
  await chooser(page).getByRole('button', { name: 'Find team' }).click();
  await expect(
    chooser(page).getByRole('heading', { name: 'Join Northwind support?' }),
  ).toBeVisible();
  await expect(chooser(page).getByRole('button', { name: 'Keep my sandbox' })).toBeVisible();
  await ctx.shot(page, 'confirm', { focus: chooser(page) });
});

states('SS4-24', 'lead, active invite', STAR, async (ctx) => {
  const page = await openTeam(ctx, { identity: DANA, docs: northwind(), link: 'ok' });
  await expect(page.getByText(/^You’re the lead · created /)).toBeVisible();
  await expect(page.locator('.invite-code-value')).toHaveText(CODE_SHOWN);
  await expect(
    page.getByText(/^Expires [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M\. /),
  ).toBeVisible();
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'members', { focus: section(page, 'Members') });
  await ctx.shot(page, 'invites', { focus: section(page, 'Invites') });
});

states('SS4-25', 'the revoke confirm', FOUR, async (ctx) => {
  const page = await openTeam(ctx, { identity: DANA, docs: northwind(), link: 'ok' });
  const invites = section(page, 'Invites');
  await invites.getByRole('button', { name: `Revoke invite ${CODE_SHOWN}` }).click();
  await expect(invites.getByRole('button', { name: 'Keep invite' })).toBeFocused();
  await ctx.shot(page, 'revoke', { focus: invites });
});

states('SS4-26', 'the remove confirm', FOUR, async (ctx) => {
  const page = await openTeam(ctx, { identity: DANA, docs: northwind(), link: 'ok' });
  const members = section(page, 'Members');
  await members.getByRole('button', { name: 'Remove Maya from Northwind support' }).click();
  await expect(members.getByRole('button', { name: 'Keep member' })).toBeFocused();
  await expect(
    members.getByRole('checkbox', { name: `Also revoke their invite (${CODE_SHOWN})` }),
  ).toBeChecked();
  await ctx.shot(page, 'remove', { focus: members });
});

states('SS4-27', 'struck rows', FOUR, async (ctx) => {
  const page = await openTeam(ctx, { identity: DANA, docs: northwind(), link: 'ok' });
  // The expired code is deleted at once; Maya is removed with "Also revoke their invite" checked.
  const invites = section(page, 'Invites');
  await invites.getByRole('button', { name: 'Delete invite 9QXR-7K3M-8VWZ-2B5T' }).click();
  await expect(
    invites.locator('.list-row.is-struck').getByText('Revoked', { exact: true }),
  ).toBeVisible();
  const members = section(page, 'Members');
  await members.getByRole('button', { name: 'Remove Maya from Northwind support' }).click();
  await members.getByRole('button', { name: 'Remove member' }).click();
  await expect(
    members.locator('.list-row.is-struck').getByText('Removed', { exact: true }),
  ).toBeVisible();
  await ctx.shot(page, 'members', { focus: members });
  await ctx.shot(page, 'invites', { focus: invites });
});

states('SS4-28', 'agent, leave confirm', FOUR, async (ctx) => {
  const page = await openTeam(ctx, { identity: MAYA, docs: northwind(), link: 'ok' });
  await expect(page.getByText(/^You’re an agent · joined /)).toBeVisible();
  await page.getByRole('button', { name: 'Leave Northwind support' }).click();
  await expect(page.getByRole('button', { name: 'Stay in team' })).toBeFocused();
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'leave', {
    focus: page.getByRole('button', { name: 'Stay in team' }),
    block: 'center',
  });
});

states('SS4-29', 'sign-out dialog', FOUR, async (ctx) => {
  const page = await openTeam(ctx, { identity: DANA, docs: northwind(), link: 'ok' });
  await section(page, 'Your account')
    .getByRole('button', { name: 'Sign out', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Sign out of Ratchet?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Keep me signed in' })).toBeFocused();
  await ctx.shot(page, 'unchecked');
  await dialog.getByRole('checkbox', { name: 'Also clear this device’s example bank' }).check();
  await expect(
    dialog.getByRole('button', { name: 'Sign out and clear the example bank' }),
  ).toBeVisible();
  await ctx.shot(page, 'checked');
});

states('SS4-30', 'T13, the Google account already had Ratchet', TABISH, async (ctx) => {
  const page = await openTeam(ctx, {
    identity: { uid: 'anonUid'.padEnd(28, '0'), isAnonymous: true, displayName: null },
    docs: northwind(),
    link: 'credential-already-in-use',
    google: { uid: LEAD_UID, displayName: 'Dana Whitfield', givenName: 'Dana' },
  });
  await section(page, 'Your account').getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.locator('[data-notice="account-switched"]')).toContainText(
    'This Google account already used Ratchet, so you’re now signed in to that account.',
  );
  await ctx.shot(page, 'top');
});

states('SS4-31', 'E16, the popup is blocked', TABISH, async (ctx) => {
  const page = await openTeam(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID),
    link: 'auth/popup-blocked',
  });
  const account = section(page, 'Your account');
  await account.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(
    account.getByText(
      'Chrome blocked the Google sign-in window. Allow pop-ups for this site, then try again.',
      { exact: true },
    ),
  ).toBeVisible();
  await ctx.shot(page, 'account', { focus: account });
});

states('SS4-32', 'team offline', FOUR, async (ctx) => {
  const page = await openTeam(ctx, { identity: DANA, docs: northwind(), link: 'ok' });
  await expect(page.getByText(/^You’re the lead · created /)).toBeVisible();
  await page.context().setOffline(true);
  await expect(strip(page).getByText('Offline', { exact: true })).toBeVisible();
  await ctx.shot(page, 'top');
});

// ==== The privacy page ==============================================================================

async function openPrivacy(ctx: Ctx, path = '/app/privacy'): Promise<Page> {
  const page = await ctx.open();
  await page.goto(ctx.path(path));
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  return page;
}

// A reader reaches the privacy page from the page before it: in the panel through the Menu, in a tab
// through the count record's link. Its strip then prints the on-device state that page learned, with
// the Menu where it sat (04-UI-SPEC A7). The same page after a cold load has nothing to print.
async function arrivePrivacy(ctx: Ctx): Promise<Page> {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await live(page);
  await expect(strip(page)).toContainText('On-device AI not available here');
  if (ctx.v.panel) await navigate(page, ctx, 'Privacy');
  else await record(page).getByRole('link', { name: 'What Ratchet stores where' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  await expect(strip(page)).toContainText('On-device AI not available here');
  return page;
}

states('SS4-33', 'privacy, tab', [T_LIGHT, T_DARK, W_LIGHT, W_DARK], async (ctx) => {
  const page = await arrivePrivacy(ctx);
  await expect(page.locator('.privacy-updated')).toHaveText(
    /^Updated [A-Z][a-z]{2} \d{1,2}, 2026\.$/,
  );
  await expect(page.locator('table .inv-dot')).toHaveCount(2);
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'firestore', { focus: page.locator('#firestore') });
  await ctx.shot(page, 'terms', { focus: section(page, 'Google’s terms for cloud answers') });
  await ctx.shot(page, 'end', { focus: section(page, 'What you can do'), block: 'end' });
});
states('SS4-34', 'privacy in the panel', PANEL, async (ctx) => {
  const page = await arrivePrivacy(ctx);
  await ctx.shot(page, 'top');
  await ctx.shot(page, 'device', { focus: page.locator('#on-this-device') });
  await ctx.shot(page, 'firestore', { focus: page.locator('#firestore') });
  await ctx.shot(page, 'account', { focus: page.locator('#account') });
  await ctx.shot(page, 'terms', { focus: section(page, 'Google’s terms for cloud answers') });
  await ctx.shot(page, 'who', { focus: section(page, 'Who processes data') });
  await ctx.shot(page, 'end', { focus: section(page, 'What you can do'), block: 'end' });
  // The same page after a cold load: nothing has looked at Nano, so the strip prints no state.
  const cold = await openPrivacy(ctx);
  await expect(strip(cold)).toHaveText(/^Ratchet\s+Menu$/, { useInnerText: true });
  await ctx.shot(cold, 'cold-top');
});
states('SS4-35', 'privacy at #gemini', FOUR, async (ctx) => {
  const page = await openPrivacy(ctx, '/app/privacy#gemini');
  await expect(page.locator('#gemini')).toHaveAttribute('data-targeted', 'true');
  await ctx.shot(page, 'gemini', { focus: page.locator('#gemini') });
});

// ==== The strip and the Menu ========================================================================

states('SS4-36', 'panel Menu open', PANEL, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await live(page);
  const menu = strip(page).getByRole('button', { name: 'Menu' });
  await menu.click();
  const links = page.getByRole('navigation', { name: 'Ratchet' });
  await expect(links.getByRole('link')).toHaveText([
    'Workspace',
    'Dashboard',
    'Team',
    'Replay lab',
    'Settings',
    'Privacy',
  ]);
  await expect(links.getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await ctx.shot(page, 'menu');
});

states('SS4-37', 'tab strip', TAB, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await live(page);
  const nav = strip(page).getByRole('navigation', { name: 'Ratchet' });
  await expect(nav.getByRole('link')).toHaveText([
    'Workspace',
    'Dashboard',
    'Team',
    'Replay lab',
    'Settings',
  ]);
  await expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await ctx.shot(page, 'strip');
});

// ==== Settings, the Workspace and the keyboard ======================================================

states('SS4-38', 'Settings S5, an agent', FOUR, async (ctx) => {
  const page = await ctx.open({
    team: {
      identity: MAYA,
      docs: northwind({ policy: { tau: 0.95, shadowRate: 0.1, window: 300 } }),
    },
  });
  await page.goto(ctx.path('/app/settings'));
  const rows = section(page, 'How Ratchet decides');
  await expect(rows).toContainText(
    'Read-only. Your team lead sets the first three for Northwind support',
  );
  await expect(rows.locator('.policy-row-source').first()).toHaveText('set by your team lead');
  await ctx.shot(page, 'policy', { focus: rows });
});

states('SS4-39', 'Settings S5 for a lead, and S7', FOUR, async (ctx) => {
  const docs = sandbox(LEAD_UID);
  docs[`teams/${LEAD_UID}/policy/current`] = {
    tau: 0.95,
    shadowRate: 0.2,
    window: 200,
    updatedBy: LEAD_UID,
    updatedAt: NOW - DAY,
  };
  const page = await ctx.open({ team: { identity: ANON, docs } });
  await page.goto(ctx.path('/app/settings'));
  const rows = section(page, 'How Ratchet decides');
  await expect(rows.locator('.policy-row-source').first()).toHaveText('set by you');
  await expect(rows.getByRole('link', { name: 'Change team policy' })).toBeVisible();
  await ctx.shot(page, 'policy', { focus: rows });
  const privacy = section(page, 'Privacy');
  await expect(privacy.getByRole('link', { name: 'Read the privacy page' })).toBeVisible();
  await ctx.shot(page, 'privacy-card', { focus: privacy, block: 'end' });
});

states('SS4-40', 'Workspace with T12', FOUR, async (ctx) => {
  const page = await ctx.open({ team: { identity: MAYA, docs: northwind() } });
  await page.goto(ctx.path('/app'));
  await expect(page.getByLabel('Ticket text')).toBeVisible();
  await removeMember(page, MAYA_UID);
  const notice = page.locator('[data-notice="membership-lost"]');
  await expect(notice).toContainText('You’re no longer in Northwind support.');
  await ctx.shot(page, 'top');
});

states('SS4-41', 'keyboard focus', FOUR, async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await live(page);
  // A key press first, so what takes focus next shows the keyboard's ring.
  await page.keyboard.press('Tab');
  await main(page)
    .getByRole('group', { name: 'Range' })
    .getByRole('radio', { name: 'Last 7 days' })
    .focus();
  await ctx.shot(page, 'range');
  await trustSelect(page).focus();
  await ctx.shot(page, 'select', { focus: policyCard(page), block: 'center' });
  const team = await ctx.open({ team: { identity: ANON, docs: sandbox(LEAD_UID), link: 'ok' } });
  await team.goto(ctx.path('/app/team'));
  await expect(chooser(team)).toBeVisible();
  await team.keyboard.press('Tab');
  await chooser(team).getByRole('radio').first().focus();
  await ctx.shot(team, 'card');
  // In the panel the sign-in is a link to a tab; in a tab it is Google's own button.
  const google = ctx.v.panel
    ? section(team, 'Your account').getByRole('link', { name: NEW_TAB_LINK })
    : section(team, 'Your account').getByRole('button', { name: 'Sign in with Google' });
  await google.focus();
  await ctx.shot(team, 'google', { focus: section(team, 'Your account') });
  if (ctx.v.panel) {
    await team.keyboard.press('Tab');
    await strip(team).getByRole('button', { name: 'Menu' }).focus();
    await ctx.shot(team, 'menu', { focus: strip(team) });
  }
});

states('SS4-42', 'reduced motion', FOUR, async (ctx) => {
  const dashboard = await ctx.open({
    team: { identity: ANON, docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS) },
    reducedMotion: 'reduce',
  });
  await dashboard.goto(ctx.path('/app/dashboard'));
  await expect(
    record(dashboard).getByRole('heading', { name: '221 reviewed tickets' }),
  ).toBeVisible();
  expect(
    await dashboard.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
  ).toBe(true);
  await ctx.shot(dashboard, 'dashboard');
  const team = await ctx.open({
    team: {
      identity: DANA,
      docs: sandbox(LEAD_UID),
      link: 'ok',
      google: { displayName: 'Dana Whitfield', givenName: 'Dana' },
    },
    reducedMotion: 'reduce',
  });
  await team.goto(ctx.path('/app/team'));
  await chooser(team).getByText('Create a team', { exact: true }).click();
  await expect(chooser(team).getByText('Next: name your team', { exact: true })).toBeVisible();
  expect(await team.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );
  await ctx.shot(team, 'create', { focus: chooser(team) });
});

states('SS4-43', 'long names', FOUR, async (ctx) => {
  expect(LONG_TEAM).toHaveLength(60);
  expect(LONG_MEMBER).toHaveLength(40);
  const docs = northwind({
    teamName: LONG_TEAM,
    agentName: LONG_MEMBER,
    hours: WEEK,
    details: WEEK_DETAILS,
  });
  const dashboard = await openDashboard(ctx, { identity: DANA, docs });
  await expect(main(dashboard).getByText(LONG_TEAM, { exact: false }).first()).toBeVisible();
  await ctx.shot(dashboard, 'dashboard');
  const team = await openTeam(ctx, {
    identity: { ...DANA, displayName: LONG_GOOGLE_NAME },
    docs,
    link: 'ok',
  });
  await expect(main(team).getByText(LONG_MEMBER, { exact: false }).first()).toBeVisible();
  await ctx.shot(team, 'head');
  await ctx.shot(team, 'members', { focus: section(team, 'Members') });
  await ctx.shot(team, 'account', { focus: section(team, 'Your account') });
});

states('SS4-44', 'test band', FOUR, async (ctx) => {
  const page = await ctx.open({ script: { availability: 'unavailable', calls: [] } });
  await page.goto(ctx.path('/app'));
  await expect(page.locator('.test-band')).toHaveText(BAND);
  await ctx.shot(page, 'band');
});

states('SS4-45', 'E21, the sandbox didn’t start', FOUR, async (ctx) => {
  const failing: TeamScript = { identity: 'none', signIn: { code: 'auth/too-many-requests' } };
  const dashboard = await ctx.open({ team: failing });
  await dashboard.goto(ctx.path('/app/dashboard'));
  await expect(dashboard.locator('[data-notice="sandbox-failed"]')).toContainText(
    'Ratchet couldn’t start your sandbox, so team counts can’t load right now.',
  );
  await expect(
    main(dashboard).getByText('Team counts can’t load yet', { exact: true }),
  ).toBeVisible();
  await expect(
    main(dashboard).getByText('You can set a team policy once your sandbox starts.'),
  ).toBeVisible();
  await ctx.shot(dashboard, 'dashboard');
  await ctx.shot(dashboard, 'policy', { focus: main(dashboard).locator('#team-policy') });
  const team = await ctx.open({ team: failing });
  await team.goto(ctx.path('/app/team'));
  await expect(team.locator('[data-notice="sandbox-failed"]')).toBeVisible();
  await expect(chooser(team)).toHaveCount(0);
  await expect(
    section(team, 'Your account').getByText(
      'Sign-in with Google is available once your sandbox starts.',
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await ctx.shot(team, 'team');
});

states('SS4-46', 'the defaults confirm, and Keep my sandbox', FOUR, async (ctx) => {
  const docs = sandbox(LEAD_UID, WEEK);
  docs[`teams/${LEAD_UID}/policy/current`] = {
    tau: 0.95,
    shadowRate: 0.2,
    window: 200,
    updatedBy: LEAD_UID,
    updatedAt: NOW - DAY,
  };
  const dashboard = await openDashboard(ctx, { identity: ANON, docs });
  await live(dashboard);
  const card = policyCard(dashboard);
  await card.getByRole('button', { name: 'Use Ratchet’s defaults' }).click();
  await expect(
    card.getByText('Go back to Ratchet’s defaults for your sandbox?', { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: 'Keep team policy' })).toBeFocused();
  await ctx.shot(dashboard, 'defaults', { focus: card, block: 'end' });
  const joiner = await openTeam(
    ctx,
    { identity: JOINER, docs: { ...northwind(), ...sandbox(JOINER_UID) }, link: 'ok' },
    `/app/team?join=${CODE}`,
  );
  await expect(
    chooser(joiner).getByRole('heading', { name: 'Join Northwind support?' }),
  ).toBeVisible();
  await ctx.shot(joiner, 'keep', { focus: chooser(joiner) });
});

states('SS4-47', 'timeline label band, dark', [P_DARK, T_DARK], async (ctx) => {
  const page = await openDashboard(ctx, {
    identity: ANON,
    docs: sandbox(LEAD_UID, WEEK, WEEK_DETAILS),
  });
  await live(page);
  const svg = timeline(page).locator('svg.timeline-svg');
  await expect(svg.locator('text', { hasText: 'Nov 16' })).toHaveCount(1);
  await ctx.shot(page, 'labels', { focus: timeline(page) });
  await ctx.shot(page, 'card', { element: timeline(page) });
});
