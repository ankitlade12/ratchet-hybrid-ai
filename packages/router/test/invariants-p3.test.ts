import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import type {
  CapturedError,
  DraftReason,
  FinalizeReason,
  JobDisposition,
  JobSpec,
} from '../src/ports.ts';
import type { Router } from '../src/runtime/router.ts';
import { CUE_TEXT, durableRig, MEDIUM } from './durable-rig.ts';

// T-03-18, T-03-40 and D-23 across pages (plans 03-06, 03-13): two router instances share one set
// of stores and one durable queue, as the tab and the side panel share one IndexedDB partition.
// Whatever the order of triages, connectivity flips, Nano availability, duplicate and
// cross-instance job deliveries, finalizations, drafts and Regenerates, and Local only turned on
// mid-ticket from either instance: a ticket created Local only never produces a check.queued event,
// a jobs row, a cloud adapter call, a CloudPermit or a ledger entry, and a ticket turned Local only
// produces none of them after it was turned on (a row queued before is cancelled when it is run).
// Code review CR-01 adds the interleavings across instances: Local only turned on, or the ticket
// triaged again, in one instance while the other instance's job for it is in its cloud call. The
// saved snapshot then never moves back a revision or turns Local only off, whoever saves last.
const TICKETS = ['T0', 'T1', 'T2', 'T3'] as const;
const on = fc.constantFrom('a' as const, 'b' as const);
const stepArb = fc.oneof(
  fc.record({
    kind: fc.constant('triage' as const),
    ticket: fc.nat(TICKETS.length - 1),
    on,
    cue: fc.boolean(),
    available: fc.boolean(),
    device: fc.constantFrom('valid' as const, 'invalid' as const, 'error' as const),
  }),
  fc.record({ kind: fc.constant('online' as const), value: fc.boolean() }),
  fc.record({
    kind: fc.constant('deliver' as const),
    pick: fc.nat(8),
    on,
    again: fc.constantFrom('none' as const, 'same' as const, 'other' as const),
    concurrent: fc.boolean(),
    // Code review CR-01: what the other instance does while this delivery's cloud call is in flight.
    during: fc.constantFrom('none' as const, 'localOnly' as const, 'retriage' as const),
  }),
  fc.record({
    kind: fc.constant('finalize' as const),
    ticket: fc.nat(TICKETS.length - 1),
    on,
    reason: fc.constantFrom<FinalizeReason>('confirmed', 'corrected', 'copied'),
  }),
  fc.record({ kind: fc.constant('wait' as const), ms: fc.constantFrom(1, 6_000, 30_001, 300_001) }),
  // Plan 03-13: Local only turned on mid-ticket, and drafts and Regenerates, from either instance.
  fc.record({ kind: fc.constant('localOnly' as const), ticket: fc.nat(TICKETS.length - 1), on }),
  fc.record({
    kind: fc.constant('draft' as const),
    ticket: fc.nat(TICKETS.length - 1),
    on,
    reason: fc.constantFrom<DraftReason>('auto', 'retry', 'regenerate'),
  }),
);
const cloudArb = fc.constantFrom('ok', '500', '429', '402', 'timeout');
const runArb = fc.record({
  localOnly: fc.tuple(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean()),
  online: fc.boolean(),
  shadow: fc.boolean(),
  trustGate: fc.boolean(),
  draw: fc.double({ min: 0, max: 0.999, noNaN: true }),
  cloud: cloudArb,
  steps: fc.array(stepArb, { minLength: 1, maxLength: 14 }),
});
type Run = typeof runArb extends fc.Arbitrary<infer T> ? T : never;

const STATUS = { '500': 500, '429': 429, '402': 402 } as const;
const settings = { seed: 4242, numRuns: 150 };

async function runSequence(run: Run) {
  const cloudError: CapturedError | undefined =
    run.cloud in STATUS
      ? {
          tier: 'cloud',
          name: 'FirebaseError',
          code: 'fetch-error',
          status: STATUS[run.cloud as keyof typeof STATUS],
          message: 'synthetic',
        }
      : undefined;
  const r = durableRig({
    online: run.online,
    shadow: run.shadow,
    trustGate: run.trustGate,
    draw: () => run.draw,
    ...(cloudError === undefined ? {} : { cloudError }),
    ...(run.cloud === 'timeout' ? { cloudMs: 9_000 } : {}),
  });
  const routers: Record<'a' | 'b', Router> = { a: r.router(), b: r.router() };
  const isPrivate = (ticketId: string) =>
    run.localOnly[(TICKETS as readonly string[]).indexOf(ticketId)] === true;
  const rowsSeen: JobSpec[] = [];
  // Each ticket's last triaged text, for a triage again while a job is in flight.
  const texts = new Map<string, string>();
  // Per ticket, the newest revision any instance saved, and whether any save was Local only.
  const saved = new Map<string, { revision: number; localOnly: boolean }>();
  const saveState = r.tickets.saveState.bind(r.tickets);
  r.tickets.saveState = async (snapshot) => {
    const seen = saved.get(snapshot.ticketId);
    saved.set(snapshot.ticketId, {
      revision: Math.max(seen?.revision ?? 0, snapshot.revision),
      localOnly: (seen?.localOnly ?? false) || snapshot.input.localOnly,
    });
    await saveState(snapshot);
  };
  // Where each ticket stood when Local only was turned on for it: everything after is checked.
  const cuts = new Map<
    string,
    { events: number; requests: number; permits: number; enqueued: number; sends: number }
  >();
  // Runs of a job whose ticket was already turned Local only, with what they emitted, and whether
  // the job's run was in flight when Local only landed (then it has run already, and a second
  // delivery to the same instance returns what that run came to).
  const lateRuns: { disposition: JobDisposition; emitted: number; straddled: boolean }[] = [];
  const straddled = new Set<string>();
  const tokenOf = (job: JobSpec) => `${job.id}@${job.revision ?? '-'}`;
  const deliver = async (target: Router, job: JobSpec): Promise<JobDisposition> => {
    const late = cuts.has(job.ticketId);
    const from = r.events.length;
    const disposition = await r.run(target, job);
    if (late) {
      const emitted = r.events.slice(from).filter((event) => event.ticketId === job.ticketId);
      lateRuns.push({
        disposition,
        emitted: emitted.length,
        straddled: straddled.has(tokenOf(job)),
      });
    }
    r.jobs.settle(job, disposition);
    return disposition;
  };
  // Local only turned on in one instance: from the moment it is saved, everything is checked.
  const cutLocalOnly = async (target: Router, ticketId: string): Promise<boolean> => {
    await target.makeLocalOnly(ticketId, r.sink);
    // A ticket with nothing saved yet (never triaged) has nothing to turn Local only.
    const on = (await r.tickets.loadState(ticketId))?.input.localOnly === true;
    if (!on || cuts.has(ticketId)) return false;
    cuts.set(ticketId, {
      events: r.events.length,
      requests: r.requests.length,
      permits: r.permits.length,
      enqueued: r.jobs.enqueued().length,
      sends: (await r.tickets.sends(ticketId)).length,
    });
    return true;
  };
  // The other instance acts once, inside the first cloud call this delivery makes for the ticket.
  const actDuring = (other: Router, job: JobSpec, action: 'localOnly' | 'retriage') => {
    r.settings.duringCloud = async (request) => {
      if (request.ticketId !== job.ticketId) return;
      r.settings.duringCloud = undefined;
      if (action === 'localOnly') {
        if (await cutLocalOnly(other, job.ticketId)) straddled.add(tokenOf(job));
        return;
      }
      await other.triage(
        {
          ticketId: job.ticketId,
          text: texts.get(job.ticketId) ?? `Refund please for my coat (${job.ticketId})`,
          localOnly: isPrivate(job.ticketId),
          online: r.settings.online,
        },
        r.sink,
      );
    };
  };
  for (const step of run.steps) {
    switch (step.kind) {
      case 'triage': {
        const ticketId = TICKETS[step.ticket] ?? 'T0';
        r.settings.availability = step.available ? 'available' : 'unavailable';
        r.settings.deviceText = step.device === 'invalid' ? '{broken' : undefined;
        r.settings.deviceError =
          step.device === 'error'
            ? { tier: 'device', name: 'OperationError', message: 'failed' }
            : undefined;
        const text = step.cue
          ? `${CUE_TEXT} (${ticketId})`
          : `Refund please for my coat (${ticketId})`;
        texts.set(ticketId, text);
        await r.triage(routers[step.on], {
          ticketId,
          text,
          localOnly: isPrivate(ticketId),
          online: r.settings.online,
        });
        break;
      }
      case 'online':
        r.setOnline(step.value);
        break;
      case 'deliver': {
        const rows = r.jobs.rows();
        const job = rows[step.pick % Math.max(1, rows.length)];
        if (job === undefined) break;
        const first = routers[step.on];
        const other = routers[step.on === 'a' ? 'b' : 'a'];
        const second = step.again === 'other' ? other : first;
        if (step.during !== 'none') actDuring(other, job, step.during);
        if (step.again === 'none') await deliver(first, job);
        else if (step.concurrent)
          await r.clock.runUntil(
            Promise.all([first.runJob(job, r.sink), second.runJob({ ...job }, r.sink)]).then(
              (results) => {
                for (const disposition of results) r.jobs.settle(job, disposition);
              },
            ),
          );
        else {
          await deliver(first, job);
          await deliver(second, { ...job });
        }
        r.settings.duringCloud = undefined;
        break;
      }
      case 'finalize': {
        const ticketId = TICKETS[step.ticket] ?? 'T0';
        await r.clock.runUntil(
          routers[step.on].finalize(
            ticketId,
            {
              label: { ...MEDIUM, urgency: 'high' },
              reason: step.reason,
              at: r.clock.now() + 6_000,
              urgencyChanged: step.reason === 'corrected',
            },
            r.sink,
          ),
        );
        break;
      }
      case 'wait':
        await r.clock.runUntil(r.clock.sleep(step.ms));
        break;
      case 'localOnly': {
        const ticketId = TICKETS[step.ticket] ?? 'T0';
        await r.clock.runUntil(cutLocalOnly(routers[step.on], ticketId));
        break;
      }
      case 'draft': {
        const ticketId = TICKETS[step.ticket] ?? 'T0';
        await r.clock.runUntil(routers[step.on].draft(ticketId, { reason: step.reason }, r.sink));
        break;
      }
    }
    rowsSeen.push(...r.jobs.rows());
  }
  // Every job still queued runs once more in each instance, as a reconnecting page would run it.
  r.setOnline(true);
  for (const job of r.jobs.rows()) {
    await deliver(routers.a, job);
    await deliver(routers.b, job);
  }
  return { r, routers, isPrivate, rowsSeen, cuts, lateRuns, saved };
}

test.prop([runArb], settings)(
  'a ticket created Local only never queues, sends or is permitted anything, from either instance',
  async (run) => {
    const { r, isPrivate, rowsSeen } = await runSequence(run);
    const privateIds = TICKETS.filter(isPrivate);
    expect(
      r.events.filter((event) => event.type === 'check.queued' && isPrivate(event.ticketId)),
    ).toEqual([]);
    expect(rowsSeen.filter((job) => isPrivate(job.ticketId))).toEqual([]);
    expect(
      r.requests.filter((request) => request.tier === 'cloud' && isPrivate(request.ticketId)),
    ).toEqual([]);
    expect(r.permits.filter((permit) => isPrivate(permit.ticketId))).toEqual([]);
    for (const ticketId of privateIds) expect(await r.tickets.sends(ticketId)).toEqual([]);
  },
  60_000,
);

type Sequence = Awaited<ReturnType<typeof runSequence>>;

// A ticket turned Local only produces nothing more after it was turned on, from either instance.
async function expectNothingAfterLocalOnly({ r, routers, cuts, lateRuns }: Sequence) {
  // Then each instance asks for a Regenerate and a Retry of each such ticket, with the state it
  // holds and again after a hint dropped it (code review CR-01): none of them reaches the cloud.
  for (const ticketId of cuts.keys()) {
    for (const target of [routers.a, routers.b]) {
      for (const reason of ['regenerate', 'retry'] as const) {
        await r.clock.runUntil(target.draft(ticketId, { reason }, r.sink));
        target.evict(ticketId);
        await r.clock.runUntil(target.draft(ticketId, { reason }, r.sink));
      }
    }
  }
  for (const [ticketId, cut] of cuts) {
    const mine = <T extends { ticketId: string }>(items: readonly T[]) =>
      items.filter((item) => item.ticketId === ticketId);
    expect(
      mine(r.events.slice(cut.events)).filter((event) => event.type === 'check.queued'),
    ).toEqual([]);
    expect(mine(r.jobs.enqueued().slice(cut.enqueued))).toEqual([]);
    expect(
      mine(r.requests.slice(cut.requests)).filter((request) => request.tier === 'cloud'),
    ).toEqual([]);
    expect(mine(r.permits.slice(cut.permits))).toEqual([]);
    expect(await r.tickets.sends(ticketId)).toHaveLength(cut.sends);
  }
  // A job queued before is never run: each delivery of it is cancelled, and says nothing. One whose
  // run was in flight when Local only landed has run already; delivered again it says nothing either.
  for (const late of lateRuns) {
    expect(late.emitted).toBe(0);
    if (!late.straddled) expect(late.disposition).toEqual({ kind: 'cancelled' });
  }
}

// Code review CR-01: whichever instance saves last, a ticket's saved snapshot is its newest
// revision, and Local only once saved stays on.
async function expectNewestSnapshots({ r, saved }: Sequence) {
  for (const [ticketId, newest] of saved) {
    const stored = await r.tickets.loadState(ticketId);
    expect(stored?.revision).toBe(newest.revision);
    if (newest.localOnly) expect(stored?.input.localOnly).toBe(true);
  }
}

test.prop([runArb], settings)(
  'a ticket turned Local only mid-ticket queues, sends and is permitted nothing more, from either instance',
  async (run) => expectNothingAfterLocalOnly(await runSequence(run)),
  60_000,
);

test.prop([runArb], settings)(
  'a ticket’s saved snapshot never moves back a revision or turns Local only off, whichever instance saves last',
  async (run) => expectNewestSnapshots(await runSequence(run)),
  60_000,
);

// The generated sequences above rarely have a job in its cloud call when the other instance acts,
// so these runs start with one (code review CR-01): a ticket triaged with its urgency check queued,
// then that check delivered to one instance while the other turns Local only on or triages the
// ticket again, then any steps.
const inFlightArb = fc
  .record({
    run: runArb,
    ticket: fc.nat(TICKETS.length - 1),
    triageOn: on,
    deliverOn: on,
    during: fc.constantFrom('localOnly' as const, 'retriage' as const),
  })
  .map(
    ({ run, ticket, triageOn, deliverOn, during }): Run => ({
      ...run,
      online: true,
      steps: [
        { kind: 'triage', ticket, on: triageOn, cue: true, available: true, device: 'valid' },
        { kind: 'deliver', pick: 0, on: deliverOn, again: 'none', concurrent: false, during },
        ...run.steps,
      ],
    }),
  );

test.prop([inFlightArb], settings)(
  'a job in its cloud call while the other instance turns Local only on or triages again: nothing more is sent, and the newest snapshot stays',
  async (run) => {
    const result = await runSequence(run);
    await expectNothingAfterLocalOnly(result);
    await expectNewestSnapshots(result);
  },
  60_000,
);

// Without this the property could pass because nothing ever ran: the same sequence for a ticket
// that is not Local only queues its check, and the check sends.
test('the property is not vacuous: a ticket that is not Local only queues and sends its check', async () => {
  const { r } = await runSequence({
    localOnly: [false, false, false, false],
    online: true,
    shadow: false,
    trustGate: false,
    draw: 0.99,
    cloud: 'ok',
    steps: [{ kind: 'triage', ticket: 0, on: 'a', cue: true, available: true, device: 'valid' }],
  });
  expect(r.events.some((event) => event.type === 'check.queued' && event.ticketId === 'T0')).toBe(
    true,
  );
  expect(r.requests.some((request) => request.tier === 'cloud' && request.ticketId === 'T0')).toBe(
    true,
  );
  expect(r.permits.some((permit) => permit.ticketId === 'T0')).toBe(true);
  expect(await r.tickets.sends('T0')).toHaveLength(1);
});

// The mid-ticket property is not vacuous either: without Local only the same Regenerate sends the
// text to the cloud, and the queued check runs; with it, neither happens.
test('the mid-ticket property is not vacuous: Local only stops a Regenerate and a queued check that would send', async () => {
  const base = {
    localOnly: [false, false, false, false] as [boolean, boolean, boolean, boolean],
    online: true,
    shadow: true,
    trustGate: false,
    draw: 0,
    cloud: 'ok' as const,
  };
  const triage = {
    kind: 'triage' as const,
    ticket: 0,
    on: 'a' as const,
    cue: true,
    available: true,
    device: 'valid' as const,
  };
  const regenerate = {
    kind: 'draft' as const,
    ticket: 0,
    on: 'b' as const,
    reason: 'regenerate' as const,
  };
  const open = await runSequence({ ...base, steps: [triage, regenerate] });
  expect(
    open.r.requests.some((request) => request.tier === 'cloud' && request.task === 'draft'),
  ).toBe(true);
  expect(
    open.r.requests.some((request) => request.tier === 'cloud' && request.task !== 'draft'),
  ).toBe(true);
  const closed = await runSequence({
    ...base,
    steps: [triage, { kind: 'localOnly', ticket: 0, on: 'b' }, regenerate],
  });
  expect(closed.r.requests.filter((request) => request.tier === 'cloud')).toEqual([]);
  expect(closed.r.permits).toEqual([]);
  expect(closed.lateRuns.length).toBeGreaterThan(0);
  expect(
    closed.r.events.filter(
      (event) => event.type === 'draft.unavailable' && event.reason === 'local_only',
    ),
  ).toHaveLength(1);
});
