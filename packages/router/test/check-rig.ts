import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from '../src/lab/memory-stores.ts';
import { createSyncJobQueue } from '../src/lab/sync-queue.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import {
  type CapturedError,
  type EffectivePolicy,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type TriageInput,
} from '../src/ports.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import { createRouter } from '../src/runtime/router.ts';

export const label: TriageAnswer = {
  category: 'refund_request',
  urgency: 'medium',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};
export function checkRig(
  options: {
    draw?: () => number;
    shadow?: boolean;
    local?: boolean;
    device?: TriageAnswer;
    deviceText?: string;
    cloudText?: string;
    cloudMs?: number;
    error?: CapturedError;
    finishReason?: string;
  } = {},
) {
  const clock = createVirtualClock();
  const events: TicketEvent[] = [];
  const jobs = createSyncJobQueue();
  const tickets = createMemoryTicketStore();
  const examples = createMemoryExampleStore();
  const trust = createMemoryTrustStore({ window: 200 });
  const requests: ModelRequest[] = [];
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
    availability: async () => 'available',
    async generate(request, io) {
      requests.push(request);
      if (request.tier === 'cloud') {
        expect(io.permit?.ticketId).toBe(request.ticketId);
        expect((await tickets.sends(request.ticketId)).at(-1)?.promptHash).toBe(request.promptHash);
        expect(events.at(-1)?.type).toBe('cloud.send');
        await clock.sleep(options.cloudMs ?? 1);
        if (options.error) throw new ModelCallError(options.error);
      }
      const text =
        request.tier === 'device'
          ? (options.deviceText ?? JSON.stringify(options.device ?? label))
          : (options.cloudText ??
            (request.task === 'urgency_check' ? '{"urgency":"high"}' : JSON.stringify(label)));
      return {
        text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 1,
        firstTextMs: 1,
        finishReason: options.finishReason ?? 'STOP',
        usage: null,
      };
    },
  };
  const router = createRouter({
    adapter,
    examples,
    retriever: examples.retriever(),
    tickets,
    jobs,
    trust,
    policy: { snapshot: () => policy },
    config: {
      name: 'check-test',
      route: 'device-first',
      answerer: 'model',
      retrieval: false,
      shadow: options.shadow ?? false,
      gates: { trust: options.local === false, vote: false, validity: true },
    },
    clock,
    hash,
    rng: { next: options.draw ?? (() => 0.1) },
    versionKeys: { triage: 'v1', urgency: 'v1', draft: 'v1' },
  });
  const sink = (event: TicketEvent) => {
    events.push(event);
  };
  const triage = (extra: Partial<TriageInput> = {}) =>
    clock.runUntil(
      router.triage(
        { ticketId: 'T', text: 'Refund please', localOnly: false, online: true, ...extra },
        sink,
      ),
    );
  const drain = async () => {
    for (const job of jobs.take()) await clock.runUntil(router.runJob(job, sink));
  };
  return {
    clock,
    events,
    jobs,
    tickets,
    trust,
    examples,
    requests,
    router,
    sink,
    triage,
    drain,
    policy,
    hash,
  };
}
