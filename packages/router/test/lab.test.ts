// The lab composition (plan 02-08): the virtual clock, the recorded adapter, the memory stores, the
// attentive agent and createLabRun, which together replay recorded tickets through the real router
// in virtual time. Records are hand-built from the router's public request builders and keyed
// through recordingKey (D-41), so a replay without a miss also proves the router asked for exactly
// those requests.
import { describe, expect, it } from 'vitest';
import {
  answerJson,
  type BankEntry,
  buildTriagePrompt,
  type CapturedError,
  type CloudPermit,
  cleanTicket,
  cloudTriageRequest,
  deviceTriageRequest,
  type EffectivePolicy,
  type FieldGroup,
  ModelCallError,
  type ModelRequest,
  nonceOf,
  POLICY,
  permitCloud,
  type RecordingRecord,
  type RouterConfig,
  recordingKey,
  sha256Hex,
  type TicketEvent,
  type TriageAnswer,
  type TriageResult,
  ticketText,
} from '../src/index.ts';
import { type Agent, attentiveAgent, type LabTicket } from '../src/lab/agents.ts';
import { AGENT_THINK_MS, createLabRun, mulberry32 } from '../src/lab/lab-root.ts';
import { createMemoryExampleStore, createMemoryTicketStore } from '../src/lab/memory-stores.ts';
import { createRecordedAdapter, RecordingMiss } from '../src/lab/recorded-adapter.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';

const POLICY_DEFAULTS: EffectivePolicy = {
  tau: POLICY.trust_tau.default,
  window: POLICY.trust_window.default,
  shadowRate: POLICY.shadow_rate.default,
  bankMinSize: POLICY.bank_min_size.default,
  cloudDeadlineMs: POLICY.cloud_deadline_ms.default,
  draftHeavyEditRatio: POLICY.draft_heavy_edit_ratio.default,
  cloudModelId: POLICY.cloud_model_id.default,
  thinkingLevel: POLICY.cloud_thinking_level.default,
  promptVersion: POLICY.prompt_version.default,
  killSwitch: POLICY.local_routing_kill_switch.default,
};

const CONFIG: RouterConfig = {
  name: 'lab-test',
  retrieval: true,
  gates: { trust: true, vote: true, validity: true },
  shadow: true,
  answerer: 'model',
  route: 'device-first',
};

const VERSION_KEYS: Record<FieldGroup, string> = {
  triage: 'vk-triage',
  urgency: 'vk-urgency',
  draft: 'vk-draft',
};

type Chunk = RecordingRecord['chunks'][number];

function permitFor(ticketId: string): CloudPermit {
  const permit = permitCloud({ ticketId, localOnly: false }, 'triage');
  if (permit === null) throw new Error('permitCloud refused an ordinary ticket');
  return permit;
}

function keyOf(request: ModelRequest): Promise<string> {
  return recordingKey({
    task: request.task,
    tier: request.tier,
    modelId: request.modelId,
    schemaVersion: request.schemaVersion,
    options: request.options,
    prompt: request.prompt,
  });
}

async function recordOf(
  request: ModelRequest,
  fields: Partial<RecordingRecord> = {},
): Promise<RecordingRecord> {
  return {
    v: 1,
    key: await keyOf(request),
    run: 'lab-test',
    task: request.task,
    tier: request.tier,
    modelId: request.modelId,
    schemaVersion: request.schemaVersion,
    promptHash: request.promptHash,
    text: '',
    chunks: [],
    firstChunkMs: null,
    categoryMs: null,
    doneMs: 0,
    inferenceSource: request.tier === 'device' ? 'on_device' : 'in_cloud',
    finishReason: 'STOP',
    usage: null,
    error: null,
    cleanedHash: '',
    at: '2026-11-16T00:00:00.000Z',
    ...fields,
  };
}

// The text in one chunk per offset; the chunks concatenate back to the text.
function chunksOf(text: string, times: readonly number[]): Chunk[] {
  const cut = (index: number) => Math.round((text.length * index) / times.length);
  return times.map((atMs, index) => ({ atMs, delta: text.slice(cut(index), cut(index + 1)) }));
}

function answerRecord(
  request: ModelRequest,
  answer: TriageAnswer,
  times: readonly number[],
): Promise<RecordingRecord> {
  const text = answerJson(answer);
  return recordOf(request, {
    text,
    chunks: chunksOf(text, times),
    firstChunkMs: times[0] ?? null,
    categoryMs: times[0] ?? null,
    doneMs: times.at(-1) ?? 0,
  });
}

function byKey(records: readonly RecordingRecord[]): Map<string, RecordingRecord> {
  return new Map(records.map((record) => [record.key, record]));
}

// A hand-built request; the recorded adapter reads only the D-41 key parts and the ticket ID.
function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    ticketId: 'T1',
    task: 'triage',
    tier: 'cloud',
    modelId: 'gemini-3.8-flash',
    schemaVersion: 'triage-1',
    options: { mode: 'only_in_cloud', thinking: 'LOW' },
    prompt:
      'Triage this ticket.\n<ticket-0123456789abcdef>\nWhere is my order?\n</ticket-0123456789abcdef>',
    promptHash: 'prompt-hash',
    ...overrides,
  };
}

const settle = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

describe('createVirtualClock', () => {
  it('starts at the given time and fires sleeps in time order, each at its own virtual time', async () => {
    const clock = createVirtualClock(1000);
    expect(clock.now()).toBe(1000);
    const fired: [number, number][] = [];
    const sleeps = [300, 100, 200].map((ms) =>
      clock.sleep(ms).then(() => {
        fired.push([ms, clock.now()]);
      }),
    );
    await clock.runUntil(Promise.all(sleeps));
    expect(fired).toEqual([
      [100, 1100],
      [200, 1200],
      [300, 1300],
    ]);
  });

  it('fires sleeps due at the same time in the order they were armed, also when armed later', async () => {
    const clock = createVirtualClock();
    const fired: string[] = [];
    const mark = (name: string) => () => {
      fired.push(`${name}@${clock.now()}`);
    };
    const first = clock.sleep(100).then(mark('a'));
    const second = clock.sleep(100).then(mark('b'));
    // c is armed at 50 for 100, after a and b were armed for the same time.
    const third = clock
      .sleep(50)
      .then(() => clock.sleep(50))
      .then(mark('c'));
    await clock.runUntil(Promise.all([first, second, third]));
    expect(fired).toEqual(['a@100', 'b@100', 'c@100']);
  });

  it('rejects an aborted sleep with the signal reason, and leaves no timer behind', async () => {
    const clock = createVirtualClock();
    const controller = new AbortController();
    const reason = new Error('deadline');
    let fired = false;
    const aborted = settle(
      clock.sleep(200, controller.signal).then(() => {
        fired = true;
      }),
    );
    await clock.runUntil(clock.sleep(100).then(() => controller.abort(reason)));
    expect(await aborted).toEqual({ ok: false, error: reason });
    // With the aborted timer gone, nothing is pending: time stays at 100 and the run deadlocks there.
    await expect(clock.runUntil(new Promise(() => {}))).rejects.toThrow(
      'virtual clock deadlock at 100 ms',
    );
    expect(fired).toBe(false);
    expect(clock.now()).toBe(100);
  });

  it('rejects a sleep whose signal is already aborted with its reason, without arming it', async () => {
    const clock = createVirtualClock();
    const reason = new Error('already over');
    await expect(clock.sleep(100, AbortSignal.abort(reason))).rejects.toBe(reason);
    await expect(clock.runUntil(new Promise(() => {}))).rejects.toThrow(
      'virtual clock deadlock at 0 ms',
    );
  });

  it('does not advance virtual time while a held promise is pending', async () => {
    const clock = createVirtualClock();
    const seen: number[] = [];
    // Real work that settles after several macrotasks while the 100 ms sleep is already due.
    clock.hold(
      new Promise<void>((resolve) =>
        setTimeout(() => {
          seen.push(clock.now());
          resolve();
        }, 30),
      ),
    );
    await clock.runUntil(
      clock.sleep(100).then(() => {
        seen.push(clock.now());
      }),
    );
    expect(seen).toEqual([0, 100]);
  });

  it('keeps time stopped for a held promise that rejects, then releases it', async () => {
    const clock = createVirtualClock();
    const seen: number[] = [];
    clock.hold(
      new Promise<void>((_, reject) =>
        setTimeout(() => {
          seen.push(clock.now());
          reject(new Error('live call failed'));
        }, 20),
      ),
    );
    await clock.runUntil(
      clock.sleep(10).then(() => {
        seen.push(clock.now());
      }),
    );
    expect(seen).toEqual([0, 10]);
  });

  it('throws a virtual clock deadlock when no timer or hold is pending and the promise never settles', async () => {
    const clock = createVirtualClock();
    await expect(clock.runUntil(new Promise(() => {}))).rejects.toThrow('virtual clock deadlock');
  });

  it('waits out unheld real work that takes a few macrotasks instead of calling it a deadlock', async () => {
    const clock = createVirtualClock();
    // Real work nobody held, such as the router's nonce digests: it settles after 20 macrotasks.
    const unheld = new Promise<string>((resolve) => {
      let turns = 0;
      const tick = () => {
        turns += 1;
        if (turns < 20) setTimeout(tick, 0);
        else resolve('settled');
      };
      setTimeout(tick, 0);
    });
    await expect(clock.runUntil(unheld)).resolves.toBe('settled');
    expect(clock.now()).toBe(0);
  });

  it('never moves time backward: a negative or NaN delay fires at the current time', async () => {
    const clock = createVirtualClock();
    await clock.runUntil(clock.sleep(100));
    const fired: number[] = [];
    await clock.runUntil(
      Promise.all(
        [-50, Number.NaN, 0].map((ms) =>
          clock.sleep(ms).then(() => {
            fired.push(clock.now());
          }),
        ),
      ),
    );
    expect(fired).toEqual([100, 100, 100]);
  });

  it('resolves with the awaited value and rejects with its error', async () => {
    const clock = createVirtualClock();
    await expect(clock.runUntil(clock.sleep(10).then(() => 'done'))).resolves.toBe('done');
    const failure = new Error('boom');
    await expect(
      clock.runUntil(
        clock.sleep(10).then(() => {
          throw failure;
        }),
      ),
    ).rejects.toBe(failure);
    expect(clock.now()).toBe(20);
  });

  it('refuses a second runUntil while one is running', async () => {
    const clock = createVirtualClock();
    const first = clock.runUntil(clock.sleep(10));
    await expect(clock.runUntil(clock.sleep(5))).rejects.toThrow('already running');
    await first;
    expect(clock.now()).toBe(10);
  });

  it('returns as soon as the awaited promise settles, even while a hold is still pending', async () => {
    const clock = createVirtualClock();
    clock.hold(new Promise(() => {}));
    // Settles by real time while runUntil waits on the hold that never settles.
    const answered = new Promise<string>((resolve) => setTimeout(() => resolve('answered'), 20));
    await expect(clock.runUntil(answered)).resolves.toBe('answered');
    expect(clock.now()).toBe(0);
  });
});

describe('createRecordedAdapter', () => {
  it('is the recorded kind and reports the model available', async () => {
    const adapter = createRecordedAdapter({
      device: new Map(),
      cloud: new Map(),
      clock: createVirtualClock(),
    });
    expect(adapter.kind).toBe('recorded');
    await expect(adapter.availability()).resolves.toBe('available');
  });

  it("replays a hit in virtual time: each chunk's delta at its atMs, then the record's result", async () => {
    const clock = createVirtualClock(500);
    const cloud = request();
    const record = await recordOf(cloud, {
      text: '{"category":"shipping_delay"}',
      chunks: [
        { atMs: 900, delta: '{"category":' },
        { atMs: 2000, delta: '"shipping_delay"}' },
      ],
      firstChunkMs: 900,
      categoryMs: 2000,
      doneMs: 2100,
      usage: { promptTokens: 540, outputTokens: 33, thoughtTokens: 82 },
    });
    const adapter = createRecordedAdapter({ device: new Map(), cloud: byKey([record]), clock });
    const seen: [string, number, number][] = [];
    const result = await clock.runUntil(
      adapter.generate(cloud, {
        permit: permitFor('T1'),
        onText: (delta, atMs) => {
          seen.push([delta, atMs, clock.now()]);
        },
      }),
    );
    expect(seen).toEqual([
      ['{"category":', 900, 1400],
      ['"shipping_delay"}', 2000, 2500],
    ]);
    expect(result).toEqual({
      text: '{"category":"shipping_delay"}',
      source: 'in_cloud',
      latencyMs: 2100,
      firstTextMs: 900,
      finishReason: 'STOP',
      usage: { promptTokens: 540, outputTokens: 33, thoughtTokens: 82 },
    });
    expect(clock.now()).toBe(2600);
  });

  it("answers a device request from the device recordings with the record's source", async () => {
    const clock = createVirtualClock();
    // A device-tier call the SDK answered in the cloud, as the firebase-default policy's
    // PREFER_ON_DEVICE recording can hold: the replay reports where it really ran.
    const device = request({ tier: 'device', modelId: 'chrome-prompt-api' });
    const record = await recordOf(device, {
      text: '{}',
      doneMs: 4700,
      inferenceSource: 'in_cloud',
    });
    const adapter = createRecordedAdapter({ device: byKey([record]), cloud: new Map(), clock });
    const result = await clock.runUntil(adapter.generate(device, {}));
    expect(result.source).toBe('in_cloud');
    expect(clock.now()).toBe(4700);
  });

  it('reports the tier as the source of a successful record that holds none', async () => {
    const clock = createVirtualClock();
    const device = request({ tier: 'device', modelId: 'chrome-prompt-api' });
    const cloud = request();
    const records = [
      await recordOf(device, { text: '{}', inferenceSource: null }),
      await recordOf(cloud, { text: '{}', inferenceSource: null }),
    ];
    const adapter = createRecordedAdapter({
      device: byKey(records.slice(0, 1)),
      cloud: byKey(records.slice(1)),
      clock,
    });
    const results = await clock.runUntil(
      Promise.all([
        adapter.generate(device, {}),
        adapter.generate(cloud, { permit: permitFor('T1') }),
      ]),
    );
    expect(results.map((result) => result.source)).toEqual(['on_device', 'in_cloud']);
  });

  it("holds virtual time while it hashes a request's key, so a chunk at 0 ms replays at the call's start", async () => {
    const clock = createVirtualClock();
    // A 4 MB prompt takes several macrotasks to hash; meanwhile another timer is due at 1 ms.
    const device = request({
      tier: 'device',
      modelId: 'chrome-prompt-api',
      prompt: 'y'.repeat(4_000_000),
    });
    const record = await recordOf(device, {
      text: 'z',
      chunks: [{ atMs: 0, delta: 'z' }],
      doneMs: 0,
    });
    const adapter = createRecordedAdapter({ device: byKey([record]), cloud: new Map(), clock });
    const seen: number[] = [];
    const other = clock.sleep(1);
    await clock.runUntil(
      Promise.all([
        other,
        adapter.generate(device, {
          onText: () => {
            seen.push(clock.now());
          },
        }),
      ]),
    );
    expect(seen).toEqual([0]);
  });

  it('rejects at the record doneMs with a ModelCallError carrying the recorded error', async () => {
    const clock = createVirtualClock();
    const captured: CapturedError = {
      tier: 'cloud',
      name: 'FirebaseError',
      code: 'fetch-error',
      status: 401,
      message: 'Firebase App Check token is invalid.',
    };
    const cloud = request();
    const record = await recordOf(cloud, {
      chunks: [{ atMs: 300, delta: '{"cat' }],
      firstChunkMs: 300,
      doneMs: 700,
      inferenceSource: null,
      finishReason: null,
      error: captured,
    });
    const adapter = createRecordedAdapter({ device: new Map(), cloud: byKey([record]), clock });
    const outcome = await clock.runUntil(
      settle(adapter.generate(cloud, { permit: permitFor('T1') })).then((settled) => ({
        settled,
        at: clock.now(),
      })),
    );
    expect(outcome.at).toBe(700);
    expect(outcome.settled.ok).toBe(false);
    const error = outcome.settled.ok ? null : outcome.settled.error;
    expect(error).toBeInstanceOf(ModelCallError);
    expect((error as ModelCallError).captured).toEqual(captured);
  });

  it('rejects an unknown key with a RecordingMiss naming the key, tier and ticket, never a nearest match', async () => {
    const clock = createVirtualClock();
    const cloud = request();
    // A record for the same request but one trailing space in the prompt: a different key.
    const near = await recordOf(request({ prompt: `${cloud.prompt} ` }), { text: '{}' });
    const adapter = createRecordedAdapter({ device: new Map(), cloud: byKey([near]), clock });
    const key = await keyOf(cloud);
    const outcome = await clock.runUntil(
      settle(adapter.generate(cloud, { permit: permitFor('T1') })),
    );
    const error = outcome.ok ? null : outcome.error;
    expect(error).toBeInstanceOf(RecordingMiss);
    expect(error).toMatchObject({ name: 'RecordingMiss', key, tier: 'cloud', ticketId: 'T1' });
    expect((error as RecordingMiss).message).toContain(key);
    expect((error as RecordingMiss).message).toContain('cloud');
    expect((error as RecordingMiss).message).toContain('T1');
    expect(clock.now()).toBe(0);
  });

  it('looks a request up only in its own tier: a device request misses a cloud-filed record', async () => {
    const clock = createVirtualClock();
    const device = request({ tier: 'device', modelId: 'chrome-prompt-api' });
    const misfiled = await recordOf(device, { text: '{}' });
    const adapter = createRecordedAdapter({ device: new Map(), cloud: byKey([misfiled]), clock });
    await expect(clock.runUntil(adapter.generate(device, {}))).rejects.toMatchObject({
      name: 'RecordingMiss',
      tier: 'device',
    });
  });

  it('rejects with the abort reason when the signal aborts during replay, and replays nothing after', async () => {
    const clock = createVirtualClock();
    const cloud = request();
    const record = await recordOf(cloud, {
      text: 'ABC',
      chunks: [
        { atMs: 100, delta: 'A' },
        { atMs: 200, delta: 'B' },
        { atMs: 300, delta: 'C' },
      ],
      doneMs: 300,
    });
    const adapter = createRecordedAdapter({ device: new Map(), cloud: byKey([record]), clock });
    const controller = new AbortController();
    const reason = new Error('cloud deadline');
    const seen: string[] = [];
    const outcome = await clock.runUntil(
      settle(
        adapter.generate(cloud, {
          permit: permitFor('T1'),
          signal: controller.signal,
          onText: (delta) => {
            seen.push(delta);
            controller.abort(reason);
          },
        }),
      ),
    );
    expect(outcome).toEqual({ ok: false, error: reason });
    expect(seen).toEqual(['A']);
    expect(clock.now()).toBe(100);
  });

  it('refuses a cloud request without a permit for its ticket before replaying anything', async () => {
    const clock = createVirtualClock();
    const cloud = request();
    const record = await recordOf(cloud, { text: '{}', doneMs: 50 });
    const adapter = createRecordedAdapter({ device: new Map(), cloud: byKey([record]), clock });
    await expect(clock.runUntil(adapter.generate(cloud, {}))).rejects.toThrow('CloudPermit');
    await expect(
      clock.runUntil(adapter.generate(cloud, { permit: permitFor('T2') })),
    ).rejects.toThrow('CloudPermit');
    expect(clock.now()).toBe(0);
  });

  it('replays concurrent calls in the order they were made, whatever order their keys hash in', async () => {
    const clock = createVirtualClock();
    // The device prompt is about 4 MB, so its digest finishes well after the cloud prompt's: the
    // calls must still start replaying in call order, so equal chunk times fire device first.
    const device = request({
      tier: 'device',
      modelId: 'chrome-prompt-api',
      prompt: 'x'.repeat(4_000_000),
    });
    const cloud = request();
    const records = [
      await recordOf(device, { text: 'd', chunks: [{ atMs: 100, delta: 'd' }], doneMs: 100 }),
      await recordOf(cloud, { text: 'c', chunks: [{ atMs: 100, delta: 'c' }], doneMs: 100 }),
    ];
    const adapter = createRecordedAdapter({
      device: byKey(records.slice(0, 1)),
      cloud: byKey(records.slice(1)),
      clock,
    });
    const seen: string[] = [];
    const onText = (delta: string) => {
      seen.push(delta);
    };
    await clock.runUntil(
      Promise.all([
        adapter.generate(device, { onText }),
        adapter.generate(cloud, { onText, permit: permitFor('T1') }),
      ]),
    );
    expect(seen).toEqual(['d', 'c']);
  });
});

function entry(ticketId: string, inputText: string, overrides: Partial<BankEntry> = {}): BankEntry {
  return {
    id: ticketId,
    ticketId,
    task: 'triage',
    inputText,
    output: {
      category: 'refund_request',
      urgency: 'low',
      sentiment: 'neutral',
      order_id: '',
      product: '',
      customer_name: '',
      amount: '',
    },
    source: 'agent',
    createdAt: 0,
    uses: 0,
    agreeCount: 0,
    disagreeCount: 0,
    excluded: false,
    version: VERSION_KEYS.triage,
    ...overrides,
  };
}

describe('createMemoryExampleStore', () => {
  it("indexes an upserted entry's text, so a query sharing its terms retrieves it with its label", async () => {
    const store = createMemoryExampleStore();
    const boots = entry('B1', 'Refund for my trail boots, please', {
      output: { ...entry('B1', '').output, product: 'trail boots' },
    });
    await store.upsert(boots);
    const [hit, ...rest] = store.retriever().topK('my trail boots need a refund', 'Q1');
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({
      ticketId: 'B1',
      inputText: 'Refund for my trail boots, please',
      output: boots.output,
    });
    expect(hit?.score).toBeGreaterThan(0);
  });

  it('replaces the indexed text on an update: the old text no longer retrieves it, the new text does', async () => {
    const store = createMemoryExampleStore();
    await store.upsert(entry('B1', 'Refund for my trail boots'));
    await store.upsert(entry('B1', 'The jacket zipper broke'));
    const retriever = store.retriever();
    expect(retriever.topK('trail boots refund', 'Q1')).toEqual([]);
    expect(retriever.topK('zipper', 'Q1').map((example) => example.ticketId)).toEqual(['B1']);
  });

  it('scores exactly like a fresh index after updates, so no stale text skews the ranking', async () => {
    const updated = createMemoryExampleStore();
    await updated.upsert(entry('B1', 'refund refund refund boots'));
    await updated.upsert(entry('B2', 'refund for the boots I returned'));
    await updated.upsert(entry('B1', 'jacket zipper stuck'));
    const fresh = createMemoryExampleStore();
    await fresh.upsert(entry('B1', 'jacket zipper stuck'));
    await fresh.upsert(entry('B2', 'refund for the boots I returned'));
    const query = 'refund for boots';
    expect(updated.retriever().topK(query, 'Q1')).toEqual(fresh.retriever().topK(query, 'Q1'));
  });

  it('removes an excluded entry from the index and never retrieves it', async () => {
    const store = createMemoryExampleStore();
    await store.upsert(entry('B1', 'Refund for my trail boots'));
    await store.upsert(entry('B1', 'Refund for my trail boots', { excluded: true }));
    await store.upsert(entry('B2', 'Trail boots refund', { excluded: true }));
    expect(store.retriever().topK('trail boots refund', 'Q1')).toEqual([]);
    // Excluded again, it stays out.
    await store.upsert(entry('B1', 'Refund for my trail boots', { excluded: true }));
    expect(store.retriever().topK('trail boots refund', 'Q1')).toEqual([]);
    // A stale revision cannot clear sticky exclusion.
    await store.upsert(entry('B2', 'Trail boots refund'));
    expect(
      store
        .retriever()
        .topK('trail boots refund', 'Q1')
        .map((e) => e.ticketId),
    ).toEqual([]);
  });

  it('counts every entry in size, excluded ones too', async () => {
    const store = createMemoryExampleStore();
    await store.upsert(entry('B1', 'one'));
    await store.upsert(entry('B2', 'two', { excluded: true }));
    await store.upsert(entry('B1', 'one again'));
    await expect(store.size()).resolves.toBe(2);
  });

  it('never retrieves the queried ticket, and returns at most 3 positive-score examples best first', async () => {
    const store = createMemoryExampleStore();
    await store.upsert(entry('Q1', 'boots refund boots refund'));
    await store.upsert(entry('B1', 'boots refund'));
    await store.upsert(
      entry('B2', 'boots refund and a long story about the trail and the weather'),
    );
    await store.upsert(entry('B3', 'boots refund, trail'));
    await store.upsert(entry('B4', 'refund'));
    await store.upsert(entry('B5', 'a jacket zipper'));
    const hits = store.retriever().topK('boots refund', 'Q1');
    expect(hits.map((hit) => hit.ticketId)).toEqual(['B1', 'B3', 'B2']);
    expect(
      hits.every(
        (hit, index) => hit.score > 0 && hit.score <= (hits[index - 1]?.score ?? Infinity),
      ),
    ).toBe(true);
  });

  it('resolves the entry an upsert replaced, and hands out copies the caller cannot change it through', async () => {
    const store = createMemoryExampleStore();
    const first = entry('B1', 'Refund for my trail boots');
    await expect(store.upsert(first)).resolves.toBeUndefined();
    first.uses = 99;
    const read = await store.byTicketId('B1');
    if (read === undefined) throw new Error('B1 is missing');
    expect(read.uses).toBe(0);
    read.output.category = 'wrong_item';
    const [retrieved] = store.retriever().topK('trail boots refund', 'Q1');
    if (retrieved === undefined) throw new Error('B1 was not retrieved');
    retrieved.output.urgency = 'high';
    const [listed] = await store.all();
    expect(listed?.output).toMatchObject({ category: 'refund_request', urgency: 'low' });
    const replaced = await store.upsert(entry('B1', 'Refund for my boots', { uses: 1 }));
    expect(replaced).toMatchObject({ inputText: 'Refund for my trail boots', uses: 0 });
    // Counters belong to recordUse, not a caller's stale replacement entry.
    await expect(store.byTicketId('B1')).resolves.toMatchObject({ uses: 0 });
    await expect(store.byTicketId('B9')).resolves.toBeUndefined();
  });

  it('recordUse counts known entries and ignores missing entries', async () => {
    const store = createMemoryExampleStore();
    await store.upsert(entry('B1', 'one'));
    await store.upsert(entry('B2', 'two'));
    const used = await store.recordUse(['B2', 'B9'], true, 'consumer');
    expect(used).toEqual([{ ...entry('B2', 'two'), uses: 1, agreeCount: 1 }]);
  });
});

describe('createMemoryTicketStore', () => {
  it("returns a ticket's send-log entries in append order, and only that ticket's", async () => {
    const store = createMemoryTicketStore();
    await store.appendSend({ ticketId: 'T1', kind: 'triage', at: 10, promptHash: 'a' });
    await store.appendSend({ ticketId: 'T2', kind: 'triage', at: 20, promptHash: 'b' });
    await store.appendSend({ ticketId: 'T1', kind: 'shadow', at: 30, promptHash: 'c' });
    await expect(store.sends('T1')).resolves.toEqual([
      { ticketId: 'T1', kind: 'triage', at: 10, promptHash: 'a' },
      { ticketId: 'T1', kind: 'shadow', at: 30, promptHash: 'c' },
    ]);
    await expect(store.sends('T3')).resolves.toEqual([]);
  });
});

const GOLD: TriageAnswer = {
  category: 'product_question',
  urgency: 'medium',
  sentiment: 'neutral',
  order_id: '',
  product: 'Solace Yoga Mat',
  customer_name: 'Ravi Larsen',
  amount: '',
};

const TICKET: LabTicket = {
  id: 'T001',
  subject: 'Care instructions',
  body: 'How do I clean the Solace Yoga Mat? Ravi Larsen',
  gold: GOLD,
};

function shown(answer: TriageAnswer | null): TriageResult {
  return {
    ticketId: 'T001',
    route: 'cloud',
    source: answer === null ? 'none' : 'in_cloud',
    verified: answer !== null,
    answer,
    urgencyState: 'as_answered',
    answerAt: answer === null ? null : 2000,
  };
}

describe('attentiveAgent', () => {
  it('confirms with the gold label when the shown answer equals gold, fields compared after normalizeForMatch', () => {
    const decision = attentiveAgent.decide(
      TICKET,
      shown({ ...GOLD, product: '  solace   YOGA mat ', customer_name: 'RAVI LARSEN' }),
      [],
      8000,
    );
    expect(decision).toEqual({ label: GOLD, reason: 'confirmed', at: 8000, urgencyChanged: false });
  });

  it('corrects to the gold label when any key differs, keeping urgencyChanged false for an equal urgency', () => {
    for (const wrong of [
      { ...GOLD, category: 'warranty_claim' as const },
      { ...GOLD, sentiment: 'negative' as const },
      { ...GOLD, product: 'Solace Mat' },
      { ...GOLD, amount: '$10.00' },
    ]) {
      expect(attentiveAgent.decide(TICKET, shown(wrong), [], 9000)).toEqual({
        label: GOLD,
        reason: 'corrected',
        at: 9000,
        urgencyChanged: false,
      });
    }
  });

  it('sets urgencyChanged when the shown urgency differs from gold', () => {
    expect(attentiveAgent.decide(TICKET, shown({ ...GOLD, urgency: 'low' }), [], 9000)).toEqual({
      label: GOLD,
      reason: 'corrected',
      at: 9000,
      urgencyChanged: true,
    });
  });

  it('corrects to gold, with the urgency changed, when no answer was shown', () => {
    expect(attentiveAgent.decide(TICKET, shown(null), [], 9000)).toEqual({
      label: GOLD,
      reason: 'corrected',
      at: 9000,
      urgencyChanged: true,
    });
  });

  it('hands out a copy of the gold label', () => {
    const decision = attentiveAgent.decide(TICKET, shown(GOLD), [], 9000);
    if (decision === null) throw new Error('the attentive agent always decides');
    decision.label.product = 'changed';
    expect(TICKET.gold.product).toBe('Solace Yoga Mat');
  });
});

describe('mulberry32', () => {
  // The canonical mulberry32 (Tommy Ettinger's, as published by bryc), the oracle for the lab's Rng.
  function canonical(seed: number): () => number {
    let a = seed;
    return () => {
      a += 0x6d2b79f5;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('draws the canonical mulberry32 sequence for a seed, in [0, 1)', () => {
    for (const seed of [0, 1, 20261116]) {
      const rng = mulberry32(seed);
      const oracle = canonical(seed);
      const draws = Array.from({ length: 1000 }, () => rng.next());
      expect(draws).toEqual(Array.from({ length: 1000 }, oracle));
      expect(draws.every((draw) => draw >= 0 && draw < 1)).toBe(true);
    }
  });
});

const T1: LabTicket = {
  id: 'T1',
  subject: 'Refund for my trail boots',
  body: 'I sent the trail boots back on ORD-10001 last week and still want my refund of $89.00. Dana',
  gold: {
    category: 'refund_request',
    urgency: 'medium',
    sentiment: 'neutral',
    order_id: 'ORD-10001',
    product: 'trail boots',
    customer_name: 'Dana',
    amount: '$89.00',
  },
};

const T2: LabTicket = {
  id: 'T2',
  subject: 'Trail boots refund missing',
  body: 'The refund for my trail boots on ORD-10002 has not arrived after two weeks. Sam',
  gold: {
    category: 'refund_request',
    urgency: 'high',
    sentiment: 'negative',
    order_id: 'ORD-10002',
    product: 'trail boots',
    customer_name: 'Sam',
    amount: '',
  },
};

const DEVICE_TIMES = [3300, 4200, 4700];
const CLOUD_TIMES = [900, 2000];

// The records the two-ticket run needs, from the router's public builders. Both tickets route to
// the cloud (the bank holds fewer than 3 entries), with the device sample alongside; the second
// ticket's device prompt carries the first's bank entry as its one example, because the first was
// finalized first.
async function twoTicketRecords(first: LabTicket = T1, second: LabTicket = T2) {
  const cleaned1 = cleanTicket(ticketText(first.subject, first.body));
  const cleaned2 = cleanTicket(ticketText(second.subject, second.body));
  const target = async (text: string) => ({ text, nonce: await nonceOf(text) });
  const device1 = await deviceTriageRequest(
    first.id,
    buildTriagePrompt(await target(cleaned1), []),
    sha256Hex,
  );
  const device2 = await deviceTriageRequest(
    second.id,
    buildTriagePrompt(await target(cleaned2), [
      { ticket: await target(cleaned1), label: first.gold },
    ]),
    sha256Hex,
  );
  const cloud1 = await cloudTriageRequest(first.id, cleaned1, POLICY_DEFAULTS, sha256Hex);
  const cloud2 = await cloudTriageRequest(second.id, cleaned2, POLICY_DEFAULTS, sha256Hex);
  return {
    device: byKey([
      await answerRecord(device1, first.gold, DEVICE_TIMES),
      await answerRecord(device2, second.gold, DEVICE_TIMES),
    ]),
    // The second ticket's cloud answer is one urgency level low, so the attentive agent corrects it.
    cloud: byKey([
      await answerRecord(cloud1, first.gold, CLOUD_TIMES),
      await answerRecord(cloud2, { ...second.gold, urgency: 'medium' }, CLOUD_TIMES),
    ]),
  };
}

const TICKET_TYPES = [
  'received',
  'retrieved',
  'gate',
  'routed',
  'device.started',
  'cloud.send',
  'cloud.field',
  'cloud.field',
  'cloud.field',
  'cloud.done',
  'answer',
  'device.field',
  'gate',
  'device.field',
  'device.field',
  'device.done',
  'gate',
  'finalized',
  'urgency.state',
  'bank.changed',
];

function only<K extends TicketEvent['type']>(
  events: readonly TicketEvent[],
  ticketId: string,
  type: K,
): Extract<TicketEvent, { type: K }> {
  const found = events.filter(
    (event): event is Extract<TicketEvent, { type: K }> =>
      event.ticketId === ticketId &&
      event.type === type &&
      (event.type !== 'gate' || event.gate === 1),
  );
  const [event] = found;
  if (found.length !== 1 || event === undefined) {
    throw new Error(`expected exactly one ${type} for ${ticketId}, saw ${found.length}`);
  }
  return event;
}

describe('createLabRun', () => {
  it("runs the tickets in order, and the second ticket's retrieval sees the first ticket's bank entry", async () => {
    const records = await twoTicketRecords();
    const forwarded: TicketEvent[] = [];
    const events = await createLabRun({
      tickets: [T1, T2],
      config: CONFIG,
      agent: attentiveAgent,
      records,
      seed: 1,
      versionKeys: VERSION_KEYS,
    }).run((event) => {
      forwarded.push(event);
    });

    const ids = events.map((event) => event.ticketId);
    expect(ids.lastIndexOf('T1')).toBeLessThan(ids.indexOf('T2'));
    for (const id of ['T1', 'T2']) {
      const own = events.filter((event) => event.ticketId === id);
      expect(own.map((event) => event.type)).toEqual(TICKET_TYPES);
      expect(own.map((event) => event.seq)).toEqual(TICKET_TYPES.map((_, seq) => seq));
    }
    expect(only(events, 'T1', 'retrieved').exampleIds).toEqual([]);
    expect(only(events, 'T2', 'retrieved').exampleIds).toEqual(['T1']);
    // Phase 1's defaults: a bank under 3 entries fails Gate 1, with nothing else failing.
    for (const id of ['T1', 'T2']) {
      expect(only(events, id, 'gate')).toMatchObject({
        pass: false,
        reasons: ['bank_too_small', 'trust_low'],
      });
    }
    expect(only(events, 'T1', 'finalized')).toMatchObject({ reason: 'confirmed', label: T1.gold });
    expect(only(events, 'T2', 'finalized')).toMatchObject({ reason: 'corrected', label: T2.gold });
    expect(forwarded).toEqual(events);
  });

  it('replays in virtual time, and the agent decides AGENT_THINK_MS after the triage settles, past the 5 s dwell', async () => {
    const asked: { ticketId: string; types: string[]; at: number }[] = [];
    const watching: Agent = {
      decide(ticket, shownResult, seen, at) {
        asked.push({ ticketId: ticket.id, types: seen.map((event) => event.type), at });
        return attentiveAgent.decide(ticket, shownResult, seen, at);
      },
    };
    const events = await createLabRun({
      tickets: [T1, T2],
      config: CONFIG,
      agent: watching,
      records: await twoTicketRecords(),
      seed: 1,
      versionKeys: VERSION_KEYS,
    }).run();
    // The agent sees its own ticket's triage events and decides at the clock's time of finalizing.
    expect(asked).toEqual([
      { ticketId: 'T1', types: TICKET_TYPES.slice(0, -3), at: 4700 + AGENT_THINK_MS },
      { ticketId: 'T2', types: TICKET_TYPES.slice(0, -3), at: 2 * (4700 + AGENT_THINK_MS) },
    ]);
    expect(AGENT_THINK_MS).toBeGreaterThan(5000);
    expect(only(events, 'T1', 'received').at).toBe(0);
    expect(only(events, 'T1', 'cloud.done').at).toBe(2000);
    expect(only(events, 'T1', 'answer').at).toBe(2000);
    expect(only(events, 'T1', 'device.done').at).toBe(4700);
    expect(only(events, 'T1', 'finalized').at).toBe(4700 + AGENT_THINK_MS);
    expect(only(events, 'T1', 'bank.changed').at).toBe(4700 + AGENT_THINK_MS);
    expect(only(events, 'T2', 'received').at).toBe(4700 + AGENT_THINK_MS);
    expect(only(events, 'T2', 'answer').at).toBe(4700 + AGENT_THINK_MS + 2000);
    const dwell = only(events, 'T1', 'finalized').at - only(events, 'T1', 'answer').at;
    expect(dwell).toBeGreaterThanOrEqual(5000);
  });

  it('emits identical events for two runs over the same tickets and records', async () => {
    const records = await twoTicketRecords();
    const run = () =>
      createLabRun({
        tickets: [T1, T2],
        config: CONFIG,
        agent: attentiveAgent,
        records,
        seed: 7,
        versionKeys: VERSION_KEYS,
      }).run();
    expect(await run()).toEqual(await run());
  });

  it('reports a missing recording as error.bug from each tier and never answers from either', async () => {
    const events = await createLabRun({
      tickets: [T1],
      config: CONFIG,
      agent: attentiveAgent,
      records: { device: new Map(), cloud: new Map() },
      seed: 1,
      versionKeys: VERSION_KEYS,
    }).run();
    const bugs = events.filter(
      (event): event is Extract<TicketEvent, { type: 'error.bug' }> => event.type === 'error.bug',
    );
    // The cloud miss opens the router's short backoff and defers the ticket; its cloud_triage job
    // waits for that window to close (WR-06), asks again and misses again.
    expect(bugs.map((bug) => [bug.where, bug.error.name])).toEqual([
      ['device.generate', 'RecordingMiss'],
      ['cloud.generate', 'RecordingMiss'],
      ['cloud.generate', 'RecordingMiss'],
    ]);
    expect(events.filter((event) => event.type === 'answer')).toEqual([
      expect.objectContaining({ source: 'none', answer: null, route: 'deferred' }),
    ]);
  });

  it('lets makeAdapter replace the recorded adapter it is handed', async () => {
    const records = await twoTicketRecords();
    const seen: string[] = [];
    const events = await createLabRun({
      tickets: [T1],
      config: CONFIG,
      agent: attentiveAgent,
      records,
      seed: 1,
      versionKeys: VERSION_KEYS,
      makeAdapter: (_clock, recorded) => ({
        kind: recorded.kind,
        availability: () => recorded.availability(),
        generate: (modelRequest, io) => {
          seen.push(modelRequest.tier);
          return recorded.generate(modelRequest, io);
        },
      }),
    }).run();
    expect(seen).toEqual(['device', 'cloud']);
    expect(events.filter((event) => event.type === 'error.bug')).toEqual([]);
  });

  it('holds virtual time while the router hashes, so a timer left pending never fires early', async () => {
    // A timer from an earlier ticket is still pending, as a device watchdog that outlives its call
    // would be. Both tickets carry 8 MB of filler, so every digest of T2's turn (its nonce, its
    // example's nonce, both prompts) takes about 3 ms, several macrotasks: none may let the timer
    // move time. (At 4 MB a digest takes about 1.5 ms and can finish inside one macrotask.)
    const filler = `\n${'!'.repeat(8_000_000)}`;
    const large1: LabTicket = { ...T1, body: `${T1.body}${filler}` };
    const large2: LabTicket = { ...T2, body: `${T2.body}${filler}` };
    let pending: Promise<void> | undefined;
    const events = await createLabRun({
      tickets: [large1, large2],
      config: CONFIG,
      agent: attentiveAgent,
      records: await twoTicketRecords(large1, large2),
      seed: 1,
      versionKeys: VERSION_KEYS,
      makeAdapter: (clock, recorded) => ({
        kind: recorded.kind,
        availability: () => recorded.availability(),
        generate: (modelRequest, io) => {
          pending ??= clock.sleep(1_000_000);
          return recorded.generate(modelRequest, io);
        },
      }),
    }).run();
    expect(pending).toBeDefined();
    const start = 2000 + AGENT_THINK_MS;
    expect(events.some((event) => event.type === 'device.started')).toBe(false);
    expect(only(events, 'T2', 'cloud.send').at).toBe(start);
    expect(only(events, 'T2', 'answer').at).toBe(start + 2000);
    expect(events.filter((event) => event.type === 'error.bug')).toEqual([]);
  });
});
