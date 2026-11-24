import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  type AnonMarker,
  type AuthLocks,
  type AuthSeams,
  accountName,
  ensureAnonymousSession,
  firstNameFrom,
  type LinkOutcome,
  linkGoogle,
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

const ANON: SessionUser = { uid: 'anon'.padEnd(28, '0'), isAnonymous: true, displayName: null };
const DANA: SessionUser = { uid: ANON.uid, isAnonymous: false, displayName: 'Dana Whitfield' };

describe('linkGoogle (D-02, D-03)', () => {
  test('the popup is the first call, made before linkGoogle returns: nothing waits ahead of it', () => {
    const calls: string[] = [];
    const pending = linkGoogle(
      {
        linkWithPopup() {
          calls.push('linkWithPopup');
          return new Promise<LinkOutcome>(() => {});
        },
      },
      async () => {
        calls.push('before');
      },
    );
    // Synchronously, inside the click: the popup has opened and nothing else ran.
    expect(calls).toEqual(['linkWithPopup']);
    expect(pending).toBeInstanceOf(Promise);
  });

  test('linked in place: the same uid, now Google, with the first name; no pass, no switch', async () => {
    const before = vi.fn(async () => {});
    const result = await linkGoogle(
      { linkWithPopup: async () => ({ kind: 'linked', user: DANA, firstName: 'Dana' }) },
      before,
    );
    expect(result).toEqual({ kind: 'linked', user: DANA, firstName: 'Dana' });
    expect(before).not.toHaveBeenCalled();
  });

  test('an account that already had Ratchet: the best-effort pass, then the sign-in to it', async () => {
    const order: string[] = [];
    const theirs: SessionUser = {
      uid: 'theirs'.padEnd(28, '0'),
      isAnonymous: false,
      displayName: 'Dana Whitfield',
    };
    const result = await linkGoogle(
      {
        linkWithPopup: async () => ({
          kind: 'in-use',
          async signIn() {
            order.push('signIn');
            return { user: theirs, firstName: 'Dana' };
          },
        }),
      },
      async () => {
        order.push('before');
      },
    );
    expect(order).toEqual(['before', 'signIn']);
    expect(result).toEqual({ kind: 'switched', user: theirs, firstName: 'Dana' });
  });

  test('a pass that fails never stops the switch', async () => {
    const result = await linkGoogle(
      {
        linkWithPopup: async () => ({
          kind: 'in-use',
          signIn: async () => ({ user: DANA, firstName: null }),
        }),
      },
      async () => {
        throw new Error('flush failed');
      },
    );
    expect(result.kind).toBe('switched');
  });

  test('a popup that fails rejects with its code, and nothing else runs', async () => {
    const before = vi.fn(async () => {});
    await expect(
      linkGoogle(
        {
          linkWithPopup: async () => {
            throw Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' });
          },
        },
        before,
      ),
    ).rejects.toMatchObject({ code: 'auth/popup-closed-by-user' });
    expect(before).not.toHaveBeenCalled();
  });
});

describe('firstNameFrom (D-11)', () => {
  test.each([
    ['Dana', 'Dana Whitfield', 'Dana'],
    [undefined, 'Dana Whitfield', 'Dana'],
    ['  Maya ', null, 'Maya'],
    ['', '  Sam   Okafor ', 'Sam'],
    [undefined, null, null],
    [42, '', null],
    ['A'.repeat(50), null, 'A'.repeat(40)],
  ])('given %j and display name %j: %j', (given, display, expected) => {
    expect(firstNameFrom(given, display)).toBe(expected);
  });
});

// Linking Google onto the anonymous user copies only the email onto the account (seen live on
// 2026-11-24, and in the Auth emulator's link handler), so Google's name sits on the provider entry.
describe('accountName (T1 "Signed in with Google as {displayName}.")', () => {
  const google = (displayName: string | null) => ({ providerId: 'google.com', displayName });
  test.each([
    ['the account’s own name first', 'Dana Whitfield', [google('Dana W.')], 'Dana Whitfield'],
    ['a linked account: Google’s name', null, [google('Dana Whitfield')], 'Dana Whitfield'],
    ['an empty own name: Google’s name', '  ', [google('Maya Chen')], 'Maya Chen'],
    [
      'another provider’s name is never used',
      null,
      [{ providerId: 'password', displayName: 'Sam' }],
      null,
    ],
    ['Google with no name: none', null, [google('   ')], null],
    ['anonymous, no providers: none', null, [], null],
  ])('%s', (_case, own, providers, expected) => {
    expect(accountName({ displayName: own, providerData: providers })).toBe(expected);
  });
});
