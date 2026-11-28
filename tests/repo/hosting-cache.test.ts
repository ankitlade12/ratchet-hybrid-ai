import { readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { describe, expect, it } from 'vitest';

// T-01-03: the app shell is never served stale, hashed assets are cached for good, and the service
// worker leaves Firebase Hosting's reserved /__/ URLs, the auth handler among them, to Hosting.
// The emulator and live header checks read the headers as served; these read the two config files
// behind them, fast, on every verify. vite.config.ts is read as text and never run: it loads a dev
// plugin that reads this machine's App Check secrets.

const root = new URL('../../', import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, root), 'utf8');

type Header = { key: string; value: string };
type Hosting = {
  headers: { source: string; headers: Header[] }[];
  rewrites: { source: string; destination?: string }[];
};

const hosting: Hosting = JSON.parse(readText('firebase.json')).hosting;
const viteConfig = readText('apps/web/vite.config.ts');

// The sources that serve the shell: the root, extensionless routes such as /diagnostics, and the
// two files that would pin an old app if a browser cached them.
const SHELL_SOURCES = ['/', '**/!(*.*)', '/@(index.html|sw.js)'];
// Globs that match every path: a Cache-Control on one would collide with the shell and assets.
const CATCH_ALL_SOURCES = ['**', '/**', '**/*', '/**/*'];
// Workbox tests each navigation's path plus query against the denylist.
const RESERVED_URLS = [
  '/__/auth/handler',
  '/__/auth/handler?apiKey=x',
  '/__/auth/iframe',
  '/__/firebase/init.json',
];
const APP_URLS = [
  '/',
  '/?embed=1',
  '/diagnostics',
  '/index.html',
  '/app',
  '/app/settings',
  '/app/dashboard',
  '/app/team',
  '/app/privacy',
];
// The app's routes behind the front door (plans 03-09 and 04-06): served like every other shell route.
const APP_ROUTES = ['/app', '/app/settings', '/app/dashboard', '/app/team', '/app/privacy'];

const isCacheControl = (header: Header) => header.key.toLowerCase() === 'cache-control';

// The directives of each Cache-Control header that the rules on exactly this source set.
function cacheControlOn(source: string): string[][] {
  return hosting.headers
    .filter((rule) => rule.source === source)
    .flatMap((rule) => rule.headers.filter(isCacheControl))
    .map((header) => header.value.split(',').map((directive) => directive.trim().toLowerCase()));
}

// The `{...}` or `[...]` literal after `key:` on a line that starts with the key, so a key that is
// commented out never counts. Brackets inside strings must balance, as they do in this config.
function literalAfter(text: string, key: string): string {
  const found = new RegExp(`^[ \\t]*${key}:[ \\t]*([[{])`, 'm').exec(text);
  if (found === null) return '';
  const open = found[1];
  const close = open === '{' ? '}' : ']';
  const start = found.index + found[0].length - 1;
  let depth = 0;
  for (let at = start; at < text.length; at++) {
    if (text[at] === open) depth++;
    if (text[at] === close) depth--;
    if (depth === 0) return text.slice(start, at + 1);
  }
  return '';
}

// The regular expressions in an array of regex literals such as [/^\/__\//], skipping comments.
function regexLiterals(arrayText: string): RegExp[] {
  const code = arrayText.replace(/^[ \t]*\/\/.*$/gm, '');
  return [...code.matchAll(/\/((?:\\.|[^/\\\n])+)\/([dgimsuvy]*)/g)].map(
    ([, source = '', flags = '']) => new RegExp(source, flags),
  );
}

describe('Hosting cache headers', () => {
  it.each(SHELL_SOURCES)('the shell source %s is served no-cache', (source) => {
    expect(cacheControlOn(source)).toEqual([expect.arrayContaining(['no-cache'])]);
  });

  it.each(APP_ROUTES)('the route %s gets the no-cache shell header', (path) => {
    const matching = hosting.headers
      .filter((rule) => matchesGlob(path, rule.source))
      .flatMap((rule) => rule.headers.filter(isCacheControl))
      .map((header) => header.value.split(',').map((directive) => directive.trim().toLowerCase()));
    expect(matching).toEqual([expect.arrayContaining(['no-cache'])]);
  });

  it('hashed assets under /assets/** are immutable', () => {
    expect(cacheControlOn('/assets/**')).toEqual([expect.arrayContaining(['immutable'])]);
  });

  // The replay pack (plan 05-04, research Q6): fetched on demand and checked against its manifest, so
  // a browser must never pair a cached manifest with a republished file, or keep a stale one.
  it('the replay pack under /lab-pack/** is served no-cache, by its own rule', () => {
    expect(cacheControlOn('/lab-pack/**')).toEqual([expect.arrayContaining(['no-cache'])]);
    for (const path of ['/lab-pack/manifest.json', '/lab-pack/run-stream-records.jsonl']) {
      const matching = hosting.headers
        .filter((rule) => matchesGlob(path, rule.source))
        .flatMap((rule) => rule.headers.filter(isCacheControl))
        .map((header) =>
          header.value.split(',').map((directive) => directive.trim().toLowerCase()),
        );
      expect(matching, path).toEqual([['no-cache']]);
    }
  });

  it('no catch-all rule sets a Cache-Control that would override the shell or the assets', () => {
    const catchAll = hosting.headers.filter(
      (rule) => CATCH_ALL_SOURCES.includes(rule.source) && rule.headers.some(isCacheControl),
    );
    expect(catchAll.map((rule) => rule.source)).toEqual([]);
  });

  it('rewrites every other path to the app shell, /index.html', () => {
    expect(hosting.rewrites.find((rewrite) => rewrite.source === '**')).toEqual({
      source: '**',
      destination: '/index.html',
    });
  });
});

describe('the service worker navigation fallback in the workbox options', () => {
  const workbox = literalAfter(viteConfig, 'workbox');
  const denylist = regexLiterals(literalAfter(workbox, 'navigateFallbackDenylist'));

  it('falls back to the app shell, /index.html', () => {
    expect(workbox.match(/^[ \t]*navigateFallback:[ \t]*'([^']*)'/m)?.[1]).toBe('/index.html');
  });

  it.each(RESERVED_URLS)('leaves the reserved URL %s to Hosting', (url) => {
    expect(denylist.some((pattern) => pattern.test(url))).toBe(true);
  });

  it.each(APP_URLS)('still answers %s with the app shell', (url) => {
    expect(denylist.some((pattern) => pattern.test(url))).toBe(false);
  });
});
