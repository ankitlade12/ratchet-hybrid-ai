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
    // Each limit on a ticket of its own: a cancelled sample's row goes, and its prompt with it.
    const queued = async () => {
      const r = sampled();
      await r.triage(r.router(), { text: TEXT });
      r.settings.deviceError = undefined;
      return { r, job: r.sampleJob(), now: r.clock.now() };
    };
    const spent = await queued();
    await expect(
      spent.r.run(spent.r.router(), {
        ...spent.job,
        attempts: SAMPLE_MAX_ATTEMPTS,
        createdAt: spent.now,
      }),
    ).resolves.toEqual({ kind: 'cancelled' });
    const old = await queued();
    await expect(
      old.r.run(old.r.router(), {
        ...old.job,
        attempts: 0,
        createdAt: old.now - SAMPLE_MAX_AGE_MS,
      }),
    ).resolves.toEqual({ kind: 'cancelled' });
    for (const { r } of [spent, old])
      expect(r.requests.filter((request) => request.tier === 'device')).toHaveLength(1);
    expect(SAMPLE_MAX_AGE_MS).toBe(30 * 60_000);
    // The last attempt the limits allow still runs.
    const last = await queued();
    await expect(
      last.r.run(last.r.router(), {
        ...last.job,
        attempts: SAMPLE_MAX_ATTEMPTS - 1,
        createdAt: last.now,
      }),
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

  // Code review WR-03: the device prompt carries up to three bank examples, other tickets' text, so
  // the snapshot keeps it only while a device_sample job may rebuild the request from it.
  test('a sample that is done or cancelled takes its device prompt out of the snapshot; one due again keeps it', async () => {
    const done = sampled();
    await done.triage(done.router(), { text: TEXT });
    done.settings.deviceError = undefined;
    await expect(done.run(done.router(), done.sampleJob())).resolves.toEqual({ kind: 'done' });
    expect((await done.tickets.loadState('T'))?.devicePrompt).toBeUndefined();

    const spent = sampled();
    await spent.triage(spent.router(), { text: TEXT });
    const job = { ...spent.sampleJob(), attempts: SAMPLE_MAX_ATTEMPTS };
    await expect(spent.run(spent.router(), job)).resolves.toEqual({ kind: 'cancelled' });
    expect((await spent.tickets.loadState('T'))?.devicePrompt).toBeUndefined();

    const local = sampled();
    await local.triage(local.router(), { text: TEXT });
    await local.clock.runUntil(local.router().makeLocalOnly('T', local.sink));
    await expect(local.run(local.router(), local.sampleJob())).resolves.toEqual({
      kind: 'cancelled',
    });
    expect((await local.tickets.loadState('T'))?.devicePrompt).toBeUndefined();

    const again = sampled();
    await again.triage(again.router(), { text: TEXT });
    await expect(again.run(again.router(), again.sampleJob())).resolves.toMatchObject({
      kind: 'retry',
    });
    expect((await again.tickets.loadState('T'))?.devicePrompt).toBeDefined();
  });

  test('a sample the queue refused keeps no device prompt in the snapshot (WR-03)', async () => {
    const r = sampled();
    r.jobs.enqueue = async () => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    await r.triage(r.router(), { text: TEXT });
    expect(r.events.some((event) => event.type === 'error.bug')).toBe(true);
    expect((await r.tickets.loadState('T'))?.devicePrompt).toBeUndefined();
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

// Code review WR-01: on a cloud answer Nano keeps practicing after the answer shows (its measured
// time to category alone is about 7 s), and the agent may decide first. A sample that completes
// after the decision teaches trust with that decision, as it would have had Nano finished first,
// and teaches it once.
describe('a decision made before Nano’s practice sample finished (WR-01)', () => {
  // A cloud-answered ticket whose practice sample is still running when this returns.
  async function answeredWhileSampling() {
    const r = durableRig({ trustGate: true, deviceMs: 5_000 });
    const a = r.router();
    const triaged = a.triage({ ticketId: 'T', text: TEXT, localOnly: false, online: true }, r.sink);
    await r.clock.runUntil(r.clock.sleep(10));
    expect(r.events.find((event) => event.type === 'answer')).toMatchObject({ source: 'in_cloud' });
    expect(r.events.some((event) => event.type === 'device.done')).toBe(false);
    return { r, a, triaged };
  }
  const trustEvents = (r: ReturnType<typeof durableRig>) =>
    r.events.filter((event) => event.type === 'trust.updated');

  test('a Confirm before the sample completes teaches trust once it does, once', async () => {
    const { r, a, triaged } = await answeredWhileSampling();
    await r.clock.runUntil(
      a.finalize(
        'T',
        { label: MEDIUM, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false },
        r.sink,
      ),
    );
    expect(trustEvents(r)).toEqual([]);
    await r.clock.runUntil(triaged);
    expect(trustEvents(r)).toMatchObject([
      { group: 'triage', agree: true, n: 1 },
      { group: 'urgency', agree: true, n: 1 },
    ]);
    expect(await r.trust.snapshot('triage', 'v1')).toMatchObject({ n: 1, agree: 1 });
  });

  test('a correction before the sample completes teaches the disagreement once it does', async () => {
    const { r, a, triaged } = await answeredWhileSampling();
    const label = { ...MEDIUM, category: 'damaged_item' as const };
    await r.clock.runUntil(
      a.finalize(
        'T',
        { label, reason: 'corrected', at: r.clock.now(), urgencyChanged: false },
        r.sink,
      ),
    );
    await r.clock.runUntil(triaged);
    expect(trustEvents(r)).toMatchObject([{ group: 'triage', agree: false, n: 1 }]);
  });

  test('a Copy within the dwell decides nothing, so the sample teaches nothing', async () => {
    const { r, a, triaged } = await answeredWhileSampling();
    await r.clock.runUntil(
      a.finalize(
        'T',
        { label: MEDIUM, reason: 'copied', at: r.clock.now(), urgencyChanged: false },
        r.sink,
      ),
    );
    await r.clock.runUntil(triaged);
    expect(trustEvents(r)).toEqual([]);
  });
});
