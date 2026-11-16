// The router's spine (D-02, D-05, D-16, D-19; ROUTE-01, ROUTE-05): the flow of one ticket behind the
// ports. It emits received, retrieved, Gate 1 and routed; runs the device call on every route, with
// the cloud call alongside it on a cloud route; shows one answer with its route label; and finalizes
// the agent's label into the bank. Plans 02-09 to 02-14 add the vote and Gates 2 and 3, learning,
// the device lane and deadlines, the checks and the policies to this flow.
import { permitCloud } from '../core/privacy.ts';
import {
  createEmitter,
  type Emit,
  type EventSink,
  type ReasonCode,
  type TicketEventBody,
} from '../events.ts';
import {
  type Availability,
  type CapturedError,
  type Clock,
  DEVICE_MODEL_ID,
  type EffectivePolicy,
  type Example,
  type ExampleStore,
  type FieldGroup,
  type FinalizeDecision,
  type Hasher,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type ModelResult,
  type PolicySource,
  type Retriever,
  type Rng,
  type Route,
  type RouterConfig,
  type TicketStore,
  type Tier,
  type TriageInput,
  type TriageResult,
} from '../ports.ts';
import { cleanTicket } from '../prompts/clean.ts';
import {
  buildCloudTriagePrompt,
  buildTriagePrompt,
  nonceOf,
  SYSTEM_PROMPT_TRIAGE,
} from '../prompts/prompt.ts';
import {
  CLOUD_MAX_OUTPUT_TOKENS,
  CLOUD_SCHEMA_BRANCH,
  SCHEMA_VERSIONS,
} from '../prompts/schema.ts';
import { CATEGORY_KEYS, SENTIMENTS, type TriageAnswer, URGENCY_KEYS } from '../prompts/taxonomy.ts';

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

// The lab's recorded adapter rejects a request it holds no recording for with an error of this name
// (plan 02-08). The router matches the name and imports nothing from lab/: a miss is a bug in the
// run, never an answer from a nearest match (D-41).
const RECORDING_MISS = 'RecordingMiss';

// One emitter per ticket for the router's lifetime, so seq rises by exactly 1 per ticket across
// triage and finalize even when each call hands over a new sink.
type TicketState = { sink: EventSink; emit: Emit; cleaned: string };
type Shown = Pick<TriageResult, 'source' | 'verified' | 'answer'>;
type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

export function createRouter(deps: RouterDeps): Router {
  const states = new Map<string, TicketState>();

  function open(ticketId: string, sink: EventSink, cleaned: string): TicketState {
    const known = states.get(ticketId);
    if (known !== undefined) {
      known.sink = sink;
      known.cleaned = cleaned;
      return known;
    }
    const state: TicketState = {
      sink,
      cleaned,
      emit: createEmitter(ticketId, deps.clock, (event) => state.sink(event)),
    };
    states.set(ticketId, state);
    return state;
  }

  async function triage(input: TriageInput, sink: EventSink): Promise<TriageResult> {
    const cleaned = cleanTicket(input.text);
    const { emit } = open(input.ticketId, sink, cleaned);
    const policy = deps.policy.snapshot();
    emit({
      type: 'received',
      localOnly: input.localOnly,
      online: input.online,
      chars: input.text.length,
    });
    const examples = deps.config.retrieval ? deps.retriever.topK(cleaned, input.ticketId) : [];
    if (deps.config.retrieval) {
      emit({
        type: 'retrieved',
        exampleIds: examples.map((example) => example.ticketId),
        vote: null,
      });
    }

    const availability = await deps.adapter.availability();
    const gate = gateOne(policy, availability, await deps.examples.size());
    emit({ type: 'gate', gate: 1, pass: gate.pass, reasons: gate.reasons });
    const overrides = routeOverrides(input);
    const route: Route = overrides.length > 0 || gate.pass ? 'local' : 'cloud';
    emit({ type: 'routed', route, reasons: overrides.length > 0 ? overrides : gate.reasons });

    // Both requests are built before either call starts, so the device call is under way before
    // the cloud send is logged, and nothing but the write-ahead entry sits between the two calls.
    const deviceRequest =
      availability === 'available'
        ? await deviceTriageRequest(
            input.ticketId,
            await devicePrompt(cleaned, examples, deps.hash),
            deps.hash,
          )
        : null;
    const cloudRequest =
      route === 'cloud'
        ? await cloudTriageRequest(input.ticketId, cleaned, policy, deps.hash)
        : null;

    // D-16: one device call per ticket on every route; on a cloud route it is the trust sample.
    let device: Promise<TriageAnswer | null> = Promise.resolve(null);
    if (deviceRequest === null) {
      emit({ type: 'device.unavailable', reason: 'nano_missing', detail: 'missing', error: null });
    } else {
      device = callDevice(deviceRequest, examples.length, emit);
    }
    const cloud = cloudRequest === null ? null : callCloud(input, cloudRequest, emit);

    // A cloud route shows the cloud answer as soon as it arrives, without waiting for the device
    // sample; with no cloud answer, the device answer is shown, verified only when Gate 1 passed and
    // no override applied (D-05).
    const cloudAnswer = cloud === null ? null : await cloud;
    const shown: Shown =
      cloudAnswer === null
        ? deviceShown(await device, gate.pass && overrides.length === 0)
        : { source: 'in_cloud', verified: true, answer: cloudAnswer };
    const answered = emit({ type: 'answer', ...shown, route, urgencyState: 'as_answered' });
    // The ticket settles only after its device sample has, so its events are complete when it does.
    await device;
    return {
      ticketId: input.ticketId,
      route,
      ...shown,
      urgencyState: 'as_answered',
      answerAt: answered.at,
    };
  }

  async function callDevice(
    request: ModelRequest,
    examples: number,
    emit: Emit,
  ): Promise<TriageAnswer | null> {
    emit({ type: 'device.started', promptHash: request.promptHash, examples });
    const outcome = await attempt(() => deps.adapter.generate(request, {}));
    if (!outcome.ok) {
      emit(failureEvent('device', outcome.error));
      return null;
    }
    emit({
      type: 'device.done',
      latencyMs: outcome.value.latencyMs,
      firstTextMs: outcome.value.firstTextMs,
      // The streaming category scanner arrives in plan 02-09.
      categoryMs: null,
    });
    return parseAnswer(outcome.value);
  }

  async function callCloud(
    ticket: TriageInput,
    request: ModelRequest,
    emit: Emit,
  ): Promise<TriageAnswer | null> {
    const permit = permitCloud(ticket, 'triage');
    if (permit === null) return null;
    // Write-ahead (Pattern 3): the send log holds the entry before the request goes out, so a
    // timeout or a failed call still reads as sent.
    await deps.tickets.appendSend({
      ticketId: ticket.ticketId,
      kind: 'triage',
      at: deps.clock.now(),
      promptHash: request.promptHash,
    });
    emit({ type: 'cloud.send', kind: 'triage', promptHash: request.promptHash });
    const outcome = await attempt(() => deps.adapter.generate(request, { permit }));
    if (!outcome.ok) {
      emit(failureEvent('cloud', outcome.error));
      return null;
    }
    emit({ type: 'cloud.done', kind: 'triage', latencyMs: outcome.value.latencyMs });
    return parseAnswer(outcome.value);
  }

  async function finalize(
    ticketId: string,
    decision: FinalizeDecision,
    sink: EventSink,
  ): Promise<void> {
    const state = states.get(ticketId);
    // Nothing was triaged under this ID, so there is no cleaned text to learn from.
    if (state === undefined) return;
    state.sink = sink;
    state.emit({ type: 'finalized', reason: decision.reason, label: decision.label });
    await deps.examples.upsert({
      id: ticketId,
      ticketId,
      task: 'triage',
      inputText: state.cleaned,
      output: decision.label,
      source: 'agent',
      createdAt: decision.at,
      uses: 0,
      agreeCount: 0,
      disagreeCount: 0,
      excluded: false,
      version: deps.versionKeys.triage,
    });
    state.emit({ type: 'bank.changed', op: 'upsert', ticketId, excluded: false });
  }

  return { triage, finalize };
}

// The device request for an already chosen prompt (D-16). Tests, the self-test generator (plan
// 02-08) and the harness (plan 02-15) build device requests only through this.
export async function deviceTriageRequest(
  ticketId: string,
  prompt: string,
  hash: Hasher,
): Promise<ModelRequest> {
  return {
    ticketId,
    task: 'triage',
    tier: 'device',
    modelId: DEVICE_MODEL_ID,
    schemaVersion: SCHEMA_VERSIONS.triage,
    options: {
      mode: 'only_on_device',
      languages: 'en',
      system: await systemId(hash),
      constraint: SCHEMA_VERSIONS.triage,
    },
    prompt,
    promptHash: await hash(prompt),
  };
}

// The cloud triage request (D-18, D-19): the delimited, cleaned ticket alone, never bank examples.
// It computes the target's nonce itself, so every caller gets the same prompt for the same text.
// Every digest goes through `hash`, so a replay's virtual clock can hold them all (plan 02-08).
export async function cloudTriageRequest(
  ticketId: string,
  cleaned: string,
  policy: EffectivePolicy,
  hash: Hasher,
): Promise<ModelRequest> {
  const prompt = buildCloudTriagePrompt({ text: cleaned, nonce: await nonceOf(cleaned, hash) });
  return {
    ticketId,
    task: 'triage',
    tier: 'cloud',
    modelId: policy.cloudModelId,
    schemaVersion: SCHEMA_VERSIONS.triage,
    options: {
      mode: 'only_in_cloud',
      thinking: policy.thinkingLevel,
      schemaBranch: CLOUD_SCHEMA_BRANCH,
      maxOutputTokens: CLOUD_MAX_OUTPUT_TOKENS,
      system: await systemId(hash),
    },
    prompt,
    promptHash: await hash(prompt),
  };
}

// The system prompt's identity in a request's options: the first 16 hex of its hash, so a changed
// system prompt changes the recording key (D-41) without the key carrying the whole text.
async function systemId(hash: Hasher): Promise<string> {
  return (await hash(SYSTEM_PROMPT_TRIAGE)).slice(0, 16);
}

// The few-shot prompt over the cleaned ticket and the retrieved examples' stored labels (D-22).
// Plan 02-09 caps the examples and fits the prompt to the device budget. The nonces are digested
// through the injected hasher, so a replay's virtual clock can hold them (plan 02-08).
async function devicePrompt(
  cleaned: string,
  examples: readonly Example[],
  hash: Hasher,
): Promise<string> {
  const target = { text: cleaned, nonce: await nonceOf(cleaned, hash) };
  const shots = await Promise.all(
    examples.map(async (example) => ({
      ticket: { text: example.inputText, nonce: await nonceOf(example.inputText, hash) },
      label: example.output,
    })),
  );
  return buildTriagePrompt(target, shots);
}

// Gate 1 for the spine (D-05): the bank minimum, the kill switch and Nano available, re-checked on
// every ticket. Reasons come in D-03 order. Plan 02-09's gate1 adds trust_low and the config.
function gateOne(
  policy: EffectivePolicy,
  availability: Availability,
  bankSize: number,
): { pass: boolean; reasons: ReasonCode[] } {
  const reasons: ReasonCode[] = [];
  if (bankSize < policy.bankMinSize) reasons.push('bank_too_small');
  if (policy.killSwitch) reasons.push('kill_switch');
  if (availability !== 'available') reasons.push('nano_missing');
  return { pass: reasons.length === 0, reasons };
}

// Local-only and offline are route overrides, not gate failures (D-05): the ticket stays on the
// device, and its answer is unverified.
function routeOverrides(input: TriageInput): ReasonCode[] {
  const overrides: ReasonCode[] = [];
  if (input.localOnly) overrides.push('local_only');
  if (!input.online) overrides.push('offline');
  return overrides;
}

function deviceShown(answer: TriageAnswer | null, verified: boolean): Shown {
  return answer === null
    ? { source: 'none', verified: false, answer: null }
    : { source: 'on_device', verified, answer };
}

async function attempt<T>(call: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, error };
  }
}

// D-41: a recording miss is a bug in the run, never an answer. Plan 02-11's classifyError sorts every
// other failure; until then a failed call makes its tier unavailable for this ticket, which never
// counts as a disagreement (spike condition 7).
function failureEvent(tier: Tier, error: unknown): TicketEventBody {
  const captured = captureError(tier, error);
  if (error instanceof Error && error.name === RECORDING_MISS) {
    return { type: 'error.bug', error: captured, where: `${tier}.generate` };
  }
  if (tier === 'device') {
    return {
      type: 'device.unavailable',
      reason: 'nano_unavailable',
      detail: 'error',
      error: captured,
    };
  }
  return { type: 'cloud.unavailable', kind: 'triage', error: captured };
}

function captureError(tier: Tier, error: unknown): CapturedError {
  if (error instanceof ModelCallError) return error.captured;
  if (error instanceof Error) return { tier, name: error.name, message: error.message };
  return { tier, name: 'NonError', message: String(error) };
}

// JSON.parse plus the taxonomy enums and the four string fields; anything else is no answer.
// Plan 02-09 replaces this with Gate 3.
function parseAnswer(result: ModelResult): TriageAnswer | null {
  let value: unknown;
  try {
    value = JSON.parse(result.text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { category, urgency, sentiment, order_id, product, customer_name, amount } =
    value as Record<string, unknown>;
  if (!isOneOf(CATEGORY_KEYS, category) || !isOneOf(URGENCY_KEYS, urgency)) return null;
  if (!isOneOf(SENTIMENTS, sentiment)) return null;
  if (typeof order_id !== 'string' || typeof product !== 'string') return null;
  if (typeof customer_name !== 'string' || typeof amount !== 'string') return null;
  return { category, urgency, sentiment, order_id, product, customer_name, amount };
}

function isOneOf<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}
