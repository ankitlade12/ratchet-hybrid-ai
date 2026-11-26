// The report path checker (plan 05-01, D-14, D-16): after every regeneration of the committed replay
// reports (packages/router/reports/*.json), only $.meta.labConvention and keys that did not exist at
// the planning commit may differ from it. Every committed number stays identical. It names files and
// JSON paths only, never a value.
//
//   node scripts/check-report-paths.ts <base-ref>
//
// A report absent at the base is allowed only when it is a coverage pair's <policy>-<run>.json, the
// evaluation's digests.json or the live figure's live-figure.json; any other new file is refused.
// Exit 0 when everything holds, 1 on a refused path or file, 2 with no base ref.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COVERAGE } from '../packages/router/scripts/check-recordings.ts';

const REPORTS = fileURLToPath(new URL('../packages/router/reports/', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));
// The one text a regeneration may change in every report.
const METHOD_NOTE = '$.meta.labConvention';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function walk(before: unknown, after: unknown, path: string, refused: string[]): void {
  if (path === METHOD_NOTE) return;
  if (isObject(before) && isObject(after)) {
    // A key only `after` holds is a key this phase added, wherever it sits.
    for (const key of Object.keys(before)) {
      const at = `${path}.${key}`;
      if (key in after) walk(before[key], after[key], at, refused);
      else refused.push(at);
    }
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) {
      refused.push(path);
      return;
    }
    for (const [index, item] of before.entries())
      walk(item, after[index], `${path}[${index}]`, refused);
    return;
  }
  // A number, a string, a null, or a value of another type.
  if (before !== after) refused.push(path);
}

// The JSON paths at which `after` differs from `before` where it may not.
export function reportPathDiff(before: unknown, after: unknown): string[] {
  const refused: string[] = [];
  walk(before, after, '$', refused);
  return refused;
}

export type PathCheck = {
  refused: { file: string; path: string }[];
  unexpected: string[];
};

// Every current report against its text at the base (null for a file the base lacks).
export function checkReportPaths(input: {
  files: Readonly<Record<string, string>>;
  base: (file: string) => string | null;
  coverage: readonly { policy: string; run: string }[];
}): PathCheck {
  const allowedNew = new Set([
    ...input.coverage.map(({ policy, run }) => `${policy}-${run}.json`),
    'digests.json',
    'live-figure.json',
  ]);
  const result: PathCheck = { refused: [], unexpected: [] };
  for (const [file, current] of Object.entries(input.files).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const base = input.base(file);
    if (base === null) {
      if (!allowedNew.has(file)) result.unexpected.push(file);
      continue;
    }
    let paths: string[];
    try {
      paths = reportPathDiff(JSON.parse(base), JSON.parse(current));
    } catch {
      paths = ['$'];
    }
    for (const path of paths) result.refused.push({ file, path });
  }
  return result;
}

const REF = /^[0-9A-Za-z][0-9A-Za-z._/@^~-]*$/;

function main(args: readonly string[]): number {
  const ref = args[0];
  if (args.length !== 1 || ref === undefined || !REF.test(ref)) {
    console.error('usage: node scripts/check-report-paths.ts <base-ref>');
    return 2;
  }
  const names = readdirSync(REPORTS).filter((name) => name.endsWith('.json'));
  const files = Object.fromEntries(
    names.map((name) => [name, readFileSync(join(REPORTS, name), 'utf8')]),
  );
  const result = checkReportPaths({
    files,
    base: (file) => {
      try {
        return execFileSync('git', ['show', `${ref}:packages/router/reports/${file}`], {
          cwd: REPO,
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch {
        return null;
      }
    },
    coverage: COVERAGE,
  });
  for (const { file, path } of result.refused) console.error(`refused: ${file} ${path}`);
  for (const file of result.unexpected) console.error(`unexpected report file: ${file}`);
  const failed = result.refused.length + result.unexpected.length;
  console.log(
    failed === 0
      ? `check-report-paths: ok, ${names.length} report files differ from ${ref} only at $.meta.labConvention and added keys`
      : `check-report-paths: FAILED, ${result.refused.length} refused paths, ${result.unexpected.length} unexpected files`,
  );
  return failed === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
