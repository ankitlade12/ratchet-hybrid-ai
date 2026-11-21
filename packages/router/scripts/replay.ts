// The replay CLI (D-45, LAB-02). It imports the router by relative .ts paths only, so it runs under
// plain Node 24 type stripping with no build step.
//
//   node packages/router/scripts/replay.ts --self-test
//
// --self-test replays the one-ticket fixture make-selftest.ts writes (spike dev ticket T001) through
// createLabRun with the recorded adapter, and checks the event stream. `npm run verify` runs it as
// smoke:replay, because Vitest compiles TypeScript itself and would hide a syntax that plain Node
// refuses (research Pitfall 7). Plan 02-16 adds --smoke-replay, and plan 02-18 --policy and --run.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  parseRecords,
  type RecordingRecord,
  type RouterConfig,
  recordingKey,
  sha256Hex,
  type TicketEvent,
  ticketText,
} from '../src/index.ts';
import { createLabRun, type LabRun } from '../src/lab/lab-root.ts';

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

export type RecordSet = { device: string[]; cloud: string | null };

// Not implemented yet: plan 02-18 Task 2 writes the tests first.
export function recordSetFor(_policy: string, _run: string): RecordSet {
  return { device: [], cloud: null };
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
  io.error('usage: node packages/router/scripts/replay.ts --self-test');
  return 2;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
