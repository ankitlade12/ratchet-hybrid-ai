// The property layer for ROUTE-05 (plans 02-07 and 02-11; D-18, Patterns 3 and B): the router-owned
// cloud deadline in virtual time. Generated deadlines, cloud latencies around and past them (the
// exact tie included), cloud adapters that honor or ignore the abort and stream early or not, and
// device outcomes that are valid, ungrounded, invalid, failing or slow, across all 8 policies.
import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import { labRngs } from '../src/lab/lab-root.ts';
import { type JobSpec, ModelCallError, type SendKind, type TriageResult } from '../src/ports.ts';
import { answerJson } from '../src/prompts/prompt.ts';
import {
  CATEGORY_KEYS,
  SENTIMENTS,
  type TriageAnswer,
  URGENCY_KEYS,
} from '../src/prompts/taxonomy.ts';
import { TRIAGE_WATCHDOG_MS } from '../src/runtime/lane.ts';
import { POLICIES, POLICY_NAMES } from '../src/runtime/policies.ts';
import { policyRig } from './policy-rig.ts';

type Latency = number | 'deadline-1' | 'deadline' | 'deadline+1' | 'instant' | 'late';
const latencyArb: fc.Arbitrary<Latency> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.constantFrom<Latency>('deadline-1', 'deadline', 'deadline+1', 'instant', 'late'),
  },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 30000 }) },
);
const latencyFor = (latency: Latency, deadline: number) =>
  latency === 'deadline-1'
    ? deadline - 1
    : latency === 'deadline'
      ? deadline
      : latency === 'deadline+1'
        ? deadline + 1
        : latency === 'instant'
          ? 1
          : latency === 'late'
            ? deadline + 7000
            : latency;

const enumsArb = fc.record({
  category: fc.oneof(fc.constant('refund_request' as const), fc.constantFrom(...CATEGORY_KEYS)),
  urgency: fc.constantFrom(...URGENCY_KEYS),
  sentiment: fc.constantFrom(...SENTIMENTS),
});
const TOKENS = { order_id: 'ORD-42', product: 'coat', customer_name: 'Maya', amount: '$20' };
const ticketArb = fc.record({
  tokens: fc.record({
    order_id: fc.boolean(),
    product: fc.boolean(),
    customer_name: fc.boolean(),
    amount: fc.boolean(),
  }),
  cue: fc.boolean(),
  device: fc.record({
    kind: fc.constantFrom('valid', 'valid', 'ungrounded', 'invalid', 'error', 'slow'),
    latency: latencyArb,
    slow: fc.constantFrom(TRIAGE_WATCHDOG_MS, 25000),
    early: fc.boolean(),
    enums: enumsArb,
  }),
  // The ticket's cloud calls in order: the triage call first, then any queued check's.
  cloud: fc.array(
    fc.record({
      latency: latencyArb,
      honorAbort: fc.boolean(),
      early: fc.boolean(),
      answer: fc.record({
        category: fc.constantFrom(...CATEGORY_KEYS),
        urgency: fc.constantFrom(...URGENCY_KEYS),
        sentiment: fc.constantFrom(...SENTIMENTS),
        order_id: fc.constantFrom('', 'ORD-7'),
        product: fc.constantFrom('', 'scarf'),
        customer_name: fc.constant(''),
        amount: fc.constant(''),
      }),
    }),
    { minLength: 1, maxLength: 3 },
  ),
});
const runArb = fc.record({
  policy: fc.constantFrom(...POLICY_NAMES),
  warm: fc.boolean(),
  available: fc.constantFrom(true, true, true, false),
  seed: fc.integer(),
  // cloud_deadline_ms's whole Remote Config range, 3,000 to 20,000 ms.
  deadline: fc.oneof(fc.constantFrom(3000, 8000, 20000), fc.integer({ min: 3000, max: 20000 })),
  tickets: fc.array(ticketArb, { minLength: 1, maxLength: 4 }),
});
type Run = typeof runArb extends fc.Arbitrary<infer T> ? T : never;
type Ticket = Run['tickets'][number];

const ticketText = (ticket: Ticket, index: number) =>
  [
    `Ticket T${index}: Refund please`,
    ...Object.entries(TOKENS).flatMap(([key, token]) =>
      ticket.tokens[key as keyof typeof TOKENS] ? [token] : [],
    ),
    ...(ticket.cue ? ['I need it before the wedding tomorrow'] : []),
  ].join(' ');
// Grounded in the ticket text by construction; the ungrounded variant invents an order ID.
function deviceAnswer(ticket: Ticket): TriageAnswer {
  const field = (key: keyof typeof TOKENS) => (ticket.tokens[key] ? TOKENS[key] : '');
  const answer: TriageAnswer = {
    ...ticket.device.enums,
    order_id: field('order_id'),
    product: field('product'),
    customer_name: field('customer_name'),
    amount: field('amount'),
  };
  return ticket.device.kind === 'ungrounded' ? { ...answer, order_id: 'ORD-99999' } : answer;
}
const deviceLatency = (ticket: Ticket, deadline: number) =>
  ticket.device.kind === 'slow'
    ? ticket.device.slow
    : Math.min(TRIAGE_WATCHDOG_MS - 1, Math.max(1, latencyFor(ticket.device.latency, deadline)));

type CloudCall = {
  ticketId: string;
  index: number;
  start: number;
  latency: number;
  honorAbort: boolean;
  phase: 'triage' | 'job';
  jobKind: JobSpec['kind'] | null;
  kind: SendKind;
  answer: TriageAnswer;
};

async function runDeadlines(run: Run) {
  const config = POLICIES[run.policy].config;
  const rng = labRngs(run.seed).router;
  const byId = new Map(run.tickets.map((ticket, index) => [`T${index}`, ticket]));
  const cloudCalls: CloudCall[] = [];
  const deviceCalls: { ticketId: string; start: number; latency: number }[] = [];
  const problems: string[] = [];
  const queued: (JobSpec & { phase: 'triage' | 'job' })[] = [];
  let phase: { kind: 'triage' } | { kind: 'job'; job: JobSpec } = { kind: 'triage' };
  const r = policyRig(config, {
    warm: run.warm,
    availability: run.available ? 'available' : 'unavailable',
    draw: () => rng.next(),
    policy: { cloudDeadlineMs: run.deadline },
    async generate(request, io) {
      const ticket = byId.get(request.ticketId);
      if (ticket === undefined) throw new Error(`unknown ticket ${request.ticketId}`);
      const start = r.clock.now();
      if (request.tier === 'device') {
        const latency = deviceLatency(ticket, run.deadline);
        deviceCalls.push({ ticketId: request.ticketId, start, latency });
        const text =
          ticket.device.kind === 'invalid' ? '{"broken' : answerJson(deviceAnswer(ticket));
        const cut = ticket.device.early ? text.indexOf(',') + 1 : 0;
        if (cut > 0) io.onText?.(text.slice(0, cut), 0);
        await r.clock.sleep(latency);
        io.onText?.(text.slice(cut), latency);
        if (ticket.device.kind === 'error')
          throw new ModelCallError({
            tier: 'device',
            name: 'UnknownError',
            message: 'An unknown error occurred: kErrorUnknown',
          });
        return {
          text,
          source: 'on_device',
          latencyMs: latency,
          firstTextMs: 0,
          finishReason: 'STOP',
          usage: null,
        };
      }
      // Before the call starts: its permit names this ticket and kind, the send log already holds
      // its entry, and its cloud.send is this ticket's latest event.
      const index = cloudCalls.filter((c) => c.ticketId === request.ticketId).length;
      const spec = ticket.cloud[index % ticket.cloud.length];
      if (spec === undefined) throw new Error('nonempty cloud specs');
      const kind: SendKind =
        request.task === 'urgency_check'
          ? 'cue'
          : phase.kind === 'job' && phase.job.kind === 'shadow'
            ? 'shadow'
            : 'triage';
      const where = `${request.ticketId} cloud call ${index}`;
      const own = r.events.filter((e) => e.ticketId === request.ticketId);
      const last = own.at(-1);
      if (io.permit?.ticketId !== request.ticketId || io.permit.kind !== kind)
        problems.push(`${where}: permit ${JSON.stringify(io.permit)}, expected ${kind}`);
      if (
        last?.type !== 'cloud.send' ||
        last.promptHash !== request.promptHash ||
        last.kind !== kind
      )
        problems.push(`${where}: the latest event before the call is ${JSON.stringify(last)}`);
      if (own.filter((e) => e.type === 'cloud.send').length !== index + 1)
        problems.push(`${where}: cloud.send count`);
      const sends = await r.tickets.sends(request.ticketId);
      const entry = sends.at(-1);
      if (
        sends.length !== index + 1 ||
        entry?.promptHash !== request.promptHash ||
        entry.kind !== kind ||
        entry.at !== start
      )
        problems.push(`${where}: send log ${JSON.stringify(sends)}`);
      const latency = latencyFor(spec.latency, run.deadline);
      cloudCalls.push({
        ticketId: request.ticketId,
        index,
        start,
        latency,
        honorAbort: spec.honorAbort,
        phase: phase.kind,
        jobKind: phase.kind === 'job' ? phase.job.kind : null,
        kind,
        answer: spec.answer,
      });
      const text =
        request.task === 'urgency_check'
          ? JSON.stringify({ urgency: spec.answer.urgency })
          : JSON.stringify(spec.answer);
      const cut = spec.early ? text.indexOf(',') + 1 : 0;
      if (cut > 0) io.onText?.(text.slice(0, cut), 0);
      // An abort-honoring adapter rejects at the deadline; the other completes late, chunk first.
      await r.clock.sleep(latency, spec.honorAbort ? io.signal : undefined);
      io.onText?.(text.slice(cut), latency);
      return {
        text,
        source: 'in_cloud',
        latencyMs: latency,
        firstTextMs: 0,
        finishReason: 'STOP',
        usage: null,
      };
    },
  });
  await r.prepare();
  const enqueue = r.jobs.enqueue.bind(r.jobs);
  r.jobs.enqueue = async (job) => {
    queued.push({ ...job, phase: phase.kind });
    await enqueue(job);
  };
  const results = new Map<string, TriageResult>();
  for (const [index, ticket] of run.tickets.entries()) {
    const ticketId = `T${index}`;
    await r.clock.runUntil(r.router.laneIdle());
    phase = { kind: 'triage' };
    results.set(
      ticketId,
      await r.triage({ ticketId, text: ticketText(ticket, index), localOnly: false, online: true }),
    );
    for (const job of r.jobs.take()) {
      phase = { kind: 'job', job };
      await r.clock.runUntil(r.router.runJob(job, r.sink));
    }
  }
  // Late completions, rejections and chunks of timed-out calls all land here.
  await r.clock.runUntil(r.clock.sleep(60000));
  await r.clock.runUntil(r.router.laneIdle());
  return { r, cloudCalls, deviceCalls, problems, queued, results };
}

type Terminal = Extract<
  TicketEvent,
  { type: 'cloud.done' | 'cloud.timeout' | 'cloud.unavailable' }
>;
const isTerminal = (e: TicketEvent): e is Terminal =>
  e.type === 'cloud.done' || e.type === 'cloud.timeout' || e.type === 'cloud.unavailable';
const seen = {
  cloudShown: 0,
  tie: 0,
  pastDeadline: 0,
  fallback: 0,
  fallbackWaited: 0,
  deferred: 0,
  abortHonored: 0,
  lateCompletionIgnored: 0,
  escalated: 0,
  jobCalls: 0,
  deferredJobAnswered: 0,
};

test.prop([runArb], { seed: 4242, numRuns: 120 })(
  'the cloud answer shows iff its stream completes strictly before the deadline; else the complete Gate-3-valid device answer shows unverified; else the ticket defers with one cloud_triage job; late results emit nothing; every call is permitted and logged first',
  async (run) => {
    const config = POLICIES[run.policy].config;
    const deadline = run.deadline;
    const samples = config.route !== 'cloud-only' && config.answerer === 'model';
    const { r, cloudCalls, deviceCalls, problems, queued, results } = await runDeadlines(run);
    expect(problems).toEqual([]);
    for (const [index, ticket] of run.tickets.entries()) {
      const id = `T${index}`;
      const result = results.get(id);
      if (result === undefined) throw new Error('result');
      const events = r.events.filter((e) => e.ticketId === id);
      const calls = cloudCalls.filter((c) => c.ticketId === id);
      const device = deviceCalls.filter((c) => c.ticketId === id);
      expect(device.length, `${id} device calls`).toBe(samples && run.available ? 1 : 0);
      // Each cloud call owns the events from its cloud.send to the next: exactly one outcome, at
      // its own virtual time, and no field after it, so a late result adds nothing.
      const sendAt = events.flatMap((e, k) => (e.type === 'cloud.send' ? [k] : []));
      expect(sendAt.length, `${id} cloud.send per call`).toBe(calls.length);
      const terminals: Terminal[] = [];
      for (const [k, call] of calls.entries()) {
        const segment = events.slice((sendAt[k] ?? 0) + 1, sendAt[k + 1] ?? events.length);
        const outcomes = segment.filter(isTerminal);
        expect(
          outcomes.map((e) => [e.type, e.kind, e.at]),
          `${id} call ${k} outcome`,
        ).toEqual([
          call.latency < deadline
            ? ['cloud.done', call.kind, call.start + call.latency]
            : ['cloud.timeout', call.kind, call.start + deadline],
        ]);
        const outcome = outcomes[0];
        if (outcome === undefined) throw new Error('outcome');
        if (outcome.type === 'cloud.timeout') expect(outcome.deadlineMs).toBe(deadline);
        terminals.push(outcome);
        const after = segment.slice(segment.indexOf(outcome) + 1);
        expect(
          after.some((e) => e.type === 'cloud.field'),
          `${id} call ${k} late field`,
        ).toBe(false);
        if (call.phase === 'job') {
          seen.jobCalls += 1;
          expect(segment.some((e) => e.type === 'cloud.field')).toBe(false);
        }
        if (call.jobKind === 'cloud_triage') {
          if (call.latency < deadline) {
            seen.deferredJobAnswered += 1;
            expect(after).toContainEqual(
              expect.objectContaining({
                type: 'answer',
                source: 'in_cloud',
                verified: true,
                answer: call.answer,
              }),
            );
          } else
            expect(after).toContainEqual(
              expect.objectContaining({
                type: 'check.failed',
                kind: 'cloud_triage',
                reason: 'cloud_timeout',
              }),
            );
        }
        if (call.latency >= deadline && call.honorAbort) seen.abortHonored += 1;
        if (call.latency > deadline && !call.honorAbort) seen.lateCompletionIgnored += 1;
      }
      const first = events.find(
        (e): e is Extract<TicketEvent, { type: 'answer' }> => e.type === 'answer',
      );
      expect(first, `${id} answer`).toMatchObject({
        source: result.source,
        verified: result.verified,
        route: result.route,
        answer: result.answer,
      });
      if (first === undefined) throw new Error('answer');
      const triageCalls = calls.filter((c) => c.phase === 'triage');
      const triageJobs = queued.filter(
        (j) => j.ticketId === id && j.kind === 'cloud_triage' && j.phase === 'triage',
      );
      const routedCloud = events.some((e) => e.type === 'routed' && e.route === 'cloud');
      expect(triageCalls.length, `${id} triage cloud calls`).toBe(routedCloud ? 1 : 0);
      const call = triageCalls[0];
      if (call === undefined) {
        expect(result.route).not.toBe('deferred');
        expect(triageJobs).toEqual([]);
        continue;
      }
      const outcome = terminals[call.index];
      if (outcome === undefined) throw new Error('triage outcome');
      expect(first.seq, `${id} answer after its cloud outcome`).toBeGreaterThan(outcome.seq);
      const firstRouted = events.find((e) => e.type === 'routed');
      if (firstRouted?.type === 'routed' && firstRouted.route === 'local') seen.escalated += 1;
      const deviceCall = device[0];
      const fallback =
        config.answerer === 'model' &&
        deviceCall !== undefined &&
        (ticket.device.kind === 'valid' ||
          (ticket.device.kind === 'ungrounded' && !config.gates.validity));
      if (call.latency < deadline) {
        seen.cloudShown += 1;
        expect(result).toMatchObject({
          source: 'in_cloud',
          verified: true,
          route: 'cloud',
          answer: call.answer,
        });
        expect(triageJobs).toEqual([]);
        continue;
      }
      if (call.latency === deadline) seen.tie += 1;
      else seen.pastDeadline += 1;
      if (fallback) {
        seen.fallback += 1;
        const deviceEnd = deviceCall.start + deviceCall.latency;
        if (deviceEnd > outcome.at) seen.fallbackWaited += 1;
        expect(result).toMatchObject({
          source: 'on_device',
          verified: false,
          answer: deviceAnswer(ticket),
        });
        expect(result.route).not.toBe('deferred');
        expect(first.at, `${id} waits for the device stream`).toBe(Math.max(outcome.at, deviceEnd));
        expect(triageJobs).toEqual([]);
        continue;
      }
      seen.deferred += 1;
      expect(result).toMatchObject({
        route: 'deferred',
        source: 'none',
        verified: false,
        answer: null,
      });
      expect(
        events.flatMap((e) => (e.type === 'routed' && e.route === 'deferred' ? [e.reasons] : [])),
      ).toEqual([['cloud_timeout']]);
      expect(triageJobs.map((j) => [j.id, j.kind, j.notBefore])).toEqual([
        [`${id}:cloud_triage`, 'cloud_triage', first.at],
      ]);
      expect(
        events.filter((e) => e.type === 'check.queued' && e.kind === 'cloud_triage'),
      ).toHaveLength(1);
    }
  },
  60000,
);

test('the deadline schedules covered the tie, both sides of it, both late-result shapes, the fallback, waiting for it, deferral and its job', () => {
  for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(0);
});
