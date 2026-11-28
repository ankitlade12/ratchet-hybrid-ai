// `npm run eval` (plan 05-04, D-16, LAB-05): replays every pair the recordings cover (COVERAGE, the 17
// pairs) through the shared core on one MessageChannel turn, then writes each pair's report, the
// digests file the browser lab compares its replays with, and the README's evaluation section between
// its markers. It writes only files whose bytes change, each whole or not at all.
//
//   node packages/router/scripts/eval.ts [--check]
//
// It refuses to write anything when a stamp's dataset or lock hash disagrees with the release files
// or the prompts lock, or when any pair drifts from its recordings: a miss, an error.bug or a home
// pair's device key-order difference. --check replays the same way, writes nothing, and fails naming
// each file that differs from what the recordings give, with its first differing JSON path, so
// `npm run verify` holds every committed number to the recordings. It prints names, counts and JSON
// paths, never a value from a report or a ticket. It runs under plain Node 24 type stripping.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createChannelTurn, type Macrotask } from '../src/lab/macrotask.ts';
import {
  DIGESTS_FILE,
  DIGESTS_FORMAT,
  type EvalDigests,
  parseDigests,
  SEED_FILE,
  sha256HexBytes,
} from '../src/lab/pack.ts';
import {
  COVERAGE,
  driftOf,
  eventDigest,
  type MeasuredReport,
  planPair,
  type Recordings,
  RecordingsRefusal,
  type RunName,
  replayPair,
  reportFor,
} from '../src/lab/pairs.ts';
import type { PolicyName } from '../src/runtime/policies.ts';
import {
  evaluationSection,
  type LiveFigure,
  parseLiveFigure,
  reportKey,
  spliceSection,
} from './evaluation-section.ts';
import { DEFAULT_OUT, DEFAULT_RECORDINGS, openRecordings } from './replay.ts';
import { SEED_PAIR, seedSha256, seedText } from './seed.ts';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
export const README = join(REPO, 'README.md');
export const LIVE_FIGURE_FILE = 'live-figure.json';
const LOCK = join(REPO, 'packages/router/prompts.lock.json');

export type Pair = { policy: PolicyName; run: RunName };

// Why eval wrote nothing.
export class EvalRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvalRefusal';
  }
}

const sha256Text = (text: string): Promise<string> =>
  sha256HexBytes(new TextEncoder().encode(text));

// The report file's text, exactly as replay.ts writes it, so the reports made before eval existed
// stay byte-identical.
export const reportText = (report: MeasuredReport): string =>
  `${JSON.stringify(report, null, 2)}\n`;

// The prompts lock the code runs under: the recordings must have been made under the same one.
export function committedLockHash(): string | null {
  try {
    const lock = JSON.parse(readFileSync(LOCK, 'utf8')) as { lockHash?: unknown };
    return typeof lock.lockHash === 'string' ? lock.lockHash : null;
  } catch {
    return null;
  }
}

// Each stamp must exist and carry the release files' hash and the prompts lock's hash.
export function stampFailures(recordings: Recordings, lockHash: string | null): string[] {
  const failures: string[] = [];
  for (const phase of ['start', 'end'] as const) {
    let stamps: ReturnType<Recordings['stamps']>;
    try {
      stamps = recordings.stamps(phase);
    } catch {
      failures.push(`stamps-${phase}.json is not valid JSON`);
      continue;
    }
    if (stamps === null) {
      failures.push(`stamps-${phase}.json is missing`);
      continue;
    }
    if (stamps.datasetHash !== recordings.datasetHash)
      failures.push(`stamps-${phase}.json: the release files differ from its datasetHash`);
    if (lockHash === null || stamps.lockHash !== lockHash)
      failures.push(`stamps-${phase}.json: the prompts lock differs from its lockHash`);
  }
  return failures;
}

export type Replayed = {
  // Each pair's report file text, by reportKey, in coverage order.
  reports: Map<string, string>;
  pairs: EvalDigests['pairs'];
  seed: EvalDigests['seed'];
};

// Replays the pairs in order on one turn. A pair that drifts is named and refused after every pair
// has run, so one refusal lists them all; the sample inbox comes from Ratchet x stream's own replay.
export async function replayCoverage(
  recordings: Recordings,
  coverage: readonly Pair[],
  macrotask: Macrotask,
): Promise<Replayed> {
  const reports = new Map<string, string>();
  const pairs: EvalDigests['pairs'] = [];
  const drifted: string[] = [];
  let seed: EvalDigests['seed'] | null = null;
  for (const { policy, run } of coverage) {
    const plan = planPair(recordings, policy, run, { kind: 'all' });
    const result = await replayPair(plan, { macrotask });
    const report = reportFor(plan, result);
    const drift = driftOf(result, report, run);
    if (drift.length > 0) {
      drifted.push(`${policy} x ${run}: ${drift.join('; ')}`);
      continue;
    }
    const text = reportText(report);
    reports.set(reportKey(policy, run), text);
    pairs.push({
      policy,
      run,
      events: await eventDigest(result.events),
      report: await sha256Text(text),
    });
    if (policy === SEED_PAIR.policy && run === SEED_PAIR.run)
      seed = {
        name: SEED_FILE,
        sha256: await seedSha256(seedText(recordings, plan, await result.state())),
      };
  }
  if (drifted.length > 0)
    throw new EvalRefusal(`drifted from the recordings: ${drifted.join(' | ')}`);
  if (seed === null)
    throw new EvalRefusal(
      `the coverage lacks ${SEED_PAIR.policy} x ${SEED_PAIR.run}, which the sample inbox is built from`,
    );
  return { reports, pairs, seed };
}

// The digests file: the source commit stays as it was while the pairs and the seed are unchanged, so
// regenerating unchanged recordings leaves every byte as it was.
export function digestsFor(
  replayed: Replayed,
  previous: EvalDigests | null,
  sourceCommit: () => EvalDigests['sourceCommit'],
): EvalDigests {
  const unchanged =
    previous !== null &&
    JSON.stringify(previous.pairs) === JSON.stringify(replayed.pairs) &&
    previous.seed.sha256 === replayed.seed.sha256;
  return {
    format: DIGESTS_FORMAT,
    version: 1,
    sourceCommit: unchanged ? previous.sourceCommit : sourceCommit(),
    pairs: replayed.pairs,
    seed: replayed.seed,
  };
}

export const digestsText = (digests: EvalDigests): string =>
  `${JSON.stringify(digests, null, 2)}\n`;

// The repo's HEAD, and whether the working tree differs from it.
export function gitSourceCommit(): EvalDigests['sourceCommit'] {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: REPO,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  return { head: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain') !== '' };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The first JSON path at which two values differ, or null when they are equal.
export function firstDifference(before: unknown, after: unknown, path = '$'): string | null {
  if (isObject(before) && isObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!(key in before) || !(key in after)) return `${path}.${key}`;
      const found = firstDifference(before[key], after[key], `${path}.${key}`);
      if (found !== null) return found;
    }
    return null;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) return `${path}.length`;
    for (const [index, item] of before.entries()) {
      const found = firstDifference(item, after[index], `${path}[${index}]`);
      if (found !== null) return found;
    }
    return null;
  }
  return Object.is(before, after) ? null : path;
}

// How a file differs, in names and paths only.
function differenceOf(name: string, current: string, expected: string, json: boolean): string {
  if (!json) return `${name}: the evaluation section differs`;
  let path: string | null;
  try {
    path = firstDifference(JSON.parse(current), JSON.parse(expected));
  } catch {
    path = '$';
  }
  // Equal values in different bytes: the layout changed.
  return `${name} differs at ${path ?? '$ (formatting)'}`;
}

// A file reaches its place whole or not at all.
function place(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

export type EvaluateOptions = {
  // The recordings folder: both stamps and each run's progress and records.
  recordings: string;
  coverage?: readonly Pair[];
  reportsDir: string;
  readmePath: string;
  liveFigure: LiveFigure | null;
  check: boolean;
  // The prompts lock the recordings must carry; the committed lock unless a test gives another.
  lockHash?: string | null;
  sourceCommit?: () => EvalDigests['sourceCommit'];
};

export type EvaluateResult = {
  ok: boolean;
  // The files written, by name; always none with --check or a refusal.
  written: string[];
  // The files that differ from what the recordings give.
  differences: string[];
  // Why nothing was written.
  refusal: string | null;
  pairs: number;
  ms: number;
};

type Target = { name: string; path: string; text: string; json: boolean };

async function expectedFiles(options: EvaluateOptions): Promise<Target[]> {
  let recordings: Recordings;
  try {
    recordings = await openRecordings(options.recordings);
  } catch (error) {
    throw new EvalRefusal(`cannot open the recordings (${(error as Error).name})`);
  }
  const failures = stampFailures(
    recordings,
    options.lockHash === undefined ? committedLockHash() : options.lockHash,
  );
  if (failures.length > 0) throw new EvalRefusal(failures.join('; '));
  const coverage = options.coverage ?? COVERAGE;
  // An open port keeps Node alive, so the turn is closed however the replays end (Pitfall 1).
  const channel = createChannelTurn();
  let replayed: Replayed;
  try {
    replayed = await replayCoverage(recordings, coverage, channel.turn);
  } catch (error) {
    if (error instanceof EvalRefusal || error instanceof RecordingsRefusal)
      throw new EvalRefusal(error.message);
    throw error;
  } finally {
    channel.close();
  }
  const digestsPath = join(options.reportsDir, DIGESTS_FILE);
  const previous = existsSync(digestsPath) ? parseDigests(readFileSync(digestsPath, 'utf8')) : null;
  const digests = digestsFor(replayed, previous, options.sourceCommit ?? gitSourceCommit);
  // The section reads the reports as their files say, so a test that rebuilds it from the committed
  // files gets the same bytes.
  const reports = new Map(
    [...replayed.reports].map(([key, text]) => [key, JSON.parse(text) as MeasuredReport]),
  );
  let section: string;
  try {
    section = evaluationSection({
      reports,
      digests,
      stamps: { start: recordings.stamps('start'), end: recordings.stamps('end') },
      liveFigure: options.liveFigure,
    });
  } catch (error) {
    throw new EvalRefusal(
      error instanceof Error ? error.message : 'the section could not be built',
    );
  }
  if (!existsSync(options.readmePath))
    throw new EvalRefusal(`${basename(options.readmePath)} is missing`);
  let readme: string;
  try {
    readme = spliceSection(readFileSync(options.readmePath, 'utf8'), section);
  } catch (error) {
    throw new EvalRefusal(error instanceof Error ? error.message : 'the README could not be read');
  }
  return [
    ...[...replayed.reports].map(([key, text]) => ({
      name: `${key}.json`,
      path: join(options.reportsDir, `${key}.json`),
      text,
      json: true,
    })),
    { name: DIGESTS_FILE, path: digestsPath, text: digestsText(digests), json: true },
    { name: basename(options.readmePath), path: options.readmePath, text: readme, json: false },
  ];
}

export async function evaluate(options: EvaluateOptions): Promise<EvaluateResult> {
  const started = performance.now();
  const pairs = (options.coverage ?? COVERAGE).length;
  const done = (result: Omit<EvaluateResult, 'pairs' | 'ms'>): EvaluateResult => ({
    ...result,
    pairs,
    ms: performance.now() - started,
  });
  let targets: Target[];
  try {
    targets = await expectedFiles(options);
  } catch (error) {
    if (!(error instanceof EvalRefusal)) throw error;
    return done({ ok: false, written: [], differences: [], refusal: error.message });
  }
  const differences: string[] = [];
  const changed: Target[] = [];
  for (const target of targets) {
    const current = existsSync(target.path) ? readFileSync(target.path, 'utf8') : null;
    if (current === target.text) continue;
    changed.push(target);
    differences.push(
      current === null
        ? `${target.name} is missing`
        : differenceOf(target.name, current, target.text, target.json),
    );
  }
  if (options.check)
    return done({ ok: changed.length === 0, written: [], differences, refusal: null });
  mkdirSync(options.reportsDir, { recursive: true });
  for (const target of changed) place(target.path, target.text);
  return done({
    ok: true,
    written: changed.map((target) => target.name),
    differences,
    refusal: null,
  });
}

// The committed live figure, or null before it exists.
export function readLiveFigure(path: string): LiveFigure | null {
  if (!existsSync(path)) return null;
  return parseLiveFigure(readFileSync(path, 'utf8'));
}

export type Output = { log(line: string): void; error(line: string): void };

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export async function main(args: readonly string[], io: Output = console): Promise<number> {
  let check: boolean;
  try {
    check =
      parseArgs({
        args: [...args],
        options: { check: { type: 'boolean' } },
        strict: true,
        allowPositionals: false,
      }).values.check === true;
  } catch {
    io.error('usage: node packages/router/scripts/eval.ts [--check]');
    return 2;
  }
  const label = check ? 'eval --check' : 'eval';
  let liveFigure: LiveFigure | null;
  try {
    liveFigure = readLiveFigure(join(DEFAULT_OUT, LIVE_FIGURE_FILE));
  } catch (error) {
    io.error(`${label}: REFUSED, nothing written: ${(error as Error).message}`);
    return 1;
  }
  const result = await evaluate({
    recordings: DEFAULT_RECORDINGS,
    reportsDir: DEFAULT_OUT,
    readmePath: README,
    liveFigure,
    check,
  });
  if (result.refusal !== null) {
    io.error(`${label}: REFUSED, nothing written: ${result.refusal}`);
    return 1;
  }
  const replayed = `replayed ${result.pairs} pairs in ${seconds(result.ms)}`;
  if (check) {
    for (const line of result.differences) io.error(`${label}: ${line}`);
    io.log(
      result.ok
        ? `${label}: ok, ${replayed}; the reports, ${DIGESTS_FILE} and the README section match the recordings`
        : `${label}: FAILED, ${replayed}; ${result.differences.length} files differ from what the recordings give (run npm run eval)`,
    );
    return result.ok ? 0 : 1;
  }
  io.log(
    result.written.length === 0
      ? `${label}: ${replayed}; nothing changed`
      : `${label}: ${replayed}; wrote ${result.written.join(', ')}`,
  );
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
