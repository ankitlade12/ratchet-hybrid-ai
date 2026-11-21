import {
  CLOUD_MAX_OUTPUT_TOKENS,
  CLOUD_SCHEMA_BRANCH,
  classifyError,
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
  createRouter,
  createSyncJobQueue,
  createVirtualClock,
  ModelCallError,
  type ModelRequest,
  permitCloud,
  SYSTEM_PROMPT_TRIAGE,
  SYSTEM_PROMPT_URGENCY,
  type TicketEvent,
  TRIAGE_SCHEMA,
  URGENCY_SCHEMA,
} from '@ratchet/router';
import {
  type EnhancedGenerateContentResponse,
  FinishReason,
  getAI,
  InferenceMode,
  InferenceSource,
  ThinkingLevel,
} from 'firebase/ai';
import { initializeApp } from 'firebase/app';
import { afterEach, expect, expectTypeOf, test, vi } from 'vitest';
import { createLiveModelAdapter, type LiveModelDeps, NANO_LOCK } from './live-model.ts';

const ai = getAI(
  initializeApp({ projectId: 'adapter-test', apiKey: 'fixture', appId: 'fixture' }, 'adapter-test'),
);
const device: ModelRequest = {
  ticketId: 'T1',
  tier: 'device',
  task: 'triage',
  modelId: 'chrome-prompt-api',
  schemaVersion: 'triage-1',
  options: {},
  prompt: 'synthetic ticket',
  promptHash: 'hash',
};
const cloud: ModelRequest = { ...device, tier: 'cloud', modelId: 'gemini-3.8-flash' };
function permit(ticketId = 'T1') {
  const result = permitCloud({ ticketId, localOnly: false }, 'triage');
  if (!result) throw new Error('fixture permit missing');
  return result;
}
function chunk(
  text = 'a',
  source: InferenceSource | undefined = InferenceSource.ON_DEVICE,
): EnhancedGenerateContentResponse {
  return {
    text: () => text,
    inferenceSource: source,
    inlineDataParts: () => undefined,
    functionCalls: () => undefined,
    thoughtSummary: () => undefined,
  };
}
async function* chunks(values: EnhancedGenerateContentResponse[]) {
  yield* values;
}
function setup() {
  let time = 100;
  let held = false;
  const lockCalls: { name: string; options: { mode: 'exclusive' } }[] = [];
  const locks: NonNullable<LiveModelDeps['locks']> = {
    async request(name, options, callback) {
      lockCalls.push({ name, options });
      held = true;
      try {
        return await callback();
      } finally {
        held = false;
      }
    },
  };
  const availability = vi.fn(async () => 'available' as const);
  const generateContentStream = vi.fn(async () => ({
    stream: chunks([chunk()]),
    response: Promise.resolve(chunk()),
  }));
  const modelFactory = vi.fn<NonNullable<LiveModelDeps['modelFactory']>>(() => ({
    generateContentStream,
  }));
  const deps: LiveModelDeps = {
    ai,
    modelFactory,
    languageModel: () => ({ availability }),
    locks,
    now: () => time,
  };
  return {
    deps,
    modelFactory,
    generateContentStream,
    availability,
    lockCalls,
    held: () => held,
    at: (value: number) => {
      time = value;
    },
  };
}
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('browser Web Locks and installed Firebase factory satisfy the injection ports', () => {
  expectTypeOf<LockManager>().toExtend<NonNullable<LiveModelDeps['locks']>>();
});

test.each(['missing', 'unavailable', 'downloadable', 'downloading'] as const)(
  'device %s refuses SDK and network before any prompt',
  async (state) => {
    const s = setup();
    const fetch = vi.spyOn(globalThis, 'fetch');
    s.deps.languageModel =
      state === 'missing' ? () => undefined : () => ({ availability: async () => state });
    const adapter = createLiveModelAdapter(s.deps);
    expect(await adapter.availability()).toBe(state === 'missing' ? 'unavailable' : state);
    await expect(adapter.generate(device, {})).rejects.toMatchObject({
      name: 'ModelCallError',
      captured: {
        tier: 'device',
        name: 'NanoMissing',
        code: 'nano_missing',
        message: 'nano_missing',
      },
    });
    expect(s.modelFactory).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test('default probe checks the real global and does not reuse earlier availability', async () => {
  const s = setup();
  delete s.deps.languageModel;
  vi.stubGlobal('LanguageModel', { availability: async () => 'available' });
  const adapter = createLiveModelAdapter(s.deps);
  expect(await adapter.availability()).toBe('available');
  vi.stubGlobal('LanguageModel', undefined);
  await expect(adapter.generate(device, {})).rejects.toMatchObject({
    captured: { code: 'nano_missing' },
  });
  expect(s.modelFactory).not.toHaveBeenCalled();
});

test('device holds the exclusive lock through all deltas and aggregate settlement', async () => {
  const s = setup();
  const response = Promise.withResolvers<EnhancedGenerateContentResponse>();
  s.generateContentStream.mockImplementation(async () => ({
    stream: (async function* () {
      s.at(110);
      yield chunk('a');
      s.at(120);
      yield chunk('b');
    })(),
    response: response.promise,
  }));
  const onText = vi.fn(() => expect(s.held()).toBe(true));
  const adapter = createLiveModelAdapter(s.deps);
  let done = false;
  const result = adapter.generate(device, { onText }).finally(() => {
    done = true;
  });
  await flush();
  expect(onText.mock.calls).toEqual([
    ['a', 10],
    ['b', 20],
  ]);
  expect(done).toBe(false);
  expect(s.held()).toBe(true);
  expect(s.lockCalls).toEqual([{ name: NANO_LOCK, options: { mode: 'exclusive' } }]);
  s.at(150);
  response.resolve(chunk('aggregate must not be emitted'));
  await expect(result).resolves.toMatchObject({
    text: 'ab',
    source: 'on_device',
    firstTextMs: 10,
    latencyMs: 50,
  });
  expect(s.held()).toBe(false);
  await adapter.generate(device, {});
  expect(s.modelFactory).toHaveBeenCalledOnce();
  expect(s.availability).toHaveBeenCalledTimes(2);
  expect(s.modelFactory.mock.calls[0]?.[1]).toEqual({
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
        initialPrompts: [
          { role: 'system', content: [{ type: 'text', value: SYSTEM_PROMPT_TRIAGE }] },
        ],
      },
      promptOptions: { responseConstraint: TRIAGE_SCHEMA },
    },
  });
});

test.each(['in_cloud', 'missing'] as const)(
  'device rejects %s source on a later chunk and holds until rejection settles',
  async (source) => {
    const s = setup();
    const response = Promise.withResolvers<EnhancedGenerateContentResponse>();
    const wrong = chunk('unsafe');
    wrong.inferenceSource = source === 'missing' ? undefined : InferenceSource.IN_CLOUD;
    s.generateContentStream.mockResolvedValue({
      stream: chunks([chunk('safe'), wrong]),
      response: response.promise,
    });
    const onText = vi.fn();
    let done = false;
    const result = createLiveModelAdapter(s.deps)
      .generate(device, { onText })
      .catch((error: unknown) => {
        done = true;
        return error;
      });
    await flush();
    expect(onText.mock.calls).toEqual([['safe', 0]]);
    expect(done).toBe(false);
    expect(s.held()).toBe(true);
    response.reject(new Error('aggregate also failed'));
    const error = await result;
    expect(error).toBeInstanceOf(ModelCallError);
    if (!(error instanceof ModelCallError)) throw new Error('expected captured failure');
    expect(error.captured).toMatchObject({ tier: 'device', name: 'Bug', code: 'inference-source' });
    expect(classifyError(error.captured, { superseded: false, forCheck: false }).outcome).toBe(
      'bug',
    );
    expect(s.held()).toBe(false);
  },
);

test('fresh availability is checked after waiting for the Web Lock', async () => {
  const s = setup();
  const gate = Promise.withResolvers<void>();
  s.deps.locks = {
    async request(_name, _options, callback) {
      await gate.promise;
      return callback();
    },
  };
  let available = true;
  s.deps.languageModel = () => ({
    availability: async () => (available ? 'available' : 'downloadable'),
  });
  const adapter = createLiveModelAdapter(s.deps);
  expect(await adapter.availability()).toBe('available');
  const result = adapter.generate(device, {});
  available = false;
  gate.resolve();
  await expect(result).rejects.toMatchObject({ captured: { code: 'nano_missing' } });
  expect(s.modelFactory).not.toHaveBeenCalled();
});

test('missing Web Locks fails closed without touching the SDK', async () => {
  const s = setup();
  delete s.deps.locks;
  vi.stubGlobal('navigator', {});
  await expect(createLiveModelAdapter(s.deps).generate(device, {})).rejects.toMatchObject({
    captured: { name: 'Bug', code: 'nano-lock-missing' },
  });
  expect(s.modelFactory).not.toHaveBeenCalled();
});

test.each(['absent', 'different-ticket'] as const)(
  'cloud refuses %s permit before SDK or network',
  async (kind) => {
    const s = setup();
    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(
      createLiveModelAdapter(s.deps).generate(cloud, {
        permit: kind === 'absent' ? undefined : permit('T2'),
      }),
    ).rejects.toMatchObject({ captured: { tier: 'cloud', name: 'CloudPermitMissing' } });
    expect(s.modelFactory).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test.each(['triage', 'urgency_check'] as const)(
  'cloud %s uses the measured schema, signal and last chunk metadata',
  async (task) => {
    const s = setup();
    const last: EnhancedGenerateContentResponse = {
      ...chunk('b', InferenceSource.IN_CLOUD),
      candidates: [
        {
          index: 0,
          content: { role: 'model', parts: [{ type: 'text', text: 'b' }] },
          finishReason: FinishReason.MAX_TOKENS,
        },
      ],
      usageMetadata: {
        promptTokenCount: 11,
        candidatesTokenCount: 7,
        thoughtsTokenCount: 3,
        totalTokenCount: 21,
      },
    };
    s.generateContentStream.mockResolvedValue({
      stream: chunks([chunk('a', InferenceSource.IN_CLOUD), last]),
      response: Promise.resolve(chunk('wrong')),
    });
    const signal = new AbortController().signal;
    const adapter = createLiveModelAdapter(s.deps);
    await expect(
      adapter.generate({ ...cloud, task }, { signal, permit: permit() }),
    ).resolves.toMatchObject({
      text: 'ab',
      source: 'in_cloud',
      finishReason: 'MAX_TOKENS',
      usage: { promptTokens: 11, outputTokens: 7, thoughtTokens: 3 },
    });
    expect(s.generateContentStream).toHaveBeenCalledWith(cloud.prompt, { signal });
    expect(s.modelFactory.mock.calls[0]?.[1]).toEqual({
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: cloud.modelId,
        systemInstruction: task === 'triage' ? SYSTEM_PROMPT_TRIAGE : SYSTEM_PROMPT_URGENCY,
        generationConfig: {
          responseMimeType: 'application/json',
          [CLOUD_SCHEMA_BRANCH]: task === 'triage' ? TRIAGE_SCHEMA : URGENCY_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          maxOutputTokens: CLOUD_MAX_OUTPUT_TOKENS,
        },
      },
    });
    expect(s.availability).not.toHaveBeenCalled();
    expect(s.lockCalls).toEqual([]);
    await adapter.generate({ ...cloud, task }, { permit: permit() });
    expect(s.modelFactory).toHaveBeenCalledOnce();
    await adapter.generate({ ...cloud, task, modelId: 'another-model' }, { permit: permit() });
    expect(s.modelFactory).toHaveBeenCalledTimes(2);
    await adapter.generate(
      { ...cloud, task: task === 'triage' ? 'urgency_check' : 'triage' },
      { permit: permit() },
    );
    expect(s.modelFactory).toHaveBeenCalledTimes(3);
  },
);

test.each(['factory', 'start', 'stream', 'aggregate', 'probe'] as const)(
  '%s failures are captured with redacted key and SDK status',
  async (stage) => {
    const s = setup();
    const error = Object.assign(
      new Error('fetch https://example.test?key=AIzaSyntheticSecret&x=1 api_key=hidden-value'),
      {
        name: 'FirebaseError',
        code: 'fetch-error',
        customErrorData: { status: 429, sensitive: 'do not copy' },
      },
    );
    if (stage === 'factory')
      s.modelFactory.mockImplementation(() => {
        throw error;
      });
    if (stage === 'start') s.generateContentStream.mockRejectedValue(error);
    if (stage === 'stream')
      s.generateContentStream.mockImplementation(async () => ({
        stream: (async function* () {
          yield chunk();
          throw error;
        })(),
        response: Promise.reject(error),
      }));
    if (stage === 'aggregate')
      s.generateContentStream.mockImplementation(async () => ({
        stream: chunks([chunk()]),
        response: Promise.reject(error),
      }));
    if (stage === 'probe')
      s.deps.languageModel = () => ({
        availability: async () => {
          throw error;
        },
      });
    const adapter = createLiveModelAdapter(s.deps);
    const result =
      stage === 'probe' ? adapter.availability() : adapter.generate(cloud, { permit: permit() });
    await expect(result).rejects.toMatchObject({
      captured: {
        tier: stage === 'probe' ? 'device' : 'cloud',
        name: 'FirebaseError',
        code: 'fetch-error',
        status: 429,
        message: 'fetch https://example.test?key=[REDACTED]&x=1 api_key=[REDACTED]',
      },
    });
  },
);

test('stream failure holds the device lock until the response settles and preserves its original error', async () => {
  const s = setup();
  const response = Promise.withResolvers<EnhancedGenerateContentResponse>();
  s.generateContentStream.mockResolvedValue({
    stream: (async function* () {
      yield chunk('a');
      throw new DOMException('session ended', 'InvalidStateError');
    })(),
    response: response.promise,
  });
  let done = false;
  const result = createLiveModelAdapter(s.deps)
    .generate(device, {})
    .catch((error: unknown) => {
      done = true;
      return error;
    });
  await flush();
  expect(s.held()).toBe(true);
  expect(done).toBe(false);
  response.resolve(chunk());
  expect(await result).toMatchObject({
    captured: { name: 'InvalidStateError', message: 'session ended' },
  });
  expect(s.held()).toBe(false);
});

test('source violation reaches the real router as error.bug without cloud sends or learning', async () => {
  const s = setup();
  s.generateContentStream.mockResolvedValue({
    stream: chunks([chunk('unsafe', InferenceSource.IN_CLOUD)]),
    response: Promise.resolve(chunk()),
  });
  const clock = createVirtualClock();
  const examples = createMemoryExampleStore();
  const trust = createMemoryTrustStore({ window: 100 });
  const tickets = createMemoryTicketStore();
  const events: TicketEvent[] = [];
  const router = createRouter({
    adapter: createLiveModelAdapter(s.deps),
    examples,
    trust,
    tickets,
    retriever: examples.retriever(),
    jobs: createSyncJobQueue(),
    clock,
    hash: async () => 'a'.repeat(64),
    rng: { next: () => 1 },
    versionKeys: { triage: 'v', urgency: 'v', draft: 'v' },
    config: {
      name: 'adapter-contract',
      retrieval: false,
      gates: { trust: false, vote: false, validity: true },
      shadow: false,
      answerer: 'model',
      route: 'prefer-device',
    },
    policy: {
      snapshot: () => ({
        tau: 0.9,
        window: 100,
        shadowRate: 0,
        bankMinSize: 0,
        cloudDeadlineMs: 8000,
        draftHeavyEditRatio: 0.3,
        cloudModelId: 'cloud',
        thinkingLevel: 'LOW',
        promptVersion: 'v',
        killSwitch: false,
      }),
    },
  });
  await clock.runUntil(
    router.triage(
      { ticketId: 'T1', text: 'refund please', localOnly: true, online: true },
      (event) => events.push(event),
    ),
  );
  expect(events.filter((event) => event.type === 'error.bug')).toHaveLength(1);
  expect(
    events.filter(
      (event) =>
        event.type === 'device.done' ||
        event.type === 'cloud.send' ||
        event.type === 'trust.updated',
    ),
  ).toEqual([]);
  expect(await tickets.sends('T1')).toEqual([]);
  expect((await trust.snapshot('triage', 'v')).n).toBe(0);
});

test.each(['inference-source', 'nano-lock-missing'])(
  'adapter bug %s remains suppressed after supersession',
  (code) => {
    const error = {
      tier: 'device' as const,
      name: 'Bug',
      code,
      message: 'adapter contract violated',
    };
    expect(classifyError(error, { superseded: false, forCheck: false })).toMatchObject({
      outcome: 'bug',
      retry: false,
      row: 5,
    });
    expect(classifyError(error, { superseded: true, forCheck: false })).toMatchObject({
      outcome: 'unavailable',
      late: true,
      row: 0,
    });
  },
);
