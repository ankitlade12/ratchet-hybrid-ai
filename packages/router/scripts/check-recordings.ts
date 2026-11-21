// The recordings coverage check (D-42, LAB-02): every policy replays on each run it needs, against
// the record set plan 02-16's policy-keys test proved before the night (replay.ts recordSetFor),
// with zero misses and zero error.bug, and the night's start and end stamps carry the Nano version,
// the Chrome version and the lock hash. The record sets were proved on the router code the night
// ran, so a miss here points at the recordings, not the router.
//
//   node packages/router/scripts/check-recordings.ts [--recordings <dir>] [--partial]
//
// --partial is for the night: each run replays only as far as its progress counts as done, the
// stamps check is skipped, and a pair waits (PENDING) while a run it needs has not finished. A
// stopped run fails either way.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { POLICY_NAMES, type PolicyName } from '../src/index.ts';
import {
  DEFAULT_RECORDINGS,
  driftOf,
  type Output,
  openRecordings,
  planPair,
  type Recordings,
  RecordingsPending,
  RecordingsRefusal,
  RUN_NAMES,
  type RunName,
  replayPair,
  reportFor,
} from './replay.ts';

// Each policy on every run it needs (17 pairs): the stream-order policies on stream; ratchet also
// on shuffled and stream-repeat; the zero-shot policies on zeroshot; inattentive on inattentive;
// and all seven attentive policies on frozen.
export const COVERAGE: readonly { policy: PolicyName; run: RunName }[] = [
  { policy: 'always-cloud', run: 'stream' },
  { policy: 'bank-no-gates', run: 'stream' },
  { policy: 'vote-only', run: 'stream' },
  { policy: 'ratchet-no-shadow', run: 'stream' },
  { policy: 'ratchet', run: 'stream' },
  { policy: 'ratchet', run: 'shuffled' },
  { policy: 'ratchet', run: 'stream-repeat' },
  { policy: 'firebase-default', run: 'zeroshot' },
  { policy: 'cascade-no-learning', run: 'zeroshot' },
  { policy: 'inattentive', run: 'inattentive' },
  { policy: 'ratchet', run: 'frozen' },
  { policy: 'ratchet-no-shadow', run: 'frozen' },
  { policy: 'bank-no-gates', run: 'frozen' },
  { policy: 'vote-only', run: 'frozen' },
  { policy: 'firebase-default', run: 'frozen' },
  { policy: 'cascade-no-learning', run: 'frozen' },
  { policy: 'always-cloud', run: 'frozen' },
];

type Verdict = {
  policy: PolicyName;
  status: 'PASS' | 'FAIL' | 'PENDING';
  line: string;
  misses: number;
};

async function checkPair(
  recordings: Recordings,
  policy: PolicyName,
  run: RunName,
  partial: boolean,
): Promise<Verdict> {
  const pair = `${policy} x ${run}`;
  const verdict = (status: Verdict['status'], line: string, misses = 0): Verdict => ({
    policy,
    status,
    line,
    misses,
  });
  let plan: ReturnType<typeof planPair>;
  try {
    plan = planPair(recordings, policy, run, partial ? { kind: 'done' } : { kind: 'all' });
  } catch (error) {
    if (error instanceof RecordingsPending)
      return verdict('PENDING', `PENDING ${pair}: ${error.message}`);
    const reason =
      error instanceof RecordingsRefusal
        ? error.message
        : `missing or invalid recordings files (${(error as Error).name})`;
    return verdict('FAIL', `FAIL ${pair}: ${reason}`);
  }
  if ((plan.passes.at(-1)?.tickets.length ?? 0) === 0)
    return verdict('PENDING', `PENDING ${pair}: no ${run} tickets done yet`);
  const result = await replayPair(plan);
  const drift = driftOf(result, reportFor(plan, result), run);
  if (drift.length > 0)
    return verdict('FAIL', `FAIL ${pair}: ${drift.join('; ')}`, result.misses.length);
  const tickets = plan.passes.reduce((sum, pass) => sum + pass.tickets.length, 0);
  const { progress } = plan;
  const partly = progress.complete ? '' : `, ${progress.done}/${progress.total} done`;
  return verdict('PASS', `PASS ${pair} (${tickets} tickets, 0 misses${partly})`);
}

function recordCount(recordings: Recordings, run: RunName): string {
  try {
    return String(recordings.records(run, run === 'cloud' ? 'cloud' : 'device').size);
  } catch (error) {
    return error instanceof RecordingsRefusal && error.message.endsWith(': missing')
      ? 'missing'
      : 'invalid';
  }
}

// The stamps check's failures: each stamp exists and carries nano, chrome and a lock hash.
function stampFailures(recordings: Recordings): string[] {
  const failures: string[] = [];
  for (const phase of ['start', 'end'] as const) {
    const file = `stamps-${phase}.json`;
    let stamps: ReturnType<Recordings['stamps']>;
    try {
      stamps = recordings.stamps(phase);
    } catch {
      failures.push(`FAIL ${file}: not valid JSON`);
      continue;
    }
    if (stamps === null) {
      failures.push(`FAIL ${file}: missing`);
      continue;
    }
    const lacks = [
      stamps.nano === null ? 'nano' : null,
      stamps.chrome === null ? 'chrome' : null,
      stamps.lockHash === null || !/^[a-f0-9]{64}$/i.test(stamps.lockHash) ? 'lockHash' : null,
    ].filter((field) => field !== null);
    if (lacks.length > 0) failures.push(`FAIL ${file}: lacks ${lacks.join(', ')}`);
  }
  return failures;
}

function presence(recordings: Recordings, phase: 'start' | 'end'): string {
  try {
    return recordings.stamps(phase) === null ? 'absent' : 'present';
  } catch {
    return 'invalid';
  }
}

export async function checkCoverage(
  options: { recordings: string; partial: boolean },
  io: Output,
): Promise<number> {
  let recordings: Recordings;
  try {
    recordings = await openRecordings(options.recordings);
  } catch (error) {
    io.error(`FAIL recordings: cannot open ${options.recordings} (${(error as Error).name})`);
    return 1;
  }
  io.log(`records: ${RUN_NAMES.map((run) => `${run} ${recordCount(recordings, run)}`).join(', ')}`);
  io.log(`stamps: start ${presence(recordings, 'start')}, end ${presence(recordings, 'end')}`);
  const stamps = options.partial ? [] : stampFailures(recordings);
  if (options.partial) io.log('stamps: check skipped with --partial');
  else if (stamps.length === 0)
    io.log('PASS stamps: start and end carry nano, chrome and lockHash');
  for (const line of stamps) io.error(line);
  const verdicts: Verdict[] = [];
  for (const { policy, run } of COVERAGE) {
    const verdict = await checkPair(recordings, policy, run, options.partial);
    verdicts.push(verdict);
    if (verdict.status === 'FAIL') io.error(verdict.line);
    else io.log(verdict.line);
  }
  const covered = POLICY_NAMES.filter((policy) =>
    verdicts.every((verdict) => verdict.policy !== policy || verdict.status === 'PASS'),
  ).length;
  const misses = verdicts.reduce((sum, verdict) => sum + verdict.misses, 0);
  const pending = verdicts.filter((verdict) => verdict.status === 'PENDING').length;
  io.log(
    `coverage: ${covered}/${POLICY_NAMES.length} policies, ${misses} misses` +
      (options.partial ? `, ${pending} pairs pending` : ''),
  );
  return stamps.length === 0 && verdicts.every((verdict) => verdict.status !== 'FAIL') ? 0 : 1;
}

async function main(args: readonly string[], io: Output = console): Promise<number> {
  let values: { recordings?: string; partial?: boolean };
  try {
    values = parseArgs({
      args: [...args],
      options: { recordings: { type: 'string' }, partial: { type: 'boolean' } },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch {
    io.error(
      'usage: node packages/router/scripts/check-recordings.ts [--recordings <dir>] [--partial]',
    );
    return 2;
  }
  return checkCoverage(
    {
      recordings: values.recordings === undefined ? DEFAULT_RECORDINGS : resolve(values.recordings),
      partial: values.partial === true,
    },
    io,
  );
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
