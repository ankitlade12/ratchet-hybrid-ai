// The night of the recordings (plan 02-17, D-42, D-44). One command proves the night is safe to
// start, one runs the 3-minute lock test, and one starts the night.
//
//   node scripts/night/start-night.ts --preflight
//   node scripts/night/start-night.ts --lock-test
//   node scripts/night/start-night.ts --start
//
// Children run from argument arrays, never a shell string (T-02-41). The night's processes are
// detached into their own process groups and recorded in .recordings/night/pids.json, where
// stop-night.ts finds them. Run it from the repository root, as every night script expects.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { runMain } from '../lib/cloud.ts';
import { reopenArgs } from './night-watch.ts';
import { isRunning, type NightName, type NightPids, PIDS_FILE, readPids } from './stop-night.ts';

export type Porcelain = { clean: boolean; paths: string[] };
export type PreflightResults = {
  tree: Porcelain;
  lockCheck: boolean;
  release: boolean;
  smokeReplay: boolean;
  portFree: boolean;
};

const PORT = 5173;
const RECORD_PAGE = `http://localhost:${PORT}/dev/record.html`;
const HEARTBEAT = '.recordings/night/heartbeat.json';
const RECORDER_BUSY = '.recordings/night/recorder-busy.json';
const SERVER_WAIT_MS = 90_000;
const HEARTBEAT_WAIT_MS = 180_000;
// What each process's command line contains (ps -o command=), so stop-night signals only these.
const MATCH: Record<NightName, string> = {
  caffeinate: 'caffeinate -dimsu',
  server: 'run dev',
  vite: `vite --strictPort --port ${PORT}`,
  nightWatch: 'scripts/night/night-watch.ts',
};

// `git status --porcelain` lines are `XY <path>`. X may be a space, so the text is never trimmed.
export function parsePorcelain(text: string): Porcelain {
  const paths = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.slice(3));
  return { clean: paths.length === 0, paths };
}

const CHECKS: readonly [string, (results: PreflightResults) => boolean][] = [
  ['clean-tree', (results) => results.tree.clean],
  ['lock-check', (results) => results.lockCheck],
  ['release', (results) => results.release],
  ['smoke-replay', (results) => results.smokeReplay],
  [`port-${PORT}`, (results) => results.portFree],
];

export function preflightVerdict(results: PreflightResults): { ok: boolean; failed: string[] } {
  const failed = CHECKS.filter(([, passed]) => !passed(results)).map(([name]) => name);
  return { ok: failed.length === 0, failed };
}

// Whether anything accepts a connection on the port, over IPv4 or IPv6 loopback. A port that
// neither accepts nor refuses within 2 s is not proven free.
function accepts(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const settle = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(2000, () => settle(true));
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
  });
}

export async function portFree(port: number): Promise<boolean> {
  const [v4, v6] = await Promise.all([accepts('127.0.0.1', port), accepts('::1', port)]);
  return !v4 && !v6;
}

function node(args: string[]): { ok: boolean; output: string } {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

async function preflight(): Promise<boolean> {
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
    encoding: 'utf8',
  });
  const tree = parsePorcelain(status);
  const lock = node(['packages/router/scripts/freeze.ts', '--check']);
  const release = node(['scripts/dataset/validate.ts', 'apps/web/public/datasets', '--release']);
  const smoke = node([
    'packages/router/scripts/replay.ts',
    '--smoke-replay',
    '--recordings',
    '.recordings',
  ]);
  const free = await portFree(PORT);
  const verdict = preflightVerdict({
    tree,
    lockCheck: lock.ok,
    release: release.ok,
    smokeReplay: smoke.ok,
    portFree: free,
  });
  const details: Record<string, string> = {
    'clean-tree': tree.paths.join('\n'),
    'lock-check': lock.output,
    release: release.output,
    'smoke-replay': smoke.output,
    [`port-${PORT}`]: `something accepts connections on localhost:${PORT}`,
  };
  for (const name of verdict.failed) {
    console.log(`preflight: FAIL ${name}`);
    for (const line of (details[name] ?? '').split('\n').filter(Boolean)) console.log(`  ${line}`);
  }
  if (verdict.ok) console.log('preflight: ok');
  return verdict.ok;
}

function writePids(pids: NightPids): void {
  mkdirSync('.recordings/night', { recursive: true });
  writeFileSync(PIDS_FILE, `${JSON.stringify(pids, null, 2)}\n`);
}

// A detached child in its own process group, with no terminal and no shell.
function startDetached(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): number {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', env });
  child.on('error', () => {});
  child.unref();
  if (child.pid === undefined) throw new Error(`${file} did not start`);
  return child.pid;
}

function record(pids: NightPids, name: NightName, pid: number, group: boolean): NightPids {
  const next = { ...pids, [name]: { pid, match: MATCH[name], group, startedAt: now() } };
  writePids(next);
  return next;
}

function now(): string {
  return new Date().toISOString();
}

function ensureCaffeinate(pids: NightPids): NightPids {
  if (pids.caffeinate !== undefined && isRunning(pids.caffeinate)) {
    console.log(`caffeinate: running (${pids.caffeinate.pid})`);
    return pids;
  }
  const next = record(pids, 'caffeinate', startDetached('/usr/bin/caffeinate', ['-dimsu']), true);
  console.log(`caffeinate: started (${next.caffeinate?.pid})`);
  return next;
}

async function serverAnswers(timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const response = await fetch(RECORD_PAGE);
      await response.body?.cancel();
      if (response.ok) return true;
    } catch {
      /* not listening yet */
    }
    await sleep(1000);
  }
  return false;
}

function listenerPid(port: number): number | null {
  try {
    const out = execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pid = Number(out.split('\n')[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

// The `at` of a JSON file written by the page, as epoch ms, or null when absent or unreadable.
function writtenAt(path: string): number | null {
  try {
    const at = Date.parse(JSON.parse(readFileSync(path, 'utf8')).at);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

// Waits for the page opened at `since` to write its first heartbeat (each run start writes one).
async function freshHeartbeat(since: number, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if ((writtenAt(HEARTBEAT) ?? 0) >= since) return true;
    if ((writtenAt(RECORDER_BUSY) ?? 0) >= since) return false;
    await sleep(5000);
  }
  return false;
}

async function lockTest(): Promise<number> {
  ensureCaffeinate(readPids());
  const result = spawnSync(
    process.execPath,
    ['scripts/night/night-watch.ts', '--lock-test', '--minutes', '3'],
    { stdio: 'inherit' },
  );
  return result.status ?? 1;
}

async function start(): Promise<number> {
  if (!(await preflight())) return 1;
  let pids = readPids();
  const left = (['server', 'vite', 'nightWatch'] as const).filter((name) => isRunning(pids[name]));
  if (left.length > 0) {
    console.log(
      `night: FAIL ${left.join(', ')} from an earlier start still running; stop-night first`,
    );
    return 1;
  }
  pids = ensureCaffeinate(pids);
  const stamps = spawnSync(process.execPath, ['scripts/night/stamps.ts', '--phase', 'start'], {
    stdio: 'inherit',
  });
  if (stamps.status !== 0) {
    console.log('night: FAIL start stamps');
    return 1;
  }
  // No file watcher and no HMR (apps/web/vite.config.ts), so no edit reloads the page mid-run.
  const server = startDetached(
    'npm',
    ['run', 'dev', '-w', 'apps/web', '--', '--strictPort', '--port', String(PORT)],
    { ...process.env, RATCHET_NIGHT: '1' },
  );
  pids = record(pids, 'server', server, true);
  if (!(await serverAnswers(SERVER_WAIT_MS))) {
    try {
      process.kill(-server, 'SIGTERM');
    } catch {
      /* the server's group has already exited */
    }
    console.log(`night: FAIL the night server did not answer on localhost:${PORT}`);
    return 1;
  }
  const vite = listenerPid(PORT);
  if (vite === null) console.log(`night: WARN no listener PID found for localhost:${PORT}`);
  else pids = record(pids, 'vite', vite, false);
  // The page goes up before night-watch: the heartbeat on disk may be an old page's, and a monitor
  // that saw it first would open a second record page at once.
  const opened = Date.now();
  execFileSync('/usr/bin/open', reopenArgs());
  if (await freshHeartbeat(opened, HEARTBEAT_WAIT_MS)) console.log('night: record page heartbeat');
  else if ((writtenAt(RECORDER_BUSY) ?? 0) >= opened)
    console.log('night: WARN recorder busy: another record page holds ratchet:recorder');
  else console.log('night: WARN no heartbeat in 3 minutes; night-watch re-opens a stalled page');
  pids = record(pids, 'nightWatch', startDetached(process.execPath, [MATCH.nightWatch]), true);
  await sleep(1000);
  // Each recorded PID must be live with the command stop-night will look for.
  for (const name of ['caffeinate', 'server', 'vite', 'nightWatch'] as const) {
    const entry = pids[name];
    const state =
      entry === undefined ? 'not recorded' : isRunning(entry) ? 'running' : 'NOT RUNNING';
    console.log(`night: ${name} ${entry?.pid ?? '-'} ${state}`);
  }
  console.log('night: started');
  return 0;
}

async function main(args: string[]): Promise<number> {
  const mode = args.length === 1 ? args[0] : undefined;
  if (mode === '--preflight') return (await preflight()) ? 0 : 1;
  if (mode === '--lock-test') return lockTest();
  if (mode === '--start') return start();
  console.error('usage: node scripts/night/start-night.ts --preflight | --lock-test | --start');
  return 2;
}

if (import.meta.main) runMain('start-night', main);
