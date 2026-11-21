import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../../scripts/gate-debug-token.ts';
import {
  allLocalTokens,
  configstorePaths,
  devTokenFor,
} from '../../scripts/lib/appcheck-tokens.ts';

// These tests never read the real configstore. scan gets fake tokens, the reader gets a temporary
// home, and the CLI runs with HOME pointed at a temporary folder and XDG_CONFIG_HOME removed.

const GATE = fileURLToPath(new URL('../../scripts/gate-debug-token.ts', import.meta.url));
const APP_ID = '1:2:web:3';
const CONFIGSTORE = '.config/configstore/firebase-appcheck.json';

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-gate-'));
  temps.push(dir);
  return dir;
}

// A temporary folder holding the given files, keyed by relative path.
function dirWith(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

function homeWith(configstore: string): string {
  return dirWith({ [CONFIGSTORE]: configstore });
}

function runGate(args: string[], cwd: string, home: string): SpawnSyncReturns<string> {
  const { XDG_CONFIG_HOME: _removed, ...env } = process.env;
  return spawnSync(process.execPath, [GATE, ...args], {
    cwd,
    env: { ...env, HOME: home },
    encoding: 'utf8',
  });
}

describe('scan', () => {
  it.each([
    ['self.FIREBASE_APPCHECK_DEBUG_TOKEN="x"', 'literal-assignment'],
    ['a.FIREBASE_APPCHECK_DEBUG_TOKEN=!0', 'literal-assignment'],
    ['self.FIREBASE_APPCHECK_DEBUG_TOKEN??="x"', 'literal-assignment'],
    ['self.FIREBASE_APPCHECK_DEBUG_TOKEN||="x"', 'literal-assignment'],
    ['self.FIREBASE_APPCHECK_DEBUG_TOKEN&&=true', 'literal-assignment'],
    ['globalThis["FIREBASE_APPCHECK_DEBUG_TOKEN"]??="x"', 'literal-assignment'],
    ['globalThis["FIREBASE_APPCHECK_DEBUG_TOKEN"]||="x"', 'literal-assignment'],
    ['globalThis["FIREBASE_APPCHECK_DEBUG_TOKEN"]&&=!0', 'literal-assignment'],
    [`globalThis["FIREBASE_APPCHECK_DEBUG_TOKEN"]='x'`, 'literal-assignment'],
    [`w['FIREBASE_APPCHECK_DEBUG_TOKEN'] = true`, 'literal-assignment'],
    ['{FIREBASE_APPCHECK_DEBUG_TOKEN:"x"}', 'literal-key'],
  ])('finds %s as %s', (code, rule) => {
    const dir = dirWith({ 'app.js': code });
    expect(scan([dir], [])).toEqual({ findings: [{ file: join(dir, 'app.js'), rule }], files: 1 });
  });

  // The App Check SDK only reads the global, and Phase 3's judge token assigns it from storage.
  it.each([
    'typeof e.FIREBASE_APPCHECK_DEBUG_TOKEN!="string"',
    'e.FIREBASE_APPCHECK_DEBUG_TOKEN!==true',
    'e.FIREBASE_APPCHECK_DEBUG_TOKEN==="x"',
    'self.FIREBASE_APPCHECK_DEBUG_TOKEN=localStorage.getItem("k")',
    'self.FIREBASE_APPCHECK_DEBUG_TOKEN??=localStorage.getItem("k")',
    'self.FIREBASE_APPCHECK_DEBUG_TOKEN??"x"',
    'self.FIREBASE_APPCHECK_DEBUG_TOKEN||"x"',
  ])('finds nothing in %s', (code) => {
    const dir = dirWith({ 'app.js': code });
    expect(scan([dir], [])).toEqual({ findings: [], files: 1 });
  });

  it('finds a known token inside a source map in a nested folder', () => {
    const token = randomUUID();
    const dir = dirWith({
      'index.html': '<!doctype html><script type="module" src="/assets/app.js"></script>',
      'assets/app.js.map': JSON.stringify({ sourcesContent: [`const key = '${token}';`] }),
    });
    expect(scan([dir], [token])).toEqual({
      findings: [{ file: join(dir, 'assets/app.js.map'), rule: 'known-token' }],
      files: 2,
    });
  });

  // A Hosting deploy follows symlinks (firebase-tools lists files with glob's follow: true), so a
  // link the gate skipped would ship content nobody scanned.
  it('reports a symlink it does not follow as unscanned', () => {
    const outside = dirWith({ 'planted.js': 'self.FIREBASE_APPCHECK_DEBUG_TOKEN="x"' });
    const dir = dirWith({ 'index.html': '<!doctype html>' });
    symlinkSync(join(outside, 'planted.js'), join(dir, 'linked.js'));
    expect(scan([dir], [])).toEqual({
      findings: [{ file: join(dir, 'linked.js'), rule: 'unscanned' }],
      files: 1,
    });
  });
});

describe('the local token reader', () => {
  it('finds no token and nothing unreadable when no configstore file exists', () => {
    expect(allLocalTokens({}, tempDir())).toEqual({ tokens: new Set(), unreadable: 0 });
  });

  it('reads every token string, for every app ID, from the home and XDG configstores', () => {
    const home = homeWith(
      JSON.stringify({ tokens: { [APP_ID]: 'home-token', b: ['array-token', ''], c: '', d: 5 } }),
    );
    const xdg = dirWith({
      'configstore/firebase-appcheck.json': JSON.stringify({ tokens: { [APP_ID]: 'xdg-token' } }),
    });
    expect(allLocalTokens({ XDG_CONFIG_HOME: xdg }, home)).toEqual({
      tokens: new Set(['home-token', 'array-token', 'xdg-token']),
      unreadable: 0,
    });
  });

  it.each(['{ not json', '[]', 'null'])('counts a configstore holding %s as unreadable', (text) => {
    expect(allLocalTokens({}, homeWith(text))).toEqual({ tokens: new Set(), unreadable: 1 });
  });

  it('counts a configstore path it cannot read as unreadable', () => {
    const home = tempDir();
    mkdirSync(join(home, CONFIGSTORE), { recursive: true });
    expect(allLocalTokens({}, home)).toEqual({ tokens: new Set(), unreadable: 1 });
  });

  it('treats a blank configstore file as missing, as firebase-tools does', () => {
    expect(allLocalTokens({}, homeWith(' \n'))).toEqual({ tokens: new Set(), unreadable: 0 });
  });

  it('adds the XDG configstore only for an absolute XDG_CONFIG_HOME naming another folder', () => {
    const home = tempDir();
    const own = join(home, CONFIGSTORE);
    expect(configstorePaths({}, home)).toEqual([own]);
    expect(configstorePaths({ XDG_CONFIG_HOME: join(home, '.config') }, home)).toEqual([own]);
    expect(configstorePaths({ XDG_CONFIG_HOME: 'relative/config' }, home)).toEqual([own]);
    expect(configstorePaths({ XDG_CONFIG_HOME: '/elsewhere' }, home)).toEqual([
      own,
      '/elsewhere/configstore/firebase-appcheck.json',
    ]);
    // firebase-tools trims the variable before it checks it.
    expect(configstorePaths({ XDG_CONFIG_HOME: ' /elsewhere\n' }, home)).toEqual([
      own,
      '/elsewhere/configstore/firebase-appcheck.json',
    ]);
  });

  it('gives the dev server the first token for its app ID, preferring the home file', () => {
    const home = homeWith(JSON.stringify({ tokens: { [APP_ID]: ['', 'home-token'] } }));
    const xdg = dirWith({
      'configstore/firebase-appcheck.json': JSON.stringify({
        tokens: { [APP_ID]: 'xdg-token', other: 'other-token' },
      }),
    });
    expect(devTokenFor(APP_ID, { XDG_CONFIG_HOME: xdg }, home)).toBe('home-token');
    expect(devTokenFor('other', { XDG_CONFIG_HOME: xdg }, home)).toBe('other-token');
    expect(devTokenFor('missing', { XDG_CONFIG_HOME: xdg }, home)).toBe('');
    expect(devTokenFor(APP_ID, {}, tempDir())).toBe('');
  });
});

describe('the gate CLI', () => {
  it('fails when given no folder to scan', () => {
    const result = runGate([], tempDir(), tempDir());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('usage: node scripts/gate-debug-token.ts <dir>...');
  });

  it('fails when a folder is missing', () => {
    const result = runGate(['dist'], tempDir(), tempDir());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('FAIL dist missing or empty');
  });

  it('fails when a folder holds no file', () => {
    const cwd = tempDir();
    mkdirSync(join(cwd, 'dist/assets'), { recursive: true });
    const result = runGate(['dist'], cwd, tempDir());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('FAIL dist missing or empty');
  });

  it('fails when the configstore exists but cannot be parsed', () => {
    const cwd = dirWith({ 'dist/app.js': 'console.log(1);' });
    const result = runGate(['dist'], cwd, homeWith('{ not json'));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('FAIL configstore unreadable');
  });

  it('fails on a known token and never prints it, even when a file is named after it', () => {
    const token = randomUUID();
    const home = homeWith(JSON.stringify({ tokens: { [APP_ID]: token } }));
    const cwd = dirWith({
      'dist/app.js.map': JSON.stringify({ sources: ['app.ts'], sourcesContent: [token] }),
      [`dist/${token}.js`]: 'export {};',
    });
    const result = runGate(['dist'], cwd, home);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('FAIL dist/app.js.map known-token');
    expect(result.stderr).toContain('FAIL dist/<redacted>.js known-token');
    expect(`${result.stdout}${result.stderr}`).not.toContain(token);
  });

  it('passes a clean folder and says how many known tokens it checked', () => {
    const home = homeWith(JSON.stringify({ tokens: { [APP_ID]: randomUUID() } }));
    const cwd = dirWith({ 'dist/app.js': 'console.log(1);' });
    const result = runGate(['dist'], cwd, home);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('gate: 1 known local token(s) loaded');
    expect(result.stdout).toContain('PASS gate-debug-token: 1 files, 0 findings');
  });
});
