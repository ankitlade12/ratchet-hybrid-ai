import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from '../src/lab/memory-stores.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import {
  type Availability,
  type CapturedError,
  type CloudPermit,
  type EffectivePolicy,
  type JobDisposition,
  type JobQueue,
  type JobSpec,
  LANE_BUSY,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type RouterConfig,
  type TriageInput,
} from '../src/ports.ts';
import type { TriageAnswer, Urgency } from '../src/prompts/taxonomy.ts';
import { createRouter, type Router } from '../src/runtime/router.ts';

// Plan 03-06's rig: router instances that share one set of memory stores and one durable queue, as
// a tab and the side panel share one IndexedDB partition (D-14, D-18). The queue keeps one row per
// job ID, as the IndexedDB queue does, and a newer revision's job replaces an older one's. Each call
// to `router()` is a new instance (another page, or this page after a reload).
export const MEDIUM: TriageAnswer = {
  category: 'refund_request',
  urgency: 'medium',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
// "wedding" fires the urgency cue (core/cue.ts), so a medium answer needs a check.
export const CUE_TEXT = 'Refund before my wedding tomorrow';

export type DurableQueue = JobQueue & {
  readonly durable: true;
  // Hands over every queued job, oldest first, and empties the queue.
  take(): JobSpec[];
  rows(): JobSpec[];
  // A run's disposition committed as the IndexedDB queue does: a finished or cancelled job's row
  // goes, unless a newer revision has taken the slot since.
  settle(job: JobSpec, disposition: JobDisposition): void;
  // Every job any instance asked to queue, in order (plan 03-13's Local only property).
  enqueued(): JobSpec[];
};

export function createDurableMemoryQueue(): DurableQueue {
  const rows = new Map<string, JobSpec>();
  const log: JobSpec[] = [];
  return {
    durable: true,
    async enqueue(job) {
      log.push({ ...job });
      const existing = rows.get(job.id);
      // A newer revision's job takes over the slot; the same revision queues nothing twice.
      if (existing === undefined || (existing.revision ?? 0) < (job.revision ?? 0))
        rows.set(job.id, { ...job });
    },
    take() {
      const all = [...rows.values()];
      rows.clear();
      return all;
    },
    rows: () => [...rows.values()].map((job) => ({ ...job })),
    enqueued: () => log.map((job) => ({ ...job })),
    settle(job, disposition) {
      const row = rows.get(job.id);
      if (disposition.kind !== 'done' && disposition.kind !== 'cancelled') return;
      if (row !== undefined && row.revision === job.revision) rows.delete(job.id);
    },
  };
}

export type DurableOptions = {
  // Connectivity as the router reads it when work runs; also each triage's input.online unless
  // the call says otherwise.
  online?: boolean;
  availability?: Availability;
  device?: TriageAnswer;
  deviceText?: string;
  cloudAnswer?: TriageAnswer;
  cloudUrgency?: Urgency;
  cloudError?: CapturedError;
  cloudMs?: number;
  deviceError?: CapturedError;
  draw?: () => number;
  shadow?: boolean;
  // The trust gate on: with an empty trust store every online ticket goes to the cloud.
  trustGate?: boolean;
  // Plan 03-10: how long a device call takes, and whether another context holds ratchet:nano, in
  // which case a background device call (io.background) is refused with LaneBusy, before any
  // model call, as the live adapter refuses it.
  deviceMs?: number;
  deviceBusy?: boolean;
  // Code review CR-01: runs inside a cloud call, after its write-ahead entry and before it answers,
  // so another instance can act while the call is in flight.
  duringCloud?: (request: ModelRequest) => Promise<void>;
};

export function durableRig(options: DurableOptions = {}) {
  const clock = createVirtualClock();
  const tickets = createMemoryTicketStore();
  const examples = createMemoryExampleStore();
  const trust = createMemoryTrustStore({ window: 200 });
  const jobs = createDurableMemoryQueue();
  const events: TicketEvent[] = [];
  const requests: ModelRequest[] = [];
  // Every permit any adapter call carried, whatever its tier.
  const permits: CloudPermit[] = [];
  // Whether each device call that reached the model asked for the background lock (plan 03-10).
  const deviceIo: { background: boolean }[] = [];
  const settings = { ...options, online: options.online ?? true };
  const policy: EffectivePolicy = {
    tau: 0.9,
    window: 200,
    shadowRate: 0.2,
    bankMinSize: 20,
    cloudDeadlineMs: 8000,
    draftHeavyEditRatio: 0.3,
    cloudModelId: 'test-cloud',
    thinkingLevel: 'LOW',
    promptVersion: 'v1',
    killSwitch: false,
  };
  const hash = async (text: string) => createHash('sha256').update(text).digest('hex');
  const adapter: ModelAdapter = {
    kind: 'recorded',
    availability: async () => settings.availability ?? 'available',
    async generate(request, io) {
      if (request.tier === 'device' && io.background === true && settings.deviceBusy === true)
        throw new ModelCallError({
          tier: 'device',
          name: LANE_BUSY,
          message: 'Another context holds the on-device model',
        });
      requests.push(request);
      if (io.permit !== undefined) permits.push(io.permit);
      if (request.tier === 'device') deviceIo.push({ background: io.background === true });
      if (request.tier === 'device' && settings.deviceError !== undefined)
        throw new ModelCallError(settings.deviceError);
      // A device call stops when the router aborts it (code review WR-02), as the live adapter's
      // wait for ratchet:nano does.
      if (request.tier === 'device' && settings.deviceMs !== undefined)
        await clock.sleep(settings.deviceMs, io.signal);
      if (request.tier === 'cloud') {
        // Every cloud call carries its own ticket's permit, after the write-ahead ledger entry.
        expect(io.permit?.ticketId).toBe(request.ticketId);
        expect((await tickets.sends(request.ticketId)).at(-1)?.promptHash).toBe(request.promptHash);
        await settings.duringCloud?.(request);
        await clock.sleep(settings.cloudMs ?? 1, io.signal);
        if (settings.cloudError !== undefined) throw new ModelCallError(settings.cloudError);
      }
      const text =
        request.tier === 'device'
          ? (settings.deviceText ?? JSON.stringify(settings.device ?? MEDIUM))
          : request.task === 'urgency_check'
            ? JSON.stringify({ urgency: settings.cloudUrgency ?? 'high' })
            : JSON.stringify(settings.cloudAnswer ?? MEDIUM);
      return {
        text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 1,
        firstTextMs: 1,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
  const config: RouterConfig = {
    name: 'durable-test',
    route: 'device-first',
    answerer: 'model',
    retrieval: false,
    shadow: settings.shadow ?? false,
    gates: { trust: settings.trustGate ?? false, vote: false, validity: true },
  };
  // A new instance on the shared stores; plan 03-10 can give one its own example bank (a bank this
  // device cleared since).
  const router = (bank = examples): Router =>
    createRouter({
      adapter,
      examples: bank,
      retriever: bank.retriever(),
      tickets,
      jobs,
      trust,
      policy: { snapshot: () => policy },
      config,
      clock,
      hash,
      rng: { next: settings.draw ?? (() => 0.99) },
      versionKeys: { triage: 'v1', urgency: 'v1', draft: 'v1' },
      connectivity: () => settings.online,
    });
  const sink = (event: TicketEvent) => {
    events.push(event);
  };
  const triage = (on: Router, extra: Partial<TriageInput> = {}) =>
    clock.runUntil(
      on.triage(
        {
          ticketId: 'T',
          text: CUE_TEXT,
          localOnly: false,
          online: settings.online,
          ...extra,
        },
        sink,
      ),
    );
  const run = (on: Router, job: JobSpec) => clock.runUntil(on.runJob(job, sink));
  const types = (ticketId = 'T', from = 0) =>
    events
      .slice(from)
      .filter((event) => event.ticketId === ticketId)
      .map((event) => event.type);
  return {
    clock,
    tickets,
    examples,
    trust,
    jobs,
    events,
    requests,
    permits,
    deviceIo,
    settings,
    policy,
    hash,
    router,
    sink,
    triage,
    run,
    types,
    setOnline(value: boolean) {
      settings.online = value;
    },
    cloudSends: (ticketId = 'T') =>
      requests.filter((request) => request.tier === 'cloud' && request.ticketId === ticketId),
  };
}
