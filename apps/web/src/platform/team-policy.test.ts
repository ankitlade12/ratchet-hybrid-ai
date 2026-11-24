import { signal } from '@preact/signals';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import type { SessionState } from '../team/team-plane.ts';
import type { CurrentTeam } from '../team/team-service.ts';
import {
  type DocData,
  isServerTime,
  type PortScalar,
  type TeamDataPort,
  type WriteOp,
} from './data-port.ts';
import {
  createTeamPolicyLayer,
  POLICY_OUT_OF_RANGE,
  type PolicyPlane,
  readTeamPolicy,
  resetTeamPolicy,
  saveTeamPolicy,
  TEAM_POLICY_CACHE_KEY,
  type TeamPolicyLayer,
  teamPolicyPath,
} from './team-policy.ts';

// The team policy layer (D-29, D-31; DASH-03) in Node: an in-memory port whose listeners hear each
// document as it changes, a plane made of the two signals the layer reads, and the app's own
// IndexedDB schema on fake-indexeddb. No rules apply here; tests/rules/policy.test.ts runs the same
// writes against the real ones.

const UID = 'leadUid'.padEnd(28, '0');
const OTHER_UID = 'otherUid'.padEnd(28, '0');
const TEAM_ID = 'TeamAutoId0000000001';
const SANDBOX: CurrentTeam = {
  teamId: UID,
  name: 'Sandbox',
  sandbox: true,
  role: 'lead',
  since: 1,
};
const NORTHWIND: CurrentTeam = {
  teamId: TEAM_ID,
  name: 'Northwind support',
  sandbox: false,
  role: 'agent',
  since: 2,
};

function memoryPort() {
  const docs = new Map<string, Record<string, PortScalar>>();
  const listeners = new Map<string, Set<(data: DocData | null) => void>>();
  const committed: (readonly WriteOp[])[] = [];
  const listened: string[] = [];
  const emit = (path: string) => {
    const data = docs.get(path);
    for (const listener of listeners.get(path) ?? [])
      listener(data === undefined ? null : { ...data });
  };
  const port: TeamDataPort = {
    async get(path) {
      const data = docs.get(path);
      return data === undefined ? null : { ...data };
    },
    async query() {
      return [];
    },
    async commit(ops) {
      committed.push(ops);
      for (const op of ops) {
        if (op.op === 'delete') docs.delete(op.path);
        else {
          const next: Record<string, PortScalar> = {};
          for (const [key, value] of Object.entries(op.data)) {
            next[key] = isServerTime(value) ? 1_795_000_000_000 : (value as PortScalar);
          }
          docs.set(op.path, next);
        }
        emit(op.path);
      }
    },
    listen(path, next) {
      listened.push(path);
      const set = listeners.get(path) ?? new Set();
      set.add(next);
      listeners.set(path, set);
      queueMicrotask(() => {
        const data = docs.get(path);
        if (set.has(next)) next(data === undefined ? null : { ...data });
      });
      return () => set.delete(next);
    },
    listenQuery() {
      return () => {};
    },
    newId: () => 'TeamAutoId0000000009',
  };
  const listening = (path: string) => listeners.get(path)?.size ?? 0;
  return { port, docs, committed, listened, listening };
}

function plane(port: TeamDataPort, session: SessionState, current: CurrentTeam | null) {
  const sessionSignal = signal<SessionState>(session);
  const currentSignal = signal<CurrentTeam | null>(current);
  const deps: PolicyPlane = {
    session: sessionSignal,
    current: currentSignal,
    data: async () => port,
  };
  return { deps, session: sessionSignal, current: currentSignal };
}

const ready = (uid = UID): SessionState => ({
  kind: 'ready',
  uid,
  isAnonymous: true,
  displayName: null,
});

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database(name = `test-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

// Until the layer's values satisfy the check, as the next snapshot lands.
async function settled(layer: TeamPolicyLayer, check: (layer: TeamPolicyLayer) => void) {
  await vi.waitFor(() => check(layer));
}

describe('reading a team policy document (T-04-15)', () => {
  test('each value goes through clampParam on read: in bounds is the team’s, past a bound is held there', () => {
    expect(readTeamPolicy({ tau: 0.99, shadowRate: 0.25, window: 40 })).toEqual({
      trust_tau: { value: 0.97, tag: 'clamped' },
      shadow_rate: { value: 0.25, tag: 'team' },
      trust_window: { value: 50, tag: 'clamped' },
    });
    expect(readTeamPolicy({ tau: 0.95, shadowRate: 1 / 3, window: 500 })).toEqual({
      trust_tau: { value: 0.95, tag: 'team' },
      shadow_rate: { value: 1 / 3, tag: 'team' },
      trust_window: { value: 500, tag: 'team' },
    });
  });

  test('a field that isn’t a value of its parameter reads as missing, so Remote Config’s applies', () => {
    expect(readTeamPolicy({ tau: '0.95', shadowRate: null, window: 200.5 })).toEqual({});
    expect(readTeamPolicy({ tau: Number.NaN, window: Number.POSITIVE_INFINITY })).toEqual({});
    expect(readTeamPolicy(null)).toEqual({});
  });
});

describe('the lead’s writes (D-32)', () => {
  test('saving writes the whole document: the three values, the lead’s uid and the server’s time', async () => {
    const { port, committed } = memoryPort();
    await saveTeamPolicy(port, TEAM_ID, UID, { tau: 0.95, shadowRate: 1 / 5, window: 200 });
    expect(committed).toEqual([
      [
        {
          op: 'set',
          path: `teams/${TEAM_ID}/policy/current`,
          data: {
            tau: 0.95,
            shadowRate: 0.2,
            window: 200,
            updatedBy: UID,
            updatedAt: { $serverTime: true },
          },
        },
      ],
    ]);
  });

  test('a value outside POLICY’s bounds is refused before any request', async () => {
    const { port, committed } = memoryPort();
    for (const values of [
      { tau: 0.99, shadowRate: 0.2, window: 200 },
      { tau: 0.9, shadowRate: 0.04, window: 200 },
      { tau: 0.9, shadowRate: 0.2, window: 501 },
      { tau: 0.9, shadowRate: 0.2, window: 200.5 },
    ]) {
      await expect(saveTeamPolicy(port, TEAM_ID, UID, values)).rejects.toMatchObject({
        code: POLICY_OUT_OF_RANGE,
      });
    }
    // Both ends are in bounds.
    await saveTeamPolicy(port, TEAM_ID, UID, { tau: 0.8, shadowRate: 0.05, window: 50 });
    await saveTeamPolicy(port, TEAM_ID, UID, { tau: 0.97, shadowRate: 0.5, window: 500 });
    expect(committed).toHaveLength(2);
  });

  test('“Use Ratchet’s defaults” deletes the document', async () => {
    const { port, committed, docs } = memoryPort();
    await saveTeamPolicy(port, TEAM_ID, UID, { tau: 0.95, shadowRate: 0.2, window: 200 });
    await resetTeamPolicy(port, TEAM_ID);
    expect(committed.at(-1)).toEqual([{ op: 'delete', path: teamPolicyPath(TEAM_ID) }]);
    expect(docs.has(teamPolicyPath(TEAM_ID))).toBe(false);
  });
});

describe('the team policy layer (D-29, D-31)', () => {
  test('it listens to the current team’s document only once a session exists, and applies each snapshot', async () => {
    const store = memoryPort();
    const layer = await createTeamPolicyLayer({ db: await database() });
    const { deps, session } = plane(store.port, { kind: 'starting' }, SANDBOX);
    const heard = vi.fn();
    layer.subscribe(heard);
    layer.attach(deps);
    await Promise.resolve();
    expect(store.listened).toEqual([]);
    expect(layer.values()).toEqual({});

    session.value = ready();
    await vi.waitFor(() => expect(store.listened).toEqual([teamPolicyPath(UID)]));
    expect(layer.team()).toEqual({ teamId: UID, name: 'Sandbox', sandbox: true, role: 'lead' });
    expect(layer.meta()).toBeNull();

    await saveTeamPolicy(store.port, UID, UID, { tau: 0.95, shadowRate: 0.2, window: 200 });
    await settled(layer, (l) => expect(l.values().trust_tau).toEqual({ value: 0.95, tag: 'team' }));
    expect(layer.meta()).toEqual({ updatedBy: UID, updatedAt: 1_795_000_000_000 });
    expect(heard).toHaveBeenCalled();

    // Signed out, nothing more is listened to.
    session.value = { kind: 'starting' };
    expect(store.listening(teamPolicyPath(UID))).toBe(0);
  });

  test('the last document read waits in meta, so an offline boot routes with it', async () => {
    const db = await database();
    const store = memoryPort();
    await saveTeamPolicy(store.port, TEAM_ID, UID, { tau: 0.85, shadowRate: 0.1, window: 100 });
    const first = await createTeamPolicyLayer({ db });
    first.attach(plane(store.port, ready(), NORTHWIND).deps);
    await settled(first, (l) => expect(l.values().trust_window?.value).toBe(100));
    await vi.waitFor(async () =>
      expect((await db.get('meta', TEAM_POLICY_CACHE_KEY))?.value).toMatchObject({ uid: UID }),
    );

    // The next boot, offline: no session, so no listen, and the cached values apply at once.
    const offline = memoryPort();
    const boot = await createTeamPolicyLayer({ db });
    expect(boot.values()).toEqual({
      trust_tau: { value: 0.85, tag: 'team' },
      shadow_rate: { value: 0.1, tag: 'team' },
      trust_window: { value: 100, tag: 'team' },
    });
    expect(boot.team()).toMatchObject({ name: 'Northwind support', role: 'agent' });
    boot.attach(plane(offline.port, { kind: 'waiting-online' }, null).deps);
    await Promise.resolve();
    expect(offline.listened).toEqual([]);
    expect(boot.values().trust_tau?.value).toBe(0.85);
  });

  test('a new current team is listened to instead, and the last team’s values stop at once', async () => {
    const store = memoryPort();
    await saveTeamPolicy(store.port, TEAM_ID, UID, { tau: 0.95, shadowRate: 0.5, window: 300 });
    const layer = await createTeamPolicyLayer({ db: await database() });
    const { deps, current } = plane(store.port, ready(), NORTHWIND);
    layer.attach(deps);
    await settled(layer, (l) => expect(l.values().trust_tau?.value).toBe(0.95));

    // The membership is gone: the plane makes the sandbox current (D-14).
    current.value = SANDBOX;
    expect(layer.values()).toEqual({});
    expect(layer.meta()).toBeNull();
    expect(layer.team()).toMatchObject({ teamId: UID, sandbox: true, role: 'lead' });
    expect(store.listening(teamPolicyPath(TEAM_ID))).toBe(0);
    await vi.waitFor(() => expect(store.listening(teamPolicyPath(UID))).toBe(1));

    await saveTeamPolicy(store.port, UID, UID, { tau: 0.8, shadowRate: 0.05, window: 50 });
    await settled(layer, (l) => expect(l.values().trust_tau?.value).toBe(0.8));
    // A change to the old team's document no longer reaches this page.
    await saveTeamPolicy(store.port, TEAM_ID, UID, { tau: 0.97, shadowRate: 0.5, window: 500 });
    await Promise.resolve();
    expect(layer.values().trust_tau?.value).toBe(0.8);
  });

  test('a document cached under another uid stops applying once a session with a new uid starts', async () => {
    const db = await database();
    const store = memoryPort();
    await saveTeamPolicy(store.port, TEAM_ID, UID, { tau: 0.95, shadowRate: 0.2, window: 200 });
    const first = await createTeamPolicyLayer({ db });
    first.attach(plane(store.port, ready(), NORTHWIND).deps);
    await settled(first, (l) => expect(l.values().trust_tau?.value).toBe(0.95));
    await vi.waitFor(async () =>
      expect((await db.get('meta', TEAM_POLICY_CACHE_KEY))?.value).toBeDefined(),
    );

    const boot = await createTeamPolicyLayer({ db });
    expect(boot.values().trust_tau?.value).toBe(0.95);
    boot.attach(plane(store.port, ready(OTHER_UID), null).deps);
    expect(boot.values()).toEqual({});
    expect(boot.team()).toBeNull();
  });

  test('a team with no document applies none, and a deleted document stops applying', async () => {
    const store = memoryPort();
    await saveTeamPolicy(store.port, UID, UID, { tau: 0.95, shadowRate: 0.2, window: 200 });
    const layer = await createTeamPolicyLayer({ db: await database() });
    layer.attach(plane(store.port, ready(), SANDBOX).deps);
    await settled(layer, (l) => expect(l.values().trust_tau?.value).toBe(0.95));
    await resetTeamPolicy(store.port, UID);
    await settled(layer, (l) => expect(l.values()).toEqual({}));
    expect(layer.meta()).toBeNull();
    expect(layer.team()).toMatchObject({ teamId: UID });
  });
});
