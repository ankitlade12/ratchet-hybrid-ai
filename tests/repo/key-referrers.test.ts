import { describe, expect, it } from 'vitest';
import {
  type ApiKey,
  type ApiTarget,
  apiTargetsUnchanged,
  DESIRED_REFERRERS,
  evaluateReferrerMatrix,
  keyUpdateArgs,
  type MatrixVerdict,
  parseApiKey,
  planKeyUpdate,
  REFERRER_CASES,
  referrerStateOk,
} from '../../scripts/key-referrers.ts';
import { classifyOAuthLocation } from '../../scripts/probe-oauth-handler.ts';

// The approved referrer list (approval item 4), written out so this test checks the constants the
// script builds it from rather than echoing them.
const APPROVED = [
  'https://ratchet-hybrid-ai.web.app/*',
  'https://ratchet-hybrid-ai.firebaseapp.com/*',
  'http://localhost/*',
];
const NEAR_MISS = 'https://ratchet-hybrid-ai.web.app.evil.example/';

// Recorded fixtures: a subset of the live key's 27 API targets, one with a method list, under a
// plain-word key name (the live key ID is read at run time and never written down).
const KEY_NAME = 'projects/591120156735/locations/global/keys/fixture-key';
const TARGETS: ApiTarget[] = [
  { service: 'identitytoolkit.googleapis.com' },
  { service: 'firebaseappcheck.googleapis.com' },
  { service: 'firebasevertexai.googleapis.com' },
  { service: 'firestore.googleapis.com', methods: ['google.firestore.v1.Firestore.Listen'] },
];

function key(referrers: string[], apiTargets: ApiTarget[] = TARGETS): ApiKey {
  return { name: KEY_NAME, referrers, apiTargets: structuredClone(apiTargets) };
}

function mismatches(verdict: MatrixVerdict): string[] {
  return verdict.results.filter((result) => !result.ok).map((result) => result.name);
}

describe('the allowed referrers', () => {
  it('are exactly the approved three patterns, localhost with no port so any port matches', () => {
    expect([...DESIRED_REFERRERS]).toEqual(APPROVED);
  });
});

describe('referrerStateOk', () => {
  it('holds for the three referrers in any order, with no Gemini API target', () => {
    expect(referrerStateOk(key([...APPROVED].reverse()))).toBe(true);
  });

  it.each<[string, ApiKey]>([
    ['an empty referrer list, as on Nov 15', key([])],
    ['two of the three referrers', key(APPROVED.slice(0, 2))],
    ['a fourth referrer', key([...APPROVED, 'https://evil.example/*'])],
    [
      'a Gemini API target',
      key(APPROVED, [...TARGETS, { service: 'generativelanguage.googleapis.com' }]),
    ],
    ['no API targets, which leaves every API open, the Gemini API included', key(APPROVED, [])],
  ])('fails for %s', (_label, state) => {
    expect(referrerStateOk(state)).toBe(false);
  });
});

describe('apiTargetsUnchanged', () => {
  it('holds for deep-equal target lists', () => {
    expect(apiTargetsUnchanged(key([]), key(APPROVED))).toBe(true);
  });

  it('fails when one method differs', () => {
    const changed = TARGETS.map((target) =>
      target.service === 'firestore.googleapis.com'
        ? { ...target, methods: ['google.firestore.v1.Firestore.Write'] }
        : target,
    );
    expect(apiTargetsUnchanged(key([]), key(APPROVED, changed))).toBe(false);
  });

  it('fails when one target differs', () => {
    const changed = TARGETS.map((target) =>
      target.service === 'firebasevertexai.googleapis.com'
        ? { service: 'generativelanguage.googleapis.com' }
        : target,
    );
    expect(apiTargetsUnchanged(key([]), key(APPROVED, changed))).toBe(false);
  });

  it('fails when the targets are gone', () => {
    expect(apiTargetsUnchanged(key([]), key(APPROVED, []))).toBe(false);
  });
});

describe('planKeyUpdate', () => {
  it('makes no change once the referrers are right', () => {
    expect(planKeyUpdate(key(APPROVED))).toBe('no-change');
  });

  it('updates a key whose referrer list is empty', () => {
    expect(planKeyUpdate(key([]))).toBe('update');
  });
});

describe('keyUpdateArgs', () => {
  it('sends the three referrers and nothing else', () => {
    expect(keyUpdateArgs(KEY_NAME)).toEqual([
      'services',
      'api-keys',
      'update',
      KEY_NAME,
      `--allowed-referrers=${APPROVED.join(',')}`,
    ]);
  });

  it('never sends API targets and never clears the restrictions', () => {
    const args = keyUpdateArgs(KEY_NAME);
    const risky = args.filter(
      (arg) => arg.startsWith('--api-target') || arg.startsWith('--clear-restrictions'),
    );
    expect(risky).toEqual([]);
    expect(args.join(' ')).not.toContain('generativelanguage');
  });
});

describe('the referrer matrix', () => {
  const asExpected = REFERRER_CASES.map((c) => ({ referrer: c.referrer, status: c.expected }));
  const withStatus = (referrer: string | null, status: number) =>
    asExpected.map((o) => (o.referrer === referrer ? { ...o, status } : o));

  it('allows the two Hosting origins and localhost on two ports, and refuses five others', () => {
    const allowed = REFERRER_CASES.filter((c) => c.expected === 200).map((c) => c.referrer);
    const refused = REFERRER_CASES.filter((c) => c.expected === 403).map((c) => c.referrer);
    expect(allowed).toEqual([
      'https://ratchet-hybrid-ai.web.app/',
      'https://ratchet-hybrid-ai.firebaseapp.com/',
      'http://localhost:5173/',
      'http://localhost:4173/',
    ]);
    expect(refused).toEqual([
      null,
      'https://evil.example/',
      NEAR_MISS,
      'https://evil-ratchet-hybrid-ai.web.app/',
      'http://127.0.0.1:5173/',
    ]);
  });

  it('passes when every allowed case got 200 and every refused case got 403', () => {
    const verdict = evaluateReferrerMatrix(asExpected);
    expect(verdict.ok).toBe(true);
    expect(mismatches(verdict)).toEqual([]);
  });

  it('names the web.app.evil.example near miss when it gets 200', () => {
    const verdict = evaluateReferrerMatrix(withStatus(NEAR_MISS, 200));
    expect(verdict.ok).toBe(false);
    expect(mismatches(verdict)).toEqual([NEAR_MISS]);
  });

  it('names an allowed origin that got 403', () => {
    const verdict = evaluateReferrerMatrix(withStatus('http://localhost:4173/', 403));
    expect(verdict.ok).toBe(false);
    expect(mismatches(verdict)).toEqual(['http://localhost:4173/']);
  });

  it('names all five refused cases when an unrestricted key answers everything with 200', () => {
    const verdict = evaluateReferrerMatrix(
      REFERRER_CASES.map((c) => ({ referrer: c.referrer, status: 200 })),
    );
    expect(mismatches(verdict)).toEqual([
      '(none)',
      'https://evil.example/',
      NEAR_MISS,
      'https://evil-ratchet-hybrid-ai.web.app/',
      'http://127.0.0.1:5173/',
    ]);
  });

  it('fails every case it has no status for, rather than passing an empty run', () => {
    const verdict = evaluateReferrerMatrix([]);
    expect(verdict.ok).toBe(false);
    expect(mismatches(verdict)).toHaveLength(REFERRER_CASES.length);
  });
});

describe('parseApiKey', () => {
  it('reads the describe output of the key before any referrer is set', () => {
    const described = {
      name: KEY_NAME,
      displayName: 'Browser key (auto created by Firebase)',
      uid: 'fixture-uid',
      etag: 'W/"fixture-etag"',
      createTime: '2026-11-14T18:00:00.000000Z',
      updateTime: '2026-11-14T18:00:00.000000Z',
      restrictions: { apiTargets: TARGETS, browserKeyRestrictions: {} },
    };
    expect(parseApiKey(described)).toEqual({ name: KEY_NAME, referrers: [], apiTargets: TARGETS });
  });

  it('reads the referrers once they are set', () => {
    const described = {
      name: KEY_NAME,
      restrictions: { apiTargets: TARGETS, browserKeyRestrictions: { allowedReferrers: APPROVED } },
    };
    expect(parseApiKey(described)).toEqual(key(APPROVED));
  });

  it('refuses output it cannot read', () => {
    expect(() => parseApiKey({ name: KEY_NAME, restrictions: { apiTargets: 'all' } })).toThrow(
      /describe output/,
    );
  });
});

// Google's authError is a base64 protocol buffer whose first field is the error code.
const authError = (code: string) =>
  Buffer.from(`\n${String.fromCharCode(code.length)}${code}\u0012\u0001x`, 'latin1').toString(
    'base64',
  );

describe('classifyOAuthLocation', () => {
  it("reads Google's sign-in page as registered", () => {
    const location =
      'https://accounts.google.com/v3/signin/identifier?opparams=x&flowName=GeneralOAuthFlow';
    expect(classifyOAuthLocation(location)).toBe('registered');
  });

  it('reads a redirect_uri_mismatch error page as missing', () => {
    const error = encodeURIComponent(authError('redirect_uri_mismatch'));
    const location = `https://accounts.google.com/signin/oauth/error?authError=${error}&client_id=x`;
    expect(classifyOAuthLocation(location)).toBe('missing');
  });

  it.each<[string, string | null]>([
    ['no Location', null],
    [
      'an error page for another reason',
      `https://accounts.google.com/signin/oauth/error?authError=${encodeURIComponent(authError('invalid_request'))}`,
    ],
    ['an error page with no authError', 'https://accounts.google.com/signin/oauth/error'],
    ['a look-alike host', 'https://accounts.google.com.evil.example/v3/signin/identifier'],
    ['the sign-in path on another host', 'https://evil.example/v3/signin/identifier'],
    ['text that is not a URL', 'v3/signin/identifier'],
  ])('reads %s as unknown', (_label, location) => {
    expect(classifyOAuthLocation(location)).toBe('unknown');
  });
});
