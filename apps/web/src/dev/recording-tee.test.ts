import {
  createLabRun,
  createVirtualClock,
  type LabTicket,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type RecordingRecord,
  recordingKey,
} from '@ratchet/router';
import { expect, it, vi } from 'vitest';
import { captureRecording, createRecordingTee, HARNESS_CAP_MS } from './recording-tee.ts';

const ticket: LabTicket = {
  id: 'test',
  subject: 'Test',
  body: 'Synthetic fixture',
  gold: {
    category: 'billing_charge',
    urgency: 'low',
    sentiment: 'neutral',
    order_id: '',
    amount: '',
    customer_name: '',
    product: '',
  },
};
const live: ModelAdapter = {
  kind: 'live',
  availability: async () => 'available',
  generate: async () => ({
    text: JSON.stringify(ticket.gold),
    source: 'on_device',
    latencyMs: 0,
    firstTextMs: null,
    finishReason: 'STOP',
    usage: null,
  }),
};

it('awaits ticket progress after each frozen-bank triage without finalizing', async () => {
  const onTicket = vi.fn();
  const lab = createLabRun({
    tickets: [ticket],
    records: { device: new Map(), cloud: new Map() },
    seed: 1,
    policy: 'firebase-default',
    versionKeys: { triage: 't', urgency: 'u', draft: 'd' },
    makeAdapter: () => live,
    onTicket,
  });
  await lab.run();
  expect(onTicket).toHaveBeenCalledOnce();
  const events = await lab.run([ticket], { fixedBank: true });
  expect(events.some((event) => event.type === 'finalized')).toBe(false);
});

const request: ModelRequest = {
  ticketId: 'test',
  task: 'triage',
  tier: 'device',
  modelId: 'fake',
  schemaVersion: '1',
  options: {},
  prompt: 'Synthetic fixture',
  promptHash: 'fake',
};
function setup(adapter: ModelAdapter = live, cloudMode: 'off' | 'recorded' = 'off') {
  const clock = createVirtualClock();
  const existing = {
    device: new Map<string, RecordingRecord>(),
    cloud: new Map<string, RecordingRecord>(),
  };
  const append = vi.fn(async (_record: RecordingRecord) => {});
  const tee = createRecordingTee({
    live: adapter,
    run: 'test',
    existing,
    cloudMode,
    append,
    clock,
    cleanedHashOf: () => 'hash',
  });
  return { clock, existing, append, tee };
}

it('holds real work and durable append before replaying exact deltas; resumes without a live call', async () => {
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const generate = vi.fn(async (_request, io) => {
    io.onText('{"category":"billing_charge"', 0);
    await wait;
    io.onText('}', 1);
    return {
      text: '{"category":"billing_charge"}',
      source: 'on_device' as const,
      latencyMs: 1,
      firstTextMs: 0,
      finishReason: 'STOP',
      usage: { promptTokens: 3, outputTokens: 4, thoughtTokens: 0 },
    };
  });
  const { clock, existing, append, tee } = setup({ ...live, generate });
  const chunks: { delta: string; at: number }[] = [];
  let fired = false;
  void clock.sleep(10000).then(() => {
    fired = true;
  });
  const done = clock.runUntil(
    tee.generate(request, { onText: (delta) => chunks.push({ delta, at: clock.now() }) }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(generate).toHaveBeenCalledOnce();
  expect(clock.now()).toBe(0);
  expect(fired).toBe(false);
  expect(chunks).toEqual([]);
  release();
  await done;
  const record = existing.device.get(await recordingKey(request));
  expect(record).toMatchObject({
    run: 'test',
    cleanedHash: 'hash',
    inferenceSource: 'on_device',
    finishReason: 'STOP',
    error: null,
  });
  expect(chunks).toEqual(record?.chunks.map((chunk) => ({ delta: chunk.delta, at: chunk.atMs })));
  expect(record?.categoryMs).toBe(record?.firstChunkMs);
  expect(append).toHaveBeenCalledOnce();
  await clock.runUntil(tee.generate(request, {}));
  expect(generate).toHaveBeenCalledOnce();
});

it('durably captures live failures and replays their captured error', async () => {
  const error = {
    tier: 'device' as const,
    name: 'NanoMissing',
    code: 'nano_missing',
    message: 'nano_missing',
  };
  const { tee, clock, append } = setup({
    ...live,
    generate: async () => {
      throw new ModelCallError(error);
    },
  });
  await expect(clock.runUntil(tee.generate(request, {}))).rejects.toMatchObject({
    captured: error,
  });
  expect(append.mock.calls[0]?.[0].error).toEqual(error);
});

it('does not replay or cache a record whose durable write failed', async () => {
  const { tee, clock, append, existing } = setup();
  append.mockRejectedValueOnce(new Error('disk full'));
  await expect(clock.runUntil(tee.generate(request, {}))).rejects.toThrow('disk full');
  expect(existing.device.size).toBe(0);
});

it('cloud off rejects without calls or records; recorded misses remain misses', async () => {
  const generate = vi.fn(live.generate);
  const off = setup({ ...live, generate });
  await expect(off.tee.generate({ ...request, tier: 'cloud' }, {})).rejects.toMatchObject({
    captured: { name: 'CloudOff' },
  });
  expect(generate).not.toHaveBeenCalled();
  expect(off.append).not.toHaveBeenCalled();
  const recorded = setup(live, 'recorded');
  const { permitCloud } = await import('@ratchet/router');
  const permit = permitCloud({ ticketId: request.ticketId, localOnly: false }, 'triage');
  if (!permit) throw new Error('fixture permit');
  await expect(
    recorded.clock.runUntil(recorded.tee.generate({ ...request, tier: 'cloud' }, { permit })),
  ).rejects.toMatchObject({ name: 'RecordingMiss' });
});

it('caps a live call even if its adapter ignores abort', async () => {
  vi.useFakeTimers();
  try {
    const pending = captureRecording({
      live: { ...live, generate: () => new Promise(() => {}) },
      request,
      run: 'test',
      cleanedHash: 'hash',
      capMs: HARNESS_CAP_MS,
    });
    // Web Crypto hashes on a real task; yield before advancing the deadline.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(HARNESS_CAP_MS);
    expect((await pending).error?.name).toBe('HarnessCap');
  } finally {
    vi.useRealTimers();
  }
});
