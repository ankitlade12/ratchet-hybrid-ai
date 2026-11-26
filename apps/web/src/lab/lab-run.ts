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
  isRunName,
  type LabTicket,
  type MeasuredReport,
  type PolicyName,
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
import type { RecordingStamps } from './lab-text.ts';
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
// its progress, and for each recording it replays its records (what recordSetFor names).
function filesFor(policy: PolicyName, run: RunName): string[] {
  const set = recordSetFor(policy, run);
  const records = [...set.device, ...(set.cloud === null ? [] : [set.cloud])].filter(isRunName);
  const progress = [...new Set([run, ...records])];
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
