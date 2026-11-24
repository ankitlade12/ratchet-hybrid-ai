// The test build's team backend (D-40, AF-17): Auth and team data from the page's
// globalThis.__RATCHET_TEAM_SCRIPT__, never from Firebase or Firestore. Only a test-mode build loads
// this module (team-plane's MODE branch), the test band says so on every page, and the post-build
// graph check fails any production build that contains the scripted marker it carries.
//
// The store lives in localStorage under a test-only key, so full navigations and every other page of
// one browser context share it, as one storage partition shares Firestore's view of a team; other
// pages hear changes through `storage` events. The script seeds it once, on the first page that
// finds it empty. It applies no security rules: the rules suite proves those against the emulator.

import {
  type DocData,
  type DocEntry,
  isIncrement,
  isServerTime,
  PortError,
  type PortScalar,
  type TeamDataPort,
  type Where,
} from '../platform/data-port.ts';
import {
  type AuthProvider,
  firstNameFrom,
  type LinkOutcome,
  type SessionUser,
} from '../team/auth-session.ts';
import { SCRIPTED_MARKER } from './scripted-model.ts';

export const TEAM_STORE_KEY = 'ratchet-test:team';

export type TeamScriptOp = 'get' | 'query' | 'commit' | 'listen' | 'signIn';

// How "Sign in with Google" ends (D-02, D-03): 'ok' upgrades the signed-in user in place (same
// uid); 'credential-already-in-use' finds the Google account already has a Ratchet user of its own
// (`google.uid`, whose documents a script seeds), which the sign-in switches to; an auth/ code
// fails the popup with it (E16).
export const LINK_OUTCOMES = [
  'ok',
  'credential-already-in-use',
  'auth/popup-closed-by-user',
  'auth/popup-blocked',
  'auth/network-request-failed',
  'auth/too-many-requests',
] as const;
export type TeamLinkScript = (typeof LINK_OUTCOMES)[number];

// What a spec scripts: who is signed in when the page opens ('none' for a first visit), the
// documents the store starts with (path → fields), calls that fail with a code (every call of that
// op, on that path when given, the path's prefix included), the anonymous sign-in's result, and the
// Google popup's: its outcome and the profile it returns (a display name, a given name, the uid of
// an account that already had Ratchet, and how long the popup takes).
export type TeamScript = {
  identity: 'none' | SessionUser;
  docs?: Record<string, Record<string, PortScalar>>;
  failures?: { op: TeamScriptOp; path?: string; code: string }[];
  signIn?: { uid?: string; code?: string; delayMs?: number };
  link?: TeamLinkScript;
  google?: { uid?: string; displayName?: string; givenName?: string; delayMs?: number };
};

// The profile a script that names none gets.
export const SCRIPTED_GOOGLE_NAME = 'Dana Whitfield';

type Store = { user: SessionUser | null; docs: Record<string, Record<string, PortScalar>> };

// The team plane's backend shape (team-plane.ts TeamBackend), plus the marker.
export type ScriptedTeam = {
  auth: AuthProvider;
  port(): Promise<TeamDataPort>;
  readonly marker: typeof SCRIPTED_MARKER;
};

const OPS: readonly TeamScriptOp[] = ['get', 'query', 'commit', 'listen', 'signIn'];

function isUser(value: unknown): value is SessionUser {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.uid === 'string' &&
    typeof v.isAnonymous === 'boolean' &&
    (v.displayName === null || typeof v.displayName === 'string')
  );
}

// The page's script, checked before use: the harness writes it, but it arrives as plain data.
export function readTeamScript(value: unknown): TeamScript {
  const script = value as Partial<TeamScript> | null;
  const ok =
    typeof script === 'object' &&
    script !== null &&
    (script.identity === 'none' || isUser(script.identity)) &&
    (script.docs === undefined || (typeof script.docs === 'object' && script.docs !== null)) &&
    (script.failures === undefined ||
      (Array.isArray(script.failures) &&
        script.failures.every(
          (failure) =>
            OPS.includes(failure.op) &&
            typeof failure.code === 'string' &&
            (failure.path === undefined || typeof failure.path === 'string'),
        ))) &&
    (script.link === undefined || LINK_OUTCOMES.includes(script.link)) &&
    (script.google === undefined || (typeof script.google === 'object' && script.google !== null));
  if (!ok) throw new TypeError('__RATCHET_TEAM_SCRIPT__ is not a valid team script');
  return script as TeamScript;
}

function load(): Store | null {
  const raw = localStorage.getItem(TEAM_STORE_KEY);
  if (raw === null) return null;
  const parsed = JSON.parse(raw) as Store;
  return { user: isUser(parsed.user) ? parsed.user : null, docs: parsed.docs ?? {} };
}

function save(store: Store): void {
  localStorage.setItem(TEAM_STORE_KEY, JSON.stringify(store));
}

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function randomId(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
}

function compare(a: PortScalar, b: PortScalar): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function matches(id: string, data: DocData, [field, op, value]: Where): boolean {
  const left: PortScalar = field === '__name__' ? id : (data[field] ?? null);
  if (op === 'in') return Array.isArray(value) && value.some((v) => compare(left, v) === 0);
  if (Array.isArray(value)) return false;
  const order = compare(left, value as PortScalar);
  switch (op) {
    case '==':
      return order === 0;
    case '!=':
      return order !== 0;
    case '<':
      return order < 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    case '>=':
      return order >= 0;
  }
}

export function createScriptedTeam(script: TeamScript): ScriptedTeam {
  let store: Store = load() ?? {
    user: script.identity === 'none' ? null : script.identity,
    docs: structuredClone(script.docs ?? {}),
  };
  save(store);
  const docListeners = new Set<() => void>();
  const userListeners = new Set<(user: SessionUser | null) => void>();

  const failure = (op: TeamScriptOp, path?: string) =>
    script.failures?.find(
      (f) => f.op === op && (f.path === undefined || path?.startsWith(f.path) === true),
    );
  const fail = (op: TeamScriptOp, path?: string) => {
    const found = failure(op, path);
    if (found !== undefined) throw new PortError(found.code);
  };

  const changed = () => {
    for (const listener of docListeners) listener();
  };
  const sameUser = (a: SessionUser | null, b: SessionUser | null) =>
    a?.uid === b?.uid && a?.isAnonymous === b?.isAnonymous && a?.displayName === b?.displayName;
  const setUser = (user: SessionUser | null) => {
    store = { ...store, user };
    save(store);
    for (const listener of userListeners) listener(user === null ? null : { ...user });
  };

  // Another page of this context wrote the store. Any change of the user is an ID-token event, the
  // same-uid Google upgrade included, as Firebase's own poll of IndexedDB delivers it (Pitfall 3).
  window.addEventListener('storage', (event) => {
    if (event.key !== TEAM_STORE_KEY) return;
    const before = store.user;
    store = load() ?? store;
    changed();
    if (!sameUser(before, store.user)) {
      for (const listener of userListeners)
        listener(store.user === null ? null : { ...store.user });
    }
  });

  const entriesOf = (collectionPath: string, where: readonly Where[]): DocEntry[] =>
    Object.entries(store.docs)
      .filter(([path]) => {
        const rest = path.startsWith(`${collectionPath}/`)
          ? path.slice(collectionPath.length + 1)
          : '';
        return rest !== '' && !rest.includes('/');
      })
      .map(([path, data]) => ({ id: path.slice(collectionPath.length + 1), data: { ...data } }))
      .filter((entry) => where.every((clause) => matches(entry.id, entry.data, clause)))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const port: TeamDataPort = {
    async get(path) {
      fail('get', path);
      const data = store.docs[path];
      return data === undefined ? null : { ...data };
    },
    async query(collectionPath, where) {
      fail('query', collectionPath);
      return entriesOf(collectionPath, where);
    },
    async commit(ops) {
      for (const op of ops) fail('commit', op.path);
      const docs = structuredClone(store.docs);
      const now = Date.now();
      for (const op of ops) {
        if (op.op === 'delete') {
          delete docs[op.path];
          continue;
        }
        const next: Record<string, PortScalar> =
          op.merge === true ? { ...(docs[op.path] ?? {}) } : {};
        for (const [key, value] of Object.entries(op.data)) {
          if (isIncrement(value)) {
            const before = next[key];
            next[key] = (typeof before === 'number' ? before : 0) + value.$increment;
          } else if (isServerTime(value)) {
            next[key] = now;
          } else {
            next[key] = value;
          }
        }
        docs[op.path] = next;
      }
      store = { ...store, docs };
      save(store);
      changed();
    },
    listen(path, next, error) {
      const found = failure('listen', path);
      if (found !== undefined) {
        queueMicrotask(() => error(new PortError(found.code)));
        return () => {};
      }
      const emit = () => {
        const data = store.docs[path];
        next(data === undefined ? null : { ...data });
      };
      queueMicrotask(emit);
      docListeners.add(emit);
      return () => docListeners.delete(emit);
    },
    listenQuery(collectionPath, where, next, error) {
      const found = failure('listen', collectionPath);
      if (found !== undefined) {
        queueMicrotask(() => error(new PortError(found.code)));
        return () => {};
      }
      const emit = () => next(entriesOf(collectionPath, where));
      queueMicrotask(emit);
      docListeners.add(emit);
      return () => docListeners.delete(emit);
    },
    newId: () => randomId(20),
  };

  return {
    marker: SCRIPTED_MARKER,
    auth: {
      authStateReady: async () => {},
      currentUser: () => (store.user === null ? null : { ...store.user }),
      onIdTokenChanged(listener) {
        userListeners.add(listener);
        listener(store.user);
        return () => userListeners.delete(listener);
      },
      async signInAnonymously() {
        const delay = script.signIn?.delayMs ?? 0;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        const code = failure('signIn')?.code ?? script.signIn?.code;
        if (code !== undefined) throw new PortError(code);
        const user: SessionUser = {
          uid: script.signIn?.uid ?? randomId(28),
          isAnonymous: true,
          displayName: null,
        };
        setUser(user);
        return { ...user };
      },
      linkWithPopup() {
        const delay = script.google?.delayMs ?? 0;
        const popup = new Promise<void>((resolve) => setTimeout(resolve, delay));
        return popup.then((): LinkOutcome => {
          const signedIn = store.user;
          if (signedIn === null) throw new PortError('auth/no-current-user');
          const outcome = script.link ?? 'ok';
          const displayName = script.google?.displayName ?? SCRIPTED_GOOGLE_NAME;
          const firstName = firstNameFrom(script.google?.givenName, displayName);
          if (outcome === 'ok') {
            const user: SessionUser = { uid: signedIn.uid, isAnonymous: false, displayName };
            setUser(user);
            return { kind: 'linked', user: { ...user }, firstName };
          }
          if (outcome === 'credential-already-in-use') {
            return {
              kind: 'in-use',
              async signIn() {
                const user: SessionUser = {
                  uid: script.google?.uid ?? randomId(28),
                  isAnonymous: false,
                  displayName,
                };
                setUser(user);
                return { user: { ...user }, firstName };
              },
            };
          }
          throw new PortError(outcome);
        });
      },
      async signOut() {
        setUser(null);
      },
    },
    port: async () => port,
  };
}
