// The property layer for ROUTE-02 (plan 02-11, D-17). First the device lane on its own, over generated
// acquire, hold, settle, zombie and release schedules spread across turns. Then the router's device
// calls over generated concurrent ticket schedules in virtual time, checked against an independent
// simulation of the lane: one call per triage when Nano is available, the prompt fits and the policy
// samples the device, FIFO with no overlap, the 20 s watchdog and the zombie hold. A call that turns
// zombie refuses the foreground requests waiting behind it (WR-01), so none waits on a call whose
// settle has no bound.
import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import { labRngs } from '../src/lab/lab-root.ts';
import { ModelCallError } from '../src/ports.ts';
import { answerJson } from '../src/prompts/prompt.ts';
import { CATEGORY_KEYS, SENTIMENTS, URGENCY_KEYS } from '../src/prompts/taxonomy.ts';
import { createDeviceLane, TRIAGE_WATCHDOG_MS } from '../src/runtime/lane.ts';
import { POLICIES, POLICY_NAMES } from '../src/runtime/policies.ts';
import { policyRig } from './policy-rig.ts';

const settings = { seed: 4242, numRuns: 300 };

type Lane = ReturnType<typeof createDeviceLane>;
type LaneClass = 'foreground' | 'background';

// One acquire() of a schedule, made in `turn`. Its holder keeps the lane for `hold` turns after the
// grant (0: it lets go inside the grant callback). It then calls release() itself, or lets go when
// its call settles, as the router does. A settling holder may be marked a zombie `after` turns into
// its hold, or right after the settle in the same turn. `again` repeats the release that many turns
// after the first one.
const waiterArb = fc.record({
  cls: fc.constantFrom<LaneClass>('foreground', 'background'),
  turn: fc.nat(5),
  hold: fc.nat(3),
  settle: fc.constantFrom('release', 'resolve', 'reject'),
  zombie: fc.option(fc.record({ after: fc.nat(3), afterSettle: fc.boolean() }), { nil: null }),
  again: fc.option(fc.nat(2), { nil: null }),
});
const scheduleArb = fc.record({
  waiters: fc.array(waiterArb, { minLength: 1, maxLength: 10 }),
  // Per turn: whether the turn's due releases and settles run before its new acquires.
  releasesFirst: fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
});
type Schedule = typeof scheduleArb extends fc.Arbitrary<infer T> ? T : never;
type LaneStats = {
  priority: number;
  staleWhileHeld: number;
  zombieBlocks: number;
  refused: number;
};

const LAST_TURN = 200;
const turnEnds = () => new Promise<void>((resolve) => setImmediate(resolve));

// Drives one schedule. Each turn runs its acquires and due actions synchronously, then lets every
// microtask settle. Grants are judged when the holder's callback runs, against what is still waiting.
async function driveLane(
  lane: Lane,
  schedule: Schedule,
): Promise<{ violations: string[]; stats: LaneStats }> {
  const { waiters, releasesFirst } = schedule;
  const violations: string[] = [];
  const stats: LaneStats = { priority: 0, staleWhileHeld: 0, zombieBlocks: 0, refused: 0 };
  const waiting: number[] = [];
  // Foreground requests a zombie refused, each owed exactly one null grant.
  const refusing = new Set<number>();
  const due = new Map<number, (() => void)[]>();
  const unsettledZombies = new Set<number>();
  let holder: number | null = null;
  let granted = 0;
  let turn = 0;
  const fail = (message: string) => {
    violations.push(`turn ${turn}: ${message}`);
  };
  const spec = (id: number) => {
    const waiter = waiters[id];
    if (waiter === undefined) throw new Error(`no waiter ${id}`);
    return waiter;
  };
  // Runs the action now when its turn has come, otherwise in that turn's synchronous part.
  const at = (when: number, action: () => void) => {
    if (when <= turn) action();
    else due.set(when, [...(due.get(when) ?? []), action]);
  };
  const expectBusy = (where: string) => {
    const expected = holder !== null || waiting.length > 0;
    if (lane.busy() !== expected) fail(`busy() is ${lane.busy()} ${where}; expected ${expected}`);
  };

  function onGrant(id: number, release: (() => void) | null): void {
    const me = spec(id);
    if (release === null) {
      if (!refusing.delete(id)) fail(`${id} was refused without a zombie refusing it`);
      stats.refused += 1;
      return;
    }
    if (refusing.has(id)) fail(`${id} was granted after a zombie refused it`);
    if (holder !== null) fail(`${id} was granted while ${holder} holds the lane`);
    const index = waiting.indexOf(id);
    if (index === -1) fail(`${id} was granted twice or without asking`);
    const firstOfClass = waiting.find((other) => spec(other).cls === me.cls);
    if (firstOfClass !== id) fail(`${id} was granted before ${firstOfClass}, queued earlier`);
    if (me.cls === 'background' && waiting.some((other) => spec(other).cls === 'foreground'))
      fail(`background ${id} was granted while a foreground request waits`);
    if (
      me.cls === 'foreground' &&
      waiting.slice(0, index).some((o) => spec(o).cls === 'background')
    )
      stats.priority += 1;
    if (index !== -1) waiting.splice(index, 1);
    holder = id;
    granted += 1;
    const letGo = () => {
      if (holder === id) holder = null;
      else if (holder !== null) stats.staleWhileHeld += 1;
      release();
    };
    const settleTurn = turn + me.hold;
    if (me.settle === 'release') {
      at(settleTurn, () => {
        letGo();
        expectBusy(`after ${id} released`);
        if (me.again !== null)
          at(settleTurn + me.again, () => {
            letGo();
            expectBusy(`after ${id} released a second time`);
          });
      });
      return;
    }
    const call = Promise.withResolvers<void>();
    let settled = false;
    void call.promise.then(letGo, letGo);
    const mark = () => {
      // Every foreground request waiting now is refused at once; background ones keep waiting.
      for (const other of waiting.filter((o) => spec(o).cls === 'foreground')) {
        waiting.splice(waiting.indexOf(other), 1);
        refusing.add(other);
      }
      lane.markZombie(call.promise);
      if (!settled) unsettledZombies.add(id);
      if (!lane.zombie()) fail(`zombie() is false right after markZombie for ${id}`);
    };
    const zombie = me.zombie;
    if (zombie !== null && !zombie.afterSettle) at(turn + Math.min(zombie.after, me.hold), mark);
    at(settleTurn, () => {
      settled = true;
      unsettledZombies.delete(id);
      if (me.settle === 'resolve') call.resolve();
      else call.reject(new Error('late device failure'));
      if (zombie?.afterSettle) mark();
      if (me.again !== null)
        at(settleTurn + me.again, () => {
          letGo();
          expectBusy(`after ${id} released a second time`);
        });
    });
  }

  for (turn = 0; turn <= LAST_TURN; turn += 1) {
    const acquires = () => {
      for (const [id, waiter] of waiters.entries()) {
        if (waiter.turn !== turn) continue;
        waiting.push(id);
        void lane.acquire(waiter.cls).then((release) => onGrant(id, release));
        if (!lane.busy()) fail(`busy() is false right after acquire for ${id}`);
      }
    };
    const actions = () => {
      const list = due.get(turn) ?? [];
      due.delete(turn);
      for (const action of list) action();
    };
    if (releasesFirst[turn % releasesFirst.length]) {
      actions();
      acquires();
    } else {
      acquires();
      actions();
    }
    await turnEnds();
    expectBusy('at the end of the turn');
    if (waiting.length > 0 && holder === null) fail('the lane idles while requests wait');
    const zombieExpected = unsettledZombies.size > 0;
    if (lane.zombie() !== zombieExpected)
      fail(`zombie() is ${lane.zombie()}; expected ${zombieExpected}`);
    for (const id of unsettledZombies)
      if (holder !== id) fail(`zombie ${id} stopped holding the lane before its call settled`);
    if (zombieExpected && waiting.length > 0) stats.zombieBlocks += 1;
    if (granted + stats.refused === waiters.length && holder === null && due.size === 0) break;
  }
  const answered = granted + stats.refused;
  if (answered !== waiters.length)
    fail(`${waiters.length - answered} requests were never granted or refused`);
  if (refusing.size > 0) fail(`${refusing.size} refused requests never heard back`);
  return { violations, stats };
}

const laneSeen: LaneStats = { priority: 0, staleWhileHeld: 0, zombieBlocks: 0, refused: 0 };

test.prop([scheduleArb], settings)(
  'the lane grants one holder at a time, foreground first and FIFO per class, ignores repeat releases, holds zombies until they settle and refuses the foreground requests waiting behind one',
  async (schedule) => {
    const { violations, stats } = await driveLane(createDeviceLane(), schedule);
    expect(violations).toEqual([]);
    laneSeen.priority += stats.priority;
    laneSeen.staleWhileHeld += stats.staleWhileHeld;
    laneSeen.zombieBlocks += stats.zombieBlocks;
    laneSeen.refused += stats.refused;
  },
  60000,
);

test('the lane schedules covered foreground overtaking, stale releases under a new holder, zombie blocking and zombie refusals', () => {
  expect(laneSeen.priority).toBeGreaterThan(0);
  expect(laneSeen.staleWhileHeld).toBeGreaterThan(0);
  expect(laneSeen.zombieBlocks).toBeGreaterThan(0);
  expect(laneSeen.refused).toBeGreaterThan(0);
});

// The lane's algorithm with one fault injected, so the property above is shown to fail on each.
const FAULTS = [
  'none',
  'background-first',
  'last-in-first-out',
  'no-batching',
  'stale-release-frees',
  'zombie-never-clears',
  'busy-ignores-waiters',
  // The lane before WR-01: a zombie left the foreground requests waiting behind it queued.
  'zombie-keeps-waiters',
] as const;
type Fault = (typeof FAULTS)[number];
function faultyLane(fault: Fault): Lane {
  type Waiter = (release: (() => void) | null) => void;
  const foreground: Waiter[] = [];
  const background: Waiter[] = [];
  let held = false;
  let abandoned: Promise<unknown> | null = null;
  function grant(): void {
    if (held) return;
    const waiter =
      fault === 'background-first'
        ? (background.shift() ?? foreground.shift())
        : fault === 'last-in-first-out'
          ? (foreground.pop() ?? background.pop())
          : (foreground.shift() ?? background.shift());
    if (waiter === undefined) return;
    held = true;
    let released = false;
    waiter(() => {
      if (released && fault !== 'stale-release-frees') return;
      released = true;
      held = false;
      queueMicrotask(grant);
    });
  }
  return {
    acquire(cls) {
      return new Promise((resolve) => {
        (cls === 'foreground' ? foreground : background).push(resolve);
        if (fault === 'no-batching') grant();
        else queueMicrotask(grant);
      });
    },
    busy: () =>
      held ||
      (fault !== 'busy-ignores-waiters' && (foreground.length > 0 || background.length > 0)),
    zombie: () => abandoned !== null,
    markZombie(call) {
      abandoned = call;
      if (fault !== 'zombie-keeps-waiters') for (const waiter of foreground.splice(0)) waiter(null);
      if (fault === 'zombie-never-clears') return;
      const clear = () => {
        if (abandoned === call) abandoned = null;
      };
      void call.then(clear, clear);
    },
  };
}

const laneHolds = (fault: Fault) =>
  fc.check(
    fc.asyncProperty(scheduleArb, async (schedule) => {
      const { violations } = await driveLane(faultyLane(fault), schedule);
      return violations.length === 0;
    }),
    settings,
  );

test('the lane property passes a faithful copy of the lane algorithm', async () => {
  expect((await laneHolds('none')).failed).toBe(false);
});

test.each(FAULTS.filter((fault) => fault !== 'none'))(
  'the lane property finds a counterexample for a lane with the fault %s',
  async (fault) => {
    expect((await laneHolds(fault)).failed).toBe(true);
  },
);

// The router: generated tickets arriving at generated virtual times, all triaged concurrently.
const WATCHDOG = TRIAGE_WATCHDOG_MS;
const answerArb = fc.record({
  category: fc.oneof(fc.constant('refund_request' as const), fc.constantFrom(...CATEGORY_KEYS)),
  urgency: fc.constantFrom(...URGENCY_KEYS),
  sentiment: fc.constantFrom(...SENTIMENTS),
  order_id: fc.constantFrom('', 'ORD-42'),
  product: fc.constant(''),
  customer_name: fc.constant(''),
  amount: fc.constant(''),
});
// Constants put arrivals on watchdog and settle instants: a zombie window opens just after
// start + 20,000 ms and closes with the call's settle.
const arrivalArb = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(0, 5000, 20000, 25000, 40000, 45000) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 60000 }) },
);
const deviceLatencyArb = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(1, 15000, 19999, 20000, 20001, 25000) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 45000 }) },
);
const scheduledTicketArb = fc.record({
  at: arrivalArb,
  long: fc.constantFrom(false, false, false, false, false, false, false, true),
  localOnly: fc.constantFrom(false, false, false, false, true),
  online: fc.constantFrom(true, true, true, true, false),
  device: fc.record({
    kind: fc.constantFrom('valid', 'valid', 'invalid', 'error'),
    latency: deviceLatencyArb,
    early: fc.boolean(),
    answer: answerArb,
  }),
  cloud: fc.record({ latency: fc.constantFrom(1, 7999, 8000, 9000), valid: fc.boolean() }),
});
// A 25 s call from 0 ms makes the zombie window (20,000, 25,000]; the arrivals after it land on its
// closing instant, its opening instant, inside it and just after it.
const zombieEdgesArb = fc
  .tuple(scheduledTicketArb, fc.array(scheduledTicketArb, { minLength: 1, maxLength: 5 }))
  .map(([first, rest]) => [
    { ...first, at: 0, long: false, device: { ...first.device, latency: 25000 } },
    ...rest.map((ticket, i) => ({ ...ticket, at: [25000, 20000, 22000, 25001][i % 4] ?? 0 })),
  ]);
const concurrentRunArb = fc.record({
  policy: fc.constantFrom(...POLICY_NAMES),
  warm: fc.boolean(),
  available: fc.constantFrom(true, true, true, false),
  seed: fc.integer(),
  tickets: fc.oneof(
    { weight: 3, arbitrary: fc.array(scheduledTicketArb, { minLength: 1, maxLength: 6 }) },
    { weight: 1, arbitrary: zombieEdgesArb },
  ),
});
type ConcurrentRun = typeof concurrentRunArb extends fc.Arbitrary<infer T> ? T : never;
type ScheduledTicket = ConcurrentRun['tickets'][number];
type Planned = {
  calls: 0 | 1;
  // Refused at Gate 1: it arrived while a zombie held the lane.
  zombie: boolean;
  // Refused in the queue: a call ahead of it turned zombie while it waited (WR-01).
  released: boolean;
  start: number | null;
  window: { from: number; to: number } | null;
};

const ticketText = (ticket: ScheduledTicket, index: number) =>
  `Ticket T${index}: Refund please ORD-42${ticket.long ? ` ${'hello '.repeat(5000)}` : ''}`;

// An independent simulation of the device lane over virtual time, from the generated inputs only.
// Tickets reach the lane in arrival order (ties in index order: each arrival's own timer fires
// first). A zombie window is (start + 20,000, settle]: an arrival on its opening instant runs before
// the watchdog timer, and one on its closing instant runs before the settle timer. A ticket waits
// for the lane when a call still holds it at arrival (a settle on the arrival instant runs after the
// arrival), and a window opening at or after its arrival belongs to a call ahead of it: the watchdog
// that opens it refuses the waiting ticket, a tie with that call's own settle included.
function planDeviceCalls(run: ConcurrentRun): Planned[] {
  const config = POLICIES[run.policy].config;
  const samples = config.route !== 'cloud-only' && config.answerer === 'model';
  const fitted = config.route !== 'prefer-device';
  // The SDK baseline has no watchdog, so its slow calls run to the end and leave no zombie (T-02-36).
  const watched = config.route !== 'prefer-device';
  const planned: Planned[] = run.tickets.map(() => ({
    calls: 0,
    zombie: false,
    released: false,
    start: null,
    window: null,
  }));
  const order = run.tickets
    .map((ticket, index) => ({ ticket, index }))
    .sort((a, b) => a.ticket.at - b.ticket.at || a.index - b.index);
  const windows: { from: number; to: number }[] = [];
  let free = 0;
  for (const { ticket, index } of order) {
    const zombie = samples && windows.some((w) => w.from < ticket.at && ticket.at <= w.to);
    if (!samples || zombie || !run.available || (ticket.long && fitted)) {
      planned[index] = { calls: 0, zombie, released: false, start: null, window: null };
      continue;
    }
    if (windows.some((w) => w.from >= ticket.at)) {
      planned[index] = { calls: 0, zombie: false, released: true, start: null, window: null };
      continue;
    }
    const start = Math.max(ticket.at, free);
    free = start + ticket.device.latency;
    const window =
      watched && ticket.device.latency >= WATCHDOG ? { from: start + WATCHDOG, to: free } : null;
    if (window !== null) windows.push(window);
    planned[index] = { calls: 1, zombie: false, released: false, start, window };
  }
  return planned;
}

async function runConcurrent(run: ConcurrentRun) {
  const config = POLICIES[run.policy].config;
  const rng = labRngs(run.seed).router;
  const deviceCalls: { ticketId: string; start: number; end: number | null }[] = [];
  const byId = new Map(run.tickets.map((ticket, index) => [`T${index}`, ticket]));
  const r = policyRig(config, {
    warm: run.warm,
    availability: run.available ? 'available' : 'unavailable',
    draw: () => rng.next(),
    async generate(request, io) {
      const ticket = byId.get(request.ticketId);
      if (ticket === undefined) throw new Error(`unknown ticket ${request.ticketId}`);
      if (request.tier === 'device') {
        const call = {
          ticketId: request.ticketId,
          start: r.clock.now(),
          end: null as number | null,
        };
        deviceCalls.push(call);
        const text =
          ticket.device.kind === 'invalid' ? '{"broken' : answerJson(ticket.device.answer);
        // The rest of the stream, and its settlement, arrive at the end: after the watchdog for a
        // slow call, where none of it may emit anything.
        const cut = ticket.device.early ? text.indexOf(',') + 1 : 0;
        if (cut > 0) io.onText?.(text.slice(0, cut), 0);
        await r.clock.sleep(ticket.device.latency);
        call.end = r.clock.now();
        io.onText?.(text.slice(cut), ticket.device.latency);
        if (ticket.device.kind === 'error')
          throw new ModelCallError({
            tier: 'device',
            name: 'UnknownError',
            message: 'An unknown error occurred: kErrorUnknown',
          });
        return {
          text,
          source: 'on_device',
          latencyMs: ticket.device.latency,
          firstTextMs: 0,
          finishReason: 'STOP',
          usage: null,
        };
      }
      await r.clock.sleep(ticket.cloud.latency);
      return {
        text:
          request.task === 'urgency_check'
            ? '{"urgency":"high"}'
            : ticket.cloud.valid
              ? JSON.stringify(ticket.device.answer)
              : '{broken',
        source: 'in_cloud',
        latencyMs: ticket.cloud.latency,
        firstTextMs: 0,
        finishReason: 'STOP',
        usage: null,
      };
    },
  });
  await r.prepare();
  // Every arrival timer is armed here, before any timer the triage itself arms.
  const triaged = run.tickets.map((ticket, index) =>
    r.clock.sleep(ticket.at).then(() =>
      r.router.triage(
        {
          ticketId: `T${index}`,
          text: ticketText(ticket, index),
          localOnly: ticket.localOnly,
          online: ticket.online,
        },
        r.sink,
      ),
    ),
  );
  await r.clock.runUntil(Promise.all(triaged));
  // Queued checks call only the cloud: they must never add a device request.
  await r.drain();
  await r.clock.runUntil(r.router.laneIdle());
  return { r, deviceCalls };
}

const routerSeen = {
  routes: { local: 0, cloud: 0, deferred: 0 },
  zombieRefused: 0,
  released: 0,
  queued: 0,
  abandoned: 0,
  abandonedAtTie: 0,
  unwatchedSlow: 0,
  arrivalOnOpening: 0,
  arrivalOnClosing: 0,
};

test.prop([concurrentRunArb], { seed: 4242, numRuns: 150 })(
  'each triage makes one device call exactly when Nano is available, the prompt fits and the policy samples the device, on every route, never overlapping, with the watchdog at 20 s (none for the SDK baseline) and the zombie hold',
  async (run) => {
    const config = POLICIES[run.policy].config;
    const gated = config.route === 'device-first' && config.answerer === 'model';
    const samples = config.route !== 'cloud-only' && config.answerer === 'model';
    const watched = config.route !== 'prefer-device';
    const planned = planDeviceCalls(run);
    const { r, deviceCalls } = await runConcurrent(run);
    const windows = planned.flatMap((p) => (p.window === null ? [] : [p.window]));
    for (const [index, ticket] of run.tickets.entries()) {
      const id = `T${index}`;
      const plan = planned[index];
      if (plan === undefined) throw new Error('plan');
      const events = r.events.filter((e) => e.ticketId === id);
      const calls = deviceCalls.filter((c) => c.ticketId === id);
      const unavailable = events.filter(
        (e): e is Extract<TicketEvent, { type: 'device.unavailable' }> =>
          e.type === 'device.unavailable',
      );
      // One call at most, and exactly the planned one, started at the planned instant.
      expect(
        calls.map((c) => c.start),
        `${id} device calls`,
      ).toEqual(plan.start === null ? [] : [plan.start]);
      expect(
        events.filter((e) => e.type === 'device.started').map((e) => e.at),
        `${id} device.started at lane acquisition`,
      ).toEqual(calls.map((c) => c.start));
      // The zombie hold: an arrival inside a zombie window makes no device call, and neither does
      // a ticket that was waiting when a call ahead of it turned zombie.
      expect(unavailable.filter((e) => e.detail === 'zombie').length, `${id} zombie`).toBe(
        plan.zombie || plan.released ? 1 : 0,
      );
      expect(unavailable.filter((e) => e.detail === 'missing').length, `${id} missing`).toBe(
        samples && !plan.zombie && !run.available ? 1 : 0,
      );
      if (gated) {
        const first = events.find(
          (e): e is Extract<TicketEvent, { type: 'gate' }> => e.type === 'gate' && e.gate === 1,
        );
        expect(first?.reasons.includes('nano_unavailable'), `${id} gate 1 zombie`).toBe(
          plan.zombie,
        );
        expect(first?.reasons.includes('nano_missing'), `${id} gate 1 nano_missing`).toBe(
          !run.available,
        );
        expect(first?.reasons.includes('too_long_for_device'), `${id} gate 1 too long`).toBe(
          ticket.long,
        );
        if (plan.zombie) expect(first?.pass).toBe(false);
      }
      const call = calls[0];
      if (call !== undefined) {
        const watchdog = unavailable.filter((e) => e.detail === 'watchdog');
        const done = events.filter((e) => e.type === 'device.done');
        if (watched && ticket.device.latency >= WATCHDOG) {
          // Abandoned at exactly 20,000 ms after acquisition, a tie included; nothing after.
          expect(watchdog.map((e) => [e.at, e.reason])).toEqual([
            [call.start + WATCHDOG, 'nano_unavailable'],
          ]);
          expect(done).toEqual([]);
          expect(events.some((e) => e.type === 'gate' && e.gate === 3)).toBe(false);
          expect(
            events.some((e) => e.type === 'device.field' && e.at >= call.start + WATCHDOG),
          ).toBe(false);
          routerSeen.abandoned += 1;
          if (ticket.device.latency === WATCHDOG) routerSeen.abandonedAtTie += 1;
        } else {
          // Settled before the watchdog, or on the SDK baseline, which waits however long it takes.
          expect(watchdog).toEqual([]);
          if (ticket.device.latency >= WATCHDOG) routerSeen.unwatchedSlow += 1;
          const end = call.start + ticket.device.latency;
          if (ticket.device.kind === 'error') {
            expect(done).toEqual([]);
            expect(unavailable.filter((e) => e.detail === 'error').map((e) => e.at)).toEqual([end]);
          } else {
            expect(done.map((e) => e.at)).toEqual([end]);
          }
        }
        if (call.start > ticket.at) routerSeen.queued += 1;
        const route = events.find((e) => e.type === 'answer')?.route;
        if (route !== undefined) routerSeen.routes[route] += 1;
      }
      if (plan.zombie) routerSeen.zombieRefused += 1;
      if (plan.released) {
        routerSeen.released += 1;
        // Refused in the queue, it leaves for the cloud like any device failure, unless a
        // privacy override keeps it on the device.
        if (config.route === 'device-first' && !ticket.localOnly && ticket.online)
          expect(
            events.some((e) => e.type === 'routed' && e.route === 'cloud'),
            `${id} left for the cloud`,
          ).toBe(true);
      }
      if (windows.some((w) => w.from === ticket.at)) routerSeen.arrivalOnOpening += 1;
      if (windows.some((w) => w.to === ticket.at && w.from < w.to))
        routerSeen.arrivalOnClosing += 1;
    }
    // Device calls never overlap in virtual time, and every one of them settled.
    const sorted = [...deviceCalls].sort((a, b) => a.start - b.start);
    for (const [k, call] of sorted.entries()) {
      expect(call.end, `${call.ticketId} settled`).not.toBeNull();
      const previous = sorted[k - 1];
      if (previous !== undefined)
        expect(call.start, `${call.ticketId} after ${previous.ticketId}`).toBeGreaterThanOrEqual(
          previous.end ?? Number.POSITIVE_INFINITY,
        );
    }
  },
  60000,
);

test('the concurrent schedules covered every route, queued calls, watchdog ties, both zombie-window edges, refusals in the queue and slow calls on the SDK baseline', () => {
  expect(routerSeen.routes.local).toBeGreaterThan(0);
  expect(routerSeen.routes.cloud).toBeGreaterThan(0);
  expect(routerSeen.routes.deferred).toBeGreaterThan(0);
  expect(routerSeen.zombieRefused).toBeGreaterThan(0);
  expect(routerSeen.released).toBeGreaterThan(0);
  expect(routerSeen.queued).toBeGreaterThan(0);
  expect(routerSeen.abandoned).toBeGreaterThan(0);
  expect(routerSeen.abandonedAtTie).toBeGreaterThan(0);
  expect(routerSeen.unwatchedSlow).toBeGreaterThan(0);
  expect(routerSeen.arrivalOnOpening).toBeGreaterThan(0);
  expect(routerSeen.arrivalOnClosing).toBeGreaterThan(0);
});
