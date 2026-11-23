import { afterEach, expect, test, vi } from 'vitest';

// Code review IN-04: the App Check SDK reads its debug-token global once, at its first
// initializeAppCheck, so a judge's stored token must be applied by whatever initializes App Check
// first, the Workspace's boot or /diagnostics alike. The SDK is replaced by one that records the
// global as it initializes; the token here is a made-up UUID, never a real one.
const appCheck = vi.hoisted(() => ({ calls: 0, token: undefined as unknown }));
vi.mock('firebase/app', () => ({ initializeApp: () => ({ name: 'test-app' }) }));
vi.mock('firebase/app-check', () => ({
  initializeAppCheck: () => {
    appCheck.calls += 1;
    appCheck.token = (
      globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }
    ).FIREBASE_APPCHECK_DEBUG_TOKEN;
    return {};
  },
  ReCaptchaEnterpriseProvider: class {},
}));
vi.mock('firebase/auth', () => ({
  initializeAuth: () => ({}),
  browserPopupRedirectResolver: {},
  indexedDBLocalPersistence: {},
}));

const { getFirebase } = await import('./firebase.ts');
const { JUDGE_TOKEN_KEY } = await import('./judge-token.ts');

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN;
});

test('/diagnostics initializes App Check with the judge token this browser keeps', () => {
  const token = '00000000-0000-4000-8000-000000000000';
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === JUDGE_TOKEN_KEY ? token : null),
    setItem: () => {},
    removeItem: () => {},
  });
  getFirebase();
  expect(appCheck.calls).toBe(1);
  expect(appCheck.token).toBe(token);
});
