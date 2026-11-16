import type { ShellFacts } from '@ratchet/bridge';
import type { Surface } from '../platform/embed.ts';
import { assertRedacted, type Secret, toHex } from './redact.ts';

export type CheckId =
  | 'fresh-load'
  | 'idb-marker'
  | 'anon-uid'
  | 'appcheck-token'
  | 'prompt-api'
  | 'framed-by'
  | 'selection-handoff'
  | 'panel-gesture'
  | 'google-link'
  | 'copy';

export type DetailValue = string | number | boolean | null;
export type Detail = Record<string, DetailValue>;

// What a check function returns; runCheck adds the id and the duration.
export type CheckOutcome = { ok: boolean; detail: Detail };
export type CheckResult = { id: CheckId; ok: boolean; ms: number; detail: Detail };

export type CopiedBy = 'button' | 'manual';

// The Day-0 results payload, the matrix's only results channel (D-16). ratchetDay0 stays the
// first key, so its compact JSON always starts with {"ratchetDay0":1.
export type Day0Payload = {
  ratchetDay0: 1;
  runId: string;
  at: string;
  surface: Surface;
  copiedBy: CopiedBy;
  checks: readonly CheckResult[];
  shell: ShellFacts | null;
};

export type PayloadInput = Omit<Day0Payload, 'ratchetDay0' | 'at'>;

const MAX_DETAIL_STRING = 64;
export const MAX_PAYLOAD_BYTES = 16 * 1024;

// Runs one check. Each check has its own try and catch, so one failure never stops the matrix.
// A failure records only the error's code: a message can quote the very value it is about (C-16).
export async function runCheck(
  id: CheckId,
  check: () => CheckOutcome | Promise<CheckOutcome>,
  now: () => number = () => performance.now(),
): Promise<CheckResult> {
  const start = now();
  let outcome: CheckOutcome;
  try {
    const { ok, detail } = await check();
    outcome = { ok: ok === true, detail: cleanDetail(detail) };
  } catch (error) {
    outcome = { ok: false, detail: { code: errorCode(error) } };
  }
  return { id, ok: outcome.ok, ms: Math.round(now() - start), detail: outcome.detail };
}

// A string code when the error has one (Firebase's 'auth/…'), else its name. A DOMException's
// code is a legacy number that says nothing, so its name ('NotAllowedError') is used instead.
export function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'unknown';
  if ('code' in error && typeof error.code === 'string' && error.code !== '') {
    return error.code.slice(0, MAX_DETAIL_STRING);
  }
  if ('name' in error && typeof error.name === 'string' && error.name !== '') {
    return error.name.slice(0, MAX_DETAIL_STRING);
  }
  return 'unknown';
}

function cleanDetail(detail: Detail): Detail {
  const clean: Detail = {};
  for (const [key, value] of Object.entries(detail)) clean[key] = cleanValue(value);
  return clean;
}

// The types guarantee DetailValue, but a value parsed from outside data arrives untyped.
// (JSON already writes a non-finite number as null.)
function cleanValue(value: unknown): DetailValue {
  if (typeof value === 'string') return value.slice(0, MAX_DETAIL_STRING);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return null;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError(label, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function timeoutError(label: string, ms: number): Error {
  const error = new Error(`${label} timed out after ${ms} ms`);
  error.name = 'TimeoutError';
  return Object.assign(error, { code: `timeout/${label}` });
}

// Builds the payload and refuses it when it holds a secret or exceeds 16 KB, so no copy and no
// screen ever shows a payload that failed either check.
export function buildPayload(
  input: PayloadInput,
  secrets: readonly Secret[],
  now: () => Date = () => new Date(),
): Day0Payload {
  const payload: Day0Payload = {
    ratchetDay0: 1,
    runId: input.runId,
    at: now().toISOString(),
    surface: input.surface,
    copiedBy: input.copiedBy,
    checks: input.checks,
    shell: input.shell,
  };
  assertRedacted(payload, secrets);
  if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > MAX_PAYLOAD_BYTES) {
    throw new Error('diagnostics: payload over 16 KB');
  }
  return payload;
}

// The one serialization of a payload, compact JSON, for the button and the on-page text alike, so
// both start with {"ratchetDay0":1 and plan 01-07's clipboard capture accepts either.
export function serializePayload(payload: Day0Payload): string {
  return JSON.stringify(payload);
}

// 8 random hex characters, made once per page load.
export function newRunId(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(4)));
}
