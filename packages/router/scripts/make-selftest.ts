// Writes the self-test fixture, packages/router/test/fixtures/selftest/selftest.json: spike dev ticket
// T001 with one record for every request the self-test's lab run makes, keyed by recordingKey (D-41).
//
//   node packages/router/scripts/make-selftest.ts
//
// It runs replay.ts's own self-test lab run with an answer oracle in place of the recorded adapter.
// The oracle answers each request from the spike's outputs for T001, records the answer under the
// request's key, and replays it through the recorded adapter, so the generating run is the
// self-test's own replay:
// - a device triage gets answerJson of nano3goldV2 in three chunks at 3300, 4200 and 4700 ms,
//   with the category complete in the first (on_device);
// - a cloud triage gets answerJson of cloudV2 in two chunks at 900 and 2000 ms (in_cloud);
// - any other cloud task (plan 02-13's urgency_check) gets {"urgency":<cloudV2's urgency>} in one
//   chunk at 1500 ms (in_cloud);
// - every record finishes with STOP, carries no usage (the spike recorded none), and is stamped
//   with the time the spike's follow-up run finished, so an unchanged run rewrites the same bytes.
// Any later change to prompts or requests makes the self-test report a RecordingMiss; the fix is
// to run this script again and commit the fixture.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  answerJson,
  cleanTicket,
  createRecordedAdapter,
  type LabTicket,
  type ModelAdapter,
  type ModelRequest,
  RecordingMiss,
  type RecordingRecord,
  sha256Hex,
  type Tier,
  type TriageAnswer,
  ticketText,
  type VirtualClock,
} from '../src/index.ts';
import { SELF_TEST_FIXTURE, type SelfTestFixture, selfTestFailure, selfTestRun } from './replay.ts';

const TICKET_ID = 'T001';
const SPIKE = new URL('../test/fixtures/spike-001/', import.meta.url);

type SpikeTicket = LabTicket & Record<string, unknown>;
type SpikeAnswer = { ok: boolean; answer: TriageAnswer };
type SpikeRecord = { id: string; nano3goldV2: SpikeAnswer; cloudV2: SpikeAnswer };
type Reply = {
  text: string;
  times: readonly number[];
  source: 'on_device' | 'in_cloud';
  categoryMs: number | null;
};

function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, SPIKE), 'utf8')) as T;
}

// The answer's JSON split at member boundaries, one chunk per time: the category completes in the
// first chunk, and a third chunk starts at the product.
function chunksOf(text: string, times: readonly number[]): RecordingRecord['chunks'] {
  const cuts = [',"urgency":', ',"product":'].slice(0, times.length - 1).map((member) => {
    const at = text.indexOf(member);
    if (at === -1) throw new Error(`make-selftest: ${member} is not in ${text}`);
    return at + 1;
  });
  const bounds = [0, ...cuts, text.length];
  return times.map((atMs, index) => ({
    atMs,
    delta: text.slice(bounds[index], bounds[index + 1]),
  }));
}

async function main(): Promise<number> {
  const spike = readJson<{ tickets: SpikeTicket[] }>('tickets.json').tickets.find(
    (candidate) => candidate.id === TICKET_ID,
  );
  const followup = readJson<{ meta: { finishedAt: string }; records: SpikeRecord[] }>(
    'followup-latest.json',
  );
  const outputs = followup.records.find((record) => record.id === TICKET_ID);
  if (spike === undefined || outputs === undefined) {
    throw new Error(`make-selftest: ${TICKET_ID} is missing from the spike fixture`);
  }
  if (!outputs.nano3goldV2.ok || !outputs.cloudV2.ok) {
    throw new Error(`make-selftest: ${TICKET_ID} has no successful nano3goldV2 and cloudV2 answer`);
  }
  const ticket: LabTicket = {
    id: spike.id,
    subject: spike.subject,
    body: spike.body,
    gold: spike.gold,
  };
  const device = outputs.nano3goldV2.answer;
  const cloud = outputs.cloudV2.answer;
  const cleanedHash = await sha256Hex(cleanTicket(ticketText(ticket.subject, ticket.body)));

  function replyTo(request: ModelRequest): Reply {
    if (request.tier === 'device' && request.task === 'triage') {
      return {
        text: answerJson(device),
        times: [3300, 4200, 4700],
        source: 'on_device',
        categoryMs: 3300,
      };
    }
    if (request.tier === 'cloud' && request.task === 'triage') {
      return { text: answerJson(cloud), times: [900, 2000], source: 'in_cloud', categoryMs: 900 };
    }
    if (request.tier === 'cloud') {
      const text = JSON.stringify({ urgency: cloud.urgency });
      return { text, times: [1500], source: 'in_cloud', categoryMs: null };
    }
    throw new Error(`make-selftest: the oracle has no answer for a device ${request.task} request`);
  }

  function recordFor(request: ModelRequest, key: string): RecordingRecord {
    const reply = replyTo(request);
    return {
      v: 1,
      key,
      run: 'selftest',
      task: request.task,
      tier: request.tier,
      modelId: request.modelId,
      schemaVersion: request.schemaVersion,
      promptHash: request.promptHash,
      text: reply.text,
      chunks: chunksOf(reply.text, reply.times),
      firstChunkMs: reply.times[0] ?? null,
      categoryMs: reply.categoryMs,
      doneMs: reply.times.at(-1) ?? 0,
      inferenceSource: reply.source,
      finishReason: 'STOP',
      usage: null,
      error: null,
      cleanedHash,
      at: followup.meta.finishedAt,
    };
  }

  // The recorded adapter computes each request's key; a miss is answered once by the oracle,
  // filed under that key, and the request is replayed from the new record.
  const captured: Record<Tier, Map<string, RecordingRecord>> = {
    device: new Map(),
    cloud: new Map(),
  };
  const oracle = (clock: VirtualClock): ModelAdapter => {
    const replay = createRecordedAdapter({ ...captured, clock });
    return {
      kind: 'recorded',
      availability: () => replay.availability(),
      async generate(request, io) {
        try {
          return await replay.generate(request, io);
        } catch (error) {
          if (!(error instanceof RecordingMiss)) throw error;
          captured[request.tier].set(error.key, recordFor(request, error.key));
          return replay.generate(request, io);
        }
      },
    };
  };

  const events = await selfTestRun(ticket, { device: new Map(), cloud: new Map() }, oracle).run();
  const failure = selfTestFailure(events);
  if (failure !== null) {
    console.error(
      `make-selftest: the generating run fails the self-test, nothing written: ${failure}`,
    );
    return 1;
  }
  const fixture: SelfTestFixture = {
    ticket,
    device: [...captured.device.values()],
    cloud: [...captured.cloud.values()],
  };
  mkdirSync(new URL('.', SELF_TEST_FIXTURE), { recursive: true });
  writeFileSync(SELF_TEST_FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(
    `make-selftest: wrote ${fileURLToPath(SELF_TEST_FIXTURE)}: ${fixture.device.length} device and ${fixture.cloud.length} cloud records from a run of ${events.length} events`,
  );
  return 0;
}

process.exitCode = await main();
