import type { ShellFacts } from '@ratchet/bridge';
import type { Surface } from '../platform/embed.ts';
import type { Secret } from './redact.ts';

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

// RED stub with spike 002's step(): the error detail is the code plus the message, and nothing
// is cut.
export async function runCheck(
  id: CheckId,
  check: () => CheckOutcome | Promise<CheckOutcome>,
  now: () => number = () => performance.now(),
): Promise<CheckResult> {
  const start = now();
  try {
    const { ok, detail } = await check();
    return { id, ok, ms: Math.round(now() - start), detail };
  } catch (error) {
    const e = error as { code?: string; message?: string };
    const code = `${e?.code ?? ''} ${String(e?.message ?? error).slice(0, 240)}`;
    return { id, ok: false, ms: Math.round(now() - start), detail: { code } };
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms),
    ),
  ]);
}

// RED stub with spike 002's result message.
export function buildPayload(
  input: PayloadInput,
  _secrets: readonly Secret[],
  now: () => Date = () => new Date(),
): Day0Payload {
  return { type: 'spike002-result', ...input, at: now().toISOString() } as unknown as Day0Payload;
}

export function newRunId(): string {
  return crypto.randomUUID().slice(0, 8);
}
