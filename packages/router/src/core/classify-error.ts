import type { ReasonCode } from '../events.ts';
import type { CapturedError } from '../ports.ts';

export type CallOutcome = 'agree' | 'disagree' | 'unavailable' | 'bug';
export type ErrorContext = { superseded: boolean; forCheck: boolean };
export type ErrorClassification = {
  outcome: 'unavailable' | 'bug';
  reason: ReasonCode;
  row: number;
  late: boolean;
  backoff: 'none' | 'short' | 'long';
  retry: boolean;
  shedShadow: boolean;
  checkFailed: boolean;
};
type Row = {
  row: number;
  tier: CapturedError['tier'] | 'either';
  match: (err: CapturedError, ctx: ErrorContext) => boolean;
  result?: Partial<ErrorClassification>;
};
const includesAny = (message: string, snippets: string[]) =>
  snippets.some((s) => message.includes(s));
// Messages are lowercased once at the boundary. Message rows intentionally precede names:
// Chromium uses the same exception name for input bugs and output refusals.
export const ERROR_ROWS: readonly Row[] = [
  {
    row: 0,
    tier: 'either',
    match: (_, ctx) => ctx.superseded,
    result: { late: true, retry: false, backoff: 'none' },
  },
  {
    row: 1,
    tier: 'device',
    match: (e) =>
      includesAny(e.message, [
        'unable to create a session',
        'kerrorunknown',
        'kerrorrequestthrottled',
        'kerrorretryableerror',
        'kerrornonretryableerror',
        'untested language',
        'low quality',
        'exceeded output limits',
        'session has been destroyed',
        'model execution service is not available',
      ]),
  },
  {
    row: 2,
    tier: 'device',
    match: (e) =>
      includesAny(e.message, [
        'input is too large',
        'remaining available context',
        'not a supported json schema',
        'request is invalid',
        'specified languages are not supported',
      ]),
    result: { outcome: 'bug', retry: false },
  },
  {
    row: 3,
    tier: 'device',
    match: (e) =>
      [
        'UnknownError',
        'InvalidStateError',
        'OperationError',
        'NotReadableError',
        'AbortError',
        'NotAllowedError',
      ].includes(e.name),
  },
  {
    row: 4,
    tier: 'device',
    match: (e) =>
      ['api-not-enabled', 'unsupported', 'nano_missing'].includes(e.code ?? '') ||
      e.name === 'nano_missing',
    result: { reason: 'nano_missing', retry: false },
  },
  {
    row: 5,
    tier: 'device',
    match: (e) =>
      ['QuotaExceededError', 'NotSupportedError'].includes(e.name) ||
      (e.name === 'Bug' && ['inference-source', 'nano-lock-missing'].includes(e.code ?? '')),
    result: { outcome: 'bug', retry: false },
  },
  {
    row: 6,
    tier: 'cloud',
    match: (e) => e.code === 'fetch-error' && e.status === 429,
    result: { shedShadow: true },
  },
  {
    row: 7,
    tier: 'cloud',
    match: (e) => e.status === 401 || e.status === 403,
    result: { backoff: 'long' },
  },
  {
    row: 8,
    tier: 'cloud',
    match: (e) => e.status !== undefined && e.status >= 400 && e.status < 600,
  },
  {
    row: 9,
    tier: 'cloud',
    match: (e) =>
      ['error', 'response-error', 'parse-failed', 'api-not-enabled'].includes(e.code ?? '') ||
      ['AbortError', 'TimeoutError'].includes(e.name),
  },
  {
    row: 10,
    tier: 'cloud',
    match: (e) =>
      e.name === 'CloudOutputError' && ['max-tokens', 'unparseable'].includes(e.code ?? ''),
  },
  { row: 11, tier: 'either', match: () => true },
];

export function classifyError(err: CapturedError, ctx: ErrorContext): ErrorClassification {
  const normalized = { ...err, message: err.message.toLowerCase() };
  for (const row of ERROR_ROWS) {
    if (row.tier !== 'either' && row.tier !== err.tier) continue;
    if (!row.match(normalized, ctx)) continue;
    return {
      outcome: 'unavailable',
      reason:
        err.tier === 'device'
          ? 'nano_unavailable'
          : ctx.superseded
            ? 'cloud_timeout'
            : 'cloud_unavailable',
      row: row.row,
      late: false,
      backoff: err.tier === 'cloud' ? 'short' : 'none',
      retry: true,
      shedShadow: false,
      checkFailed: ctx.forCheck && err.tier === 'cloud' && row.row >= 6,
      ...row.result,
      ...(row.row === 8 && err.status === 402 ? ({ retry: false, backoff: 'none' } as const) : {}),
    };
  }
  throw new Error('classifyError requires a fallback row');
}
