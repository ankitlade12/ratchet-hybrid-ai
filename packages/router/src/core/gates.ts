// The routing gates (D-05 to D-07; ROUTE-03), the example vote (D-06) and the streaming enum scanner
// (ARCHITECTURE §4). All pure: the router feeds them what it measured and acts on their results.
//
// - Gate 1, before the device call: the kill switch, Nano available on this ticket, no zombie in the
//   device lane, a prompt that fits the device, the bank minimum and the trust bound.
// - Gate 2, when the category completes in the stream: the example vote, and no demotion. Its
//   voteAgreed reads the vote alone: TRUST-02 counts the samples that passed the example vote, so a
//   demoted category keeps producing trust outcomes and can recover (D-09, D-10).
// - Gate 3, at the final parse: the 7-key JSON, the enums, and every non-empty field grounded in the
//   cleaned ticket, so an invented order ID, amount or name never passes (D-07, T-02-19).
import type { ReasonCode, StreamedKey } from '../events.ts';
import type { Availability, RouterConfig, TrustSnapshot } from '../ports.ts';
import { normalizeForMatch } from '../prompts/clean.ts';
import {
  CATEGORY_KEYS,
  type Category,
  FIELDS,
  type FieldKey,
  SENTIMENTS,
  type Sentiment,
  type TriageAnswer,
  URGENCY_KEYS,
  type Urgency,
} from '../prompts/taxonomy.ts';

export type GateResult = { pass: boolean; reasons: ReasonCode[] };
export type Gate2Result = GateResult & { voteAgreed: boolean };
export type Gate3Result = GateResult & { answer: TriageAnswer | null };
export type ParsedTriage = { ok: true; answer: TriageAnswer } | { ok: false };
export type StreamedFields = { category?: Category; urgency?: Urgency; sentiment?: Sentiment };

export type Gate1Input = {
  killSwitch: boolean;
  availability: Availability;
  zombie: boolean;
  tooLong: boolean;
  bankSize: number;
  bankMin: number;
  trust: TrustSnapshot;
  tau: number;
  config: RouterConfig;
};

export type Gate2Input = {
  category: Category;
  vote: Category | null;
  demoted: readonly Category[];
  config: RouterConfig;
};

// A gate's checks in its reason order: every failing check adds its reason.
type Check = readonly [failing: boolean, reason: ReasonCode];

function verdict(checks: readonly Check[]): GateResult {
  const reasons = checks.filter(([failing]) => failing).map(([, reason]) => reason);
  return { pass: reasons.length === 0, reasons };
}

// D-06: the category that at least 2 of the top-3 returned examples share, or null. The retriever
// returns at most 3 positive-score examples, best first, and only those 3 count.
export function exampleVote(categories: readonly Category[]): Category | null {
  const top = categories.slice(0, 3);
  return top.find((category) => top.filter((other) => other === category).length >= 2) ?? null;
}

// Gate 1 (D-05). Reasons come in a fixed order: the switch and the device first, then the ticket's
// fit, the bank and trust. The bank minimum counts only with retrieval on, since no example is used
// without it, and the trust bound only with the trust gate on.
export function gate1(input: Gate1Input): GateResult {
  const { config } = input;
  return verdict([
    [input.killSwitch, 'kill_switch'],
    [input.availability !== 'available', 'nano_missing'],
    [input.zombie, 'nano_unavailable'],
    [input.tooLong, 'too_long_for_device'],
    [config.retrieval && input.bankSize < input.bankMin, 'bank_too_small'],
    [config.gates.trust && input.trust.bound < input.tau, 'trust_low'],
  ]);
}

// Gate 2 (D-05). The vote reasons belong to the vote dimension and category_demoted to the trust
// dimension, since demotion is part of trust. pass is the routing result; voteAgreed is TRUST-02's
// eligibility, read from the vote reasons alone, so demotion never changes it.
export function gate2(input: Gate2Input): Gate2Result {
  const { category, vote, config } = input;
  const voteChecks: Check[] = [
    [config.gates.vote && vote === null, 'vote_no_majority'],
    [config.gates.vote && vote !== null && vote !== category, 'vote_disagreed'],
  ];
  const routing = verdict([
    ...voteChecks,
    [config.gates.trust && input.demoted.includes(category), 'category_demoted'],
  ]);
  return { ...routing, voteAgreed: verdict(voteChecks).pass };
}

// Spike 001's parseAnswer cleanup: one leading Markdown json code fence and its closing fence.
const FENCE_OPEN = /^```(?:json)?\s*/i;
const FENCE_CLOSE = /\s*```$/;

// The 7-key answer (D-07): one JSON object whose category, urgency and sentiment are taxonomy values
// and whose four fields are strings, empty allowed. Keys outside the 7 are ignored, and a null or
// numeric field is rejected where spike 001 coerced it. The enum values the text shows first must
// be the parsed ones: with a repeated key the stream would show one category, which Gate 2 checks,
// while JSON.parse kept the last.
export function parseTriage(text: string): ParsedTriage {
  const body = text.trim().replace(FENCE_OPEN, '').replace(FENCE_CLOSE, '');
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { ok: false };
  }
  const answer = typeof value === 'object' && value !== null ? answerOf(value) : null;
  if (answer === null) return { ok: false };
  const entries = enumEntries(body);
  const consistent = entries.every(([key, value]) => value === answer[key]);
  return consistent ? { ok: true, answer } : { ok: false };
}

function answerOf(value: object): TriageAnswer | null {
  const { category, urgency, sentiment, order_id, product, customer_name, amount } =
    value as Record<string, unknown>;
  if (!isOneOf(CATEGORY_KEYS, category) || !isOneOf(URGENCY_KEYS, urgency)) return null;
  if (!isOneOf(SENTIMENTS, sentiment)) return null;
  if (typeof order_id !== 'string' || typeof product !== 'string') return null;
  if (typeof customer_name !== 'string' || typeof amount !== 'string') return null;
  return { category, urgency, sentiment, order_id, product, customer_name, amount };
}

// Grounding (D-07): each field value must appear, as a substring, in the cleaned ticket text, both
// sides compared as normalizeForMatch gives them (NFKC, trimmed, whitespace collapsed, lower case).
// Strings only, never numbers, so $49.99 does not ground $49.990. An empty value is a substring of
// every text, so it always passes.
export function ungroundedFields(answer: TriageAnswer, cleaned: string): FieldKey[] {
  const text = normalizeForMatch(cleaned);
  return FIELDS.filter((key) => !text.includes(normalizeForMatch(answer[key])));
}

// Gate 3 (D-07), at the final parse. A parse failure is invalid_output with no answer whatever the
// config; grounding counts only with the validity gate on.
export function gate3(text: string, cleaned: string, config: RouterConfig): Gate3Result {
  const parsed = parseTriage(text);
  if (!parsed.ok) return { pass: false, reasons: ['invalid_output'], answer: null };
  const ungrounded = config.gates.validity && ungroundedFields(parsed.answer, cleaned).length > 0;
  return { ...verdict([[ungrounded, 'ungrounded_value']]), answer: parsed.answer };
}

const STREAMED_KEYS: readonly StreamedKey[] = ['category', 'urgency', 'sentiment'];

// The enum keys whose values have completed in a growing buffer (ARCHITECTURE §4). Display only:
// Gate 2 acts on the category it reports, and Gate 3 on the final parse. A value outside the
// taxonomy is never reported, so a half token never shows.
export function completedEnumFields(buffer: string): StreamedFields {
  const fields: StreamedFields = {};
  const entries = enumEntries(buffer);
  const category = completedValue(entries, 'category', CATEGORY_KEYS);
  if (category !== undefined) fields.category = category;
  const urgency = completedValue(entries, 'urgency', URGENCY_KEYS);
  if (urgency !== undefined) fields.urgency = urgency;
  const sentiment = completedValue(entries, 'sentiment', SENTIMENTS);
  if (sentiment !== undefined) fields.sentiment = sentiment;
  return fields;
}

type EnumEntry = readonly [StreamedKey, string | null];

// Read root-object properties only. Nested containers and entire quoted strings are skipped as
// units, so their punctuation cannot become root keys. JSON.parse remains the final syntax gate;
// this scanner can also read a prefix ending immediately after a value's closing quote.
function enumEntries(buffer: string): EnumEntry[] {
  const text = buffer.trimStart().replace(FENCE_OPEN, '');
  const entries: EnumEntry[] = [];
  if (text[0] !== '{') return entries;
  let depth = 1;
  let state: 'key' | 'colon' | 'value' | 'comma' = 'key';
  let key = '';
  for (let i = 1; i < text.length && depth > 0; i += 1) {
    const char = text[i];
    if (char === '"') {
      const token = readString(text, i);
      if (token === null) break;
      i = token.end;
      if (depth !== 1) continue;
      if (state === 'key') {
        key = token.value;
        state = 'colon';
      } else if (state === 'value') {
        if (isOneOf(STREAMED_KEYS, key)) entries.push([key, token.value]);
        state = 'comma';
      }
      continue;
    }
    if (depth === 1) {
      if (/\s/.test(char ?? '')) continue;
      if (state === 'colon' && char === ':') state = 'value';
      else if (state === 'comma' && char === ',') state = 'key';
      else if (state === 'value') {
        // An enum with a non-string value must not hide behind a later valid duplicate.
        if (isOneOf(STREAMED_KEYS, key)) entries.push([key, null]);
        state = 'comma';
      }
    }
    if (char === '{' || char === '[') depth += 1;
    if (char === '}' || char === ']') depth -= 1;
  }
  return entries;
}

function readString(text: string, start: number): { value: string; end: number } | null {
  for (let end = start + 1; end < text.length; end += 1) {
    if (text[end] === '\\') end += 1;
    else if (text[end] === '"') {
      try {
        return { value: JSON.parse(text.slice(start, end + 1)) as string, end };
      } catch {
        return null;
      }
    }
  }
  return null;
}

function completedValue<T extends string>(
  entries: readonly EnumEntry[],
  key: StreamedKey,
  allowed: readonly T[],
): T | undefined {
  const value = entries.find(([entryKey]) => entryKey === key)?.[1];
  return isOneOf(allowed, value) ? value : undefined;
}

function isOneOf<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}
