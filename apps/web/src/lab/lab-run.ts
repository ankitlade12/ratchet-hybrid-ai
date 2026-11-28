// One replayed pair, in the browser (plan 05-01, D-06 to D-08). It fetches and verifies the files the
// pair needs, builds the recordings from their texts, and runs the pair through the same pairing
// core the replay CLI uses: the recorded adapter, the in-memory stores, the virtual clock, the
// seeded Rng and each run's own version keys, on a MessageChannel turn so Chrome's 4 ms timer clamp
// never slows the virtual clock. Everything lives in memory: nothing here opens the agent's
// IndexedDB, writes the outbox or Firestore, or loads a Firebase module.
//
// Each pair gets its own channel, closed in `finally`, its own stores and its own Rng, so pairs
// replayed at the same time share nothing but the page.
import {
  createChannelTurn,
  createRecordings,
  driftOf,
  eventDigest,
  FROZEN_FILE,
  isCovered,
  isRunName,
  type LabTicket,
  type MeasuredReport,
  type PolicyName,
  phaseRunFor,
  planPair,
  RecordingsRefusal,
  type RunName,
  recordSetFor,
  replayPair,
  reportFor,
  runProgressFile,
  runRecordsFile,
  type SeriesPoint,
  seriesOf,
  stampsFile,
  TICKETS_FILE,
  type TicketEvent,
} from '@ratchet/router';
import type { ArmRole, LabView, RecordingStamps } from './lab-text.ts';
import { PackFailure, type PackReader } from './pack-loader.ts';

// How the replay can fail, as the lab tells it apart: the data couldn't be fetched, a file or the
// tickets didn't match what was published, a recorded answer was missing (never replaced by
// another), or the replay hit an internal error.
export type FailureKind = 'unreachable' | 'mismatch' | 'miss' | 'error';

export class ReplayFailure extends Error {
  readonly kind: 'mismatch' | 'miss' | 'error';
  constructor(kind: 'mismatch' | 'miss' | 'error', message: string) {
    super(message);
    this.name = 'ReplayFailure';
    this.kind = kind;
  }
}

// The failure a thrown error stands for, or null for something that is not one (a stopped replay).
export function failureOf(error: unknown): FailureKind | null {
  if (error instanceof PackFailure) return error.state;
  if (error instanceof ReplayFailure) return error.kind;
  if (error instanceof Error && error.name === 'AbortError') return null;
  return 'error';
}

// Schedules a callback for the next animation frame and gives back its cancel.
export type Frame = (callback: () => void) => () => void;

const nextFrame: Frame = (callback) => {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    const id = globalThis.requestAnimationFrame(callback);
    return () => globalThis.cancelAnimationFrame(id);
  }
  const id = setTimeout(callback, 16);
  return () => clearTimeout(id);
};

export type PairRun = {
  report: MeasuredReport;
  // sha256 of the canonical JSON of the replay's events: the value `npm run eval` publishes.
  digest: string;
  // The recording night's stamps, as the pair read them.
  stamps: RecordingStamps;
  // Tickets the pair replayed, across its passes.
  total: number;
  // How long the replay took in this browser, in milliseconds.
  ms: number;
};

export type RunPairOptions = {
  reader: PackReader;
  policy: PolicyName;
  run: RunName;
  // Called once every file is verified and the pair is planned, before the first ticket replays: the
  // head can name the recording night while the replay runs.
  onReady?: (ready: { stamps: RecordingStamps; total: number }) => void;
  // The series of the tickets settled so far, at most once per animation frame, never per event, and
  // once more at the end with the report's own (Pitfall 4). A pair with a fixed-bank pass has none.
  onFrame?: (series: SeriesPoint[]) => void;
  // Tickets settled so far, at most once per animation frame, and once more at the end.
  onProgress?: (settled: number, total: number) => void;
  // Stops the replay at the next ticket; nothing it made reaches the caller.
  signal?: AbortSignal;
  frame?: Frame;
};

// The files a pair needs: both release documents, both stamps, and for each run the pair depends on
// its progress, and for each recording it replays its records (what recordSetFor names). A frozen
// pair replays its stream phase first, so it needs that run's progress too, even for a policy that
// asks Nano nothing.
function filesFor(policy: PolicyName, run: RunName): string[] {
  const set = recordSetFor(policy, run);
  const records = [...set.device, ...(set.cloud === null ? [] : [set.cloud])].filter(isRunName);
  const phase = run === 'frozen' ? [phaseRunFor(policy)] : [];
  const progress = [...new Set([run, ...phase, ...records])];
  return [
    TICKETS_FILE,
    FROZEN_FILE,
    stampsFile('start'),
    stampsFile('end'),
    ...progress.map(runProgressFile),
    ...records.map(runRecordsFile),
  ];
}

// A release document, parsed. Its bytes already matched the manifest, so a file that is not JSON
// was published broken: the data is not what it should be.
function parseRelease(text: string, file: string): { tickets: LabTicket[] } {
  try {
    return JSON.parse(text) as { tickets: LabTicket[] };
  } catch {
    throw new PackFailure('mismatch', file);
  }
}

export async function runPair(options: RunPairOptions): Promise<PairRun> {
  const { reader, policy, run, signal } = options;
  const files = filesFor(policy, run);
  const texts = new Map(
    await Promise.all(files.map(async (name) => [name, await reader.text(name)] as const)),
  );
  const text = (name: string): string | null => texts.get(name) ?? null;
  const recordings = await createRecordings({
    documents: [
      parseRelease(text(TICKETS_FILE) ?? '', TICKETS_FILE),
      parseRelease(text(FROZEN_FILE) ?? '', FROZEN_FILE),
    ],
    stampsText: (phase) => text(stampsFile(phase)),
    progressText: (name) => (isRunName(name) ? text(runProgressFile(name)) : null),
    recordsText: (name) => (isRunName(name) ? text(runRecordsFile(name)) : null),
  });
  let plan: ReturnType<typeof planPair>;
  try {
    plan = planPair(recordings, policy, run, { kind: 'all' });
  } catch (error) {
    // The release files differ from the stamps' hash: the data is not what was published.
    if (error instanceof RecordingsRefusal && error.message.startsWith('dataset:'))
      throw new ReplayFailure('mismatch', error.message);
    throw new ReplayFailure('error', error instanceof Error ? error.name : 'unknown');
  }
  const total = plan.passes.reduce((sum, pass) => sum + pass.tickets.length, 0);
  const stamps = { start: recordings.stamps('start'), end: recordings.stamps('end') };
  options.onReady?.({ stamps, total });
  const frame = options.frame ?? nextFrame;
  const progress = options.onProgress;
  let settled = 0;
  // The events of every settled ticket, whole tickets only: a frame draws their series.
  const received: TicketEvent[] = [];
  const drawsCurve = options.onFrame !== undefined && plan.passes.length === 1;
  // The frame waiting to report progress, held where the closures below can reach it.
  const pending: { cancel: (() => void) | null } = { cancel: null };
  const flush = () => {
    pending.cancel = null;
    progress?.(settled, total);
    if (drawsCurve) options.onFrame?.(seriesOf(received));
  };
  const channel = createChannelTurn();
  const started = performance.now();
  let result: Awaited<ReturnType<typeof replayPair>>;
  try {
    result = await replayPair(plan, {
      macrotask: channel.turn,
      onTicket: (_ticketId, events) => {
        if (signal?.aborted === true)
          throw new DOMException('The replay was stopped.', 'AbortError');
        settled += 1;
        if (drawsCurve) received.push(...events);
        pending.cancel ??= frame(flush);
      },
    });
  } finally {
    channel.close();
    pending.cancel?.();
  }
  const ms = performance.now() - started;
  performance.measure(`ratchet-lab:${policy}:${run}`, { start: started, duration: ms });
  progress?.(settled, total);
  const report = reportFor(plan, result);
  // The last frame is the report's own series, so the curve ends exactly where the numbers say.
  if (drawsCurve) options.onFrame?.(report.series);
  const drift = driftOf(result, report, plan.run);
  if (drift.length > 0)
    throw new ReplayFailure(result.misses.length > 0 ? 'miss' : 'error', 'the replay drifted');
  return {
    report,
    digest: await eventDigest(result.events),
    stamps,
    total,
    ms,
  };
}

// ---- What a view replays (05-UI-SPEC §11 L5, L8; D-09) ----

// One arm of a view: the pair its sheet and line show, its place in the view, and whether its sheet
// carries the held-out row from the policy's frozen pair.
export type Arm = { policy: PolicyName; run: RunName; role: ArmRole; heldOut: boolean };

// The default comparison, lead first: Ratchet in arrival order against Always cloud and Prefer on
// device (Firebase's PREFER_ON_DEVICE mode, the recorded zero-shot run), all in arrival order.
export const DEFAULT_ARMS: readonly Arm[] = [
  { policy: 'ratchet', run: 'stream', role: 'lead', heldOut: true },
  { policy: 'always-cloud', run: 'stream', role: 'base', heldOut: true },
  { policy: 'firebase-default', run: 'zeroshot', role: 'base', heldOut: true },
];

// The other five, behind "Show the other 5 policies", in the sheets' order. The inattentive agent's
// arm was never run on the held-out tickets.
export const OTHER_ARMS: readonly Arm[] = [
  { policy: 'cascade-no-learning', run: 'zeroshot', role: 'other', heldOut: true },
  { policy: 'bank-no-gates', run: 'stream', role: 'other', heldOut: true },
  { policy: 'vote-only', run: 'stream', role: 'other', heldOut: true },
  { policy: 'ratchet-no-shadow', run: 'stream', role: 'other', heldOut: true },
  { policy: 'inattentive', run: 'inattentive', role: 'other', heldOut: false },
];

// The pair every 300-ticket arm's cloud calls are compared with (05-RESEARCH Q3, finding 1).
export const BASELINE = { policy: 'always-cloud', run: 'stream' } as const satisfies {
  policy: PolicyName;
  run: RunName;
};

// A view's arms, in the sheets' order: the default three (and, asked for, the other five) in arrival
// order; on the shuffled order or the second recording, Ratchet on that run against Ratchet in
// arrival order, its reference. Only recorded pairs are ever named (COVERAGE).
export function viewArms(view: LabView, all: boolean): Arm[] {
  const arms =
    view === 'stream'
      ? [...DEFAULT_ARMS, ...(all ? OTHER_ARMS : [])]
      : [
          { policy: 'ratchet', run: view, role: 'lead', heldOut: false } as const,
          { policy: 'ratchet', run: 'stream', role: 'reference', heldOut: false } as const,
        ];
  return arms.filter((arm) => isCovered(arm.policy, arm.run));
}

export type PairName = { policy: PolicyName; run: RunName };

export const pairKey = ({ policy, run }: PairName): string => `${policy}|${run}`;

// The pairs a view replays, one at a time in this order (§11 L8): its arms lead first, then the
// held-out pairs their last rows need, then Always cloud in arrival order when the view doesn't show
// it, since every arm's cloud calls are compared with it. Each pair once, and only recorded ones.
export function viewPairs(view: LabView, all: boolean): PairName[] {
  const arms = viewArms(view, all);
  const order = (group: readonly Arm[]): PairName[] => [
    ...group.map(({ policy, run }) => ({ policy, run })),
    ...group.filter((arm) => arm.heldOut).map(({ policy }) => ({ policy, run: 'frozen' as const })),
  ];
  const pairs = [
    ...order(arms.filter((arm) => arm.role !== 'other')),
    ...order(arms.filter((arm) => arm.role === 'other')),
    BASELINE,
  ];
  const seen = new Set<string>();
  return pairs.filter((pair) => {
    const key = pairKey(pair);
    if (seen.has(key) || !isCovered(pair.policy, pair.run)) return false;
    seen.add(key);
    return true;
  });
}

// ---- The URL (05-UI-SPEC §7.1) ----

// The run and the other five a page was opened with: ?run=shuffled or ?run=second, and ?all=1 in
// arrival order only. Any other value reads as arrival order, the default view.
export function viewFromSearch(search: string): { view: LabView; all: boolean } {
  const query = new URLSearchParams(search);
  const run = query.get('run');
  const view: LabView =
    run === 'shuffled' ? 'shuffled' : run === 'second' ? 'stream-repeat' : 'stream';
  return { view, all: view === 'stream' && query.get('all') === '1' };
}

// The query that keeps the URL in step with the controls, keeping every other parameter (the panel
// hint among them).
export function searchFor(search: string, view: LabView, all: boolean): string {
  const query = new URLSearchParams(search);
  query.delete('run');
  query.delete('all');
  if (view === 'shuffled') query.set('run', 'shuffled');
  if (view === 'stream-repeat') query.set('run', 'second');
  if (view === 'stream' && all) query.set('all', '1');
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}
