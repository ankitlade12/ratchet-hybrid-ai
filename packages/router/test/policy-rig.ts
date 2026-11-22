import { createHash } from 'node:crypto';
import type { TicketEvent } from '../src/events.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from '../src/lab/memory-stores.ts';
import { createSyncJobQueue } from '../src/lab/sync-queue.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import type {
  Availability,
  EffectivePolicy,
  Example,
  ModelAdapter,
  ModelRequest,
  RouterConfig,
  TriageInput,
} from '../src/ports.ts';
import { createRouter } from '../src/runtime/router.ts';
import { label } from './check-rig.ts';

export const versionKeys = { triage: 'v1', urgency: 'v1', draft: 'v1' };
export function policyRig(
  config: RouterConfig,
  options: {
    availability?: Availability;
    examples?: Example[];
    warm?: boolean;
    generate?: ModelAdapter['generate'];
    draw?: () => number;
    // Replaces fields of the fixed policy snapshot, such as a generated cloud deadline.
    policy?: Partial<EffectivePolicy>;
  } = {},
) {
  const clock = createVirtualClock();
  const events: TicketEvent[] = [];
  const requests: ModelRequest[] = [];
  const examples = createMemoryExampleStore();
  const tickets = createMemoryTicketStore();
  const jobs = createSyncJobQueue();
  const trust = createMemoryTrustStore({ window: 200 });
  const hash = async (text: string) => createHash('sha256').update(text).digest('hex');
  const adapter: ModelAdapter = {
    kind: 'recorded',
    availability: async () => options.availability ?? 'available',
    async generate(request, io) {
      requests.push(request);
      if (options.generate) return options.generate(request, io);
      return {
        text: request.task === 'urgency_check' ? '{"urgency":"high"}' : JSON.stringify(label),
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 1,
        firstTextMs: 1,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
  const router = createRouter({
    adapter,
    examples,
    tickets,
    jobs,
    trust,
    retriever: options.examples ? { topK: () => options.examples ?? [] } : examples.retriever(),
    policy: {
      snapshot: () => ({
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
        ...options.policy,
      }),
    },
    config,
    clock,
    hash,
    rng: { next: options.draw ?? (() => 0.1) },
    versionKeys,
  });
  const sink = (event: TicketEvent) => {
    events.push(event);
  };
  async function prepare() {
    if (options.warm) {
      for (let i = 0; i < 30; i++) {
        await trust.apply('triage', 'v1', {
          ticketId: `seed-${i}`,
          category: label.category,
          agree: true,
          at: i,
        });
        await examples.upsert({
          id: `seed-${i}`,
          ticketId: `seed-${i}`,
          task: 'triage',
          inputText: `Refund please seed ${i}`,
          output: label,
          source: 'agent',
          createdAt: i,
          uses: 0,
          agreeCount: 0,
          disagreeCount: 0,
          excluded: false,
          version: 'v1',
        });
      }
    }
  }
  const triage = (input: Partial<TriageInput> = {}) =>
    clock.runUntil(
      router.triage(
        { ticketId: 'T', text: 'Refund please', localOnly: false, online: true, ...input },
        sink,
      ),
    );
  const drain = async () => {
    for (const job of jobs.take()) await clock.runUntil(router.runJob(job, sink));
  };
  return {
    router,
    clock,
    events,
    requests,
    examples,
    tickets,
    jobs,
    trust,
    sink,
    hash,
    prepare,
    triage,
    drain,
  };
}
