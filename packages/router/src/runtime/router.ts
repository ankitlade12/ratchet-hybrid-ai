// RED stub: the contract's names only, with no flow behind them.
import type { EventSink } from '../events.ts';
import type {
  Clock,
  EffectivePolicy,
  ExampleStore,
  FieldGroup,
  FinalizeDecision,
  Hasher,
  ModelAdapter,
  ModelRequest,
  PolicySource,
  Retriever,
  Rng,
  RouterConfig,
  TicketStore,
  TriageInput,
  TriageResult,
} from '../ports.ts';

export type RouterDeps = {
  adapter: ModelAdapter;
  retriever: Retriever;
  examples: ExampleStore;
  tickets: TicketStore;
  policy: PolicySource;
  config: RouterConfig;
  clock: Clock;
  rng: Rng;
  hash: Hasher;
  versionKeys: Record<FieldGroup, string>;
};

export type Router = {
  triage(input: TriageInput, sink: EventSink): Promise<TriageResult>;
  finalize(ticketId: string, decision: FinalizeDecision, sink: EventSink): Promise<void>;
};

export async function deviceTriageRequest(
  ticketId: string,
  prompt: string,
  _hash: Hasher,
): Promise<ModelRequest> {
  return {
    ticketId,
    task: 'triage',
    tier: 'device',
    modelId: '',
    schemaVersion: '',
    options: {},
    prompt,
    promptHash: '',
  };
}

export async function cloudTriageRequest(
  ticketId: string,
  cleaned: string,
  _policy: EffectivePolicy,
  _hash: Hasher,
): Promise<ModelRequest> {
  return {
    ticketId,
    task: 'triage',
    tier: 'cloud',
    modelId: '',
    schemaVersion: '',
    options: {},
    prompt: cleaned,
    promptHash: '',
  };
}

export function createRouter(_deps: RouterDeps): Router {
  return {
    async triage(input) {
      return {
        ticketId: input.ticketId,
        route: 'local',
        source: 'none',
        verified: false,
        answer: null,
        urgencyState: 'as_answered',
        answerAt: null,
      };
    },
    async finalize() {},
  };
}
