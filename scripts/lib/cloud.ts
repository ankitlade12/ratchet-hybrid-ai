// RED stub: the contract's names and types, with the naive bodies the tests must catch. gcloud runs
// unpinned with its stderr passed through, API calls carry no credentials, errors print whatever
// they hold, and retry tries once.
import { execFileSync } from 'node:child_process';

export class CloudError extends Error {}

export type GcloudFailure =
  | 'SERVICE_DISABLED'
  | 'NOT_AUTHENTICATED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'NOT_INSTALLED'
  | 'OTHER';

export class GcloudError extends CloudError {
  readonly status: number | null = null;
  readonly reason: GcloudFailure = 'OTHER';
}

export class GoogleApiError extends CloudError {
  readonly httpStatus: number = 0;
  readonly errorStatus: string = 'UNKNOWN';
}

export type GoogleRequest = { method?: string; body?: unknown };
export type GoogleResponse = { status: number; json: unknown };
export type Retried<T> = { value: T; done: boolean };

export function gcloud(args: readonly string[]): string {
  return execFileSync('gcloud', [...args], { encoding: 'utf8' });
}

export function accessToken(): string {
  return gcloud(['auth', 'print-access-token']);
}

export async function googleJson(url: string, init: GoogleRequest = {}): Promise<GoogleResponse> {
  const response = await fetch(url, { method: init.method, body: JSON.stringify(init.body) });
  const json: unknown = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(json));
  return { status: response.status, json };
}

export async function retry<T>(
  fn: () => Promise<T>,
  until: (value: T) => boolean,
  _timeoutMs: number,
  _onWait?: (last: T, waitMs: number) => void,
): Promise<Retried<T>> {
  const value = await fn();
  return { value, done: until(value) };
}

export function failureText(error: unknown): string {
  return String(error);
}
