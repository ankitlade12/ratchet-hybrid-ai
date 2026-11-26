import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// The post-build guard (T-03-02, D-30, D-36): no Firebase or router code on the front door, no
// scripted adapter in a production build, and a precache that lists every asset. Each case builds
// a synthetic dist folder and runs the script the way verify and the Hosting predeploy do.

const script = fileURLToPath(new URL('../../scripts/check-build-graph.ts', import.meta.url));
const MARKER = 'ratchet-scripted-adapter';
const ASSET = /^assets\/[^/]+\.(?:js|css|woff2)$/;
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Files = Record<string, string>;
function folder(files: Files): string {
  const dir = mkdtempSync(join(tmpdir(), 'build-graph-'));
  temps.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

// The run's exit code beside what it printed, so a failing case shows both.
function check(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
}
const ok = { status: 0, stdout: expect.stringMatching(/^build-graph: ok/m), stderr: '' };
const failing = (line: string) => ({ status: 1, stderr: expect.stringContaining(`FAIL ${line}`) });

// index.html loads the entry and preloads a chunk. The entry reaches one chunk through each kind of
// static edge (import … from, a side-effect import, and export … from behind it) and a lazy chunk
// only through import(). sw.js lists the assets the way Workbox's precacheAndRoute does.
const BASE: Files = {
  'index.html':
    '<!doctype html><html lang="en"><head><title>Ratchet</title>' +
    '<script type="module" crossorigin src="/assets/index-a1.js"></script>' +
    '<link rel="modulepreload" crossorigin href="/assets/preload-b2.js">' +
    '<link rel="stylesheet" crossorigin href="/assets/index-g7.css"></head>' +
    '<body><div id="app"></div></body></html>',
  'assets/index-a1.js':
    'import{h as e}from"./named-c3.js";import"./effect-d4.js";const l=()=>import("./lazy-e5.js");const b=()=>import("./lab-route-j9.js");e(l,b);',
  'assets/preload-b2.js': 'export const p=1;',
  'assets/named-c3.js': 'export const h=(f)=>f;',
  'assets/effect-d4.js': 'export{d}from"./reexport-f6.js";',
  'assets/reexport-f6.js': 'export const d=1;',
  'assets/lazy-e5.js': 'export const lazy=1;',
  'assets/lab-route-j9.js': 'import{h as e}from"./named-c3.js";export const lab=e;',
  'assets/index-g7.css': 'body{margin:0}',
  'assets/face-h8.woff2': 'wOF2',
  'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
};
const sw = (urls: string[]) =>
  `define(["./workbox-1"],(function(e){e.precacheAndRoute([${[...urls, 'index.html']
    .map((url) => `{url:"${url}",revision:null}`)
    .join(',')}],{})}));`;
function build(over: Files = {}, unlisted: string[] = []): Files {
  const files = { ...BASE, ...over };
  const assets = Object.keys(files).filter((name) => ASSET.test(name) && !unlisted.includes(name));
  return { ...files, 'sw.js': sw(assets) };
}
const FIREBASE = 'class FirebaseError extends Error{}';

describe('a clean production build', () => {
  it('passes and says so', () => {
    expect(check(folder(build()))).toMatchObject(ok);
  });

  it('passes when Firebase code is reached only through a dynamic import()', () => {
    const lazy = `${FIREBASE};export const v="@firebase/app";`;
    expect(check(folder(build({ 'assets/lazy-e5.js': lazy })))).toMatchObject(ok);
  });
});

describe('the entry graph', () => {
  it.each([
    ['FirebaseError', FIREBASE],
    ['@firebase/', 'registerVersion("@firebase/app","0.14.0")'],
    ['MiniSearch', 'throw new Error("MiniSearch: option fields must be provided")'],
  ])('fails when a statically reached chunk contains %s', (marker, code) => {
    const dir = folder(build({ 'assets/reexport-f6.js': `${code};export const d=1;` }));
    expect(check(dir)).toMatchObject(
      failing(`entry graph: assets/reexport-f6.js contains ${marker}`),
    );
  });

  it.each([
    ['the entry script', 'assets/index-a1.js'],
    ['a modulepreload link', 'assets/preload-b2.js'],
    ['an import … from edge', 'assets/named-c3.js'],
    ['a side-effect import', 'assets/effect-d4.js'],
    ['an export … from edge', 'assets/reexport-f6.js'],
  ])('follows %s', (_edge, file) => {
    const dir = folder(build({ [file]: `${BASE[file] ?? ''}${FIREBASE}` }));
    expect(check(dir)).toMatchObject(failing(`entry graph: ${file} contains FirebaseError`));
  });

  it('follows unminified import and export statements', () => {
    const entry = [
      "import { h } from './named-c3.js';",
      "import './effect-d4.js';",
      "export * from './star-i9.js';",
      'h(() => import("./lazy-e5.js"));',
    ].join('\n');
    const dir = folder(build({ 'assets/index-a1.js': entry, 'assets/star-i9.js': FIREBASE }));
    expect(check(dir)).toMatchObject(
      failing('entry graph: assets/star-i9.js contains FirebaseError'),
    );
  });

  it('fails when index.html loads a script from another origin', () => {
    const html = (BASE['index.html'] ?? '').replace(
      '</head>',
      '<script src="https://cdn.example/firebase.js"></script></head>',
    );
    expect(check(folder(build({ 'index.html': html })))).toMatchObject(
      failing('entry graph: index.html loads a script from another origin'),
    );
  });

  it('fails when a file index.html loads is missing', () => {
    const dir = folder(build());
    rmSync(join(dir, 'assets/preload-b2.js'));
    expect(check(dir)).toMatchObject(
      failing('entry graph: index.html loads assets/preload-b2.js, which is missing'),
    );
  });

  it('fails when a reached chunk imports a file that is missing', () => {
    const entry = `import"./gone-k2.js";${BASE['assets/index-a1.js'] ?? ''}`;
    expect(check(folder(build({ 'assets/index-a1.js': entry })))).toMatchObject(
      failing('entry graph: assets/index-a1.js imports assets/gone-k2.js, which is missing'),
    );
  });

  it.each(['https://cdn.example/firebase.js', 'firebase/app', '../../outside.js'])(
    'fails when a reached chunk imports %s, from outside the folder',
    (specifier) => {
      const entry = `import"${specifier}";${BASE['assets/index-a1.js'] ?? ''}`;
      expect(check(folder(build({ 'assets/index-a1.js': entry })))).toMatchObject(
        failing('entry graph: assets/index-a1.js imports a module from outside the folder'),
      );
    },
  );
});

describe('the scripted adapter', () => {
  it.each(['assets/lazy-e5.js', 'nested/notes.txt'])(
    'fails a production folder that holds the marker in %s',
    (file) => {
      const dir = folder(build({ [file]: `const k="${MARKER}";` }));
      expect(check(dir)).toMatchObject(failing(`scripted adapter: ${file} contains ${MARKER}`));
    },
  );

  it('with --expect-marker, fails when no file holds the marker', () => {
    expect(check(folder(build()), '--expect-marker')).toMatchObject(
      failing(`scripted adapter: no file contains ${MARKER}`),
    );
  });

  it('with --expect-marker, passes when a file holds the marker', () => {
    const dir = folder(build({ 'assets/lazy-e5.js': `const k="${MARKER}";` }));
    expect(check(dir, '--expect-marker')).toMatchObject(ok);
  });
});

describe('the precache', () => {
  it.each(['assets/late-j1.js', 'assets/late-j1.css', 'assets/late-j1.woff2'])(
    'fails when %s is missing from sw.js',
    (file) => {
      const dir = folder(build({ [file]: 'x' }, [file]));
      expect(check(dir)).toMatchObject(failing(`precache: ${file} is not in sw.js`));
    },
  );

  it('fails when the folder has no sw.js', () => {
    const dir = folder(build());
    rmSync(join(dir, 'sw.js'));
    expect(check(dir)).toMatchObject(failing('precache: sw.js is missing'));
  });
});

describe('what the script cannot vouch for', () => {
  it('fails when a file in the folder is a symbolic link', () => {
    const dir = folder(build());
    const outside = folder({ 'notes.txt': `const k="${MARKER}";` });
    symlinkSync(outside, join(dir, 'linked'));
    expect(check(dir)).toMatchObject(
      failing('linked is a symbolic link, which the check does not follow'),
    );
  });

  it('fails when the folder has no index.html', () => {
    const dir = folder(build());
    rmSync(join(dir, 'index.html'));
    expect(check(dir)).toMatchObject(failing('entry graph: index.html is missing'));
  });

  it.each([
    ['no folder', []],
    ['an unknown flag', ['--bogus']],
    ['two folders', ['second']],
    ['a missing folder', null],
  ])('exits 2 on a usage error: %s', (_case, extra) => {
    const dir = folder(build());
    const args =
      extra === null ? [join(dir, 'missing')] : extra.length === 0 ? [] : [dir, ...extra];
    expect(check(...args)).toMatchObject({
      status: 2,
      stderr: expect.stringMatching(/^usage: node scripts\/check-build-graph\.ts <dist>/m),
    });
  });
});

describe('wiring', () => {
  // The Hosting predeploy's order is checked in hosting-artifacts.test.ts.
  it('verify runs the graph check on apps/web/dist right after the production build', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    const steps: string[] = pkg.scripts.verify.split(' && ');
    expect(steps[steps.indexOf('npm run build') + 1]).toBe(
      'node scripts/check-build-graph.ts apps/web/dist',
    );
  });
});

describe('the lab chunk (plan 05-01, D-05)', () => {
  const LAB = 'assets/lab-route-j9.js';

  it('fails with the file’s name when the lab chunk statically imports a file holding @firebase/ or FirebaseError', () => {
    for (const [marker, code] of [
      ['@firebase/', 'registerVersion("@firebase/app","0.14.0")'],
      ['FirebaseError', FIREBASE],
    ] as const) {
      const dir = folder(
        build({ [LAB]: 'import"./fb-k1.js";export const lab=1;', 'assets/fb-k1.js': code }),
      );
      expect(check(dir)).toMatchObject(failing(`lab chunk: assets/fb-k1.js contains ${marker}`));
    }
  });

  it('fails when the lab chunk itself holds Firebase', () => {
    const dir = folder(build({ [LAB]: `${FIREBASE};export const lab=1;` }));
    expect(check(dir)).toMatchObject(failing(`lab chunk: ${LAB} contains FirebaseError`));
  });

  it('passes when the lab chunk only lazy-imports the file that holds Firebase', () => {
    const dir = folder(
      build({
        [LAB]: 'const live=()=>import("./fb-k1.js");export const lab=live;',
        'assets/fb-k1.js': FIREBASE,
      }),
    );
    expect(check(dir)).toMatchObject(ok);
  });

  it('expects MiniSearch in the lab chunk, so it is no failure there', () => {
    const dir = folder(build({ [LAB]: 'class MiniSearch{};export const lab=MiniSearch;' }));
    expect(check(dir)).toMatchObject(ok);
  });

  it('fails when the entry chunk names no lab chunk, because the guard cannot vouch for it', () => {
    const dir = folder(build({ 'assets/index-a1.js': 'import{h as e}from"./named-c3.js";e(1);' }));
    expect(check(dir)).toMatchObject(
      failing('lab chunk: the entry chunk names no lab-route chunk'),
    );
  });

  it('finds the lab chunk where the bundler quotes its path with a backtick', () => {
    const dir = folder(
      build({
        'assets/index-a1.js':
          'import{h as e}from"./named-c3.js";import"./effect-d4.js";const l=()=>import("./lazy-e5.js");const b=()=>import(`./lab-route-j9.js`);e(l,b);',
        [LAB]: 'import"./fb-k1.js";export const lab=1;',
        'assets/fb-k1.js': FIREBASE,
      }),
    );
    expect(check(dir)).toMatchObject(failing(`lab chunk: assets/fb-k1.js contains FirebaseError`));
  });

  it('fails when the entry names a lab chunk the folder does not hold', () => {
    const files = build();
    delete files[LAB];
    const dir = folder(files);
    expect(check(dir)).toMatchObject(
      failing('lab chunk: assets/index-a1.js names ./lab-route-j9.js, which is missing'),
    );
  });
});

describe('the replay data stays out of the precache (plan 05-01, D-02)', () => {
  it('fails when sw.js lists a lab-pack path', () => {
    const files = build();
    const assets = Object.keys(files).filter((name) => ASSET.test(name));
    const dir = folder({ ...files, 'sw.js': sw([...assets, 'lab-pack/manifest.json']) });
    expect(check(dir)).toMatchObject(failing('precache: sw.js lists lab-pack/manifest.json'));
  });

  it('passes with the pack folder in the build but not in sw.js', () => {
    const dir = folder(build({ 'lab-pack/manifest.json': '{}' }));
    expect(check(dir)).toMatchObject(ok);
  });
});
