// The extension shell holds no app logic (05-CONTEXT D-33, T-05-10), and the page it owns speaks the
// product (D-34, 05-UI-SPEC §15). The shell is a frame, a handoff bridge and a failure note: it
// imports only @ratchet/bridge and its own modules, reaches no network, no database, no Firebase and
// no router, frames one hosted page, and carries one script. Its stylesheet states the app's colours
// as literals, because it cannot import the app's CSS, so each literal must equal its token in
// apps/web/src/styles/tokens.css, light and dark. A text fence over the shell's sources, comments
// included, beside no-extension-auth.test.ts and sharing no file with it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOSTED_ORIGIN } from '../../packages/bridge/src/origins.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SHELL_SRC = 'apps/extension/src';
const PANEL_HTML = 'apps/extension/panel.html';
const PANEL_TS = 'apps/extension/src/panel.ts';
const TOKENS_CSS = 'apps/web/src/styles/tokens.css';
const NOTICE_STACK_CSS = 'apps/web/src/workspace/notice-stack.css';

const readText = (path: string) => readFileSync(join(ROOT, path), 'utf8');

type Source = { path: string; text: string };

// Every non-test module of the shell, at any depth.
function shellSources(dir = SHELL_SRC): Source[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return shellSources(path);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    return [{ path, text: readText(path) }];
  });
}

// ---------------------------------------------------------------------------------------------
// The refusal list (05-RESEARCH Q9): what the shell's own source may not hold.
// ---------------------------------------------------------------------------------------------

const REFUSED: { name: string; pattern: RegExp }[] = [
  { name: 'indexedDB', pattern: /indexedDB/i },
  { name: 'fetch(', pattern: /\bfetch\s*\(/ },
  { name: 'XMLHttpRequest', pattern: /\bXMLHttpRequest\b/ },
  { name: 'WebSocket', pattern: /\bWebSocket\b/ },
  { name: 'navigator.sendBeacon', pattern: /\bsendBeacon\b/ },
  { name: 'EventSource', pattern: /\bEventSource\b/ },
  { name: 'a dynamic import()', pattern: /\bimport\s*\(/ },
  { name: 'Firebase', pattern: /firebase/i },
  { name: '@ratchet/router', pattern: /@ratchet\/router/ },
  { name: 'chrome.identity', pattern: /\bchrome\.identity\b/ },
];

// `import x from 'y'`, `import type {…} from 'y'`, `export … from 'y'` and `import 'y'`.
function specifiersOf(text: string): string[] {
  const named = /\b(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g;
  const bare = /\bimport\s*['"]([^'"]+)['"]/g;
  return [...text.matchAll(named), ...text.matchAll(bare)].map((found) => found[1] ?? '');
}

// Only @ratchet/bridge, and relative modules that stay inside apps/extension/src.
function importProblems({ path, text }: Source): string[] {
  const inside = resolve(ROOT, SHELL_SRC) + sep;
  return specifiersOf(text).flatMap((specifier) => {
    if (specifier === '@ratchet/bridge') return [];
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const target = resolve(ROOT, dirname(path), specifier);
      return target.startsWith(inside) ? [] : [`${path}: ${specifier} leaves apps/extension/src`];
    }
    return [`${path}: imports ${specifier}; only @ratchet/bridge and the shell's own modules`];
  });
}

function shellProblems(sources: readonly Source[]): string[] {
  return sources.flatMap((source) => [
    ...importProblems(source),
    ...REFUSED.filter(({ pattern }) => pattern.test(source.text)).map(
      ({ name }) => `${source.path}: names ${name}`,
    ),
  ]);
}

describe('the shell holds no app logic (D-33, T-05-10)', () => {
  const sources = shellSources();

  it('reads every module of the shell, and no test', () => {
    const paths = sources.map((source) => source.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'apps/extension/src/background.ts',
        'apps/extension/src/chrome-like.ts',
        'apps/extension/src/panel-controller.ts',
        'apps/extension/src/panel.ts',
        'apps/extension/src/selection.ts',
      ]),
    );
    expect(paths.filter((path) => path.endsWith('.test.ts'))).toEqual([]);
  });

  it('imports only @ratchet/bridge and its own modules, and uses no network, database, Firebase, router or identity API', () => {
    expect(shellProblems(sources)).toEqual([]);
  });

  it('still uses the one browser storage it is allowed: chrome.storage.session, under the storage permission', () => {
    expect(sources.some(({ text }) => /\bstorage\.session\b/.test(text))).toBe(true);
    const manifest = JSON.parse(readText('apps/extension/public/manifest.json')) as {
      permissions: string[];
    };
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(['storage', 'sidePanel', 'contextMenus', 'scripting', 'activeTab']),
    );
  });

  // The fence proves it fails: a scratch module with each violation, in memory, is refused by name.
  it.each([
    { what: 'an import of firebase/app', code: "import { initializeApp } from 'firebase/app';" },
    { what: 'a call to fetch(', code: "const res = await fetch('https://example.com/x');" },
    { what: 'indexedDB', code: "const open = indexedDB.open('ratchet');" },
    { what: 'XMLHttpRequest', code: 'const request = new XMLHttpRequest();' },
    { what: 'WebSocket', code: "const socket = new WebSocket('wss://example.com');" },
    { what: 'navigator.sendBeacon', code: "navigator.sendBeacon('https://example.com', 'x');" },
    { what: 'EventSource', code: "const events = new EventSource('https://example.com');" },
    { what: 'a dynamic import()', code: "const mod = await import('./later.ts');" },
    { what: 'chrome.identity', code: 'chrome.identity.getAuthToken({});' },
    { what: 'the router', code: "import { createRouter } from '@ratchet/router';" },
    { what: 'another package', code: "import { h } from 'preact';" },
    { what: 'a bare side-effect import', code: "import 'some-polyfill';" },
    {
      what: 'a relative import out of the shell',
      code: "import { runtime } from '../../web/src/app/runtime.ts';",
    },
    {
      what: 'a multi-line import of another package',
      code: "import {\n  signal,\n  effect,\n} from '@preact/signals';",
    },
  ])('refuses $what in a scratch module', ({ code }) => {
    const scratch: Source = { path: 'apps/extension/src/scratch.ts', text: code };
    expect(shellProblems([scratch])).not.toEqual([]);
  });

  it('names the file and the thing it refuses', () => {
    const scratch: Source = {
      path: 'apps/extension/src/scratch.ts',
      text: "import { initializeApp } from 'firebase/app';\nawait fetch('x');",
    };
    expect(shellProblems([scratch])).toEqual([
      "apps/extension/src/scratch.ts: imports firebase/app; only @ratchet/bridge and the shell's own modules",
      'apps/extension/src/scratch.ts: names fetch(',
      'apps/extension/src/scratch.ts: names Firebase',
    ]);
  });

  it.each([
    "import { post } from '@ratchet/bridge';",
    "import type { ChromeLike } from './chrome-like.ts';",
    "export { lineCount } from './selection.ts';",
    "const read = await chrome.storage.session.get('handoff');",
    'const granted = await chrome.permissions.contains({ origins: [] });',
  ])('allows %s', (code) => {
    expect(shellProblems([{ path: 'apps/extension/src/ok.ts', text: code }])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The page: one frame, one script, nothing remote.
// ---------------------------------------------------------------------------------------------

function attributes(tag: string): Record<string, string> {
  return Object.fromEntries(
    [...tag.matchAll(/\s([a-z-]+)="([^"]*)"/g)].map((found): [string, string] => [
      found[1] ?? '',
      found[2] ?? '',
    ]),
  );
}

const scriptBody = (script: string) =>
  script
    .replace(/^<script\b[^>]*>/, '')
    .replace(/<\/script>$/, '')
    .trim();

function pageProblems(html: string): string[] {
  const problems: string[] = [];
  const frames = html.match(/<iframe\b[^>]*>/g) ?? [];
  if (frames.length !== 1) problems.push(`holds ${frames.length} iframes, not exactly one`);
  const frame = attributes(frames[0] ?? '');
  const src = URL.parse(frame.src ?? '');
  if (src === null || src.origin !== HOSTED_ORIGIN)
    problems.push('the iframe is not the hosted origin');
  else if (src.pathname !== '/app') problems.push(`the iframe path is ${src.pathname}, not /app`);
  else if (JSON.stringify([...src.searchParams]) !== JSON.stringify([['surface', 'panel']])) {
    problems.push('the iframe query is not exactly surface=panel');
  } else if (src.hash !== '') problems.push('the iframe URL has a fragment');
  if (frame.allow !== 'language-model; clipboard-write') {
    problems.push(`the iframe allow is "${frame.allow}", not "language-model; clipboard-write"`);
  }
  const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g) ?? [];
  const script = attributes(scripts[0] ?? '');
  if (scripts.length !== 1) problems.push(`holds ${scripts.length} scripts, not exactly one`);
  else if (script.type !== 'module' || script.src !== './src/panel.ts') {
    problems.push('its one script is not the module ./src/panel.ts');
  } else if (scriptBody(scripts[0] ?? '') !== '') problems.push('its script has a body');
  for (const tag of [
    'link',
    'img',
    'audio',
    'video',
    'source',
    'object',
    'embed',
    'base',
    'form',
  ]) {
    if (new RegExp(`<${tag}\\b`, 'i').test(html)) problems.push(`holds a <${tag}>`);
  }
  if (/@import|url\s*\(/i.test(html)) problems.push('loads a resource from its CSS');
  if (/\son[a-z]+\s*=/i.test(html)) problems.push('holds an inline event handler');
  const urls = html.match(/https?:\/\/[^\s"'<>)]+/g) ?? [];
  if (urls.length !== 1 || urls[0] !== frame.src) {
    problems.push(`names ${urls.length} URLs, and only the iframe's may be one`);
  }
  return problems;
}

describe('the shell page frames one hosted page and carries one script (D-33)', () => {
  const html = readText(PANEL_HTML);

  it('holds exactly the checks it should: one iframe to /app?surface=panel, the exact allow, one module script', () => {
    expect(pageProblems(html)).toEqual([]);
    expect(html.match(/<iframe\b/g)).toHaveLength(1);
    expect(html.match(/<script\b/g)).toHaveLength(1);
  });

  it.each([
    {
      what: 'a second script',
      html: html.replace('</body>', '<script type="module" src="./src/other.ts"></script></body>'),
    },
    {
      what: 'an inline script',
      html: html.replace('</body>', '<script>window.x = 1;</script></body>'),
    },
    {
      what: 'a second iframe',
      html: html.replace('</body>', '<iframe src="about:blank"></iframe></body>'),
    },
    {
      what: 'another iframe origin',
      html: html.replace(
        'https://ratchet-hybrid-ai.web.app',
        'https://ratchet-hybrid-ai.firebaseapp.com',
      ),
    },
    {
      what: 'a look-alike iframe origin',
      html: html.replace(
        'https://ratchet-hybrid-ai.web.app',
        'https://ratchet-hybrid-ai.web.app.evil.example',
      ),
    },
    {
      what: 'another iframe path',
      html: html.replace('/app?surface=panel', '/app/lab?surface=panel'),
    },
    { what: 'another query', html: html.replace('?surface=panel', '?surface=panel&x=1') },
    {
      what: 'another allow value',
      html: html.replace(
        'language-model; clipboard-write',
        'language-model; clipboard-write; camera',
      ),
    },
    {
      what: 'a missing allow value',
      html: html.replace('language-model; clipboard-write', 'language-model'),
    },
    {
      what: 'a remote stylesheet',
      html: html.replace(
        '</head>',
        '<link rel="stylesheet" href="https://example.com/x.css" /></head>',
      ),
    },
    {
      what: 'a remote font in its CSS',
      html: html.replace('</style>', "@import url('x.css');</style>"),
    },
    { what: 'an inline event handler', html: html.replace('<body>', '<body onload="x()">') },
  ])('fails with $what', ({ html: changed }) => {
    expect(changed).not.toBe(html);
    expect(pageProblems(changed)).not.toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The tokens: every literal on the page equals its token in tokens.css, light and dark (§15).
// ---------------------------------------------------------------------------------------------

type Declarations = Map<string, Map<string, string>>;

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// The text inside each `@media (prefers-color-scheme: dark) { … }`, braces balanced, and the rest.
function splitModes(css: string): { light: string; dark: string } {
  const text = stripComments(css);
  const opener = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/g;
  let light = '';
  let dark = '';
  let from = 0;
  for (let found = opener.exec(text); found !== null; found = opener.exec(text)) {
    light += text.slice(from, found.index);
    let depth = 1;
    let at = found.index + found[0].length;
    for (; at < text.length && depth > 0; at++) {
      if (text[at] === '{') depth++;
      if (text[at] === '}') depth--;
    }
    dark += `${text.slice(found.index + found[0].length, at - 1)}\n`;
    from = at;
    opener.lastIndex = at;
  }
  light += text.slice(from);
  return { light, dark };
}

// Every innermost rule: its selector and its declarations, at-rule wrappers left out.
function declarationsOf(css: string, into: Declarations = new Map()): Declarations {
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (rule[1] ?? '').trim().replace(/\s+/g, ' ');
    const body = into.get(selector) ?? new Map<string, string>();
    for (const declaration of (rule[2] ?? '').split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      body.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim());
    }
    into.set(selector, body);
  }
  return into;
}

// The page's `<style>`, then as light declarations and dark ones laid over them.
function pageDeclarations(html: string): { light: Declarations; dark: Declarations } {
  const style = (html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '').trim();
  const { light, dark } = splitModes(style);
  const lightRules = declarationsOf(light);
  const darkRules = new Map<string, Map<string, string>>();
  for (const [selector, body] of lightRules) darkRules.set(selector, new Map(body));
  declarationsOf(dark, darkRules);
  return { light: lightRules, dark: darkRules };
}

// tokens.css's custom properties: the `:root` rules, then the dark ones laid over them.
function tokensOf(css: string): { light: Map<string, string>; dark: Map<string, string> } {
  const { light, dark } = splitModes(css);
  const pick = (text: string, into: Map<string, string>) => {
    for (const [name, value] of declarationsOf(text).get(':root') ?? []) {
      if (name.startsWith('--')) into.set(name, value);
    }
    return into;
  };
  const lightTokens = pick(light, new Map());
  return { light: lightTokens, dark: pick(dark, new Map(lightTokens)) };
}

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim();

// §15's table: where each literal sits on the page, and the token it must equal.
const BINDINGS: { selector: string; property: string; token: string }[] = [
  { selector: 'html, body', property: 'background', token: '--color-ground' },
  { selector: '#note', property: 'background', token: '--color-critical-field' },
  { selector: '#note', property: 'border', token: '--color-critical-mark' },
  { selector: '#note', property: 'box-shadow', token: '--shadow-overlay' },
  { selector: '#note .note-first', property: 'color', token: '--color-critical-ink' },
  { selector: '#note .note-rest', property: 'color', token: '--color-ink' },
  { selector: '#note button', property: 'background', token: '--color-surface' },
  { selector: '#note button', property: 'border', token: '--color-critical-mark' },
  { selector: '#note button', property: 'color', token: '--color-ink' },
  { selector: '#note button:hover', property: 'background', token: '--color-ground' },
  { selector: '#note button:active', property: 'background', token: '--color-rule' },
  { selector: '#note button:focus-visible', property: 'outline', token: '--color-ink' },
];

// The values §15 prints, light then dark, so tokens.css is held to the spec as well as to the page.
const SPEC_15: Record<string, [light: string, dark: string]> = {
  '--color-ground': ['#EDF1EB', '#0E1411'],
  '--color-critical-field': ['#FCE6E3', '#3A1613'],
  '--color-critical-mark': ['#C83A2E', '#F2766A'],
  '--color-critical-ink': ['#A8231B', '#FF8C80'],
  '--color-ink': ['#17201B', '#E4EBE6'],
  '--color-surface': ['#FFFFFF', '#151D19'],
  '--color-rule': ['#D3DBD1', '#29342E'],
  '--shadow-overlay': [
    '0 1px 2px rgb(0 0 0 / 0.10), 0 6px 16px rgb(0 0 0 / 0.10)',
    '0 1px 2px rgb(0 0 0 / 0.45), 0 6px 16px rgb(0 0 0 / 0.45)',
  ],
};

const LITERAL = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi;

function parityProblems(html: string, tokensCss: string): string[] {
  const page = pageDeclarations(html);
  const tokens = tokensOf(tokensCss);
  const problems: string[] = [];
  for (const mode of ['light', 'dark'] as const) {
    const owned = new Set<string>();
    for (const { selector, property, token } of BINDINGS) {
      const expected = tokens[mode].get(token);
      const found = page[mode].get(selector)?.get(property);
      if (expected === undefined) problems.push(`${mode}: tokens.css has no ${token}`);
      else if (found === undefined) problems.push(`${mode}: no ${property} on ${selector}`);
      else if (!norm(found).includes(norm(expected))) {
        problems.push(`${mode}: ${selector} ${property} is "${found}", not ${token} (${expected})`);
      } else owned.add(norm(expected));
    }
    // A literal no binding owns is a colour the world doesn't have.
    for (const [selector, body] of page[mode]) {
      for (const [property, value] of body) {
        let rest = norm(value);
        for (const token of owned) rest = rest.split(token).join(' ');
        for (const stray of rest.match(LITERAL) ?? []) {
          problems.push(`${mode}: ${selector} ${property} holds ${stray}, which no token owns`);
        }
      }
    }
  }
  return problems;
}

describe('the shell page states the world’s colours, equal to its tokens (§15)', () => {
  const html = readText(PANEL_HTML);
  const tokensCss = readText(TOKENS_CSS);
  const tokens = tokensOf(tokensCss);

  it('reads the tokens, light and dark, and the page’s rules, light and dark', () => {
    expect(tokens.light.get('--color-ground')).toBeDefined();
    expect(tokens.dark.get('--color-ground')).toBeDefined();
    const page = pageDeclarations(html);
    expect(page.light.get('html, body')?.get('margin')).toBe('0');
    expect(page.dark.get('html, body')?.get('margin')).toBe('0');
  });

  it('holds tokens.css to the values the UI spec prints', () => {
    for (const [token, [light, dark]] of Object.entries(SPEC_15)) {
      expect(norm(tokens.light.get(token) ?? ''), `${token} light`).toBe(norm(light));
      expect(norm(tokens.dark.get(token) ?? ''), `${token} dark`).toBe(norm(dark));
    }
  });

  it('every literal on the page equals its token in tokens.css, light and dark, and none is unowned', () => {
    expect(parityProblems(html, tokensCss)).toEqual([]);
  });

  it('draws the sage ground before the frame paints, behind a borderless, full-size, transparent frame', () => {
    const page = pageDeclarations(html);
    expect(page.light.get(':root')?.get('color-scheme')).toBe('light dark');
    expect(page.light.get('html, body')?.get('background')?.toLowerCase()).toBe('#edf1eb');
    expect(page.dark.get('html, body')?.get('background')?.toLowerCase()).toBe('#0e1411');
    const frame = page.light.get('iframe');
    expect(frame?.get('border')).toBe('0');
    expect(frame?.get('width')).toBe('100%');
    expect(frame?.get('height')).toBe('100%');
    expect(frame?.get('background')).toBe('transparent');
  });

  it.each([
    { what: 'a light hex, the note field', from: '#FCE6E3', to: '#FCE6E4' },
    { what: 'a dark hex, the note field', from: '#3A1613', to: '#3A1614' },
    { what: 'the light ground', from: '#EDF1EB', to: '#EDF1EC' },
    { what: 'the dark ground', from: '#0E1411', to: '#0E1412' },
    { what: 'a shadow’s opacity', from: '0.45', to: '0.5' },
  ])('fails when one literal in a copy of the page changes: $what', ({ from, to }) => {
    expect(html.toLowerCase()).toContain(from.toLowerCase());
    const changed = html.replace(new RegExp(from.replace('.', '\\.'), 'i'), to);
    expect(changed).not.toBe(html);
    expect(parityProblems(changed, tokensCss)).not.toEqual([]);
  });

  it('fails for a colour nothing owns, and for a dark mode that forgets one', () => {
    const stray = html.replace('</style>', '#note { outline-color: #ff0000; }\n</style>');
    expect(parityProblems(stray, tokensCss)).toEqual([
      expect.stringContaining('#ff0000, which no token owns'),
      expect.stringContaining('#ff0000, which no token owns'),
    ]);
    const noDark = html.replace(/@media \(prefers-color-scheme: dark\)[\s\S]*?\n {6}\}\n/, '');
    expect(noDark).not.toBe(html);
    expect(parityProblems(noDark, tokensCss)).not.toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The failure note and "Try again" (E36): the words, and the watch that shows and clears them.
// ---------------------------------------------------------------------------------------------

describe('the shell’s failure note (E36, §15, §17)', () => {
  const source = readText(PANEL_TS);
  const html = readText(PANEL_HTML);

  it('says what the UI spec says, as text, with a way forward', () => {
    expect(source).toContain('Ratchet didn’t load.');
    expect(source).toContain('Check your connection, then try again.');
    expect(source).toContain("'Try again'");
    expect(source).not.toContain('did not report ready');
  });

  it('builds its words as text nodes, never as markup', () => {
    expect(source).toMatch(/\.textContent\s*=/);
    expect(source).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });

  it('is an alert, hidden until the watch shows it, and "Try again" reloads the frame and focuses it', () => {
    expect(html).toMatch(/<div id="note" role="alert" hidden><\/div>/);
    expect(source).toContain('createReadyWatch(');
    expect(source).toMatch(/frame\.src\s*=\s*frame\.src/);
    expect(source).toMatch(/frame\.focus\(\)/);
  });

  it('keeps the note 16 px from the left, right and bottom, in the rubric field with a 1 px mark outline', () => {
    const note = pageDeclarations(html).light.get('#note');
    expect(note?.get('position')).toBe('fixed');
    for (const edge of ['left', 'right', 'bottom']) expect(note?.get(edge), edge).toBe('16px');
    expect(note?.get('padding')).toBe('8px 16px');
    expect(note?.get('border-radius')).toBe('2px');
    expect(note?.get('border')).toMatch(/^1px solid /);
  });

  it('sets the sentences at 15/600 and 13/400, and "Try again" 32 px tall, with a 2 px ink ring at a 2 px offset', () => {
    const rules = pageDeclarations(html).light;
    expect(rules.get('#note .note-first')?.get('font-size')).toBe('15px');
    expect(rules.get('#note .note-first')?.get('font-weight')).toBe('600');
    expect(rules.get('#note .note-rest')?.get('font-size')).toBe('13px');
    expect(rules.get('#note .note-rest')?.get('font-weight')).toBe('400');
    expect(rules.get('#note button')?.get('height')).toBe('32px');
    expect(rules.get('#note button')?.get('padding')).toBe('0 16px');
    expect(rules.get('#note button')?.get('font-weight')).toBe('600');
    expect(rules.get('#note button:focus-visible')?.get('outline')).toMatch(/^2px solid /);
    expect(rules.get('#note button:focus-visible')?.get('outline-offset')).toBe('2px');
  });

  it('is set in the system font stack of §15, never synthesised', () => {
    const note = pageDeclarations(html).light.get('#note');
    expect(note?.get('font-family')).toBe(
      "'Public Sans Variable', system-ui, -apple-system, 'Segoe UI', sans-serif",
    );
    expect(note?.get('font-synthesis')).toBe('none');
  });
});

// ---------------------------------------------------------------------------------------------
// The contrast of what the page draws, and the rider (§5, §25.6).
// ---------------------------------------------------------------------------------------------

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG 2's contrast ratio between two six-digit hex colours.
function contrast(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe('contrast (§5, §25.6)', () => {
  const tokens = tokensOf(readText(TOKENS_CSS));
  const colour = (mode: 'light' | 'dark', token: string) => tokens[mode].get(token) ?? '';

  it.each(['light', 'dark'] as const)(
    'the shell note’s text reads at 4.5:1 or more and its edges at 3:1 or more, %s',
    (mode) => {
      const field = colour(mode, '--color-critical-field');
      const ratio = (text: string, ground: string) => contrast(colour(mode, text), ground);
      expect(ratio('--color-critical-ink', field), 'first sentence').toBeGreaterThanOrEqual(4.5);
      expect(ratio('--color-ink', field), 'second sentence').toBeGreaterThanOrEqual(4.5);
      expect(
        ratio('--color-ink', colour(mode, '--color-surface')),
        'button text',
      ).toBeGreaterThanOrEqual(4.5);
      expect(ratio('--color-critical-mark', field), 'edge on the field').toBeGreaterThanOrEqual(3);
      expect(
        ratio('--color-critical-mark', colour(mode, '--color-surface')),
        'edge on the button',
      ).toBeGreaterThanOrEqual(3);
      expect(
        ratio('--color-critical-mark', colour(mode, '--color-ground')),
        'edge on the page',
      ).toBeGreaterThanOrEqual(3);
    },
  );

  // §25.6: the app's "Reload Ratchet" inside a critical notice drew the outline grey, 2.97:1 on the
  // rubric field, under the 3:1 a control's edge needs. Phase 3's fixers had not reached it by
  // 05-03, so the rider is one rule in the notice stack's stylesheet.
  it('a secondary button inside a critical notice draws its edge in the rubric mark', () => {
    const rules = declarationsOf(stripComments(readText(NOTICE_STACK_CSS)));
    expect(rules.get('.notice-critical .button-secondary')?.get('border-color')).toBe(
      'var(--color-critical-mark)',
    );
  });

  it.each(['light', 'dark'] as const)(
    'the rubric mark reads at least 3:1 on the rubric field, %s, where the outline grey does not',
    (mode) => {
      const field = colour(mode, '--color-critical-field');
      expect(contrast(colour(mode, '--color-critical-mark'), field)).toBeGreaterThanOrEqual(3);
      expect(contrast(colour(mode, '--color-rule-strong'), field)).toBeLessThan(3);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// The hosted side of the frame (EXT-03, T-05-09): frame-ancestors on every path.
// ---------------------------------------------------------------------------------------------

describe('Hosting sends frame-ancestors on every path (EXT-03)', () => {
  type Rule = { source: string; headers: { key: string; value: string }[] };
  const rules: Rule[] = (JSON.parse(readText('firebase.json')) as { hosting: { headers: Rule[] } })
    .hosting.headers;
  const withCsp = rules.filter((rule) =>
    rule.headers.some((header) => header.key.toLowerCase() === 'content-security-policy'),
  );

  it('one rule sets Content-Security-Policy, on **, so /app/lab and /lab-pack/ inherit it', () => {
    expect(withCsp.map((rule) => rule.source)).toEqual(['**']);
  });

  it('and it lets only the app itself and the pinned extension frame the app', () => {
    const value = withCsp[0]?.headers.find(
      (header) => header.key.toLowerCase() === 'content-security-policy',
    )?.value;
    expect(value).toBe(
      "frame-ancestors 'self' chrome-extension://hgabgakdlmidjikncmfdemclbpfffcom",
    );
  });

  it('the files this test reads exist', () => {
    for (const path of [PANEL_HTML, PANEL_TS, TOKENS_CSS, NOTICE_STACK_CSS, 'firebase.json']) {
      expect(existsSync(join(ROOT, path)), path).toBe(true);
    }
  });
});
