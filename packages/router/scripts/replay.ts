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
// The index loads every router module, so the smoke step proves all of them run under plain Node.
import {
  attentiveAgent,
  type FieldGroup,
  type LabRecords,
  type LabRunOptions,
  type LabTicket,
  type RecordingRecord,
  type RouterConfig,
  type TicketEvent,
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

async function main(args: readonly string[]): Promise<number> {
  if (args.length === 1 && args[0] === '--self-test') return selfTest();
  console.error('usage: node packages/router/scripts/replay.ts --self-test');
  return 2;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
