import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { runMain } from '../lib/cloud.ts';

function yesNo(text: string, field: string): boolean {
  const value = new RegExp(`"${field}"\\s*=\\s*(Yes|No)`).exec(text)?.[1];
  if (!value) throw new Error(`Missing ${field}`);
  return value === 'Yes';
}
export function parseConsoleLocked(text: string): boolean {
  return yesNo(text, 'IOConsoleLocked');
}
export function parseClamshell(text: string): boolean {
  return yesNo(text, 'AppleClamshellState');
}
export function parseAcPower(text: string): boolean {
  if (!/Now drawing from '(AC|Battery) Power'/.test(text)) throw new Error('Missing power source');
  return text.includes("Now drawing from 'AC Power'");
}
export function parseHidIdleSeconds(text: string): number {
  const raw = /"HIDIdleTime"\s*=\s*(\d+)/.exec(text)?.[1];
  if (!raw) throw new Error('Missing HIDIdleTime');
  return Math.floor(Number(raw) / 1e9);
}
type Sample = { locked: boolean; idleSeconds: number };
export function lockVerdict(samples: readonly Sample[]): 'pass' | 'fail' | 'inconclusive' {
  if (samples.some((sample) => sample.locked)) return 'fail';
  return samples.some((sample) => sample.idleSeconds >= 120) ? 'pass' : 'inconclusive';
}
export function heartbeatAge(now: number, heartbeat: unknown): number | null {
  const at =
    typeof heartbeat === 'object' && heartbeat !== null ? Reflect.get(heartbeat, 'at') : null;
  const age = typeof at === 'string' ? now - Date.parse(at) : NaN;
  return Number.isFinite(age) && age >= 0 ? age : null;
}
export function shouldReopen(
  age: number | null,
  done: boolean,
  now: number,
  lastOpen: number,
): boolean {
  return age !== null && age > 600_000 && !done && now - lastOpen >= 1_800_000;
}
/**
 * `/usr/bin/open` arguments that re-open the record page. `open -a "Google Chrome" <url>` hands
 * the URL to whichever running Chrome LaunchServices picks, which can be another instance with
 * its own --user-data-dir. `-n` starts a Chrome process on the default user-data-dir instead:
 * its process singleton forwards `--new-window <url>` to the user's running Chrome (the profile
 * where Nano lives) and exits, or it becomes that Chrome when none is running.
 */
export function reopenArgs(): string[] {
  return [
    '-na',
    'Google Chrome',
    '--args',
    '--new-window',
    'http://localhost:5173/dev/record.html?autorun=1',
  ];
}
function command(file: string, args: string[]): string {
  return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function sample() {
  return {
    at: new Date().toISOString(),
    locked: parseConsoleLocked(command('/usr/sbin/ioreg', ['-n', 'Root', '-d1'])),
    ac: parseAcPower(command('/usr/bin/pmset', ['-g', 'ps'])),
    closed: parseClamshell(
      command('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1']),
    ),
    idleSeconds: parseHidIdleSeconds(command('/usr/sbin/ioreg', ['-c', 'IOHIDSystem'])),
  };
}
async function main(args: string[]): Promise<number> {
  const lockTest = args[0] === '--lock-test';
  const minutes = args.length === 1 ? 3 : Number(args[2]);
  if (
    args.length &&
    (!lockTest ||
      (args.length !== 1 && (args.length !== 3 || args[1] !== '--minutes')) ||
      !Number.isFinite(minutes) ||
      minutes <= 0)
  )
    return 2;
  mkdirSync('.recordings/night', { recursive: true });
  const samples: ReturnType<typeof sample>[] = [];
  const until = Date.now() + minutes * 60_000;
  let lastOpen = -Infinity;
  for (;;) {
    const current = sample();
    const path = '.recordings/night/heartbeat.json';
    let heartbeat: unknown = null;
    try {
      if (existsSync(path)) heartbeat = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      /* A missing/torn heartbeat is unknown, never a reason to spawn tabs. */
    }
    const age = heartbeatAge(Date.now(), heartbeat);
    appendFileSync(
      '.recordings/night/watch.jsonl',
      `${JSON.stringify({ ...current, heartbeatAgeMs: age, recorderBusy: existsSync('.recordings/night/recorder-busy.json') })}\n`,
    );
    if (lockTest) samples.push(current);
    else if (shouldReopen(age, existsSync('.recordings/night/done.json'), Date.now(), lastOpen)) {
      command('/usr/bin/open', reopenArgs());
      lastOpen = Date.now();
    }
    if (lockTest && Date.now() >= until) break;
    await setTimeout(lockTest ? Math.min(10_000, until - Date.now()) : 60_000);
  }
  const verdict = lockVerdict(samples);
  console.log(
    `lock-test: ${verdict}\nac: ${samples.every((s) => s.ac) ? 'yes' : 'no'}\nlid: ${samples.some((s) => s.closed) ? 'closed' : 'open'}`,
  );
  return verdict === 'pass' ? 0 : verdict === 'fail' ? 1 : 2;
}
if (import.meta.main) runMain('night-watch', main);
