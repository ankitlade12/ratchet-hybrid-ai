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
  LANE_BUSY,
  ModelCallError,
  type ModelRequest,
  permitCloud,
  SYSTEM_PROMPT_DRAFT,
  SYSTEM_PROMPT_TRIAGE,
  SYSTEM_PROMPT_URGENCY,
  type TicketEvent,
  TRIAGE_SCHEMA,
  URGENCY_SCHEMA,
} from '@ratchet/router';
import {
  type EnhancedGenerateContentResponse,
  FinishReason,
  type GenerativeModel,
  getAI,
  InferenceMode,
  InferenceSource,
  ThinkingLevel,
} from 'firebase/ai';
import { initializeApp } from 'firebase/app';
import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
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
  const lockCalls: { name: string; options: { mode: 'exclusive'; ifAvailable?: boolean } }[] = [];
  const locks: NonNullable<LiveModelDeps['locks']> = {
    async request(name, options, callback) {
      lockCalls.push({ name, options });
      // As Web Locks do: with ifAvailable a held lock is not waited for, and the callback gets null.
      if (options.ifAvailable === true && held) return callback(null);
      held = true;
      try {
        return await callback({ name, mode: 'exclusive' });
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
  const initializeDeviceModel = vi.fn<GenerativeModel['initializeDeviceModel']>(async () => {});
  const modelFactory = vi.fn<NonNullable<LiveModelDeps['modelFactory']>>(() => ({
    generateContentStream,
    initializeDeviceModel,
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
    initializeDeviceModel,
    availability,
    lockCalls,
    held: () => held,
    // Another context holds ratchet:nano until the test lets go.
    holdElsewhere(value = true) {
      held = value;
    },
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
      return callback({});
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

// The triage device model, exactly as triage builds it: a download must warm the same model.
const DEVICE_PARAMS = {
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
};

describe('the consented download (ONB-02, D-27)', () => {
  // availability() reads this value at call time, so a test can move it mid-way.
  function downloadable(s: ReturnType<typeof setup>) {
    const state = { value: 'downloadable' as 'downloadable' | 'downloading' | 'available' };
    s.deps.languageModel = () => ({ availability: async () => state.value });
    return state;
  }

  test('forwards the monitor’s progress as numbers from 0 to 1 through the triage model, built once, never generating', async () => {
    const s = setup();
    downloadable(s);
    s.initializeDeviceModel.mockImplementation(async (onDownloadProgress) => {
      for (const loaded of [0, 0.42, 1]) onDownloadProgress?.(loaded);
    });
    const adapter = createLiveModelAdapter(s.deps);
    const seen: number[] = [];
    await adapter.initializeDeviceModel((loaded) => seen.push(loaded));
    expect(seen).toEqual([0, 0.42, 1]);
    expect(s.modelFactory).toHaveBeenCalledOnce();
    expect(s.modelFactory.mock.calls[0]?.[1]).toEqual(DEVICE_PARAMS);
    expect(s.generateContentStream).not.toHaveBeenCalled();
    // "Show progress" in a second step attaches through the same model.
    await adapter.initializeDeviceModel(() => {});
    expect(s.initializeDeviceModel).toHaveBeenCalledTimes(2);
    expect(s.modelFactory).toHaveBeenCalledOnce();
  });

  test('calls the SDK before its first await, so Chrome still sees the click', async () => {
    const s = setup();
    downloadable(s);
    const adapter = createLiveModelAdapter(s.deps);
    const pending = adapter.initializeDeviceModel(() => {});
    expect(s.initializeDeviceModel).toHaveBeenCalledOnce();
    await pending;
  });

  test('a value outside 0 to 1 is clamped, and one that is not a number never reaches the page', async () => {
    const s = setup();
    downloadable(s);
    s.initializeDeviceModel.mockImplementation(async (onDownloadProgress) => {
      for (const loaded of [-0.25, 0.5, 1.5, Number.NaN]) onDownloadProgress?.(loaded);
    });
    const seen: number[] = [];
    await createLiveModelAdapter(s.deps).initializeDeviceModel((loaded) => seen.push(loaded));
    expect(seen).toEqual([0, 0.5, 1]);
  });

  test('without a LanguageModel it builds no model and refuses (edge ONB-01 empty)', async () => {
    const s = setup();
    s.deps.languageModel = () => undefined;
    const adapter = createLiveModelAdapter(s.deps);
    await expect(adapter.initializeDeviceModel(() => {})).rejects.toMatchObject({
      captured: { tier: 'device', name: 'NanoMissing', code: 'nano_missing' },
    });
    expect(s.modelFactory).not.toHaveBeenCalled();
    expect(s.initializeDeviceModel).not.toHaveBeenCalled();
  });

  test('availability alone never builds a model, in any state', async () => {
    const s = setup();
    const state = downloadable(s);
    const adapter = createLiveModelAdapter(s.deps);
    for (const value of ['downloadable', 'downloading', 'available'] as const) {
      state.value = value;
      expect(await adapter.availability()).toBe(value);
    }
    expect(s.modelFactory).not.toHaveBeenCalled();
    expect(s.initializeDeviceModel).not.toHaveBeenCalled();
  });

  test('a stopped download is captured for the device tier, redacted', async () => {
    const s = setup();
    downloadable(s);
    s.initializeDeviceModel.mockRejectedValue(
      Object.assign(new Error('download failed at https://example.test?key=AIzaSyntheticSecret'), {
        name: 'NetworkError',
        code: 'download-failed',
      }),
    );
    await expect(
      createLiveModelAdapter(s.deps).initializeDeviceModel(() => {}),
    ).rejects.toMatchObject({
      captured: {
        tier: 'device',
        name: 'NetworkError',
        code: 'download-failed',
        message: 'download failed at https://example.test?key=[REDACTED]',
      },
    });
  });

  test('the model the download built answers the next device call, after that call’s own fresh check', async () => {
    const s = setup();
    const state = downloadable(s);
    const adapter = createLiveModelAdapter(s.deps);
    await adapter.initializeDeviceModel(() => {});
    state.value = 'available';
    await expect(adapter.generate(device, {})).resolves.toMatchObject({ source: 'on_device' });
    expect(s.modelFactory).toHaveBeenCalledOnce();
    expect(s.generateContentStream).toHaveBeenCalledOnce();
  });
});

describe('the warm-up (D-16, ROUTE-09; research P5)', () => {
  test('takes ratchet:nano only if it is free, re-probes inside it, and drains one stream through the triage model', async () => {
    const s = setup();
    s.generateContentStream.mockImplementation(async () => ({
      stream: (async function* () {
        s.at(130);
        yield chunk('{"category":');
        s.at(160);
        yield chunk('"other"}');
      })(),
      response: Promise.resolve(chunk()),
    }));
    const adapter = createLiveModelAdapter(s.deps);
    await expect(adapter.warm()).resolves.toEqual({ latencyMs: 60 });
    expect(s.lockCalls).toEqual([
      { name: NANO_LOCK, options: { mode: 'exclusive', ifAvailable: true } },
    ]);
    expect(s.held()).toBe(false);
    expect(s.availability).toHaveBeenCalledOnce();
    expect(s.generateContentStream).toHaveBeenCalledOnce();
    // A short fixed prompt: no ticket text, and never a request's prompt.
    // The fixture's stream function declares no parameters, so read the call's arguments untyped.
    const prompt = (s.generateContentStream.mock.calls[0] as unknown[] | undefined)?.[0];
    expect(typeof prompt).toBe('string');
    expect(String(prompt).length).toBeLessThan(200);
    // The triage model, built once: the next triage prompts the model the warm-up loaded.
    expect(s.modelFactory).toHaveBeenCalledOnce();
    expect(s.modelFactory.mock.calls[0]?.[1]).toEqual(DEVICE_PARAMS);
    await adapter.generate(device, {});
    expect(s.modelFactory).toHaveBeenCalledOnce();
    expect(s.generateContentStream).toHaveBeenCalledTimes(2);
  });

  test('another context holding ratchet:nano skips it: null, no probe, no model', async () => {
    const s = setup();
    s.holdElsewhere();
    await expect(createLiveModelAdapter(s.deps).warm()).resolves.toBeNull();
    expect(s.lockCalls).toEqual([
      { name: NANO_LOCK, options: { mode: 'exclusive', ifAvailable: true } },
    ]);
    expect(s.availability).not.toHaveBeenCalled();
    expect(s.modelFactory).not.toHaveBeenCalled();
  });

  test.each(['downloadable', 'downloading', 'unavailable'] as const)(
    'a fresh probe that reads %s inside the lock returns null and builds no model',
    async (state) => {
      const s = setup();
      s.deps.languageModel = () => ({ availability: async () => state });
      await expect(createLiveModelAdapter(s.deps).warm()).resolves.toBeNull();
      expect(s.modelFactory).not.toHaveBeenCalled();
      expect(s.generateContentStream).not.toHaveBeenCalled();
    },
  );

  test('without a LanguageModel it returns null and touches neither the lock nor the SDK', async () => {
    const s = setup();
    s.deps.languageModel = () => undefined;
    await expect(createLiveModelAdapter(s.deps).warm()).resolves.toBeNull();
    expect(s.lockCalls).toEqual([]);
    expect(s.modelFactory).not.toHaveBeenCalled();
  });

  test('never the raw Prompt API: the provider is only probed, and the SDK model does the call', async () => {
    const s = setup();
    const create = vi.fn();
    const prompt = vi.fn();
    // The global as Chrome ships it, with the calls product code must never make.
    const provider = { availability: s.availability, create, prompt };
    s.deps.languageModel = () => provider;
    await expect(createLiveModelAdapter(s.deps).warm()).resolves.toMatchObject({
      latencyMs: expect.any(Number),
    });
    expect(create).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(s.generateContentStream).toHaveBeenCalledOnce();
  });

  test('a warm-up that fails is captured for the device tier, redacted, and lets go of the lock', async () => {
    const s = setup();
    s.generateContentStream.mockRejectedValue(
      Object.assign(new Error('failed at https://example.test?key=AIzaSyntheticSecret'), {
        name: 'UnknownError',
      }),
    );
    await expect(createLiveModelAdapter(s.deps).warm()).rejects.toMatchObject({
      captured: {
        tier: 'device',
        name: 'UnknownError',
        message: 'failed at https://example.test?key=[REDACTED]',
      },
    });
    expect(s.held()).toBe(false);
  });
});

describe('a background device call (plan 03-10, device_sample; D-14)', () => {
  test('asks for ratchet:nano only if it is free, then runs with the fresh probe as a foreground call does', async () => {
    const s = setup();
    const adapter = createLiveModelAdapter(s.deps);
    await expect(adapter.generate(device, { background: true })).resolves.toMatchObject({
      source: 'on_device',
    });
    expect(s.lockCalls).toEqual([
      { name: NANO_LOCK, options: { mode: 'exclusive', ifAvailable: true } },
    ]);
    expect(s.availability).toHaveBeenCalledOnce();
    expect(s.held()).toBe(false);
  });

  test('another context holding ratchet:nano gets a LaneBusy error, before any probe or model', async () => {
    const s = setup();
    s.holdElsewhere();
    await expect(
      createLiveModelAdapter(s.deps).generate(device, { background: true }),
    ).rejects.toMatchObject({
      name: 'ModelCallError',
      captured: { tier: 'device', name: LANE_BUSY },
    });
    expect(s.availability).not.toHaveBeenCalled();
    expect(s.modelFactory).not.toHaveBeenCalled();
    expect(s.generateContentStream).not.toHaveBeenCalled();
  });

  test('a LaneBusy error is no bug and no lasting failure for the router', () => {
    const captured = { tier: 'device' as const, name: LANE_BUSY, message: 'held' };
    expect(classifyError(captured, { superseded: false, forCheck: false })).toMatchObject({
      outcome: 'unavailable',
      retry: true,
    });
  });
});

// Code review WR-02: the router aborts a foreground device call it gave up on. A call still waiting
// for ratchet:nano then stops waiting, so Nano never runs later for a ticket nobody waits on. Web
// Locks refuse a signal together with ifAvailable, so a background call never sends one.
describe('a device call the router gave up on (WR-02)', () => {
  test('waiting for ratchet:nano, it stops on its signal and never probes or runs Nano', async () => {
    const s = setup();
    const granted = Promise.withResolvers<void>();
    const seen: { mode: 'exclusive'; ifAvailable?: boolean; signal?: AbortSignal }[] = [];
    s.deps.locks = {
      async request(_name, options, callback) {
        seen.push(options);
        // As Web Locks do: a request whose signal aborts before the grant rejects with its reason.
        await new Promise<void>((resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          });
          void granted.promise.then(resolve);
        });
        return callback({});
      },
    };
    const controller = new AbortController();
    const call = createLiveModelAdapter(s.deps).generate(device, { signal: controller.signal });
    await flush();
    controller.abort();
    // By the next macrotask the call has stopped waiting, or it is still waiting for the lock.
    const outcome = await Promise.race([
      call.then(
        () => 'answered',
        (error: unknown) => error,
      ),
      new Promise((resolve) => setTimeout(() => resolve('still waiting for the lock'), 0)),
    ]);
    granted.resolve();
    await flush();
    expect(outcome).toMatchObject({ captured: { tier: 'device', name: 'AbortError' } });
    expect(seen).toEqual([{ mode: 'exclusive', signal: controller.signal }]);
    expect(s.availability).not.toHaveBeenCalled();
    expect(s.generateContentStream).not.toHaveBeenCalled();
  });

  test('a background call asks with ifAvailable and no signal', async () => {
    const s = setup();
    const controller = new AbortController();
    await createLiveModelAdapter(s.deps).generate(device, {
      background: true,
      signal: controller.signal,
    });
    expect(s.lockCalls).toEqual([
      { name: NANO_LOCK, options: { mode: 'exclusive', ifAvailable: true } },
    ]);
  });
});

describe('the draft models (plan 03-12; D-09)', () => {
  const draftDevice: ModelRequest = { ...device, task: 'draft', schemaVersion: 'draft-1' };
  const draftCloud: ModelRequest = { ...cloud, task: 'draft', schemaVersion: 'draft-1' };
  function draftPermit() {
    const result = permitCloud({ ticketId: 'T1', localOnly: false }, 'draft');
    if (!result) throw new Error('fixture permit missing');
    return result;
  }
  function stopped(reason: FinishReason): EnhancedGenerateContentResponse {
    return {
      ...chunk('b', InferenceSource.IN_CLOUD),
      candidates: [
        {
          index: 0,
          content: { role: 'model', parts: [{ type: 'text', text: 'b' }] },
          finishReason: reason,
        },
      ],
    };
  }

  test('a device draft runs on a second long-lived device model, plain text, under ratchet:nano', async () => {
    const s = setup();
    const adapter = createLiveModelAdapter(s.deps);
    await adapter.generate(device, {});
    await expect(adapter.generate(draftDevice, {})).resolves.toMatchObject({ source: 'on_device' });
    await adapter.generate(draftDevice, {});
    // The triage model and the draft model, each built once.
    expect(s.modelFactory).toHaveBeenCalledTimes(2);
    expect(s.modelFactory.mock.calls[1]?.[1]).toEqual({
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: {
          expectedInputs: [{ type: 'text', languages: ['en'] }],
          expectedOutputs: [{ type: 'text', languages: ['en'] }],
          initialPrompts: [
            { role: 'system', content: [{ type: 'text', value: SYSTEM_PROMPT_DRAFT }] },
          ],
        },
      },
    });
    // Each device call takes the lock and probes again inside it.
    expect(s.lockCalls.map((call) => call.name)).toEqual([NANO_LOCK, NANO_LOCK, NANO_LOCK]);
    expect(s.availability).toHaveBeenCalledTimes(3);
  });

  test('a device draft is refused before any model when Nano is not available', async () => {
    const s = setup();
    s.availability.mockResolvedValue('downloadable' as never);
    const adapter = createLiveModelAdapter(s.deps);
    await expect(adapter.generate(draftDevice, {})).rejects.toMatchObject({
      captured: { tier: 'device', code: 'nano_missing' },
    });
    expect(s.modelFactory).not.toHaveBeenCalled();
  });

  test('a cloud draft streams plain text from the policy model: its system prompt, thinking LOW, the cap, no schema', async () => {
    const s = setup();
    s.generateContentStream.mockResolvedValue({
      stream: chunks([chunk('a', InferenceSource.IN_CLOUD), stopped(FinishReason.STOP)]),
      response: Promise.resolve(chunk('ab', InferenceSource.IN_CLOUD)),
    });
    const adapter = createLiveModelAdapter(s.deps);
    const signal = new AbortController().signal;
    await expect(
      adapter.generate(draftCloud, { signal, permit: draftPermit() }),
    ).resolves.toMatchObject({ text: 'ab', source: 'in_cloud' });
    expect(s.generateContentStream).toHaveBeenCalledWith(draftCloud.prompt, { signal });
    expect(s.modelFactory.mock.calls[0]?.[1]).toEqual({
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: draftCloud.modelId,
        systemInstruction: SYSTEM_PROMPT_DRAFT,
        generationConfig: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          maxOutputTokens: CLOUD_MAX_OUTPUT_TOKENS,
        },
      },
    });
    // The draft has a cloud model of its own, beside the triage's.
    await adapter.generate(cloud, { permit: permit() });
    expect(s.modelFactory).toHaveBeenCalledTimes(2);
    expect(s.lockCalls).toEqual([]);
  });

  test('a cloud draft without its own ticket’s permit never reaches a model', async () => {
    const s = setup();
    const adapter = createLiveModelAdapter(s.deps);
    await expect(adapter.generate(draftCloud, {})).rejects.toMatchObject({
      captured: { tier: 'cloud', name: 'CloudPermitMissing' },
    });
    expect(s.modelFactory).not.toHaveBeenCalled();
  });

  test('a draft cut off at its output cap is an error, not a draft', async () => {
    const s = setup();
    s.generateContentStream.mockResolvedValue({
      stream: chunks([chunk('a', InferenceSource.IN_CLOUD), stopped(FinishReason.MAX_TOKENS)]),
      response: Promise.resolve(chunk('ab', InferenceSource.IN_CLOUD)),
    });
    const adapter = createLiveModelAdapter(s.deps);
    await expect(adapter.generate(draftCloud, { permit: draftPermit() })).rejects.toMatchObject({
      captured: { tier: 'cloud', name: 'CloudOutputError', code: 'max-tokens' },
    });
  });
});
