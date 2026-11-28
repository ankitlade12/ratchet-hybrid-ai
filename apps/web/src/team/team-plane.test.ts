import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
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
import type { AuthProvider, LinkOutcome, SessionUser } from './auth-session.ts';
import { createTeamPlane, type TeamPlane, type TeamPlaneDeps } from './team-plane.ts';
import { TEAM_CURRENT_KEY } from './team-service.ts';

// The team plane's identity and membership transitions (D-03, D-05, D-06, D-12, D-14), in Node:
// an in-memory port that emits a listener's document whenever it changes, an in-memory Auth whose
// ID-token listeners fire on every change of the user, and the app's own IndexedDB schema on
// fake-indexeddb. No rules apply here; tests/rules/team-service.test.ts runs the service against
// the real ones.

type Doc = Record<string, PortScalar>;

// `listingFails` names a collection whose listing fails, with the code it fails with; `listings`
// records every collection a listener asked for.
function memoryPort(listingFails: Readonly<Record<string, string>> = {}) {
  const docs = new Map<string, Doc>();
  const listeners = new Set<() => void>();
  const listings: string[] = [];
  let ids = 0;
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const parent = (path: string) => path.slice(0, path.lastIndexOf('/'));
  const matches = (data: DocData, [field, op, value]: Where) =>
    op === '==' ? data[field] === value : true;
  const entriesOf = (collection: string, where: readonly Where[]): DocEntry[] =>
    [...docs]
      .filter(([path]) => parent(path) === collection)
      .map(([path, data]) => ({ id: path.slice(collection.length + 1), data: { ...data } }))
      .filter((entry) => where.every((clause) => matches(entry.data, clause)));
  const port: TeamDataPort = {
    async get(path) {
      const data = docs.get(path);
      return data === undefined ? null : { ...data };
    },
    async query(collection, where) {
      return entriesOf(collection, where);
    },
    async commit(ops) {
      for (const op of ops) {
        if (op.op === 'delete') {
          docs.delete(op.path);
          continue;
        }
        const next: Doc = op.merge === true ? { ...(docs.get(op.path) ?? {}) } : {};
        for (const [key, value] of Object.entries(op.data)) {
          if (isIncrement(value)) next[key] = Number(next[key] ?? 0) + value.$increment;
          else if (isServerTime(value)) next[key] = Date.now();
          else next[key] = value;
        }
        docs.set(op.path, next);
      }
      notify();
    },
    listen(path, next) {
      let last: string | undefined;
      const emit = () => {
        const data = docs.get(path) ?? null;
        const shown = JSON.stringify(data);
        if (shown === last) return;
        last = shown;
        next(data === null ? null : { ...data });
      };
      queueMicrotask(emit);
      listeners.add(emit);
      return () => listeners.delete(emit);
    },
    listenQuery(collection, where, next, error) {
      listings.push(collection);
      const code = listingFails[collection];
      if (code !== undefined) {
        queueMicrotask(() => error(new PortError(code)));
        return () => {};
      }
      let last: string | undefined;
      const emit = () => {
        const entries = entriesOf(collection, where);
        const shown = JSON.stringify(entries);
        if (shown === last) return;
        last = shown;
        next(entries);
      };
      queueMicrotask(emit);
      listeners.add(emit);
      return () => listeners.delete(emit);
    },
    newId: () => {
      ids += 1;
      return `TeamAutoId${String(ids).padStart(10, '0')}`;
    },
  };
  return { port, docs, notify, listings };
}

function memoryAuth(initial: SessionUser | null) {
  let user = initial;
  let anons = 0;
  const listeners = new Set<(next: SessionUser | null) => void>();
  const set = (next: SessionUser | null) => {
    user = next;
    for (const listener of [...listeners]) listener(next);
  };
  let link: () => Promise<LinkOutcome> = async () => {
    if (user === null) throw new PortError('auth/no-current-user');
    const linked = { ...user, isAnonymous: false, displayName: 'Maya Okafor' };
    set(linked);
    return { kind: 'linked', user: linked, firstName: 'Maya' };
  };
  const auth: AuthProvider = {
    authStateReady: async () => {},
    currentUser: () => user,
    onIdTokenChanged(listener) {
      listeners.add(listener);
      listener(user);
      return () => listeners.delete(listener);
    },
    async signInAnonymously() {
      anons += 1;
      const next = { uid: `anon${anons}`.padEnd(28, '0'), isAnonymous: true, displayName: null };
      set(next);
      return next;
    },
    linkWithPopup: () => link(),
    signOut: vi.fn(async () => {
      set(null);
    }),
  };
  return {
    auth,
    set,
    current: () => user,
    onLink(next: () => Promise<LinkOutcome>) {
      link = next;
    },
  };
}

const TEAM = 'TeamAutoId0000000001';
const MAYA: SessionUser = {
  uid: 'mayaUid'.padEnd(28, '0'),
  isAnonymous: false,
  displayName: 'Maya Okafor',
};

// An agent of Northwind support: their sandbox, their membership, the code they joined with (in the
// joins document, A-WR-01) and their pointer to the team.
function seedAgent(docs: Map<string, Doc>, uid = MAYA.uid): void {
  docs.set(`teams/${uid}`, { name: 'Sandbox', createdBy: uid, createdAt: 1, sandbox: true });
  docs.set(`teams/${uid}/members/${uid}`, { role: 'lead', joinedAt: 1, name: 'You' });
  docs.set(`teams/${TEAM}`, {
    name: 'Northwind support',
    createdBy: 'leadUid'.padEnd(28, '0'),
    createdAt: 1,
    sandbox: false,
  });
  docs.set(`teams/${TEAM}/members/${uid}`, { role: 'agent', joinedAt: 2, name: 'Maya' });
  docs.set(`teams/${TEAM}/joins/${uid}`, { inviteCode: '7K3M9QXR2B5T8VWZ' });
  docs.set(`users/${uid}`, { teamId: TEAM, updatedAt: 2 });
}

const dbs: string[] = [];
const open: IDBPDatabase<RatchetDB>[] = [];
let count = 0;
afterEach(async () => {
  for (const db of open.splice(0)) db.close();
  for (const name of dbs.splice(0)) await deleteDB(name);
});

async function start(
  user: SessionUser | null,
  seed: (docs: Map<string, Doc>) => void = () => {},
  extra: Partial<TeamPlaneDeps> = {},
  listingFails: Readonly<Record<string, string>> = {},
) {
  count += 1;
  const name = `team-plane-${count}`;
  dbs.push(name);
  const db: IDBPDatabase<RatchetDB> = await openRatchetDb(name);
  open.push(db);
  const store = memoryPort(listingFails);
  seed(store.docs);
  const identity = memoryAuth(user);
  const report = vi.fn();
  const plane = createTeamPlane({
    db,
    backend: async () => ({ auth: identity.auth, port: async () => store.port }),
    locks: { request: (_name, callback) => callback({}) },
    online: () => true,
    onOnline: () => () => {},
    now: () => Date.now(),
    report,
    ...extra,
  });
  return { plane, store, identity, db, report };
}

async function teamReady(plane: TeamPlane, teamId: string): Promise<void> {
  await vi.waitFor(() => expect(plane.current.value?.teamId).toBe(teamId));
}

describe('losing the membership (D-14, T12)', () => {
  test('a vanished member document falls back to the sandbox, raises T12 once and stops team policy', async () => {
    const { plane, store } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    const lost = vi.fn();
    plane.onMembershipLost(lost);
    // The lead removes Maya on another device.
    store.docs.delete(`teams/${TEAM}/members/${MAYA.uid}`);
    store.notify();
    await teamReady(plane, MAYA.uid);
    // Current is the sandbox, so the team's policy no longer applies (D-31's layer follows it).
    expect(plane.current.value).toMatchObject({ teamId: MAYA.uid, sandbox: true });
    expect(plane.notices.value.lost).toEqual({ teamId: TEAM, name: 'Northwind support' });
    // The rows move once the sandbox is saved as current.
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    expect(lost.mock.calls[0]?.[0]).toMatchObject({ teamId: TEAM });
    await vi.waitFor(() => expect(store.docs.get(`users/${MAYA.uid}`)?.teamId).toBe(MAYA.uid));
    // Dismissed, it stays dismissed: the same loss heard again (the flusher's denial) changes nothing.
    plane.dismissNotice('membership-lost');
    expect(plane.notices.value.lost).toBeNull();
    await plane.fallBackToSandbox(TEAM);
    expect(plane.notices.value.lost).toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  test('a flush that finds the membership gone (fallBackToSandbox) raises T12 too', async () => {
    const { plane } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    await plane.fallBackToSandbox(TEAM);
    expect(plane.current.value).toMatchObject({ teamId: MAYA.uid, sandbox: true });
    expect(plane.notices.value.lost).toEqual({ teamId: TEAM, name: 'Northwind support' });
  });

  test('a pointer moved by another tab (it joined a team) re-reads the current team', async () => {
    const { plane, store } = await start(MAYA, (docs) => {
      seedAgent(docs);
      docs.set(`users/${MAYA.uid}`, { teamId: MAYA.uid, updatedAt: 1 });
    });
    await teamReady(plane, MAYA.uid);
    await store.port.commit([
      { op: 'set', path: `users/${MAYA.uid}`, data: { teamId: TEAM, updatedAt: 3 } },
    ]);
    await teamReady(plane, TEAM);
    expect(plane.current.value).toMatchObject({ role: 'agent', name: 'Northwind support' });
    expect(plane.notices.value.lost).toBeNull();
  });
});

describe('leaving (D-12, T9)', () => {
  test('one best-effort pass first, then the member delete and the pointer to the sandbox; the rows move and no T12', async () => {
    const { plane, store } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    const order: string[] = [];
    plane.beforeIdentityChange(async () => {
      order.push(`pass:${store.docs.has(`teams/${TEAM}/members/${MAYA.uid}`) ? 'member' : 'gone'}`);
    });
    const lost = vi.fn(() => order.push('rows move'));
    plane.onMembershipLost(lost);
    await plane.leaveTeam();
    expect(order).toEqual(['pass:member', 'rows move']);
    expect(store.docs.has(`teams/${TEAM}/members/${MAYA.uid}`)).toBe(false);
    expect(store.docs.get(`users/${MAYA.uid}`)?.teamId).toBe(MAYA.uid);
    expect(plane.current.value).toMatchObject({ teamId: MAYA.uid, sandbox: true });
    expect(plane.notices.value.lost).toBeNull();
  });

  test('a lead can’t leave: nothing is written and the team stays', async () => {
    const { plane, store } = await start(MAYA, (docs) => {
      seedAgent(docs);
      docs.set(`teams/${TEAM}/members/${MAYA.uid}`, { role: 'lead', joinedAt: 2, name: 'Maya' });
    });
    await teamReady(plane, TEAM);
    await expect(plane.leaveTeam()).rejects.toBeInstanceOf(PortError);
    expect(store.docs.has(`teams/${TEAM}/members/${MAYA.uid}`)).toBe(true);
    expect(plane.current.value?.teamId).toBe(TEAM);
  });
});

describe('signing out (D-05, D-06, T11)', () => {
  test('with the bank clear: the clear runs first, and when it fails nobody is signed out', async () => {
    const { plane, identity } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    const order: string[] = [];
    plane.beforeIdentityChange(async () => {
      order.push('pass');
    });
    await expect(
      plane.signOut({
        clearBank: async () => {
          order.push('clear');
          throw new Error('bank clear failed');
        },
      }),
    ).rejects.toThrow('bank clear failed');
    expect(order).toEqual(['clear']);
    expect(identity.auth.signOut).not.toHaveBeenCalled();
    expect(plane.session.value).toMatchObject({ kind: 'ready', uid: MAYA.uid, isAnonymous: false });
  });

  test('the clear, the pass, then a fresh anonymous session and its own new sandbox; the device keeps its data', async () => {
    const { plane, identity, store, db } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    // Device-keyed data (D-06): it outlives every identity.
    await db.put('meta', { key: 'pref:localOnly', value: true });
    const order: string[] = [];
    plane.beforeIdentityChange(async () => {
      order.push('pass');
    });
    const changes = vi.fn();
    plane.onIdentityChange(changes);
    await plane.signOut({
      clearBank: async () => {
        order.push('clear');
      },
    });
    expect(order).toEqual(['clear', 'pass']);
    expect(identity.auth.signOut).toHaveBeenCalledTimes(1);
    const session = plane.session.value;
    expect(session).toMatchObject({ kind: 'ready', isAnonymous: true });
    const fresh = session.kind === 'ready' ? session.uid : '';
    expect(fresh).not.toBe(MAYA.uid);
    expect(changes).toHaveBeenCalledWith({ from: MAYA.uid, to: fresh });
    expect(changes).toHaveBeenCalledTimes(1);
    await teamReady(plane, fresh);
    expect(store.docs.get(`teams/${fresh}`)).toMatchObject({ sandbox: true, createdBy: fresh });
    expect((await db.get('meta', 'pref:localOnly'))?.value).toBe(true);
    expect((await db.get('meta', TEAM_CURRENT_KEY))?.value).toMatchObject({ uid: fresh });
  });
});

describe('the Google account already had Ratchet (D-03, T13)', () => {
  test('the pass runs once, the uid changes to that account’s, its team loads, and T13 shows', async () => {
    const anon: SessionUser = {
      uid: 'anonUid'.padEnd(28, '0'),
      isAnonymous: true,
      displayName: null,
    };
    const { plane, identity } = await start(anon, (docs) => {
      seedAgent(docs);
      docs.set(`teams/${anon.uid}`, {
        name: 'Sandbox',
        createdBy: anon.uid,
        createdAt: 1,
        sandbox: true,
      });
      docs.set(`teams/${anon.uid}/members/${anon.uid}`, { role: 'lead', joinedAt: 1, name: 'You' });
      docs.set(`users/${anon.uid}`, { teamId: anon.uid, updatedAt: 1 });
    });
    await teamReady(plane, anon.uid);
    identity.onLink(async () => ({
      kind: 'in-use',
      async signIn() {
        identity.set(MAYA);
        return { user: MAYA, firstName: 'Maya' };
      },
    }));
    const pass = vi.fn(async () => {});
    plane.beforeIdentityChange(pass);
    const changes = vi.fn();
    plane.onIdentityChange(changes);
    const result = await plane.linkGoogle();
    expect(result.kind).toBe('switched');
    expect(plane.session.value).toMatchObject({ kind: 'ready', uid: MAYA.uid, isAnonymous: false });
    await teamReady(plane, TEAM);
    expect(pass).toHaveBeenCalledTimes(1);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(changes).toHaveBeenCalledWith({ from: anon.uid, to: MAYA.uid });
    expect(plane.notices.value.switched).toBe(true);
    plane.dismissNotice('account-switched');
    expect(plane.notices.value.switched).toBe(false);
  });
});

// Review A CR-01: the side panel and the tab share Auth, so a sign-out in another context reaches
// this page only after Auth already runs as the next user. A pass then could only send the uid
// before's counts under the new credentials, and every one of them would be refused.
describe('an identity change made in another context (D-03, D-05)', () => {
  test('runs no best-effort pass, and the change is still heard and the new sandbox loads', async () => {
    const { plane, identity } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    const pass = vi.fn(async () => {});
    plane.beforeIdentityChange(pass);
    const changes = vi.fn();
    plane.onIdentityChange(changes);
    // Another tab signs out: Auth goes to no user, then to that tab's fresh anonymous one.
    const fresh: SessionUser = {
      uid: 'otherTabAnon'.padEnd(28, '0'),
      isAnonymous: true,
      displayName: null,
    };
    identity.set(null);
    identity.set(fresh);
    await teamReady(plane, fresh.uid);
    expect(plane.session.value).toMatchObject({ kind: 'ready', uid: fresh.uid, isAnonymous: true });
    expect(changes).toHaveBeenCalledWith({ from: MAYA.uid, to: fresh.uid });
    expect(pass).not.toHaveBeenCalled();
  });
});

describe('E21: the sandbox that couldn’t start', () => {
  test('a failed sign-in reads as sandboxFailed, and “Try again” reports retrying while it runs', async () => {
    count += 1;
    const name = `team-plane-${count}`;
    dbs.push(name);
    const db = await openRatchetDb(name);
    open.push(db);
    const store = memoryPort();
    const identity = memoryAuth(null);
    let fail = true;
    let release: (() => void) | null = null;
    identity.auth.signInAnonymously = async () => {
      if (fail) throw new PortError('auth/too-many-requests');
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      const user = { uid: 'anonUid'.padEnd(28, '0'), isAnonymous: true, displayName: null };
      identity.set(user);
      return user;
    };
    const plane = createTeamPlane({
      db,
      backend: async () => ({ auth: identity.auth, port: async () => store.port }),
      locks: { request: (_name, callback) => callback({}) },
      online: () => true,
      onOnline: () => () => {},
      now: () => Date.now(),
      report: vi.fn(),
    });
    await vi.waitFor(() => expect(plane.session.value.kind).toBe('failed'));
    expect(plane.notices.value).toMatchObject({ sandboxFailed: true, retrying: false });
    fail = false;
    const retry = plane.retrySignIn();
    expect(plane.notices.value).toMatchObject({ sandboxFailed: true, retrying: true });
    // The retried sign-in is with Auth now: E21 stays up, still "Trying…".
    await vi.waitFor(() => expect(release).not.toBeNull());
    expect(plane.notices.value).toMatchObject({ sandboxFailed: true, retrying: true });
    (release as (() => void) | null)?.();
    await retry;
    expect(plane.notices.value).toMatchObject({ sandboxFailed: false, retrying: false });
    expect(plane.session.value.kind).toBe('ready');
  });
});

describe('the team’s lists, while the Team page watches them (T7, T8)', () => {
  const lead: SessionUser = {
    uid: 'leadUid'.padEnd(28, '0'),
    isAnonymous: false,
    displayName: 'Dana',
  };
  // Dana leads Northwind support, which Maya joined with 7K3M9QXR2B5T8VWZ.
  const seedLead = (docs: Map<string, Doc>) => {
    seedAgent(docs);
    docs.set(`teams/${lead.uid}`, {
      name: 'Sandbox',
      createdBy: lead.uid,
      createdAt: 1,
      sandbox: true,
    });
    docs.set(`teams/${lead.uid}/members/${lead.uid}`, { role: 'lead', joinedAt: 1, name: 'You' });
    docs.set(`teams/${TEAM}/members/${lead.uid}`, { role: 'lead', joinedAt: 1, name: 'Dana' });
    docs.set(`users/${lead.uid}`, { teamId: TEAM, updatedAt: 1 });
  };
  const codes = (plane: TeamPlane) => {
    const { members } = plane.teamState.value;
    return members.kind === 'ready' ? members.items.map((m) => [m.name, m.inviteCode]) : null;
  };

  test('members lead first, and for a lead the invites newest first, kept live', async () => {
    const { plane, store } = await start(lead, (docs) => {
      seedLead(docs);
      docs.set('invites/7K3M9QXR2B5T8VWZ', {
        teamId: TEAM,
        teamName: 'Northwind support',
        createdBy: lead.uid,
        createdAt: 1_000,
      });
      docs.set('invites/AAAAAAAAAAAAAAAA', {
        teamId: TEAM,
        teamName: 'Northwind support',
        createdBy: lead.uid,
        createdAt: 2_000,
      });
      docs.set('invites/BBBBBBBBBBBBBBBB', {
        teamId: 'OtherTeamAutoId00003',
        teamName: 'Elsewhere',
        createdBy: 'someone',
        createdAt: 3_000,
      });
    });
    await teamReady(plane, TEAM);
    expect(plane.teamState.value.members.kind).toBe('idle');
    const stop = plane.watchTeam();
    await vi.waitFor(() => expect(plane.teamState.value.members.kind).toBe('ready'));
    const state = plane.teamState.value;
    expect(state.teamId).toBe(TEAM);
    expect(state.members.kind === 'ready' && state.members.items.map((m) => m.name)).toEqual([
      'Dana',
      'Maya',
    ]);
    await vi.waitFor(() =>
      expect(
        plane.teamState.value.invites.kind === 'ready' &&
          plane.teamState.value.invites.items.map((invite) => invite.code),
      ).toEqual(['AAAAAAAAAAAAAAAA', '7K3M9QXR2B5T8VWZ']),
    );
    // Live: a removal shows without a reload.
    await store.port.commit([{ op: 'delete', path: `teams/${TEAM}/members/${MAYA.uid}` }]);
    await vi.waitFor(() =>
      expect(
        plane.teamState.value.members.kind === 'ready' &&
          plane.teamState.value.members.items.length,
      ).toBe(1),
    );
    stop();
    expect(plane.teamState.value.members.kind).toBe('idle');
  });

  // Review A-WR-01: the code each agent joined with reaches the lead's view only, from the joins
  // listing, for "Also revoke their invite".
  test('the lead’s members carry each agent’s code from the joins listing, kept live', async () => {
    const { plane, store } = await start(lead, seedLead);
    await teamReady(plane, TEAM);
    const stop = plane.watchTeam();
    await vi.waitFor(() =>
      expect(codes(plane)).toEqual([
        ['Dana', null],
        ['Maya', '7K3M9QXR2B5T8VWZ'],
      ]),
    );
    expect(store.listings).toContain(`teams/${TEAM}/joins`);
    await store.port.commit([{ op: 'delete', path: `teams/${TEAM}/joins/${MAYA.uid}` }]);
    await vi.waitFor(() =>
      expect(codes(plane)).toEqual([
        ['Dana', null],
        ['Maya', null],
      ]),
    );
    stop();
  });

  test('a joins listing that fails leaves every code null, and the members still show', async () => {
    const { plane, report } = await start(
      lead,
      seedLead,
      {},
      {
        [`teams/${TEAM}/joins`]: 'permission-denied',
      },
    );
    await teamReady(plane, TEAM);
    const stop = plane.watchTeam();
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('joins watch', expect.anything()));
    await vi.waitFor(() =>
      expect(codes(plane)).toEqual([
        ['Dana', null],
        ['Maya', null],
      ]),
    );
    stop();
  });

  test('an agent’s lists hold the members only, with no codes, and never ask for the joins', async () => {
    const { plane, store } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    const stop = plane.watchTeam();
    await vi.waitFor(() => expect(plane.teamState.value.members.kind).toBe('ready'));
    expect(plane.teamState.value.invites.kind).toBe('idle');
    expect(codes(plane)).toEqual([['Maya', null]]);
    expect(store.listings).not.toContain(`teams/${TEAM}/joins`);
    stop();
  });
});

// The side panel can't show Google's popup (Phase 1 D-19), so its sign-in opens a tab; the panel then
// picks the session up from the shared IndexedDB (D-04, research Pitfall 3).
describe('the side panel picks up a sign-in made in a tab (D-04, TEAM-04)', () => {
  const ANON: SessionUser = {
    uid: 'panelAnon'.padEnd(28, '0'),
    isAnonymous: true,
    displayName: null,
  };
  const seedAnon = (docs: Map<string, Doc>) => {
    docs.set(`teams/${ANON.uid}`, {
      name: 'Sandbox',
      createdBy: ANON.uid,
      createdAt: 1,
      sandbox: true,
    });
    docs.set(`teams/${ANON.uid}/members/${ANON.uid}`, { role: 'lead', joinedAt: 1, name: 'You' });
    docs.set(`users/${ANON.uid}`, { teamId: ANON.uid, updatedAt: 1 });
  };
  // The panel coming back into view: Chrome's focus or visibilitychange.
  function returns() {
    const listeners = new Set<() => void>();
    return {
      onReturn(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      fire() {
        for (const listener of [...listeners]) listener();
      },
    };
  }

  test('a same-uid ID-token event that is no longer anonymous moves the session to Google within one event', async () => {
    const { plane, identity } = await start(ANON, seedAnon);
    await teamReady(plane, ANON.uid);
    identity.set({ ...ANON, isAnonymous: false, displayName: 'Dana Whitfield' });
    expect(plane.session.value).toEqual({
      kind: 'ready',
      uid: ANON.uid,
      isAnonymous: false,
      displayName: 'Dana Whitfield',
    });
  });

  test('with the link opened and no pickup by the next focus or visibilitychange, "Signed in in another tab?" shows', async () => {
    const back = returns();
    const { plane, identity } = await start(ANON, seedAnon, { onReturn: back.onReturn });
    await teamReady(plane, ANON.uid);
    plane.awaitSignInElsewhere();
    expect(plane.notices.value.signedInElsewhere).toBe(false);
    back.fire();
    expect(plane.notices.value.signedInElsewhere).toBe(true);
    // The pickup arriving late takes the notice back.
    identity.set({ ...ANON, isAnonymous: false, displayName: 'Dana Whitfield' });
    expect(plane.notices.value.signedInElsewhere).toBe(false);
  });

  test('a pickup before the panel comes back raises nothing, and is heard once', async () => {
    const back = returns();
    const { plane, identity } = await start(ANON, seedAnon, { onReturn: back.onReturn });
    await teamReady(plane, ANON.uid);
    const heard = vi.fn();
    plane.onPickup(heard);
    plane.awaitSignInElsewhere();
    identity.set({ ...ANON, isAnonymous: false, displayName: 'Dana Whitfield' });
    back.fire();
    expect(plane.notices.value.signedInElsewhere).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'Dana Whitfield' }));
  });

  test('without the link opened, coming back raises nothing; this page’s own sign-in is no pickup', async () => {
    const back = returns();
    const { plane } = await start(ANON, seedAnon, { onReturn: back.onReturn });
    await teamReady(plane, ANON.uid);
    back.fire();
    expect(plane.notices.value.signedInElsewhere).toBe(false);
    const heard = vi.fn();
    plane.onPickup(heard);
    await plane.linkGoogle();
    expect(heard).not.toHaveBeenCalled();
  });
});

// The kind of session this browser holds, written to meta on each session change (plan 04-07): the
// privacy page starts no team plane, so it reads this to show a visitor's own case first. A label
// only; no ID, name or email goes into it.
describe('the session kind the privacy page reads (plan 04-07)', () => {
  const ANON: SessionUser = {
    uid: 'anonUid'.padEnd(28, '0'),
    isAnonymous: true,
    displayName: null,
  };
  const kind = async (db: IDBPDatabase<RatchetDB>) => (await db.get('meta', 'auth:kind'))?.value;
  const kindIs = (db: IDBPDatabase<RatchetDB>, expected: string) =>
    vi.waitFor(async () => expect(await kind(db)).toBe(expected));

  test('an anonymous session is recorded as anonymous', async () => {
    const { plane, db } = await start(ANON);
    await vi.waitFor(() => expect(plane.session.value.kind).toBe('ready'));
    await kindIs(db, 'anonymous');
  });

  test('a Google session is recorded as google', async () => {
    const { plane, db } = await start(MAYA);
    await vi.waitFor(() => expect(plane.session.value.kind).toBe('ready'));
    await kindIs(db, 'google');
  });

  test('a first visit starts anonymous and the Google link, in place, makes it google', async () => {
    const { plane, db } = await start(ANON);
    await teamReady(plane, ANON.uid);
    await kindIs(db, 'anonymous');
    await plane.linkGoogle();
    await kindIs(db, 'google');
  });

  test('signing out goes back to anonymous: a fresh anonymous session replaces the account', async () => {
    const { plane, db } = await start(MAYA, seedAgent);
    await teamReady(plane, TEAM);
    await kindIs(db, 'google');
    await plane.signOut();
    await kindIs(db, 'anonymous');
  });

  test('the account that already had Ratchet makes it google, on the switch', async () => {
    const { plane, identity, db } = await start(ANON, (docs) => {
      seedAgent(docs);
      docs.set(`teams/${ANON.uid}`, {
        name: 'Sandbox',
        createdBy: ANON.uid,
        createdAt: 1,
        sandbox: true,
      });
      docs.set(`teams/${ANON.uid}/members/${ANON.uid}`, { role: 'lead', joinedAt: 1, name: 'You' });
      docs.set(`users/${ANON.uid}`, { teamId: ANON.uid, updatedAt: 1 });
    });
    await teamReady(plane, ANON.uid);
    identity.onLink(async () => ({
      kind: 'in-use',
      async signIn() {
        identity.set(MAYA);
        return { user: MAYA, firstName: 'Maya' };
      },
    }));
    await plane.linkGoogle();
    await kindIs(db, 'google');
  });

  test('holds only the kind: no uid, name or email', async () => {
    const { plane, db } = await start(MAYA);
    await vi.waitFor(() => expect(plane.session.value.kind).toBe('ready'));
    await kindIs(db, 'google');
    const record = await db.get('meta', 'auth:kind');
    expect(Object.keys(record ?? {}).sort()).toEqual(['key', 'value']);
    expect(JSON.stringify(record)).not.toContain(MAYA.uid);
    expect(JSON.stringify(record)).not.toContain('Maya');
  });

  test('a write that fails is reported by its code, and the session carries on', async () => {
    count += 1;
    const name = `team-plane-${count}`;
    dbs.push(name);
    const real = await openRatchetDb(name);
    open.push(real);
    const failing = new Proxy(real, {
      get(target, property, receiver) {
        if (property === 'put') {
          return (store: string, value: { key?: string }) =>
            value.key === 'auth:kind'
              ? Promise.reject(new DOMException('', 'QuotaExceededError'))
              : target.put(store as 'meta', value as never);
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const { plane, report } = await start(ANON, () => {}, { db: failing });
    await vi.waitFor(() => expect(plane.session.value.kind).toBe('ready'));
    await vi.waitFor(() =>
      expect(report).toHaveBeenCalledWith(
        'auth kind save',
        expect.objectContaining({ name: 'QuotaExceededError' }),
      ),
    );
    expect(plane.session.value).toMatchObject({ kind: 'ready', isAnonymous: true });
  });
});

// 04-01 truth 1: a first visit made offline signs in only once it is back online, and then makes
// its sandbox (the Phase 4 verifier's offline-retry check, brought into the suite).
describe('an offline first visit (04-01, D-01)', () => {
  test('waits for online without signing in, then signs in and makes the sandbox', async () => {
    let online = false;
    let reconnect: (() => void) | null = null;
    const { plane, store, identity } = await start(null, undefined, {
      online: () => online,
      onOnline: (listener) => {
        reconnect = listener;
        return () => {
          reconnect = null;
        };
      },
    });
    await vi.waitFor(() => expect(plane.session.value.kind).toBe('waiting-online'));
    expect(identity.current()).toBeNull();
    expect(reconnect).not.toBeNull();
    online = true;
    (reconnect as (() => void) | null)?.();
    await vi.waitFor(() => expect(plane.session.value.kind).toBe('ready'));
    const uid = identity.current()?.uid ?? '';
    expect(uid).not.toBe('');
    await teamReady(plane, uid);
    expect(store.docs.get(`teams/${uid}`)).toMatchObject({ sandbox: true });
  });
});
