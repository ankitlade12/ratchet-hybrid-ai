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
// home-pair key-order difference exits 1, unless --allow-misses.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
// The index loads every router module, so the smoke step proves all of them run under plain Node.
import {
  attentiveAgent,
  canonicalJson,
  cleanTicket,
  cloudTriageRequest,
  cueCheckRequest,
  cueFires,
  type FieldGroup,
  LAB_POLICY,
  type LabRecords,
  type LabRunOptions,
  type LabTicket,
  POLICY_NAMES,
  type PolicyName,
  parseRecords,
  RecordingMiss,
  type RecordingRecord,
  type RouterConfig,
  recordingKey,
  sha256Hex,
  type TicketEvent,
  type Tier,
  ticketText,
} from '../src/index.ts';
import { createLabRun, type LabRun } from '../src/lab/lab-root.ts';
import {
  answeredLocally,
  buildReport,
  formatRate,
  goldAccuracy,
  type PassReport,
  type Report,
} from './report.ts';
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

export function progressSeed(progress: unknown, run: string): number {
  const seed =
    typeof progress === 'object' && progress !== null ? Reflect.get(progress, 'seed') : undefined;
  if (typeof seed !== 'number' || !Number.isInteger(seed))
    throw new Error(`progress ${run}: seed missing or not an integer`);
  return seed;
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

// The overnight runs in RUN_ORDER (apps/web/src/dev/run-plan.ts, read, never imported here).
export const RUN_NAMES = [
  'stream',
  'cloud',
  'frozen',
  'zeroshot',
  'shuffled',
  'stream-repeat',
  'inattentive',
] as const;
export type RunName = (typeof RUN_NAMES)[number];

const DATASETS = new URL('../../../apps/web/public/datasets/', import.meta.url);
export const DEFAULT_RECORDINGS = fileURLToPath(new URL('recordings/', DATASETS));
export const DEFAULT_OUT = fileURLToPath(new URL('../reports/', import.meta.url));

// Our own refusals, whose messages are safe to print. Parser and filesystem errors are not: a
// JSON parse error can quote a ticket.
export class RecordingsRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingsRefusal';
  }
}

// A run the pair needs is not recorded yet. Only a limited replay (--limit, --partial) waits for one;
// a full replay refuses.
export class RecordingsPending extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingsPending';
  }
}

// The record sets plan 02-16's policy-keys test proved before the night, on the router code the
// night ran. Device runs pair with the cloud run (run 2). Always-cloud and vote-only ask nothing of
// Nano, so they use the cloud run only. On frozen, the retrieval policies' stream phase rebuilds the
// bank with 3-example prompts, which the stream run holds, while the zero-shot policies' stream
// phase sends zero-shot prompts, which only the zeroshot run holds.
export type RecordSet = { device: string[]; cloud: string | null };
const CLOUD_ONLY: readonly PolicyName[] = ['always-cloud', 'vote-only'];
const RETRIEVAL: readonly PolicyName[] = ['ratchet', 'ratchet-no-shadow', 'bank-no-gates'];
const ZERO_SHOT: readonly PolicyName[] = ['firebase-default', 'cascade-no-learning'];
// The runs recorded with ratchet and gold labels, so a retrieval policy's prompts match theirs.
const GOLD_BANK_RUNS: readonly string[] = ['stream', 'shuffled', 'stream-repeat'];

export function recordSetFor(policy: PolicyName, run: string): RecordSet {
  const cloud = 'cloud';
  if (run !== 'cloud' && isRunName(run)) {
    if (CLOUD_ONLY.includes(policy)) return { device: [], cloud };
    if (run === 'frozen' && RETRIEVAL.includes(policy))
      return { device: ['stream', 'frozen'], cloud };
    if (run === 'frozen' && ZERO_SHOT.includes(policy))
      return { device: ['zeroshot', 'frozen'], cloud };
    if (run === 'zeroshot' && ZERO_SHOT.includes(policy)) return { device: ['zeroshot'], cloud };
    if (GOLD_BANK_RUNS.includes(run) && RETRIEVAL.includes(policy)) return { device: [run], cloud };
    if (run === 'inattentive' && policy === 'inattentive')
      return { device: ['inattentive'], cloud };
  }
  throw new RecordingsRefusal(`no record set for ${policy} x ${run}`);
}

function isRunName(run: string): run is RunName {
  return (RUN_NAMES as readonly string[]).includes(run);
}

function isPolicyName(policy: unknown): policy is PolicyName {
  return typeof policy === 'string' && (POLICY_NAMES as readonly string[]).includes(policy);
}

// A run's progress.json (plan 02-15's Progress), checked where it enters.
export type RunProgress = {
  run: string;
  policy: PolicyName;
  ticketIds: string[];
  done: number;
  total: number;
  complete: boolean;
  stopped: string | null;
  seed: number;
  shuffleSeed: number | null;
  versionKeys: Record<FieldGroup, string>;
};

function parseProgress(text: string, run: string): RunProgress {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new RecordingsRefusal(`progress ${run}: not valid JSON`);
  }
  let seed: number;
  try {
    seed = progressSeed(value, run);
  } catch (error) {
    throw new RecordingsRefusal(error instanceof Error ? error.message : String(error));
  }
  const invalid = (what: string) => new RecordingsRefusal(`progress ${run}: ${what}`);
  if (value?.run !== run) throw invalid('names a different run');
  if (!isPolicyName(value.policy)) throw invalid('policy is not a known policy');
  const ids = value.ticketIds;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string'))
    throw invalid('ticketIds is not a list of IDs');
  const { done, total, complete, stopped, shuffleSeed } = value;
  if (
    !Number.isSafeInteger(done) ||
    !Number.isSafeInteger(total) ||
    (done as number) < 0 ||
    (done as number) > (total as number) ||
    total !== ids.length
  )
    throw invalid('done and total do not fit its ticketIds');
  if (typeof complete !== 'boolean' || (stopped !== null && typeof stopped !== 'string'))
    throw invalid('complete or stopped is malformed');
  if (shuffleSeed !== undefined && !Number.isSafeInteger(shuffleSeed))
    throw invalid('shuffleSeed is not an integer');
  const keys = value.versionKeys as Record<string, unknown> | undefined;
  if (!['triage', 'urgency', 'draft'].every((group) => typeof keys?.[group] === 'string'))
    throw invalid('missing version keys');
  return {
    run,
    policy: value.policy,
    ticketIds: ids as string[],
    done: done as number,
    total: total as number,
    complete,
    stopped: stopped as string | null,
    seed,
    shuffleSeed: (shuffleSeed as number | undefined) ?? null,
    versionKeys: keys as Record<FieldGroup, string>,
  };
}

export type StampsFile = {
  chrome: string | null;
  nano: string | null;
  lockHash: string | null;
  datasetHash: string | null;
};

function parseStamps(text: string): StampsFile {
  const value = JSON.parse(text) as Record<string, unknown> | null;
  const nonEmpty = (field: unknown) => (typeof field === 'string' && field !== '' ? field : null);
  const manifests = Array.isArray(value?.nano) ? (value.nano as unknown[]) : [];
  const nano = manifests
    .map((manifest) => {
      const { version, baseModel } = (manifest ?? {}) as {
        version?: unknown;
        baseModel?: { name?: unknown; version?: unknown };
      };
      if (typeof version !== 'string') return null;
      const base =
        typeof baseModel?.name === 'string' && typeof baseModel.version === 'string'
          ? ` (${baseModel.name} ${baseModel.version})`
          : '';
      return `${version}${base}`;
    })
    .filter((entry) => entry !== null);
  const brand = nonEmpty(value?.brand);
  const chrome = nonEmpty(value?.chrome);
  return {
    chrome: chrome === null ? null : brand === null ? chrome : `${brand} ${chrome}`,
    nano: nano.length === 0 ? null : nano.join(', '),
    lockHash: nonEmpty(value?.lockHash),
    datasetHash: nonEmpty(value?.datasetHash),
  };
}

// One recordings directory: each run's progress and records, read once, and both stamps.
export type Recordings = {
  root: string;
  dataset: ReadonlyMap<string, LabTicket>;
  datasetHash: string;
  stamps(phase: 'start' | 'end'): StampsFile | null;
  progress(run: string): RunProgress | null;
  records(run: string, tier: Tier): ReadonlyMap<string, RecordingRecord>;
  counts(): Record<string, number>;
};

function readStampsFile(root: string, phase: 'start' | 'end'): StampsFile | null {
  const path = join(root, `stamps-${phase}.json`);
  if (!existsSync(path)) return null;
  try {
    return parseStamps(readFileSync(path, 'utf8'));
  } catch {
    throw new RecordingsRefusal(`stamps-${phase}.json is not valid JSON`);
  }
}

function readRecordsFile(root: string, run: string, tier: Tier): Map<string, RecordingRecord> {
  const path = join(root, run, 'records.jsonl');
  if (!existsSync(path)) throw new RecordingsRefusal(`records ${run}: missing`);
  // Only whole lines: a run still recording may be halfway through appending its last one.
  const text = readFileSync(path, 'utf8');
  let records: Map<string, RecordingRecord>;
  try {
    records = parseRecords(text.slice(0, text.lastIndexOf('\n') + 1));
  } catch (error) {
    throw new RecordingsRefusal(
      error instanceof SyntaxError
        ? `records ${run}: a line is not valid JSON`
        : `records ${run}: ${error instanceof Error ? error.message : 'unreadable'}`,
    );
  }
  for (const record of records.values())
    if (record.tier !== tier || record.run !== run)
      throw new RecordingsRefusal(
        `records ${run}: record ${record.key} has tier or run of another`,
      );
  return records;
}

export async function openRecordings(root: string): Promise<Recordings> {
  const documents = ['ratchet-tickets-300.json', 'frozen-30.json'].map(
    (name) => JSON.parse(readFileSync(new URL(name, DATASETS), 'utf8')) as { tickets: LabTicket[] },
  );
  const dataset = new Map(
    documents.flatMap((document) => document.tickets).map((ticket) => [ticket.id, ticket]),
  );
  const stamps = new Map<'start' | 'end', StampsFile | null>();
  const progress = new Map<string, RunProgress | null>();
  const records = new Map<string, Map<string, RecordingRecord>>();
  return {
    root,
    dataset,
    // The stamps' datasetHash: sha256 of the canonical JSON of both release documents.
    datasetHash: await sha256Hex(canonicalJson(documents)),
    // Read on first use, so a malformed end stamp never stops a replay that needs only the start.
    stamps(phase) {
      if (!stamps.has(phase)) stamps.set(phase, readStampsFile(root, phase));
      return stamps.get(phase) ?? null;
    },
    progress(run) {
      if (!progress.has(run)) {
        const path = join(root, run, 'progress.json');
        progress.set(run, existsSync(path) ? parseProgress(readFileSync(path, 'utf8'), run) : null);
      }
      return progress.get(run) ?? null;
    },
    records(run, tier) {
      let found = records.get(run);
      if (found === undefined) {
        found = readRecordsFile(root, run, tier);
        records.set(run, found);
      }
      return found;
    },
    counts: () => Object.fromEntries([...records].map(([run, found]) => [run, found.size])),
  };
}

// How much of a run to replay: all of it (every run it needs complete), its first n tickets, or
// what its progress counts as done (check-recordings --partial).
export type ReplayLimit = { kind: 'all' } | { kind: 'first'; count: number } | { kind: 'done' };

// A run the pair replays or depends on, ready under the limit, or the reason it is not.
function readyRun(
  recordings: Recordings,
  run: string,
  limit: ReplayLimit,
  own: boolean,
): RunProgress {
  const progress = recordings.progress(run);
  if (progress === null) {
    if (limit.kind === 'all') throw new RecordingsRefusal(`progress ${run}: missing`);
    throw new RecordingsPending(`progress ${run}: not started`);
  }
  if (progress.stopped !== null)
    throw new RecordingsRefusal(`progress ${run}: stopped (${progress.stopped.slice(0, 120)})`);
  if (progress.complete) return progress;
  const state = `${progress.done}/${progress.total} done`;
  if (limit.kind === 'all') throw new RecordingsRefusal(`progress ${run}: incomplete (${state})`);
  if (!own) throw new RecordingsPending(`progress ${run}: still recording (${state})`);
  return progress;
}

function ticketsOf(recordings: Recordings, run: string, ids: readonly string[]): LabTicket[] {
  if (new Set(ids).size !== ids.length)
    throw new RecordingsRefusal(`progress ${run}: ticketIds repeat`);
  return ids.map((id) => {
    const ticket = recordings.dataset.get(id);
    if (ticket === undefined)
      throw new RecordingsRefusal(`progress ${run}: ticket ${id} is not in the release dataset`);
    return ticket;
  });
}

// How many of `total` tickets to replay: `available` have recordings (all of them once the run is
// complete), and a --limit beyond what a run still recording has done is refused.
function countFor(limit: ReplayLimit, total: number, available: number, run: string): number {
  if (limit.kind === 'done') return available;
  if (limit.kind === 'all') return total;
  if (limit.count > available && available < total)
    throw new RecordingsRefusal(
      `--limit ${limit.count} is more than the ${available} tickets ${run} has done`,
    );
  return Math.min(limit.count, total);
}

export type ReplayPass = { run: string; tickets: LabTicket[]; fixedBank: boolean };

export type PairPlan = {
  policy: PolicyName;
  run: RunName;
  progress: RunProgress;
  recordSet: RecordSet;
  passes: ReplayPass[];
  records: LabRecords;
  // For a home pair, its run's device keys in file order, compared whole when the replay covers all
  // its tickets and as a prefix otherwise.
  home: { keys: string[]; whole: boolean } | null;
  stamps: StampsFile | null;
};

export function planPair(
  recordings: Recordings,
  policy: PolicyName,
  run: RunName,
  limit: ReplayLimit,
): PairPlan {
  const recordSet = recordSetFor(policy, run);
  const progress = readyRun(recordings, run, limit, true);
  const stamps = recordings.stamps('start');
  if (stamps?.datasetHash != null && stamps.datasetHash !== recordings.datasetHash)
    throw new RecordingsRefusal(
      "dataset: the release files differ from the recordings' datasetHash",
    );
  let passes: ReplayPass[];
  let phaseRun: string | null = null;
  if (run === 'frozen') {
    // Frozen lists its fixed-bank ratchet pass and then its zero-shot pass: the same IDs twice.
    const half = progress.ticketIds.slice(0, progress.ticketIds.length / 2);
    if (
      progress.ticketIds.length % 2 !== 0 ||
      JSON.stringify(progress.ticketIds) !== JSON.stringify([...half, ...half])
    )
      throw new RecordingsRefusal('progress frozen: ticketIds are not two passes of one list');
    // The stream phase rebuilds the bank, so it replays whole: its run must be complete.
    phaseRun = ZERO_SHOT.includes(policy) ? 'zeroshot' : 'stream';
    const phase = readyRun(recordings, phaseRun, limit, false);
    const done = ZERO_SHOT.includes(policy) ? progress.done - half.length : progress.done;
    const available = progress.complete ? half.length : Math.max(0, Math.min(half.length, done));
    const count = countFor(limit, half.length, available, run);
    passes = [
      {
        run: phaseRun,
        tickets: ticketsOf(recordings, phaseRun, phase.ticketIds),
        fixedBank: false,
      },
      { run, tickets: ticketsOf(recordings, run, half).slice(0, count), fixedBank: true },
    ];
  } else {
    const tickets = ticketsOf(recordings, run, progress.ticketIds);
    const available = progress.complete ? tickets.length : progress.done;
    passes = [
      {
        run,
        tickets: tickets.slice(0, countFor(limit, tickets.length, available, run)),
        fixedBank: false,
      },
    ];
  }
  for (const dependency of [...recordSet.device, recordSet.cloud])
    if (dependency !== null && dependency !== run && dependency !== phaseRun)
      readyRun(recordings, dependency, limit, false);
  const device = new Map(
    recordSet.device.flatMap((name) => [...recordings.records(name, 'device')]),
  );
  const cloud =
    recordSet.cloud === null ? new Map() : new Map(recordings.records(recordSet.cloud, 'cloud'));
  const replayed = passes.reduce((sum, pass) => sum + pass.tickets.length, 0);
  return {
    policy,
    run,
    progress,
    recordSet,
    passes,
    records: { device, cloud },
    home:
      run !== 'frozen' && policy === progress.policy
        ? {
            keys: [...recordings.records(run, 'device').keys()],
            whole: replayed === progress.ticketIds.length,
          }
        : null,
    stamps,
  };
}

export type Miss = { tier: Tier; key: string; ticketId: string };
export type PairResult = {
  events: TicketEvent[];
  // The same events, one list per pass of the plan.
  passEvents: TicketEvent[][];
  misses: Miss[];
  // The first index where a home pair's device keys differ from its file, or null when they agree.
  keyOrder: { checked: false } | { checked: true; differsAt: number | null; keys: number };
};

export function firstDifference(
  requested: readonly string[],
  file: readonly string[],
  whole: boolean,
): number | null {
  const length = whole ? Math.max(requested.length, file.length) : requested.length;
  for (let index = 0; index < length; index += 1)
    if (requested[index] !== file[index]) return index;
  return null;
}

// Replays a planned pair through createLabRun with its run's seed, so labRngs reproduces the
// harness's shadow and inattentive-agent draws, and records every device key it asks for and every
// recording it misses.
export async function replayPair(plan: PairPlan): Promise<PairResult> {
  const requested: string[] = [];
  const misses: Miss[] = [];
  const lab = createLabRun({
    tickets: plan.passes[0]?.tickets ?? [],
    policy: plan.policy,
    records: plan.records,
    seed: plan.progress.seed,
    versionKeys: plan.progress.versionKeys,
    makeAdapter: (clock, recorded) => ({
      kind: 'recorded',
      availability: () => recorded.availability(),
      async generate(request, io) {
        if (request.tier === 'device') {
          const key = recordingKey(request);
          clock.hold(key);
          requested.push(await key);
        }
        try {
          return await recorded.generate(request, io);
        } catch (error) {
          if (error instanceof RecordingMiss)
            misses.push({ tier: error.tier, key: error.key, ticketId: error.ticketId });
          throw error;
        }
      },
    }),
  });
  const passEvents: TicketEvent[][] = [];
  for (const pass of plan.passes)
    passEvents.push(await lab.run(pass.tickets, { fixedBank: pass.fixedBank }));
  const distinct = [...new Set(requested)];
  return {
    events: passEvents.flat(),
    passEvents,
    misses,
    keyOrder:
      plan.home === null
        ? { checked: false }
        : {
            checked: true,
            differsAt: firstDifference(distinct, plan.home.keys, plan.home.whole),
            keys: distinct.length,
          },
  };
}

export function cueFiredIn(passes: readonly ReplayPass[]): Set<string> {
  return new Set(
    passes
      .flatMap((pass) => pass.tickets)
      .filter((ticket) => cueFires(cleanTicket(ticketText(ticket.subject, ticket.body))))
      .map((ticket) => ticket.id),
  );
}

export function reportFor(plan: PairPlan, result: PairResult): Report {
  const meta = {
    policy: plan.policy,
    run: plan.run,
    chrome: plan.stamps?.chrome ?? 'unreported',
    nano: plan.stamps?.nano ?? 'unreported',
    lockHash: plan.stamps?.lockHash ?? null,
    datasetHash: plan.stamps?.datasetHash ?? null,
    seed: plan.progress.seed,
    shuffleSeed: plan.run === 'shuffled' ? plan.progress.shuffleSeed : null,
    passes: plan.passes.map((pass) => ({
      run: pass.run,
      tickets: pass.tickets.length,
      fixedBank: pass.fixedBank,
    })),
  };
  const cueFired = cueFiredIn(plan.passes);
  const evaluated = plan.passes.at(-1);
  if (evaluated?.fixedBank !== true) return buildReport(result.events, meta, cueFired);
  // A fixed-bank pass (frozen) learns nothing and finalizes nothing, so a report over both passes
  // gave the stream phase's agreement as its own (WR-09). The headline is the evaluated pass
  // alone, with its accuracy against gold, and the stream phase that built the bank is its own
  // block.
  const own = result.passEvents.at(-1) ?? [];
  const { meta: _meta, ...phase } = buildReport(
    result.passEvents.slice(0, -1).flat(),
    meta,
    cueFired,
  );
  return {
    ...buildReport(own, meta, cueFired),
    accuracy: goldAccuracy(
      own,
      new Map(evaluated.tickets.map((ticket) => [ticket.id, ticket.gold])),
    ),
    streamPhase: { run: plan.passes[0]?.run ?? 'none', ...phase },
  };
}

// A frozen report's error.bug count covers its stream phase too, which its headline does not.
function bugsOf(report: Report): number {
  return report.bugs + (report.streamPhase?.bugs ?? 0);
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

// What makes a replay fail: the ways it drifted from its recordings.
export function driftOf(result: PairResult, report: Report, run: string): string[] {
  const drift: string[] = [];
  const { misses } = result;
  if (misses.length > 0) {
    const named = misses
      .slice(0, 3)
      .map((miss) => `${miss.tier} ${miss.key}, ticket ${miss.ticketId}`);
    if (misses.length > 3) named.push(`${misses.length - 3} more`);
    drift.push(`${misses.length} miss${misses.length === 1 ? '' : 'es'} (${named.join('; ')})`);
  }
  const bugs = bugsOf(report);
  if (bugs > 0) drift.push(`${bugs} error.bug`);
  if (result.keyOrder.checked && result.keyOrder.differsAt !== null)
    drift.push(
      `device key order differs from the ${run} records at index ${result.keyOrder.differsAt}`,
    );
  return drift;
}

const USAGE = [
  'usage: node packages/router/scripts/replay.ts --self-test',
  '       node packages/router/scripts/replay.ts --smoke-replay [--recordings <dir>]',
  '       node packages/router/scripts/replay.ts --policy <name> --run <run> [--recordings <dir>]',
  '           [--out <dir>] [--limit <n>] [--allow-misses]',
];

type PairArgs = {
  policy: PolicyName;
  run: RunName;
  recordings: string;
  out: string;
  limit: ReplayLimit;
  allowMisses: boolean;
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
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch {
    return null;
  }
  const { policy, run, recordings, out, limit } = values;
  const count = typeof limit === 'string' ? Number(limit) : null;
  if (!isPolicyName(policy) || typeof run !== 'string' || !isRunName(run)) return null;
  if (count !== null && (!Number.isSafeInteger(count) || count < 1)) return null;
  return {
    policy,
    run,
    recordings: typeof recordings === 'string' ? resolve(recordings) : DEFAULT_RECORDINGS,
    out: typeof out === 'string' ? resolve(out) : DEFAULT_OUT,
    limit: count === null ? { kind: 'all' } : { kind: 'first', count },
    allowMisses: values['allow-misses'] === true,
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
  const result = await replayPair(plan);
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
