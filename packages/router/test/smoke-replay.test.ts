import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { progressSeed, smokeReplay } from '../scripts/replay.ts';

test('progress seed is recorded, never defaulted or coerced', () => {
  expect(progressSeed({ seed: 0 }, 'smoke')).toBe(0);
  expect(progressSeed({ seed: 20261116 }, 'smoke')).toBe(20261116);
  for (const value of [null, {}, { seed: '1' }, { seed: 1.5 }, { seed: NaN }, { seed: Infinity }])
    expect(() => progressSeed(value, 'smoke')).toThrow(
      'progress smoke: seed missing or not an integer',
    );
});

test('smoke refuses incomplete, stopped and seedless progress before replay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-smoke-'));
  mkdirSync(join(root, 'smoke'));
  for (const progress of [
    { complete: false, stopped: null, seed: 1 },
    { complete: true, stopped: 'spend cap', seed: 1 },
    { complete: true, stopped: null },
  ]) {
    writeFileSync(join(root, 'smoke', 'progress.json'), JSON.stringify(progress));
    await expect(smokeReplay(root)).rejects.toThrow(/^progress smoke:/);
  }
});

test('smoke refuses cloud recordings from a different version before reading records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-smoke-'));
  const progress = {
    complete: true,
    stopped: null,
    seed: 1,
    ticketIds: ['R001', 'R002', 'R003'],
    versionKeys: { triage: 'v1', urgency: 'u1', draft: 'd1' },
  };
  for (const run of ['smoke', 'smoke-cloud']) {
    mkdirSync(join(root, run));
    writeFileSync(
      join(root, run, 'progress.json'),
      JSON.stringify({ ...progress, versionKeys: { ...progress.versionKeys, triage: run } }),
    );
  }
  await expect(smokeReplay(root)).rejects.toThrow(
    'smoke-cloud: ticket order, versions or seed differ',
  );
});
