// A complete synthetic recordings directory (plan 02-18): the seven runs recorded the way the
// overnight harness records them (apps/web/src/dev/record.ts and recording-tee.ts), with an answer
// oracle in place of Nano and the teacher. The oracle's records take the self-test fixture's chunk
// timings: a device triage answers the ticket's gold label at the fixture's device times, a cloud
// triage answers at its cloud times, and a cue check answers the gold urgency at 1,500 ms, as
// make-selftest.ts does. The teacher errs on every other ticket (a wrong category), so the
// inattentive agent draws, and its labels, and therefore its later prompts, depend on the seed.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  answerJson,
  canonicalJson,
  cleanTicket,
  cloudTriageRequest,
  createLabRun,
  createRecordedAdapter,
  cueCheckRequest,
  cueFires,
  type FieldGroup,
  LAB_POLICY,
  type LabTicket,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type PolicyName,
  type RecordingRecord,
  recordingKey,
  sha256Hex,
  type TriageAnswer,
  ticketText,
  type VirtualClock,
} from '../src/index.ts';

export const RIG_SEED = 424242;
export const RIG_SHUFFLE_SEED = 20261117;
export const RIG_VERSION_KEYS: Record<FieldGroup, string> = {
  triage: 'rig-triage',
  urgency: 'rig-urgency',
  draft: 'rig-draft',
};
// R002, R004, R005 and R006 fire the cue lexicon, and so does F04.
export const RIG_STREAM = ['R001', 'R002', 'R003', 'R004', 'R005', 'R006', 'R007', 'R008'];
export const RIG_FROZEN = ['F01', 'F02', 'F03', 'F04'];
export const RIG_SHUFFLED = [...RIG_STREAM].reverse();
export const RIG_CHROME = '157.0.8103.79';
export const RIG_NANO = '2025.8.8.1141';

type Fixture = { device: RecordingRecord[]; cloud: RecordingRecord[] };
const FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/selftest/selftest.json', import.meta.url), 'utf8'),
) as Fixture;
const DATASETS = new URL('../../../apps/web/public/datasets/', import.meta.url);

function timesOf(record: RecordingRecord | undefined): number[] {
  const times = record?.chunks.map((chunk) => chunk.atMs) ?? [];
  if (times.length === 0) throw new Error('recordings-rig: the self-test fixture has no chunks');
  return times;
}
const DEVICE_TIMES = timesOf(FIXTURE.device[0]);
const CLOUD_TIMES = timesOf(FIXTURE.cloud[0]);
const CUE_TIMES = [1500];

export function rigDocuments(): { tickets: LabTicket[] }[] {
  return ['ratchet-tickets-300.json', 'frozen-30.json'].map(
    (name) => JSON.parse(readFileSync(new URL(name, DATASETS), 'utf8')) as { tickets: LabTicket[] },
  );
}

function teacher(ticket: LabTicket, index: number): TriageAnswer {
  if (index % 2 === 0) return ticket.gold;
  const category =
    ticket.gold.category === 'product_question' ? 'shipping_delay' : 'product_question';
  return { ...ticket.gold, category };
}

async function oracleRecord(
  request: ModelRequest,
  run: string,
  text: string,
  times: readonly number[],
  ticket: LabTicket,
): Promise<RecordingRecord> {
  const first = times[0] ?? 0;
  return {
    v: 1,
    key: await recordingKey(request),
    run,
    task: request.task,
    tier: request.tier,
    modelId: request.modelId,
    schemaVersion: request.schemaVersion,
    promptHash: request.promptHash,
    text,
    chunks: [{ atMs: first, delta: text }],
    firstChunkMs: first,
    categoryMs: request.task === 'triage' ? first : null,
    doneMs: times.at(-1) ?? first,
    inferenceSource: request.tier === 'device' ? 'on_device' : 'in_cloud',
    finishReason: 'STOP',
    usage: null,
    error: null,
    cleanedHash: await sha256Hex(cleanTicket(ticketText(ticket.subject, ticket.body))),
    at: '2026-11-21T22:30:10.000Z',
  };
}

type TeeState = {
  run: string;
  own: Map<string, RecordingRecord>;
  device: Map<string, RecordingRecord>;
  cloud: Map<string, RecordingRecord>;
  cloudMode: 'off' | 'recorded';
  live: () => boolean;
  byId: ReadonlyMap<string, LabTicket>;
};

// recording-tee.ts with the oracle in place of the live adapter: the cloud is off or replayed
// from the cloud run, and a device key not yet recorded is recorded once, then replayed.
function oracleTee(state: TeeState): (clock: VirtualClock) => ModelAdapter {
  return (clock) => {
    const recorded = createRecordedAdapter({ device: state.device, cloud: state.cloud, clock });
    return {
      kind: 'recorded',
      availability: async () => 'available',
      async generate(request, io) {
        if (request.tier === 'cloud') {
          if (state.cloudMode === 'off')
            throw new ModelCallError({
              tier: 'cloud',
              name: 'CloudOff',
              message: 'cloud off for this run',
            });
          return recorded.generate(request, io);
        }
        const fill = (async () => {
          const key = await recordingKey(request);
          const ticket = state.byId.get(request.ticketId);
          if (state.device.has(key) || !state.live() || ticket === undefined) return;
          const record = await oracleRecord(
            request,
            state.run,
            answerJson(ticket.gold),
            DEVICE_TIMES,
            ticket,
          );
          state.own.set(key, record);
          state.device.set(key, record);
        })();
        clock.hold(fill);
        await fill;
        return recorded.generate(request, io);
      },
    };
  };
}

function refuseBugs(run: string, events: readonly { type: string }[]): void {
  if (events.some((event) => event.type === 'error.bug'))
    throw new Error(`recordings-rig: the ${run} recording run raised error.bug`);
}

async function deviceRun(options: {
  run: string;
  policy: PolicyName;
  tickets: readonly LabTicket[];
  cloud: Map<string, RecordingRecord> | null;
  byId: ReadonlyMap<string, LabTicket>;
}): Promise<Map<string, RecordingRecord>> {
  const own = new Map<string, RecordingRecord>();
  const cloud = options.cloud ?? new Map<string, RecordingRecord>();
  const device = new Map<string, RecordingRecord>();
  const lab = createLabRun({
    tickets: options.tickets,
    policy: options.policy,
    records: { device, cloud },
    seed: RIG_SEED,
    versionKeys: RIG_VERSION_KEYS,
    makeAdapter: oracleTee({
      run: options.run,
      own,
      device,
      cloud,
      cloudMode: options.cloud === null ? 'off' : 'recorded',
      live: () => true,
      byId: options.byId,
    }),
  });
  refuseBugs(options.run, await lab.run());
  return own;
}

// The frozen run: rebuild the stream bank from the stream records alone, then the fixed-bank
// ratchet pass and an independent fixed-bank firebase-default pass, both recording.
async function frozenRun(
  stream: readonly LabTicket[],
  frozen: readonly LabTicket[],
  streamRecords: ReadonlyMap<string, RecordingRecord>,
  byId: ReadonlyMap<string, LabTicket>,
): Promise<Map<string, RecordingRecord>> {
  const own = new Map<string, RecordingRecord>();
  const device = new Map(streamRecords);
  const cloud = new Map<string, RecordingRecord>();
  let rebuilding = true;
  const state: TeeState = {
    run: 'frozen',
    own,
    device,
    cloud,
    cloudMode: 'off',
    live: () => !rebuilding,
    byId,
  };
  const make = (policy: PolicyName) =>
    createLabRun({
      tickets: frozen,
      policy,
      records: { device, cloud },
      seed: RIG_SEED,
      versionKeys: RIG_VERSION_KEYS,
      makeAdapter: oracleTee(state),
    });
  const lab = make('ratchet');
  refuseBugs('frozen rebuild', await lab.run(stream));
  rebuilding = false;
  refuseBugs('frozen', await lab.run(frozen, { fixedBank: true }));
  refuseBugs('frozen zero-shot', await make('firebase-default').run(frozen, { fixedBank: true }));
  return own;
}

// The cloud run records each ticket's canonical requests: its triage and, when the cue fires, its
// urgency check (run-plan.ts cloudRequestsFor).
async function cloudRun(tickets: readonly LabTicket[]): Promise<Map<string, RecordingRecord>> {
  const records = new Map<string, RecordingRecord>();
  for (const [index, ticket] of tickets.entries()) {
    const cleaned = cleanTicket(ticketText(ticket.subject, ticket.body));
    const triage = await cloudTriageRequest(ticket.id, cleaned, LAB_POLICY, sha256Hex);
    const answer = answerJson(teacher(ticket, index));
    const record = await oracleRecord(triage, 'cloud', answer, CLOUD_TIMES, ticket);
    records.set(record.key, record);
    if (cueFires(cleaned)) {
      const cue = await cueCheckRequest(ticket.id, cleaned, LAB_POLICY, sha256Hex);
      const text = JSON.stringify({ urgency: ticket.gold.urgency });
      const check = await oracleRecord(cue, 'cloud', text, CUE_TIMES, ticket);
      records.set(check.key, check);
    }
  }
  return records;
}

function writeRun(
  root: string,
  run: string,
  policy: PolicyName,
  ticketIds: readonly string[],
  records: ReadonlyMap<string, RecordingRecord>,
): void {
  mkdirSync(join(root, run), { recursive: true });
  const lines = [...records.values()].map((record) => `${JSON.stringify(record)}\n`).join('');
  writeFileSync(join(root, run, 'records.jsonl'), lines);
  const at = '2026-11-21T22:30:09.841Z';
  writeFileSync(
    join(root, run, 'progress.json'),
    `${JSON.stringify(
      {
        run,
        policy,
        ticketIds,
        done: ticketIds.length,
        total: ticketIds.length,
        complete: true,
        stopped: null,
        startedAt: at,
        updatedAt: at,
        chrome: 'Google Chrome 157',
        versionKeys: RIG_VERSION_KEYS,
        promptVersion: 'rig',
        seed: RIG_SEED,
        spendUsd: 0,
        shuffleSeed: RIG_SHUFFLE_SEED,
        starts: [{ at, done: 0 }],
      },
      null,
      2,
    )}\n`,
  );
}

// Writes the seven runs and both stamps into root, and returns each run's record count.
export async function writeRigRecordings(root: string): Promise<Record<string, number>> {
  const documents = rigDocuments();
  const byId = new Map(
    documents.flatMap((document) => document.tickets).map((ticket) => [ticket.id, ticket]),
  );
  const pick = (ids: readonly string[]) =>
    ids.map((id) => {
      const ticket = byId.get(id);
      if (ticket === undefined) throw new Error(`recordings-rig: ${id} is not in the dataset`);
      return ticket;
    });
  const stream = pick(RIG_STREAM);
  const frozen = pick(RIG_FROZEN);
  const cloud = await cloudRun([...stream, ...frozen]);
  const streamRecords = await deviceRun({
    run: 'stream',
    policy: 'ratchet',
    tickets: stream,
    cloud: null,
    byId,
  });
  const runs: [string, PolicyName, string[], Map<string, RecordingRecord>][] = [
    ['stream', 'ratchet', RIG_STREAM, streamRecords],
    ['cloud', 'always-cloud', [...RIG_STREAM, ...RIG_FROZEN], cloud],
    [
      'frozen',
      'ratchet',
      [...RIG_FROZEN, ...RIG_FROZEN],
      await frozenRun(stream, frozen, streamRecords, byId),
    ],
    [
      'zeroshot',
      'firebase-default',
      RIG_STREAM,
      await deviceRun({
        run: 'zeroshot',
        policy: 'firebase-default',
        tickets: stream,
        cloud: null,
        byId,
      }),
    ],
    [
      'shuffled',
      'ratchet',
      RIG_SHUFFLED,
      await deviceRun({
        run: 'shuffled',
        policy: 'ratchet',
        tickets: pick(RIG_SHUFFLED),
        cloud: null,
        byId,
      }),
    ],
    [
      'stream-repeat',
      'ratchet',
      RIG_STREAM,
      await deviceRun({
        run: 'stream-repeat',
        policy: 'ratchet',
        tickets: stream,
        cloud: null,
        byId,
      }),
    ],
    [
      'inattentive',
      'inattentive',
      RIG_STREAM,
      await deviceRun({ run: 'inattentive', policy: 'inattentive', tickets: stream, cloud, byId }),
    ],
  ];
  for (const [run, policy, ids, records] of runs) writeRun(root, run, policy, ids, records);
  const stamps = {
    chrome: RIG_CHROME,
    brand: 'Google Chrome',
    firebase: '13.3.0',
    lockHash: 'c'.repeat(64),
    datasetHash: await sha256Hex(canonicalJson(documents)),
    nano: [{ version: RIG_NANO, baseModel: { name: 'v3Nano', version: '2025.06.30.1229' } }],
  };
  for (const phase of ['start', 'end'])
    writeFileSync(
      join(root, `stamps-${phase}.json`),
      `${JSON.stringify({ at: '2026-11-21T22:30:07.416Z', ...stamps }, null, 2)}\n`,
    );
  return Object.fromEntries(runs.map(([run, , , records]) => [run, records.size]));
}
