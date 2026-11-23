import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { APP_CHECK_TIMEOUT_MS, watchAppCheckAfterOfflineBoot } from './appcheck-health.ts';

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
