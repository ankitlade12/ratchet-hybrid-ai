// Checks the Hosting headers and routing the side panel depends on, against the Hosting emulator
// or the live site. Prints one PASS or FAIL line per assertion with status codes only, never a
// body, and exits 1 on any FAIL. --tap prints the same assertions as a TAP 14 stream instead.
// An https run retries for up to 2 minutes while the CDN picks up a deploy.
//
// Usage: node scripts/check-hosting-headers.ts <baseUrl> [--tap]
import { EXTENSION_ID } from '../packages/bridge/src/origins.ts';

const CSP = `frame-ancestors 'self' chrome-extension://${EXTENSION_ID}`;
const APP_SHELL = '<div id="app">';
// The service worker's /^\/__\// navigation denylist, as the generated sw.js spells it.
const RESERVED_DENYLIST = String.raw`\/__\/`;
const ASSET_SCRIPT = /\/assets\/[^"'\s>]+\.js/;
const RETRY_WINDOW_MS = 120_000;

type Page = { status: number; headers: Headers; body: string };
type Result = { name: string; ok: boolean; status: number };

async function get(base: URL, path: string): Promise<Page> {
  try {
    const res = await fetch(new URL(path, base), { redirect: 'manual' });
    return { status: res.status, headers: res.headers, body: await res.text() };
  } catch {
    return { status: 0, headers: new Headers(), body: '' };
  }
}

function headerHas(page: Page, name: string, token: string): boolean {
  return page.headers.get(name)?.includes(token) ?? false;
}

function shellChecks(path: string, page: Page): Result[] {
  const coop = page.headers.get('cross-origin-opener-policy')?.split(';')[0]?.trim();
  const status = page.status;
  return [
    { name: `${path} returns 200`, ok: status === 200, status },
    { name: `${path} serves the app shell`, ok: page.body.includes(APP_SHELL), status },
    {
      name: `${path} CSP frame-ancestors names only the pinned extension`,
      ok: page.headers.get('content-security-policy') === CSP,
      status,
    },
    {
      name: `${path} cache-control has no-cache`,
      ok: headerHas(page, 'cache-control', 'no-cache'),
      status,
    },
    { name: `${path} sends no COOP same-origin`, ok: coop !== 'same-origin', status },
  ];
}

async function checkAll(base: URL): Promise<Result[]> {
  const root = await get(base, '/');
  const sw = await get(base, '/sw.js');
  const results = [
    ...shellChecks('/', root),
    ...shellChecks('/diagnostics', await get(base, '/diagnostics')),
    // The Workspace and Settings behind the front door (plan 03-09), and the dashboard, the team
    // page and the privacy page (plan 04-06), on the same shell rule.
    ...shellChecks('/app', await get(base, '/app')),
    ...shellChecks('/app/settings', await get(base, '/app/settings')),
    ...shellChecks('/app/dashboard', await get(base, '/app/dashboard')),
    ...shellChecks('/app/team', await get(base, '/app/team')),
    ...shellChecks('/app/privacy', await get(base, '/app/privacy')),
    // The replay lab (plan 05-04, D-35): a shell route like the rest, framed only by the extension.
    ...shellChecks('/app/lab', await get(base, '/app/lab')),
    { name: '/sw.js returns 200', ok: sw.status === 200, status: sw.status },
    {
      name: '/sw.js cache-control has no-cache',
      ok: headerHas(sw, 'cache-control', 'no-cache'),
      status: sw.status,
    },
    {
      name: '/sw.js skips /__/ navigations',
      ok: sw.body.includes(RESERVED_DENYLIST),
      status: sw.status,
    },
  ];
  const assetPath = root.body.match(ASSET_SCRIPT)?.[0];
  const asset = assetPath === undefined ? null : await get(base, assetPath);
  results.push({
    name: '/assets/*.js cache-control is immutable',
    ok: asset !== null && headerHas(asset, 'cache-control', 'immutable'),
    status: asset?.status ?? root.status,
  });
  if (base.protocol === 'https:') {
    const handler = await get(base, '/__/auth/handler');
    const spike = await get(base, '/spike/');
    results.push(
      {
        name: '/__/auth/handler is served by Hosting, not the app shell',
        ok: handler.status === 200 && !handler.body.includes(APP_SHELL),
        status: handler.status,
      },
      {
        name: '/spike/ serves the app shell',
        ok: spike.status === 200 && spike.body.includes(APP_SHELL),
        status: spike.status,
      },
    );
  }
  return results;
}

async function checkUntilPassOrTimeout(base: URL): Promise<Result[]> {
  const deadline = Date.now() + (base.protocol === 'https:' ? RETRY_WINDOW_MS : 0);
  for (let attempt = 0; ; attempt++) {
    const results = await checkAll(base);
    const waiting = results.filter((r) => !r.ok).length;
    const wait = Math.min(1000 * 2 ** attempt, deadline - Date.now());
    if (waiting === 0 || wait <= 0) return results;
    console.error(
      `retry: ${waiting} of ${results.length} checks not passing yet; next in ${Math.ceil(wait / 1000)} s`,
    );
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

function print(results: Result[], tap: boolean): void {
  if (!tap) {
    for (const r of results)
      console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (status ${r.status})`);
    return;
  }
  console.log('TAP version 14');
  results.forEach((r, i) => {
    console.log(`${r.ok ? 'ok' : 'not ok'} ${i + 1} - ${r.name}`);
  });
  console.log(`1..${results.length}`);
}

function parseBase(arg: string | undefined): URL | null {
  if (arg === undefined || !URL.canParse(arg)) return null;
  const url = new URL(arg);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const base = parseBase(args.find((a) => !a.startsWith('--')));
  if (base === null) {
    console.error('usage: node scripts/check-hosting-headers.ts <http(s) base URL> [--tap]');
    process.exit(1);
  }
  const results = await checkUntilPassOrTimeout(base);
  print(results, args.includes('--tap'));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
