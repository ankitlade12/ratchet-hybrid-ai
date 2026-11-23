// The test build's model adapter (D-30, AF-17): answers come from the page's
// globalThis.__RATCHET_SCRIPT__, never from Gemini. Only a test-mode build loads this module
// (live-root's MODE branch), the Workspace labels every answer it gives, and the post-build graph
// check fails any production build that contains the marker below.
import {
  type Availability,
  type CapturedError,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type TaskKey,
  type Tier,
} from '@ratchet/router';

export const SCRIPTED_MARKER = 'ratchet-scripted-adapter';

// One scripted answer: the first call whose task, tier and match (a substring of the request's
// prompt) fit answers, streaming `text` in `chunks` pieces, `firstDelayMs` before the first and
// `delayMs` between the rest. A call with `error` throws it instead.
export type ScriptedCall = {
  task: TaskKey;
  tier: Tier;
  match?: string;
  text: string;
  chunks?: number;
  delayMs?: number;
  firstDelayMs?: number;
  error?: CapturedError;
  finishReason?: string;
};
export type RatchetScript = { availability: Availability; calls: ScriptedCall[] };
export type ScriptedAdapter = ModelAdapter & { readonly marker: typeof SCRIPTED_MARKER };

const AVAILABILITY: readonly Availability[] = [
  'available',
  'downloadable',
  'downloading',
  'unavailable',
];

// The page's script, checked before use: the harness writes it, but it arrives as plain data.
export function readScript(value: unknown): RatchetScript {
  const script = value as Partial<RatchetScript> | null;
  const calls = script?.calls;
  if (
    script === null ||
    typeof script !== 'object' ||
    !AVAILABILITY.includes(script.availability as Availability) ||
    !Array.isArray(calls) ||
    !calls.every(
      (call) =>
        typeof call === 'object' &&
        call !== null &&
        (call.task === 'triage' || call.task === 'urgency_check' || call.task === 'draft') &&
        (call.tier === 'device' || call.tier === 'cloud') &&
        typeof call.text === 'string',
    )
  ) {
    throw new TypeError('__RATCHET_SCRIPT__ is not a valid script');
  }
  return { availability: script.availability as Availability, calls };
}

// `text` in `count` pieces, the last one possibly shorter.
function pieces(text: string, count: number): string[] {
  const n = Math.max(1, Math.floor(count));
  const size = Math.max(1, Math.ceil(text.length / n));
  const parts: string[] = [];
  for (let start = 0; start < text.length; start += size)
    parts.push(text.slice(start, start + size));
  return parts.length === 0 ? [''] : parts;
}

function abortError(tier: Tier): ModelCallError {
  return new ModelCallError({ tier, name: 'AbortError', message: 'The call was aborted' });
}

function wait(ms: number, tier: Tier, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(tier));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(tier));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function fits(call: ScriptedCall, request: ModelRequest): boolean {
  return (
    call.task === request.task &&
    call.tier === request.tier &&
    (call.match === undefined || request.prompt.includes(call.match))
  );
}

export function createScriptedAdapter(script: RatchetScript): ScriptedAdapter {
  return {
    kind: 'recorded',
    marker: SCRIPTED_MARKER,
    async availability() {
      return script.availability;
    },
    async generate(request, io) {
      // The live adapter's rule: text leaves the device only with this ticket's permit.
      if (request.tier === 'cloud' && io.permit?.ticketId !== request.ticketId) {
        throw new ModelCallError({
          tier: 'cloud',
          name: 'CloudPermitMissing',
          message: 'Cloud call requires a permit for this ticket',
        });
      }
      const call = script.calls.find((candidate) => fits(candidate, request));
      if (call === undefined) {
        throw new ModelCallError({
          tier: request.tier,
          name: 'ScriptMiss',
          message: 'No scripted call fits this request',
        });
      }
      const first = call.firstDelayMs ?? 0;
      if (call.error !== undefined) {
        await wait(first, request.tier, io.signal);
        throw new ModelCallError({ ...call.error });
      }
      // Scripted time, so the reported latencies are as deterministic as the script.
      let elapsed = 0;
      let firstTextMs: number | null = null;
      for (const [index, piece] of pieces(call.text, call.chunks ?? 1).entries()) {
        const delay = index === 0 ? first : (call.delayMs ?? 0);
        await wait(delay, request.tier, io.signal);
        elapsed += delay;
        if (piece === '') continue;
        firstTextMs ??= elapsed;
        io.onText?.(piece, elapsed);
      }
      return {
        text: call.text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: elapsed,
        firstTextMs,
        finishReason: call.finishReason ?? 'STOP',
        usage: null,
      };
    },
  };
}
