// The team plane (Phase 4): the page's session, its current team and its way to team data, for every
// Phase 4 surface. One per page (startTeamPlane is memoized); the Workspace starts it once its first
// render has committed, and the team pages start it when they open, so the landing never signs in
// and the Workspace's first paint loads no Firestore (D-01, D-35).
//
// The backend is Firebase in the app, loaded through import() (Auth, then Firestore on first use),
// and the scripted team store in test builds that carry a team script. A test build without one runs
// no team plane at all (`off`) and never touches Firebase.
//
// Plan 04-03 adds the identity and membership transitions: the Google link and the switch to an
// account that already had Ratchet (D-02, D-03), leaving (D-12), signing out (D-05, D-06), the
// member-document and pointer listeners that notice a lost membership or a team joined in another
// tab (D-04, D-13, D-14), the notices those raise (T12, T13, E13, E21), and the team's lists while
// the Team page watches them (T7, T8).
import { computed, effect, type ReadonlySignal, signal } from '@preact/signals';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import type { TeamShell } from '../app/shell-state.ts';
import {
  type DocEntry,
  PortError,
  portCode,
  SERVER_TIME,
  type TeamDataPort,
} from '../platform/data-port.ts';
import {
  ANON_MARKER_KEY,
  type AnonMarker,
  AUTH_KIND_KEY,
  type AuthKind,
  type AuthLocks,
  type AuthProvider,
  authKindOf,
  ensureAnonymousSession,
  type GoogleSignIn,
  linkGoogle as linkWithGoogle,
  type SessionUser,
} from './auth-session.ts';
import {
  type CurrentTeam,
  ensureSandbox,
  INVITES,
  invitesOf,
  joinsPath,
  leaveTeam as leaveTeamBatch,
  memberPath,
  membersPath,
  parseInvite,
  parseMember,
  parseStoredTeam,
  readCurrentTeam,
  refusalIsLoss,
  SANDBOX_NAME,
  sortInvites,
  sortMembers,
  TEAM_CURRENT_KEY,
  type TeamInvite,
  type TeamMember,
  userPath,
  withJoinCodes,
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

// A list the Team page shows: not watched, loading, its items, or why it couldn't load.
export type ListState<T> =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; items: readonly T[] }
  | { kind: 'failed'; code: string };

// The current real team's lists (T7, T8): its members, and for its lead its invites and the code
// each agent joined with.
export type TeamState = {
  teamId: string | null;
  members: ListState<TeamMember>;
  invites: ListState<TeamInvite>;
};

// The notices a person dismisses.
export type TeamNoticeId = 'membership-lost' | 'account-switched' | 'signed-in-elsewhere';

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
  // Runs before this page switches the identity itself (the Google account that already had
  // Ratchet, signing out) and before it leaves a team: a best-effort flush, D-03. A switch made in
  // another context reaches this page after Auth changed, so none runs for it.
  beforeIdentityChange(handler: () => Promise<void>): () => void;
  // "Sign in with Google" (D-02, D-03). Call it first in the click's handler: its first call is
  // linkWithPopup, before any await, so the popup keeps the gesture. Linked in place, the uid and
  // the sandbox stay; an account that already had Ratchet gets the best-effort pass, then the
  // switch to that account's uid and team. Rejects with Auth's code (E16).
  linkGoogle(): Promise<GoogleSignIn>;
  // Reads the current team again, after this page created or joined one.
  refreshTeam(): Promise<void>;
  // What the notices say (T12, T13, E13, E21), as the shell carries them.
  notices: ReadonlySignal<TeamShell>;
  dismissNotice(id: TeamNoticeId): void;
  // The current real team's lists, live while at least one watcher holds them (the Team page).
  teamState: ReadonlySignal<TeamState>;
  watchTeam(): () => void;
  // An agent leaves (D-12, T9): one best-effort pass, then the member delete and the pointer to the
  // sandbox, then the rows still waiting move to the sandbox. No T12: the agent chose it.
  leaveTeam(): Promise<void>;
  // Google users sign out (D-05, T11): the bank clear first when asked (its failure stops
  // everything), the best-effort pass, then a fresh anonymous session and its own new sandbox. The
  // device's bank, trust, tickets, queue and settings stay as they are (D-06).
  signOut(options?: { clearBank?: () => Promise<void> }): Promise<void>;
  // The side panel opened its sign-in tab (D-04): if the panel comes back into view (focus or
  // visibilitychange) still anonymous, "Signed in in another tab?" offers a reload.
  awaitSignInElsewhere(): void;
  // A sign-in made in another tab reached this page (the same uid, no longer anonymous), never
  // this page's own: the page announces it (T2).
  onPickup(listener: (user: SessionUser) => void): () => void;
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
  // The page coming back into view: the window's focus, or visibilitychange to visible (D-04).
  onReturn?(listener: () => void): () => void;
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
  // The backend once loaded: linkGoogle's first call can't wait for it.
  let loaded: TeamBackend | null = null;
  let signingIn: Promise<void> | null = null;
  let watching = false;
  let stopOnline: (() => void) | null = null;
  // Identity changes run one at a time, and each new uid is taken once: the plane's own switch
  // (D-03) and the ID-token event that follows it are one change.
  let identityQueue: Promise<void> = Promise.resolve();
  // The team this page is leaving: its member document's deletion is no lost membership.
  let leaving: string | null = null;
  // This page's own Google link is under way: its ID-token event is no pickup.
  let linking = false;
  // The panel's sign-in tab is open, and the panel hasn't come back yet.
  let stopReturn: (() => void) | null = null;
  const pickups = new Set<(user: SessionUser) => void>();

  // The notices' own state (the shell carries them, T12, T13, T2, E13, E21).
  const lostNotice = signal<{ teamId: string; name: string } | null>(null);
  const switched = signal(false);
  const elsewhere = signal(false);
  const retrying = signal(false);
  // E21 stays up, reading "Trying…", while a retry of a failed sign-in runs.
  const retryingFailure = signal(false);
  const unreachable = signal(false);
  const notices = computed<TeamShell>(() => ({
    lost: lostNotice.value,
    switched: switched.value,
    signedInElsewhere: elsewhere.value,
    sandboxFailed: session.value.kind === 'failed' || retryingFailure.value,
    retrying: retrying.value,
    unreachable: unreachable.value,
  }));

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
      unreachable.value = false;
      if (team !== null && readyUid() === uid) await saveCurrent(team, uid);
    } catch (error) {
      deps.report('team load', error);
      // E13: online, and the team's data out of reach (a refusal is no reachability problem).
      if (deps.online() && portCode(error) !== 'permission-denied') unreachable.value = true;
    }
  }

  // The sandbox as the current team, and the rows of the team that went move to it (the metrics'
  // membership-lost listener). The pointer is the caller's to write.
  async function moveToSandbox(uid: string, from: CurrentTeam): Promise<void> {
    await saveCurrent(
      { teamId: uid, name: SANDBOX_NAME, sandbox: true, role: 'lead', since: 0 },
      uid,
    );
    for (const listener of membershipLost) listener(from);
  }

  // The kind of session this browser holds, kept in meta for the privacy page, which starts no plane
  // and shows a visitor's own case first (plan 04-07). Written when it changes, never the ID or name.
  let kindSaved: AuthKind | null = null;
  function rememberKind(kind: AuthKind): void {
    if (kind === kindSaved) return;
    kindSaved = kind;
    deps.db.put('meta', { key: AUTH_KIND_KEY, value: kind }).catch((error: unknown) => {
      kindSaved = null;
      deps.report('auth kind save', error);
    });
  }

  function setReady(user: SessionUser): void {
    session.value = {
      kind: 'ready',
      uid: user.uid,
      isAnonymous: user.isAnonymous,
      displayName: user.displayName,
    };
    rememberKind(authKindOf(user));
  }

  // The best-effort pass before a new identity (D-03): every handler, each one's failure reported.
  async function beforeNewIdentity(): Promise<void> {
    for (const handler of beforeChange) {
      try {
        await handler();
      } catch (error) {
        deps.report('before identity change', error);
      }
    }
  }

  // Takes a new uid: the session, the identity listeners and the new uid's team (its pointer, or a
  // new sandbox). No pass runs here: Auth already runs as the new user. This page's own switches
  // (linkGoogle, signOut) ran theirs before Auth changed, and a pass for a switch made in another
  // context could only send the uid before's counts under the new credentials, to be refused.
  async function adopt(from: TeamBackend, user: SessionUser): Promise<void> {
    const before = readyUid();
    if (before === null) return;
    if (user.uid === before) {
      setReady(user);
      return;
    }
    setReady(user);
    current.value = null;
    for (const listener of identityChanged) listener({ from: before, to: user.uid });
    await loadTeam(from, user.uid);
  }

  function changeIdentity(from: TeamBackend, user: SessionUser): Promise<void> {
    identityQueue = identityQueue.then(
      () => adopt(from, user),
      () => adopt(from, user),
    );
    return identityQueue;
  }

  // After the session starts: the same-uid Google upgrade updates it in place, at once (Pitfall 3),
  // and a new uid re-scopes the session and the team.
  function watchIdentity(from: TeamBackend): void {
    if (watching) return;
    watching = true;
    from.auth.onIdTokenChanged((user) => {
      const before = readyUid();
      if (user === null || before === null) return;
      if (user.uid === before) {
        const was = session.peek();
        setReady(user);
        // Pitfall 3: the tab's linkWithPopup keeps the uid, so only this event brings the upgrade.
        if (was.kind === 'ready' && was.isAnonymous && !user.isAnonymous && !linking) {
          elsewhere.value = false;
          stopReturn?.();
          stopReturn = null;
          for (const listener of pickups) listener(user);
        }
        return;
      }
      changeIdentity(from, user).catch((error: unknown) => deps.report('identity change', error));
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

  // What ensureAnonymousSession needs from this backend, with the page's lock, marker and clock.
  const sessionSeams = (from: TeamBackend) => ({
    ...from.auth,
    locks: deps.locks,
    readMarker: async () => parseMarker((await deps.db.get('meta', ANON_MARKER_KEY))?.value),
    writeMarker: async (marker: AnonMarker) => {
      await deps.db.put('meta', { key: ANON_MARKER_KEY, value: marker });
    },
    now: deps.now,
  });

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
    loaded = from;
    if (!deps.online()) {
      waitForOnline();
      return;
    }
    session.value = { kind: 'starting' };
    let user: SessionUser;
    try {
      user = await ensureAnonymousSession(sessionSeams(from));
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

  // D-14: the membership in this team is gone. T12 says so once, the sandbox becomes current (the
  // team's policy stops applying), the rows move, and the pointer goes back to the sandbox.
  async function fallBackToSandbox(teamId: string): Promise<void> {
    const uid = readyUid();
    const lost = current.peek();
    if (uid === null || lost === null || lost.teamId !== teamId || lost.sandbox) return;
    lostNotice.value = { teamId: lost.teamId, name: lost.name };
    await moveToSandbox(uid, lost);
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
  }

  // A refusal on the member document: the membership is gone if the user can still read their own
  // pointer (App Check is fine); otherwise the refusal is App Check's or the session's, not D-14.
  async function confirmLost(port: TeamDataPort, uid: string, teamId: string): Promise<void> {
    if (await refusalIsLoss(port, uid)) await fallBackToSandbox(teamId);
  }

  // The member document and the pointer, watched while a session exists (D-04, D-13, D-14): a
  // member document that goes means the membership is lost; a pointer that names another team means
  // another tab created, joined or left one, so the current team is read again.
  const watchKey = computed(() => {
    const state = session.value;
    const team = current.value;
    if (state.kind !== 'ready') return null;
    return `${state.uid}|${team === null ? '' : team.sandbox ? 'sandbox' : team.teamId}`;
  });
  effect(() => {
    if (watchKey.value === null) return;
    const uid = readyUid();
    const team = current.peek();
    if (uid === null) return;
    let live = true;
    const stops: (() => void)[] = [];
    data().then(
      (port) => {
        if (!live) return;
        stops.push(
          port.listen(
            userPath(uid),
            (pointer) => {
              const pointed = typeof pointer?.teamId === 'string' ? pointer.teamId : null;
              const now = current.peek();
              if (pointed === null || now === null || pointed === now.teamId) return;
              if (readyUid() === uid && loaded !== null) void loadTeam(loaded, uid);
            },
            (error) => deps.report('pointer watch', error),
          ),
        );
        if (team === null || team.sandbox) return;
        stops.push(
          port.listen(
            memberPath(team.teamId, uid),
            (member) => {
              if (member === null && leaving !== team.teamId) void fallBackToSandbox(team.teamId);
            },
            (error) => {
              if (error.code === 'permission-denied' && leaving !== team.teamId) {
                void confirmLost(port, uid, team.teamId);
              } else {
                deps.report('membership watch', error);
              }
            },
          ),
        );
      },
      (error: unknown) => deps.report('membership watch', error),
    );
    return () => {
      live = false;
      for (const stop of stops.splice(0)) stop();
    };
  });

  // The team's lists (T7, T8), live while watched.
  const IDLE: TeamState = { teamId: null, members: { kind: 'idle' }, invites: { kind: 'idle' } };
  const teamState = signal<TeamState>(IDLE);
  let watchers = 0;
  let stopLists: (() => void) | null = null;
  const listKey = computed(() => {
    const team = current.value;
    return session.value.kind === 'ready' && team !== null && !team.sandbox
      ? `${team.teamId}|${team.role}`
      : null;
  });
  const startLists = () =>
    effect(() => {
      if (listKey.value === null) {
        teamState.value = IDLE;
        return;
      }
      const team = current.peek();
      if (team === null) return;
      const lead = team.role === 'lead';
      teamState.value = {
        teamId: team.teamId,
        members: { kind: 'loading' },
        invites: lead ? { kind: 'loading' } : { kind: 'idle' },
      };
      const set = (part: Partial<TeamState>) => {
        teamState.value = { ...teamState.peek(), ...part };
      };
      // The lead's view adds each agent's code from the joins listing, which only the lead may read
      // (review A-WR-01); an agent's plane never asks for it. A listing that fails leaves every code
      // null, so "Also revoke their invite" isn't offered, and the members list still shows.
      let members: TeamMember[] | null = null;
      let joins: readonly DocEntry[] = [];
      const showMembers = () => {
        if (members !== null) {
          set({ members: { kind: 'ready', items: withJoinCodes(members, joins) } });
        }
      };
      let live = true;
      const stops: (() => void)[] = [];
      data().then(
        (port) => {
          if (!live) return;
          stops.push(
            port.listenQuery(
              membersPath(team.teamId),
              [],
              (entries) => {
                members = sortMembers(entries.flatMap((e) => parseMember(e.id, e.data) ?? []));
                showMembers();
              },
              (error) => {
                members = null;
                set({ members: { kind: 'failed', code: error.code } });
              },
            ),
          );
          if (!lead) return;
          stops.push(
            port.listenQuery(
              joinsPath(team.teamId),
              [],
              (entries) => {
                joins = entries;
                showMembers();
              },
              (error) => {
                joins = [];
                showMembers();
                deps.report('joins watch', error);
              },
            ),
          );
          stops.push(
            port.listenQuery(
              INVITES,
              invitesOf(team.teamId),
              (entries) =>
                set({
                  invites: {
                    kind: 'ready',
                    items: sortInvites(entries.flatMap((e) => parseInvite(e.id, e.data) ?? [])),
                  },
                }),
              (error) => set({ invites: { kind: 'failed', code: error.code } }),
            ),
          );
        },
        (error: unknown) => {
          if (live) set({ members: { kind: 'failed', code: portCode(error) } });
        },
      );
      return () => {
        live = false;
        for (const stop of stops.splice(0)) stop();
      };
    });

  void signIn();

  return {
    session,
    current,
    data,
    async retrySignIn() {
      retrying.value = true;
      retryingFailure.value = session.peek().kind === 'failed';
      try {
        const state = session.peek();
        if (state.kind === 'ready') {
          const from = await loadBackend();
          if (from !== null) await loadTeam(from, state.uid);
          return;
        }
        await signIn();
      } finally {
        retrying.value = false;
        retryingFailure.value = false;
      }
    },
    fallBackToSandbox,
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
    linkGoogle() {
      // Nothing may run before the popup opens: the backend is already loaded once a session
      // exists, and the button shows only then (D-02).
      const from = loaded;
      if (from === null || readyUid() === null) {
        return Promise.reject(new PortError('auth/no-current-user'));
      }
      linking = true;
      return linkWithGoogle(from.auth, beforeNewIdentity)
        .finally(() => {
          linking = false;
        })
        .then(async (result) => {
          if (result.kind === 'linked') {
            if (result.user.uid === readyUid()) setReady(result.user);
          } else {
            await changeIdentity(from, result.user);
            // T13: the counts from before stay with the earlier sandbox, and the page says so.
            switched.value = true;
          }
          return result;
        });
    },
    async refreshTeam() {
      const uid = readyUid();
      if (uid !== null && loaded !== null) await loadTeam(loaded, uid);
    },
    notices,
    dismissNotice(id) {
      if (id === 'membership-lost') lostNotice.value = null;
      else if (id === 'account-switched') switched.value = false;
      else elsewhere.value = false;
    },
    teamState,
    watchTeam() {
      watchers += 1;
      if (watchers === 1) stopLists = startLists();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        watchers -= 1;
        if (watchers > 0) return;
        stopLists?.();
        stopLists = null;
        teamState.value = IDLE;
      };
    },
    async leaveTeam() {
      const uid = readyUid();
      const team = current.peek();
      if (uid === null || team === null || team.sandbox || team.role !== 'agent') {
        throw new PortError('failed-precondition');
      }
      // Counts already reviewed go first, to the team they were counted for (T9).
      await beforeNewIdentity();
      const port = await data();
      leaving = team.teamId;
      try {
        await leaveTeamBatch(port, uid, team.teamId);
        await moveToSandbox(uid, team);
      } finally {
        leaving = null;
      }
    },
    awaitSignInElsewhere() {
      if (deps.onReturn === undefined || stopReturn !== null) return;
      stopReturn = deps.onReturn(() => {
        stopReturn?.();
        stopReturn = null;
        const state = session.peek();
        if (state.kind === 'ready' && state.isAnonymous) elsewhere.value = true;
      });
    },
    onPickup(listener) {
      pickups.add(listener);
      return () => pickups.delete(listener);
    },
    async signOut(options = {}) {
      const from = loaded;
      if (from === null || readyUid() === null) throw new PortError('auth/no-current-user');
      if (options.clearBank !== undefined) await options.clearBank();
      await beforeNewIdentity();
      await from.auth.signOut();
      // The fresh anonymous session is this page's own: no peer to wait for.
      try {
        await deps.db.delete('meta', ANON_MARKER_KEY);
      } catch (error) {
        deps.report('anonymous marker clear', error);
      }
      const user = await ensureAnonymousSession(sessionSeams(from));
      await changeIdentity(from, user);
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
      onReturn(listener) {
        const visible = () => {
          if (document.visibilityState === 'visible') listener();
        };
        window.addEventListener('focus', listener);
        document.addEventListener('visibilitychange', visible);
        return () => {
          window.removeEventListener('focus', listener);
          document.removeEventListener('visibilitychange', visible);
        };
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
