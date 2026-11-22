import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { validateHostingArtifacts } from '../../scripts/gate-hosting-artifacts.ts';

const { listFiles } = createRequire(import.meta.url)('firebase-tools/lib/listFiles.js') as {
  listFiles(cwd: string, ignore: string[]): string[];
};
const config = JSON.parse(readFileSync(new URL('../../firebase.json', import.meta.url), 'utf8'));
const gate = fileURLToPath(new URL('../../scripts/gate-hosting-artifacts.ts', import.meta.url));
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'hosting-artifacts-'));
  temps.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}
function runGate(content: string | undefined, explicit = true) {
  const cwd = fixture(content === undefined ? {} : { 'firebase.json': content });
  return spawnSync(process.execPath, [gate, ...(explicit ? [join(cwd, 'firebase.json')] : [])], {
    cwd,
    env: { PATH: process.env.PATH, HOME: cwd },
    encoding: 'utf8',
  });
}

it('excludes datasets from the real Firebase upload list while retaining app files', () => {
  const dist = fixture({
    'index.html': 'app',
    'assets/app.js': 'app',
    'datasets/tickets.json': 'private',
  });
  const selected = listFiles(dist, config.hosting.ignore);
  expect(selected.includes('datasets/tickets.json')).toBe(false);
  expect(selected.sort()).toEqual(['assets/app.js', 'index.html']);
});

it('checks Node before building and runs every gate after the build', () => {
  expect(config.hosting.predeploy[0]).toBe('node scripts/check-node.mjs');
  const build = config.hosting.predeploy.indexOf('npm run build -w apps/web');
  expect(build).toBeGreaterThan(0);
  for (const command of [
    'node scripts/gate-debug-token.ts apps/web/dist',
    'node scripts/gate-hosting-artifacts.ts',
    'node scripts/check-build-graph.ts apps/web/dist',
  ]) {
    expect(config.hosting.predeploy.indexOf(command)).toBeGreaterThan(build);
  }
});

it.each([true, false])('passes the intended config (explicit path: %s)', (explicit) => {
  expect(runGate(JSON.stringify(config), explicit).status).toBe(0);
});

it.each([
  undefined,
  '{ broken',
  'null',
  '{}',
  '{"hosting":[]}',
  '{"hosting":null}',
  JSON.stringify({ hosting: { ...config.hosting, public: 'other' } }),
  JSON.stringify({ hosting: { ...config.hosting, ignore: ['**/.*'] } }),
  JSON.stringify({ hosting: { ...config.hosting, ignore: [42] } }),
])('fails closed for missing or unsupported configuration %#', (content) => {
  expect(runGate(content).status).toBe(1);
});

it('excludes recordings and nested private namespaces while retaining every app asset', () => {
  const appFiles = [
    'index.html',
    'assets/app.js',
    'assets/app.css',
    'icon.png',
    'sw.js',
    'workbox-123.js',
  ];
  const privateFiles = [
    'datasets/tickets.json',
    'nested/datasets/notes.md',
    'datasets/recordings/run.jsonl',
    'recordings/run.jsonl',
    'nested/recordings/opaque.bin',
    'recordings/notes.md',
    '.recordings/hidden.json',
    'nested/.recordings/hidden.json',
  ];
  const dist = fixture(
    Object.fromEntries([...appFiles, ...privateFiles].map((file) => [file, 'planted'])),
  );
  const outside = fixture({ 'linked.jsonl': 'planted linked recording' });
  symlinkSync(outside, join(dist, 'nested/recordings/linked'));
  mkdirSync(join(dist, 'empty/datasets'), { recursive: true });
  const selected = listFiles(dist, config.hosting.ignore);
  expect(selected.includes('recordings/run.jsonl')).toBe(false);
  expect(selected.sort()).toEqual(appFiles.sort());
  const baseline = listFiles(dist, ['**/.*']);
  for (const file of privateFiles.filter((file) => !file.includes('.recordings/'))) {
    expect(baseline).toContain(file);
  }
  expect(baseline).toContain('nested/recordings/linked/linked.jsonl');
});

it.each([
  '**/.*',
  '**/.*/**',
  'datasets/**',
  '**/datasets/**',
  'recordings/**',
  '**/recordings/**',
])('rejects removing required exclusion %s even without private build files', (pattern) => {
  const weakened = {
    hosting: {
      ...config.hosting,
      ignore: config.hosting.ignore.filter((entry: string) => entry !== pattern),
    },
  };
  expect(validateHostingArtifacts(weakened)).toBe('missing required hosting artifact exclusion');
  expect(runGate(JSON.stringify(weakened)).status).toBe(1);
});

it('accepts absent recordings and additional exclusions', () => {
  const dist = fixture({ 'index.html': 'app' });
  expect(listFiles(dist, config.hosting.ignore)).toEqual(['index.html']);
  expect(
    validateHostingArtifacts({
      hosting: { ...config.hosting, ignore: [...config.hosting.ignore, '**/*.map'] },
    }),
  ).toBeUndefined();
});

it('does not expose malformed config bytes in CLI diagnostics', () => {
  const result = runGate('{ planted-sensitive-content');
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('FAIL cannot read or parse hosting config\n');
  expect(result.stdout).toBe('');
});
