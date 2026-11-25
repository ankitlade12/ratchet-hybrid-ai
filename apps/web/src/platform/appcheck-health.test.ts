import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  APP_CHECK_TIMEOUT_MS,
  watchAppCheckAfterOfflineBoot,
  watchAppCheckRefusal,
} from './appcheck-health.ts';

// D-44 (research Pitfall 1): a page that booted offline with no valid cached token never loads
// reCAPTCHA, so App Check's getToken never settles and cloud calls would time out in silence. Back
// online, the watch races getToken against 5 s and says so when it loses; a page that booted
// online arms nothing.
beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function rig(options: { bootedOffline: boolean; token: () => Promise<unknown> }) {
  const target = new EventTarget();
  const onStuck = vi.fn();
  const onRecovered = vi.fn();
  const getToken = vi.fn(options.token);
  const stop = watchAppCheckAfterOfflineBoot({
    bootedOffline: options.bootedOffline,
    getToken,
    onStuck,
    onRecovered,
    timeoutMs: APP_CHECK_TIMEOUT_MS,
    target,
  });
  const online = () => target.dispatchEvent(new Event('online'));
  return { onStuck, onRecovered, getToken, stop, online };
}

const never = () => new Promise<never>(() => {});

describe('after an offline boot', () => {
  test('the timeout is 5 s', () => {
    expect(APP_CHECK_TIMEOUT_MS).toBe(5_000);
  });

  test('an online event whose getToken never settles is stuck after 5 s, not before', async () => {
    const { onStuck, getToken, online } = rig({ bootedOffline: true, token: never });
    expect(getToken).not.toHaveBeenCalled();
    online();
    expect(getToken).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS - 1);
    expect(onStuck).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  test('a getToken that resolves in time leaves it unstuck', async () => {
    const { onStuck, online } = rig({
      bootedOffline: true,
      token: () => Promise.resolve({ token: 'never-shown' }),
    });
    online();
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS * 2);
    expect(onStuck).not.toHaveBeenCalled();
  });

  test('a getToken that rejects in time settled, so it is not stuck: the cloud’s errors say the rest', async () => {
    const { onStuck, online } = rig({
      bootedOffline: true,
      token: () => Promise.reject(Object.assign(new Error('x'), { code: 'appCheck/throttled' })),
    });
    online();
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS * 2);
    expect(onStuck).not.toHaveBeenCalled();
  });

  test('a getToken that resolves after the timeout recovers', async () => {
    let resolve: (value: unknown) => void = () => {};
    const { onStuck, onRecovered, online } = rig({
      bootedOffline: true,
      token: () => new Promise((settle) => (resolve = settle)),
    });
    online();
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS);
    expect(onStuck).toHaveBeenCalledTimes(1);
    expect(onRecovered).not.toHaveBeenCalled();
    resolve({ token: 'late' });
    await vi.advanceTimersByTimeAsync(0);
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  test('only the first online event checks', async () => {
    const { getToken, online } = rig({ bootedOffline: true, token: never });
    online();
    online();
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS);
    online();
    expect(getToken).toHaveBeenCalledTimes(1);
  });

  test('stop() before reconnecting disarms it', async () => {
    const { onStuck, getToken, stop, online } = rig({ bootedOffline: true, token: never });
    stop();
    online();
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS);
    expect(getToken).not.toHaveBeenCalled();
    expect(onStuck).not.toHaveBeenCalled();
  });
});

describe('after an online boot', () => {
  test('it arms nothing', async () => {
    const { onStuck, getToken, online } = rig({ bootedOffline: false, token: never });
    online();
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS * 2);
    expect(getToken).not.toHaveBeenCalled();
    expect(onStuck).not.toHaveBeenCalled();
  });
});

// D-21 with Firestore enforced: Team and the Dashboard make no cloud call, so a page that booted
// online reads App Check's answer once, and a refusal raises E1/E14 as a refused cloud call would
// (seen live on 2026-11-24: a refused browser's dashboard said "Loading your team's counts…" forever).
describe('a refusal at an online boot (D-21, E1, E14)', () => {
  // App Check's FirebaseError: its code, and for an exchange that answered, the HTTP status in
  // customData.httpStatus (@firebase/app-check's fetch-status-error, initial-throttle, throttled).
  const failure = (code: string, httpStatus?: number) =>
    Object.assign(new Error('kettle'), {
      code,
      customData: httpStatus === undefined ? {} : { httpStatus },
    });

  async function refused(error: unknown): Promise<boolean> {
    const onRefused = vi.fn();
    watchAppCheckRefusal({
      bootedOffline: false,
      getToken: () => Promise.reject(error),
      onRefused,
    });
    await vi.advanceTimersByTimeAsync(0);
    return onRefused.mock.calls.length > 0;
  }

  test.each([
    ['appCheck/fetch-status-error', 403],
    ['appCheck/fetch-status-error', 401],
    ['appCheck/initial-throttle', 403],
    ['appCheck/initial-throttle', 401],
    ['appCheck/throttled', 403],
    ['appCheck/throttled', 401],
  ])('%s after HTTP %i is a refusal', async (code, status) => {
    expect(await refused(failure(code, status))).toBe(true);
  });

  test('appCheck/recaptcha-error is a refusal: reCAPTCHA can’t load, and a reload is the advice', async () => {
    expect(await refused(failure('appCheck/recaptcha-error'))).toBe(true);
  });

  // Review A WR-04: App Check throttles any status but 200. A 5xx or a 429 backs off and recovers
  // on its own, so it must not mark the page blocked for its whole life.
  test.each([
    ['appCheck/fetch-status-error', 503],
    ['appCheck/fetch-status-error', 429],
    ['appCheck/initial-throttle', 500],
    ['appCheck/initial-throttle', 503],
    ['appCheck/initial-throttle', 429],
    ['appCheck/throttled', 503],
    ['appCheck/throttled', 429],
  ])('%s after HTTP %i is no refusal: it passes', async (code, status) => {
    expect(await refused(failure(code, status))).toBe(false);
  });

  test('a throttle that carries no status is no refusal', async () => {
    expect(await refused(failure('appCheck/throttled'))).toBe(false);
    expect(
      await refused(Object.assign(new Error('kettle'), { code: 'appCheck/initial-throttle' })),
    ).toBe(false);
  });

  test('a token, a network failure or any other error is not', async () => {
    const onRefused = vi.fn();
    for (const getToken of [
      () => Promise.resolve({ token: 'unread' }),
      () => Promise.reject(failure('appCheck/fetch-network-error')),
      () => Promise.reject(failure('appCheck/fetch-network-error', 403)),
      () => Promise.reject(new Error('kettle')),
    ]) {
      watchAppCheckRefusal({ bootedOffline: false, getToken, onRefused });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(onRefused).not.toHaveBeenCalled();
  });

  test('a page that booted offline leaves it to the offline watch', () => {
    const getToken = vi.fn(() => Promise.reject(failure('appCheck/throttled')));
    watchAppCheckRefusal({ bootedOffline: true, getToken, onRefused: vi.fn() });
    expect(getToken).not.toHaveBeenCalled();
  });
});
