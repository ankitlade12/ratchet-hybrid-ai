// The router's ports and shared types (D-01, ROUTE-01; ARCHITECTURE §1). Everything the router
// touches arrives through these: the model adapter, the retriever and stores, the policy, the clock,
// the rng and the hasher. No Firebase, Preact or DOM type crosses this line, so one router runs in
// the Workspace, the recording harness and the Node replay. Plans 02-08 to 02-19 build on these names.
import type { FinalizeInput } from './core/finalize.ts';
import type { Gate2Result, Gate3Result, GateResult } from './core/gates.ts';
import type { UrgencyState } from './events.ts';
import type { Category, TriageAnswer } from './prompts/taxonomy.ts';
import type { CapturedError } from './recording.ts';

export type { CapturedError, RecordingRecord } from './recording.ts';

export type Tier = 'device' | 'cloud';
// The same strings as the SDK's InferenceSource.
export type Source = 'on_device' | 'in_cloud';
export type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
// Plan 03-12 (D-08): the draft reply is a routed task with a send kind of its own, so the lane, the
// permit and the write-ahead ledger apply to it as they do to triage.
export type TaskKey = 'triage' | 'urgency_check' | 'draft';
export type SendKind = 'triage' | 'shadow' | 'cue' | 'draft';
export type FieldGroup = 'triage' | 'urgency' | 'draft';
// Why a draft was asked for (D-09): after the triage answer, in the cloud after Nano couldn't draft,
// the agent's Regenerate, or the agent's Retry after a draft that couldn't run.
export type DraftReason = 'auto' | 'fallback' | 'regenerate' | 'retry';
export type Route = 'local' | 'cloud' | 'deferred';
export type FinalizeReason = 'confirmed' | 'corrected' | 'copied';

// The device tier's model ID in requests and recording keys: Chrome's built-in Prompt API model,
// which reports no version of its own.
export const DEVICE_MODEL_ID = 'chrome-prompt-api';

export type ModelRequest = {
  ticketId: string;
  task: TaskKey;
  tier: Tier;
  modelId: string;
  schemaVersion: string;
  options: Record<string, string | number | boolean | null>;
  prompt: string;
  promptHash: string;
};

export type ModelResult = {
  text: string;
  source: Source;
  latencyMs: number;
  firstTextMs: number | null;
  finishReason: string | null;
  usage: { promptTokens: number; outputTokens: number; thoughtTokens: number } | null;
};

export interface ModelAdapter {
  readonly kind: 'live' | 'recorded';
  availability(): Promise<Availability>;
  // Settles only after the underlying call has fully settled: plan 02-11's device lane releases on it.
  generate(
    request: ModelRequest,
    io: {
      onText?: (delta: string, atMs: number) => void;
      signal?: AbortSignal;
      permit?: CloudPermit;
      // Plan 03-10: background work (a retried trust sample) on the device: the adapter takes the
      // device model only if no other context holds it, and throws a LANE_BUSY error if one does.
      background?: boolean;
    },
  ): Promise<ModelResult>;
  // Plan 03-10 (D-16): one tiny on-device call through the long-lived triage model, so Chrome loads
  // Gemini Nano before the agent's first ticket. Null when it did not run (another context holds
  // the model, or it isn't available). Adapters without it are never warmed.
  warm?(): Promise<{ latencyMs: number } | null>;
}

// The name of the error a device call made with io.background throws when another context holds
// the device model (plan 03-10): nothing ran, so the router waits its turn instead of failing.
export const LANE_BUSY = 'LaneBusy';

// What an adapter throws for a failed model call: the failure reduced to plain data (D-20), which
// the router reads instead of the SDK's own error types.
export class ModelCallError extends Error {
  readonly captured: CapturedError;

  constructor(captured: CapturedError) {
    super(captured.message);
    this.name = 'ModelCallError';
    this.captured = captured;
  }
}

declare const permitBrand: unique symbol;
// Proof that the privacy rule let this ticket's text leave the device for one kind of send. Only
// core/privacy.ts mints one (Pattern 3), and the cloud adapter refuses a call without it.
export type CloudPermit = {
  readonly [permitBrand]: true;
  readonly ticketId: string;
  readonly kind: SendKind;
};

// D-37's bank entry. D-37 lists the source as cloud or agent; `device` is a recorded extension for a
// confirmed or copied device answer, so the lab and Phase 5 can tell an accepted device answer from
// an agent's correction or a cloud teacher label (plan 02-10 sets it).
export type BankEntry = {
  id: string;
  ticketId: string;
  task: 'triage';
  inputText: string;
  output: TriageAnswer;
  source: 'cloud' | 'agent' | 'device';
  createdAt: number;
  uses: number;
  agreeCount: number;
  disagreeCount: number;
  excluded: boolean;
  version: string;
};

export type Example = { ticketId: string; inputText: string; output: TriageAnswer; score: number };

// At most 3 examples with positive scores, from non-excluded entries, never the ticket itself.
export interface Retriever {
  topK(cleanedText: string, excludeTicketId: string): Example[];
}

export interface ExampleStore {
  all(): Promise<BankEntry[]>;
  size(): Promise<number>;
  byTicketId(ticketId: string): Promise<BankEntry | undefined>;
  // Resolves the entry it replaced, if any.
  upsert(entry: BankEntry): Promise<BankEntry | undefined>;
  // Replaces this consumer's contribution set; repeated pairs never add a second use.
  // Returns affected entries with current counters. Exclusion remains sticky on revision.
  recordUse(ticketIds: string[], agreed: boolean, consumerTicketId: string): Promise<BankEntry[]>;
}

export type TrustSnapshot = { bound: number; n: number; agree: number; demoted: Category[] };
export type Outcome = { ticketId: string; category: Category; agree: boolean; at: number };

// Implemented in memory by plan 02-09 and in IndexedDB by plan 02-12.
export interface TrustStore {
  snapshot(group: FieldGroup, versionKey: string): Promise<TrustSnapshot>;
  apply(group: FieldGroup, versionKey: string, outcome: Outcome): Promise<TrustSnapshot>;
}

export type SendLogEntry = { ticketId: string; kind: SendKind; at: number; promptHash: string };

// A ticket's routing state as plain data (D-13), so a router instance that never triaged the ticket
// (another tab, the reopened panel) can finalize it, and later run its jobs and drafts. The router
// saves one only at quiescent points and reads one only when it holds no state for the ticket. It
// becomes on-device data that later phases read, so fields are only ever added under stateVersion 1,
// never renamed (reversibility: costly).
export type TicketSnapshot = {
  stateVersion: 1;
  ticketId: string;
  // 1 for the first triage, then one more for each re-triage, in whichever instance runs it.
  revision: number;
  input: TriageInput;
  cleaned: string;
  flagged: boolean;
  exampleIds: string[];
  vote: Category | null;
  gate1: GateResult | null;
  gate2: Gate2Result | null;
  gate3: Gate3Result | null;
  deviceAnswer: TriageAnswer | null;
  sampleStatus: FinalizeInput['sampleStatus'];
  deviceCategory: Category | null;
  answerAt: number | null;
  source: TriageResult['source'];
  policy: EffectivePolicy;
  shown: TriageAnswer | null;
  urgencyState: UrgencyState;
  finalized: boolean;
  // The trust snapshot the first test read, so a reopened receipt shows the trust its route was
  // decided on (UI-SPEC §20 item 4).
  trustAtRouting: TrustSnapshot | null;
  // Plan 03-06: the cue check was queued while it could not run (offline, or a cloud backoff), for
  // when it can, instead of skipped. Written only when true.
  cueDeferred?: boolean;
  // Plan 03-10: the triage's device prompt, its hash and how many bank examples it carries, kept
  // only while a device_sample job may rebuild the request from them (ROUTE-08); purged with the
  // ticket's text (D-13). Written only for such a ticket.
  devicePrompt?: string;
  devicePromptHash?: string;
  devicePromptExamples?: number;
  // Plan 03-12 (D-11, D-13): the revision's last finished draft, saved at draft.done and at each
  // Regenerate, so another instance can record its draft trust outcome or regenerate it. Written
  // only once a draft exists; plan 03-13 blanks its text at purge.
  draft?: DraftRecord;
  // Plan 03-12: the label the agent last finalized, so a later draft (a Regenerate after a
  // correction) drafts from what the card shows. Written only after a finalize.
  label?: TriageAnswer;
};

// The draft a ticket's snapshot keeps (D-11): who drafted it and why, the prompt's hash, the text
// with its hash, when it finished and how long it took, and how many Regenerates came before it.
export type DraftRecord = {
  tier: Tier;
  reason: DraftReason;
  promptHash: string;
  text: string;
  textHash: string;
  doneAt: number;
  latencyMs: number;
  regenerations: number;
};

// What the agent did with a draft (D-11): copied it, with the text as copied, or asked for another.
export type DraftOutcomeInput = {
  action: 'copied' | 'regenerated';
  finalText: string;
  at: number;
};

// The write-ahead send log (Pattern 3): "where the text went" reads it, never inferenceSource. It
// also keeps each ticket's routing snapshot (D-13).
export interface TicketStore {
  appendSend(entry: SendLogEntry): Promise<void>;
  sends(ticketId: string): Promise<SendLogEntry[]>;
  // Keeps what core/snapshot.ts's mergeSnapshot keeps (code review CR-01): a save from an instance
  // that held the ticket from before never moves it back a revision or turns Local only off.
  saveState(snapshot: TicketSnapshot): Promise<void>;
  loadState(ticketId: string): Promise<TicketSnapshot | undefined>;
}

// device_sample is ROUTE-06's retry of a device sample from the queue. Phase 2 never enqueues it:
// the leased queue that retries background Nano runs is ROUTE-08 in Phase 3. It is in the v1 union
// now so that Phase 3 needs no v2 (ARCHITECTURE §2 lists it).
export type JobKind = 'shadow' | 'cue' | 'cloud_triage' | 'device_sample';
// The lane a job runs in: the cloud, or the device's one model lane.
export type JobLane = 'cloud' | 'device';
export type JobSpec = {
  id: string;
  ticketId: string;
  kind: JobKind;
  notBefore: number;
  // Plan 03-06: the triage revision the job belongs to, so any router instance can tell a stale
  // token from a live one, and the lane it runs in. The router stamps both on every job it queues.
  revision?: number;
  lane?: JobLane;
  // Plan 03-10: what a durable queue's claim knows of the job, how many runs it has put back for a
  // retry and when it was queued, so a retried trust sample can stop (device_sample's limits).
  attempts?: number;
  createdAt?: number;
};

// What a run of one job came to, for a durable queue to commit (D-14): finished, no longer wanted
// (a stale revision, a finalized or Local only ticket), due again later, or waiting for connection.
export type JobDisposition =
  | { kind: 'done' }
  | { kind: 'cancelled' }
  | { kind: 'retry'; notBefore: number }
  | { kind: 'blocked'; reason: 'offline' };

// Used from plan 02-11. A durable queue (plan 03-06's IndexedDB queue) keeps jobs across pages and
// reloads: with it the router queues checks that cannot run yet instead of skipping them, and
// runJob returns instead of sleeping. The lab and Phase 2's rigs never set it.
export interface JobQueue {
  enqueue(job: JobSpec): Promise<void>;
  readonly durable?: true;
}

export type EffectivePolicy = {
  tau: number;
  window: number;
  shadowRate: number;
  bankMinSize: number;
  cloudDeadlineMs: number;
  draftHeavyEditRatio: number;
  cloudModelId: string;
  thinkingLevel: string;
  promptVersion: string;
  killSwitch: boolean;
};

// Resolved and clamped; the router takes one snapshot per ticket.
export interface PolicySource {
  snapshot(): EffectivePolicy;
}

// D-04: the 8 policies of LAB-04 are configurations of these dimensions (presets in plan 02-14).
export type RouterConfig = {
  name: string;
  retrieval: boolean;
  gates: { trust: boolean; vote: boolean; validity: boolean };
  shadow: boolean;
  answerer: 'model' | 'vote';
  route: 'device-first' | 'cloud-only' | 'prefer-device';
};

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

// Seeded in replay.
export interface Rng {
  next(): number;
}

export type Hasher = (text: string) => Promise<string>;

export type TriageInput = { ticketId: string; text: string; localOnly: boolean; online: boolean };

export type TriageResult = {
  ticketId: string;
  route: Route;
  source: Source | 'vote' | 'none';
  verified: boolean;
  answer: TriageAnswer | null;
  urgencyState: UrgencyState;
  answerAt: number | null;
};

export type FinalizeDecision = {
  label: TriageAnswer;
  reason: FinalizeReason;
  at: number;
  urgencyChanged: boolean;
};
