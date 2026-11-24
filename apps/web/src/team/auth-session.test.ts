import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  type AnonMarker,
  type AuthLocks,
  type AuthSeams,
  ensureAnonymousSession,
  PEER_WAIT_MS,
  type SessionUser,
} from './auth-session.ts';

// One storage partition (D-18): the Auth SDK's persisted user and the meta marker are shared by
// every context; each context keeps its own in-memory user, read from storage when its page opened
// and refreshed by the SDK's 800 ms IndexedDB poll (research Pitfall 4).
function partition() {
  let stored: SessionUser | null = null;
  let marker: AnonMarker | null = null;
  let signIns = 0;
  let tail: Promise<unknown> = Promise.resolve();
  const locks: AuthLocks = {
    request(_name, callback) {
      const run = tail.then(() => callback({}));
      tail = run.catch(() => {});
      return run;
    },
  };
  const stops: (() => void)[] = [];

  function context(): AuthSeams {
    // The page read storage when it opened, before any other context signed in.
    let current = stored;
    const listeners = new Set<(user: SessionUser | null) => void>();
    const notify = () => {
      for (const listener of listeners) listener(current);
    };
    const poll = setInterval(() => {
      if (current?.uid !== stored?.uid) {
        current = stored;
        notify();
      }
    }, 800);
    stops.push(() => clearInterval(poll));
    return {
      authStateReady: async () => {},
      currentUser: () => current,
      onIdTokenChanged(listener) {
        listeners.add(listener);
        listener(current);
        return () => listeners.delete(listener);
      },
      async signInAnonymously() {
        signIns += 1;
        const user = {
          uid: `anon-${signIns}`.padEnd(28, '0'),
          isAnonymous: true,
          displayName: null,
        };
        stored = user;
        current = user;
        notify();
        return user;
      },
      locks,
      readMarker: async () => marker,
      writeMarker: async (next) => {
        marker = next;
      },
      now: () => Date.now(),
    };
  }

  return {
    context,
    store(user: SessionUser) {
      stored = user;
    },
    signIns: () => signIns,
    marker: () => marker,
    stop: () => {
      for (const stop of stops) stop();
    },
  };
}

describe('ensureAnonymousSession', () => {
  let device: ReturnType<typeof partition>;
  beforeEach(() => {
    vi.useFakeTimers();
    device = partition();
  });
  afterEach(() => {
    device.stop();
    vi.useRealTimers();
  });

  test('with no user anywhere, it signs in once and leaves the marker', async () => {
    const user = await ensureAnonymousSession(device.context());
    expect(device.signIns()).toBe(1);
    expect(user.isAnonymous).toBe(true);
    expect(device.marker()?.uid).toBe(user.uid);
  });

  test('a user the browser already keeps is reused, and nothing signs in', async () => {
    const kept = { uid: 'kept'.padEnd(28, '0'), isAnonymous: false, displayName: 'Dana Reyes' };
    device.store(kept);
    const user = await ensureAnonymousSession(device.context());
    expect(user).toEqual(kept);
    expect(device.signIns()).toBe(0);
  });

  test('two contexts opening together make one user: the second waits for its peer’s poll', async () => {
    const panel = device.context();
    const tab = device.context();
    const both = Promise.all([ensureAnonymousSession(panel), ensureAnonymousSession(tab)]);
    // The second holder's poll brings the first holder's user within one 800 ms poll.
    await vi.advanceTimersByTimeAsync(800);
    const [first, second] = await both;
    expect(device.signIns()).toBe(1);
    expect(second.uid).toBe(first.uid);
  });

  test('a marker whose user never arrives signs in after the wait, and only then', async () => {
    const tab = device.context();
    await ensureAnonymousSession(tab);
    // Another partition's leftovers aside, a marker with no user to bring: this context's poll is
    // stopped, so the ID-token event never comes.
    device.stop();
    const stale = device.context();
    device.stop();
    const late = ensureAnonymousSession({
      ...stale,
      currentUser: () => null,
      onIdTokenChanged: () => () => {},
    });
    await vi.advanceTimersByTimeAsync(PEER_WAIT_MS - 1);
    expect(device.signIns()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await late;
    expect(device.signIns()).toBe(2);
  });
});
