// The browser key's HTTP-referrer restriction (D-21, ENV-03). The key ships in every page, so anyone
// can copy it: the referrer list keeps other sites from using it, and the key must never carry the
// Gemini API, which would make it billable by anyone (Pitfall 1).
//
//   node scripts/key-referrers.ts [--check]   read the key, then probe the referrer matrix
//   node scripts/key-referrers.ts --apply     set the referrers if they differ, then check
//
// The update sends --allowed-referrers only. gcloud 550 field-masks it to
// restrictions.browser_key_restrictions, and re-sending the API targets could only lose them.
// Output is PASS or FAIL lines with counts and statuses, never the key's ID or a response body.
// Exit 3 means approval is needed: the API Keys API is disabled (approval item 5).
import { isDeepStrictEqual } from 'node:util';
import { API_KEY, PROJECT_ID, PROJECT_NUMBER } from '../apps/web/src/platform/firebase-config.ts';
import { HOSTED_ORIGIN } from '../packages/bridge/src/origins.ts';
import { CloudError, field, GcloudError, gcloud, parseMode, retry, runMain } from './lib/cloud.ts';

export type ApiTarget = { service: string; methods?: string[] };
// The parsed key, with only the fields this script reads.
export type ApiKey = { name: string; referrers: string[]; apiTargets: ApiTarget[] };
export type ReferrerCase = { referrer: string | null; expected: 200 | 403 };
export type ReferrerObservation = { referrer: string | null; status: number };
export type CaseResult = { name: string; expected: 200 | 403; status: number; ok: boolean };
export type MatrixVerdict = { ok: boolean; results: CaseResult[] };
export type KeyPlan = 'no-change' | 'update';

const GEMINI_API = 'generativelanguage.googleapis.com';
// Read-only, and what the Auth SDK fetches first.
const PROBE_URL = `https://identitytoolkit.googleapis.com/v1/projects?key=${API_KEY}`;
// Referrer changes take minutes to apply (Pitfall 13).
const PROPAGATION_MS = 10 * 60_000;

export const DESIRED_REFERRERS: readonly string[] = [
  `${HOSTED_ORIGIN}/*`,
  `https://${PROJECT_ID}.firebaseapp.com/*`,
  // No port: Google matches any port when it is left out; the :* wildcard is undocumented.
  'http://localhost/*',
];

// Written out instead of built from the constants, so the matrix checks them rather than echoing
// them. The refused cases include three near misses of the allowed hosts.
export const REFERRER_CASES: readonly ReferrerCase[] = [
  { referrer: 'https://ratchet-hybrid-ai.web.app/', expected: 200 },
  { referrer: 'https://ratchet-hybrid-ai.firebaseapp.com/', expected: 200 },
  { referrer: 'http://localhost:5173/', expected: 200 },
  { referrer: 'http://localhost:4173/', expected: 200 },
  { referrer: null, expected: 403 },
  { referrer: 'https://evil.example/', expected: 403 },
  { referrer: 'https://ratchet-hybrid-ai.web.app.evil.example/', expected: 403 },
  { referrer: 'https://evil-ratchet-hybrid-ai.web.app/', expected: 403 },
  { referrer: 'http://127.0.0.1:5173/', expected: 403 },
];

// The referrers are exactly the three patterns, and the key keeps a list of allowed APIs that
// leaves the Gemini API out. A key with no API targets may call every API, the Gemini API too.
export function referrerStateOk(key: ApiKey): boolean {
  const referrers = new Set(key.referrers);
  return (
    referrers.size === DESIRED_REFERRERS.length &&
    DESIRED_REFERRERS.every((referrer) => referrers.has(referrer)) &&
    key.apiTargets.length > 0 &&
    key.apiTargets.every((target) => target.service !== GEMINI_API)
  );
}

export function apiTargetsUnchanged(before: ApiKey, after: ApiKey): boolean {
  return isDeepStrictEqual(before.apiTargets, after.apiTargets);
}

// One result per case. A case with no observed status counts as status 0, so an empty run fails.
export function evaluateReferrerMatrix(observed: readonly ReferrerObservation[]): MatrixVerdict {
  const results = REFERRER_CASES.map(({ referrer, expected }) => {
    const status = observed.find((o) => o.referrer === referrer)?.status ?? 0;
    return { name: referrer ?? '(none)', expected, status, ok: status === expected };
  });
  return { ok: results.every((result) => result.ok), results };
}

export function planKeyUpdate(key: ApiKey): KeyPlan {
  return referrerStateOk(key) ? 'no-change' : 'update';
}

export function keyUpdateArgs(name: string): string[] {
  return [
    'services',
    'api-keys',
    'update',
    name,
    `--allowed-referrers=${DESIRED_REFERRERS.join(',')}`,
  ];
}

const unreadable = () => new CloudError('unexpected api-keys describe output');
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function parseTarget(value: unknown): ApiTarget {
  const service = field(value, 'service');
  const methods = field(value, 'methods');
  if (typeof service !== 'string') throw unreadable();
  if (methods === undefined) return { service };
  if (!isStringArray(methods)) throw unreadable();
  return { service, methods: [...methods] };
}

// Reads `gcloud services api-keys describe --format=json`. Google leaves empty fields out, so a
// missing list reads as empty; a field of the wrong type is refused.
export function parseApiKey(value: unknown): ApiKey {
  const name = field(value, 'name');
  const restrictions = field(value, 'restrictions');
  const referrers = field(field(restrictions, 'browserKeyRestrictions'), 'allowedReferrers') ?? [];
  const targets = field(restrictions, 'apiTargets') ?? [];
  if (typeof name !== 'string' || !isStringArray(referrers) || !Array.isArray(targets)) {
    throw unreadable();
  }
  return { name, referrers: [...referrers], apiTargets: targets.map(parseTarget) };
}

function lookupKeyName(): string {
  const name = gcloud(['services', 'api-keys', 'lookup', API_KEY, '--format=value(name)']).trim();
  if (!name.startsWith(`projects/${PROJECT_NUMBER}/locations/global/keys/`)) {
    throw new CloudError('api-keys lookup returned no key of this project');
  }
  return name;
}

function describeKey(name: string): ApiKey {
  const output = gcloud(['services', 'api-keys', 'describe', name, '--format=json']);
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw unreadable();
  }
  return parseApiKey(parsed);
}

function stateLine(key: ApiKey): string {
  const set = DESIRED_REFERRERS.filter((referrer) => key.referrers.includes(referrer)).length;
  const others = key.referrers.filter((referrer) => !DESIRED_REFERRERS.includes(referrer)).length;
  const gemini = key.apiTargets.some((target) => target.service === GEMINI_API);
  return [
    `${referrerStateOk(key) ? 'PASS' : 'FAIL'} key restriction:`,
    `referrers ${set} of ${DESIRED_REFERRERS.length} set, ${others} others;`,
    `API targets ${key.apiTargets.length}; Gemini API target ${gemini ? 'present' : 'absent'}`,
  ].join(' ');
}

async function probe(referrer: string | null): Promise<ReferrerObservation> {
  try {
    const headers: Record<string, string> = referrer === null ? {} : { referer: referrer };
    const response = await fetch(PROBE_URL, { headers, redirect: 'manual' });
    await response.body?.cancel();
    return { referrer, status: response.status };
  } catch {
    return { referrer, status: 0 };
  }
}

async function probeMatrix(): Promise<MatrixVerdict> {
  return evaluateReferrerMatrix(await Promise.all(REFERRER_CASES.map((c) => probe(c.referrer))));
}

async function check(name: string): Promise<number> {
  const key = describeKey(name);
  console.log(stateLine(key));
  if (!referrerStateOk(key)) return 1;
  const { value: verdict } = await retry(
    probeMatrix,
    (v) => v.ok,
    PROPAGATION_MS,
    (v, wait) => {
      const waiting = v.results.filter((result) => !result.ok).length;
      console.error(
        `retry: ${waiting} of ${v.results.length} referrer cases not as expected yet; next in ${Math.ceil(wait / 1000)} s`,
      );
    },
  );
  for (const result of verdict.results) {
    const expectation = result.expected === 200 ? 'allowed' : 'refused';
    console.log(
      `${result.ok ? 'PASS' : 'FAIL'} referrer ${result.name} ${expectation} (status ${result.status})`,
    );
  }
  return verdict.ok ? 0 : 1;
}

async function apply(name: string): Promise<number> {
  const before = describeKey(name);
  if (planKeyUpdate(before) === 'no-change') {
    console.log('apply: no change');
    return check(name);
  }
  try {
    gcloud(keyUpdateArgs(name));
  } catch (error) {
    if (error instanceof GcloudError && error.reason === 'SERVICE_DISABLED') {
      console.log('FAIL api-keys API disabled: approval item 5 required');
      return 3;
    }
    throw error;
  }
  const after = describeKey(name);
  const kept = apiTargetsUnchanged(before, after);
  console.log(
    `${kept ? 'PASS' : 'FAIL'} key update kept the API targets (${after.apiTargets.length} of ${before.apiTargets.length})`,
  );
  if (!kept || !referrerStateOk(after)) {
    console.log(stateLine(after));
    return 1;
  }
  console.log('apply: changed');
  return check(name);
}

async function main(argv: string[]): Promise<number> {
  const mode = parseMode(argv);
  if (mode === null) {
    console.error('usage: node scripts/key-referrers.ts [--check | --apply]');
    return 1;
  }
  const name = lookupKeyName();
  return mode === 'apply' ? apply(name) : check(name);
}

if (import.meta.main) runMain('key-referrers', main);
