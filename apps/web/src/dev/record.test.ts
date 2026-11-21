import {
  cleanTicket,
  type ModelAdapter,
  ModelCallError,
  type RecordingRecord,
  sha256Hex,
  ticketText,
} from '@ratchet/router';
import { describe, expect, it, vi } from 'vitest';
import {
  type DatasetTicket,
  devStore,
  type RecordStore,
  recordSession,
  requestedRuns,
  withRecorderLock,
} from './record.ts';
import { recordCloud } from './record-cloud.ts';
import { LAB_SEED, type PromptsLock, type RunName } from './run-plan.ts';

const gold = {
  category: 'product_question' as const,
  urgency: 'low' as const,
  sentiment: 'neutral' as const,
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
const lock: PromptsLock = {
  version: 'test',
  frozenAt: '',
  constants: {},
  lockHash: 'a'.repeat(64),
  groups: {
    triage: { version: 't', parts: {}, hash: 'a'.repeat(64) },
    urgency: { version: 'u', parts: {}, hash: 'b'.repeat(64) },
    draft: { version: 'unfrozen', parts: {}, hash: 'unfrozen' },
  },
};
async function fixture() {
  const stream = await Promise.all(
    ['R001', 'R002', 'R003'].map(async (id, index) => {
      const subject = `Synthetic ${id}`;
      const body = index === 2 ? 'Synthetic gift tomorrow' : 'Synthetic product information';
      return {
        id,
        subject,
        body,
        gold,
        cleanedHash: await sha256Hex(cleanTicket(ticketText(subject, body))),
      };
    }),
  );
  const docs = new Map<string, unknown>();
  const logs = new Map<string, unknown[]>();
  const store: RecordStore = {
    async read(run, file, format) {
      const value = format === 'json' ? docs.get(`${run}/${file}`) : logs.get(`${run}/${file}`);
      return value === undefined
        ? ''
        : format === 'json'
          ? JSON.stringify(value)
          : (value as unknown[]).map((line) => JSON.stringify(line)).join('\n');
    },
    async put(run, file, value) {
      docs.set(`${run}/${file}`, structuredClone(value));
    },
    async append(run, file, value) {
      const key = `${run}/${file}`;
      logs.set(key, [...(logs.get(key) ?? []), structuredClone(value)]);
    },
  };
  const generate = vi.fn<ModelAdapter['generate']>(async (_request, io) => {
    io.onText?.(JSON.stringify(gold), 0);
    return {
      text: JSON.stringify(gold),
      source: 'on_device',
      latencyMs: 0,
      firstTextMs: 0,
      finishReason: 'STOP',
      usage: null,
    };
  });
  const live = vi.fn(
    (): ModelAdapter => ({ kind: 'live', availability: async () => 'available', generate }),
  );
  const options = {
    stream,
    frozen: [] as DatasetTicket[],
    lock,
    env: { teacherModelId: 'fake', chromeMajor: '157', browserBrand: 'Chrome' },
    runs: ['smoke'] as RunName[],
    night: false,
    limit: null,
    store,
    live,
    status: vi.fn(),
    visibility: () => 'visible',
  };
  return { options, docs, logs, generate, live, store };
}

it('rejects invalid query input and distinguishes the night session from explicit smoke', () => {
  expect(requestedRuns(new URLSearchParams()).night).toBe(true);
  expect(requestedRuns(new URLSearchParams('runs=smoke,smoke-cloud&limit=3'))).toEqual({
    runs: ['smoke', 'smoke-cloud'],
    night: false,
    limit: 3,
  });
  for (const query of ['runs=', 'runs=missing', 'runs=smoke,smoke', 'limit=0', 'limit=1.5'])
    expect(() => requestedRuns(new URLSearchParams(query))).toThrow();
});

it('checks every cleaned hash before initializing models or writing progress', async () => {
  const f = await fixture();
  const ticket = f.options.stream[2];
  if (!ticket) throw new Error('Missing synthetic fixture');
  ticket.cleanedHash = 'bad';
  await expect(recordSession(f.options)).rejects.toThrow('cleanedHash mismatch for R003');
  expect(f.live).not.toHaveBeenCalled();
  expect(f.docs.size).toBe(0);
});

it('refuses real runs without the prompt lock and malformed locks before any writes', async () => {
  const f = await fixture();
  await expect(recordSession({ ...f.options, runs: ['stream'], lock: null })).rejects.toThrow(
    'prompts-lock is missing',
  );
  await expect(
    recordSession({
      ...f.options,
      lock: { ...lock, groups: { ...lock.groups, triage: { ...lock.groups.triage, hash: 'bad' } } },
    }),
  ).rejects.toThrow('groups.triage.hash');
  expect(f.live).not.toHaveBeenCalled();
  expect(f.docs.size).toBe(0);
});

it('records synthetic smoke, resumes by key and never writes night/done for explicit runs', async () => {
  const f = await fixture();
  await recordSession({ ...f.options, lock: null });
  expect(f.generate).toHaveBeenCalledTimes(3);
  const progress = f.docs.get('smoke/progress') as Record<string, unknown>;
  expect(progress).toMatchObject({
    done: 3,
    total: 3,
    complete: true,
    seed: LAB_SEED,
    ticketIds: ['R001', 'R002', 'R003'],
  });
  expect(f.logs.get('smoke/records')).toHaveLength(3);
  expect(f.docs.has('night/done')).toBe(false);
  f.docs.set('smoke/progress', { ...progress, complete: false, done: 2 });
  await recordSession({ ...f.options, lock: null });
  expect(f.generate).toHaveBeenCalledTimes(3);
  expect(f.logs.get('smoke/records')).toHaveLength(3);
  expect(f.docs.get('smoke/progress')).toMatchObject({ complete: true });
});

it('keeps repeat runs in distinct namespaces and writes the night completion inventory', async () => {
  const f = await fixture();
  await recordSession({ ...f.options, runs: ['stream', 'stream-repeat'], night: true, limit: 1 });
  expect(f.generate).toHaveBeenCalledTimes(2);
  expect(f.logs.get('stream/records')).toHaveLength(1);
  expect(f.logs.get('stream-repeat/records')).toHaveLength(1);
  expect(f.docs.get('night/done')).toMatchObject({
    complete: ['stream', 'stream-repeat'],
    stopped: [],
    blocked: [],
  });
  expect(f.docs.get('night/heartbeat')).toMatchObject({
    run: 'stream-repeat',
    visibilityState: 'visible',
  });
});

it('refuses retained recordings without progress instead of assigning new provenance', async () => {
  const f = await fixture();
  await recordSession({ ...f.options, limit: 1 });
  const records = structuredClone(f.logs.get('smoke/records'));
  f.docs.delete('smoke/progress');
  f.generate.mockClear();
  const options = { ...f.options, limit: 1, env: { ...f.options.env, chromeMajor: '158' } };
  await recordSession(options);
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.docs.has('smoke/progress')).toBe(false);
  expect(f.docs.get('smoke/progress-failure')).toMatchObject({
    complete: false,
    stopped: expect.stringContaining('recordings without progress'),
  });
  expect(f.logs.get('smoke/records')).toEqual(records);
  await recordSession(options);
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.docs.has('smoke/progress')).toBe(false);
});

it('stops a failed durable append and continues the next independent run', async () => {
  const f = await fixture();
  const original = f.store.append;
  f.store.append = vi.fn(async (run, file, value) => {
    if (run === 'stream' && file === 'records') throw new Error('disk full');
    await original(run, file, value);
  });
  await recordSession({ ...f.options, runs: ['stream', 'zeroshot'], limit: 1 });
  expect(f.docs.get('stream/progress')).toMatchObject({
    stopped: 'error Error: disk full',
    complete: false,
  });
  expect(f.docs.get('zeroshot/progress')).toMatchObject({ complete: true });
  const calls = f.generate.mock.calls.length;
  await recordSession({ ...f.options, runs: ['stream', 'zeroshot'], limit: 1 });
  expect(f.generate).toHaveBeenCalledTimes(calls);
});

it('contains a periodic heartbeat failure to its current run', async () => {
  const f = await fixture();
  let tick: () => void = () => {};
  const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation((callback) => {
    tick = callback as () => void;
    return 1 as unknown as ReturnType<typeof setInterval>;
  });
  const clear = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
  const originalPut = f.store.put;
  let heartbeats = 0;
  f.store.put = async (run, file, value) => {
    if (file === 'heartbeat' && ++heartbeats === 2) throw new Error('heartbeat unavailable');
    await originalPut(run, file, value);
  };
  const generate = f.generate.getMockImplementation();
  if (!generate) throw new Error('Missing synthetic adapter');
  f.generate.mockImplementationOnce(async (request, io) => {
    tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return generate(request, io);
  });
  try {
    await recordSession({ ...f.options, runs: ['stream', 'zeroshot'], limit: 1 });
    expect(f.docs.get('stream/progress')).toMatchObject({
      stopped: 'error Error: heartbeat unavailable',
    });
    expect(f.docs.get('zeroshot/progress')).toMatchObject({ complete: true, stopped: null });
  } finally {
    interval.mockRestore();
    clear.mockRestore();
  }
});

it('stops the third unchanged start before making a call', async () => {
  const f = await fixture();
  await recordSession({ ...f.options, limit: 1 });
  const progress = f.docs.get('smoke/progress') as Record<string, unknown>;
  f.docs.set('smoke/progress', {
    ...progress,
    done: 0,
    complete: false,
    starts: [
      { at: '', done: 0 },
      { at: '', done: 0 },
    ],
  });
  f.generate.mockClear();
  await recordSession({ ...f.options, limit: 1 });
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.docs.get('smoke/progress')).toMatchObject({
    stopped: 'no progress after 3 starts at 0/1',
  });
});

it('blocks cloud-dependent runs after cloud stop while still recording cloud-off runs', async () => {
  const f = await fixture();
  // Produce a well-formed progress envelope then persist a synthetic cloud stop.
  await recordSession({ ...f.options, limit: 1 });
  f.docs.set('cloud/progress', {
    ...(f.docs.get('smoke/progress') as object),
    run: 'cloud',
    complete: false,
    stopped: '403 x3',
  });
  await recordSession({
    ...f.options,
    runs: ['cloud', 'inattentive', 'zeroshot'],
    night: true,
    limit: 1,
  });
  expect(f.docs.get('night/done')).toMatchObject({
    complete: ['zeroshot'],
    stopped: [{ run: 'cloud', reason: '403 x3' }],
    blocked: ['inattentive'],
  });
});

it('reconstructs the stream bank without live fills before both frozen passes', async () => {
  const f = await fixture();
  const source = f.options.stream[0];
  if (!source) throw new Error('Missing synthetic fixture');
  const frozenTicket = { ...source, id: 'F001', subject: 'Synthetic frozen ticket' };
  frozenTicket.cleanedHash = await sha256Hex(
    cleanTicket(ticketText(frozenTicket.subject, frozenTicket.body)),
  );
  const frozen = [frozenTicket];
  await recordSession({ ...f.options, frozen, runs: ['stream', 'frozen'], limit: 1 });
  expect(f.docs.get('frozen/progress')).toMatchObject({
    complete: true,
    total: 2,
    done: 2,
    ticketIds: ['F001', 'F001'],
  });
  const count = f.generate.mock.calls.length;
  expect(count).toBe(3);
  const progress = f.docs.get('frozen/progress') as object;
  f.docs.set('frozen/progress', { ...progress, complete: false, done: 1 });
  await recordSession({ ...f.options, frozen, runs: ['frozen'], limit: 1 });
  expect(f.generate).toHaveBeenCalledTimes(count);
});

it('holds the recorder lock for the whole session and refuses a competing recorder', async () => {
  const f = await fixture();
  let held = false;
  const locks = {
    request: async (
      _name: string,
      _options: unknown,
      callback: (lock: object | null) => Promise<unknown>,
    ) => {
      if (held) return callback(null);
      held = true;
      try {
        return await callback({});
      } finally {
        held = false;
      }
    },
  } as Pick<LockManager, 'request'>;
  const run = vi.fn();
  await withRecorderLock(locks, f.store, 'http://localhost/dev/record.html', async () => {
    expect(held).toBe(true);
    expect(await withRecorderLock(locks, f.store, 'http://localhost/dev/record.html', run)).toBe(
      false,
    );
  });
  expect(run).not.toHaveBeenCalled();
  expect(f.docs.has('night/recorder-busy')).toBe(true);
  expect(held).toBe(false);
});

it('reports failed dev API reads and writes without treating them as empty recordings', async () => {
  const store = devStore(vi.fn(async () => new Response('', { status: 500 })));
  await expect(store.read('stream', 'progress', 'json')).rejects.toThrow('HTTP 500');
  await expect(store.append('stream', 'records', {})).rejects.toThrow('HTTP 500');
  await expect(store.put('stream', 'progress', {})).rejects.toThrow('HTTP 500');
});

describe('cloud safety with synthetic adapters', () => {
  async function cloudFixture(count = 1) {
    const f = await fixture();
    const records: RecordingRecord[] = [];
    const waits: number[] = [];
    let now = 0;
    const stop = vi.fn(async (_reason: string) => {});
    const onTicket = vi.fn(async (_id: string, _spend: number) => {});
    const live: ModelAdapter = {
      kind: 'live',
      availability: async () => 'available',
      generate: vi.fn<ModelAdapter['generate']>(async () => ({
        text: '{}',
        source: 'in_cloud',
        latencyMs: 0,
        firstTextMs: null,
        finishReason: 'MAX_TOKENS',
        usage: { promptTokens: 100, outputTokens: 20, thoughtTokens: 10 },
      })),
    };
    const tickets = Array.from({ length: count }, (_, i) => ({
      id: `C${i}`,
      cleanedHash: 'synthetic',
      requests: [
        {
          ticketId: `C${i}`,
          task: 'triage' as const,
          tier: 'cloud' as const,
          modelId: 'fake',
          schemaVersion: '1',
          options: {},
          prompt: `synthetic-${i}`,
          promptHash: `fake-${i}`,
        },
      ],
    }));
    const options = {
      run: 'cloud',
      tickets,
      existing: new Map<string, RecordingRecord>(),
      live,
      clock: {
        now: () => now,
        sleep: async (ms: number, signal?: AbortSignal) => {
          if (signal?.aborted) throw signal.reason;
          waits.push(ms);
          now += ms;
        },
      },
      signal: new AbortController().signal,
      spendUsd: 0,
      append: async (record: RecordingRecord) => {
        records.push(record);
      },
      onSpend: async (_spend: number) => {},
      onTicket,
      stop,
    };
    return { ...f, options, records, waits, stop, onTicket, live };
  }
  it('retries transient failures three times through the bucket and records only the final attempt', async () => {
    const f = await cloudFixture();
    const generate = vi.mocked(f.live.generate);
    for (let i = 0; i < 3; i++)
      generate.mockRejectedValueOnce(
        new ModelCallError({ tier: 'cloud', name: 'Error', status: 503, message: 'synthetic' }),
      );
    await recordCloud(f.options);
    expect(generate).toHaveBeenCalledTimes(4);
    expect(f.waits.filter((ms) => ms >= 2000)).toEqual([2000, 4000, 8000]);
    expect(f.records).toHaveLength(1);
    expect(f.records[0]?.finishReason).toBe('MAX_TOKENS');
    expect(f.onTicket).toHaveBeenCalledOnce();
    await recordCloud(f.options);
    expect(generate).toHaveBeenCalledTimes(4);
  });
  it('stops concurrent cloud workers after three auth rejections with no retries', async () => {
    const f = await cloudFixture(10);
    vi.mocked(f.live.generate).mockRejectedValue(
      new ModelCallError({ tier: 'cloud', name: 'Error', status: 403, message: 'synthetic' }),
    );
    await recordCloud(f.options);
    expect(f.stop).toHaveBeenCalledWith('403 x3');
    expect(vi.mocked(f.live.generate).mock.calls.length).toBeLessThanOrEqual(4);
  });
  it('stops on projected spend and honors a persisted spend cap before any call', async () => {
    const f = await cloudFixture();
    vi.mocked(f.live.generate).mockResolvedValue({
      text: '{}',
      source: 'in_cloud',
      latencyMs: 0,
      firstTextMs: null,
      finishReason: 'STOP',
      usage: { promptTokens: 0, outputTokens: 3000000, thoughtTokens: 0 },
    });
    await recordCloud(f.options);
    expect(f.stop).toHaveBeenCalledWith(expect.stringMatching(/^projected .* USD$/));
    const g = await cloudFixture();
    await recordCloud({ ...g.options, spendUsd: 11 });
    expect(g.live.generate).not.toHaveBeenCalled();
    expect(g.stop).toHaveBeenCalledWith('projected 11.00 USD');
  });
  it('aborts peers and surfaces a durable-write failure', async () => {
    const f = await cloudFixture(10);
    await expect(
      recordCloud({
        ...f.options,
        append: async () => {
          throw new Error('disk full');
        },
      }),
    ).rejects.toThrow('disk full');
    expect(vi.mocked(f.live.generate).mock.calls.length).toBeLessThanOrEqual(4);
  });
});
