// The Monday-evening freeze (D-28, LAB-02). Contract stub: the inventory and types the golden test
// is written against; the renders, the lock check and the lock writer follow.
import { DEDUP_THRESHOLD } from '../../../scripts/dataset/dedup.ts';
import { AUTO_EXCLUDE_MIN, AUTO_EXCLUDE_RATIO } from '../src/core/bank.ts';
import { CUE_LEXICON } from '../src/core/cue.ts';
import { MIN_DWELL_MS } from '../src/core/finalize.ts';
import { RECOVERY_STREAK, RING_CAP } from '../src/core/trust.ts';
import { POLICY } from '../src/policy.ts';
import { cleanTicket } from '../src/prompts/clean.ts';
import {
  capExample,
  DEVICE_TOKEN_CAP,
  EXAMPLE_CHAR_CAP,
  estimateTokens,
  fitDevicePrompt,
  OUTPUT_RESERVE,
} from '../src/prompts/fit.ts';
import { INJECTION_PATTERNS, type InjectionPattern } from '../src/prompts/injection.ts';
import {
  buildCloudTriagePrompt,
  buildCuePrompt,
  buildTriagePrompt,
  nonceOf,
  SYSTEM_PROMPT_TRIAGE,
  SYSTEM_PROMPT_URGENCY,
  ticketBlock,
} from '../src/prompts/prompt.ts';
import {
  CLOUD_MAX_OUTPUT_TOKENS,
  CLOUD_SCHEMA_BRANCH,
  type ObjectSchema,
  SCHEMA_VERSIONS,
  schemaText,
  TRIAGE_SCHEMA,
  URGENCY_SCHEMA,
} from '../src/prompts/schema.ts';
import { STOP_WORDS, tokenize } from '../src/retrieval/bm25.ts';
import { TRIAGE_WATCHDOG_MS } from '../src/runtime/lane.ts';

export const LOCK_VERSION = 'p2-2026-11-16';

export type GroupName = 'triage' | 'urgency' | 'draft';
export type Parts = Record<string, string>;
export type Golden = {
  groups: Record<GroupName, { version: string; parts: Parts }>;
  constants: Record<string, number>;
};
export type PromptsLock = {
  version: string;
  frozenAt: string;
  groups: Record<GroupName, { version: string; parts: Parts; hash: string }>;
  constants: Record<string, number>;
  lockHash: string;
};
export type Bumps = Partial<Record<GroupName | 'constants', string>>;

export type FrozenItems = {
  systemPromptTriage: string;
  systemPromptUrgency: string;
  triageSchema: ObjectSchema;
  urgencySchema: ObjectSchema;
  schemaText: typeof schemaText;
  schemaVersions: { readonly triage: string; readonly urgency: string };
  nonceOf: typeof nonceOf;
  ticketBlock: typeof ticketBlock;
  buildTriagePrompt: typeof buildTriagePrompt;
  buildCloudTriagePrompt: typeof buildCloudTriagePrompt;
  buildCuePrompt: typeof buildCuePrompt;
  cleanTicket: (text: string) => string;
  stopWords: ReadonlySet<string>;
  tokenize: (text: string) => string[];
  fit: {
    deviceTokenCap: number;
    outputReserve: number;
    exampleCharCap: number;
    estimateTokens: typeof estimateTokens;
    capExample: typeof capExample;
    fitDevicePrompt: typeof fitDevicePrompt;
  };
  injectionPatterns: readonly InjectionPattern[];
  cueLexicon: RegExp;
  cloudOptions: { schemaBranch: string; maxOutputTokens: number; thinking: string };
  constants: Readonly<Record<string, number>>;
};

export const FROZEN: FrozenItems = {
  systemPromptTriage: SYSTEM_PROMPT_TRIAGE,
  systemPromptUrgency: SYSTEM_PROMPT_URGENCY,
  triageSchema: TRIAGE_SCHEMA,
  urgencySchema: URGENCY_SCHEMA,
  schemaText,
  schemaVersions: SCHEMA_VERSIONS,
  nonceOf,
  ticketBlock,
  buildTriagePrompt,
  buildCloudTriagePrompt,
  buildCuePrompt,
  cleanTicket,
  stopWords: STOP_WORDS,
  tokenize,
  fit: {
    deviceTokenCap: DEVICE_TOKEN_CAP,
    outputReserve: OUTPUT_RESERVE,
    exampleCharCap: EXAMPLE_CHAR_CAP,
    estimateTokens,
    capExample,
    fitDevicePrompt,
  },
  injectionPatterns: INJECTION_PATTERNS,
  cueLexicon: CUE_LEXICON,
  cloudOptions: {
    schemaBranch: CLOUD_SCHEMA_BRANCH,
    maxOutputTokens: CLOUD_MAX_OUTPUT_TOKENS,
    thinking: POLICY.cloud_thinking_level.default,
  },
  constants: {
    MIN_DWELL_MS,
    TRIAGE_WATCHDOG_MS,
    AUTO_EXCLUDE_MIN,
    AUTO_EXCLUDE_RATIO,
    RING_CAP,
    RECOVERY_STREAK,
    DEDUP_THRESHOLD,
    trust_window: POLICY.trust_window.default,
    trust_tau: POLICY.trust_tau.default,
  },
};

const EMPTY = { version: '', parts: {} };

export async function goldenParts(_items: FrozenItems = FROZEN): Promise<Golden> {
  return { groups: { triage: EMPTY, urgency: EMPTY, draft: EMPTY }, constants: {} };
}

export async function checkLock(_lock: unknown, _golden: Golden): Promise<string[]> {
  return [];
}

export async function buildLock(
  _previous: unknown,
  _golden: Golden,
  _options: { frozenAt: string; bumps?: Bumps },
): Promise<PromptsLock> {
  const group = { version: '', parts: {}, hash: '' };
  return {
    version: '',
    frozenAt: '',
    groups: { triage: group, urgency: group, draft: group },
    constants: {},
    lockHash: '',
  };
}
