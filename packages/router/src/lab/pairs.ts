// The pure pairing core (plan 05-01, D-07): everything the replay CLI and the browser lab share to
// turn recordings into one replayed pair and its report. It was packages/router/scripts/replay.ts's
// pure half. The CLI keeps the Node file reads and wraps them in a RecordingsSource; the lab hands
// the same factory the texts it fetched and verified. Nothing here reads a file, a clock or the
// network, so both surfaces print numbers that come from one definition.
import { cueFires } from '../core/cue.ts';
import type { TicketEvent } from '../events.ts';
import type { FieldGroup, Tier } from '../ports.ts';
import { cleanTicket, ticketText } from '../prompts/clean.ts';
import type { TriageAnswer } from '../prompts/taxonomy.ts';
import {
  canonicalJson,
  parseRecords,
  type RecordingRecord,
  recordingKey,
  sha256Hex,
} from '../recording.ts';
import { POLICY_NAMES, type PolicyName } from '../runtime/policies.ts';
import type { LabTicket } from './agents.ts';
import { createLabRun, LAB_POLICY, type LabRecords, type LabState } from './lab-root.ts';
import type { Macrotask } from './macrotask.ts';
import { RecordingMiss } from './recorded-adapter.ts';
import {
  buildReport,
  categoryLatency,
  cloudCalls,
  cloudCostMicro,
  goldAccuracy,
  type Report,
  type SilentWrong,
  silentWrong,
} from './report.ts';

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

// The run a frozen pair's stream phase replays to build the bank it answers the held-out tickets
// with: the zero-shot run for the zero-shot policies, the arrival order for every other.
export function phaseRunFor(policy: PolicyName): 'zeroshot' | 'stream' {
  return ZERO_SHOT.includes(policy) ? 'zeroshot' : 'stream';
}

export function isRunName(run: string): run is RunName {
  return (RUN_NAMES as readonly string[]).includes(run);
}

export function isPolicyName(policy: unknown): policy is PolicyName {
  return typeof policy === 'string' && (POLICY_NAMES as readonly string[]).includes(policy);
}

// Each policy on every run it needs (17 pairs): the stream-order policies on stream; ratchet also
// on shuffled and stream-repeat; the zero-shot policies on zeroshot; inattentive on inattentive;
// and all seven attentive policies on frozen. The recordings coverage check proves each one, and the
// browser lab plans no other pair (D-09): a policy and run without records is never shown.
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

// Whether a policy was recorded on a run: one of COVERAGE's pairs.
export function isCovered(policy: PolicyName, run: RunName): boolean {
  return COVERAGE.some((pair) => pair.policy === policy && pair.run === run);
}

export function progressSeed(progress: unknown, run: string): number {
  const seed =
    typeof progress === 'object' && progress !== null ? Reflect.get(progress, 'seed') : undefined;
  if (typeof seed !== 'number' || !Number.isInteger(seed))
    throw new Error(`progress ${run}: seed missing or not an integer`);
  return seed;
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

export function parseProgress(text: string, run: string): RunProgress {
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

// What a night's stamps file says, as the report and the lab's head print it: the browser and the
// models, the lock and the dataset it checked, when it was read, and the computer it ran on.
export type StampsFile = {
  chrome: string | null;
  nano: string | null;
  lockHash: string | null;
  datasetHash: string | null;
  // When the stamps were read: the recording night's start, which prices the run (D-15).
  at: string | null;
  device: { cpu: string; model: string; memBytes: number; macos: string } | null;
  // The on-device model's own version, and the base model it was built on.
  nanoVersion: string | null;
  nanoBase: string | null;
};

export function parseStamps(text: string): StampsFile {
  const value = JSON.parse(text) as Record<string, unknown> | null;
  const nonEmpty = (field: unknown) => (typeof field === 'string' && field !== '' ? field : null);
  const manifests = Array.isArray(value?.nano) ? (value.nano as unknown[]) : [];
  const models = manifests
    .map((manifest) => {
      const { version, baseModel } = (manifest ?? {}) as {
        version?: unknown;
        baseModel?: { name?: unknown; version?: unknown };
      };
      if (typeof version !== 'string') return null;
      const base =
        typeof baseModel?.name === 'string' && typeof baseModel.version === 'string'
          ? `${baseModel.name} ${baseModel.version}`
          : null;
      return { version, base };
    })
    .filter((entry) => entry !== null);
  const brand = nonEmpty(value?.brand);
  const chrome = nonEmpty(value?.chrome);
  const hardware = (value?.hardware ?? {}) as Record<string, unknown>;
  const cpu = nonEmpty(hardware['machdep.cpu.brand_string']);
  const model = nonEmpty(hardware['hw.model']);
  const macos = nonEmpty(value?.macos);
  const memBytes = Number(hardware['hw.memsize']);
  const bases = models.flatMap((entry) => (entry.base === null ? [] : [entry.base]));
  return {
    chrome: chrome === null ? null : brand === null ? chrome : `${brand} ${chrome}`,
    nano:
      models.length === 0
        ? null
        : models
            .map((entry) =>
              entry.base === null ? entry.version : `${entry.version} (${entry.base})`,
            )
            .join(', '),
    lockHash: nonEmpty(value?.lockHash),
    datasetHash: nonEmpty(value?.datasetHash),
    at: nonEmpty(value?.at),
    device:
      cpu !== null &&
      model !== null &&
      macos !== null &&
      Number.isSafeInteger(memBytes) &&
      memBytes > 0
        ? { cpu, model, memBytes, macos }
        : null,
    nanoVersion: models.length === 0 ? null : models.map((entry) => entry.version).join(', '),
    nanoBase: bases.length === 0 ? null : bases.join(', '),
  };
}

// One recordings set: each run's progress and records, read once, and both stamps.
export type Recordings = {
  dataset: ReadonlyMap<string, LabTicket>;
  datasetHash: string;
  stamps(phase: 'start' | 'end'): StampsFile | null;
  progress(run: string): RunProgress | null;
  records(run: string, tier: Tier): ReadonlyMap<string, RecordingRecord>;
  counts(): Record<string, number>;
};

// Where a recordings set's texts come from: the release documents as parsed, and a closure per file
// that gives its text, or null when there is none. The CLI reads files; the lab fetches, verifies
// and keeps the texts, because these closures are synchronous.
export type RecordingsSource = {
  documents: { tickets: LabTicket[] }[];
  stampsText(phase: 'start' | 'end'): string | null;
  progressText(run: string): string | null;
  recordsText(run: string): string | null;
};

function readRecords(text: string | null, run: string, tier: Tier): Map<string, RecordingRecord> {
  if (text === null) throw new RecordingsRefusal(`records ${run}: missing`);
  // Only whole lines: a run still recording may be halfway through appending its last one.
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

export async function createRecordings(source: RecordingsSource): Promise<Recordings> {
  const dataset = new Map(
    source.documents.flatMap((release) => release.tickets).map((ticket) => [ticket.id, ticket]),
  );
  const stamps = new Map<'start' | 'end', StampsFile | null>();
  const progress = new Map<string, RunProgress | null>();
  const records = new Map<string, Map<string, RecordingRecord>>();
  return {
    dataset,
    // The stamps' datasetHash: sha256 of the canonical JSON of both release documents.
    datasetHash: await sha256Hex(canonicalJson(source.documents)),
    // Read on first use, so a malformed end stamp never stops a replay that needs only the start.
    stamps(phase) {
      if (!stamps.has(phase)) {
        const text = source.stampsText(phase);
        try {
          stamps.set(phase, text === null ? null : parseStamps(text));
        } catch {
          throw new RecordingsRefusal(`stamps-${phase}.json is not valid JSON`);
        }
      }
      return stamps.get(phase) ?? null;
    },
    progress(run) {
      if (!progress.has(run)) {
        const text = source.progressText(run);
        progress.set(run, text === null ? null : parseProgress(text, run));
      }
      return progress.get(run) ?? null;
    },
    records(run, tier) {
      let found = records.get(run);
      if (found === undefined) {
        found = readRecords(source.recordsText(run), run, tier);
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
    phaseRun = phaseRunFor(policy);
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
  // The bank and trust this replay finished with, read when asked: `npm run eval` builds Ratchet's
  // sample inbox from the very replay whose report it publishes (plan 05-04, D-24).
  state(): Promise<LabState>;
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

// What a caller may change about how a pair replays, never about what it replays: the macrotask
// turn (a MessageChannel turn in the browser and in the eval; the default, setTimeout(0), keeps the
// Phase 2 replays byte-identical) and a callback as each ticket settles.
export type ReplayOptions = {
  macrotask?: Macrotask;
  onTicket?: (ticketId: string, events: TicketEvent[]) => void;
};

// Replays a planned pair through createLabRun with its run's seed, so labRngs reproduces the
// harness's shadow and inattentive-agent draws, and records every device key it asks for and every
// recording it misses.
export async function replayPair(plan: PairPlan, options: ReplayOptions = {}): Promise<PairResult> {
  const requested: string[] = [];
  const misses: Miss[] = [];
  const lab = createLabRun({
    tickets: plan.passes[0]?.tickets ?? [],
    policy: plan.policy,
    records: plan.records,
    seed: plan.progress.seed,
    versionKeys: plan.progress.versionKeys,
    macrotask: options.macrotask,
    onTicket: options.onTicket,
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
    state: () => lab.state(),
  };
}

// How many significant digits a fingerprint keeps of a number that is not an integer. V8's Math.pow,
// exp and log are not the same in every release, so an engine's last digits are its own: the trust
// bound of one ticket is 0.46415888336127786 in Node 24 and 0.464158883361278 in Chrome 157, and 33
// of the 5,859 events of Ratchet on the stream differ so, by at most 2.5e-15. A fingerprint over
// every digit could never match across engines, and the browser lab is checked against Node's
// (plan 05-01, D-06). Ten digits keep every real difference (one more or fewer agreement moves a
// bound in its third digit) and leave the engines' drift a flip chance of about 1 in 40,000 a number.
export const FINGERPRINT_DIGITS = 10;

const roundFloats = (_key: string, value: unknown): unknown =>
  typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)
    ? Number(value.toPrecision(FINGERPRINT_DIGITS))
    : value;

// A replay's fingerprint: sha256 of the canonical JSON of its events, the golden digest's own form
// with non-integer numbers kept to FINGERPRINT_DIGITS digits, so the browser, the CLI and the
// evaluation compare one value (the Phase 2 golden digest stays over every digit, in Node alone).
export function eventDigest(events: readonly TicketEvent[]): Promise<string> {
  return sha256Hex(canonicalJson(JSON.parse(JSON.stringify(events, roundFloats))));
}

export function cueFiredIn(passes: readonly ReplayPass[]): Set<string> {
  return new Set(
    passes
      .flatMap((pass) => pass.tickets)
      .filter((ticket) => cueFires(cleanTicket(ticketText(ticket.subject, ticket.body))))
      .map((ticket) => ticket.id),
  );
}

// A report with the measures the README and the lab print beside the series (plan 05-01, D-15): the
// silent-wrong rate, the cloud calls by kind with their cost at the recording night's list price, and
// the recorded time to category per tier.
export type MeasuredReport = Report & {
  silentWrong: SilentWrong;
  cloud: {
    calls: ReturnType<typeof cloudCalls>;
    // Null when the stamps carry no date to price on.
    costMicro: number | null;
    pricedAt: string | null;
  };
  categoryLatency: ReturnType<typeof categoryLatency>;
};

export function reportFor(plan: PairPlan, result: PairResult): MeasuredReport {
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
  // The headline pass: the whole replay, or for a fixed-bank pass (frozen) the evaluated pass alone.
  const own = evaluated?.fixedBank === true ? (result.passEvents.at(-1) ?? []) : result.events;
  const measures = measuresOf(
    plan,
    own,
    new Map((evaluated?.tickets ?? []).map((ticket) => [ticket.id, ticket.gold])),
  );
  if (evaluated?.fixedBank !== true)
    return { ...buildReport(result.events, meta, cueFired), ...measures };
  // A fixed-bank pass (frozen) learns nothing and finalizes nothing, so a report over both passes
  // gave the stream phase's agreement as its own (WR-09). The headline is the evaluated pass
  // alone, with its accuracy against gold, and the stream phase that built the bank is its own
  // block.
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
    ...measures,
  };
}

function measuresOf(
  plan: PairPlan,
  events: readonly TicketEvent[],
  gold: ReadonlyMap<string, TriageAnswer>,
): Pick<MeasuredReport, 'silentWrong' | 'cloud' | 'categoryLatency'> {
  const pricedAt = plan.stamps?.at ?? null;
  const pricedOn = pricedAt === null ? Number.NaN : Date.parse(pricedAt);
  return {
    silentWrong: silentWrong(events, gold),
    cloud: {
      calls: cloudCalls(events),
      costMicro: Number.isNaN(pricedOn)
        ? null
        : cloudCostMicro(events, { modelId: LAB_POLICY.cloudModelId, pricedAt: pricedOn }),
      pricedAt: Number.isNaN(pricedOn) ? null : pricedAt,
    },
    categoryLatency: categoryLatency(plan.records),
  };
}

// A frozen report's error.bug count covers its stream phase too, which its headline does not.
export function bugsOf(report: Report): number {
  return report.bugs + (report.streamPhase?.bugs ?? 0);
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
