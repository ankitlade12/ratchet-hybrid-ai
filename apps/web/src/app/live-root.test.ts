import { expect, test, vi } from 'vitest';

// APP-02: AI Logic runs behind App Check with reCAPTCHA Enterprise tokens that refresh themselves
// (the 12 h tokens), never limited-use ones, and App Check starts before getAI, which captures it
// from the app. The Firebase SDK is replaced at its edge by stubs that record what the Workspace's
// live boot asks for; every other export stays real. Remote Config stops the boot right after AI
// starts, so nothing else runs.
const seen = vi.hoisted(() => ({
  order: [] as string[],
  appCheckApp: undefined as unknown,
  appCheckOptions: undefined as Record<string, unknown> | undefined,
  aiApp: undefined as unknown,
  aiOptions: undefined as Record<string, unknown> | undefined,
}));
const STOP = vi.hoisted(() => new Error('stub Remote Config: the boot stops here'));

vi.mock('firebase/app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/app')>()),
  initializeApp: () => {
    seen.order.push('initializeApp');
    return { name: 'stub-app' };
  },
}));
vi.mock('firebase/app-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/app-check')>()),
  ReCaptchaEnterpriseProvider: class {
    siteKey: string;
    constructor(siteKey: string) {
      this.siteKey = siteKey;
    }
  },
  initializeAppCheck: (app: unknown, options: Record<string, unknown>) => {
    seen.order.push('initializeAppCheck');
    seen.appCheckApp = app;
    seen.appCheckOptions = options;
    return { stub: 'app-check' };
  },
  getToken: () => {
    seen.order.push('getToken');
    return new Promise(() => {});
  },
}));
vi.mock('firebase/ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/ai')>()),
  getAI: (app: unknown, options: Record<string, unknown>) => {
    seen.order.push('getAI');
    seen.aiApp = app;
    seen.aiOptions = options;
    return { stub: 'ai' };
  },
}));
vi.mock('firebase/remote-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/remote-config')>()),
  getRemoteConfig: () => {
    seen.order.push('getRemoteConfig');
    throw STOP;
  },
}));

const { fetchIntervalMs, startWorkspace } = await import('./live-root.ts');
const { ReCaptchaEnterpriseProvider } = await import('firebase/app-check');
const { GoogleAIBackend } = await import('firebase/ai');
const { RECAPTCHA_SITE_KEY } = await import('../platform/firebase-config.ts');

test('the live boot starts App Check with self-refreshing reCAPTCHA Enterprise tokens before AI, and never asks AI for limited-use tokens (APP-02)', async () => {
  // No script on this page, so the boot is the live one, and the stub stops it after AI starts.
  await expect(startWorkspace()).rejects.toBe(STOP);
  // One getToken reads App Check's answer at an online boot (D-21, watchAppCheckRefusal): the same
  // self-refreshing token App Check fetches as it starts, never a limited-use one.
  expect(seen.order).toEqual([
    'initializeApp',
    'initializeAppCheck',
    'getToken',
    'getAI',
    'getRemoteConfig',
  ]);

  const provider = seen.appCheckOptions?.provider;
  expect(provider).toBeInstanceOf(ReCaptchaEnterpriseProvider);
  expect((provider as { siteKey?: unknown }).siteKey).toBe(RECAPTCHA_SITE_KEY);
  expect(seen.appCheckOptions?.isTokenAutoRefreshEnabled).toBe(true);

  // AI finds App Check through the app it starts on, so both start on the same app.
  expect(seen.aiApp).toBe(seen.appCheckApp);
  expect(seen.aiOptions?.backend).toBeInstanceOf(GoogleAIBackend);
  expect(seen.aiOptions?.useLimitedUseAppCheckTokens ?? false).toBe(false);
});

// D-30: behind the real-time updates, Remote Config's fallback fetch runs at most every 30 minutes
// in production (the SDK's default is 12 hours); vite dev keeps a minute so edits show.
test('Remote Config fetches at most every 30 minutes in production, and every minute under vite dev', () => {
  expect(fetchIntervalMs('production')).toBe(30 * 60_000);
  expect(fetchIntervalMs('test')).toBe(30 * 60_000);
  expect(fetchIntervalMs('development')).toBe(60_000);
});
