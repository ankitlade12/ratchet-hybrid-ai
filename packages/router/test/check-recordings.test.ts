// The recordings coverage check (plan 02-18, D-42, LAB-02): every policy replays on each run it
// needs, against the record set plan 02-16 proved, with zero misses and zero error.bug, and the
// night's stamps exist. Each case mutates a copy of the rig's complete synthetic directory.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { COVERAGE, checkCoverage } from '../scripts/check-recordings.ts';
import { POLICY_NAMES } from '../src/index.ts';
import { writeRigRecordings } from './recordings-rig.ts';

const PAIRS = [
  'always-cloud x stream',
  'bank-no-gates x stream',
  'vote-only x stream',
  'ratchet-no-shadow x stream',
  'ratchet x stream',
  'ratchet x shuffled',
  'ratchet x stream-repeat',
  'firebase-default x zeroshot',
  'cascade-no-learning x zeroshot',
  'inattentive x inattentive',
  'ratchet x frozen',
  'ratchet-no-shadow x frozen',
  'bank-no-gates x frozen',
  'vote-only x frozen',
  'firebase-default x frozen',
  'cascade-no-learning x frozen',
  'always-cloud x frozen',
];

let base = '';
beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'ratchet-coverage-'));
  await writeRigRecordings(base);
}, 60_000);

function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-coverage-copy-'));
  cpSync(base, dir, { recursive: true });
  return dir;
}

function edit(path: string, change: (value: Record<string, unknown>) => void): void {
  const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  change(value);
  writeFileSync(path, JSON.stringify(value));
}

async function check(recordings: string, partial = false) {
  const lines: string[] = [];
  const io = { log: (line: string) => lines.push(line), error: (line: string) => lines.push(line) };
  const code = await checkCoverage({ recordings, partial }, io);
  return { code, lines };
}

// A pair's line: its verdict, the pair, then a space or a colon, so `ratchet x stream` never
// matches `ratchet x stream-repeat`.
const lineOf = (lines: string[], verdict: string, pair: string) =>
  lines.find(
    (line) => line.startsWith(`${verdict} ${pair} `) || line.startsWith(`${verdict} ${pair}:`),
  );
const pairLines = (lines: string[], verdict: string) =>
  lines.filter((line) => line.startsWith(`${verdict} `) && line.includes(' x '));

describe('COVERAGE', () => {
  it('maps all 8 policies to the runs each needs: 17 pairs', () => {
    expect(COVERAGE.map(({ policy, run }) => `${policy} x ${run}`).sort()).toEqual(
      [...PAIRS].sort(),
    );
    expect(new Set(COVERAGE.map(({ policy }) => policy))).toEqual(new Set(POLICY_NAMES));
  });
});

describe('checkCoverage', () => {
  it('passes every pair of a complete directory with zero misses and prints counts and stamps', async () => {
    const { code, lines } = await check(base);
    expect(pairLines(lines, 'FAIL')).toEqual([]);
    for (const pair of PAIRS) expect(lineOf(lines, 'PASS', pair), pair).toBeDefined();
    expect(pairLines(lines, 'PASS')).toHaveLength(17);
    expect(lines).toContain('coverage: 8/8 policies, 0 misses');
    expect(lines).toContain(
      'records: stream 8, cloud 17, frozen 8, zeroshot 8, shuffled 8, stream-repeat 8, inattentive 8',
    );
    expect(lines).toContain('stamps: start present, end present');
    expect(code).toBe(0);
  }, 60_000);

  it('fails both zero-shot policies on frozen without the zeroshot records, while ratchet passes', async () => {
    const dir = copy();
    writeFileSync(join(dir, 'zeroshot', 'records.jsonl'), '');
    const { code, lines } = await check(dir);
    expect(code).toBe(1);
    for (const policy of ['firebase-default', 'cascade-no-learning'])
      expect(lineOf(lines, 'FAIL', `${policy} x frozen`)).toMatch(/: \d+ miss/);
    expect(lineOf(lines, 'PASS', 'ratchet x frozen')).toBeDefined();
    // With the whole run gone, the zero-shot frozen pairs still fail; ratchet's still pass.
    rmSync(join(dir, 'zeroshot'), { recursive: true });
    const gone = await check(dir);
    expect(gone.code).toBe(1);
    for (const policy of ['firebase-default', 'cascade-no-learning'])
      expect(lineOf(gone.lines, 'FAIL', `${policy} x frozen`)).toBeDefined();
    expect(lineOf(gone.lines, 'PASS', 'ratchet x frozen')).toBeDefined();
  }, 60_000);

  it('fails exactly the pairs that need a removed record, naming its key', async () => {
    const dir = copy();
    const path = join(dir, 'stream', 'records.jsonl');
    const records = readFileSync(path, 'utf8').trimEnd().split('\n');
    const key = (JSON.parse(records[2] ?? '{}') as { key: string }).key;
    writeFileSync(path, `${records.filter((_, index) => index !== 2).join('\n')}\n`);
    const { code, lines } = await check(dir);
    expect(code).toBe(1);
    const affected = [
      'ratchet x stream',
      'bank-no-gates x stream',
      'ratchet-no-shadow x stream',
      'ratchet x frozen',
      'ratchet-no-shadow x frozen',
      'bank-no-gates x frozen',
    ];
    for (const pair of affected) {
      const line = lineOf(lines, 'FAIL', pair);
      expect(line, pair).toMatch(new RegExp(`^FAIL ${pair}: 1 miss`));
      expect(line).toContain(key);
    }
    expect(pairLines(lines, 'PASS')).toHaveLength(PAIRS.length - affected.length);
    expect(lines).toContain('coverage: 5/8 policies, 6 misses');
  }, 60_000);

  it('fails a pair whose progress is missing, incomplete, stopped or without an integer seed', async () => {
    const cases: [string, (dir: string) => void][] = [
      ['progress stream: missing', (dir) => rmSync(join(dir, 'stream', 'progress.json'))],
      [
        'progress stream: incomplete (5/8 done)',
        (dir) =>
          edit(join(dir, 'stream', 'progress.json'), (progress) => {
            progress.complete = false;
            progress.done = 5;
          }),
      ],
      [
        'progress stream: stopped (no progress after 3 starts at 5/8)',
        (dir) =>
          edit(join(dir, 'stream', 'progress.json'), (progress) => {
            progress.complete = false;
            progress.done = 5;
            progress.stopped = 'no progress after 3 starts at 5/8';
          }),
      ],
      [
        'progress stream: seed missing or not an integer',
        (dir) =>
          edit(join(dir, 'stream', 'progress.json'), (progress) => {
            progress.seed = '20261116';
          }),
      ],
    ];
    for (const [reason, change] of cases) {
      const dir = copy();
      change(dir);
      const { code, lines } = await check(dir);
      expect(code, reason).toBe(1);
      expect(lineOf(lines, 'FAIL', 'ratchet x stream')).toBe(`FAIL ratchet x stream: ${reason}`);
    }
  }, 60_000);

  it('with --partial, replays what each run has done and leaves runs not yet recorded pending', async () => {
    const dir = copy();
    edit(join(dir, 'stream', 'progress.json'), (progress) => {
      progress.complete = false;
      progress.done = 5;
    });
    rmSync(join(dir, 'inattentive'), { recursive: true });
    rmSync(join(dir, 'stamps-end.json'));
    const { code, lines } = await check(dir, true);
    expect(pairLines(lines, 'FAIL')).toEqual([]);
    expect(lineOf(lines, 'PASS', 'ratchet x stream')).toContain('(5 tickets');
    expect(lineOf(lines, 'PENDING', 'inattentive x inattentive')).toBeDefined();
    // The frozen stream phase rebuilds the whole bank, so it waits for the stream run.
    expect(lineOf(lines, 'PENDING', 'ratchet x frozen')).toBeDefined();
    expect(lineOf(lines, 'PASS', 'firebase-default x frozen')).toBeDefined();
    expect(lines).toContain('stamps: check skipped with --partial');
    expect(
      lines.some((line) => /^coverage: \d\/8 policies, 0 misses, \d+ pairs pending$/.test(line)),
    ).toBe(true);
    expect(code).toBe(0);
    // A stopped run fails even with --partial, and the same directory fails without it.
    expect((await check(dir)).code).toBe(1);
    edit(join(dir, 'stream', 'progress.json'), (progress) => {
      progress.stopped = 'error TypeError: failed';
    });
    const stopped = await check(dir, true);
    expect(stopped.code).toBe(1);
    expect(lineOf(stopped.lines, 'FAIL', 'ratchet x stream')).toContain('stopped');
  }, 60_000);

  it('fails the stamps check without stamps-end.json or a stamp lacking nano, chrome or lockHash', async () => {
    const missing = copy();
    rmSync(join(missing, 'stamps-end.json'));
    const absent = await check(missing);
    expect(absent.code).toBe(1);
    expect(absent.lines).toContain('FAIL stamps-end.json: missing');
    expect(absent.lines).toContain('stamps: start present, end absent');
    for (const field of ['nano', 'chrome', 'lockHash']) {
      const dir = copy();
      edit(join(dir, 'stamps-start.json'), (stamps) => {
        delete stamps[field];
      });
      const result = await check(dir);
      expect(result.code, field).toBe(1);
      expect(result.lines).toContain(`FAIL stamps-start.json: lacks ${field}`);
    }
    // The pairs themselves still pass: only the stamps fail.
    expect(pairLines(absent.lines, 'PASS')).toHaveLength(PAIRS.length);
  }, 60_000);
});
