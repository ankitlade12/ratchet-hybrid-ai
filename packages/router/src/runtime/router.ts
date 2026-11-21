// Ticket routing through trust, example vote and grounded validity gates. Model streams emit
// provisional enums; a failed local gate starts the cloud call immediately. Explicit final
// decisions teach trust and the bank from the retained sample and gate results.
import { triageAgrees } from '../core/agreement.ts';
import { bankEntryFor } from '../core/bank.ts';
import { type FinalizeInput, finalizeOutcomes } from '../core/finalize.ts';
import {
  completedEnumFields,
  exampleVote,
  type Gate2Result,
  type Gate3Result,
  type GateResult,
  gate1,
  gate2,
  gate3,
  parseTriage,
} from '../core/gates.ts';
import { permitCloud } from '../core/privacy.ts';
import {
  createEmitter,
  type Emit,
  type EventSink,
  type ReasonCode,
  type TicketEventBody,
} from '../events.ts';
import {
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
  type PolicySource,
  type Retriever,
  type Rng,
  type Route,
  type RouterConfig,
  type TicketStore,
  type Tier,
  type TriageInput,
  type TriageResult,
  type TrustStore,
} from '../ports.ts';
import { cleanTicket } from '../prompts/clean.ts';
import { capExample, type DeviceFit, fitDevicePrompt } from '../prompts/fit.ts';
import { detectInjection } from '../prompts/injection.ts';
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
  schemaText,
  TRIAGE_SCHEMA,
} from '../prompts/schema.ts';
import type { TriageAnswer } from '../prompts/taxonomy.ts';

export type RouterDeps = {
  adapter: ModelAdapter;
  retriever: Retriever;
  examples: ExampleStore;
  tickets: TicketStore;
  trust: TrustStore;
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
type TicketState = {
  sink: EventSink;
  emit: Emit;
  cleaned: string;
  flagged: boolean;
  exampleIds: string[];
  gate1: GateResult | null;
  gate2: Gate2Result | null;
  gate3: Gate3Result | null;
  deviceAnswer: TriageAnswer | null;
  sampleStatus: FinalizeInput['sampleStatus'];
  deviceCategory: TriageAnswer['category'] | null;
  answerAt: number | null;
  source: TriageResult['source'];
};
type Shown = Pick<TriageResult, 'source' | 'verified' | 'answer'>;
type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

export function createRouter(deps: RouterDeps): Router {
  const states = new Map<string, TicketState>();

  function open(ticketId: string, sink: EventSink, cleaned: string): TicketState {
    const known = states.get(ticketId);
    if (known !== undefined) {
      known.sink = sink;
      known.cleaned = cleaned;
      known.gate1 = null;
      known.gate2 = null;
      known.gate3 = null;
      known.deviceAnswer = null;
      known.deviceCategory = null;
      known.sampleStatus = 'missing';
      known.answerAt = null;
      known.source = 'none';
      return known;
    }
    const state: TicketState = {
      sink,
      cleaned,
      flagged: false,
      exampleIds: [],
      gate1: null,
      gate2: null,
      gate3: null,
      deviceAnswer: null,
      sampleStatus: 'missing',
      deviceCategory: null,
      answerAt: null,
      source: 'none',
      emit: createEmitter(ticketId, deps.clock, (event) => state.sink(event)),
    };
    states.set(ticketId, state);
    return state;
  }

  async function triage(input: TriageInput, sink: EventSink): Promise<TriageResult> {
    const cleaned = cleanTicket(input.text);
    const state = open(input.ticketId, sink, cleaned);
    const { emit } = state;
    const policy = deps.policy.snapshot();
    emit({
      type: 'received',
      localOnly: input.localOnly,
      online: input.online,
      chars: input.text.length,
    });
    const injection = detectInjection(input.text);
    state.flagged = injection.flagged;
    if (injection.flagged) emit({ type: 'flagged', patterns: injection.patterns });
    const examples = deps.config.retrieval ? deps.retriever.topK(cleaned, input.ticketId) : [];
    const vote = exampleVote(examples.map((example) => example.output.category));
    state.exampleIds = examples.map((example) => example.ticketId);
    if (deps.config.retrieval) emit({ type: 'retrieved', exampleIds: state.exampleIds, vote });
    const fit = await devicePrompt(cleaned, examples, deps.hash);
    const availability = await deps.adapter.availability();
    const trust = await deps.trust.snapshot('triage', deps.versionKeys.triage);
    const first = gate1({
      killSwitch: policy.killSwitch,
      availability,
      zombie: false,
      tooLong: !fit.ok,
      bankSize: await deps.examples.size(),
      bankMin: policy.bankMinSize,
      trust,
      tau: policy.tau,
      config: deps.config,
    });
    state.gate1 = first;
    emit({ type: 'gate', gate: 1, ...first });
    const overrides = routeOverrides(input);
    let route: Route = overrides.length > 0 || first.pass ? 'local' : 'cloud';
    emit({ type: 'routed', route, reasons: overrides.length ? overrides : first.reasons });
    const cloudRequest = await cloudTriageRequest(input.ticketId, cleaned, policy, deps.hash);
    let cloud: Promise<TriageAnswer | null> | null = null;
    const startCloud = () => {
      cloud ??= callCloud(input, cloudRequest, emit);
    };
    const escalate = (reasons: ReasonCode[]) => {
      if (route !== 'local' || overrides.length > 0) return;
      route = 'cloud';
      emit({ type: 'routed', route, reasons });
      startCloud();
    };
    const checkCategory = (category: TriageAnswer['category']) => {
      if (state.gate2 !== null && state.deviceCategory === category) return;
      state.deviceCategory = category;
      const second = gate2({ category, vote, demoted: trust.demoted, config: deps.config });
      state.gate2 = second; // voteAgreed ignores demotion, preserving recovery eligibility.
      emit({ type: 'gate', gate: 2, pass: second.pass, reasons: second.reasons });
      if (!second.pass) escalate(second.reasons);
    };
    const deviceRequest =
      availability === 'available' && fit.ok
        ? await deviceTriageRequest(input.ticketId, fit.prompt, deps.hash)
        : null;
    const runDevice = async (): Promise<TriageAnswer | null> => {
      if (availability !== 'available') {
        emit({
          type: 'device.unavailable',
          reason: 'nano_missing',
          detail: 'missing',
          error: null,
        });
        return null;
      }
      if (!fit.ok || deviceRequest === null) return null;
      const request = deviceRequest;
      emit({ type: 'device.started', promptHash: request.promptHash, examples: fit.used });
      let categoryMs: number | null = null;
      const onText = fieldStream('device', emit, (category, atMs) => {
        categoryMs = atMs;
        checkCategory(category);
      });
      const outcome = await attempt(() => deps.adapter.generate(request, { onText }));
      if (!outcome.ok) {
        state.sampleStatus =
          captureError('device', outcome.error).name === 'AbortError' ? 'abandoned' : 'error';
        emit(failureEvent('device', outcome.error));
        return null;
      }
      state.sampleStatus = 'completed';
      emit({
        type: 'device.done',
        latencyMs: outcome.value.latencyMs,
        firstTextMs: outcome.value.firstTextMs,
        categoryMs,
      });
      const third = gate3(outcome.value.text, cleaned, deps.config);
      // Adapters may return an aggregate without streaming any deltas.
      if (third.answer !== null) checkCategory(third.answer.category);
      state.gate3 = third;
      state.deviceAnswer = third.answer;
      emit({ type: 'gate', gate: 3, pass: third.pass, reasons: third.reasons });
      if (!third.pass) escalate(third.reasons);
      return third.answer;
    };
    // Build the device request before starting either call to keep device-first ordering.
    const device = runDevice();
    if (route === 'cloud') startCloud();
    // On a local route an escalation wakes the cloud call immediately through the stream callback.
    // A primary cloud route can show its answer before the sample finishes.
    if (cloud === null) await device;
    const cloudAnswer = cloud === null ? null : await cloud;
    const verified = first.pass && state.gate2?.pass === true && state.gate3?.pass === true;
    const shown: Shown =
      cloudAnswer === null
        ? deviceShown(await device, verified)
        : { source: 'in_cloud', verified: true, answer: cloudAnswer };
    const answered = emit({ type: 'answer', ...shown, route, urgencyState: 'as_answered' });
    state.answerAt = answered.at;
    state.source = shown.source;
    await device;
    return {
      ticketId: input.ticketId,
      route,
      ...shown,
      urgencyState: 'as_answered',
      answerAt: answered.at,
    };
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
    const outcome = await attempt(() =>
      deps.adapter.generate(request, { permit, onText: fieldStream('cloud', emit) }),
    );
    if (!outcome.ok) {
      emit(failureEvent('cloud', outcome.error));
      return null;
    }
    emit({ type: 'cloud.done', kind: 'triage', latencyMs: outcome.value.latencyMs });
    const parsed = parseTriage(outcome.value.text);
    return parsed.ok ? parsed.answer : null;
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
    const outcomes = finalizeOutcomes({
      ...decision,
      answerAt: state.answerAt,
      voteAgreed: state.gate2?.voteAgreed ?? !deps.config.gates.vote,
      sampleStatus: state.sampleStatus,
      deviceCategory: state.deviceCategory,
      gate3Passed: state.gate3?.pass ?? false,
      deviceAnswer: state.deviceAnswer,
    });
    if (!outcomes.record) return;
    state.emit({ type: 'finalized', reason: decision.reason, label: decision.label });
    for (const group of ['triage', 'urgency'] as const) {
      const agree = outcomes[group];
      if (agree === null || state.deviceCategory === null) continue;
      const versionKey = deps.versionKeys[group];
      const snapshot = await deps.trust.apply(group, versionKey, {
        ticketId,
        category: state.deviceCategory,
        agree,
        at: decision.at,
      });
      state.emit({
        type: 'trust.updated',
        group,
        versionKey,
        bound: snapshot.bound,
        n: snapshot.n,
        agree,
        demoted: snapshot.demoted,
      });
    }
    const entry = bankEntryFor({
      ticketId,
      cleaned: state.cleaned,
      label: decision.label,
      source:
        decision.reason === 'corrected'
          ? 'agent'
          : state.source === 'in_cloud'
            ? 'cloud'
            : 'device',
      at: decision.at,
      flagged: state.flagged,
      previous: await deps.examples.byTicketId(ticketId),
      version: deps.versionKeys.triage,
    });
    await deps.examples.upsert(entry);
    state.emit({
      type: 'bank.changed',
      op: 'upsert',
      exampleTicketId: ticketId,
      excluded: entry.excluded,
    });
    if (state.sampleStatus === 'completed' && state.deviceAnswer !== null) {
      // A revised retrieved set can also change the counters of examples no longer in this set.
      const prior = await deps.examples.all();
      const alreadyExcluded = new Set(prior.filter((e) => e.excluded).map((e) => e.ticketId));
      const updated = await deps.examples.recordUse(
        state.exampleIds,
        triageAgrees(state.deviceAnswer, decision.label),
        ticketId,
      );
      for (const example of updated) {
        if (example.excluded && !alreadyExcluded.has(example.ticketId)) {
          state.emit({
            type: 'bank.changed',
            op: 'exclude',
            exampleTicketId: example.ticketId,
            excluded: true,
          });
        }
      }
    }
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
// Caps the examples and fits the prompt to the device budget. The nonces are digested
// through the injected hasher, so a replay's virtual clock can hold them (plan 02-08).
async function devicePrompt(
  cleaned: string,
  examples: readonly Example[],
  hash: Hasher,
): Promise<DeviceFit> {
  const target = { text: cleaned, nonce: await nonceOf(cleaned, hash) };
  const shots = await Promise.all(
    examples.map(async (example) => {
      const text = capExample(example.inputText);
      return { ticket: { text, nonce: await nonceOf(text, hash) }, label: example.output };
    }),
  );
  const counts =
    shots.length === 0 ? [0] : Array.from({ length: shots.length }, (_, i) => shots.length - i);
  return fitDevicePrompt(
    SYSTEM_PROMPT_TRIAGE,
    schemaText(TRIAGE_SCHEMA),
    counts.map((used) => ({ used, prompt: buildTriagePrompt(target, shots.slice(0, used)) })),
  );
}

function fieldStream(
  tier: Tier,
  emit: Emit,
  onCategory?: (category: TriageAnswer['category'], atMs: number) => void,
): (delta: string, atMs: number) => void {
  let buffer = '';
  const sent = new Set<string>();
  return (delta, atMs) => {
    buffer += delta;
    const fields = completedEnumFields(buffer);
    // Preserve category-first display even for an out-of-order model response.
    if (fields.category === undefined) return;
    for (const key of ['category', 'urgency', 'sentiment'] as const) {
      const value = fields[key];
      if (value === undefined || sent.has(key)) continue;
      sent.add(key);
      emit({ type: tier === 'device' ? 'device.field' : 'cloud.field', key, value });
      if (key === 'category') onCategory?.(fields.category, atMs);
    }
  };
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
