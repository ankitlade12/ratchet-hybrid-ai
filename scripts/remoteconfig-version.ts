// The live Remote Config template's version number, printed alone (plan 04-06, D-33, T-04-21):
//   node scripts/remoteconfig-version.ts
// It runs this repository's pinned firebase binary for `remoteconfig:versions:list --limit 1 --json`
// with every stream captured, and prints "version <n>" and nothing else. The CLI's table and JSON
// name the publishing user's email, so nothing it prints reaches this script's output, and a
// failure prints one fixed sentence, never the CLI's own words. Never run the CLI's list unfiltered.
// `--firebase <path>` names another executable, for the test that proves the output holds no email.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PROJECT_ID } from '../apps/web/src/platform/firebase-config.ts';

const PINNED = fileURLToPath(new URL('../node_modules/.bin/firebase', import.meta.url));
const TIMEOUT_MS = 90_000;
const FAILED = 'could not read the Remote Config version number';

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

// The newest version's number, from the CLI's `--json` output ({ status, result: { versions } }) or
// the API's own { versions } body: Remote Config lists the newest first, and writes the number as
// a string of digits. Anything else throws, so a payload that doesn't look like a version list
// never prints as one.
export function versionFrom(json: unknown): number {
  const body = field(json, 'result') ?? json;
  const versions = field(body, 'versions');
  const raw = Array.isArray(versions) ? field(versions[0], 'versionNumber') : undefined;
  const text = typeof raw === 'number' ? String(raw) : raw;
  if (typeof text !== 'string' || !/^[1-9]\d{0,9}$/.test(text)) throw new Error(FAILED);
  return Number(text);
}

// The one line the script prints.
export function versionLine(json: unknown): string {
  return `version ${versionFrom(json)}`;
}

function listArgs(): string[] {
  return [
    'remoteconfig:versions:list',
    '--limit',
    '1',
    '--json',
    '--non-interactive',
    '--project',
    PROJECT_ID,
  ];
}

function main(argv: string[]): number {
  const at = argv.indexOf('--firebase');
  const binary = at >= 0 ? argv[at + 1] : PINNED;
  if (binary === undefined) {
    console.error('usage: node scripts/remoteconfig-version.ts [--firebase <executable>]');
    return 1;
  }
  const run = spawnSync(binary, listArgs(), {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  try {
    if (run.status !== 0) throw new Error(FAILED);
    console.log(versionLine(JSON.parse(run.stdout)));
    return 0;
  } catch {
    console.error(FAILED);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
