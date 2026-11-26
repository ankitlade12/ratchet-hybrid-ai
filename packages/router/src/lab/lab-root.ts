// The lab's composition root (ARCHITECTURE §9, Pattern 2; D-45, LAB-02): the one place that wires
// the router for a replay. The real createRouter runs against the recorded adapter, the in-memory
// stores, Phase 1's fixed policy defaults, a virtual clock and a seeded Rng. There is no Firestore
// or metrics binding anywhere in this graph, so a replay can never write team metrics.

import type { TrustState } from '../core/trust.ts';
import type { EventSink, TicketEvent } from '../events.ts';
import { POLICY } from '../policy.ts';
import type {
  BankEntry,
  EffectivePolicy,
  FieldGroup,
  Hasher,
  ModelAdapter,
  RecordingRecord,
  Rng,
  RouterConfig,
  TriageInput,
  TriageResult,
} from '../ports.ts';
import { ticketText } from '../prompts/clean.ts';
import { sha256Hex } from '../recording.ts';
import { POLICIES, type PolicyName } from '../runtime/policies.ts';
import { createRouter } from '../runtime/router.ts';
import { type Agent, attentiveAgent, inattentiveAgent, type LabTicket } from './agents.ts';
import type { Macrotask } from './macrotask.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from './memory-stores.ts';
import { createRecordedAdapter } from './recorded-adapter.ts';
import { createSyncJobQueue } from './sync-queue.ts';
import { createVirtualClock, type LabClock } from './virtual-clock.ts';

// The simulated agent's time between a ticket's triage settling and its decision. It is above the
// 5,000 ms Copy dwell (D-11), so a Copy always counts.
export const AGENT_THINK_MS = 6000;

export type LabRecords = {
  device: ReadonlyMap<string, RecordingRecord>;
  cloud: ReadonlyMap<string, RecordingRecord>;
};

// What a lab run finished with, or starts from (plan 05-01, research Q7): the example bank, entries and
// their exclusions, and each field group's trust under its version key.
export type LabState = {
  examples: BankEntry[];
  trust: { group: FieldGroup; versionKey: string; state: TrustState }[];
};

export type LabRunOptions = {
  tickets: readonly LabTicket[];
  records: LabRecords;
  seed: number;
  versionKeys: Record<FieldGroup, string>;
  // Replaces the recorded adapter, and may wrap it: make-selftest passes an answer oracle, and
  // plan 02-15's recording tee wraps it with a live fill.
  makeAdapter?: (clock: LabClock, recorded: ModelAdapter) => ModelAdapter;
  // Plan 05-01 (research Q7): live mode drives the same composition on the real clock, and starts from
  // the bank and trust a recorded replay finished with. Every default leaves a replay as it was: the
  // virtual clock, the 6 s think time and an empty bank.
  clock?: LabClock;
  // The simulated agent's time between a ticket's triage settling and its decision.
  thinkMs?: number;
  initial?: LabState;
  onTicket?: (ticketId: string, events: TicketEvent[]) => void | Promise<void>;
  // The virtual clock's turn between steps (plan 05-01, D-08). The default, setTimeout(0), leaves
  // every Node replay and the golden digest as they were; the browser lab and the eval pass a
  // MessageChannel turn, which gives the same events without Chrome's 4 ms timer clamp.
  macrotask?: Macrotask;
} & (
  | { policy: PolicyName; config?: never; agent?: never }
  | { policy?: never; config: RouterConfig; agent: Agent }
);

export type LabRun = {
  run(sink?: EventSink): Promise<TicketEvent[]>;
  run(
    tickets: readonly LabTicket[],
    options?: { fixedBank?: boolean; sink?: EventSink },
  ): Promise<TicketEvent[]>;
  // The bank and trust as the run stands now, as copies.
  state(): Promise<LabState>;
};

// Phase 1's POLICY defaults: the harness and the replay never read Remote Config.
export const LAB_POLICY: EffectivePolicy = Object.freeze({
  tau: POLICY.trust_tau.default,
  window: POLICY.trust_window.default,
  shadowRate: POLICY.shadow_rate.default,
  bankMinSize: POLICY.bank_min_size.default,
  cloudDeadlineMs: POLICY.cloud_deadline_ms.default,
  draftHeavyEditRatio: POLICY.draft_heavy_edit_ratio.default,
  cloudModelId: POLICY.cloud_model_id.default,
  thinkingLevel: POLICY.cloud_thinking_level.default,
  promptVersion: POLICY.prompt_version.default,
  killSwitch: POLICY.local_routing_kill_switch.default,
});

export function createLabRun(options: LabRunOptions): LabRun {
  const rngs = labRngs(options.seed);
  const selected = options.policy === undefined ? options : POLICIES[options.policy];
  const config = selected.config;
  const agent: Agent =
    typeof selected.agent !== 'string'
      ? selected.agent
      : selected.agent === 'inattentive'
        ? inattentiveAgent(rngs.agent)
        : attentiveAgent;
  const clock = options.clock ?? createVirtualClock(0, { macrotask: options.macrotask });
  const thinkMs = options.thinkMs ?? AGENT_THINK_MS;
  const recorded = createRecordedAdapter({ ...options.records, clock });
  const examples = createMemoryExampleStore();
  const jobs = createSyncJobQueue();
  // Every digest the router asks for is held, so virtual time never moves while one is pending.
  const hash: Hasher = (text) => {
    const digest = sha256Hex(text);
    clock.hold(digest);
    return digest;
  };
  const trust = createMemoryTrustStore({ window: LAB_POLICY.window });
  // The starting state loads once, before the first ticket or the first read of the state.
  let loaded: Promise<void> | null = null;
  const ready = (): Promise<void> => {
    loaded ??= (async () => {
      for (const entry of options.initial?.examples ?? []) await examples.upsert(entry);
      for (const entry of options.initial?.trust ?? [])
        trust.load(entry.group, entry.versionKey, entry.state);
    })();
    return loaded;
  };
  const router = createRouter({
    adapter: options.makeAdapter?.(clock, recorded) ?? recorded,
    retriever: examples.retriever(),
    examples,
    tickets: createMemoryTicketStore(),
    jobs,
    trust,
    policy: { snapshot: () => LAB_POLICY },
    config,
    clock,
    rng: rngs.router,
    hash,
    versionKeys: options.versionKeys,
  });

  // Tickets arrive one at a time, in order. Each is triaged, then the agent thinks for
  // AGENT_THINK_MS of virtual time, decides, and finalizes when it returns a decision.
  async function run(
    ticketsOrSink?: readonly LabTicket[] | EventSink,
    runOptions: { fixedBank?: boolean; sink?: EventSink } = {},
  ): Promise<TicketEvent[]> {
    const tickets =
      typeof ticketsOrSink === 'function' || ticketsOrSink === undefined
        ? options.tickets
        : ticketsOrSink;
    const sink = typeof ticketsOrSink === 'function' ? ticketsOrSink : runOptions.sink;
    const all: TicketEvent[] = [];
    await ready();
    for (const ticket of tickets) {
      await clock.runUntil(router.laneIdle());
      const events: TicketEvent[] = [];
      let shown: TriageResult | null = null;
      const collect: EventSink = (event) => {
        events.push(event);
        all.push(event);
        sink?.(event);
        if (shown !== null) {
          if (event.type === 'answer') shown = { ...event, answerAt: event.at };
          if (event.type === 'urgency.state') shown.urgencyState = event.state;
          if (
            event.type === 'check.done' &&
            event.kind === 'cue' &&
            event.urgency !== null &&
            shown.answer !== null
          ) {
            shown.answer = { ...shown.answer, urgency: event.urgency };
          }
        }
      };
      shown = await clock.runUntil(router.triage(triageInput(ticket), collect));
      for (const job of jobs.take()) await clock.runUntil(router.runJob(job, collect));
      if (!runOptions.fixedBank) {
        await clock.runUntil(clock.sleep(thinkMs));
        const decision = agent.decide(ticket, shown, [...events], clock.now());
        if (decision !== null) await clock.runUntil(router.finalize(ticket.id, decision, collect));
      }
      if (options.onTicket) {
        await clock.runUntil(router.laneIdle());
        await options.onTicket(ticket.id, events);
      }
    }
    return all;
  }

  async function state(): Promise<LabState> {
    await ready();
    return { examples: await examples.all(), trust: trust.entries() };
  }

  return { run, state };
}

// The canonical mulberry32 generator: 32 bits of state, draws in [0, 1). The state wraps at 32
// bits, which leaves every draw as the canonical one gives and keeps the state exact however long
// a run is. Chrome and Node run the same code, so a seed gives the same draws in both (Pattern D).
export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return {
    next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

export function labRngs(seed: number): { router: Rng; agent: Rng } {
  return { router: mulberry32(seed), agent: mulberry32(seed ^ 0x9e3779b9) };
}

function triageInput(ticket: LabTicket): TriageInput {
  return {
    ticketId: ticket.id,
    text: ticketText(ticket.subject, ticket.body),
    localOnly: false,
    online: true,
  };
}
