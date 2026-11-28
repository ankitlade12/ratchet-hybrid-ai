// The live time-to-category figure (plan 05-04, D-18): the one measurement made on the deployed app, in
// Chrome with real Gemini Nano, written with the versions this computer's disk shows and the time they
// were read. It never drives Chrome. It reads, read-only and as the recording night's stamps did, the
// macOS version and hardware (collectStamps), Chrome's version from its Info.plist, the on-device
// model's manifests, and the modification times of those files.
//
//   node scripts/live-figure.ts [--out <path>]
//
// The versions belong to the measurement only when Chrome's and the model's files are older than it.
// Otherwise the README says the versions at the time of measurement are unknown, and a person may
// measure again. Run from anywhere: it works from the repo root. It prints versions and dates only.
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  type LiveFigure,
  parseLiveFigure,
  versionsKnownAt,
} from '../packages/router/scripts/evaluation-section.ts';
import { collectStamps } from './night/stamps.ts';

export { versionsKnownAt };

const REPO = fileURLToPath(new URL('..', import.meta.url));
export const CHROME_PLIST = '/Applications/Google Chrome.app/Contents/Info.plist';
export const NANO_ROOT = join(
  homedir(),
  'Library/Application Support/Google/Chrome/OptGuideOnDeviceModel',
);
export const DEFAULT_OUT = join(REPO, 'packages/router/reports/live-figure.json');

// What Settings → On-device AI showed on the deployed app, in Chrome with real Gemini Nano: "Time to
// category: 3.4 s median over the last 14 on-device answers", on Nov 23, 2026 at about 12:25 CST.
export const MEASUREMENT = {
  measure: 'Time to category',
  route: 'on the device',
  medianMs: 3400,
  n: 14,
  measuredAt: '2026-11-23T18:25:00.000Z',
  where: 'the deployed app, in Chrome with real Gemini Nano',
} as const;

// What the figure doesn't show by itself: which answers it covers, and that the model was warm.
export function caveatsFor(n: number): string[] {
  return [
    `The ${n} answers mix Nano’s practice samples on tickets the cloud answered, Local only answers and page handoffs.`,
    'The model was already loaded: the warm-up before them followed a page reopen, not a fresh Chrome start.',
  ];
}

export type DiskStamps = {
  chrome: string;
  chromeFileTime: string;
  nano: string;
  nanoBase: string;
  // The newest manifest's time, '' when no on-device model is on disk.
  nanoFileTime: string;
  macos: string;
  model: string;
};

// The figure file for the measurement and what the disk said when it was read.
export function liveFigureOf(stamps: DiskStamps, readAt: string): LiveFigure {
  return {
    ...MEASUREMENT,
    caveats: caveatsFor(MEASUREMENT.n),
    stampsReadAt: readAt,
    stamps,
    versionsKnown: versionsKnownAt(
      MEASUREMENT.measuredAt,
      stamps.chromeFileTime,
      stamps.nanoFileTime,
    ),
  };
}

const fileTime = (path: string): string => statSync(path).mtime.toISOString();

// The newest manifest.json among the on-device model's folders.
function newestManifestTime(root: string): string {
  if (!existsSync(root)) return '';
  const times = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name, 'manifest.json'))
    .filter((path) => existsSync(path))
    .map(fileTime)
    .sort();
  return times.at(-1) ?? '';
}

type Stamps = ReturnType<typeof collectStamps>;

function modelLabels(nano: Stamps['nano']): { nano: string; nanoBase: string } {
  const bases = nano.flatMap((entry) => {
    const base = entry.baseModel as { name?: unknown; version?: unknown } | null;
    return typeof base?.name === 'string' && typeof base.version === 'string'
      ? [`${base.name} ${base.version}`]
      : [];
  });
  return {
    nano: nano.map((entry) => entry.version).join(', '),
    nanoBase: bases.join(', '),
  };
}

// Reads this computer's stamps and the files' times. collectStamps reads the datasets and the lock
// by paths from the repo root, so it runs there.
export function readDiskStamps(): { stamps: DiskStamps; readAt: string } {
  const previous = process.cwd();
  let read: Stamps;
  try {
    process.chdir(REPO);
    read = collectStamps();
  } finally {
    process.chdir(previous);
  }
  return {
    readAt: read.at,
    stamps: {
      chrome: `${read.brand} ${read.chrome}`,
      chromeFileTime: fileTime(CHROME_PLIST),
      ...modelLabels(read.nano),
      nanoFileTime: newestManifestTime(NANO_ROOT),
      macos: read.macos,
      model: String(read.hardware['hw.model'] ?? ''),
    },
  };
}

async function main(args: readonly string[]): Promise<number> {
  let out: string;
  try {
    const { values } = parseArgs({
      args: [...args],
      options: { out: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    out = resolve(values.out ?? DEFAULT_OUT);
  } catch {
    console.error('usage: node scripts/live-figure.ts [--out <path>]');
    return 2;
  }
  let figure: LiveFigure;
  try {
    const { stamps, readAt } = readDiskStamps();
    // The file's own reader checks it, so nothing is written that eval would refuse.
    figure = parseLiveFigure(JSON.stringify(liveFigureOf(stamps, readAt)));
  } catch (error) {
    console.error(
      `live-figure: FAILED, nothing written (${error instanceof Error ? error.name : 'unknown'})`,
    );
    return 1;
  }
  mkdirSync(dirname(out), { recursive: true });
  const temporary = `${out}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(figure, null, 2)}\n`);
  renameSync(temporary, out);
  const { stamps } = figure;
  console.log(
    `live-figure: wrote ${out}; read ${stamps.chrome} (file ${stamps.chromeFileTime}), Gemini Nano ${stamps.nano || 'none'} (file ${stamps.nanoFileTime || 'none'}); versions at the measurement ${figure.versionsKnown ? 'known' : 'unknown'}`,
  );
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
