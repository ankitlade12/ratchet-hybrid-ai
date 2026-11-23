import { describe, expect, test } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import type { JobSpec } from '../src/ports.ts';
import { CLOUD_SHORT_BACKOFF_MS } from '../src/runtime/router.ts';
import { checkRig } from './check-rig.ts';
import { CUE_TEXT, durableRig, MEDIUM } from './durable-rig.ts';

// D-14 and D-15 under the durable queue (plan 03-06): connectivity is read when work runs, a check
// that cannot run yet waits in the queue instead of being skipped, and any router instance on the
// same stores runs a job from the snapshot its revision saved.

// An instance numbers its own emits and the ticket store assigns the persisted seq, so streams from
// two instances compare by body and time only.
function bodies(events: readonly TicketEvent[]) {
  return events.map(({ seq: _seq, ...rest }) => rest);
}

function only(jobs: JobSpec[]): JobSpec {
  expect(jobs).toHaveLength(1);
  return jobs[0] as JobSpec;
}

const SERVER_ERROR = {
  tier: 'cloud',
  name: 'FirebaseError',
  code: 'fetch-error',
  status: 500,
  message: 'unavailable',
} as const;

describe('an urgency check queued offline (D-15, WORK-08)', () => {
  test('offline, a cue ticket answered medium on the device queues its urgency check instead of skipping it', async () => {
    const r = durableRig({ online: false });
    const shown = await r.triage(r.router());
    expect(shown.urgencyState).toBe('high_unverified');
    expect(r.events.find((event) => event.type === 'answer')).toMatchObject({
      route: 'local',
      source: 'on_device',
      urgencyState: 'high_unverified',
    });
    expect(r.types()).toContain('check.queued');
    expect(r.types()).not.toContain('check.skipped');
    expect(r.events.filter((event) => event.type === 'check.queued')).toMatchObject([
      { kind: 'cue' },
    ]);
    expect(r.jobs.rows()).toMatchObject([
      { id: 'T:cue', ticketId: 'T', kind: 'cue', revision: 1, lane: 'cloud' },
    ]);
    expect((await r.tickets.loadState('T'))?.cueDeferred).toBe(true);
    expect(r.cloudSends()).toEqual([]);
    expect(await r.tickets.sends('T')).toEqual([]);
  });

  test('a run while still offline is blocked and emits nothing', async () => {
    const r = durableRig({ online: false });
    const a = r.router();
    await r.triage(a);
    const job = only(r.jobs.take());
    const before = r.events.length;
    expect(await r.run(a, job)).toEqual({ kind: 'blocked', reason: 'offline' });
    expect(await r.run(r.router(), job)).toEqual({ kind: 'blocked', reason: 'offline' });
    expect(r.events).toHaveLength(before);
    expect(r.cloudSends()).toEqual([]);
  });

  test('on reconnect the check starts as High? (check pending), then raises the urgency when the cloud says high', async () => {
    const r = durableRig({ online: false });
    const a = r.router();
    await r.triage(a);
    const job = only(r.jobs.take());
    r.setOnline(true);
    const from = r.events.length;
    expect(await r.run(a, job)).toEqual({ kind: 'done' });
    const run = r.events.slice(from);
    expect(run.map((event) => event.type)).toEqual([
      'urgency.state',
      'cloud.send',
      'cloud.done',
      'check.done',
      'urgency.state',
    ]);
    expect(run[0]).toMatchObject({ state: 'high_check_pending' });
    expect(run.find((event) => event.type === 'check.done')).toMatchObject({
      kind: 'cue',
      result: 'changed',
      urgency: 'high',
    });
    expect(run.at(-1)).toMatchObject({ state: 'raised_after_check' });
    expect(r.cloudSends().map((request) => request.task)).toEqual(['urgency_check']);
    expect((await r.tickets.loadState('T'))?.urgencyState).toBe('raised_after_check');
  });

  test('a cloud that says not high keeps the answered urgency', async () => {
    const r = durableRig({ online: false, cloudUrgency: 'medium' });
    const a = r.router();
    await r.triage(a);
    const job = only(r.jobs.take());
    r.setOnline(true);
    expect(await r.run(a, job)).toEqual({ kind: 'done' });
    expect(r.events.find((event) => event.type === 'check.done')).toMatchObject({
      result: 'same',
      urgency: 'medium',
    });
    expect(r.events.at(-1)).toMatchObject({ type: 'urgency.state', state: 'kept_after_check' });
  });

  test('another router instance runs the job from the saved snapshot, with the same events', async () => {
    const control = durableRig({ online: false });
    const own = control.router();
    await control.triage(own);
    const ownJob = only(control.jobs.take());
    control.setOnline(true);
    const ownFrom = control.events.length;
    expect(await control.run(own, ownJob)).toEqual({ kind: 'done' });

    const r = durableRig({ online: false });
    await r.triage(r.router());
    const job = only(r.jobs.take());
    r.setOnline(true);
    // Router B never triaged the ticket: another page, or this one after a reload.
    const b = r.router();
    const from = r.events.length;
    expect(await r.run(b, job)).toEqual({ kind: 'done' });
    expect(bodies(r.events.slice(from))).toEqual(bodies(control.events.slice(ownFrom)));
    expect(r.cloudSends()).toHaveLength(1);
  });

  test('a job for an earlier revision is cancelled in every instance and sends nothing', async () => {
    const r = durableRig({ online: false });
    const a = r.router();
    await r.triage(a);
    const stale = only(r.jobs.rows());
    await r.triage(a, { text: `${CUE_TEXT}, please` });
    // The new revision's job took over the ticket's slot.
    expect(r.jobs.rows()).toMatchObject([{ id: 'T:cue', revision: 2 }]);
    r.setOnline(true);
    const from = r.events.length;
    expect(await r.run(r.router(), stale)).toEqual({ kind: 'cancelled' });
    expect(await r.run(a, stale)).toEqual({ kind: 'cancelled' });
    expect(r.events.slice(from)).toEqual([]);
    expect(r.cloudSends()).toEqual([]);
  });

  test('one job delivered twice at once sends and counts once', async () => {
    const r = durableRig({ online: false });
    const a = r.router();
    await r.triage(a);
    const job = only(r.jobs.take());
    r.setOnline(true);
    const both = await r.clock.runUntil(
      Promise.all([a.runJob(job, r.sink), a.runJob({ ...job }, r.sink)]),
    );
    expect(both).toEqual([{ kind: 'done' }, { kind: 'done' }]);
    expect(await r.run(a, job)).toEqual({ kind: 'done' });
    expect(r.cloudSends()).toHaveLength(1);
    expect(r.events.filter((event) => event.type === 'check.done')).toHaveLength(1);
  });

  test('on Phase 2’s queue an offline cue is still skipped, as cue.test.ts pins', async () => {
    const r = checkRig();
    const shown = await r.triage({ text: 'Wedding tomorrow', online: false });
    expect(shown.urgencyState).toBe('high_unverified');
    expect(r.events.filter((event) => event.type === 'check.skipped')).toMatchObject([
      { kind: 'cue', reason: 'offline' },
    ]);
    expect(r.events.some((event) => event.type === 'check.queued')).toBe(false);
    expect(r.jobs.take()).toEqual([]);
  });
});

describe('cloud backoffs under the durable queue', () => {
  test('a cue check queued during a cloud backoff is queued, never first skipped, and runs once the window closes (IN-03)', async () => {
    const r = durableRig({ cloudError: SERVER_ERROR });
    const a = r.router();
    await r.triage(a);
    const first = only(r.jobs.take());
    // T's check fails at 1 ms, which opens a 30 s window: the job is due again when it closes.
    expect(await r.run(a, first)).toEqual({
      kind: 'retry',
      notBefore: 1 + CLOUD_SHORT_BACKOFF_MS,
    });
    expect(r.events.filter((event) => event.type === 'check.failed')).toMatchObject([
      { kind: 'cue', reason: 'cloud_unavailable' },
    ]);

    const shown = await r.triage(a, { ticketId: 'U' });
    expect(shown.urgencyState).toBe('high_unverified');
    expect(r.types('U')).toContain('check.queued');
    expect(r.types('U')).not.toContain('check.skipped');
    const later = only(r.jobs.take());
    expect(later).toMatchObject({ ticketId: 'U', kind: 'cue', revision: 1, lane: 'cloud' });

    // While the window is open the job returns at once, due when it closes: no event, no sleep.
    const at = r.clock.now();
    const from = r.events.length;
    expect(await r.run(a, later)).toEqual({
      kind: 'retry',
      notBefore: 1 + CLOUD_SHORT_BACKOFF_MS,
    });
    expect(r.clock.now()).toBe(at);
    expect(r.events).toHaveLength(from);

    // Once it has closed, and the cloud answers again, the check runs: pending, then raised.
    r.settings.cloudError = undefined;
    await r.clock.runUntil(r.clock.sleep(1 + CLOUD_SHORT_BACKOFF_MS - r.clock.now()));
    expect(await r.run(a, later)).toEqual({ kind: 'done' });
    expect(r.types('U').filter((type) => type.startsWith('check.'))).toEqual([
      'check.queued',
      'check.done',
    ]);
    expect(r.events.filter((event) => event.ticketId === 'U').at(-1)).toMatchObject({
      type: 'urgency.state',
      state: 'raised_after_check',
    });
  });

  test('offline during a cloud backoff a job waits for connection, not for the backoff', async () => {
    const r = durableRig({ cloudError: SERVER_ERROR });
    const a = r.router();
    await r.triage(a);
    await r.run(a, only(r.jobs.take()));
    await r.triage(a, { ticketId: 'U' });
    r.setOnline(false);
    const from = r.events.length;
    expect(await r.run(a, only(r.jobs.take()))).toEqual({ kind: 'blocked', reason: 'offline' });
    expect(r.events).toHaveLength(from);
  });

  test('health() reports the backoff the router holds and whether the cloud can come back', async () => {
    const r = durableRig({ cloudError: SERVER_ERROR });
    const a = r.router();
    expect(a.health()).toEqual({
      blockedUntil: 0,
      retry: true,
      shedShadowUntil: 0,
      deviceZombie: false,
    });
    await r.triage(a);
    await r.run(a, only(r.jobs.take()));
    expect(a.health()).toEqual({
      blockedUntil: 1 + CLOUD_SHORT_BACKOFF_MS,
      retry: true,
      shedShadowUntil: 0,
      deviceZombie: false,
    });
  });
});

// No urgency cue, so a ticket queues no urgency check.
const PLAIN = 'Refund please for my coat';

describe('double-checks offline (D-43, research A8)', () => {
  test('offline, an unverified device answer that is not Local only queues a double-check for reconnect', async () => {
    // The trust gate holds an empty bank and no outcomes, so Nano's answer stays unverified.
    const r = durableRig({ online: false, shadow: true, trustGate: true });
    const shown = await r.triage(r.router(), { text: PLAIN });
    expect(shown).toMatchObject({ route: 'local', source: 'on_device', verified: false });
    expect(r.events.filter((event) => event.type === 'check.queued')).toMatchObject([
      { kind: 'shadow' },
    ]);
    expect(r.jobs.rows()).toMatchObject([{ id: 'T:shadow', kind: 'shadow', revision: 1 }]);
    expect(r.cloudSends()).toEqual([]);
  });

  test.each([
    [0.1, true],
    [0.5, false],
  ])(
    'offline, a verified device answer drawn at %s is double-checked: %s',
    async (draw, checked) => {
      const r = durableRig({ online: false, shadow: true, draw: () => draw });
      const shown = await r.triage(r.router(), { text: PLAIN });
      expect(shown).toMatchObject({ route: 'local', source: 'on_device', verified: true });
      expect(r.jobs.rows().map((job) => job.kind)).toEqual(checked ? ['shadow'] : []);
    },
  );

  test('on reconnect the double-check runs and reports a difference without changing the answer', async () => {
    const r = durableRig({
      online: false,
      shadow: true,
      trustGate: true,
      cloudAnswer: { ...MEDIUM, category: 'shipping_delay' },
    });
    const a = r.router();
    await r.triage(a, { text: PLAIN });
    const job = only(r.jobs.take());
    r.setOnline(true);
    const from = r.events.length;
    expect(await r.run(a, job)).toEqual({ kind: 'done' });
    const run = r.events.slice(from);
    expect(run.map((event) => event.type)).toEqual(['cloud.send', 'cloud.done', 'check.done']);
    expect(run.at(-1)).toMatchObject({ kind: 'shadow', result: 'changed' });
    expect(run.some((event) => event.type === 'answer' || event.type === 'urgency.state')).toBe(
      false,
    );
  });
});

describe('deferred cloud triage offline (D-15)', () => {
  test('offline with Nano unavailable, a ticket routes deferred (offline), queues cloud triage, and the cloud answers it on reconnect', async () => {
    const r = durableRig({ online: false, availability: 'unavailable' });
    const a = r.router();
    const shown = await r.triage(a, { text: PLAIN });
    expect(shown).toMatchObject({ route: 'deferred', source: 'none', answer: null });
    expect(r.events.filter((event) => event.type === 'routed').at(-1)).toMatchObject({
      route: 'deferred',
      reasons: ['offline'],
    });
    expect(r.events.filter((event) => event.type === 'check.queued')).toMatchObject([
      { kind: 'cloud_triage' },
    ]);
    const job = only(r.jobs.take());
    expect(job).toMatchObject({ kind: 'cloud_triage', lane: 'cloud', revision: 1 });
    expect(await r.run(a, job)).toEqual({ kind: 'blocked', reason: 'offline' });

    r.setOnline(true);
    expect(await r.run(r.router(), job)).toEqual({ kind: 'done' });
    expect(r.events.filter((event) => event.type === 'answer').at(-1)).toMatchObject({
      source: 'in_cloud',
      verified: true,
      route: 'cloud',
      answer: MEDIUM,
    });
    expect((await r.tickets.loadState('T'))?.source).toBe('in_cloud');
  });

  test('offline with Nano failing, a ticket that is not Local only is deferred too', async () => {
    const r = durableRig({
      online: false,
      deviceError: { tier: 'device', name: 'OperationError', message: 'failed' },
    });
    const shown = await r.triage(r.router(), { text: PLAIN });
    expect(shown.route).toBe('deferred');
    expect(r.jobs.rows().map((job) => job.kind)).toEqual(['cloud_triage']);
  });
});

describe('Local only under the durable queue (D-23)', () => {
  test('offline, a Local only cue ticket skips its check with local_only, shows High, unverified, and queues nothing', async () => {
    const r = durableRig({ online: false });
    const shown = await r.triage(r.router(), { localOnly: true });
    expect(shown.urgencyState).toBe('high_unverified');
    expect(r.events.filter((event) => event.type === 'check.skipped')).toMatchObject([
      { kind: 'cue', reason: 'local_only' },
    ]);
    expect(r.types()).not.toContain('check.queued');
    expect(r.jobs.rows()).toEqual([]);
  });

  test('offline with Nano unavailable, a Local only ticket keeps the local_only route with no answer and queues nothing', async () => {
    const r = durableRig({ online: false, availability: 'unavailable' });
    const shown = await r.triage(r.router(), { text: PLAIN, localOnly: true });
    expect(shown).toMatchObject({ route: 'local', source: 'none', answer: null });
    const routed = r.events.filter((event) => event.type === 'routed');
    expect(routed).toHaveLength(1);
    expect(routed[0]).toMatchObject({ route: 'local', reasons: ['local_only', 'offline'] });
    expect(r.types()).not.toContain('check.queued');
    expect(r.jobs.rows()).toEqual([]);
  });

  test('an unverified offline Local only answer queues no double-check', async () => {
    const r = durableRig({ online: false, shadow: true, trustGate: true });
    await r.triage(r.router(), { text: PLAIN, localOnly: true });
    expect(r.jobs.rows()).toEqual([]);
    expect(r.types()).not.toContain('check.queued');
  });
});

describe('failed checks under the durable queue', () => {
  test('a cloud the router can’t reach again in its lifetime (402) ends the check instead of retrying it', async () => {
    const r = durableRig({
      cloudError: { ...SERVER_ERROR, status: 402, message: 'cap' },
    });
    const a = r.router();
    await r.triage(a);
    expect(await r.run(a, only(r.jobs.take()))).toEqual({ kind: 'done' });
    expect(r.events.filter((event) => event.type === 'check.failed')).toMatchObject([
      { kind: 'cue', reason: 'cloud_unavailable' },
    ]);
    expect(r.events.at(-1)).toMatchObject({ type: 'urgency.state', state: 'high_unverified' });
    expect(a.health()).toMatchObject({ retry: false, blockedUntil: Number.POSITIVE_INFINITY });
  });

  test('a timed-out check is due again at once, for the queue to back off', async () => {
    const r = durableRig({ cloudMs: 9000 });
    const a = r.router();
    await r.triage(a);
    expect(await r.run(a, only(r.jobs.take()))).toEqual({ kind: 'retry', notBefore: 8000 });
    expect(r.events.filter((event) => event.type === 'check.failed')).toMatchObject([
      { kind: 'cue', reason: 'cloud_timeout' },
    ]);
  });
});
