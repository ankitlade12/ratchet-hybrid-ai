// The triage and urgency JSON Schemas (D-16, D-18), built from the taxonomy. They use only type,
// properties, enum and required: Chrome rejects a responseConstraint it does not support, and one
// minimal schema serves the device and, on branch responseJsonSchema, the cloud.
import { CATEGORY_KEYS, SENTIMENTS, TRIAGE_KEYS, URGENCY_KEYS } from './taxonomy.ts';

export type StringSchema = { type: 'string'; enum?: readonly string[] };
export type ObjectSchema = {
  type: 'object';
  properties: Record<string, StringSchema>;
  required: readonly string[];
};
export type CloudSchemaBranch = 'responseJsonSchema' | 'responseSchema';

const TRIAGE_PROPERTIES: Record<(typeof TRIAGE_KEYS)[number], StringSchema> = {
  category: { type: 'string', enum: [...CATEGORY_KEYS] },
  urgency: { type: 'string', enum: [...URGENCY_KEYS] },
  sentiment: { type: 'string', enum: [...SENTIMENTS] },
  order_id: { type: 'string' },
  product: { type: 'string' },
  customer_name: { type: 'string' },
  amount: { type: 'string' },
};

// Properties in TRIAGE_KEYS order, category first, so a model that follows schema order streams
// the category before anything else.
export const TRIAGE_SCHEMA: ObjectSchema = {
  type: 'object',
  properties: Object.fromEntries(TRIAGE_KEYS.map((key) => [key, TRIAGE_PROPERTIES[key]])),
  required: [...TRIAGE_KEYS],
};

export const URGENCY_SCHEMA: ObjectSchema = {
  type: 'object',
  properties: { urgency: { type: 'string', enum: [...URGENCY_KEYS] } },
  required: ['urgency'],
};

export const SCHEMA_VERSIONS = { triage: 'triage-1', urgency: 'urgency-1' } as const;

// The exact text the prompt-fitting token estimate counts for a schema (D-26).
export function schemaText(schema: ObjectSchema): string {
  return JSON.stringify(schema);
}

// D-18's cloud schema branch and output cap, measured by the D-21 live probe on 2026-11-16 (Chrome
// 157, firebase 13.3.0, gemini-3.8-flash, thinking LOW, the real cloud triage prompt). Branch
// responseJsonSchema passed on all 5 tickets: HTTP 200, the text starts with {"category", the 7 keys
// parse in TRIAGE_KEYS order and finishReason is STOP, with the category in the first chunk. The
// largest thoughts plus candidates count was 115 tokens and no call ended with MAX_TOKENS, so the
// cap is 4096 (8192 only past 1024 or on a MAX_TOKENS, research Pitfall 8).
export const CLOUD_SCHEMA_BRANCH: CloudSchemaBranch = 'responseJsonSchema';
export const CLOUD_MAX_OUTPUT_TOKENS: number = 4096;
