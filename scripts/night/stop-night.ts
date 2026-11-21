// Stops the night (plan 02-17; plan 02-19 runs it on Tuesday morning). It sends SIGTERM to every
// process start-night.ts recorded in .recordings/night/pids.json whose command still matches,
// writes the end stamps, and prints one `<run> <done>/<total> complete|incomplete` line per run.
//
//   node scripts/night/stop-night.ts
//
// Run it from the repository root, as every night script expects.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { RUN_ORDER } from '../../apps/web/src/dev/run-plan.ts';
import { runMain } from '../lib/cloud.ts';

export const PIDS_FILE = '.recordings/night/pids.json';

// `match` is part of the command line the process had when it was recorded. A PID whose command
// no longer contains it has exited, and the number may since belong to another process.
export type RecordedProcess = { pid: number; match: string };
// `group` marks a detached child that leads its own process group, which is signalled whole.
export type NightProcess = RecordedProcess & { group: boolean; startedAt: string };
export type NightName = 'caffeinate' | 'server' | 'vite' | 'nightWatch';
export type NightPids = Partial<Record<NightName, NightProcess>>;
export type RunProgress = {
  done: number;
  total: number;
  complete: boolean;
  stopped: string | null;
};

// The monitor first, so it cannot re-open the page; caffeinate last, so the Mac stays awake until
// everything else has stopped. vite is in the server's group and listed for when npm died first.
const STOP_ORDER: readonly NightName[] = ['nightWatch', 'server', 'vite', 'caffeinate'];
const EXIT_WAIT_MS = 10_000;

export function isRecordedProcess(entry: RecordedProcess, command: string): boolean {
  return command !== '' && command.includes(entry.match);
}

// The full command line of a live PID, or '' once it has exited (ps then exits 1).
export function processCommand(pid: number): string {
  try {
    return execFileSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

export function readPids(): NightPids {
  return existsSync(PIDS_FILE) ? (JSON.parse(readFileSync(PIDS_FILE, 'utf8')) as NightPids) : {};
}

export function isRunning(entry: RecordedProcess | undefined): boolean {
  return entry !== undefined && isRecordedProcess(entry, processCommand(entry.pid));
}

export function runStatusLine(run: string, progress: RunProgress | null): string {
  if (progress === null) return `${run} 0/0 incomplete (no progress file)`;
  const state = progress.complete ? 'complete' : 'incomplete';
  const stopped = progress.stopped === null ? '' : ` (stopped: ${progress.stopped})`;
  return `${run} ${progress.done}/${progress.total} ${state}${stopped}`;
}

function runLine(run: string): string {
  const path = `.recordings/${run}/progress.json`;
  if (!existsSync(path)) return runStatusLine(run, null);
  try {
    return runStatusLine(run, JSON.parse(readFileSync(path, 'utf8')) as RunProgress);
  } catch {
    return `${run} 0/0 incomplete (unreadable progress file)`;
  }
}

async function main(args: string[]): Promise<number> {
  if (args.length !== 0) {
    console.error('usage: node scripts/night/stop-night.ts');
    return 2;
  }
  const pids = readPids();
  const signalled: [NightName, RecordedProcess][] = [];
  for (const name of STOP_ORDER) {
    const entry = pids[name];
    if (entry === undefined) continue;
    if (!isRunning(entry)) {
      console.log(`stop: ${name} ${entry.pid} not running`);
      continue;
    }
    try {
      process.kill(entry.group ? -entry.pid : entry.pid, 'SIGTERM');
      signalled.push([name, entry]);
      console.log(`stop: ${name} ${entry.pid} SIGTERM`);
    } catch {
      console.log(`stop: ${name} ${entry.pid} not running`);
    }
  }
  const until = Date.now() + EXIT_WAIT_MS;
  while (signalled.some(([, entry]) => isRunning(entry)) && Date.now() < until) await sleep(500);
  for (const [name, entry] of signalled)
    if (isRunning(entry)) console.log(`stop: ${name} ${entry.pid} still running after 10 s`);
  const stamps = spawnSync(process.execPath, ['scripts/night/stamps.ts', '--phase', 'end'], {
    stdio: 'inherit',
  });
  for (const run of RUN_ORDER) console.log(runLine(run));
  return stamps.status === 0 ? 0 : 1;
}

if (import.meta.main) runMain('stop-night', main);
