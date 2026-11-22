import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { MIN_DWELL_MS } from '../src/core/finalize.ts';
import type { TicketEvent } from '../src/events.ts';
import type { LabTicket } from '../src/lab/agents.ts';
import { createLabRun } from '../src/lab/lab-root.ts';
import {
  type CapturedError,
  type FieldGroup,
  type FinalizeReason,
  ModelCallError,
  type ModelRequest,
  type RecordingRecord,
  type TriageInput,
} from '../src/ports.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import { canonicalJson, sha256Hex } from '../src/recording.ts';
import { POLICIES, POLICY_NAMES } from '../src/runtime/policies.ts';
import { checkRig, label } from './check-rig.ts';
import { policyRig } from './policy-rig.ts';

// The Phase 2 golden digest (D-07). Every event stream below was recorded on the untouched Phase 2
// router, before Phase 3 changed any router code, and each later router change must leave every
// stream byte-identical. A stream's digest is sha256Hex(canonicalJson(events)), so a changed,
// added, dropped or reordered event fails the test, which names each stream that differs.
//
// Re-record only when a change is meant to alter Phase 2 behavior:
//   RATCHET_GOLDEN_WRITE=1 npx vitest run --project router packages/router/test/phase2-golden.test.ts

const GOLDEN = new URL('./fixtures/phase2-golden.json', import.meta.url);

// One stream's digest.
const digest = (events: readonly TicketEvent[]) => sha256Hex(canonicalJson(events));

// selftest/<policy>: the lab run `replay.ts --self-test` performs over its one-ticket fixture, with
// the same seed and version keys, once under each policy preset. The script is mirrored here, never
// imported.
const SELFTEST_FIXTURE = new URL('./fixtures/selftest/selftest.json', import.meta.url);
const SELFTEST_SEED = 1;
const SELFTEST_VERSION_KEYS: Record<FieldGroup, string> = {
  triage: 'self-test-triage',
  urgency: 'self-test-urgency',
  draft: 'self-test-draft',
};

async function selftestStreams(): Promise<[string, TicketEvent[]][]> {
  const fixture = JSON.parse(readFileSync(SELFTEST_FIXTURE, 'utf8')) as {
    ticket: LabTicket;
    device: RecordingRecord[];
    cloud: RecordingRecord[];
  };
  const byKey = (records: RecordingRecord[]) => new Map(records.map((r) => [r.key, r]));
  const streams: [string, TicketEvent[]][] = [];
  for (const policy of POLICY_NAMES) {
    const run = createLabRun({
      tickets: [fixture.ticket],
      policy,
      records: { device: byKey(fixture.device), cloud: byKey(fixture.cloud) },
      seed: SELFTEST_SEED,
      versionKeys: SELFTEST_VERSION_KEYS,
    });
    streams.push([`selftest/${policy}`, await run.run()]);
  }
  return streams;
}

// rig/<scenario>/<policy>/<cold|warm>: a fixed scenario table through policyRig, under every policy
// preset, with an empty store (cold) and with 30 agreeing outcomes and examples seeded (warm). The
// plain ticket's cold run is the cloud route and its warm run the verified local answer. The cue
// text holds "charged twice" while the rig's answer has medium urgency, so the cue check runs.
type PolicyRig = ReturnType<typeof policyRig>;
type RigOptions = NonNullable<Parameters<typeof policyRig>[1]>;
type Scenario = {
  options?: (rig: () => PolicyRig) => Omit<RigOptions, 'warm'>;
  drive: (r: PolicyRig) => Promise<void>;
};

const CUE_TEXT = 'Refund please, I was charged twice';
const GOLD: TriageAnswer = { ...label, category: 'damaged_item', urgency: 'high' };
// The rig's rng draw: below the 0.2 shadow rate a verified local answer gets a shadow check.
const SHADOW = () => 0.1;
const NO_SHADOW = () => 0.9;
const cloudError = (status: number): CapturedError => ({
  tier: 'cloud',
  name: 'FirebaseError',
  code: 'fetch-error',
  status,
  message: 'synthetic',
});

// The rig's own default answer, for adapters that change only one tier's behavior.
function answer(request: ModelRequest, text?: string) {
  return {
    text: text ?? (request.task === 'urgency_check' ? '{"urgency":"high"}' : JSON.stringify(label)),
    source: request.tier === 'device' ? ('on_device' as const) : ('in_cloud' as const),
    latencyMs: 1,
    firstTextMs: 1,
    finishReason: 'STOP',
    usage: null,
  };
}

// A rig whose device or cloud tier waits or throws before answering.
function adapter(
  tier: 'device' | 'cloud',
  behave: { waitMs?: number; error?: CapturedError; draw?: () => number },
): Scenario['options'] {
  return (rig) => ({
    draw: behave.draw ?? NO_SHADOW,
    generate: async (request: ModelRequest) => {
      if (request.tier === tier) {
        if (behave.waitMs !== undefined) await rig().clock.sleep(behave.waitMs);
        if (behave.error !== undefined) throw new ModelCallError(behave.error);
      }
      return answer(request);
    },
  });
}

type Flow = {
  input?: Partial<TriageInput>;
  reason?: FinalizeReason;
  waitMs?: number;
  final?: TriageAnswer;
  beforeChecks?: boolean;
  revisions?: Partial<TriageInput>[];
};

// Triage (and any later revisions), run the queued checks, then the agent's decision after waitMs.
async function flow(r: PolicyRig, f: Flow = {}) {
  let shown = await r.triage(f.input);
  for (const revision of f.revisions ?? []) shown = await r.triage({ ...f.input, ...revision });
  const decide = async () => {
    if (f.reason === undefined) return;
    await r.clock.runUntil(r.clock.sleep(f.waitMs ?? MIN_DWELL_MS + 1000));
    await r.clock.runUntil(
      r.router.finalize(
        'T',
        {
          label: f.final ?? shown.answer ?? label,
          reason: f.reason,
          at: r.clock.now(),
          urgencyChanged: f.final !== undefined && f.final.urgency !== shown.answer?.urgency,
        },
        r.sink,
      ),
    );
  };
  if (f.beforeChecks) await decide();
  await r.drain();
  if (!f.beforeChecks) await decide();
  await r.clock.runUntil(r.router.laneIdle());
}

const SCENARIOS: Record<string, Scenario> = {
  confirmed: {
    options: () => ({ draw: NO_SHADOW }),
    drive: (r) => flow(r, { reason: 'confirmed' }),
  },
  corrected: {
    options: () => ({ draw: NO_SHADOW }),
    drive: (r) => flow(r, { reason: 'corrected', final: GOLD }),
  },
  'copied-after-dwell': {
    options: () => ({ draw: NO_SHADOW }),
    drive: (r) => flow(r, { reason: 'copied', waitMs: MIN_DWELL_MS + 1000 }),
  },
  'early-copy': {
    options: () => ({ draw: NO_SHADOW }),
    drive: (r) => flow(r, { reason: 'copied', waitMs: MIN_DWELL_MS - 1 }),
  },
  'finalize-before-checks': {
    options: () => ({ draw: NO_SHADOW }),
    drive: (r) => flow(r, { input: { text: CUE_TEXT }, reason: 'confirmed', beforeChecks: true }),
  },
  'cue-below-high': {
    options: () => ({ draw: NO_SHADOW }),
    drive: (r) => flow(r, { input: { text: CUE_TEXT }, reason: 'confirmed' }),
  },
  'shadow-sample': {
    options: () => ({ draw: SHADOW }),
    drive: (r) => flow(r, { reason: 'confirmed' }),
  },
  // No answer at all: the device output is invalid and the cloud is rate limited.
  deferred: {
    options: (rig) => ({
      draw: NO_SHADOW,
      generate: async (request: ModelRequest) => {
        if (request.tier === 'device') return answer(request, '{broken');
        await rig().clock.sleep(1);
        throw new ModelCallError(cloudError(429));
      },
    }),
    drive: (r) => flow(r),
  },
  'local-only': {
    options: () => ({ draw: NO_SHADOW }),
    drive: (r) => flow(r, { input: { localOnly: true, text: CUE_TEXT }, reason: 'confirmed' }),
  },
  // Made private by a later revision, then a stale caller asks for the cloud again.
  'private-revision': {
    options: () => ({ draw: SHADOW }),
    drive: (r) =>
      flow(r, {
        input: { text: CUE_TEXT },
        revisions: [{ localOnly: true }, { localOnly: false }],
        reason: 'confirmed',
      }),
  },
  watchdog: {
    options: adapter('device', { waitMs: 25000 }),
    drive: (r) => flow(r, { reason: 'confirmed' }),
  },
  // A cold rig meets the failing cloud on its route; a warm one answers locally and meets it on the
  // shadow check.
  'cloud-429': {
    options: adapter('cloud', { error: cloudError(429), draw: SHADOW }),
    drive: (r) => flow(r, { reason: 'confirmed' }),
  },
  'cloud-402': {
    options: adapter('cloud', { error: cloudError(402), draw: SHADOW }),
    drive: (r) => flow(r, { reason: 'confirmed' }),
  },
  // Past the 8 s cloud deadline.
  'cloud-timeout': {
    options: adapter('cloud', { waitMs: 9000, draw: SHADOW }),
    drive: (r) => flow(r, { reason: 'confirmed' }),
  },
};

async function rigStreams(): Promise<[string, TicketEvent[]][]> {
  const streams: [string, TicketEvent[]][] = [];
  for (const [scenario, { options, drive }] of Object.entries(SCENARIOS)) {
    for (const policy of POLICY_NAMES) {
      for (const warm of [false, true]) {
        let built: PolicyRig | undefined;
        const rig = () => {
          if (built === undefined) throw new Error('the rig is not built yet');
          return built;
        };
        built = policyRig(POLICIES[policy].config, { ...options?.(rig), warm });
        await built.prepare();
        await drive(built);
        streams.push([`rig/${scenario}/${policy}/${warm ? 'warm' : 'cold'}`, built.events]);
      }
    }
  }
  return streams;
}

// rig/check/<scenario>: the cue and shadow checks through checkRig, which answers locally.
const CHECKS: Record<string, { options: Parameters<typeof checkRig>[0]; text: string }> = {
  'cue-raised': { options: {}, text: CUE_TEXT },
  'cue-kept': { options: { cloudText: '{"urgency":"medium"}' }, text: CUE_TEXT },
  'cue-429': { options: { error: cloudError(429) }, text: CUE_TEXT },
  'shadow-agree': { options: { shadow: true }, text: 'Refund please' },
  'shadow-disagree': {
    options: { shadow: true, cloudText: JSON.stringify(GOLD) },
    text: 'Refund please',
  },
};

async function checkStreams(): Promise<[string, TicketEvent[]][]> {
  const streams: [string, TicketEvent[]][] = [];
  for (const [scenario, { options, text }] of Object.entries(CHECKS)) {
    const r = checkRig(options);
    await r.triage({ text });
    await r.drain();
    await r.clock.runUntil(r.router.laneIdle());
    streams.push([`rig/check/${scenario}`, r.events]);
  }
  return streams;
}

const sortedObject = (entries: [string, string][]) =>
  Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

test('every Phase 2 event stream matches its golden digest', { timeout: 120_000 }, async () => {
  const streams = [
    ...(await selftestStreams()),
    ...(await rigStreams()),
    ...(await checkStreams()),
  ];
  const digests = sortedObject(
    await Promise.all(
      streams.map(
        async ([name, events]): Promise<[string, string]> => [name, await digest(events)],
      ),
    ),
  );
  if (process.env.RATCHET_GOLDEN_WRITE === '1') {
    const golden = { recordedAt: new Date().toISOString(), digests };
    writeFileSync(GOLDEN, `${JSON.stringify(golden, null, 2)}\n`);
    return;
  }
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as { digests: Record<string, string> };
  const mismatched = Object.keys(digests).filter(
    (name) => golden.digests[name] !== undefined && golden.digests[name] !== digests[name],
  );
  expect({
    mismatched,
    missing: Object.keys(golden.digests).filter((name) => digests[name] === undefined),
    unrecorded: Object.keys(digests).filter((name) => golden.digests[name] === undefined),
  }).toEqual({ mismatched: [], missing: [], unrecorded: [] });
});
