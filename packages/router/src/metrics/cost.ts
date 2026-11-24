// Estimated cost of cloud calls at list price (D-25), in integer micro-USD. The router's events carry
// no token usage, so each call is estimated: prompt tokens from the per-kind means measured in the
// Phase 2 recordings, scaled by the ticket's length (received.chars, never its text), plus the
// kind's mean output and thinking tokens. Drafts were never recorded, so their tokens are a fixed
// estimate (RESEARCH assumption A2). Every figure is "estimated at list price", never billed spend.
//
// A price per million tokens in USD is a price per token in micro-USD. Output is priced on output
// plus thinking tokens, and each call is rounded to whole micro-USD once. Each call is priced on its
// own UTC date: gemini-3.8-flash's list price doubles from 2027-01-01T00:00:00Z (TECH-BRIEF "Paid
// list prices").
import { POLICY } from '../policy.ts';
import type { SendKind } from '../ports.ts';

// Prompt tokens grow by 0.342 per character of the ticket (RESEARCH "Cost Table"). The intercepts
// make the fit equal the measured means at the dataset's mean ticket of 1,121 characters (D-25):
// 382.6 + 0.342 × 1,121 ≈ 766 for a triage or double-check call, 76.6 + 0.342 × 1,121 ≈ 460 for an
// urgency check. A draft's 920 prompt, 180 output and 60 thinking tokens are the estimate.
export const TOKENS_PER_CHAR = 0.342;

type CallTokens = { intercept: number; perChar: number; output: number; thinking: number };

const CALL_TOKENS: Readonly<Record<SendKind, CallTokens>> = {
  triage: { intercept: 382.6, perChar: TOKENS_PER_CHAR, output: 45, thinking: 40 },
  shadow: { intercept: 382.6, perChar: TOKENS_PER_CHAR, output: 45, thinking: 40 },
  cue: { intercept: 76.6, perChar: TOKENS_PER_CHAR, output: 6, thinking: 83 },
  draft: { intercept: 920, perChar: 0, output: 180, thinking: 60 },
};

// One list price: from when it applies, and USD per million input and output tokens.
export type Price = { from: number; input: number; output: number };

type PriceTable = readonly [Price, ...Price[]];

const FLASH: PriceTable = [
  { from: Number.NEGATIVE_INFINITY, input: 0.75, output: 3.75 },
  { from: Date.parse('2027-01-01T00:00:00Z'), input: 1.5, output: 7.5 },
];

// The bundled price table per cloud model (POLICY's allowlist), oldest price first.
export const PRICES: Readonly<Record<string, PriceTable>> = {
  'gemini-3.8-flash': FLASH,
  'gemini-3.5-flash-lite': [{ from: Number.NEGATIVE_INFINITY, input: 0.3, output: 2.5 }],
};

const DEFAULT_PRICES = PRICES[POLICY.cloud_model_id.default] ?? FLASH;

// A call's estimated prompt tokens: the kind's intercept plus its share of the ticket's length.
export function promptTokens(kind: SendKind, chars: number): number {
  const tokens = CALL_TOKENS[kind];
  const length = Number.isFinite(chars) && chars > 0 ? chars : 0;
  return tokens.intercept + tokens.perChar * length;
}

// The price of the model on the call's date. A model the table doesn't know is priced as the
// default cloud model.
export function priceAt(modelId: string, at: number): Price {
  const table = PRICES[modelId] ?? DEFAULT_PRICES;
  let price = table[0];
  for (const entry of table) if (at >= entry.from) price = entry;
  return price;
}

// One cloud call's estimated cost at list price, in whole micro-USD.
export function callCostMicro(call: {
  kind: SendKind;
  chars: number;
  modelId: string;
  at: number;
}): number {
  const tokens = CALL_TOKENS[call.kind];
  const price = priceAt(call.modelId, call.at);
  return Math.round(
    promptTokens(call.kind, call.chars) * price.input +
      (tokens.output + tokens.thinking) * price.output,
  );
}
