// A replay never writes team metrics (D-28, SC2): the Phase 2 self-test replay runs here, with the
// Firestore emulator up and reachable, and afterwards the database holds no document at all. The
// lab's composition root has no recorder, outbox or flusher, and tests/repo/metrics-isolation.test.ts
// keeps it that way; this case proves the outcome. The run mirrors `replay.ts --self-test` (its
// fixture, configuration, seed, agent and version keys) without importing the replay CLI.
import { readFileSync } from 'node:fs';
import {
  attentiveAgent,
  createLabRun,
  type FieldGroup,
  type LabTicket,
  type RecordingRecord,
  type RouterConfig,
} from '@ratchet/router';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearData, closeClients, groupCount } from './helpers.ts';

const FIXTURE = new URL(
  '../../packages/router/test/fixtures/selftest/selftest.json',
  import.meta.url,
);
const CONFIG: RouterConfig = {
  name: 'self-test',
  retrieval: true,
  gates: { trust: true, vote: true, validity: true },
  shadow: true,
  answerer: 'model',
  route: 'device-first',
};
const VERSION_KEYS: Record<FieldGroup, string> = {
  triage: 'self-test-triage',
  urgency: 'self-test-urgency',
  draft: 'self-test-draft',
};

type Fixture = { ticket: LabTicket; device: RecordingRecord[]; cloud: RecordingRecord[] };

beforeAll(async () => {
  await clearData();
});
afterAll(async () => {
  await closeClients();
});

describe('the self-test replay with the emulator up', () => {
  it('runs as `replay.ts --self-test` does, and leaves zero documents under teams', async () => {
    expect(process.env.FIRESTORE_EMULATOR_HOST, 'the emulator is up').toMatch(/:\d+$/);
    const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Fixture;
    const byKey = (records: RecordingRecord[]) => new Map(records.map((r) => [r.key, r]));
    const events = await createLabRun({
      tickets: [fixture.ticket],
      config: CONFIG,
      agent: attentiveAgent,
      records: { device: byKey(fixture.device), cloud: byKey(fixture.cloud) },
      seed: 1,
      versionKeys: VERSION_KEYS,
    }).run();
    // The replay itself ran through: an answer, its review and its bank example, no bug.
    expect(events.some((event) => event.type === 'error.bug')).toBe(false);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(['received', 'answer', 'finalized', 'bank.changed']),
    );
    // Every collection the rules let a client write, counted across every team.
    for (const collection of [
      'teams',
      'members',
      'hours',
      'hourDetail',
      'clients',
      'policy',
      'users',
      'invites',
    ]) {
      expect(await groupCount(collection), collection).toBe(0);
    }
  });
});
