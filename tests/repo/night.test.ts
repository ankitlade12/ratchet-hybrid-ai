import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

test('night tools expose the planned stamp and monitor contracts', async () => {
  const stamps = await import('../../scripts/night/stamps.ts').catch(() => null);
  expect(stamps?.readLockHash).toBeTypeOf('function');
});

test('machine state parsers distinguish locked, power and lid states', async () => {
  const m = await import('../../scripts/night/night-watch.ts');
  expect(m.parseConsoleLocked('"IOConsoleLocked" = Yes')).toBe(true);
  expect(m.parseConsoleLocked('"IOConsoleLocked" = No')).toBe(false);
  expect(m.parseAcPower("Now drawing from 'AC Power'")).toBe(true);
  expect(m.parseAcPower("Now drawing from 'Battery Power'")).toBe(false);
  expect(m.parseClamshell('"AppleClamshellState" = No')).toBe(false);
  expect(m.parseHidIdleSeconds('"HIDIdleTime" = 123456789000')).toBe(123);
  expect(() => m.parseConsoleLocked('')).toThrow();
});

test('lock verdict requires an observed idle unlocked window', async () => {
  const { lockVerdict } = await import('../../scripts/night/night-watch.ts');
  expect(lockVerdict([{ locked: true, idleSeconds: 150 }])).toBe('fail');
  expect(lockVerdict([{ locked: false, idleSeconds: 150 }])).toBe('pass');
  expect(lockVerdict([{ locked: false, idleSeconds: 119 }])).toBe('inconclusive');
  expect(lockVerdict([])).toBe('inconclusive');
});

test('watch only reopens stale measured heartbeats with a thirty minute cooldown', async () => {
  const { heartbeatAge, shouldReopen } = await import('../../scripts/night/night-watch.ts');
  expect(heartbeatAge(700_000, { at: new Date(0).toISOString() })).toBe(700_000);
  expect(heartbeatAge(0, { at: 'bad' })).toBeNull();
  expect(shouldReopen(null, false, 2_000_000, 0)).toBe(false);
  expect(shouldReopen(700_000, false, 2_000_000, 0)).toBe(true);
  expect(shouldReopen(700_000, true, 2_000_000, 0)).toBe(false);
  expect(shouldReopen(700_000, false, 1_799_999, 0)).toBe(false);
  expect(shouldReopen(600_000, false, 2_000_000, 0)).toBe(false);
});

test('watch reopens the record page in the default-profile Chrome, not whichever instance open -a picks', async () => {
  const { reopenArgs } = await import('../../scripts/night/night-watch.ts');
  // `open -a "Google Chrome" <url>` can hand the URL to another running Chrome (a headless
  // instance with its own --user-data-dir). A new default-profile process forwards
  // `--new-window <url>` to the user's Chrome, where Nano lives, so the URL must follow --args.
  expect(reopenArgs()).toEqual([
    '-na',
    'Google Chrome',
    '--args',
    '--new-window',
    'http://localhost:5173/dev/record.html?autorun=1',
  ]);
});

test('stamps copy the lock hash and discover every Nano manifest', async () => {
  const m = await import('../../scripts/night/stamps.ts');
  const root = mkdtempSync(join(tmpdir(), 'ratchet-night-'));
  const path = join(root, 'lock.json');
  expect(m.readLockHash(path)).toBeNull();
  const hash = 'AB'.repeat(32);
  writeFileSync(path, JSON.stringify({ lockHash: hash, prompts: {} }));
  expect(m.readLockHash(path)).toBe(hash);
  writeFileSync(path, JSON.stringify({ lockHash: 'bad' }));
  expect(() => m.readLockHash(path)).toThrow();
  mkdirSync(join(root, '2025.8.8.1141'));
  const baseModel = { name: 'v3Nano', version: '2025.06.30.1229' };
  writeFileSync(
    join(root, '2025.8.8.1141', 'manifest.json'),
    JSON.stringify({ version: '2025.8.8.1141', BaseModelSpec: baseModel }),
  );
  expect(m.parseNanoManifests(root)).toEqual([{ version: '2025.8.8.1141', baseModel }]);
  expect(m.canonicalHash({ a: 1, b: { d: 2, c: 3 } })).toBe(
    m.canonicalHash({ b: { c: 3, d: 2 }, a: 1 }),
  );
});

// Plan 02-17: the night starts only after a preflight passes.
test('preflight reads git porcelain as clean, or dirty with the changed paths', async () => {
  const { parsePorcelain } = await import('../../scripts/night/start-night.ts');
  expect(parsePorcelain('')).toEqual({ clean: true, paths: [] });
  expect(parsePorcelain(' M packages/router/src/x.ts')).toEqual({
    clean: false,
    paths: ['packages/router/src/x.ts'],
  });
  // The leading space is part of the status, so the output must never be trimmed first.
  expect(parsePorcelain(' M a.ts\nM  b.ts\nR  old.ts -> new.ts\n')).toEqual({
    clean: false,
    paths: ['a.ts', 'b.ts', 'old.ts -> new.ts'],
  });
});

test('preflight passes only when every check passed, and names each failed check', async () => {
  const { preflightVerdict } = await import('../../scripts/night/start-night.ts');
  const pass = {
    tree: { clean: true, paths: [] },
    lockCheck: true,
    release: true,
    smokeReplay: true,
    portFree: true,
  };
  expect(preflightVerdict(pass)).toEqual({ ok: true, failed: [] });
  expect(preflightVerdict({ ...pass, tree: { clean: false, paths: ['x.ts'] } })).toEqual({
    ok: false,
    failed: ['clean-tree'],
  });
  expect(preflightVerdict({ ...pass, lockCheck: false }).failed).toEqual(['lock-check']);
  expect(preflightVerdict({ ...pass, release: false }).failed).toEqual(['release']);
  expect(preflightVerdict({ ...pass, smokeReplay: false }).failed).toEqual(['smoke-replay']);
  expect(preflightVerdict({ ...pass, portFree: false }).failed).toEqual(['port-5173']);
  const none = {
    tree: { clean: false, paths: ['x.ts'] },
    lockCheck: false,
    release: false,
    smokeReplay: false,
    portFree: false,
  };
  expect(preflightVerdict(none)).toEqual({
    ok: false,
    failed: ['clean-tree', 'lock-check', 'release', 'smoke-replay', 'port-5173'],
  });
});

test('the port probe sees a listener and its absence', async () => {
  const { portFree } = await import('../../scripts/night/start-night.ts');
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  expect(await portFree(port)).toBe(false);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(await portFree(port)).toBe(true);
});

test('stop-night signals a recorded PID only while its command still matches', async () => {
  const { isRecordedProcess } = await import('../../scripts/night/stop-night.ts');
  const entry = { pid: 4321, match: 'caffeinate -dimsu' };
  expect(isRecordedProcess(entry, 'caffeinate -dimsu')).toBe(true);
  // Another keep-awake on the machine is not ours, and a PID reused overnight is not either.
  expect(isRecordedProcess(entry, 'caffeinate -ims -t 43200')).toBe(false);
  expect(
    isRecordedProcess(entry, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  ).toBe(false);
  expect(isRecordedProcess(entry, '')).toBe(false);
});

test('stop-night prints one line per run from its progress file', async () => {
  const { runStatusLine } = await import('../../scripts/night/stop-night.ts');
  const progress = { done: 300, total: 300, complete: true, stopped: null };
  expect(runStatusLine('stream', progress)).toBe('stream 300/300 complete');
  expect(runStatusLine('cloud', { ...progress, done: 12, total: 330, complete: false })).toBe(
    'cloud 12/330 incomplete',
  );
  expect(
    runStatusLine('cloud', { done: 12, total: 330, complete: false, stopped: 'projected spend' }),
  ).toBe('cloud 12/330 incomplete (stopped: projected spend)');
  expect(runStatusLine('frozen', null)).toBe('frozen 0/0 incomplete (no progress file)');
});
