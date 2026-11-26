// The replay CLI (D-45, LAB-02). It imports the router by relative .ts paths only, so it runs under
// plain Node 24 type stripping with no build step.
//
//   node packages/router/scripts/replay.ts --self-test
//   node packages/router/scripts/replay.ts --smoke-replay [--recordings <dir>]
//   node packages/router/scripts/replay.ts --policy <name> --run <run> [--recordings <dir>]
//       [--out <dir>] [--limit <n>] [--allow-misses]
//
// --self-test replays the one-ticket fixture make-selftest.ts writes (spike dev ticket T001) through
// createLabRun with the recorded adapter, and checks the event stream. `npm run verify` runs it as
// smoke:replay, because Vitest compiles TypeScript itself and would hide a syntax that plain Node
// refuses (research Pitfall 7). Plan 02-16 adds --smoke-replay.
//
// --policy and --run (plan 02-18) replay one recorded run under one policy against the pair's
// record set, in the run's recorded ticket order, with its recorded version keys and lab seed, and
// write <out>/<policy>-<run>.json and .svg: the report.ts report and its learning-curve chart.
// --limit replays only the first n tickets (of a run still recording, at most the n it has done);
// for frozen it limits the frozen tickets, after the whole stream phase. Any miss, error.bug or
// home-pair key-order difference exits 1, unless --allow-misses. --scheduler channel replays on a
// MessageChannel turn instead of setTimeout(0): the same events and the same files, in about a
// second (plan 05-01, D-08).
//
// The pure half of this file, the pairing, lives in src/lab/pairs.ts (plan 05-01, D-07), where the
// browser lab shares it; this file keeps the Node file reads and the command line, and re-exports
// every name it moved so the scripts and tests that import them from here are unchanged.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
// The index loads every router module, so the smoke step proves all of them run under plain Node.
import {
  attentiveAgent,
  cleanTicket,
  cloudTriageRequest,
  cueCheckRequest,
  cueFires,
  type FieldGroup,
  LAB_POLICY,
  type LabRecords,
  type LabRunOptions,
  type LabTicket,
  type PolicyName,
  parseRecords,
  type RecordingRecord,
  type RouterConfig,
  recordingKey,
  sha256Hex,
  type TicketEvent,
  ticketText,
} from '../src/index.ts';
import { createLabRun, type LabRun } from '../src/lab/lab-root.ts';
import { createChannelTurn } from '../src/lab/macrotask.ts';
import {
  bugsOf,
  createRecordings,
  driftOf,
  isPolicyName,
  isRunName,
  type PairPlan,
  type PairResult,
  planPair,
  progressSeed,
  type Recordings,
  RecordingsPending,
  RecordingsRefusal,
  type ReplayLimit,
  type RunName,
  replayPair,
  reportFor,
} from '../src/lab/pairs.ts';
import { answeredLocally, formatRate, type PassReport, type Report } from './report.ts';
import { lineChart } from './svg.ts';

export const SELF_TEST_FIXTURE = new URL(
  '../test/fixtures/selftest/selftest.json',
  import.meta.url,
);

// Retrieval, all three gates and shadow checks on, the model answering, device first.
export const SELF_TEST_CONFIG: RouterConfig = {
  name: 'self-test',
  retrieval: true,
  gates: { trust: true, vote: true, validity: true },
  shadow: true,
  answerer: 'model',
  route: 'device-first',
};

export const SELF_TEST_SEED = 1;

export const SELF_TEST_VERSION_KEYS: Record<FieldGroup, string> = {
  triage: 'self-test-triage',
  urgency: 'self-test-urgency',
  draft: 'self-test-draft',
};

export type SelfTestFixture = {
  ticket: LabTicket;
  device: RecordingRecord[];
  cloud: RecordingRecord[];
};

// The one lab run the self-test replays and make-selftest records, so the fixture holds exactly
// the requests the self-test makes.
export function selfTestRun(
  ticket: LabTicket,
  records: LabRecords,
  makeAdapter?: LabRunOptions['makeAdapter'],
): LabRun {
  return createLabRun({
    tickets: [ticket],
    config: SELF_TEST_CONFIG,
    agent: attentiveAgent,
    records,
    seed: SELF_TEST_SEED,
    versionKeys: SELF_TEST_VERSION_KEYS,
    makeAdapter,
  });
}

// The self-test's assertions over one ticket's events: the first that fails, or null when all
// hold. error.bug is checked first, because a recording miss explains every failure after it.
export function selfTestFailure(events: readonly TicketEvent[]): string | null {
  const bug = events.find((event) => event.type === 'error.bug');
  if (bug !== undefined) {
    const hint =
      bug.error.name === 'RecordingMiss'
        ? '; a prompt or request changed, so run node packages/router/scripts/make-selftest.ts and commit the fixture'
        : '';
    return `expected no error.bug, saw one at ${bug.where}: ${bug.error.name}: ${bug.error.message}${hint}`;
  }
  const first = events[0]?.type ?? 'nothing';
  if (first !== 'received') return `expected the first event to be received, saw ${first}`;
  const started = events.filter((event) => event.type === 'device.started').length;
  if (started !== 1) return `expected exactly one device.started, saw ${started}`;
  const sent = events.findIndex((event) => event.type === 'cloud.send' && event.kind === 'triage');
  const done = events.findIndex((event) => event.type === 'cloud.done' && event.kind === 'triage');
  if (sent === -1 || done === -1 || sent > done) {
    return 'expected a cloud.send of kind triage before the cloud.done of kind triage';
  }
  if (!events.some((event) => event.type === 'answer' && event.source !== 'none')) {
    return 'expected an answer with a source other than none';
  }
  const answered = events.findLastIndex((event) => event.type === 'answer');
  for (const type of ['finalized', 'bank.changed'] as const) {
    const at = events.findIndex((event) => event.type === type);
    if (at < answered) return `expected ${type} after the answer`;
  }
  return null;
}

async function selfTest(): Promise<number> {
  try {
    const fixture = JSON.parse(readFileSync(SELF_TEST_FIXTURE, 'utf8')) as SelfTestFixture;
    const records = { device: byKey(fixture.device), cloud: byKey(fixture.cloud) };
    const events = await selfTestRun(fixture.ticket, records).run();
    const failure = selfTestFailure(events);
    if (failure !== null) {
      console.error(`self-test: FAILED: ${failure}`);
      return 1;
    }
    console.log(`self-test: ok ${events.length} events`);
    return 0;
  } catch (error) {
    console.error(`self-test: FAILED: ${error instanceof Error ? error.stack : String(error)}`);
    return 1;
  }
}

function byKey(records: readonly RecordingRecord[]): Map<string, RecordingRecord> {
  return new Map(records.map((record) => [record.key, record]));
}

type SmokeProgress = {
  complete: boolean;
  stopped: string | null;
  seed: number;
  ticketIds: string[];
  versionKeys: Record<FieldGroup, string>;
};

function smokeProgress(root: string, run: string): SmokeProgress {
  const progress = JSON.parse(
    readFileSync(join(root, run, 'progress.json'), 'utf8'),
  ) as SmokeProgress;
  if (progress?.complete !== true || progress.stopped !== null)
    throw new Error(`progress ${run}: incomplete or stopped`);
  progressSeed(progress, run);
  if (
    !Array.isArray(progress.ticketIds) ||
    progress.ticketIds.length !== 3 ||
    new Set(progress.ticketIds).size !== 3 ||
    !progress.ticketIds.every((id) => typeof id === 'string')
  )
    throw new Error(`progress ${run}: invalid smoke ticketIds`);
  if (
    !['triage', 'urgency', 'draft'].every(
      (group) => typeof progress.versionKeys?.[group as FieldGroup] === 'string',
    )
  )
    throw new Error(`progress ${run}: missing version keys`);
  return progress;
}

export async function smokeReplay(root: string): Promise<number> {
  const progress = smokeProgress(root, 'smoke');
  const cloudProgress = smokeProgress(root, 'smoke-cloud');
  if (
    JSON.stringify(progress.ticketIds) !== JSON.stringify(cloudProgress.ticketIds) ||
    progress.seed !== cloudProgress.seed ||
    (['triage', 'urgency', 'draft'] as const).some(
      (group) => progress.versionKeys[group] !== cloudProgress.versionKeys[group],
    )
  )
    throw new Error('smoke-cloud: ticket order, versions or seed differ');
  const device = parseRecords(readFileSync(join(root, 'smoke', 'records.jsonl'), 'utf8'));
  const cloud = parseRecords(readFileSync(join(root, 'smoke-cloud', 'records.jsonl'), 'utf8'));
  const release = JSON.parse(
    readFileSync(
      new URL('../../../apps/web/public/datasets/ratchet-tickets-300.json', import.meta.url),
      'utf8',
    ),
  ) as { tickets: LabTicket[] };
  const tickets = progress.ticketIds.map((id) => {
    const ticket = release.tickets.find((ticket) => ticket.id === id);
    if (!ticket) throw new Error('smoke: ticket missing from release dataset');
    return ticket;
  });
  const expected = new Set<string>();
  for (const ticket of tickets) {
    const cleaned = cleanTicket(ticketText(ticket.subject, ticket.body));
    expected.add(
      await recordingKey(await cloudTriageRequest(ticket.id, cleaned, LAB_POLICY, sha256Hex)),
    );
    if (cueFires(cleaned))
      expected.add(
        await recordingKey(await cueCheckRequest(ticket.id, cleaned, LAB_POLICY, sha256Hex)),
      );
  }
  if (
    cloud.size !== expected.size ||
    [...expected].some((key) => !cloud.has(key)) ||
    [...cloud.values()].some((record) => record.tier !== 'cloud' || record.run !== 'smoke-cloud')
  )
    throw new Error('smoke-cloud: request keys differ from canonical builders');
  if ([...device.values()].some((record) => record.tier !== 'device' || record.run !== 'smoke'))
    throw new Error('smoke: unexpected recording tier or run');
  const requested: string[] = [];
  const lab = createLabRun({
    tickets,
    policy: 'ratchet',
    records: { device, cloud },
    seed: progressSeed(progress, 'smoke'),
    versionKeys: progress.versionKeys,
    makeAdapter: (clock, recorded) => ({
      kind: 'recorded',
      availability: () => recorded.availability(),
      async generate(request, io) {
        if (request.tier === 'device') {
          const key = recordingKey(request);
          clock.hold(key);
          requested.push(await key);
        }
        return recorded.generate(request, io);
      },
    }),
  });
  const events = await lab.run();
  if (events.some((event) => event.type === 'error.bug'))
    throw new Error('smoke: error.bug or RecordingMiss');
  if (JSON.stringify([...new Set(requested)]) !== JSON.stringify([...device.keys()]))
    throw new Error('smoke: device request key order differs');
  return events.length;
}

const DATASETS = new URL('../../../apps/web/public/datasets/', import.meta.url);
export const DEFAULT_RECORDINGS = fileURLToPath(new URL('recordings/', DATASETS));
export const DEFAULT_OUT = fileURLToPath(new URL('../reports/', import.meta.url));

// Every name the pairing core took with it, still importable from here (check-recordings.ts, the
// tests and make-selftest.ts read them from this file).
export {
  cueFiredIn,
  driftOf,
  firstDifference,
  type Miss,
  type PairPlan,
  type PairResult,
  planPair,
  progressSeed,
  type Recordings,
  RecordingsPending,
  RecordingsRefusal,
  type RecordSet,
  type ReplayLimit,
  type ReplayPass,
  RUN_NAMES,
  type RunName,
  type RunProgress,
  recordSetFor,
  replayPair,
  reportFor,
  type StampsFile,
} from '../src/lab/pairs.ts';

// The Node adapter over the pure factory: the two release documents, and each run's files read when
// their text is first asked for. A file that is not there is null, which the factory refuses or
// skips as the plan needs.
export async function openRecordings(root: string): Promise<Recordings> {
  const documents = ['ratchet-tickets-300.json', 'frozen-30.json'].map(
    (name) => JSON.parse(readFileSync(new URL(name, DATASETS), 'utf8')) as { tickets: LabTicket[] },
  );
  const textOf = (path: string): string | null =>
    existsSync(path) ? readFileSync(path, 'utf8') : null;
  return createRecordings({
    documents,
    stampsText: (phase) => textOf(join(root, `stamps-${phase}.json`)),
    progressText: (run) => textOf(join(root, run, 'progress.json')),
    recordsText: (run) => textOf(join(root, run, 'records.jsonl')),
  });
}

// The learning curve (D-45): rolling-50 local share, and triage agreement with its Wilson band.
export function chartFor(report: Report): string {
  const { meta } = report;
  const agreed = report.series.filter((point) => point.triageAgree50.n > 0);
  return lineChart({
    width: 960,
    height: 460,
    title: `${meta.policy} x ${meta.run}: local share and triage agreement, recorded outputs`,
    subtitle: [
      'Each point covers the last 50 tickets (fewer before ticket 50). Shaded: 95% Wilson interval.',
      `${meta.chrome}, Nano ${meta.nano}, seed ${meta.seed}.`,
      ...(report.accuracy === undefined
        ? []
        : [
            `Fixed-bank pass: no trust outcomes; frozen-set accuracy against gold, triage ${formatRate(report.accuracy.triage.agree, report.accuracy.triage.n)}, urgency ${formatRate(report.accuracy.urgency.agree, report.accuracy.urgency.n)}.`,
          ]),
    ],
    xLabel: 'ticket, in replay order',
    yLabel: 'share',
    series: [
      {
        name: 'local share',
        points: report.series.map((point) => {
          const window = Math.min(point.index + 1, 50);
          const local = Math.round(point.localShare50 * window);
          return { x: point.index, y: point.localShare50, label: `${local} of ${window} local` };
        }),
      },
      {
        name: 'triage agreement',
        points: agreed.map((point) => ({
          x: point.index,
          y: point.triageAgree50.rate ?? 0,
          label: formatRate(point.triageAgree50.agree, point.triageAgree50.n),
        })),
        band: agreed.map((point) => ({
          x: point.index,
          lo: point.triageAgree50.ci[0],
          hi: point.triageAgree50.ci[1],
        })),
      },
    ],
  });
}

function milliseconds(value: number | null): string {
  return value === null ? 'none' : `${Math.round(value).toLocaleString('en-US')} ms`;
}

// One line per measure of a pass, every share with its n and interval (the honesty rules).
function measureLines(report: PassReport): string[] {
  const local = report.series.filter(answeredLocally).length;
  const { groups, shadow, cue, latency } = report;
  return [
    `local share: ${formatRate(local, report.series.length)}`,
    `triage agreement: ${formatRate(groups.triage.agree, groups.triage.n)}`,
    `urgency agreement: ${formatRate(groups.urgency.agree, groups.urgency.n)}`,
    `shadow checks: ${formatRate(shadow.sampled, shadow.eligible)}; changed: ${formatRate(shadow.changed, shadow.done)}`,
    `cue: fired ${cue.fired}, checks queued ${cue.queued}, raised ${cue.raised}, ` +
      `high unverified ${cue.unverified}, unchecked downgrades ${cue.uncheckedDowngrades}`,
    `demotions: ${
      report.demotions.length === 0
        ? 'none'
        : report.demotions
            .map(
              (item) =>
                `${item.category} (${item.group}) at ticket ${item.demotedAt}, ` +
                (item.recoveredAt === null ? 'not recovered' : `recovered at ${item.recoveredAt}`),
            )
            .join('; ')
    }`,
    `latency: local n ${latency.local.n}, p50 ${milliseconds(latency.local.p50)}, p90 ${milliseconds(latency.local.p90)}; ` +
      `cloud n ${latency.cloud.n}, p50 ${milliseconds(latency.cloud.p50)}, p90 ${milliseconds(latency.cloud.p90)}`,
  ];
}

// The header, then the headline pass's measures; a frozen report adds its accuracy against gold
// and its stream phase's measures.
export function summaryLines(plan: PairPlan, result: PairResult, report: Report): string[] {
  const { meta, accuracy, streamPhase } = report;
  const device = plan.recordSet.device.length === 0 ? 'none' : plan.recordSet.device.join(' + ');
  const passes = meta.passes
    .map((pass) => `${pass.run} ${pass.tickets}${pass.fixedBank ? ' on a fixed bank' : ''}`)
    .join(', then ');
  const tickets = meta.passes.reduce((sum, pass) => sum + pass.tickets, 0);
  const lines = [
    `replay: ${meta.policy} x ${meta.run}, recorded outputs (not live): device run ${device}, ` +
      `cloud run ${plan.recordSet.cloud ?? 'none'}, ${meta.chrome}, Nano ${meta.nano}, seed ${meta.seed}`,
    `tickets: ${tickets} (${passes})`,
    ...(accuracy === undefined
      ? []
      : [
          `frozen-set accuracy: triage ${formatRate(accuracy.triage.agree, accuracy.triage.n)}; ` +
            `urgency ${formatRate(accuracy.urgency.agree, accuracy.urgency.n)}; shown answers against gold`,
        ]),
    ...measureLines(report),
    ...(streamPhase === undefined
      ? []
      : [
          `stream phase: ${streamPhase.run}, ${streamPhase.series.length} tickets`,
          ...measureLines(streamPhase).map((line) => `stream phase: ${line}`),
        ]),
  ];
  const order = result.keyOrder;
  lines.push(
    !order.checked
      ? 'device key order: not checked (not a home pair)'
      : order.differsAt === null
        ? `device key order: matches the ${meta.run} records (${order.keys} keys${plan.home?.whole ? '' : ', as a prefix'})`
        : `device key order: differs from the ${meta.run} records at index ${order.differsAt}`,
  );
  lines.push(`misses: ${result.misses.length}; error.bug: ${bugsOf(report)}`);
  for (const miss of result.misses.slice(0, 20))
    lines.push(`miss: ${miss.tier} ${miss.key} (ticket ${miss.ticketId})`);
  if (result.misses.length > 20) lines.push(`miss: ${result.misses.length - 20} more`);
  return lines;
}

const USAGE = [
  'usage: node packages/router/scripts/replay.ts --self-test',
  '       node packages/router/scripts/replay.ts --smoke-replay [--recordings <dir>]',
  '       node packages/router/scripts/replay.ts --policy <name> --run <run> [--recordings <dir>]',
  '           [--out <dir>] [--limit <n>] [--allow-misses] [--scheduler timeout|channel]',
];

type PairArgs = {
  policy: PolicyName;
  run: RunName;
  recordings: string;
  out: string;
  limit: ReplayLimit;
  allowMisses: boolean;
  // How the virtual clock takes its turns: setTimeout(0), the default every committed report was
  // made with, or a MessageChannel, which gives the same events much faster (plan 05-01, D-08).
  scheduler: 'timeout' | 'channel';
};

function pairArgs(args: readonly string[]): PairArgs | null {
  let values: Record<string, string | boolean | undefined>;
  try {
    values = parseArgs({
      args: [...args],
      options: {
        policy: { type: 'string' },
        run: { type: 'string' },
        recordings: { type: 'string' },
        out: { type: 'string' },
        limit: { type: 'string' },
        'allow-misses': { type: 'boolean' },
        scheduler: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch {
    return null;
  }
  const { policy, run, recordings, out, limit, scheduler } = values;
  const count = typeof limit === 'string' ? Number(limit) : null;
  if (!isPolicyName(policy) || typeof run !== 'string' || !isRunName(run)) return null;
  if (count !== null && (!Number.isSafeInteger(count) || count < 1)) return null;
  if (scheduler !== undefined && scheduler !== 'timeout' && scheduler !== 'channel') return null;
  return {
    policy,
    run,
    recordings: typeof recordings === 'string' ? resolve(recordings) : DEFAULT_RECORDINGS,
    out: typeof out === 'string' ? resolve(out) : DEFAULT_OUT,
    limit: count === null ? { kind: 'all' } : { kind: 'first', count },
    allowMisses: values['allow-misses'] === true,
    scheduler: scheduler ?? 'timeout',
  };
}

async function replayCommand(options: PairArgs, io: Output): Promise<number> {
  let plan: PairPlan;
  try {
    plan = planPair(
      await openRecordings(options.recordings),
      options.policy,
      options.run,
      options.limit,
    );
  } catch (error) {
    if (error instanceof RecordingsPending) io.error(`replay: WAITING: ${error.message}`);
    else if (error instanceof RecordingsRefusal) io.error(`replay: FAILED: ${error.message}`);
    else io.error(`replay: FAILED: missing or invalid recordings files (${(error as Error).name})`);
    return 1;
  }
  // An open MessagePort keeps Node alive, so the turn is closed as soon as the replay ends.
  const channel = options.scheduler === 'channel' ? createChannelTurn() : null;
  let result: PairResult;
  try {
    result = await replayPair(plan, { macrotask: channel?.turn });
  } finally {
    channel?.close();
  }
  const report = reportFor(plan, result);
  for (const line of summaryLines(plan, result, report)) io.log(line);
  mkdirSync(options.out, { recursive: true });
  const base = join(options.out, `${plan.policy}-${plan.run}`);
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(`${base}.svg`, chartFor(report));
  io.log(`wrote ${base}.json and ${base}.svg`);
  const drift = driftOf(result, report, plan.run);
  if (drift.length === 0) return 0;
  if (options.allowMisses) {
    io.log(`replay: drifted, allowed by --allow-misses: ${drift.join('; ')}`);
    return 0;
  }
  io.error(`replay: FAILED: ${drift.join('; ')}`);
  return 1;
}

export type Output = { log(line: string): void; error(line: string): void };

export async function main(args: readonly string[], io: Output = console): Promise<number> {
  if (args.length === 1 && args[0] === '--self-test') return selfTest();
  if (
    args[0] === '--smoke-replay' &&
    (args.length === 1 || (args.length === 3 && args[1] === '--recordings'))
  ) {
    try {
      const count = await smokeReplay(args[2] ?? '.recordings');
      console.log(`smoke-replay: ok ${count} events, 0 misses`);
      return 0;
    } catch (error) {
      // Only our fixed assertions may print details; parser and filesystem errors may hold data.
      const message =
        error instanceof Error && /^(progress smoke|smoke:|smoke-cloud:)/.test(error.message)
          ? error.message
          : 'missing or invalid smoke files';
      console.error(`smoke-replay: FAILED: ${message}`);
      return 1;
    }
  }
  const pair = pairArgs(args);
  if (pair !== null) return replayCommand(pair, io);
  for (const line of USAGE) io.error(line);
  return 2;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
