import { describe, expect, test } from 'vitest';
import type { CapturedError, JobSpec } from '../src/ports.ts';
import {
  deviceTriageRequest,
  SAMPLE_MAX_AGE_MS,
  SAMPLE_MAX_ATTEMPTS,
} from '../src/runtime/router.ts';
import { durableRig, MEDIUM } from './durable-rig.ts';

// device_sample (plan 03-10; ROUTE-08, ROUTE-06, D-14): under the durable queue, a trust sample a
// transient Nano error interrupted is retried from the queue on the device lane, in its background
// class, never against a foreground ticket or another context holding Nano. Success records the
// sample and gates 2 and 3 so a later review teaches trust; a busy lane or lock is a retry and
// never a disagreement; a finalized ticket cancels it; it stops after 5 attempts or 30 minutes.

// Not a cue ticket: its cloud answer queues no urgency check, so the sample is the only job.
const TEXT = 'Please refund my order';
const TRANSIENT: CapturedError = { tier: 'device', name: 'UnknownError', message: 'kErrorUnknown' };
const BUG: CapturedError = { tier: 'device', name: 'QuotaExceededError', message: 'quota' };
const MISSING: CapturedError = {
  tier: 'device',
  name: 'NanoMissing',
  code: 'nano_missing',
  message: 'nano_missing',
};

// The trust gate on and an empty trust store: Nano practices, the cloud answers.
function sampled(options: Parameters<typeof durableRig>[0] = {}) {
  const r = durableRig({ trustGate: true, deviceError: TRANSIENT, ...options });
  const sampleJob = (): JobSpec => {
    const job = r.jobs.rows().find((row) => row.kind === 'device_sample');
    expect(job).toBeDefined();
    return job as JobSpec;
  };
  const since = (from: number) =>
    r.events
      .slice(from)
      .filter((event) => event.ticketId === 'T')
      .map((event) => event.type);
  return { ...r, sampleJob, since };
}

function confirm(r: ReturnType<typeof sampled>, on = r.router()) {
  return r.clock.runUntil(
    on.finalize(
      'T',
      { label: MEDIUM, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false },
      r.sink,
    ),
  );
}

describe('queueing a sample (ROUTE-08)', () => {
  test('a transient device error on a cloud-answered ticket queues device_sample on the device lane, with its prompt in the snapshot', async () => {
    const r = sampled();
    const shown = await r.triage(r.router(), { text: TEXT });
    expect(shown).toMatchObject({ source: 'in_cloud', route: 'cloud' });
    // Due at once: a device job never waits out a cloud backoff.
    expect(r.jobs.rows()).toEqual([
      {
        id: 'T:device_sample',
        ticketId: 'T',
        kind: 'device_sample',
        notBefore: r.clock.now(),
        revision: 1,
        lane: 'device',
      },
    ]);
    expect(r.events.filter((event) => event.type === 'check.queued')).toMatchObject([
      { kind: 'device_sample' },
    ]);
    const snapshot = await r.tickets.loadState('T');
    const device = r.requests.find((request) => request.tier === 'device');
    expect(snapshot?.devicePrompt).toBe(device?.prompt);
    expect(snapshot?.devicePromptHash).toBe(device?.promptHash);
    expect(snapshot?.devicePromptExamples).toBe(0);
    // The answer and its time are in the snapshot the job rehydrates from.
    expect(snapshot).toMatchObject({ source: 'in_cloud', sampleStatus: 'error' });
    expect(snapshot?.answerAt).not.toBeNull();
  });

  test.each([
    ['a bug row', BUG],
    ['nano_missing', MISSING],
  ] as const)('%s queues no sample', async (_name, deviceError) => {
    const r = sampled({ deviceError });
    await r.triage(r.router(), { text: TEXT });
    expect(r.jobs.rows()).toEqual([]);
    expect((await r.tickets.loadState('T'))?.devicePrompt).toBeUndefined();
  });

  test('a Local only ticket queues no sample (it has no other answer, and keeps no job)', async () => {
    const r = sampled();
    await r.triage(r.router(), { text: TEXT, localOnly: true });
    expect(r.jobs.rows()).toEqual([]);
  });

  test('a device call that succeeds queues nothing and keeps no device prompt', async () => {
    const r = sampled({ deviceError: undefined });
    await r.triage(r.router(), { text: TEXT });
    expect(r.jobs.rows()).toEqual([]);
    expect((await r.tickets.loadState('T'))?.devicePrompt).toBeUndefined();
  });
});

describe('running a sample', () => {
  test('another instance rebuilds the triage’s own device request, in the background, records the sample, and a later Confirm teaches trust', async () => {
    const r = sampled();
    await r.triage(r.router(), { text: TEXT });
    const job = r.sampleJob();
    const from = r.events.length;
    r.settings.deviceError = undefined;
    await expect(r.run(r.router(), job)).resolves.toEqual({ kind: 'done' });
    const [first, retried] = r.requests.filter((request) => request.tier === 'device');
    expect(retried).toEqual(first);
    expect(retried).toEqual(await deviceTriageRequest('T', first?.prompt ?? '', r.hash));
    expect(r.deviceIo).toEqual([{ background: false }, { background: true }]);
    expect(r.since(from)).toEqual(['device.started', 'device.done', 'gate', 'gate']);
    const gates = r.events.slice(from).filter((event) => event.type === 'gate');
    expect(gates).toMatchObject([
      { gate: 2, pass: true },
      { gate: 3, pass: true },
    ]);
    // The sample never answers, routes or sends: the cloud's answer stays the ticket's.
    expect(r.events.slice(from).some((event) => event.type === 'answer')).toBe(false);
    expect(r.cloudSends()).toHaveLength(1);
    expect(await r.tickets.loadState('T')).toMatchObject({
      sampleStatus: 'completed',
      deviceCategory: MEDIUM.category,
    });
    await confirm(r);
    expect(r.events.filter((event) => event.type === 'trust.updated')).toMatchObject([
      { group: 'triage', agree: true, n: 1 },
      { group: 'urgency', agree: true, n: 1 },
    ]);
  });

  test('another context holding Nano (LaneBusy) is a retry, with nothing said or sent', async () => {
    const r = sampled();
    await r.triage(r.router(), { text: TEXT });
    const job = r.sampleJob();
    const from = r.events.length;
    r.settings.deviceError = undefined;
    r.settings.deviceBusy = true;
    const disposition = await r.run(r.router(), job);
    expect(disposition).toMatchObject({ kind: 'retry' });
    expect(r.since(from)).toEqual([]);
    expect(r.requests.filter((request) => request.tier === 'device')).toHaveLength(1);
  });

  test('a busy lane is a retry: the sample never waits in front of a foreground ticket', async () => {
    const r = sampled({ deviceMs: 5_000 });
    await r.triage(r.router(), { text: TEXT });
    const job = r.sampleJob();
    r.settings.deviceError = undefined;
    const router = r.router();
    // Another ticket's device call holds the lane on the instance that would run the sample.
    const other = router.triage(
      { ticketId: 'U', text: 'Where is my parcel', localOnly: false, online: true },
      r.sink,
    );
    await r.clock.runUntil(r.clock.sleep(1));
    expect(
      r.events.filter((event) => event.ticketId === 'U' && event.type === 'device.started'),
    ).toHaveLength(1);
    await expect(r.run(router, job)).resolves.toMatchObject({ kind: 'retry' });
    await r.clock.runUntil(other);
    expect(
      r.requests.filter((request) => request.ticketId === 'T' && request.tier === 'device'),
    ).toHaveLength(1);
  });

  test('a finalized ticket cancels it, and nothing runs', async () => {
    const r = sampled();
    await r.triage(r.router(), { text: TEXT });
    const job = r.sampleJob();
    r.settings.deviceError = undefined;
    await confirm(r);
    await expect(r.run(r.router(), job)).resolves.toEqual({ kind: 'cancelled' });
    expect(r.requests.filter((request) => request.tier === 'device')).toHaveLength(1);
  });

  test(`it stops after ${SAMPLE_MAX_ATTEMPTS} attempts or 30 minutes`, async () => {
    const r = sampled();
    await r.triage(r.router(), { text: TEXT });
    const job = r.sampleJob();
    r.settings.deviceError = undefined;
    const now = r.clock.now();
    await expect(
      r.run(r.router(), { ...job, attempts: SAMPLE_MAX_ATTEMPTS, createdAt: now }),
    ).resolves.toEqual({ kind: 'cancelled' });
    await expect(
      r.run(r.router(), { ...job, attempts: 0, createdAt: now - SAMPLE_MAX_AGE_MS }),
    ).resolves.toEqual({ kind: 'cancelled' });
    expect(r.requests.filter((request) => request.tier === 'device')).toHaveLength(1);
    expect(SAMPLE_MAX_AGE_MS).toBe(30 * 60_000);
    // The last attempt the limits allow still runs.
    await expect(
      r.run(r.router(), { ...job, attempts: SAMPLE_MAX_ATTEMPTS - 1, createdAt: now }),
    ).resolves.toEqual({ kind: 'done' });
  });

  test('a transient error again is a retry that never counts as a disagreement', async () => {
    const r = sampled();
    await r.triage(r.router(), { text: TEXT });
    const job = r.sampleJob();
    const from = r.events.length;
    await expect(r.run(r.router(), job)).resolves.toMatchObject({ kind: 'retry' });
    expect(r.since(from)).toEqual(['device.started', 'device.unavailable']);
    expect(r.events.at(-1)).toMatchObject({ reason: 'nano_unavailable', detail: 'error' });
    await confirm(r);
    expect(r.events.some((event) => event.type === 'trust.updated')).toBe(false);
  });

  test('a sample that hangs is abandoned at the watchdog: the lane turns zombie and the sample is due again', async () => {
    const r = sampled({ deviceMs: 120_000 });
    await r.triage(r.router(), { text: TEXT });
    const job = r.sampleJob();
    r.settings.deviceError = undefined;
    const router = r.router();
    const from = r.events.length;
    await expect(r.run(router, job)).resolves.toMatchObject({ kind: 'retry' });
    expect(r.since(from)).toEqual(['device.started', 'device.unavailable']);
    expect(r.events.at(-1)).toMatchObject({ reason: 'nano_unavailable', detail: 'watchdog' });
    expect(router.health().deviceZombie).toBe(true);
    await r.clock.runUntil(router.laneIdle());
    expect(router.health().deviceZombie).toBe(false);
  });
});
