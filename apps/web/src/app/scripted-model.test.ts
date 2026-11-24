import {
  type CapturedError,
  ModelCallError,
  type ModelRequest,
  permitCloud,
} from '@ratchet/router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRemoteConfigPolicy } from '../platform/policy-source.ts';
import {
  createScriptedAdapter,
  createScriptedRemoteConfig,
  type RatchetScript,
  readScript,
  SCRIPTED_MARKER,
} from './scripted-model.ts';

afterEach(() => {
  vi.useRealTimers();
});

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    ticketId: 'T1',
    task: 'triage',
    tier: 'cloud',
    modelId: 'gemini-3.8-flash',
    schemaVersion: 'triage-1',
    options: {},
    prompt: 'Triage this ticket: my kettle arrived cracked',
    promptHash: 'h',
    ...overrides,
  };
}
// A permit for a ticket that is not local only, which permitCloud always grants.
function permitFor(ticketId: string) {
  const permit = permitCloud({ ticketId, localOnly: false }, 'triage');
  if (permit === null) throw new Error('permitCloud refused a ticket that is not local only');
  return permit;
}
const permit = permitFor('T1');

const SCRIPT: RatchetScript = {
  availability: 'available',
  calls: [
    {
      task: 'triage',
      tier: 'cloud',
      text: 'abcdefgh',
      chunks: 4,
      delayMs: 300,
      firstDelayMs: 100,
      finishReason: 'STOP',
    },
    { task: 'triage', tier: 'device', match: 'lamp', text: 'lamp answer' },
    { task: 'triage', tier: 'device', text: 'device answer' },
  ],
};

test('the marker the post-build check looks for is the scripted adapter literal', () => {
  expect(SCRIPTED_MARKER).toBe('ratchet-scripted-adapter');
});

test('availability is the script’s', async () => {
  expect(await createScriptedAdapter(SCRIPT).availability()).toBe('available');
  expect(
    await createScriptedAdapter({ availability: 'unavailable', calls: [] }).availability(),
  ).toBe('unavailable');
});

test('a scripted call streams its text in its chunks with the given delays', async () => {
  vi.useFakeTimers();
  const deltas: [string, number][] = [];
  const pending = createScriptedAdapter(SCRIPT).generate(request(), {
    permit,
    onText: (delta, atMs) => deltas.push([delta, atMs]),
  });
  await vi.advanceTimersByTimeAsync(99);
  expect(deltas).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(deltas).toEqual([['ab', 100]]);
  await vi.advanceTimersByTimeAsync(300);
  expect(deltas.map(([delta]) => delta)).toEqual(['ab', 'cd']);
  await vi.advanceTimersByTimeAsync(600);
  const result = await pending;
  expect(deltas).toEqual([
    ['ab', 100],
    ['cd', 400],
    ['ef', 700],
    ['gh', 1000],
  ]);
  expect(result).toEqual({
    text: 'abcdefgh',
    source: 'in_cloud',
    latencyMs: 1000,
    firstTextMs: 100,
    finishReason: 'STOP',
    usage: null,
  });
});

test('the source follows the tier, and the first call whose match fits answers', async () => {
  const adapter = createScriptedAdapter(SCRIPT);
  const lamp = await adapter.generate(request({ tier: 'device', prompt: 'a lamp ticket' }), {});
  expect(lamp).toMatchObject({ text: 'lamp answer', source: 'on_device' });
  const other = await adapter.generate(request({ tier: 'device', prompt: 'a mug ticket' }), {});
  expect(other).toMatchObject({ text: 'device answer', source: 'on_device' });
});

test('a scripted error is thrown as a ModelCallError carrying it', async () => {
  const error: CapturedError = {
    tier: 'cloud',
    name: 'FirebaseError',
    code: 'fetch-error',
    status: 401,
    message: 'Firebase App Check token is invalid.',
  };
  const adapter = createScriptedAdapter({
    availability: 'unavailable',
    calls: [{ task: 'triage', tier: 'cloud', text: '', error }],
  });
  const failure = await adapter.generate(request(), { permit }).catch((thrown: unknown) => thrown);
  expect(failure).toBeInstanceOf(ModelCallError);
  expect((failure as ModelCallError).captured).toEqual(error);
});

test('a cloud call without a permit for its ticket is refused, as the live adapter refuses it', async () => {
  const adapter = createScriptedAdapter(SCRIPT);
  const other = permitFor('T2');
  for (const io of [{}, { permit: other }]) {
    const failure = await adapter.generate(request(), io).catch((thrown: unknown) => thrown);
    expect(failure).toBeInstanceOf(ModelCallError);
    expect((failure as ModelCallError).captured).toMatchObject({
      tier: 'cloud',
      name: 'CloudPermitMissing',
    });
  }
});

test('a request no scripted call fits is a script miss, never an answer', async () => {
  const adapter = createScriptedAdapter({ availability: 'available', calls: [] });
  const failure = await adapter
    .generate(request({ tier: 'device' }), {})
    .catch((thrown: unknown) => thrown);
  expect(failure).toBeInstanceOf(ModelCallError);
  expect((failure as ModelCallError).captured).toMatchObject({
    tier: 'device',
    name: 'ScriptMiss',
  });
});

test('an aborted cloud call stops streaming and rejects with an AbortError', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const deltas: string[] = [];
  const pending = createScriptedAdapter(SCRIPT)
    .generate(request(), {
      permit,
      signal: controller.signal,
      onText: (delta) => deltas.push(delta),
    })
    .catch((thrown: unknown) => thrown);
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  await vi.advanceTimersByTimeAsync(1000);
  const failure = await pending;
  expect(deltas).toEqual(['ab']);
  expect(failure).toBeInstanceOf(ModelCallError);
  expect((failure as ModelCallError).captured).toMatchObject({ tier: 'cloud', name: 'AbortError' });
});

// The test build's Remote Config (D-30, plan 04-04): a script's policy seeds it, and a real-time
// update arrives through the same `next` the live stream calls, so the policy source's real-time path
// runs as it does in production, with no Firebase.
describe('the scripted Remote Config (test builds only)', () => {
  test('a script’s policy seeds Remote Config as set remotely; keys it leaves out read as missing', async () => {
    const policy = await createRemoteConfigPolicy(
      createScriptedRemoteConfig({ trust_tau: '0.85', local_routing_kill_switch: 'true' }),
    );
    expect(policy.snapshot()).toMatchObject({ tau: 0.85, killSwitch: true, window: 200 });
    expect(policy.sources()).toMatchObject({
      trust_tau: 'remote',
      local_routing_kill_switch: 'remote',
      trust_window: 'default',
    });
  });

  test('push delivers an update through the stream’s `next`, and activate makes it current', async () => {
    const remote = createScriptedRemoteConfig();
    const policy = await createRemoteConfigPolicy(remote);
    const heard = vi.fn();
    policy.subscribe(heard);
    remote.push({ local_routing_kill_switch: 'true', trust_tau: '0.85' });
    await vi.waitFor(() =>
      expect(policy.snapshot()).toMatchObject({ killSwitch: true, tau: 0.85 }),
    );
    expect(heard).toHaveBeenCalledTimes(1);
    remote.push({ local_routing_kill_switch: 'false' });
    await vi.waitFor(() => expect(policy.snapshot().killSwitch).toBe(false));
    expect(policy.snapshot().tau).toBe(0.85);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  test('a script’s policy is raw strings by policy key; any other shape is refused', () => {
    expect(readScript({ ...SCRIPT, policy: { trust_tau: '0.95' } }).policy).toEqual({
      trust_tau: '0.95',
    });
    expect(readScript(SCRIPT).policy).toBeUndefined();
    for (const policy of [{ trust_tau: 0.95 }, { tau: '0.95' }, 'on', null]) {
      expect(() => readScript({ ...SCRIPT, policy })).toThrow(TypeError);
    }
  });
});
