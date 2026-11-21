import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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
  writeFileSync(join(root, '2025.8.8.1141', 'manifest.json'), JSON.stringify({ version: '2025.8.8.1141', BaseModelSpec: baseModel }));
  expect(m.parseNanoManifests(root)).toEqual([{ version: '2025.8.8.1141', baseModel }]);
  expect(m.canonicalHash({ a: 1, b: { d: 2, c: 3 } })).toBe(m.canonicalHash({ b: { c: 3, d: 2 }, a: 1 }));
});
