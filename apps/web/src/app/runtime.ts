import { type Signal, signal } from '@preact/signals';
import {
  type Availability,
  type ClampSource,
  type Clock,
  createMemoryTicketStore,
  createRouter,
  createSyncJobQueue,
  type ExampleStore,
  type FieldGroup,
  type FinalizeDecision,
  type Hasher,
  type ModelAdapter,
  POLICIES,
  type PolicyKey,
  type PolicySource,
  type Rng,
  type Router,
  type TicketEvent,
  type TicketStore,
  type TrustStore,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import { type BankIndex, createBankIndex } from '../adapters/bank-index.ts';
import { createIdbExampleStore } from '../adapters/examples-store.ts';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTrustStore } from '../adapters/trust-store.ts';
import { initView, reduce, type ViewInput, type WorkspaceView } from '../workspace/view-model.ts';

// How a ticket arrived: pasted, picked from the samples, or handed over by the side panel.
export type TicketSource = { kind: 'paste' | 'sample' | 'handoff'; id?: string };

// Everything the runtime needs from its composition root (live-root.ts), so a test or the scripted
// test build can pass its own.
export type RuntimeParts = {
  db: IDBPDatabase<RatchetDB>;
  adapter: ModelAdapter;
  policy: PolicySource & { sources(): Record<PolicyKey, ClampSource> };
  clock: Clock;
  rng: Rng;
  hash: Hasher;
  versionKeys: Record<FieldGroup, string>;
  versionParts: {
    teacherModelId: string;
    chromeMajor: string;
    browserBrand: string;
    promptVersion: string;
  };
  online(): boolean;
  adapterKind: 'live' | 'scripted';
};

export type WorkspaceRuntime = {
  // The current ticket's view, or null when no ticket is current.
  view: Signal<WorkspaceView | null>;
  availability: Signal<Availability | 'checking'>;
  probeAvailability(): Promise<void>;
  // Starts a new current ticket and triages it; resolves with its ID once triage settles.
  startTicket(input: { text: string; source: TicketSource; localOnly: boolean }): Promise<string>;
  // Triages the current ticket again (a new revision), with its ID, text and sticky Local only.
  retriage(): Promise<void>;
  finalize(decision: FinalizeDecision): Promise<void>;
  newTicket(): void;
  onEvent(listener: (event: TicketEvent) => void): () => void;
  stores: { examples: ExampleStore; trust: TrustStore; tickets: TicketStore };
  bankIndex: BankIndex;
  router: Router;
  policy: RuntimeParts['policy'];
  versionKeys: Record<FieldGroup, string>;
  versionParts: RuntimeParts['versionParts'];
  clock: Clock;
  db: IDBPDatabase<RatchetDB>;
  adapterKind: 'live' | 'scripted';
};

// What a failure may print: an error's code when it is a non-empty string, else its name, never
// the thrown value or its message, which can carry ticket text (Phase 1 decisions 117 and 126).
export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('code' in error && typeof error.code === 'string' && error.code !== '') return error.code;
    if ('name' in error && typeof error.name === 'string' && error.name !== '') return error.name;
  }
  return 'unknown';
}

function report(where: string, error: unknown): void {
  console.error(`Ratchet: ${where} failed (${errorCode(error)})`);
}

type CurrentTicket = { id: string; text: string; localOnly: boolean };

// One runtime per page: the stores, the bank index, one router with the Ratchet policy, and the
// event sink every Workspace surface reads through `view` and onEvent.
export async function createWorkspaceRuntime(parts: RuntimeParts): Promise<WorkspaceRuntime> {
  const examples = createIdbExampleStore(parts.db);
  const trust = createIdbTrustStore(parts.db, { window: parts.policy.snapshot().window });
  // The router's ticket and job ports stay in memory until plan 03-05 adds the IndexedDB ticket
  // store and plan 03-06 the leased queue, behind the same ports.
  const tickets = createMemoryTicketStore();
  const jobs = createSyncJobQueue();
  const bankIndex = createBankIndex(examples);
  // The retriever must hold the bank before the first triage reads it.
  await bankIndex.load();
  const router = createRouter({
    adapter: parts.adapter,
    retriever: bankIndex.retriever,
    examples,
    tickets,
    jobs,
    trust,
    policy: parts.policy,
    config: POLICIES.ratchet.config,
    clock: parts.clock,
    rng: parts.rng,
    hash: parts.hash,
    versionKeys: parts.versionKeys,
  });

  const view = signal<WorkspaceView | null>(null);
  const availability = signal<Availability | 'checking'>('checking');
  const listeners = new Set<(event: TicketEvent) => void>();
  let current: CurrentTicket | null = null;

  // An input for one ticket changes the view only while that ticket is the current one.
  function dispatch(ticketId: string, input: ViewInput): void {
    const shown = view.value;
    if (shown !== null && shown.ticketId === ticketId) view.value = reduce(shown, input);
  }

  async function readLedger(ticketId: string): Promise<void> {
    try {
      const entries = await tickets.sends(ticketId);
      // The ledger only grows, so a read that settles late with fewer entries is stale.
      if (entries.length < (view.value?.ledger.length ?? 0)) return;
      dispatch(ticketId, { kind: 'ledger', entries });
    } catch (error) {
      report('send ledger read', error);
    }
  }

  function sink(event: TicketEvent): void {
    dispatch(event.ticketId, event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        report('event listener', error);
      }
    }
    if (event.type === 'bank.changed') {
      void bankIndex.apply(event.exampleTicketId).catch((error) => report('bank index', error));
    }
    // "Where the text went" reads the write-ahead ledger, never the route (D-21).
    if (event.type.startsWith('cloud.')) void readLedger(event.ticketId);
  }

  async function triageCurrent(ticket: CurrentTicket): Promise<void> {
    try {
      const snapshot = await trust.snapshot('triage', parts.versionKeys.triage);
      dispatch(ticket.id, { kind: 'trust-at-routing', snapshot });
    } catch (error) {
      report('trust read', error);
    }
    try {
      await router.triage(
        {
          ticketId: ticket.id,
          text: ticket.text,
          localOnly: ticket.localOnly,
          online: parts.online(),
        },
        sink,
      );
    } catch (error) {
      // The router awaits IndexedDB reads before any route label (WR-03's limit). A rejected triage
      // emits nothing more, so the view leaves its streaming state instead of waiting forever.
      report('triage', error);
      dispatch(ticket.id, { kind: 'failed', where: 'triage', name: errorCode(error) });
    }
  }

  return {
    view,
    availability,
    async probeAvailability() {
      try {
        availability.value = await parts.adapter.availability();
      } catch (error) {
        report('on-device availability', error);
        availability.value = 'unavailable';
      }
    },
    async startTicket(input) {
      const ticket: CurrentTicket = {
        id: crypto.randomUUID(),
        text: input.text,
        localOnly: input.localOnly,
      };
      current = ticket;
      view.value = initView({ ...ticket, source: input.source, createdAt: parts.clock.now() });
      await triageCurrent(ticket);
      return ticket.id;
    },
    async retriage() {
      const ticket = current;
      if (ticket === null) return;
      // Local only is sticky: once on for this ticket, a new revision keeps it.
      const localOnly = ticket.localOnly || view.value?.localOnly === true;
      current = { ...ticket, localOnly };
      await triageCurrent(current);
    },
    async finalize(decision) {
      const ticket = current;
      if (ticket === null) return;
      try {
        await router.finalize(ticket.id, decision, sink);
      } catch (error) {
        report('finalize', error);
        dispatch(ticket.id, { kind: 'failed', where: 'finalize', name: errorCode(error) });
      }
    },
    newTicket() {
      current = null;
      view.value = null;
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stores: { examples, trust, tickets },
    bankIndex,
    router,
    policy: parts.policy,
    versionKeys: parts.versionKeys,
    versionParts: parts.versionParts,
    clock: parts.clock,
    db: parts.db,
    adapterKind: parts.adapterKind,
  };
}
