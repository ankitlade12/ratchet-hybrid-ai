// The one place the cloud scripts reach gcloud and Google APIs, and the one place that decides what
// they may print (T-01-18). Every gcloud call is pinned to the project and quiet, with gcloud's
// prompt to enable an API turned off, so nothing runs against the default project or enables an API
// by accident (T-01-19, T-01-20). The access token stays in this module's memory: it is never
// printed and never put in a child's environment. Errors carry statuses and a short reason only,
// never gcloud's stderr or a response body, which can name the signed-in account, the billing
// account or other projects' budgets.
import { execFileSync } from 'node:child_process';
import { PROJECT_ID } from '../../apps/web/src/platform/firebase-config.ts';

// An error whose message is safe to print: fixed text, statuses and counts only.
export class CloudError extends Error {}

export type GcloudFailure =
  | 'SERVICE_DISABLED'
  | 'NOT_AUTHENTICATED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'NOT_INSTALLED'
  | 'TIMED_OUT'
  | 'OTHER';

export class GcloudError extends CloudError {
  readonly status: number | null;
  readonly reason: GcloudFailure;
  constructor(status: number | null, reason: GcloudFailure) {
    super(`gcloud failed with status ${status ?? 'none'} (${reason})`);
    this.status = status;
    this.reason = reason;
  }
}

export class GoogleApiError extends CloudError {
  readonly httpStatus: number;
  readonly errorStatus: string;
  constructor(httpStatus: number, errorStatus: string) {
    super(`HTTP ${httpStatus} ${errorStatus}`);
    this.httpStatus = httpStatus;
    this.errorStatus = errorStatus;
  }
}

export type GoogleRequest = { method?: 'GET' | 'POST' | 'PATCH'; body?: unknown };
export type GoogleResponse = { status: number; json: unknown };
export type Retried<T> = { value: T; done: boolean };
export type Mode = 'check' | 'apply';

const GCLOUD_TIMEOUT_MS = 120_000;
const MAX_WAIT_MS = 60_000;

// The first match names the failure. gcloud reports a disabled API as PERMISSION_DENIED with reason
// SERVICE_DISABLED, so that pattern comes first.
const FAILURE_PATTERNS: readonly (readonly [RegExp, GcloudFailure])[] = [
  [/SERVICE_DISABLED|has not been used in project|it is disabled/, 'SERVICE_DISABLED'],
  [
    /gcloud auth login|active account|[Rr]eauthentication|refreshing your current auth tokens/,
    'NOT_AUTHENTICATED',
  ],
  [/PERMISSION_DENIED/, 'PERMISSION_DENIED'],
  [/NOT_FOUND/, 'NOT_FOUND'],
  [/INVALID_ARGUMENT/, 'INVALID_ARGUMENT'],
];

// Reads one property of outside data without trusting its shape.
export function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// An enum value from a Google API, printed only when it looks like one (STATE_NAME). The fallback
// stands in for a missing value.
export function enumText(value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  return /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'unrecognized';
}

function gcloudFailure(error: unknown): GcloudError {
  const code = field(error, 'code');
  if (code === 'ENOENT') return new GcloudError(null, 'NOT_INSTALLED');
  if (code === 'ETIMEDOUT') return new GcloudError(null, 'TIMED_OUT');
  const status = field(error, 'status');
  const stderr = field(error, 'stderr');
  const text = typeof stderr === 'string' ? stderr : '';
  const reason = FAILURE_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? 'OTHER';
  return new GcloudError(typeof status === 'number' ? status : null, reason);
}

// Runs gcloud without a shell and returns its stdout. stderr is captured, never passed through.
export function gcloud(args: readonly string[]): string {
  try {
    return execFileSync('gcloud', [...args, '--project', PROJECT_ID, '--quiet'], {
      encoding: 'utf8',
      env: { ...process.env, CLOUDSDK_CORE_SHOULD_PROMPT_TO_ENABLE_API: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GCLOUD_TIMEOUT_MS,
    });
  } catch (error) {
    throw gcloudFailure(error);
  }
}

let token: string | undefined;

export function accessToken(): string {
  token ??= gcloud(['auth', 'print-access-token']).trim();
  if (token === '') throw new CloudError('gcloud printed no access token');
  return token;
}

// Google's error.status is an enum name such as PERMISSION_DENIED. Nothing else in an error body,
// the message included, is ever printed.
function errorStatusOf(json: unknown): string {
  const status = field(field(json, 'error'), 'status');
  return typeof status === 'string' && /^[A-Z_]{1,64}$/.test(status) ? status : 'UNKNOWN';
}

// Calls a Google API as the signed-in gcloud user, billed to this project's quota.
export async function googleJson(
  url: string,
  request: GoogleRequest = {},
): Promise<GoogleResponse> {
  const authorization = `Bearer ${accessToken()}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: request.method ?? 'GET',
      headers: {
        authorization,
        'x-goog-user-project': PROJECT_ID,
        'content-type': 'application/json',
      },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
    });
  } catch {
    // The URL can name the billing account, so the message leaves it out.
    throw new CloudError('network error calling a Google API');
  }
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new GoogleApiError(response.status, errorStatusOf(json));
  return { status: response.status, json };
}

// Calls fn until until(value) holds or timeoutMs has passed, waiting 1 s, 2 s, 4 s and so on, at
// most a minute, between calls. It returns the last value either way, so the caller can report
// what it last saw (S6).
export async function retry<T>(
  fn: () => Promise<T>,
  until: (value: T) => boolean,
  timeoutMs: number,
  onWait?: (last: T, waitMs: number) => void,
): Promise<Retried<T>> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    const value = await fn();
    if (until(value)) return { value, done: true };
    const wait = Math.min(1000 * 2 ** attempt, MAX_WAIT_MS, deadline - Date.now());
    if (wait <= 0) return { value, done: false };
    onWait?.(value, wait);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

// What a script may print when it fails: a CloudError's message, or else only the error's name
// (a JSON.parse message, for one, quotes the text it could not read).
export function failureText(error: unknown): string {
  if (error instanceof CloudError) return error.message;
  return error instanceof Error ? error.name : 'unknown error';
}

// --check is the default; anything but one of the two flags is refused.
export function parseMode(argv: readonly string[]): Mode | null {
  if (argv.length === 0 || (argv.length === 1 && argv[0] === '--check')) return 'check';
  if (argv.length === 1 && argv[0] === '--apply') return 'apply';
  return null;
}

// A Unix tool whose reader has gone away is stopped by SIGPIPE and exits with 128 + 13.
const SIGPIPE_STATUS = 141;

// Runs a script's main and turns a throw into one FAIL line and exit code 1. It sets exitCode
// instead of calling exit(), so output piped to another command is flushed first. When the reader
// stops early (grep -q, head), the script stops quietly with the SIGPIPE status rather than
// crashing on its next write; every script can be re-run, so stopping mid-run is safe.
export function runMain(label: string, main: (argv: string[]) => Promise<number>): void {
  process.stdout.on('error', (error) => {
    if (field(error, 'code') !== 'EPIPE') throw error;
    process.exit(SIGPIPE_STATUS);
  });
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.log(`FAIL ${label}: ${failureText(error)}`);
      process.exitCode = 1;
    },
  );
}
