// RED stub: the contract's names and types, with the research's first draft in the bodies (the
// undocumented :* port wildcard, five referrer cases with no near misses) and checks that trust
// the key as it is.

export type ApiTarget = { service: string; methods?: string[] };
export type ApiKey = { name: string; referrers: string[]; apiTargets: ApiTarget[] };
export type ReferrerCase = { referrer: string | null; expected: 200 | 403 };
export type ReferrerObservation = { referrer: string | null; status: number };
export type CaseResult = { name: string; expected: 200 | 403; status: number; ok: boolean };
export type MatrixVerdict = { ok: boolean; results: CaseResult[] };
export type KeyPlan = 'no-change' | 'update';

export const DESIRED_REFERRERS: readonly string[] = [
  'https://ratchet-hybrid-ai.web.app/*',
  'https://ratchet-hybrid-ai.firebaseapp.com/*',
  'http://localhost:*/*',
];

export const REFERRER_CASES: readonly ReferrerCase[] = [
  { referrer: 'https://ratchet-hybrid-ai.web.app/', expected: 200 },
  { referrer: 'https://ratchet-hybrid-ai.firebaseapp.com/', expected: 200 },
  { referrer: 'http://localhost:5173/', expected: 200 },
  { referrer: null, expected: 403 },
  { referrer: 'https://evil.example/', expected: 403 },
];

export function referrerStateOk(_key: ApiKey): boolean {
  return true;
}

export function apiTargetsUnchanged(before: ApiKey, after: ApiKey): boolean {
  return before.apiTargets.length === after.apiTargets.length;
}

export function evaluateReferrerMatrix(observed: readonly ReferrerObservation[]): MatrixVerdict {
  const results = observed.map((o) => ({
    name: o.referrer ?? '(none)',
    expected: 200 as const,
    status: o.status,
    ok: o.status === 200,
  }));
  return { ok: results.every((result) => result.ok), results };
}

export function planKeyUpdate(_key: ApiKey): KeyPlan {
  return 'update';
}

export function keyUpdateArgs(name: string): string[] {
  return [
    'services',
    'api-keys',
    'update',
    name,
    '--clear-restrictions',
    `--allowed-referrers=${DESIRED_REFERRERS.join(',')}`,
  ];
}

export function parseApiKey(_value: unknown): ApiKey {
  return { name: '', referrers: [], apiTargets: [] };
}
