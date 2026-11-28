// The README's evaluation section and its evidence (plan 05-04, D-16, LAB-05, T-05-14), checked from
// committed files alone, with no replay: the section rebuilds byte for byte from the committed
// reports, digests.json, the live figure and the night's stamps; digests.json lists exactly the 17
// coverage pairs, and each report file's SHA-256 is its entry's; and Ratchet's sample inbox, which
// holds 300 ticket texts, is never committed: no tracked file has its hash. `npm run eval -- --check`
// holds the same files to the recordings by replaying them.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EVALUATION_END,
  EVALUATION_START,
  evaluationSection,
  parseLiveFigure,
  reportKey,
  sectionOf,
} from '../../packages/router/scripts/evaluation-section.ts';
import { parseDigests } from '../../packages/router/src/lab/pack.ts';
import { COVERAGE, type MeasuredReport, parseStamps } from '../../packages/router/src/lab/pairs.ts';
import { versionsKnownAt } from '../../scripts/live-figure.ts';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const REPORTS = 'packages/router/reports/';
const STAMPS = 'apps/web/public/datasets/recordings/';
const read = (path: string): string => readFileSync(`${REPO}${path}`, 'utf8');
const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

const digests = parseDigests(read(`${REPORTS}digests.json`));
const readme = read('README.md');

describe('the README’s evaluation section', () => {
  it('holds each marker exactly once, the start before the end', () => {
    expect(readme.split(EVALUATION_START)).toHaveLength(2);
    expect(readme.split(EVALUATION_END)).toHaveLength(2);
    expect(readme.indexOf(EVALUATION_START)).toBeLessThan(readme.indexOf(EVALUATION_END));
  });

  it('is what the committed reports, digests, live figure and stamps give, byte for byte', () => {
    if (digests === null) throw new Error('digests.json is not a digests file');
    const reports = new Map(
      COVERAGE.map(({ policy, run }) => [
        reportKey(policy, run),
        JSON.parse(read(`${REPORTS}${reportKey(policy, run)}.json`)) as MeasuredReport,
      ]),
    );
    const figure = `${REPORTS}live-figure.json`;
    const section = evaluationSection({
      reports,
      digests,
      stamps: {
        start: parseStamps(read(`${STAMPS}stamps-start.json`)),
        end: parseStamps(read(`${STAMPS}stamps-end.json`)),
      },
      liveFigure: existsSync(`${REPO}${figure}`) ? parseLiveFigure(read(figure)) : null,
    });
    // The section, as eval writes it; a difference means a hand edit, or a report changed without
    // `npm run eval`.
    expect(sectionOf(readme)).toBe(section);
  });
});

describe('digests.json', () => {
  it('is a digests file from a commit with nothing left uncommitted', () => {
    expect(digests).not.toBeNull();
    expect(digests?.sourceCommit.head).toMatch(/^[0-9a-f]{40}$/);
    expect(digests?.sourceCommit.dirty).toBe(false);
  });

  it('lists exactly the 17 coverage pairs, in coverage order', () => {
    expect(digests?.pairs.map(({ policy, run }) => ({ policy, run }))).toEqual(
      COVERAGE.map(({ policy, run }) => ({ policy, run })),
    );
  });

  it.each(COVERAGE.map(({ policy, run }) => [reportKey(policy, run)]))(
    'pins %s.json by its SHA-256',
    (key) => {
      const entry = digests?.pairs.find((pair) => reportKey(pair.policy, pair.run) === key);
      expect(entry?.report).toBe(sha256(readFileSync(`${REPO}${REPORTS}${key}.json`)));
    },
  );
});

describe('Ratchet’s sample inbox', () => {
  const tracked = (): string[] => {
    const { status, stdout } = spawnSync('git', ['ls-files', '-z'], {
      cwd: REPO,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(status).toBe(0);
    return stdout.split('\0').filter((path) => path !== '');
  };

  it('is never committed: no tracked file has its SHA-256, and nothing under the pack folder is tracked', () => {
    const seed = digests?.seed.sha256;
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
    const paths = tracked();
    expect(paths.filter((path) => path.startsWith('apps/web/lab-pack/'))).toEqual([]);
    const matching = paths.filter(
      (path) => existsSync(`${REPO}${path}`) && sha256(readFileSync(`${REPO}${path}`)) === seed,
    );
    expect(matching).toEqual([]);
  });
});

describe('the live figure', () => {
  const FIGURE = `${REPORTS}live-figure.json`;

  it('is committed, with the time its versions were read from disk', () => {
    expect(existsSync(`${REPO}${FIGURE}`)).toBe(true);
    const figure = parseLiveFigure(read(FIGURE));
    expect(figure).toMatchObject({ medianMs: 3400, n: 14, measuredAt: '2026-11-23T18:25:00.000Z' });
    expect(Date.parse(figure.stampsReadAt)).toBeGreaterThan(Date.parse(figure.measuredAt));
  });

  it('knows the versions only when Chrome’s and the model’s files both predate the measurement', () => {
    const at = '2026-11-23T18:25:00.000Z';
    const before = '2026-11-11T05:25:00.000Z';
    const after = '2026-11-24T00:00:20.000Z';
    expect(versionsKnownAt(at, before, before)).toBe(true);
    expect(versionsKnownAt(at, after, before)).toBe(false);
    expect(versionsKnownAt(at, before, after)).toBe(false);
    // No on-device model on disk: nothing says which one answered.
    expect(versionsKnownAt(at, before, '')).toBe(false);
  });
});

describe('the committed evaluation files', () => {
  // A plan, decision, requirement or review ID ("05-04", "D-18", "LAB-05", "WR-16"), which belong to
  // the private planning notes, never to the public repo.
  const PLANNING_ID =
    /(?<![\w-])(?:0\d-\d{2}|D-\d{2}|(?:LAB|BANK|EXT|TRUST|SHIP|WORK|ROUTE|DF|AF|WR|IN|UAT)-\d{2})(?![\w-])/;

  it.each([
    ['the README section', () => sectionOf(readme)],
    ['live-figure.json', () => read(`${REPORTS}live-figure.json`)],
    ['digests.json', () => read(`${REPORTS}digests.json`)],
  ])('%s names no planning ID', (_name, text) => {
    expect(text().match(PLANNING_ID)?.[0] ?? null).toBeNull();
  });
});
