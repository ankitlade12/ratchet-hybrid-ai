import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import type { CapturedError, FinalizeReason, JobDisposition, JobSpec } from '../src/ports.ts';
import type { Router } from '../src/runtime/router.ts';
import { CUE_TEXT, durableRig, MEDIUM } from './durable-rig.ts';

// T-03-18 and D-23 across pages (plan 03-06): two router instances share one set of stores and
// one durable queue, as the tab and the side panel share one IndexedDB partition. Whatever the
// order of triages, connectivity flips, Nano availability, duplicate and cross-instance job
// deliveries and finalizations, a ticket created Local only never produces a check.queued event,
// a jobs row, a cloud adapter call, a CloudPermit or a ledger entry. Plan 03-13 extends this with
// Local only turned on mid-ticket and with drafts.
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
  }),
  fc.record({
    kind: fc.constant('finalize' as const),
    ticket: fc.nat(TICKETS.length - 1),
    on,
    reason: fc.constantFrom<FinalizeReason>('confirmed', 'corrected', 'copied'),
  }),
  fc.record({ kind: fc.constant('wait' as const), ms: fc.constantFrom(1, 6_000, 30_001, 300_001) }),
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
  const deliver = async (target: Router, job: JobSpec): Promise<JobDisposition> => {
    const disposition = await r.run(target, job);
    r.jobs.settle(job, disposition);
    return disposition;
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
        await r.triage(routers[step.on], {
          ticketId,
          text: step.cue ? `${CUE_TEXT} (${ticketId})` : `Refund please for my coat (${ticketId})`,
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
        const second = step.again === 'other' ? routers[step.on === 'a' ? 'b' : 'a'] : first;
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
    }
    rowsSeen.push(...r.jobs.rows());
  }
  // Every job still queued runs once more in each instance, as a reconnecting page would run it.
  r.setOnline(true);
  for (const job of r.jobs.rows()) {
    await deliver(routers.a, job);
    await deliver(routers.b, job);
  }
  return { r, isPrivate, rowsSeen };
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
