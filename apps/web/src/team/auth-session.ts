// The invisible anonymous session (D-01, ONB-04, Pitfall 4). The live Workspace and the team pages
// sign in anonymously after first paint, never on the landing, and nothing ever asks for an account.
// The side panel and a tab share one storage partition, so two contexts opening together must make
// one anonymous user, not two. A Web Lock alone is not enough: the second holder may not have read
// the first holder's user from IndexedDB yet (the Auth SDK polls it every 800 ms). So, inside
// `ratchet:auth`, after authStateReady(), a context with no user reads the marker the first holder
// wrote in meta: none means nobody signed in, and it signs in; one means a peer did, and it waits up
// to about 1.5 s (one poll and some) for the ID-token event that brings that user before it signs in
// itself. Firebase calls are injected seams, so this runs in Node with fakes.

export type SessionUser = { uid: string; isAnonymous: boolean; displayName: string | null };

// What the first holder records once it has signed in, so a peer knows to wait for its user.
export type AnonMarker = { uid: string; at: number };

export type AuthLocks = {
  // A waiting, exclusive Web Lock (navigator.locks.request(name, callback)).
  request<T>(name: string, callback: (lock: unknown) => Promise<T>): Promise<T>;
};

export type AuthSeams = {
  authStateReady(): Promise<void>;
  currentUser(): SessionUser | null;
  // Fires with the current user on subscribing and on every ID-token change, the same-uid upgrade
  // to Google included (Pitfall 3).
  onIdTokenChanged(listener: (user: SessionUser | null) => void): () => void;
  signInAnonymously(): Promise<SessionUser>;
  locks: AuthLocks;
  readMarker(): Promise<AnonMarker | null>;
  writeMarker(marker: AnonMarker): Promise<void>;
  now(): number;
  // Resolves after ms; the page's setTimeout unless a test passes its own.
  sleep?(ms: number): Promise<void>;
};

// What an Auth backend supplies (Firebase's, or the scripted one in test builds); the plane adds the
// lock, the marker and the clock.
export type AuthProvider = Pick<
  AuthSeams,
  'authStateReady' | 'currentUser' | 'onIdTokenChanged' | 'signInAnonymously'
>;

export const AUTH_LOCK = 'ratchet:auth';
// meta: the anonymous sign-in's marker.
export const ANON_MARKER_KEY = 'auth:anon-marker';
// One 800 ms IndexedDB poll, with room for the ID-token refresh that follows it.
export const PEER_WAIT_MS = 1_500;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// The user this context already has, or the one a peer signed in, or a new anonymous one.
export async function ensureAnonymousSession(seams: AuthSeams): Promise<SessionUser> {
  return seams.locks.request(AUTH_LOCK, async () => {
    await seams.authStateReady();
    const present = seams.currentUser();
    if (present !== null) return present;
    const marker = await readMarkerOrNull(seams);
    if (marker !== null) {
      const peer = await waitForUser(seams, PEER_WAIT_MS);
      if (peer !== null) return peer;
    }
    const user = await seams.signInAnonymously();
    try {
      await seams.writeMarker({ uid: user.uid, at: seams.now() });
    } catch {
      // Without the marker a peer that opens later still finds the user once its poll runs; the
      // lock keeps the two sign-ins apart either way.
    }
    return user;
  });
}

async function readMarkerOrNull(seams: AuthSeams): Promise<AnonMarker | null> {
  try {
    return await seams.readMarker();
  } catch {
    return null;
  }
}

// The first user an ID-token event brings within ms, or null.
function waitForUser(seams: AuthSeams, ms: number): Promise<SessionUser | null> {
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    const finish = (user: SessionUser | null) => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      resolve(user);
    };
    unsubscribe = seams.onIdTokenChanged((user) => {
      if (user !== null) finish(user);
    });
    // The listener may have fired synchronously with a user.
    if (settled) unsubscribe();
    void (seams.sleep ?? defaultSleep)(ms).then(() => finish(seams.currentUser()));
  });
}
