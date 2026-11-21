import {
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  type HandoffMessage,
  type OpenOutcome,
  type ShellFacts,
} from '@ratchet/bridge';
import type { AppCheck } from 'firebase/app-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EmbedWindow, Surface } from '../platform/embed.ts';
import { checkAppCheckToken, classifyTokenSource, jwtIssuedAt } from './checks/appcheck.ts';
import { copyPayload, countCopyEvents } from './checks/clipboard.ts';
import { checkFramedBy, checkPromptApi, type OnDeviceAnswer } from './checks/environment.ts';
import {
  checkAnonUid,
  checkGoogleLink,
  googleLinkOutcome,
  type UserLike,
} from './checks/identity.ts';
import {
  checkPanelGesture,
  checkSelectionHandoff,
  runOpens,
  selectionStats,
} from './checks/shell.ts';
import { summarizeMarkers } from './checks/storage.ts';
import { pageState, planPage, RUN_ORDER, upsertCheck } from './page.ts';
import { assertRedacted, hashPrefix } from './redact.ts';
import {
  buildPayload,
  type CheckId,
  type CheckResult,
  type Detail,
  newRunId,
  type PayloadInput,
  runCheck,
  serializePayload,
  withTimeout,
} from './run.ts';

// Planted secrets: a uid as long as a Firebase uid, and a token as long as an App Check JWT.
const UID = 'Xq7Lm2Pz9Rt4Vb8Nc1Kd5Fg3Hj6W';
const TOKEN = `tok${'A1b2C3d4'.repeat(37)}Z`;
// Their SHA-256 prefixes, computed with node:crypto rather than with the code under test.
const UID_HASH = 'b0832d94';
const TOKEN_HASH = '1b4e36f1';
const SECRET_FOUND = 'diagnostics: payload holds a secret';

function result(id: CheckId, ok = true, detail: Detail = {}): CheckResult {
  return { id, ok, ms: 1, detail };
}

function input(checks: CheckResult[]): PayloadInput {
  return { runId: 'a1b2c3d4', surface: 'tab', copiedBy: 'button', checks, shell: null };
}

// A clock that answers the given times in order.
function clock(...times: number[]): () => number {
  return () => times.shift() ?? Number.NaN;
}

describe('hashPrefix', () => {
  it('gives the FIPS 180-2 SHA-256 test vector for abc', async () => {
    expect(await hashPrefix('abc')).toBe('ba7816bf');
  });

  it('gives as many hex characters as asked for', async () => {
    expect(await hashPrefix('abc', 16)).toBe('ba7816bf8f01cfea');
  });

  it('hashes the uid instead of showing any part of it', async () => {
    expect(await hashPrefix(UID)).toBe(UID_HASH);
  });
});

describe('assertRedacted', () => {
  it('refuses a payload that holds the planted uid', () => {
    const payload = { checks: [{ detail: { uidHash: UID_HASH, uid: UID } }] };
    expect(() => assertRedacted(payload, [UID, TOKEN])).toThrow(SECRET_FOUND);
  });

  it('refuses a payload that holds the planted token', () => {
    const payload = { checks: [{ detail: { tokenHash: TOKEN_HASH, token: TOKEN } }] };
    expect(() => assertRedacted(payload, [UID, TOKEN])).toThrow(SECRET_FOUND);
  });

  it('refuses the first 64 characters of the token, all that a detail string keeps', () => {
    const payload = { checks: [{ detail: { token: TOKEN.slice(0, 64) } }] };
    expect(() => assertRedacted(payload, [UID, TOKEN])).toThrow(SECRET_FOUND);
  });

  it('passes a payload that holds only the hash prefixes', () => {
    const payload = { checks: [{ detail: { uidHash: UID_HASH, tokenHash: TOKEN_HASH } }] };
    expect(() => assertRedacted(payload, [UID, TOKEN])).not.toThrow();
  });

  it('skips a secret that is empty or not known yet', () => {
    const payload = { checks: [{ detail: { code: 'auth/network-request-failed' } }] };
    expect(() => assertRedacted(payload, ['', null, undefined])).not.toThrow();
  });
});

describe('buildPayload', () => {
  const at = () => new Date('2026-11-16T12:00:00.000Z');

  it('starts with "ratchetDay0":1 and carries the run, time, surface, copy path, checks and shell', () => {
    const checks = [result('idb-marker')];
    const payload = buildPayload(input(checks), [UID, TOKEN], at);
    expect(Object.keys(payload)).toEqual([
      'ratchetDay0',
      'runId',
      'at',
      'surface',
      'copiedBy',
      'checks',
      'shell',
    ]);
    expect(payload).toEqual({
      ratchetDay0: 1,
      runId: 'a1b2c3d4',
      at: '2026-11-16T12:00:00.000Z',
      surface: 'tab',
      copiedBy: 'button',
      checks,
      shell: null,
    });
    expect(JSON.stringify(payload).startsWith('{"ratchetDay0":1,')).toBe(true);
  });

  it('refuses a payload whose checks hold the planted uid', () => {
    const checks = [result('anon-uid', true, { uidHash: UID_HASH, uid: UID })];
    expect(() => buildPayload(input(checks), [UID, TOKEN], at)).toThrow(SECRET_FOUND);
  });

  it('refuses a payload whose checks hold the planted token', () => {
    const checks = [result('appcheck-token', true, { tokenHash: TOKEN_HASH, token: TOKEN })];
    expect(() => buildPayload(input(checks), [UID, TOKEN], at)).toThrow(SECRET_FOUND);
  });

  it('builds a payload that carries only their hash prefixes', () => {
    const checks = [
      result('anon-uid', true, { uidHash: UID_HASH }),
      result('appcheck-token', true, { tokenHash: TOKEN_HASH, tokenLength: TOKEN.length }),
    ];
    const text = JSON.stringify(buildPayload(input(checks), [UID, TOKEN], at));
    expect(text).toContain(UID_HASH);
    expect(text).not.toContain(UID);
    expect(text).not.toContain(TOKEN);
  });

  it('refuses a payload over 16 KB', () => {
    const checks = Array.from({ length: 300 }, () =>
      result('copy', true, { note: 'x'.repeat(64) }),
    );
    expect(() => buildPayload(input(checks), [], at)).toThrow('diagnostics: payload over 16 KB');
  });
});

describe('newRunId', () => {
  it('is 8 hex characters', () => {
    expect(newRunId()).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('runCheck', () => {
  it('records ms as the difference of the injected clock', async () => {
    const check = await runCheck('idb-marker', () => ({ ok: true, detail: {} }), clock(100, 350));
    expect(check).toEqual({ id: 'idb-marker', ok: true, ms: 250, detail: {} });
  });

  it('records a check that reports ok false as failed, with its detail', async () => {
    const check = await runCheck('prompt-api', () => ({
      ok: false,
      detail: { lmType: 'undefined', called: false },
    }));
    expect(check).toMatchObject({ ok: false, detail: { lmType: 'undefined', called: false } });
  });

  it('records only the code of an error that carries one, never its message', async () => {
    const failing = () => {
      const error = new Error(`could not reach the server for ${UID}`);
      throw Object.assign(error, { code: 'auth/network-request-failed' });
    };
    const check = await runCheck('anon-uid', failing, clock(0, 5));
    expect(check).toEqual({
      id: 'anon-uid',
      ok: false,
      ms: 5,
      detail: { code: 'auth/network-request-failed' },
    });
  });

  it('records the name of a plain Error', async () => {
    const check = await runCheck('idb-marker', () => {
      throw new Error('quota exceeded');
    });
    expect(check.detail).toEqual({ code: 'Error' });
  });

  it('records the name of a DOMException, whose numeric code says nothing', async () => {
    const check = await runCheck('copy', async () => {
      throw new DOMException('Document is not focused.', 'NotAllowedError');
    });
    expect(check.detail).toEqual({ code: 'NotAllowedError' });
  });

  it('records unknown for a thrown value that is not an error, never the value', async () => {
    const check = await runCheck('copy', () => {
      throw { reason: UID };
    });
    expect(check.detail).toEqual({ code: 'unknown' });
  });

  it('cuts detail strings to 64 characters', async () => {
    const check = await runCheck('framed-by', () => ({
      ok: true,
      detail: { framedBy: 'x'.repeat(100) },
    }));
    expect(check.detail.framedBy).toBe('x'.repeat(64));
  });

  it('keeps only ok and detail from what the check returns', async () => {
    const returned = { ok: true, detail: { uidHash: UID_HASH }, uid: UID };
    const check = await runCheck('anon-uid', () => returned);
    expect(Object.keys(check)).toEqual(['id', 'ok', 'ms', 'detail']);
    expect(JSON.stringify(check)).not.toContain(UID);
  });

  it('turns a detail value that is not a string, number, boolean or null into null', async () => {
    const parsed = JSON.parse(`{"user":{"uid":"${UID}"},"count":3}`);
    const check = await runCheck('anon-uid', () => ({ ok: true, detail: parsed }));
    expect(check.detail).toEqual({ user: null, count: 3 });
  });
});

describe('withTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects with code timeout/<label> when the time runs out', async () => {
    vi.useFakeTimers();
    // Caught as a value at once, so the rejection is never unhandled while the timers advance.
    const caught = withTimeout(new Promise<never>(() => {}), 15_000, 'getToken').catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await caught).toMatchObject({ name: 'TimeoutError', code: 'timeout/getToken' });
  });

  it('settles with the promise when it wins, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve('ready'), 15_000, 'getToken')).resolves.toBe('ready');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('summarizeMarkers', () => {
  const none = {
    sawTab: false,
    tabRunId: null,
    tabAgeMs: null,
    sawPanel: false,
    panelRunId: null,
    panelAgeMs: null,
  };

  it('reports the tab marker a panel page finds, with its run and age, and adds the panel entry', () => {
    const existing = { tab: { runId: 'aaaa1111', at: 1_000 } };
    expect(summarizeMarkers(existing, 'panel', 5_000, 'bbbb2222')).toEqual({
      seen: { ...none, sawTab: true, tabRunId: 'aaaa1111', tabAgeMs: 4_000 },
      markers: { tab: { runId: 'aaaa1111', at: 1_000 }, panel: { runId: 'bbbb2222', at: 5_000 } },
    });
  });

  it('reports no tab marker when only an earlier panel page wrote one', () => {
    const existing = { panel: { runId: 'cccc3333', at: 2_000 } };
    expect(summarizeMarkers(existing, 'panel', 5_000, 'bbbb2222')).toEqual({
      seen: { ...none, sawPanel: true, panelRunId: 'cccc3333', panelAgeMs: 3_000 },
      markers: { panel: { runId: 'bbbb2222', at: 5_000 } },
    });
  });

  it.each([
    { stored: 'nothing', existing: undefined },
    { stored: 'a string', existing: 'markers' },
    { stored: 'a marker whose runId is not a string', existing: { tab: { runId: 7, at: 1_000 } } },
    { stored: 'a marker whose at is not a number', existing: { tab: { runId: 'a1', at: 'noon' } } },
    {
      stored: 'a marker whose at is not finite',
      existing: { tab: { runId: 'a1', at: Number.NaN } },
    },
    { stored: 'a marker for no known surface', existing: { popup: { runId: 'a1', at: 1_000 } } },
  ])('treats $stored as no markers', ({ existing }) => {
    expect(summarizeMarkers(existing, 'tab', 5_000, 'dddd4444')).toEqual({
      seen: none,
      markers: { tab: { runId: 'dddd4444', at: 5_000 } },
    });
  });
});

describe('checkAnonUid', () => {
  type FakeAuth = { currentUser: UserLike | null; authStateReady(): Promise<void> };

  // Auth restores a persisted user only when authStateReady settles, as the SDK does.
  function fakeAuth(persisted: UserLike | null) {
    const auth: FakeAuth = {
      currentUser: null,
      async authStateReady() {
        auth.currentUser = persisted;
      },
    };
    const signIn = vi.fn(async (a: FakeAuth) => {
      const user = { uid: UID, providerData: [] };
      a.currentUser = user;
      return { user };
    });
    return { auth, signIn };
  }

  it('reuses the persisted session, shows the uid only as its hash and hands the uid back apart', async () => {
    const { auth, signIn } = fakeAuth({ uid: UID, providerData: [] });
    const outcome = await checkAnonUid(auth, signIn);
    expect(outcome).toEqual({
      ok: true,
      detail: { uidHash: UID_HASH, reusedSession: true, providers: 'anonymous' },
      uid: UID,
    });
    expect(signIn).not.toHaveBeenCalled();
  });

  it('signs in anonymously once when no session was persisted', async () => {
    const { auth, signIn } = fakeAuth(null);
    const outcome = await checkAnonUid(auth, signIn);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(outcome.detail).toEqual({
      uidHash: UID_HASH,
      reusedSession: false,
      providers: 'anonymous',
    });
  });

  it('names the providers of a linked user', async () => {
    const { auth, signIn } = fakeAuth({ uid: UID, providerData: [{ providerId: 'google.com' }] });
    expect((await checkAnonUid(auth, signIn)).detail.providers).toBe('google.com');
  });
});

describe('pageState', () => {
  const loadChecks = RUN_ORDER.map((id) => result(id));

  it.each(['tab', 'other'] as const)(
    'on a %s page reports checks done once every load check is recorded',
    (surface) => {
      expect(
        pageState({ surface, checks: loadChecks.slice(0, -1), hasUser: true }).checksDone,
      ).toBe(false);
      expect(pageState({ surface, checks: loadChecks, hasUser: true }).checksDone).toBe(true);
    },
  );

  it('in the panel waits for both shell checks before reporting checks done', () => {
    const state = (checks: CheckResult[]) => pageState({ surface: 'panel', checks, hasUser: true });
    expect(state(loadChecks).checksDone).toBe(false);
    expect(state([...loadChecks, result('selection-handoff', false)]).checksDone).toBe(false);
    expect(state([...loadChecks, result('panel-gesture', false)]).checksDone).toBe(false);
    expect(
      state([...loadChecks, result('selection-handoff', false), result('panel-gesture', false)])
        .checksDone,
    ).toBe(true);
  });

  it('counts the checks that passed', () => {
    const checks = RUN_ORDER.map((id, i) => result(id, i !== 0));
    expect(pageState({ surface: 'tab', checks, hasUser: true })).toMatchObject({
      passed: RUN_ORDER.length - 1,
      total: RUN_ORDER.length,
    });
  });

  it('enables Sign in with Google only once anon-uid has finished with a current user', () => {
    const before = [result('fresh-load'), result('appcheck-token'), result('idb-marker')];
    const after = [...before, result('anon-uid')];
    expect(pageState({ surface: 'panel', checks: before, hasUser: true }).signInEnabled).toBe(
      false,
    );
    expect(pageState({ surface: 'panel', checks: after, hasUser: false }).signInEnabled).toBe(
      false,
    );
    expect(pageState({ surface: 'panel', checks: after, hasUser: true }).signInEnabled).toBe(true);
  });
});

describe('upsertCheck', () => {
  it('appends a check not yet recorded', () => {
    const first = result('fresh-load');
    expect(upsertCheck([first], result('copy'))).toEqual([first, result('copy')]);
  });

  it('replaces an earlier result for the same check in place, so the payload holds the latest', () => {
    const [load, handoff, gesture] = [
      result('fresh-load'),
      result('selection-handoff', false),
      result('panel-gesture', false),
    ];
    const newer = result('selection-handoff', true, { received: true });
    expect(upsertCheck([load, handoff, gesture], newer)).toEqual([load, newer, gesture]);
  });
});

describe('RUN_ORDER', () => {
  it('runs fresh-load, then App Check first after Firebase starts, then the rest', () => {
    expect(RUN_ORDER).toEqual([
      'fresh-load',
      'appcheck-token',
      'idb-marker',
      'anon-uid',
      'prompt-api',
      'framed-by',
    ]);
  });
});

describe('planPage', () => {
  it.each(['?probe=frame', '?surface=panel&probe=frame'])(
    'in probe mode (%s) runs no check and asks for exactly one child frame',
    (search) => {
      expect(planPage(search)).toEqual({ probe: true, checks: [], childFrames: 1 });
    },
  );

  it.each(['', '?surface=panel', '?probe=other'])(
    'for %j runs the load checks and frames nothing',
    (search) => {
      expect(planPage(search)).toEqual({ probe: false, checks: RUN_ORDER, childFrames: 0 });
    },
  );
});

const ISSUED = 1_763_290_000; // JWT iat, in seconds

function base64url(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// A JWT-shaped token as long as an App Check token: a header, the claims, a 342-character
// signature (an RS256 signature in base64url).
function jwt(claims: Record<string, unknown>): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const signature = Array.from({ length: 342 }, (_, i) => alphabet[(i * 37 + 11) % 64]).join('');
  return `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url(claims)}.${signature}`;
}

describe('jwtIssuedAt', () => {
  it('reads iat from the base64url claims segment', () => {
    const token = jwt({ iat: ISSUED, sub: 'a??>>' });
    // The claims encode to both url-safe characters, so plain base64 decoding would fail.
    expect(token.split('.')[1]).toMatch(/-/);
    expect(token.split('.')[1]).toMatch(/_/);
    expect(jwtIssuedAt(token)).toBe(ISSUED);
  });

  it.each([
    { why: 'one segment', token: 'not-a-jwt' },
    // Readable claims, but no signature: not a JWS, so not an App Check token.
    { why: 'two segments', token: `${base64url({ alg: 'none' })}.${base64url({ iat: ISSUED })}` },
    { why: 'claims that are not base64url', token: 'e30.!!!.c2ln' },
    { why: 'claims that are not JSON', token: `e30.${btoa('not json')}.c2ln` },
    { why: 'no iat', token: jwt({ sub: 'app' }) },
    { why: 'an iat that is not a number', token: jwt({ iat: '1763290000' }) },
  ])('gives null for a token with $why', ({ token }) => {
    expect(jwtIssuedAt(token)).toBeNull();
  });
});

describe('classifyTokenSource', () => {
  // The page loaded 100 s after ISSUED.
  const timeOrigin = (ISSUED + 100) * 1_000;

  it.each([
    {
      when: 'minted 100 s before load, read in 12 ms',
      iat: ISSUED,
      ms: 12,
      minted: true,
      cache: true,
    },
    {
      when: 'minted 100 s before load, read in 1 s',
      iat: ISSUED,
      ms: 1_000,
      minted: true,
      cache: false,
    },
    {
      when: 'minted 100 s before load, read in 200 ms',
      iat: ISSUED,
      ms: 200,
      minted: true,
      cache: false,
    },
    {
      when: 'minted 6 s before load, read in 12 ms',
      iat: ISSUED + 94,
      ms: 12,
      minted: true,
      cache: true,
    },
    {
      when: 'minted 5 s before load, within the skew margin',
      iat: ISSUED + 95,
      ms: 12,
      minted: false,
      cache: false,
    },
    {
      when: 'issued after the page loaded',
      iat: ISSUED + 102,
      ms: 12,
      minted: false,
      cache: false,
    },
    { when: 'with no iat', iat: null, ms: 12, minted: false, cache: false },
  ])('a token $when: mintedBeforeLoad $minted, fromCache $cache', ({ iat, ms, minted, cache }) => {
    expect(classifyTokenSource({ iat, getTokenMs: ms, timeOrigin })).toEqual({
      mintedBeforeLoad: minted,
      fromCache: cache,
    });
  });
});

describe('checkAppCheckToken', () => {
  const appCheck: AppCheck = {
    app: { name: '[DEFAULT]', options: {}, automaticDataCollectionEnabled: false },
  };
  const timeOrigin = (ISSUED + 100) * 1_000;

  function fetching(token: string) {
    return vi.fn(async (_appCheck: AppCheck, _forceRefresh?: boolean) => ({ token }));
  }

  it('reports the cached token by its hash, length, iat and latency, and hands the token back apart', async () => {
    const token = jwt({ iat: ISSUED, sub: 'app' });
    const getToken = fetching(token);
    const now = clock(4_000, 4_012);
    const outcome = await checkAppCheckToken(appCheck, timeOrigin, { getToken, now });
    expect(getToken).toHaveBeenCalledWith(appCheck, false);
    expect(outcome).toEqual({
      ok: true,
      detail: {
        tokenHash: await hashPrefix(token),
        tokenLength: token.length,
        iat: ISSUED,
        getTokenMs: 12,
        mintedBeforeLoad: true,
        fromCache: true,
      },
      token,
    });
    expect(() => assertRedacted(outcome.detail, [token])).not.toThrow();
  });

  it('calls a token minted after this page loaded not cached, however fast it came', async () => {
    const token = jwt({ iat: ISSUED + 101, sub: 'app' });
    const outcome = await checkAppCheckToken(appCheck, timeOrigin, {
      getToken: fetching(token),
      now: clock(0, 12),
    });
    expect(outcome.detail).toMatchObject({ mintedBeforeLoad: false, fromCache: false });
  });

  it('is a fail when getToken hands back an empty token', async () => {
    const outcome = await checkAppCheckToken(appCheck, timeOrigin, {
      getToken: fetching(''),
      now: clock(0, 12),
    });
    expect(outcome).toMatchObject({ ok: false, detail: { tokenLength: 0, iat: null } });
  });
});

describe('checkPromptApi', () => {
  const ENGLISH = [{ type: 'text', languages: ['en'] }];
  const NOT_CALLED = { called: false, ms: null, outputLength: null, inferenceSource: null };

  function answering(inferenceSource: string | null) {
    return vi.fn(async (): Promise<OnDeviceAnswer> => ({ text: 'ready', inferenceSource }));
  }

  it('with no LanguageModel global records lmType undefined and never calls the model', async () => {
    const generate = answering('on_device');
    const outcome = await checkPromptApi({ languageModel: undefined, generate });
    // Without the global, firebase/ai would send even an ONLY_ON_DEVICE call to the cloud.
    expect(generate).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      ok: false,
      detail: { lmType: 'undefined', availability: null, ...NOT_CALLED },
    });
  });

  it.each(['downloadable', 'downloading', 'unavailable'] as const)(
    'with availability %s records it and never calls the model',
    async (state) => {
      const languageModel = { availability: vi.fn(async () => state) };
      const generate = answering('on_device');
      const outcome = await checkPromptApi({ languageModel, generate });
      // A call now would start the roughly 4 GB download without consent.
      expect(generate).not.toHaveBeenCalled();
      expect(languageModel.availability).toHaveBeenCalledWith({
        expectedInputs: ENGLISH,
        expectedOutputs: ENGLISH,
      });
      expect(outcome).toEqual({
        ok: false,
        detail: { lmType: typeof languageModel, availability: state, ...NOT_CALLED },
      });
    },
  );

  it('with availability available calls the on-device model once and passes on on_device', async () => {
    const languageModel = { availability: vi.fn(async () => 'available' as const) };
    const generate = answering('on_device');
    const outcome = await checkPromptApi({ languageModel, generate, now: clock(9_000, 9_591) });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      ok: true,
      detail: {
        lmType: typeof languageModel,
        availability: 'available',
        called: true,
        ms: 591,
        outputLength: 5,
        inferenceSource: 'on_device',
      },
    });
  });

  it.each([{ source: 'in_cloud' }, { source: null }])(
    'fails when the answer reports inferenceSource $source, and records it',
    async ({ source }) => {
      const languageModel = { availability: vi.fn(async () => 'available' as const) };
      const outcome = await checkPromptApi({ languageModel, generate: answering(source) });
      expect(outcome.ok).toBe(false);
      expect(outcome.detail).toMatchObject({ called: true, inferenceSource: source });
    },
  );
});

describe('checkFramedBy', () => {
  function frame(isTop: boolean, ancestorOrigins: readonly string[]): EmbedWindow {
    const self = {};
    return {
      self,
      top: isTop ? self : {},
      parent: { postMessage: () => undefined },
      location: { ancestorOrigins },
    };
  }

  it.each([
    {
      surface: 'panel',
      win: frame(false, [EXTENSION_ORIGIN]),
      framedBy: EXTENSION_ORIGIN,
      ok: true,
    },
    { surface: 'tab', win: frame(true, []), framedBy: 'top', ok: true },
    {
      surface: 'other',
      win: frame(false, ['http://localhost:8788']),
      framedBy: 'http://localhost:8788',
      ok: false,
    },
  ] satisfies { surface: Surface; win: EmbedWindow; framedBy: string; ok: boolean }[])(
    'reports what framed a $surface page',
    ({ surface, win, framedBy, ok }) => {
      expect(checkFramedBy(surface, win)).toEqual({ ok, detail: { surface, framedBy } });
    },
  );
});

// A selection as a support agent would hand it over: ticket text.
const TICKET_TEXT = 'Order 4417 never arrived\r\nCustomer: Dana Reyes\nPlease refund';

function handoff(text: string, via: HandoffMessage['via'] = 'executeScript'): HandoffMessage {
  return { v: 1, type: 'ratchet/handoff', id: 'h1', text, at: 1_000, via };
}

describe('selectionStats', () => {
  it('counts characters, and lines split on CRLF, CR or LF', () => {
    expect(selectionStats('a\nb\r\nc')).toEqual({ length: 6, lines: 3 });
    expect(selectionStats('a\rb')).toEqual({ length: 3, lines: 2 });
  });

  it('counts no lines in an empty selection, as the shell counts its open records', () => {
    expect(selectionStats('')).toEqual({ length: 0, lines: 0 });
  });
});

describe('checkSelectionHandoff', () => {
  it('reports the length, lines and read path of a multi-line handoff, never the text', () => {
    const outcome = checkSelectionHandoff(handoff(TICKET_TEXT));
    expect(outcome).toEqual({
      ok: true,
      detail: { received: true, length: TICKET_TEXT.length, lines: 3, via: 'executeScript' },
    });
    for (const word of ['Order', '4417', 'Dana', 'refund']) {
      expect(JSON.stringify(outcome)).not.toContain(word);
    }
  });

  it.each([
    { what: 'a one-line selection', given: handoff('just one line') },
    { what: 'a selectionText fallback', given: handoff('first\nsecond', 'selectionText') },
  ])('is not ok for $what', ({ given }) => {
    expect(checkSelectionHandoff(given).ok).toBe(false);
  });

  it('records received false when no handoff came', () => {
    expect(checkSelectionHandoff(null)).toEqual({
      ok: false,
      detail: { received: false, length: null, lines: null, via: null },
    });
  });
});

// Opens from the session's log, which storage.session keeps across the Site access change: Run A's
// gestures had the host permission, Run B's did not.
function open(
  trigger: OpenOutcome['trigger'],
  at: number,
  hostPermission: boolean,
  { ok = true, lines = 3, via = 'executeScript' }: Partial<OpenOutcome> = {},
): OpenOutcome {
  return { trigger, ok, error: ok ? null : 'Error', at, hostPermission, via, lines };
}

// Facts from a Run A panel page that loaded at 10 000 with the host permission.
function facts(overrides: Partial<ShellFacts> = {}): ShellFacts {
  return {
    extensionId: EXTENSION_ID,
    hostPermission: true,
    panelLoadedAt: 10_000,
    shortcut: 'Ctrl+Shift+Y',
    opens: [],
    onOpenedCount: 2,
    panelLoads: 2,
    ...overrides,
  };
}

describe('runOpens', () => {
  it("keeps only this run's opens, those whose host permission matches the panel page's", () => {
    const runA = open('menu', 1_000, true, { ok: true });
    const runB = open('menu', 20_000, false, { ok: false });
    const shell = facts({ hostPermission: false, panelLoadedAt: 19_000, opens: [runA, runB] });
    expect(runOpens(shell)).toEqual([runB]);
  });
});

describe('checkPanelGesture', () => {
  it("reports each trigger's latest open in this run and passes on a successful menu open", () => {
    const shell = facts({
      opens: [
        open('menu', 9_000, true, { ok: false, lines: 1, via: 'selectionText' }),
        open('menu', 11_000, true, { lines: 3 }),
        open('command', 12_000, true, { lines: 1 }),
      ],
    });
    expect(checkPanelGesture(shell)).toEqual({
      ok: true,
      detail: {
        menuOk: true,
        menuVia: 'executeScript',
        menuLines: 3,
        commandOk: true,
        commandVia: 'executeScript',
        commandLines: 1,
        crossRun: false,
        extensionIdMatches: true,
        hostPermission: true,
        shortcutAssigned: true,
        panelLoads: 2,
        onOpenedCount: 2,
        panelLoadedAt: 10_000,
      },
    });
  });

  it('picks the latest open by its time, not by its place in the log', () => {
    // Two gestures can finish their reads out of order, so the log need not be sorted.
    const shell = facts({
      opens: [open('menu', 12_000, true, { ok: false }), open('menu', 11_000, true)],
    });
    expect(checkPanelGesture(shell)).toMatchObject({ ok: false, detail: { menuOk: false } });
  });

  it('reports null for a trigger this run did not use, and an unassigned shortcut', () => {
    const outcome = checkPanelGesture(facts({ shortcut: '', opens: [open('menu', 11_000, true)] }));
    expect(outcome.detail).toMatchObject({
      commandOk: null,
      commandVia: null,
      commandLines: null,
      shortcutAssigned: false,
    });
  });

  it("is not ok for a page whose run has no menu open, even when an earlier run's succeeded", () => {
    const shell = facts({
      hostPermission: false,
      panelLoadedAt: 19_000,
      opens: [open('menu', 1_000, true), open('command', 20_000, false)],
    });
    expect(checkPanelGesture(shell)).toMatchObject({
      ok: false,
      detail: { menuOk: null, commandOk: true, crossRun: false },
    });
  });

  it('flags crossRun when an open at or after the page loaded has the other host permission', () => {
    // This page loaded with the host permission, then Site access changed while it stayed open.
    const shell = facts({ opens: [open('menu', 11_000, true), open('command', 10_000, false)] });
    expect(checkPanelGesture(shell)).toMatchObject({
      ok: false,
      detail: { menuOk: true, crossRun: true },
    });
  });

  it('does not flag crossRun for an open with the other permission from before the page loaded', () => {
    const shell = facts({ opens: [open('command', 9_999, false), open('menu', 11_000, true)] });
    expect(checkPanelGesture(shell)).toMatchObject({ ok: true, detail: { crossRun: false } });
  });

  it('is not ok for facts that name another extension', () => {
    const shell = facts({
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      opens: [open('menu', 11_000, true)],
    });
    expect(checkPanelGesture(shell)).toMatchObject({
      ok: false,
      detail: { extensionIdMatches: false },
    });
  });

  it('fails with code no-shell-facts when the panel page received none', () => {
    expect(checkPanelGesture(null)).toEqual({ ok: false, detail: { code: 'no-shell-facts' } });
  });
});

describe('googleLinkOutcome', () => {
  it.each([
    ['success', 'completed'],
    ['auth/credential-already-in-use', 'completed'],
    ['auth/provider-already-linked', 'not-exercised'],
    ['no-user', 'not-exercised'],
    ['auth/popup-blocked', 'failed'],
    ['auth/popup-closed-by-user', 'failed'],
    ['auth/network-request-failed', 'failed'],
    ['TypeError', 'failed'],
  ])('%s is %s', (code, outcome) => {
    expect(googleLinkOutcome(code)).toBe(outcome);
  });
});

describe('checkGoogleLink', () => {
  type FakeUser = { uid: string; providerData: { providerId: string }[] };

  it('reports a failed check after two minutes when the popup never settles', async () => {
    vi.useFakeTimers();
    try {
      const pending = checkGoogleLink(
        { currentUser: { uid: UID, providerData: [] } },
        () => new Promise<never>(() => {}),
      );
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(pending).resolves.toMatchObject({
        ok: false,
        detail: { code: 'timeout/google-link', outcome: 'failed' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // An anonymous user, and a popup link that either adds Google or fails with the given code.
  // A successful link hands Auth an updated user, so only a read after the link sees Google.
  function linking(code: string) {
    const auth: { currentUser: FakeUser | null } = { currentUser: { uid: UID, providerData: [] } };
    const link = vi.fn(async (user: FakeUser) => {
      if (code !== 'success') throw Object.assign(new Error('popup'), { code });
      auth.currentUser = { ...user, providerData: [{ providerId: 'google.com' }] };
    });
    return { auth, link };
  }

  it('opens the popup as its first call, before any await, so the click keeps its activation', async () => {
    const { auth, link } = linking('success');
    const pending = checkGoogleLink(auth, link);
    expect(link).toHaveBeenCalledTimes(1);
    await pending;
  });

  it('records a completed link with the uid hash before and after and the providers', async () => {
    const { auth, link } = linking('success');
    expect(await checkGoogleLink(auth, link)).toEqual({
      ok: true,
      detail: {
        code: 'success',
        outcome: 'completed',
        uidHashBefore: UID_HASH,
        uidHashAfter: UID_HASH,
        providers: 'google.com',
      },
    });
  });

  it('counts credential-already-in-use as completed: the popup round trip finished', async () => {
    const { auth, link } = linking('auth/credential-already-in-use');
    expect(await checkGoogleLink(auth, link)).toEqual({
      ok: true,
      detail: {
        code: 'auth/credential-already-in-use',
        outcome: 'completed',
        uidHashBefore: UID_HASH,
        uidHashAfter: UID_HASH,
        providers: 'anonymous',
      },
    });
  });

  it.each([
    { code: 'auth/provider-already-linked', outcome: 'not-exercised' },
    { code: 'auth/popup-blocked', outcome: 'failed' },
  ])('records $code as $outcome, which is not ok', async ({ code, outcome }) => {
    const { auth, link } = linking(code);
    expect(await checkGoogleLink(auth, link)).toMatchObject({
      ok: false,
      detail: { code, outcome },
    });
  });

  it('with no current user opens nothing and records no-user', async () => {
    const link = vi.fn(async (_user: FakeUser) => undefined);
    expect(await checkGoogleLink({ currentUser: null }, link)).toEqual({
      ok: false,
      detail: {
        code: 'no-user',
        outcome: 'not-exercised',
        uidHashBefore: null,
        uidHashAfter: null,
        providers: null,
      },
    });
    expect(link).not.toHaveBeenCalled();
  });
});

// What the page has to report: everything in a payload but the copy path.
const CONTENT = {
  runId: 'a1b2c3d4',
  surface: 'tab',
  checks: [result('anon-uid', true, { uidHash: UID_HASH })],
  shell: null,
} satisfies Omit<PayloadInput, 'copiedBy'>;

describe('copyPayload', () => {
  function clipboard() {
    const writes: string[] = [];
    const writeText = vi.fn(async (text: string) => {
      writes.push(text);
    });
    return { writes, writeText };
  }

  it('writes the compact payload built for the button, as its first call', async () => {
    const board = clipboard();
    const pending = copyPayload(board, CONTENT, [UID, TOKEN], 1);
    // Before any await, inside the click's user activation.
    expect(board.writeText).toHaveBeenCalledTimes(1);
    const outcome = await pending;
    const written = board.writes[0] ?? '';
    expect(board.writes).toHaveLength(1);
    expect(written.startsWith('{"ratchetDay0":1,')).toBe(true);
    const parsed = JSON.parse(written);
    expect(parsed).toMatchObject({ ...CONTENT, ratchetDay0: 1, copiedBy: 'button' });
    // The one serialization: what serializePayload makes of the same payload, compact.
    expect(written).toBe(serializePayload(parsed));
    expect(outcome).toEqual({ ok: true, detail: { length: written.length, copyEvents: 1 } });
  });

  it('records the error name when the clipboard refuses, for the next payload', async () => {
    const refusing = {
      writeText: async () => {
        throw new DOMException('Write permission denied.', 'NotAllowedError');
      },
    };
    expect(await runCheck('copy', () => copyPayload(refusing, CONTENT, []))).toMatchObject({
      ok: false,
      detail: { code: 'NotAllowedError' },
    });
  });

  it('runs the redaction guard on every copy, and writes nothing when it refuses', async () => {
    const board = clipboard();
    const leaking = { ...CONTENT, checks: [result('anon-uid', true, { uid: UID })] };
    expect(await runCheck('copy', () => copyPayload(board, leaking, [UID]))).toMatchObject({
      ok: false,
      detail: { code: 'Error' },
    });
    expect(board.writes).toEqual([]);
  });
});

describe('the manual payload text', () => {
  it('is compact JSON, the same serialization the button writes, starting with {"ratchetDay0":1', () => {
    const text = serializePayload(buildPayload({ ...CONTENT, copiedBy: 'manual' }, [UID, TOKEN]));
    expect(text).toBe(JSON.stringify(JSON.parse(text)));
    expect(text).not.toContain('\n');
    expect(text.startsWith('{"ratchetDay0":1,')).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ copiedBy: 'manual' });
  });
});

describe('countCopyEvents', () => {
  it('counts the copy events on its target until stopped', () => {
    const target = new EventTarget();
    const counter = countCopyEvents(target);
    target.dispatchEvent(new Event('copy'));
    target.dispatchEvent(new Event('copy'));
    target.dispatchEvent(new Event('paste'));
    expect(counter.count()).toBe(2);
    counter.stop();
    target.dispatchEvent(new Event('copy'));
    expect(counter.count()).toBe(2);
  });
});
