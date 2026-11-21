// The router's ports and shared types (D-01, ROUTE-01; ARCHITECTURE §1). Everything the router
// touches arrives through these: the model adapter, the retriever and stores, the policy, the clock,
// the rng and the hasher. No Firebase, Preact or DOM type crosses this line, so one router runs in
// the Workspace, the recording harness and the Node replay. Plans 02-08 to 02-19 build on these names.
import type { UrgencyState } from './events.ts';
import type { Category, TriageAnswer } from './prompts/taxonomy.ts';
import type { CapturedError } from './recording.ts';

export type { CapturedError, RecordingRecord } from './recording.ts';

export type Tier = 'device' | 'cloud';
// The same strings as the SDK's InferenceSource.
export type Source = 'on_device' | 'in_cloud';
export type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
export type TaskKey = 'triage' | 'urgency_check';
export type SendKind = 'triage' | 'shadow' | 'cue';
export type FieldGroup = 'triage' | 'urgency' | 'draft';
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
    },
  ): Promise<ModelResult>;
}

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

// The write-ahead send log (Pattern 3): "where the text went" reads it, never inferenceSource.
export interface TicketStore {
  appendSend(entry: SendLogEntry): Promise<void>;
  sends(ticketId: string): Promise<SendLogEntry[]>;
}

// device_sample is ROUTE-06's retry of a device sample from the queue. Phase 2 never enqueues it:
// the leased queue that retries background Nano runs is ROUTE-08 in Phase 3. It is in the v1 union
// now so that Phase 3 needs no v2 (ARCHITECTURE §2 lists it).
export type JobKind = 'shadow' | 'cue' | 'cloud_triage' | 'device_sample';
export type JobSpec = { id: string; ticketId: string; kind: JobKind; notBefore: number };

// Used from plan 02-11.
export interface JobQueue {
  enqueue(job: JobSpec): Promise<void>;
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
