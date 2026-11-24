// The team plane (Phase 4): the page's session, its current team and its way to team data, for every
// Phase 4 surface. One per page (startTeamPlane is memoized); the Workspace starts it once its first
// render has committed, and the team pages start it when they open, so the landing never signs in
// and the Workspace's first paint loads no Firestore (D-01, D-35).
//
// The backend is Firebase in the app, loaded through import() (Auth, then Firestore on first use),
// and the scripted team store in test builds that carry a team script. A test build without one runs
// no team plane at all (`off`) and never touches Firebase.
import { type ReadonlySignal, signal } from '@preact/signals';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import { portCode, SERVER_TIME, type TeamDataPort } from '../platform/data-port.ts';
import {
  ANON_MARKER_KEY,
  type AnonMarker,
  type AuthLocks,
  type AuthProvider,
  ensureAnonymousSession,
  type SessionUser,
} from './auth-session.ts';
import {
  type CurrentTeam,
  ensureSandbox,
  parseStoredTeam,
  readCurrentTeam,
  SANDBOX_NAME,
  TEAM_CURRENT_KEY,
  userPath,
} from './team-service.ts';

export type { CurrentTeam, StoredTeam } from './team-service.ts';
export { TEAM_CURRENT_KEY } from './team-service.ts';

export type SessionState =
  // A test build with no team script: no session, and no Firebase.
  | { kind: 'off' }
  | { kind: 'starting' }
  // Offline before any session: the sign-in waits for the `online` event (D-01).
  | { kind: 'waiting-online' }
  // Online, and Auth refused or failed (E21): the error's code only.
  | { kind: 'failed'; code: string }
  | { kind: 'ready'; uid: string; isAnonymous: boolean; displayName: string | null };

export type IdentityChange = { from: string; to: string };

export type TeamPlane = {
  session: ReadonlySignal<SessionState>;
  current: ReadonlySignal<CurrentTeam | null>;
  // The team data port, loaded on first use.
  data(): Promise<TeamDataPort>;
  // E21's "Try again": the D-01 sign-in again, under ratchet:auth.
  retrySignIn(): Promise<void>;
  // The membership in this team is gone (D-14): the pointer, the current team and the counts' team
  // go back to the sandbox, and the membership-lost listeners hear which team was lost.
  fallBackToSandbox(teamId: string): Promise<void>;
  onMembershipLost(listener: (team: CurrentTeam) => void): () => void;
  // The session's uid changed (another context signed in or out, D-03, D-05).
  onIdentityChange(listener: (change: IdentityChange) => void): () => void;
  // Runs before the plane takes a new identity (a best-effort flush, D-03).
  beforeIdentityChange(handler: () => Promise<void>): () => void;
};

// What a backend supplies: Auth's four calls and the team data port.
export type TeamBackend = { auth: AuthProvider; port(): Promise<TeamDataPort> };

export type TeamPlaneDeps = {
  db: IDBPDatabase<RatchetDB>;
  backend(): Promise<TeamBackend | null>;
  locks: AuthLocks;
  online(): boolean;
  onOnline(listener: () => void): () => void;
  now(): number;
  report(where: string, error: unknown): void;
};

function parseMarker(value: unknown): AnonMarker | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  return typeof v.uid === 'string' && typeof v.at === 'number' ? { uid: v.uid, at: v.at } : null;
}

export function createTeamPlane(deps: TeamPlaneDeps): TeamPlane {
  const session = signal<SessionState>({ kind: 'starting' });
  const current = signal<CurrentTeam | null>(null);
  const membershipLost = new Set<(team: CurrentTeam) => void>();
  const identityChanged = new Set<(change: IdentityChange) => void>();
  const beforeChange = new Set<() => Promise<void>>();
  let backend: Promise<TeamBackend | null> | null = null;
  let signingIn: Promise<void> | null = null;
  let watching = false;
  let stopOnline: (() => void) | null = null;

  const loadBackend = () => {
    backend ??= deps.backend().catch((error: unknown) => {
      backend = null;
      throw error;
    });
    return backend;
  };

  const readyUid = () => {
    const state = session.peek();
    return state.kind === 'ready' ? state.uid : null;
  };

  async function saveCurrent(team: CurrentTeam, uid: string): Promise<void> {
    current.value = team;
    try {
      await deps.db.put('meta', { key: TEAM_CURRENT_KEY, value: { ...team, uid } });
    } catch (error) {
      deps.report('current team save', error);
    }
  }

  // The cached team first (an offline boot still knows it), then the server's view of it.
  async function loadTeam(from: TeamBackend, uid: string): Promise<void> {
    try {
      const stored = parseStoredTeam((await deps.db.get('meta', TEAM_CURRENT_KEY))?.value);
      if (stored !== null && stored.uid === uid && readyUid() === uid && current.peek() === null) {
        const { uid: _uid, ...team } = stored;
        current.value = team;
      }
    } catch (error) {
      deps.report('current team read', error);
    }
    if (!deps.online()) return;
    try {
      const port = await from.port();
      await ensureSandbox(port, uid);
      const team = await readCurrentTeam(port, uid);
      if (team !== null && readyUid() === uid) await saveCurrent(team, uid);
    } catch (error) {
      deps.report('team load', error);
    }
  }

  function setReady(user: SessionUser): void {
    session.value = {
      kind: 'ready',
      uid: user.uid,
      isAnonymous: user.isAnonymous,
      displayName: user.displayName,
    };
  }

  // After the session starts: the same-uid Google upgrade updates it in place (Pitfall 3), and a new
  // uid re-scopes the session and the team.
  function watchIdentity(from: TeamBackend): void {
    if (watching) return;
    watching = true;
    from.auth.onIdTokenChanged((user) => {
      const before = readyUid();
      if (user === null || before === null) return;
      if (user.uid === before) {
        setReady(user);
        return;
      }
      void (async () => {
        for (const handler of beforeChange) {
          try {
            await handler();
          } catch (error) {
            deps.report('before identity change', error);
          }
        }
        setReady(user);
        current.value = null;
        for (const listener of identityChanged) listener({ from: before, to: user.uid });
        await loadTeam(from, user.uid);
      })();
    });
  }

  function waitForOnline(): void {
    session.value = { kind: 'waiting-online' };
    stopOnline ??= deps.onOnline(() => {
      stopOnline?.();
      stopOnline = null;
      void signIn();
    });
  }

  async function run(): Promise<void> {
    let from: TeamBackend | null;
    try {
      from = await loadBackend();
    } catch (error) {
      session.value = { kind: 'failed', code: portCode(error) };
      return;
    }
    if (from === null) {
      session.value = { kind: 'off' };
      return;
    }
    if (!deps.online()) {
      waitForOnline();
      return;
    }
    session.value = { kind: 'starting' };
    let user: SessionUser;
    try {
      user = await ensureAnonymousSession({
        ...from.auth,
        locks: deps.locks,
        readMarker: async () => parseMarker((await deps.db.get('meta', ANON_MARKER_KEY))?.value),
        writeMarker: async (marker) => {
          await deps.db.put('meta', { key: ANON_MARKER_KEY, value: marker });
        },
        now: deps.now,
      });
    } catch (error) {
      if (!deps.online()) {
        waitForOnline();
        return;
      }
      deps.report('anonymous sign-in', error);
      session.value = { kind: 'failed', code: portCode(error) };
      return;
    }
    setReady(user);
    watchIdentity(from);
    await loadTeam(from, user.uid);
  }

  function signIn(): Promise<void> {
    signingIn ??= run().finally(() => {
      signingIn = null;
    });
    return signingIn;
  }

  async function data(): Promise<TeamDataPort> {
    const from = await loadBackend();
    if (from === null) throw new Error('No team backend in this build');
    return from.port();
  }

  void signIn();

  return {
    session,
    current,
    data,
    async retrySignIn() {
      const state = session.peek();
      if (state.kind === 'ready') {
        const from = await loadBackend();
        if (from !== null) await loadTeam(from, state.uid);
        return;
      }
      await signIn();
    },
    async fallBackToSandbox(teamId) {
      const uid = readyUid();
      const lost = current.peek();
      if (uid === null || lost === null || lost.teamId !== teamId || lost.sandbox) return;
      const sandbox: CurrentTeam = {
        teamId: uid,
        name: SANDBOX_NAME,
        sandbox: true,
        role: 'lead',
        since: 0,
      };
      await saveCurrent(sandbox, uid);
      for (const listener of membershipLost) listener(lost);
      try {
        const port = await data();
        await port.commit([
          { op: 'set', path: userPath(uid), data: { teamId: uid, updatedAt: SERVER_TIME } },
        ]);
        const from = await loadBackend();
        if (from !== null) await loadTeam(from, uid);
      } catch (error) {
        deps.report('sandbox fallback', error);
      }
    },
    onMembershipLost(listener) {
      membershipLost.add(listener);
      return () => membershipLost.delete(listener);
    },
    onIdentityChange(listener) {
      identityChanged.add(listener);
      return () => identityChanged.delete(listener);
    },
    beforeIdentityChange(handler) {
      beforeChange.add(handler);
      return () => beforeChange.delete(handler);
    },
  };
}

// The page's backend: the scripted team store in a test build that carries a team script, nothing
// in a test build that doesn't, and Firebase otherwise. MODE, never PROD: vite build --mode test
// keeps NODE_ENV production, and a production build drops the scripted branch and its module.
async function pageBackend(): Promise<TeamBackend | null> {
  if (import.meta.env.MODE === 'test') {
    const script = (globalThis as { __RATCHET_TEAM_SCRIPT__?: unknown }).__RATCHET_TEAM_SCRIPT__;
    if (script === undefined) return null;
    const { createScriptedTeam, readTeamScript } = await import('../app/scripted-team.ts');
    return createScriptedTeam(readTeamScript(script));
  }
  const { createFirebaseBackend } = await import('./firebase-backend.ts');
  return createFirebaseBackend();
}

let plane: TeamPlane | null = null;
let announce: (started: TeamPlane) => void = () => {};
const started = new Promise<TeamPlane>((resolve) => {
  announce = resolve;
});

// The page's one team plane, started on first call.
export function startTeamPlane({ db }: { db: IDBPDatabase<RatchetDB> }): TeamPlane {
  if (plane === null) {
    plane = createTeamPlane({
      db,
      backend: pageBackend,
      locks: navigator.locks,
      online: () => navigator.onLine,
      onOnline(listener) {
        window.addEventListener('online', listener);
        return () => window.removeEventListener('online', listener);
      },
      now: () => Date.now(),
      report(where, error) {
        console.error(`Ratchet: ${where} failed (${portCode(error)})`);
      },
    });
    announce(plane);
  }
  return plane;
}

// Resolves once this page has started its team plane.
export function whenTeamPlane(): Promise<TeamPlane> {
  return started;
}
