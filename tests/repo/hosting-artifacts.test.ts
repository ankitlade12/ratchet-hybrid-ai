import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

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

it('checks Node before building and runs both gates after the build', () => {
  expect(config.hosting.predeploy[0]).toBe('node scripts/check-node.mjs');
  const build = config.hosting.predeploy.indexOf('npm run build -w apps/web');
  expect(build).toBeGreaterThan(0);
  for (const command of [
    'node scripts/gate-debug-token.ts apps/web/dist',
    'node scripts/gate-hosting-artifacts.ts',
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
