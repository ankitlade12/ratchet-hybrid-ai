// Ticket routing through trust, example vote and grounded validity gates. Model streams emit
// provisional enums; a failed local gate starts the cloud call immediately. Explicit final
// decisions teach trust and the bank from the retained sample and gate results.
import { draftAgrees, triageAgrees } from '../core/agreement.ts';
import { bankEntryFor } from '../core/bank.ts';
import { classifyError, type ErrorClassification } from '../core/classify-error.ts';
import { needsCueCheck } from '../core/cue.ts';
import { type FinalizeInput, finalizeOutcomes, MIN_DWELL_MS } from '../core/finalize.ts';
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
  type TicketEvent,
  type TicketEventBody,
  type UrgencyState,
} from '../events.ts';
import {
  type Availability,
  type CapturedError,
  type Clock,
  DEVICE_MODEL_ID,
  type DraftOutcomeInput,
  type DraftReason,
  type DraftRecord,
  type EffectivePolicy,
  type Example,
  type ExampleStore,
  type FieldGroup,
  type FinalizeDecision,
  type Hasher,
  type JobDisposition,
  type JobQueue,
  type JobSpec,
  LANE_BUSY,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type ModelResult,
  type PolicySource,
  type Retriever,
  type Rng,
  type Route,
  type RouterConfig,
  type SendKind,
  type TicketSnapshot,
  type TicketStore,
  type Tier,
  type TriageInput,
  type TriageResult,
  type TrustSnapshot,
  type TrustStore,
} from '../ports.ts';
import { cleanTicket } from '../prompts/clean.ts';
import {
  buildDraftPrompt,
  DRAFT_PROMPT_VERSION,
  draftFitsDevice,
  missingDetails,
  SYSTEM_PROMPT_DRAFT,
} from '../prompts/draft.ts';
import { capExample, type DeviceFit, fitDevicePrompt } from '../prompts/fit.ts';
import { detectInjection } from '../prompts/injection.ts';
import {
  buildCloudTriagePrompt,
  buildCuePrompt,
  buildTriagePrompt,
  nonceOf,
  SYSTEM_PROMPT_TRIAGE,
  SYSTEM_PROMPT_URGENCY,
} from '../prompts/prompt.ts';
import {
  CLOUD_MAX_OUTPUT_TOKENS,
  CLOUD_SCHEMA_BRANCH,
  SCHEMA_VERSIONS,
  schemaText,
  TRIAGE_SCHEMA,
} from '../prompts/schema.ts';
import {
  type Category,
  type TriageAnswer,
  URGENCY_KEYS,
  type Urgency,
} from '../prompts/taxonomy.ts';
import {
  DRAFT_CLOUD_DEADLINE_MS,
  DRAFT_CLOUD_FIRST_TEXT_MS,
  DRAFT_WATCHDOG_MS,
} from './draft-constants.ts';
import { createDeviceLane, TRIAGE_WATCHDOG_MS } from './lane.ts';

export type RouterDeps = {
  adapter: ModelAdapter;
  retriever: Retriever;
  examples: ExampleStore;
  tickets: TicketStore;
  jobs: JobQueue;
  trust: TrustStore;
  policy: PolicySource;
  config: RouterConfig;
  clock: Clock;
  rng: Rng;
  hash: Hasher;
  versionKeys: Record<FieldGroup, string>;
  // Plan 03-06: connectivity as it is when work runs (D-15), read before each cloud request and at
  // the start of each job. Without it the router reads the ticket's triage-time `online`.
  connectivity?: () => boolean;
};

// What this router knows about the cloud and the device lane, for the status strip and the job
// runner: the end of any backoff, whether the cloud can come back in this router's lifetime (a 402
// says it can't), until when new double-checks are shed, and whether a zombie holds the lane.
export type RouterHealth = {
  blockedUntil: number;
  retry: boolean;
  shedShadowUntil: number;
  deviceZombie: boolean;
};

export type Router = {
  // With a durable queue the disposition is the queue's to commit; Phase 2's sync queue ignores it.
  runJob(job: JobSpec, sink: EventSink): Promise<JobDisposition>;
  laneIdle(): Promise<void>;
  triage(input: TriageInput, sink: EventSink): Promise<TriageResult>;
  finalize(ticketId: string, decision: FinalizeDecision, sink: EventSink): Promise<void>;
  // Drops this instance's state for a ticket, so its next finalize reads the saved snapshot. Keeps
  // it, and returns false, while this instance is triaging, finalizing or running a job for it.
  evict(ticketId: string): boolean;
  health(): RouterHealth;
  // Plan 03-10 (D-16, ROUTE-09): warms Gemini Nano in the lane's background class, with the
  // adapter's latency, or null when the lane is busy or the adapter can't warm.
  warm(): Promise<{ latencyMs: number } | null>;
  // Plan 03-12 (D-08, D-09): drafts the ticket's reply, routed as its triage was answered, under
  // the same lane and privacy rules as triage. The caller starts it, after the answer event. A ticket
  // this instance holds no state for comes back from its snapshot (D-13).
  draft(ticketId: string, request: { reason: DraftReason }, sink: EventSink): Promise<void>;
  // Plan 03-12 (D-11): what the agent did with the draft, for draft trust, which is display only.
  draftOutcome(ticketId: string, outcome: DraftOutcomeInput, sink: EventSink): Promise<void>;
  // Plan 03-13 (D-23, WORK-07): Local only turned on while the ticket is current.
  makeLocalOnly(ticketId: string, sink: EventSink): Promise<void>;
};

// The lab's recorded adapter rejects a request it holds no recording for with an error of this name
// (plan 02-08). The router matches the name and imports nothing from lab/: a miss is a bug in the
// run, never an answer from a nearest match (D-41).
const RECORDING_MISS = 'RecordingMiss';

// One emitter per ticket for the router's lifetime, so seq rises by exactly 1 per ticket across
// triage and finalize even when each call hands over a new sink. A state rebuilt from a snapshot
// gets a new emitter, whose seq is advisory: the ticket store numbers the persisted log (D-13).
type TicketState = {
  sink: EventSink;
  emit: Emit;
  revision: number;
  vote: Category | null;
  trustAtRouting: TrustSnapshot | null;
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
  input: TriageInput;
  policy: EffectivePolicy;
  shown: TriageAnswer | null;
  urgencyState: UrgencyState;
  finalized: boolean;
  // The cue check was queued while it could not run, instead of skipped (durable queue only).
  cueDeferred: boolean;
  // Plan 03-10: the triage's device prompt, kept only while a device_sample job may rebuild it.
  devicePrompt: DevicePrompt | null;
  // Plan 03-12: this revision's last finished draft (the snapshot keeps it), and whether a draft
  // is running for it in this instance.
  draft: DraftRecord | null;
  drafting: boolean;
  // The Regenerates asked for on this revision, and the label the agent last finalized, which a
  // draft drafts from once there is one (the label the agent sees).
  regenerations: number;
  label: TriageAnswer | null;
  // The agent's last decision on this revision in this instance, so a practice sample that
  // completes after it still learns from it (code review WR-01).
  decision: FinalizeDecision | null;
};
// The device request's prompt as a retried sample rebuilds it (ROUTE-08): the prompt, its hash and
// how many bank examples it carries.
type DevicePrompt = { prompt: string; hash: string; examples: number };
type Shown = Pick<TriageResult, 'source' | 'verified' | 'answer'>;
// An emit whose event the caller does not read; a superseded revision's emit drops it (WR-04).
type Send = (body: TicketEventBody) => unknown;
// A draft's emit: the event, or null once a newer revision has superseded the draft.
type DraftEmit = (body: TicketEventBody) => TicketEvent | null;
type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };
type CloudAnswer<T = TriageAnswer> = {
  answer: T | null;
  reason: 'cloud_timeout' | 'cloud_unavailable';
  retry: boolean;
};
export const CLOUD_SHORT_BACKOFF_MS = 30000;
export const CLOUD_LONG_BACKOFF_MS = 300000;
// A retried trust sample (device_sample, plan 03-10) stops after this many runs or this long after
// it was queued (research P3, a design value).
export const SAMPLE_MAX_ATTEMPTS = 5;
export const SAMPLE_MAX_AGE_MS = 30 * 60_000;
const DONE: JobDisposition = { kind: 'done' };
const CANCELLED: JobDisposition = { kind: 'cancelled' };
const BLOCKED: JobDisposition = { kind: 'blocked', reason: 'offline' };

export function createRouter(deps: RouterDeps): Router {
  const states = new Map<string, TicketState>();
  const pending = new Map<string, { state: TicketState; job: JobSpec }>();
  const lane = createDeviceLane();
  // Retained for the check scheduler (02-13); 402 remains blocked for this router lifetime.
  const cloudHealth = { blockedUntil: 0, shedShadowUntil: 0, retry: true };
  function rememberFailure(result: ErrorClassification): void {
    const delay =
      result.backoff === 'long'
        ? CLOUD_LONG_BACKOFF_MS
        : result.backoff === 'short'
          ? CLOUD_SHORT_BACKOFF_MS
          : 0;
    cloudHealth.blockedUntil = Math.max(
      cloudHealth.blockedUntil,
      result.retry ? deps.clock.now() + delay : Infinity,
    );
    cloudHealth.retry = cloudHealth.retry && result.retry;
    if (result.shedShadow)
      cloudHealth.shedShadowUntil = Math.max(cloudHealth.shedShadowUntil, deps.clock.now() + delay);
  }

  // `prior` is the ticket's saved snapshot, read when this instance held no state for it: a
  // revision numbered here follows the ones other instances saved, and Local only stays sticky
  // across instances (D-13, D-23).
  function open(
    input: TriageInput,
    sink: EventSink,
    cleaned: string,
    prior: TicketSnapshot | undefined,
  ): TicketState {
    const { ticketId } = input;
    const known = states.get(ticketId);
    const earlier = known?.input ?? prior?.input;
    input = { ...input, localOnly: input.localOnly || (earlier?.localOnly ?? false) };
    const state: TicketState = {
      sink,
      revision: (known?.revision ?? prior?.revision ?? 0) + 1,
      vote: null,
      trustAtRouting: null,
      cleaned,
      input,
      policy: deps.policy.snapshot(),
      shown: null,
      urgencyState: 'as_answered',
      finalized: false,
      cueDeferred: false,
      devicePrompt: null,
      draft: null,
      drafting: false,
      regenerations: 0,
      label: null,
      decision: null,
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
      emit:
        known?.emit ??
        createEmitter(ticketId, deps.clock, (event) => states.get(ticketId)?.sink(event)),
    };
    states.set(ticketId, state);
    return state;
  }

  // The ticket's state as plain data (D-13). The store keeps its own copy.
  function toSnapshot(state: TicketState): TicketSnapshot {
    return {
      stateVersion: 1,
      ticketId: state.input.ticketId,
      revision: state.revision,
      input: { ...state.input },
      cleaned: state.cleaned,
      flagged: state.flagged,
      exampleIds: [...state.exampleIds],
      vote: state.vote,
      gate1: state.gate1,
      gate2: state.gate2,
      gate3: state.gate3,
      deviceAnswer: state.deviceAnswer,
      sampleStatus: state.sampleStatus,
      deviceCategory: state.deviceCategory,
      answerAt: state.answerAt,
      source: state.source,
      policy: { ...state.policy },
      shown: state.shown,
      urgencyState: state.urgencyState,
      finalized: state.finalized,
      trustAtRouting: state.trustAtRouting,
      // Written only when set, so a snapshot without a deferred cue keeps 03-05's shape.
      ...(state.cueDeferred ? { cueDeferred: true } : {}),
      // Only a ticket with a queued device_sample keeps its device prompt (plan 03-10).
      ...(state.devicePrompt === null
        ? {}
        : {
            devicePrompt: state.devicePrompt.prompt,
            devicePromptHash: state.devicePrompt.hash,
            devicePromptExamples: state.devicePrompt.examples,
          }),
      // Only a ticket with a finished draft keeps one (plan 03-12).
      ...(state.draft === null ? {} : { draft: { ...state.draft } }),
      ...(state.label === null ? {} : { label: { ...state.label } }),
    };
  }

  // Saves only the ticket's current revision: a superseded one never overwrites it (WR-04).
  async function save(state: TicketState): Promise<void> {
    if (current(state)) await deps.tickets.saveState(toSnapshot(state));
  }

  // Rebuilds a ticket this instance holds no state for, with a new emitter bound to the given sink.
  function rehydrate(snapshot: TicketSnapshot, sink: EventSink): TicketState {
    const { ticketId } = snapshot;
    const state: TicketState = {
      sink,
      emit: createEmitter(ticketId, deps.clock, (event) => states.get(ticketId)?.sink(event)),
      revision: snapshot.revision,
      vote: snapshot.vote,
      trustAtRouting: snapshot.trustAtRouting,
      cleaned: snapshot.cleaned,
      flagged: snapshot.flagged,
      exampleIds: [...snapshot.exampleIds],
      gate1: snapshot.gate1,
      gate2: snapshot.gate2,
      gate3: snapshot.gate3,
      deviceAnswer: snapshot.deviceAnswer,
      sampleStatus: snapshot.sampleStatus,
      deviceCategory: snapshot.deviceCategory,
      answerAt: snapshot.answerAt,
      source: snapshot.source,
      input: { ...snapshot.input },
      policy: { ...snapshot.policy },
      shown: snapshot.shown,
      urgencyState: snapshot.urgencyState,
      finalized: snapshot.finalized,
      cueDeferred: snapshot.cueDeferred === true,
      devicePrompt:
        snapshot.devicePrompt === undefined || snapshot.devicePromptHash === undefined
          ? null
          : {
              prompt: snapshot.devicePrompt,
              hash: snapshot.devicePromptHash,
              examples: snapshot.devicePromptExamples ?? 0,
            },
      draft: snapshot.draft === undefined ? null : { ...snapshot.draft },
      drafting: false,
      regenerations: snapshot.draft?.regenerations ?? 0,
      label: snapshot.label === undefined ? null : { ...snapshot.label },
      decision: null,
    };
    states.set(ticketId, state);
    return state;
  }

  // Triages and finalizes in flight, per ticket: evict keeps a ticket this instance is working on.
  const busy = new Map<string, number>();
  async function working<T>(ticketId: string, run: () => Promise<T>): Promise<T> {
    busy.set(ticketId, (busy.get(ticketId) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const left = (busy.get(ticketId) ?? 1) - 1;
      if (left > 0) busy.set(ticketId, left);
      else busy.delete(ticketId);
    }
  }

  function evict(ticketId: string): boolean {
    if (busy.has(ticketId)) return false;
    return states.delete(ticketId);
  }

  function triage(input: TriageInput, sink: EventSink): Promise<TriageResult> {
    return working(input.ticketId, async () => {
      const held = states.has(input.ticketId);
      const prior = held ? undefined : await deps.tickets.loadState(input.ticketId);
      // Plan 03-13 (D-23): Local only another instance turned on since this one triaged the ticket
      // sticks to the new revision too. Phase 2's sync queue has one instance and reads nothing.
      if (held && !input.localOnly && deps.jobs.durable === true) {
        const saved = await deps.tickets.loadState(input.ticketId);
        if (saved?.input.localOnly === true) input = { ...input, localOnly: true };
      }
      return triageRevision(input, sink, prior);
    });
  }

  async function triageRevision(
    input: TriageInput,
    sink: EventSink,
    prior: TicketSnapshot | undefined,
  ): Promise<TriageResult> {
    const cleaned = cleanTicket(input.text);
    const state = open(input, sink, cleaned, prior);
    input = state.input;
    // A newer triage of the ticket supersedes this one. Its calls run on, but it emits nothing more
    // into the ticket's one stream, where a late event would read as the current revision's (WR-04).
    const live = () => current(state);
    const emit = (body: TicketEventBody): TicketEvent | null => (live() ? state.emit(body) : null);
    const policy = state.policy;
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
    state.vote = vote;
    state.exampleIds = examples.map((example) => example.ticketId);
    if (deps.config.retrieval) emit({ type: 'retrieved', exampleIds: state.exampleIds, vote });
    const usesDevice = deps.config.route !== 'cloud-only' && deps.config.answerer === 'model';
    const fit = await devicePrompt(
      cleaned,
      examples,
      deps.hash,
      deps.config.route === 'prefer-device',
    );
    // A rejected probe leaves Nano unusable for this ticket, but the cloud may still answer it: the
    // triage goes on as with Nano unavailable, and the device's skip carries the probe's error (WR-03).
    let availability: Availability = 'unavailable';
    let probeError: CapturedError | null = null;
    if (usesDevice) {
      try {
        availability = await deps.adapter.availability();
      } catch (error) {
        probeError = captureError('device', error);
      }
    }
    const trust = await deps.trust.snapshot('triage', deps.versionKeys.triage);
    state.trustAtRouting = trust;
    const first: GateResult =
      deps.config.route === 'cloud-only'
        ? { pass: false, reasons: [] }
        : deps.config.answerer === 'vote'
          ? {
              pass: vote !== null && !policy.killSwitch,
              reasons: policy.killSwitch
                ? ['kill_switch']
                : vote === null
                  ? ['vote_no_majority']
                  : [],
            }
          : deps.config.route === 'prefer-device'
            ? {
                pass: availability === 'available',
                reasons: availability === 'available' ? [] : ['nano_missing'],
              }
            : gate1({
                killSwitch: policy.killSwitch,
                availability,
                zombie: lane.zombie(),
                tooLong: !fit.ok,
                bankSize: await deps.examples.size(),
                // Bank warm-up is a learned-routing gate; ungated retrieval is the bank ablation.
                bankMin: deps.config.gates.trust ? policy.bankMinSize : 0,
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
    const cloud: { pending: Promise<CloudAnswer> | null } = { pending: null };
    const startCloud = () => {
      cloud.pending ??= callCloud(input, cloudRequest, policy, emit, live);
    };
    const escalate = (reasons: ReasonCode[]) => {
      if (route !== 'local' || overrides.length > 0 || deps.config.route === 'prefer-device')
        return;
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
      usesDevice && availability === 'available' && fit.ok
        ? await deviceTriageRequest(input.ticketId, fit.prompt, deps.hash)
        : null;
    // Plan 03-10 (ROUTE-08): the device prompt of a call that failed for a passing reason, for a
    // retried sample. Durable queue only, so Phase 2's sync path never keeps one.
    let retrySample: DevicePrompt | null = null;
    // A zombie holds the lane: the device is unavailable to this ticket, which escalates like any
    // other device failure (a no-op on cloud, prefer-device or override routes).
    const zombieHolds = (): null => {
      emit({
        type: 'device.unavailable',
        reason: 'nano_unavailable',
        detail: 'zombie',
        error: null,
      });
      escalate(['nano_unavailable']);
      return null;
    };
    const runDevice = async (): Promise<TriageAnswer | null> => {
      if (!usesDevice) return null;
      // Gate 1 read the lane before several awaits, so a zombie can appear after it (WR-02).
      if (lane.zombie()) return zombieHolds();
      if (availability !== 'available') {
        emit({
          type: 'device.unavailable',
          reason: 'nano_missing',
          detail: 'missing',
          error: probeError,
        });
        return null;
      }
      if (!fit.ok || deviceRequest === null) return null;
      const request = deviceRequest;
      const release = await lane.acquire('foreground');
      // The call ahead of this ticket turned zombie while it waited (WR-01). Waiting behind a live
      // call never counts against a ticket, since its watchdog starts at acquisition (D-41), but a
      // zombie's settle has no bound, so the ticket leaves the lane as one arriving now would.
      if (release === null) return zombieHolds();
      let abandoned = false;
      const timer = new AbortController();
      // Under the durable queue (the web app, where ratchet:nano is shared across pages) a call the
      // watchdog gives up on is aborted (code review WR-02): one still waiting for the lock in the
      // adapter stops, so Nano never runs it later for nobody, and the lane frees when it settles.
      // Phase 2's sync path passes no signal: an abandoned call keeps the lane until it truly
      // settles there, as its evidence was recorded.
      const giveUp = sharedStores() ? new AbortController() : null;
      // The watchdog runs from lane acquisition (D-41). The firebase-default baseline has none: the
      // SDK's PREFER_ON_DEVICE sets no on-device timeout, so it waits for its call however long
      // the call takes, and never leaves a zombie (T-02-36).
      const timeout =
        deps.config.route === 'prefer-device'
          ? null
          : deps.clock.sleep(TRIAGE_WATCHDOG_MS, timer.signal).then(
              () => {
                abandoned = true;
                giveUp?.abort();
                return null;
              },
              () => null,
            );
      let categoryMs: number | null = null;
      const stream = fieldStream('device', emit, (category, atMs) => {
        categoryMs = atMs;
        checkCategory(category);
      });
      emit({ type: 'device.started', promptHash: request.promptHash, examples: fit.used });
      const call = attempt(() =>
        deps.adapter.generate(request, {
          ...(giveUp === null ? {} : { signal: giveUp.signal }),
          onText: (delta, atMs) => {
            if (!abandoned) stream(delta, atMs);
          },
        }),
      );
      void call.then(release);
      const outcome = await (timeout === null ? call : Promise.race([timeout, call]));
      timer.abort();
      if (outcome === null) {
        state.sampleStatus = 'abandoned';
        lane.markZombie(call);
        emit({
          type: 'device.unavailable',
          reason: 'nano_unavailable',
          detail: 'watchdog',
          error: null,
        });
        escalate(['nano_unavailable']);
        return null;
      }
      if (!outcome.ok) {
        state.sampleStatus =
          captureError('device', outcome.error).name === 'AbortError' ? 'abandoned' : 'error';
        if (deps.jobs.durable === true && transientDeviceError(outcome.error))
          retrySample = { prompt: request.prompt, hash: request.promptHash, examples: fit.used };
        emit(
          failureEvent(
            'device',
            outcome.error,
            'triage',
            false,
            deps.config.route === 'prefer-device',
          ),
        );
        escalate(['nano_unavailable']);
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
      // On a cloud answer the agent may have decided while Nano still practiced (code review
      // WR-01): the decision teaches the sample now, as it would have had the sample come first.
      if (live() && state.finalized && state.decision !== null)
        await learnFrom(state, state.decision);
      return third.answer;
    };
    // Build the device request before starting either call to keep device-first ordering.
    const voteExample = examples
      .filter((example) => example.output.category === vote)
      .sort((a, b) => b.score - a.score)[0];
    const voteAnswer: TriageAnswer | null =
      voteExample === undefined
        ? null
        : {
            category: voteExample.output.category,
            urgency: voteExample.output.urgency,
            sentiment: voteExample.output.sentiment,
            order_id: '',
            product: '',
            customer_name: '',
            amount: '',
          };
    const device =
      deps.config.answerer === 'vote' && deps.config.route !== 'cloud-only'
        ? Promise.resolve(voteAnswer)
        : runDevice();
    // Let a free lane grant this turn; a queued device must not hold up the cloud.
    await Promise.resolve();
    if (route === 'cloud') startCloud();
    // On a local route an escalation wakes the cloud call immediately through the stream callback.
    // A primary cloud route can show its answer before the sample finishes.
    if (cloud.pending === null) await device;
    const cloudResult = cloud.pending === null ? null : await cloud.pending;
    const cloudAnswer = cloudResult?.answer ?? null;
    const localAnswer = cloudAnswer === null ? await device : null;
    const verified =
      first.pass &&
      (deps.config.answerer === 'vote' ||
        (state.gate2?.pass === true && state.gate3?.pass === true));
    const fallback =
      cloudResult === null
        ? localAnswer
        : state.gate3?.pass || deps.config.answerer === 'vote'
          ? localAnswer
          : null;
    if (cloudResult !== null && cloudAnswer === null && fallback === null) {
      route = 'deferred';
      emit({ type: 'routed', route, reasons: [cloudResult.reason] });
      if (cloudResult.retry) {
        await enqueue(state, 'cloud_triage');
      }
    }
    // Offline with no usable Nano, a ticket that may use the cloud waits on this device for the
    // connection instead of ending with no answer (D-15). A Local only ticket keeps its local
    // route and queues nothing (D-23). Durable queue only: Phase 2's sync queue never sees it.
    if (
      deps.jobs.durable === true &&
      cloudResult === null &&
      localAnswer === null &&
      !input.online &&
      !input.localOnly
    ) {
      route = 'deferred';
      emit({ type: 'routed', route, reasons: ['offline'] });
      await enqueue(state, 'cloud_triage');
    }
    const shown: Shown =
      cloudAnswer === null
        ? deviceShown(
            fallback,
            cloudResult === null && verified,
            deps.config.answerer === 'vote' ? 'vote' : 'on_device',
          )
        : { source: 'in_cloud', verified: true, answer: cloudAnswer };
    state.shown = shown.answer;
    const cue =
      deps.config.route === 'device-first' &&
      shown.answer !== null &&
      (shown.source === 'on_device' || shown.source === 'vote') &&
      needsCueCheck(cleaned, shown.answer.urgency);
    const reason = unavailableReason(state);
    let urgencyState: UrgencyState = !cue
      ? 'as_answered'
      : reason === null
        ? 'high_check_pending'
        : 'high_unverified';
    const answered = emit({ type: 'answer', ...shown, route, urgencyState });
    if (answered === null) {
      // Superseded before it could answer: the current revision answers the ticket, and this one
      // shows nothing and queues nothing.
      await device;
      return {
        ticketId: input.ticketId,
        route,
        source: 'none',
        verified: false,
        answer: null,
        urgencyState: 'as_answered',
        answerAt: null,
      };
    }
    state.urgencyState = urgencyState;
    // What was shown, and when, is recorded as it is shown: a draft started from the answer event
    // (plan 03-12) and a snapshot saved while a check is queued below both read it.
    state.answerAt = answered.at;
    state.source = shown.source;
    if (cue) {
      // Under the durable queue a check that cannot run yet waits for its chance, offline or behind
      // a cloud backoff, instead of announcing itself as skipped first (D-15, IN-03); only Local
      // only skips it. Phase 2's sync queue skips it offline and queues it behind a backoff.
      const durable = deps.jobs.durable === true;
      const queued = !input.localOnly && (durable || input.online);
      if (reason !== null && !(durable && queued))
        emit({ type: 'check.skipped', kind: 'cue', reason });
      if (queued) {
        if (durable && reason !== null) state.cueDeferred = true;
        // Preserve cue work under quota pressure; its current display is already fail-safe.
        if (!(await enqueue(state, 'cue'))) urgencyState = 'high_unverified';
      }
    }
    if (
      shown.source === 'on_device' &&
      route === 'local' &&
      !input.localOnly &&
      deps.config.shadow
    ) {
      if (verified) {
        const sample = deps.rng.next() < policy.shadowRate;
        if (sample && deps.clock.now() >= cloudHealth.shedShadowUntil)
          await enqueue(state, 'shadow');
      } else if (deps.jobs.durable === true && !input.online) {
        // D-43 (research A8): offline, an answer that failed the trust rules always gets a cloud
        // double-check on reconnect; a verified one stays sampled at the shadow rate above.
        await enqueue(state, 'shadow');
      }
    }
    // A cloud answer can show while Nano still practices on the ticket. Save what the agent sees
    // now, so another instance can finalize it if this page closes before the sample settles.
    if (cloudAnswer !== null) await save(state);
    await device;
    // ROUTE-08 (ROUTE-06's retry, deferred by Phase 2): Nano failed on this ticket for a passing
    // reason while the cloud answered it, so its practice sample is retried from the durable queue
    // when the lane is free, and the error never counts as a disagreement. A ticket waiting for
    // connection keeps 03-06's one cloud_triage job, and a Local only ticket keeps no job.
    if (retrySample !== null && !input.localOnly && shown.source === 'in_cloud') {
      state.devicePrompt = retrySample;
      // A sample the queue refused (Local only from another page, a queue error) never runs, so
      // its prompt, which carries other tickets' bank text, isn't kept (code review WR-03).
      if (!(await enqueue(state, 'device_sample'))) state.devicePrompt = null;
    }
    await save(state);
    return {
      ticketId: input.ticketId,
      route,
      ...shown,
      urgencyState,
      answerAt: answered.at,
    };
  }

  // Whether this state is still the ticket's latest triage revision.
  function current(state: TicketState): boolean {
    return states.get(state.input.ticketId) === state;
  }

  // Connectivity when work runs (D-15). Phase 2's rigs and the lab pass no connectivity, so they
  // read the ticket's triage-time `online` exactly as before.
  function connected(ticket: TriageInput): boolean {
    return deps.connectivity?.() ?? ticket.online;
  }

  // Plan 03-13 (D-23, T-03-40): Local only is sticky across instances. Under the durable queue
  // another instance (the side panel, another tab) may have turned it on since this one read the
  // ticket, so the saved snapshot is read again before anything here could send the ticket's text
  // or queue work for it; once seen, the flag sticks to this instance's state too (the input object
  // the state's calls share). Phase 2's sync queue has one instance: its call sites read nothing and
  // await nothing more than before (D-07), so every check short-circuits on `sharedStores()`.
  function sharedStores(): boolean {
    return deps.jobs.durable === true;
  }
  async function savedLocalOnly(ticket: TriageInput): Promise<boolean> {
    if (ticket.localOnly) return true;
    const saved = await deps.tickets.loadState(ticket.ticketId);
    if (saved?.input.localOnly === true) ticket.localOnly = true;
    return ticket.localOnly;
  }

  function unavailableReason(state: TicketState): ReasonCode | null {
    if (state.input.localOnly) return 'local_only';
    if (!state.input.online) return 'offline';
    return deps.clock.now() < cloudHealth.blockedUntil ? 'cloud_unavailable' : null;
  }

  function setUrgency(state: TicketState, urgencyState: UrgencyState): void {
    state.urgencyState = urgencyState;
    state.emit({ type: 'urgency.state', state: urgencyState });
  }

  async function enqueue(state: TicketState, kind: JobSpec['kind']): Promise<boolean> {
    // Work belongs to the ticket's current revision; a superseded one queues nothing (WR-04).
    if (!current(state)) return false;
    // A Local only ticket gets no work at all (D-23), however it became Local only.
    if (state.input.localOnly || (sharedStores() && (await savedLocalOnly(state.input)))) {
      return refuseLocalOnly(state, kind);
    }
    const id = `${state.input.ticketId}:${kind}`;
    const previous = pending.get(id);
    if (previous !== undefined && current(previous.state)) {
      // This revision already holds a token for this work; a second one would run it twice.
      if (kind === 'cue') setUrgency(state, 'high_unverified');
      return false;
    }
    // An older revision's token can no longer run anything (runJob drops an inactive state), so
    // the current revision takes over the ticket's slot for this kind and queues its own token.
    // Delivering the old token later finds the new entry's notBefore and leaves it alone (WR-05).
    // A token is due when the job can first succeed: after the router's own backoff, when one is
    // open and will close (WR-06). A 402's lasting block leaves it due now, to fail at once.
    const now = deps.clock.now();
    const until = cloudHealth.blockedUntil;
    const durable = deps.jobs.durable === true;
    // A durable job carries the revision it belongs to and its lane, so any router instance can
    // tell a stale token from a live one (plan 03-06). Phase 2's sync queue gets its own shape.
    const job: JobSpec = {
      id,
      ticketId: state.input.ticketId,
      kind,
      // A device job never waits out a cloud backoff (plan 03-10).
      notBefore: kind === 'device_sample' || !Number.isFinite(until) ? now : Math.max(now, until),
      ...(durable
        ? { revision: state.revision, lane: kind === 'device_sample' ? 'device' : 'cloud' }
        : {}),
    };
    pending.set(id, { state, job });
    // The snapshot lands before the job, so an instance that later claims the job can rehydrate the
    // revision it belongs to (D-13, D-14).
    await save(state);
    if (durable) {
      // Local only may have landed while the snapshot was written: then no row is queued.
      if (await savedLocalOnly(state.input)) {
        if (pending.get(id)?.job === job) pending.delete(id);
        return refuseLocalOnly(state, kind);
      }
      try {
        await deps.jobs.enqueue(job);
      } catch (error) {
        // The job never reached the durable queue, so its check cannot run: say so, and keep the
        // urgency fail-safe, instead of leaving a check pending that nothing will ever run.
        if (pending.get(id)?.job === job) pending.delete(id);
        if (kind === 'cue') state.cueDeferred = false;
        if (current(state)) {
          state.emit({
            type: 'error.bug',
            where: 'jobs.enqueue',
            error: captureError('device', error),
          });
          if (kind === 'cue') setUrgency(state, 'high_unverified');
        }
        return false;
      }
    } else {
      await deps.jobs.enqueue(job);
    }
    // A row queued just as Local only landed is deleted at claim and cancelled when run (D-14):
    // it is never announced as queued.
    if (state.input.localOnly) return refuseLocalOnly(state, kind);
    if (current(state)) state.emit({ type: 'check.queued', kind });
    return true;
  }

  // Work refused because the ticket is Local only: an urgency check that can't run leaves the
  // urgency high, unverified (fail-safe, D-15); nothing else is said.
  function refuseLocalOnly(state: TicketState, kind: JobSpec['kind']): false {
    if (kind === 'cue' && current(state) && state.urgencyState === 'high_check_pending') {
      setUrgency(state, 'high_unverified');
    }
    return false;
  }

  function callCloud(
    ticket: TriageInput,
    request: ModelRequest,
    policy: EffectivePolicy,
    emit: Send,
    active: () => boolean,
  ): Promise<CloudAnswer> {
    return requestCloud(ticket, request, policy, emit, 'triage', false, parseCloudTriage, active);
  }

  async function requestCloud<T>(
    ticket: TriageInput,
    request: ModelRequest,
    policy: EffectivePolicy,
    emit: Send,
    kind: SendKind,
    forCheck: boolean,
    parse: (text: string) => T | null,
    active: () => boolean = () => true,
    // Called once the request is about to go out: after every check that can stop it and after
    // the write-ahead entry, right before cloud.send. A queued check starts here (plan 03-06).
    onStart?: () => void,
  ): Promise<CloudAnswer<T>> {
    const unavailable: CloudAnswer<T> = {
      answer: null,
      reason: 'cloud_unavailable',
      retry: cloudHealth.retry,
    };
    if (ticket.localOnly || (sharedStores() && (await savedLocalOnly(ticket)))) {
      return { ...unavailable, retry: false };
    }
    const permit = permitCloud(ticket, kind);
    if (permit === null) return { ...unavailable, retry: false };
    // Connectivity as it is now, not when the ticket was triaged or the job queued (D-15).
    if (!connected(ticket) || !active()) return unavailable;
    if (deps.clock.now() < cloudHealth.blockedUntil) {
      emit({ type: 'cloud.unavailable', kind, error: null });
      return unavailable;
    }
    // Write-ahead (Pattern 3): the send log holds the entry before the request goes out, so a
    // timeout or a failed call still reads as sent.
    await deps.tickets.appendSend({
      ticketId: ticket.ticketId,
      kind,
      at: deps.clock.now(),
      promptHash: request.promptHash,
    });
    // The permit is checked again after the asynchronous write-ahead boundary. A newer
    // revision, a final decision or Local only from any instance can cancel a queued call while
    // storage is pending.
    if (
      !active() ||
      (sharedStores() && (await savedLocalOnly(ticket))) ||
      permitCloud(ticket, kind) === null
    ) {
      return unavailable;
    }
    onStart?.();
    emit({ type: 'cloud.send', kind, promptHash: request.promptHash });
    const controller = new AbortController();
    const timer = new AbortController();
    let timedOut = false;
    const timeout = deps.clock.sleep(policy.cloudDeadlineMs, timer.signal).then(
      () => {
        timedOut = true;
        controller.abort();
        return null;
      },
      () => null,
    );
    const stream = fieldStream('cloud', emit);
    const call = attempt(() =>
      deps.adapter.generate(request, {
        permit,
        signal: controller.signal,
        onText: (delta, atMs) => {
          if (!timedOut && active() && !forCheck) stream(delta, atMs);
        },
      }),
    );
    const outcome = await Promise.race([timeout, call]);
    timer.abort();
    if (!active()) return unavailable;
    if (outcome === null) {
      emit({ type: 'cloud.timeout', kind, deadlineMs: policy.cloudDeadlineMs });
      return { answer: null, reason: 'cloud_timeout', retry: true };
    }
    if (!outcome.ok) {
      const result = classifyError(captureError('cloud', outcome.error), {
        superseded: false,
        forCheck,
      });
      rememberFailure(result);
      emit(failureEvent('cloud', outcome.error, kind, forCheck));
      return { ...unavailable, retry: result.retry };
    }
    const parsed = parse(outcome.value.text);
    if (parsed === null || outcome.value.finishReason === 'MAX_TOKENS') {
      const error = new ModelCallError({
        tier: 'cloud',
        name: 'CloudOutputError',
        code: outcome.value.finishReason === 'MAX_TOKENS' ? 'max-tokens' : 'unparseable',
        message: 'Cloud output is incomplete or invalid',
      });
      rememberFailure(classifyError(error.captured, { superseded: false, forCheck }));
      emit(failureEvent('cloud', error, kind, forCheck));
      return unavailable;
    }
    emit({ type: 'cloud.done', kind, latencyMs: outcome.value.latencyMs });
    return { ...unavailable, answer: parsed };
  }

  function finalize(ticketId: string, decision: FinalizeDecision, sink: EventSink): Promise<void> {
    return working(ticketId, () => finalizeTicket(ticketId, decision, sink));
  }

  async function finalizeTicket(
    ticketId: string,
    decision: FinalizeDecision,
    sink: EventSink,
  ): Promise<void> {
    let state = states.get(ticketId);
    if (state === undefined) {
      // Another instance triaged it (another tab, the panel before it closed): its snapshot holds
      // everything finalize reads. Without one, nothing was triaged under this ID, so there is no
      // cleaned text to learn from.
      const snapshot = await deps.tickets.loadState(ticketId);
      if (snapshot === undefined) return;
      state = states.get(ticketId) ?? rehydrate(snapshot, sink);
    }
    state.sink = sink;
    const outcomes = outcomesOf(state, decision);
    if (!outcomes.record) return;
    // The sample as the agent decided: one that completes later learns then (code review WR-01).
    const sampled = sampleCompleted(state);
    state.finalized = true;
    state.label = { ...decision.label };
    state.decision = { ...decision, label: { ...decision.label } };
    state.emit({ type: 'finalized', reason: decision.reason, label: decision.label });
    if (
      decision.reason === 'confirmed' ||
      (decision.reason === 'corrected' && decision.urgencyChanged)
    ) {
      setUrgency(state, 'agent_confirmed');
    } else if (state.urgencyState === 'high_check_pending') {
      setUrgency(state, 'high_unverified');
    }
    await teachTrust(state, decision, outcomes);
    const previous = await deps.examples.byTicketId(ticketId);
    // A ticket whose text this device removed after review (D-13, plan 03-10) keeps its example's
    // text when it is reviewed again; with no example left there is nothing to learn from, so none
    // is added with empty text.
    const cleaned = state.cleaned !== '' ? state.cleaned : (previous?.inputText ?? '');
    if (cleaned !== '') {
      const entry = bankEntryFor({
        ticketId,
        cleaned,
        label: decision.label,
        source:
          decision.reason === 'corrected'
            ? 'agent'
            : state.source === 'in_cloud'
              ? 'cloud'
              : 'device',
        at: decision.at,
        flagged: state.flagged,
        previous,
        version: deps.versionKeys.triage,
      });
      await deps.examples.upsert(entry);
      state.emit({
        type: 'bank.changed',
        op: 'upsert',
        exampleTicketId: ticketId,
        excluded: entry.excluded,
      });
    }
    if (sampled) await recordSampleUse(state, decision);
    await save(state);
  }

  // What a final decision teaches from the sample (D-11, TRUST-02): each field group's trust, under
  // the ticket's own outcome, which a later one replaces.
  function outcomesOf(state: TicketState, decision: FinalizeDecision) {
    return finalizeOutcomes({
      ...decision,
      answerAt: state.answerAt,
      voteAgreed: state.gate2?.voteAgreed ?? !deps.config.gates.vote,
      sampleStatus: state.sampleStatus,
      deviceCategory: state.deviceCategory,
      gate3Passed: state.gate3?.pass ?? false,
      deviceAnswer: state.deviceAnswer,
    });
  }

  function sampleCompleted(state: TicketState): boolean {
    return state.sampleStatus === 'completed' && state.deviceAnswer !== null;
  }

  async function teachTrust(
    state: TicketState,
    decision: FinalizeDecision,
    outcomes: ReturnType<typeof outcomesOf>,
  ): Promise<void> {
    for (const group of ['triage', 'urgency'] as const) {
      const agree = outcomes[group];
      if (agree === null || state.deviceCategory === null) continue;
      const versionKey = deps.versionKeys[group];
      const snapshot = await deps.trust.apply(group, versionKey, {
        ticketId: state.input.ticketId,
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
  }

  // The bank examples the sample used, counted as agreeing with the decision or not; one this
  // pushes past the auto-exclude line is said once.
  async function recordSampleUse(state: TicketState, decision: FinalizeDecision): Promise<void> {
    if (state.deviceAnswer === null) return;
    // A revised retrieved set can also change the counters of examples no longer in this set.
    const prior = await deps.examples.all();
    const alreadyExcluded = new Set(prior.filter((e) => e.excluded).map((e) => e.ticketId));
    const updated = await deps.examples.recordUse(
      state.exampleIds,
      triageAgrees(state.deviceAnswer, decision.label),
      state.input.ticketId,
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

  // A sample that completed after the agent's decision (code review WR-01): what the decision
  // teaches from it, as finalize would have taught it had the sample come first.
  async function learnFrom(state: TicketState, decision: FinalizeDecision): Promise<void> {
    await teachTrust(state, decision, outcomesOf(state, decision));
    if (sampleCompleted(state)) await recordSampleUse(state, decision);
  }

  async function laneIdle(): Promise<void> {
    if (!lane.busy()) return;
    // A background request is never refused, so this waits for the lane's true settlement.
    const release = await lane.acquire('background');
    release?.();
  }
  async function runJob(job: JobSpec, sink: EventSink): Promise<JobDisposition> {
    // Phase 2's sync queue never schedules a sample (D-07): a delivery there is a bug. The durable
    // queue runs it as a retried trust sample (plan 03-10).
    if (job.kind === 'device_sample' && deps.jobs.durable !== true) {
      (states.get(job.ticketId)?.emit ?? createEmitter(job.ticketId, deps.clock, sink))({
        type: 'error.bug',
        where: 'runJob:device_sample',
        error: {
          tier: 'device',
          name: 'Bug',
          message: 'device_sample is not scheduled in Phase 2',
        },
      });
      return DONE;
    }
    return deps.jobs.durable === true ? runDurable(job, sink) : runToken(job, sink);
  }

  // Phase 2's sync queue: the token this instance queued, consumed once, sleeping through its own
  // backoff (D-07: the lab and the golden digest run this path unchanged).
  async function runToken(job: JobSpec, sink: EventSink): Promise<JobDisposition> {
    const work = pending.get(job.id);
    if (
      work === undefined ||
      work.job.kind !== job.kind ||
      work.job.ticketId !== job.ticketId ||
      work.job.notBefore !== job.notBefore
    )
      return CANCELLED;
    pending.delete(job.id); // One consumer even when the same token is delivered concurrently.
    const state = work.state;
    const active = () => states.get(job.ticketId) === state && !state.finalized;
    if (!active()) return CANCELLED;
    state.sink = sink;
    if (job.notBefore > deps.clock.now()) await deps.clock.sleep(job.notBefore - deps.clock.now());
    if (!active()) return CANCELLED;
    // A backoff that will close only delays the job, even one opened after the job was queued or
    // extended while it waited: it waits for the window to end instead of failing inside it
    // (WR-06). Local-only, offline and a 402's lasting block still fail it below.
    while (
      unavailableReason(state) === 'cloud_unavailable' &&
      Number.isFinite(cloudHealth.blockedUntil)
    ) {
      await deps.clock.sleep(cloudHealth.blockedUntil - deps.clock.now());
      if (!active()) return CANCELLED;
    }
    const reason = unavailableReason(state);
    if (reason !== null) {
      checkFailed(state, job, active, reason);
      return DONE;
    }
    const result = await checkCall(state, job, active);
    if (!active()) return CANCELLED;
    if (result.answer === null) {
      checkFailed(state, job, active, result.reason);
      return DONE;
    }
    applyCheck(state, job, result.answer);
    return DONE;
  }

  // The durable queue's tokens (D-14): in flight per token, so a token delivered twice at once runs
  // once, and finished per token, so a later delivery finds nothing left to do (02-13, T-03-19).
  const inflight = new Map<string, Promise<JobDisposition>>();
  const finished = new Map<string, JobDisposition>();

  function runDurable(job: JobSpec, sink: EventSink): Promise<JobDisposition> {
    const token = `${job.id}@${job.revision ?? '-'}`;
    const known = finished.get(token) ?? null;
    if (known !== null) return Promise.resolve(known);
    const running = inflight.get(token);
    if (running !== undefined) return running;
    const run = working(job.ticketId, () => durableRun(job, sink))
      .then((disposition) => {
        if (disposition.kind === 'done' || disposition.kind === 'cancelled')
          finished.set(token, disposition);
        return disposition;
      })
      .finally(() => inflight.delete(token));
    inflight.set(token, run);
    return run;
  }

  // The state a durable job belongs to: this instance's, when it holds the job's revision, else
  // the snapshot that revision saved (another page queued the job, or this page reloaded). A job
  // for any other revision is stale. A token without a revision is only ever this instance's own.
  async function jobState(job: JobSpec, sink: EventSink): Promise<TicketState | null> {
    const { revision } = job;
    const held = states.get(job.ticketId);
    if (revision === undefined) {
      const work = pending.get(job.id);
      return work !== undefined && work.state === held ? held : null;
    }
    if (held !== undefined && held.revision >= revision)
      return held.revision === revision ? held : null;
    const snapshot = await deps.tickets.loadState(job.ticketId);
    if (snapshot === undefined || snapshot.revision !== revision) return null;
    const again = states.get(job.ticketId);
    if (again !== undefined && again.revision >= revision)
      return again.revision === revision ? again : null;
    return rehydrate(snapshot, sink);
  }

  async function durableRun(job: JobSpec, sink: EventSink): Promise<JobDisposition> {
    const state = await jobState(job, sink);
    if (state === null) return CANCELLED;
    const active = () => states.get(job.ticketId) === state && !state.finalized;
    if (!active()) return CANCELLED;
    state.sink = sink;
    // A job that ends gives up this instance's token for it; a retried sample that ends gives up
    // its device prompt too, since no job will rebuild the request from it (code review WR-03).
    const end = async (disposition: JobDisposition): Promise<JobDisposition> => {
      if (disposition.kind === 'done' || disposition.kind === 'cancelled') {
        if (pending.get(job.id)?.state === state) pending.delete(job.id);
        if (job.kind === 'device_sample') state.devicePrompt = null;
      }
      await save(state);
      return disposition;
    };
    // A job of a ticket that is Local only now never runs (D-23, plan 03-13): Local only turned on
    // after it was queued cancels it, without a word, whichever instance runs it. The queue deletes
    // such a row at claim; this holds for a row claimed just before.
    if (await savedLocalOnly(state.input)) return end(CANCELLED);
    // A retried trust sample runs on the device, offline too, and sends nothing anywhere.
    if (job.kind === 'device_sample') return end(await sampleRun(state, job, active));
    // Connectivity is read now, not when the job was queued (D-15): offline, the job waits for
    // connection and says nothing.
    if (!connected(state.input)) return BLOCKED;
    // A check already answered stays answered: one result per check (T-03-19).
    if (
      job.kind === 'cue' &&
      (state.urgencyState === 'raised_after_check' || state.urgencyState === 'kept_after_check')
    )
      return end(DONE);
    // A cloud backoff that will close only delays the job: it is due again when the window ends,
    // instead of sleeping through it here and outliving its lease (WR-06, research P3).
    if (deps.clock.now() < cloudHealth.blockedUntil) {
      if (Number.isFinite(cloudHealth.blockedUntil))
        return { kind: 'retry', notBefore: cloudHealth.blockedUntil };
      checkFailed(state, job, active, 'cloud_unavailable');
      return end(DONE);
    }
    let started = false;
    const result = await checkCall(state, job, active, () => {
      started = true;
      // The queued urgency check starts: the chip says so until its answer lands (W13).
      if (job.kind === 'cue' && state.urgencyState !== 'high_check_pending')
        setUrgency(state, 'high_check_pending');
    });
    if (!active()) return end(CANCELLED);
    if (result.answer === null) {
      // Connectivity went before anything was sent: nothing happened, so nothing is said.
      if (!started && !connected(state.input)) return BLOCKED;
      checkFailed(state, job, active, result.reason);
      if (!result.retry) return end(DONE);
      const until = cloudHealth.blockedUntil;
      const now = deps.clock.now();
      return end({ kind: 'retry', notBefore: Number.isFinite(until) ? Math.max(now, until) : now });
    }
    applyCheck(state, job, result.answer);
    return end(DONE);
  }

  // device_sample (plan 03-10; ROUTE-08, ROUTE-06, D-14): the retry of a trust sample a transient
  // device error interrupted. It rebuilds the triage's own device request from the state and runs
  // it in the lane's background class with io.background, so the adapter takes the device model
  // only if no other context holds it; a busy lane or lock is a retry, never a disagreement. The
  // call has the triage watchdog from acquisition (D-41). On success the sample, its category and
  // gates 2 and 3 are recorded, so a later Confirm or correction teaches trust as if Nano had
  // answered in time; the answer the agent sees never changes. It stops after SAMPLE_MAX_ATTEMPTS
  // runs or SAMPLE_MAX_AGE_MS after it was queued.
  async function sampleRun(
    state: TicketState,
    job: JobSpec,
    active: () => boolean,
  ): Promise<JobDisposition> {
    const now = deps.clock.now();
    if (
      (job.attempts ?? 0) >= SAMPLE_MAX_ATTEMPTS ||
      now - (job.createdAt ?? now) >= SAMPLE_MAX_AGE_MS
    )
      return CANCELLED;
    if (state.sampleStatus === 'completed') return DONE;
    const saved = state.devicePrompt;
    if (saved === null || saved.prompt === '') return CANCELLED;
    const request = await deviceTriageRequest(job.ticketId, saved.prompt, deps.hash);
    if (request.promptHash !== saved.hash || !active()) return CANCELLED;
    const later = (): JobDisposition => ({ kind: 'retry', notBefore: deps.clock.now() });
    // A foreground ticket waiting for the lane, or holding it, goes first; so does a zombie's hold.
    if (lane.busy() || lane.zombie()) return later();
    const release = await lane.acquire('background');
    if (release === null) return later();
    const emit = (body: TicketEventBody): TicketEvent | null =>
      active() ? state.emit(body) : null;
    // device.started is said once the call has run: a call refused for a held lock said nothing.
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      emit({ type: 'device.started', promptHash: request.promptHash, examples: saved.examples });
    };
    const checkCategory = (category: Category) => {
      if (state.gate2 !== null && state.deviceCategory === category) return;
      state.deviceCategory = category;
      // As at triage: the vote and the demotions the route was decided on.
      const second = gate2({
        category,
        vote: state.vote,
        demoted: state.trustAtRouting?.demoted ?? [],
        config: deps.config,
      });
      state.gate2 = second;
      emit({ type: 'gate', gate: 2, pass: second.pass, reasons: second.reasons });
    };
    let abandoned = false;
    let categoryMs: number | null = null;
    const stream = fieldStream('device', emit, (category, atMs) => {
      categoryMs = atMs;
      checkCategory(category);
    });
    const timer = new AbortController();
    const timeout = deps.clock.sleep(TRIAGE_WATCHDOG_MS, timer.signal).then(
      () => {
        abandoned = true;
        return null;
      },
      () => null,
    );
    const call = attempt(() =>
      deps.adapter.generate(request, {
        background: true,
        onText: (delta, atMs) => {
          if (abandoned) return;
          start();
          stream(delta, atMs);
        },
      }),
    );
    void call.then(release);
    const outcome = await Promise.race([timeout, call]);
    timer.abort();
    if (outcome === null) {
      lane.markZombie(call);
      start();
      emit({
        type: 'device.unavailable',
        reason: 'nano_unavailable',
        detail: 'watchdog',
        error: null,
      });
      return later();
    }
    if (!outcome.ok) {
      // Another context holds the device model: nothing ran, so nothing is said.
      if (captureError('device', outcome.error).name === LANE_BUSY) return later();
      start();
      const failure = failureEvent('device', outcome.error);
      emit(failure);
      if (failure.type === 'error.bug') return DONE;
      return failure.type === 'device.unavailable' && failure.reason === 'nano_missing'
        ? CANCELLED
        : later();
    }
    if (!active()) return CANCELLED;
    start();
    state.sampleStatus = 'completed';
    emit({
      type: 'device.done',
      latencyMs: outcome.value.latencyMs,
      firstTextMs: outcome.value.firstTextMs,
      categoryMs,
    });
    const third = gate3(outcome.value.text, state.cleaned, deps.config);
    if (third.answer !== null) checkCategory(third.answer.category);
    state.gate3 = third;
    state.deviceAnswer = third.answer;
    emit({ type: 'gate', gate: 3, pass: third.pass, reasons: third.reasons });
    return DONE;
  }

  // One cloud call for a queued job: the urgency check for a cue, a cloud triage otherwise.
  async function checkCall(
    state: TicketState,
    job: JobSpec,
    active: () => boolean,
    onStart?: () => void,
  ): Promise<CloudAnswer<TriageAnswer | Urgency>> {
    const { emit, policy, input } = state;
    if (job.kind === 'cue') {
      const request = await cueCheckRequest(job.ticketId, state.cleaned, policy, deps.hash);
      return requestCloud<TriageAnswer | Urgency>(
        input,
        request,
        policy,
        emit,
        'cue',
        true,
        parseUrgency,
        active,
        onStart,
      );
    }
    const request = await cloudTriageRequest(job.ticketId, state.cleaned, policy, deps.hash);
    return requestCloud<TriageAnswer | Urgency>(
      input,
      request,
      policy,
      emit,
      job.kind === 'shadow' ? 'shadow' : 'triage',
      true,
      parseCloudTriage,
      active,
      onStart,
    );
  }

  function checkFailed(
    state: TicketState,
    job: JobSpec,
    active: () => boolean,
    why: ReasonCode,
  ): void {
    if (!active()) return;
    state.emit({ type: 'check.failed', kind: job.kind, reason: why });
    if (job.kind === 'cue') setUrgency(state, 'high_unverified');
  }

  // A check's answer reduced into the ticket: a cue result moves the urgency only upward or keeps
  // it, a double-check reports whether the cloud agrees, a deferred triage answers the ticket.
  function applyCheck(state: TicketState, job: JobSpec, answer: TriageAnswer | Urgency): void {
    const { emit } = state;
    if (typeof answer === 'string') {
      emit({
        type: 'check.done',
        kind: 'cue',
        result: answer === 'high' ? 'changed' : 'same',
        answer: null,
        urgency: answer,
      });
      setUrgency(state, answer === 'high' ? 'raised_after_check' : 'kept_after_check');
      return;
    }
    if (job.kind === 'shadow') {
      const same =
        state.shown !== null &&
        triageAgrees(state.shown, answer) &&
        state.shown.urgency === answer.urgency;
      emit({
        type: 'check.done',
        kind: 'shadow',
        result: same ? 'same' : 'changed',
        answer,
        urgency: null,
      });
      return;
    }
    state.source = 'in_cloud';
    state.shown = answer;
    state.answerAt = emit({
      type: 'answer',
      source: 'in_cloud',
      verified: true,
      route: 'cloud',
      answer,
      urgencyState: 'as_answered',
    }).at;
  }

  function health(): RouterHealth {
    return {
      blockedUntil: cloudHealth.blockedUntil,
      retry: cloudHealth.retry,
      shedShadowUntil: cloudHealth.shedShadowUntil,
      deviceZombie: lane.zombie(),
    };
  }
  // The warm-up (D-16, ROUTE-09): the adapter's one tiny on-device call, which loads Gemini Nano
  // before the agent's first ticket. It holds the lane in the background class, so a ticket that
  // arrives meanwhile waits behind it, and the wait is never charged to the ticket: its watchdog
  // starts when it gets the lane (D-41). It is bounded as a triage call is: one that hasn't settled
  // by the watchdog turns the lane zombie, so the tickets waiting behind it are refused and go on to
  // the cloud instead of waiting on a call with no bound (WR-01); the lane frees when it settles.
  async function warm(): Promise<{ latencyMs: number } | null> {
    if (deps.adapter.warm === undefined || lane.busy() || lane.zombie()) return null;
    const release = await lane.acquire('background');
    if (release === null) return null;
    const timer = new AbortController();
    const timeout = deps.clock.sleep(TRIAGE_WATCHDOG_MS, timer.signal).then(
      () => 'abandoned' as const,
      () => null,
    );
    const call = attempt(async () => (await deps.adapter.warm?.()) ?? null);
    void call.then(release);
    const outcome = await Promise.race([timeout, call]);
    timer.abort();
    if (outcome === 'abandoned') {
      lane.markZombie(call);
      return null;
    }
    // A warm-up that failed or didn't run is no answer and teaches nothing: the first ticket is
    // simply the cold call.
    if (outcome === null || !outcome.ok || outcome.value === null) return null;
    return { latencyMs: outcome.value.latencyMs };
  }

  // The state a draft call or makeLocalOnly works on: this instance's, or the ticket's snapshot
  // rebuilt when this instance holds none (another tab drafted it, or the panel reopened; D-13).
  async function draftState(ticketId: string, sink: EventSink): Promise<TicketState | null> {
    let state = states.get(ticketId);
    if (state === undefined) {
      const snapshot = await deps.tickets.loadState(ticketId);
      if (snapshot === undefined) return null;
      state = states.get(ticketId) ?? rehydrate(snapshot, sink);
    }
    state.sink = sink;
    return state;
  }

  // The draft reply (D-08, D-09): routed as the triage was answered. A device answer drafts on the
  // device lane's draft class, after any triage waiting for the lane and before background work; a
  // cloud answer drafts in the cloud under a draft permit, written ahead to the ledger. One draft
  // runs per revision at a time; the automatic one runs once.
  function draft(ticketId: string, request: { reason: DraftReason }, sink: EventSink) {
    return working(ticketId, async () => {
      const state = await draftState(ticketId, sink);
      // A ticket with nothing shown has nothing to reply to, and one whose text this device
      // removed after review has nothing to draft from.
      if (state === null || state.drafting || state.shown === null || state.cleaned === '') return;
      if (request.reason === 'auto' && state.draft !== null) return;
      state.drafting = true;
      try {
        await runDraft(state, request.reason, state.label ?? state.shown);
      } finally {
        state.drafting = false;
      }
    });
  }

  async function runDraft(
    state: TicketState,
    reason: DraftReason,
    label: TriageAnswer,
  ): Promise<void> {
    // A newer triage of the ticket supersedes this draft: its calls may run on, but it says nothing
    // more and saves nothing.
    const live = () => current(state);
    const emit = (body: TicketEventBody): TicketEvent | null => (live() ? state.emit(body) : null);
    const prompt = buildDraftPrompt(
      { text: state.cleaned, nonce: await nonceOf(state.cleaned, deps.hash) },
      label,
      missingDetails(label),
    );
    // Local only another instance turned on since counts here too (plan 03-13).
    if (sharedStores()) await savedLocalOnly(state.input);
    const block = draftCloudBlock(state);
    if (reason === 'regenerate') {
      // Regenerate always uses the cloud (D-09): refused, with nothing written, where the ticket's
      // text can't leave the device. It is the agent's miss for the draft it replaces (D-11).
      if (block !== null) {
        emit({ type: 'draft.unavailable', reason: block, error: null });
        return;
      }
      await recordDraftOutcome(state, {
        action: 'regenerated',
        finalText: '',
        at: deps.clock.now(),
      });
      state.regenerations += 1;
      if (state.draft !== null)
        state.draft = { ...state.draft, regenerations: state.regenerations };
      if (emit({ type: 'draft.regenerate' }) === null) return;
      await save(state);
      await cloudDraft(state, reason, prompt, emit, live);
      return;
    }
    // Offline or Local only, the draft runs on the device only; otherwise it follows the answer.
    const onDevice =
      reason !== 'fallback' &&
      (block !== null || state.source === 'on_device' || state.source === 'vote');
    if (!onDevice) {
      await cloudDraft(state, reason, prompt, emit, live);
      return;
    }
    if (!draftFitsDevice(prompt)) {
      if (block !== null) {
        emit({ type: 'draft.unavailable', reason: 'too_long_for_device', error: null });
        return;
      }
      // Too long for Nano's draft limit: the cloud drafts it, under the reason it was asked for.
      await cloudDraft(state, reason, prompt, emit, live);
      return;
    }
    await deviceDraft(state, reason, prompt, emit, live);
  }

  // A device draft: the probe, then the lane's draft class, then one call with the draft watchdog
  // from acquisition (D-42), abandoned with triage's semantics: the lane is held as a zombie until
  // the call settles.
  async function deviceDraft(
    state: TicketState,
    reason: DraftReason,
    prompt: string,
    emit: DraftEmit,
    live: () => boolean,
  ): Promise<void> {
    const request = await draftRequest(
      state.input.ticketId,
      'device',
      prompt,
      state.policy,
      deps.hash,
    );
    // Nano couldn't draft it: the cloud does, labeled, when the ticket may use the cloud now
    // (D-09); offline or Local only, the draft is unavailable on this device, never the cloud.
    const failed = async (error: CapturedError | null): Promise<void> => {
      const block = draftCloudBlock(state);
      if (block !== null) {
        emit({ type: 'draft.unavailable', reason: block, error });
        return;
      }
      await cloudDraft(state, 'fallback', prompt, emit, live);
    };
    if (lane.zombie()) return failed(null);
    let availability: Availability = 'unavailable';
    let probeError: CapturedError | null = null;
    try {
      availability = await deps.adapter.availability();
    } catch (error) {
      probeError = captureError('device', error);
    }
    // Never a call to a model that isn't here: on a downloadable one it would start a download.
    if (availability !== 'available') return failed(probeError);
    // A call ahead may have turned zombie during the probe (code review IN-03): nothing was waiting
    // then to be refused, so the draft never queues behind its unbounded settle.
    if (lane.zombie()) return failed(null);
    const release = await lane.acquire('draft');
    // The call ahead turned zombie while this waited (plan 03-10): a draft never waits on its
    // unbounded settle.
    if (release === null) return failed(null);
    if (!live()) {
      release();
      return;
    }
    let abandoned = false;
    const timer = new AbortController();
    const timeout = deps.clock.sleep(DRAFT_WATCHDOG_MS, timer.signal).then(
      () => {
        abandoned = true;
        return null;
      },
      () => null,
    );
    emit({ type: 'draft.started', tier: 'device', reason, promptHash: request.promptHash });
    const call = attempt(() =>
      deps.adapter.generate(request, {
        onText: (delta) => {
          if (!abandoned) emit({ type: 'draft.delta', text: delta });
        },
      }),
    );
    void call.then(release);
    const outcome = await Promise.race([timeout, call]);
    timer.abort();
    if (outcome === null) {
      lane.markZombie(call);
      return failed(null);
    }
    if (!outcome.ok) {
      // A bug row (D-41) is said as one, as triage says it, and the draft still falls back.
      const failure = failureEvent('device', outcome.error);
      if (failure.type === 'error.bug') {
        emit({ type: 'error.bug', error: failure.error, where: 'draft:device.generate' });
      }
      return failed(captureError('device', outcome.error));
    }
    if (outcome.value.text.trim() === '') return failed(emptyDraft('device').captured);
    await finishDraft(state, emit, 'device', reason, request.promptHash, outcome.value);
  }

  // Why the cloud can't take this ticket's draft now, or null when it can.
  function draftCloudBlock(state: TicketState): ReasonCode | null {
    if (state.input.localOnly) return 'local_only';
    if (!connected(state.input)) return 'offline';
    return null;
  }

  // A cloud draft (D-09): requestCloud's rules with its own deadlines and no JSON parse. The permit
  // of kind draft, connectivity as it is now, the router's backoff, the write-ahead ledger entry,
  // the permit again after that write, then the request with a first-text and a total deadline
  // (D-42). requestCloud's triage path is not used, so no triage call changes.
  //
  // A stall, a send with no text by DRAFT_CLOUD_FIRST_TEXT_MS, is sent once more, as the `retry`: on
  // the deployed app about 1 in 5 cloud calls stalled for 8 s or more, and the same request sent
  // again answered in about 2.5 s (Phase 4 close). The second send makes every check the first did
  // and is written ahead like it. The draft says nothing between the two sends, so the card keeps
  // drafting. A draft that had begun to stream, a call that failed and a second stall end as they
  // would have without a retry, and so does a second send that a check now stops.
  async function cloudDraft(
    state: TicketState,
    reason: DraftReason,
    prompt: string,
    emit: DraftEmit,
    live: () => boolean,
    retry = false,
  ): Promise<void> {
    const ticket = state.input;
    const request = await draftRequest(ticket.ticketId, 'cloud', prompt, state.policy, deps.hash);
    const unavailable = (why: ReasonCode, error: CapturedError | null = null): void => {
      emit({ type: 'draft.unavailable', reason: why, error });
    };
    // A check that stops the second send ends the draft as the stall did, with the stall's reason
    // and nothing of its own (no cloud.unavailable either): the draft was sent and got no reply, and
    // the check's own reason would read as though it never could be.
    const stopped = (why: ReasonCode): void => unavailable(retry ? 'cloud_timeout' : why);
    if (sharedStores()) await savedLocalOnly(ticket);
    const permit = permitCloud(ticket, 'draft');
    if (permit === null) return stopped('local_only');
    if (!connected(ticket)) return stopped('offline');
    if (!live()) return;
    if (deps.clock.now() < cloudHealth.blockedUntil) {
      if (!retry) emit({ type: 'cloud.unavailable', kind: 'draft', error: null });
      return stopped('cloud_unavailable');
    }
    // Write-ahead (Pattern 3): a draft that times out or fails still reads as sent.
    await deps.tickets.appendSend({
      ticketId: ticket.ticketId,
      kind: 'draft',
      at: deps.clock.now(),
      promptHash: request.promptHash,
    });
    // A newer revision or Local only, from any instance, can arrive while the entry is written.
    if (!live()) return;
    if (
      (sharedStores() && (await savedLocalOnly(state.input))) ||
      permitCloud(state.input, 'draft') === null
    )
      return stopped('local_only');
    // The second send goes on with the draft the first started.
    if (!retry)
      emit({ type: 'draft.started', tier: 'cloud', reason, promptHash: request.promptHash });
    emit({ type: 'cloud.send', kind: 'draft', promptHash: request.promptHash });
    const controller = new AbortController();
    const timer = new AbortController();
    let gotText = false;
    let timedOutMs: number | null = null;
    const timeout = (async (): Promise<null> => {
      try {
        await deps.clock.sleep(DRAFT_CLOUD_FIRST_TEXT_MS, timer.signal);
        if (gotText) {
          await deps.clock.sleep(DRAFT_CLOUD_DEADLINE_MS - DRAFT_CLOUD_FIRST_TEXT_MS, timer.signal);
          timedOutMs = DRAFT_CLOUD_DEADLINE_MS;
        } else {
          timedOutMs = DRAFT_CLOUD_FIRST_TEXT_MS;
        }
        controller.abort();
      } catch {
        // The call settled first and stopped the timer.
      }
      return null;
    })();
    const call = attempt(() =>
      deps.adapter.generate(request, {
        permit,
        signal: controller.signal,
        onText: (delta) => {
          if (timedOutMs !== null) return;
          gotText = true;
          emit({ type: 'draft.delta', text: delta });
        },
      }),
    );
    const outcome = await Promise.race([timeout, call]);
    timer.abort();
    if (!live()) return;
    if (outcome === null) {
      emit({
        type: 'cloud.timeout',
        kind: 'draft',
        deadlineMs: timedOutMs ?? DRAFT_CLOUD_DEADLINE_MS,
      });
      // No text at all: sent once more, with a controller and timers of its own. The call that
      // stalled may yet send text or settle, and neither reaches the draft: it is past its deadline.
      if (!gotText && !retry) return cloudDraft(state, reason, prompt, emit, live, true);
      return unavailable('cloud_timeout');
    }
    // A draft cut off at the output cap, or one with no text, is no draft either. It says nothing
    // about the cloud's health, though, so only a call that failed opens a backoff (code review
    // WR-05): a cut-off draft the adapter threw is the same CloudOutputError as one returned.
    const failure: unknown = outcome.ok ? draftOutputError(outcome.value) : outcome.error;
    if (!outcome.ok || failure !== null) {
      const captured = captureError('cloud', failure);
      if (captured.name !== 'CloudOutputError')
        rememberFailure(classifyError(captured, { superseded: false, forCheck: false }));
      emit(failureEvent('cloud', failure, 'draft'));
      return unavailable('cloud_unavailable', captured);
    }
    emit({ type: 'cloud.done', kind: 'draft', latencyMs: outcome.value.latencyMs });
    await finishDraft(state, emit, 'cloud', reason, request.promptHash, outcome.value);
  }

  // The draft is done: its whole text in draft.done, and the record the snapshot keeps (D-11).
  async function finishDraft(
    state: TicketState,
    emit: DraftEmit,
    tier: Tier,
    reason: DraftReason,
    promptHash: string,
    result: { text: string; latencyMs: number },
  ): Promise<void> {
    const textHash = await deps.hash(result.text);
    const done = emit({ type: 'draft.done', tier, text: result.text, latencyMs: result.latencyMs });
    if (done === null) return;
    state.draft = {
      tier,
      reason,
      promptHash,
      text: result.text,
      textHash,
      doneAt: done.at,
      latencyMs: result.latencyMs,
      regenerations: state.regenerations,
    };
    await save(state);
  }

  // What the agent did with the draft (D-11): draft trust, shown but never routing on. Only a device
  // draft written after the triage answer counts, on a ticket whose example vote agreed (TRUST-02):
  // offline and Local only device drafts exist on routes that failed it (Pitfall 6). A Copy counts
  // only MIN_DWELL_MS after the draft finished, and agrees when at most draftHeavyEditRatio of its
  // words changed; a Regenerate disagrees. The trust store keys outcomes by ticket, so a later one
  // replaces the earlier.
  function draftOutcome(ticketId: string, outcome: DraftOutcomeInput, sink: EventSink) {
    return working(ticketId, async () => {
      const state = await draftState(ticketId, sink);
      if (state !== null) await recordDraftOutcome(state, outcome);
    });
  }

  async function recordDraftOutcome(state: TicketState, outcome: DraftOutcomeInput) {
    const recorded = state.draft;
    if (recorded === null || recorded.tier !== 'device' || recorded.reason !== 'auto') return;
    if (!(state.gate2?.voteAgreed ?? !deps.config.gates.vote)) return;
    if (outcome.action === 'copied' && outcome.at - recorded.doneAt < MIN_DWELL_MS) return;
    const category = state.deviceCategory ?? state.shown?.category ?? null;
    if (category === null) return;
    const agree = draftAgrees(
      { action: outcome.action, draft: recorded.text, finalText: outcome.finalText },
      state.policy.draftHeavyEditRatio,
    );
    const versionKey = deps.versionKeys.draft;
    const snapshot = await deps.trust.apply('draft', versionKey, {
      ticketId: state.input.ticketId,
      category,
      agree,
      at: outcome.at,
    });
    state.emit({
      type: 'trust.updated',
      group: 'draft',
      versionKey,
      bound: snapshot.bound,
      n: snapshot.n,
      agree,
      demoted: snapshot.demoted,
    });
  }

  // Local only turned on while the ticket is current (plan 03-13; D-23, WORK-07, T-03-40). From
  // now on the ticket is local only, sticky, in this instance and, through its snapshot, in every
  // other: no permit is minted for it again, no work is queued for it, and a job queued before is
  // deleted at claim (D-14) or cancelled here without a word. A pending urgency check can't run
  // now, so the urgency stays high, unverified (fail-safe). What was sent before stays in the
  // ledger. A ticket this instance holds no state for comes back from its snapshot (D-13); one with
  // no snapshot yet has nothing that could send, and its next triage reads Local only from the
  // runtime.
  function makeLocalOnly(ticketId: string, sink: EventSink): Promise<void> {
    return working(ticketId, async () => {
      const state = await draftState(ticketId, sink);
      if (state === null || state.input.localOnly) return;
      // In place: every call this state has started reads the same input object (requestCloud's
      // and cloudDraft's checks after their write-ahead entry included).
      state.input.localOnly = true;
      if (current(state) && state.urgencyState === 'high_check_pending') {
        setUrgency(state, 'high_unverified');
      }
      await save(state);
    });
  }

  return {
    triage,
    finalize,
    laneIdle,
    runJob,
    evict,
    health,
    warm,
    draft,
    draftOutcome,
    makeLocalOnly,
  };
}

// A draft that came back with no text is no draft.
function emptyDraft(tier: Tier): ModelCallError {
  return new ModelCallError({
    tier,
    name: tier === 'cloud' ? 'CloudOutputError' : 'DraftOutputError',
    code: 'unparseable',
    message: 'The draft came back empty',
  });
}

// A cloud draft cut off at the output cap, or empty, as the failure it is; null for a whole draft.
function draftOutputError(result: ModelResult): ModelCallError | null {
  if (result.finishReason === 'MAX_TOKENS') {
    return new ModelCallError({
      tier: 'cloud',
      name: 'CloudOutputError',
      code: 'max-tokens',
      message: 'Cloud draft is incomplete',
    });
  }
  return result.text.trim() === '' ? emptyDraft('cloud') : null;
}

// The draft request (D-09, D-10): the draft task with its own system prompt and schema version, on
// the device or in the cloud with the policy's model. Every digest goes through `hash`, as the
// triage requests' do.
export async function draftRequest(
  ticketId: string,
  tier: Tier,
  prompt: string,
  policy: EffectivePolicy,
  hash: Hasher,
): Promise<ModelRequest> {
  const system = (await hash(SYSTEM_PROMPT_DRAFT)).slice(0, 16);
  return {
    ticketId,
    task: 'draft',
    tier,
    modelId: tier === 'device' ? DEVICE_MODEL_ID : policy.cloudModelId,
    schemaVersion: DRAFT_PROMPT_VERSION,
    options:
      tier === 'device'
        ? { mode: 'only_on_device', languages: 'en', system }
        : {
            mode: 'only_in_cloud',
            thinking: policy.thinkingLevel,
            maxOutputTokens: CLOUD_MAX_OUTPUT_TOKENS,
            system,
          },
    prompt,
    promptHash: await hash(prompt),
  };
}

export async function cueCheckRequest(
  ticketId: string,
  cleaned: string,
  policy: EffectivePolicy,
  hash: Hasher,
): Promise<ModelRequest> {
  const request = await cloudTriageRequest(ticketId, cleaned, policy, hash);
  const prompt = buildCuePrompt({ text: cleaned, nonce: await nonceOf(cleaned, hash) });
  return {
    ...request,
    task: 'urgency_check',
    schemaVersion: SCHEMA_VERSIONS.urgency,
    prompt,
    promptHash: await hash(prompt),
    options: { ...request.options, system: (await hash(SYSTEM_PROMPT_URGENCY)).slice(0, 16) },
  };
}

function parseCloudTriage(text: string): TriageAnswer | null {
  const result = parseTriage(text);
  return result.ok ? result.answer : null;
}

function parseUrgency(text: string): Urgency | null {
  try {
    const value: unknown = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    );
    if (
      value === null ||
      typeof value !== 'object' ||
      Object.keys(value).length !== 1 ||
      !('urgency' in value)
    )
      return null;
    return URGENCY_KEYS.find((urgency) => urgency === value.urgency) ?? null;
  } catch {
    return null;
  }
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
  unfitted = false,
): Promise<DeviceFit> {
  const target = { text: cleaned, nonce: await nonceOf(cleaned, hash) };
  if (unfitted) return { ok: true, prompt: buildTriagePrompt(target, []), used: 0 };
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
  emit: Send,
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

function deviceShown(
  answer: TriageAnswer | null,
  verified: boolean,
  source: 'on_device' | 'vote' = 'on_device',
): Shown {
  return answer === null
    ? { source: 'none', verified: false, answer: null }
    : { source, verified, answer };
}

async function attempt<T>(call: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, error };
  }
}

// A device failure a retried sample may come back from (plan 03-10): an unavailability that may
// pass, not a bug row, not a missing model, and never a recording miss.
function transientDeviceError(error: unknown): boolean {
  if (error instanceof Error && error.name === RECORDING_MISS) return false;
  const result = classifyError(captureError('device', error), {
    superseded: false,
    forCheck: false,
  });
  return result.outcome === 'unavailable' && result.retry && result.reason !== 'nano_missing';
}

// D-41 recording misses remain replay bugs independently of SDK failure classification.
function failureEvent(
  tier: Tier,
  error: unknown,
  kind: SendKind = 'triage',
  forCheck = false,
  unfitted = false,
): TicketEventBody {
  const captured = captureError(tier, error);
  const result = classifyError(captured, { superseded: false, forCheck });
  const expectedOversize =
    unfitted &&
    result.row === 2 &&
    /input is too large|remaining available context/i.test(captured.message);
  if (
    (result.outcome === 'bug' && !expectedOversize) ||
    (error instanceof Error && error.name === RECORDING_MISS)
  ) {
    return { type: 'error.bug', error: captured, where: `${tier}.generate` };
  }
  if (tier === 'device') {
    return {
      type: 'device.unavailable',
      reason: result.reason === 'nano_missing' ? 'nano_missing' : 'nano_unavailable',
      detail: 'error',
      error: captured,
    };
  }
  return { type: 'cloud.unavailable', kind, error: captured };
}

function captureError(tier: Tier, error: unknown): CapturedError {
  if (error instanceof ModelCallError) return error.captured;
  if (error instanceof Error) return { tier, name: error.name, message: error.message };
  return { tier, name: 'NonError', message: String(error) };
}
