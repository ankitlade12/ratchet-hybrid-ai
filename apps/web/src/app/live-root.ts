import {
  createRealClock,
  type ModelAdapter,
  POLICY,
  POLICY_KEYS,
  type Rng,
  sha256Hex,
} from '@ratchet/router';
import { GoogleAIBackend, getAI } from 'firebase/ai';
import { getToken } from 'firebase/app-check';
import {
  activate,
  ensureInitialized,
  fetchAndActivate,
  getRemoteConfig,
  getValue,
  onConfigUpdate,
  type RemoteConfig,
} from 'firebase/remote-config';
import { openRatchetDb } from '../adapters/idb-schema.ts';
import { createLiveModelAdapter } from '../adapters/live-model.ts';
import {
  watchAppCheckAfterOfflineBoot,
  watchAppCheckRefusal,
} from '../platform/appcheck-health.ts';
import { isOnline } from '../platform/connectivity.ts';
import { reportFailure } from '../platform/errors.ts';
import { getCore } from '../platform/firebase.ts';
import {
  type ClampedPolicySource,
  createRemoteConfigPolicy,
  type PolicyPeers,
  withTeacher,
  withTeamPolicy,
} from '../platform/policy-source.ts';
import { createTeamPolicyLayer } from '../platform/team-policy.ts';
import { browserParts, bundledVersionKeys } from '../platform/version-keys.ts';
import { whenTeamPlane } from '../team/team-plane.ts';
import { createWorkspaceRuntime, type RuntimeParts, type WorkspaceRuntime } from './runtime.ts';
import { bootFacts } from './shell-state.ts';
import { loadTrustNotices, recordVersionChange, watchTrustNotices } from './trust-notices.ts';

// The Workspace's one composition root (D-04, Pattern 2), memoized per page. Firebase starts in the
// order D-04 and D-28 fix: the app and App Check first, because AI captures App Check when getAI
// runs, then AI and Remote Config. Auth and Firestore are never initialized here: the team plane
// starts them after the page's first paint (D-01, D-35), and the team policy layer follows it once
// it does (D-31).
let started: Promise<WorkspaceRuntime> | undefined;

export function startWorkspace(): Promise<WorkspaceRuntime> {
  started ??= boot();
  return started;
}

async function boot(): Promise<WorkspaceRuntime> {
  // Test builds only, and only on a page the harness scripted: the labeled scripted adapter with no
  // Firebase at all (D-30). This branches on MODE, never PROD, because vite build --mode test keeps
  // NODE_ENV production; a production build drops the branch and never contains the adapter.
  if (import.meta.env.MODE === 'test') {
    const script = (globalThis as { __RATCHET_SCRIPT__?: unknown }).__RATCHET_SCRIPT__;
    if (script !== undefined) {
      // A scripted page may ask for an App Check that never answers, so a spec can see the D-44
      // notice after an offline boot with no Firebase loaded.
      if ((globalThis as { __RATCHET_APPCHECK__?: unknown }).__RATCHET_APPCHECK__ === 'hang') {
        watchAppCheck(!isOnline(), () => new Promise(() => {}));
      }
      const { createScriptedAdapter, createScriptedRemoteConfig, readPolicy, readScript } =
        await import('./scripted-model.ts');
      const read = readScript(script);
      const adapter = createScriptedAdapter(read);
      // The script's Remote Config, and in place of the real-time stream a push through the same
      // `next` (D-30): a spec calls globalThis.__ratchetPolicyPush(values).
      const remote = createScriptedRemoteConfig(read.policy);
      Object.assign(globalThis, {
        __ratchetPolicyPush: (values: unknown) => remote.push(readPolicy(values)),
      });
      const [policy, db] = await Promise.all([createRemoteConfigPolicy(remote), openDb()]);
      return assemble(adapter, await withTeamLayer(policy, db), db, 'scripted');
    }
  }
  return bootLive();
}

// D-44: a page that boots offline may never load reCAPTCHA; back online, the shell says so when
// App Check doesn't answer within 5 s, and takes it back if the token arrives late.
function watchAppCheck(bootedOffline: boolean, getAppCheckToken: () => Promise<unknown>): void {
  watchAppCheckAfterOfflineBoot({
    bootedOffline,
    getToken: getAppCheckToken,
    onStuck: () => {
      bootFacts.appCheckStuck.value = true;
    },
    onRecovered: () => {
      bootFacts.appCheckStuck.value = false;
    },
  });
}

// What the live root throws when IndexedDB cannot open, so the Workspace can say so (UI-SPEC E9).
export class StorageUnavailable extends Error {
  constructor() {
    super('IndexedDB could not open');
    this.name = 'StorageUnavailable';
  }
}

// D-30: behind the real-time updates, the fallback fetch runs at most every 30 minutes in
// production, not the SDK's 12 hours; vite dev keeps a minute so edits show.
export const FETCH_INTERVAL_MS = 30 * 60_000;

export function fetchIntervalMs(mode: string): number {
  return mode === 'development' ? 60_000 : FETCH_INTERVAL_MS;
}

// This browser's other Ratchet pages (D-18): what one page activates from Remote Config, the others
// apply (policy-source.ts PolicyPeers). None where BroadcastChannel is missing.
function policyPeers(): PolicyPeers | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  const channel = new BroadcastChannel('ratchet:remote-config');
  return {
    post: (values) => channel.postMessage(values),
    listen(listener) {
      const onMessage = (event: MessageEvent) => listener(event.data);
      channel.addEventListener('message', onMessage);
      return () => channel.removeEventListener('message', onMessage);
    },
  };
}

// Remote Config with the bundled POLICY defaults (D-04, research P6): a 10 s fetch timeout, the
// fallback fetch interval, and the real-time stream, whose updates the policy source activates and
// re-resolves (D-30, Pitfall 5) and shares with this browser's other pages.
function remoteConfig(rc: RemoteConfig) {
  rc.defaultConfig = Object.fromEntries(
    POLICY_KEYS.map((key) => [key, String(POLICY[key].default)]),
  );
  rc.settings.fetchTimeoutMillis = 10_000;
  rc.settings.minimumFetchIntervalMillis = fetchIntervalMs(import.meta.env.MODE);
  return createRemoteConfigPolicy(
    {
      getValue: (key) => getValue(rc, key),
      ensureInitialized: () => ensureInitialized(rc),
      fetchAndActivate: () => fetchAndActivate(rc),
      activate: () => activate(rc),
      onConfigUpdate: (observer) => onConfigUpdate(rc, observer),
    },
    { peers: policyPeers() },
  );
}

// IndexedDB as the shell reports it (E7 to E9): blocked by an older version's connection elsewhere
// (cleared once the open goes through), blocking a newer version that opened elsewhere, or not
// opening at all.
function openDb(): Promise<RuntimeParts['db']> {
  return openRatchetDb(undefined, {
    blocked: () => {
      bootFacts.storage.value = 'blocked';
    },
    blocking: () => {
      bootFacts.storage.value = 'blocking';
    },
  }).then(
    (db) => {
      if (bootFacts.storage.value === 'blocked') bootFacts.storage.value = 'ok';
      return db;
    },
    () => {
      bootFacts.storage.value = 'unavailable';
      throw new StorageUnavailable();
    },
  );
}

async function bootLive(): Promise<WorkspaceRuntime> {
  // Whether the page is online when App Check initializes decides whether reCAPTCHA can load.
  const bootedOffline = !isOnline();
  // A judge's token, kept in this browser, reaches App Check as getCore initializes it (D-28).
  const { app, appCheck } = getCore();
  watchAppCheck(bootedOffline, () => getToken(appCheck, false));
  // D-21: a refusal at an online boot says why before any cloud call (E1, and E14 on team pages).
  watchAppCheckRefusal({
    bootedOffline,
    getToken: () => getToken(appCheck, false),
    onRefused: () => {
      bootFacts.appCheckRefused.value = true;
    },
  });
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const rc = getRemoteConfig(app);
  // The policy waits at most 2 s for Remote Config's cached values; IndexedDB opens meanwhile.
  const [remote, db] = await Promise.all([remoteConfig(rc), openDb()]);
  const policy = await withTeamLayer(remote, db);
  // vite dev only, so the live spec can see the fetch land: source tags, never values.
  if (import.meta.env.DEV) {
    Object.assign(globalThis, { __ratchetDebug: { policySources: () => policy.sources() } });
  }
  return assemble(createLiveModelAdapter({ ai }), policy, db, 'live');
}

// D-29's team layer over Remote Config (D-31): it starts from the team policy this device last
// read, so an offline boot routes with it, and follows the page's team plane once one starts. The
// plane starts after the first paint, and never on the landing, so this loads no Firebase.
async function withTeamLayer(
  remote: ClampedPolicySource,
  db: RuntimeParts['db'],
): Promise<ClampedPolicySource> {
  const layer = await createTeamPolicyLayer({ db });
  void whenTeamPlane().then((plane) => layer.attach(plane));
  return withTeamPolicy(remote, layer);
}

// The parts both boots share: the real clock, Web Crypto's rng and hasher, and version keys from
// the committed lock, the policy's teacher model and this browser. The keys are compared with the
// ones this device saw at its last boot, and a change is told in a re-proving notice (D-17); the
// notices this device keeps (W18) show from the first frame, and follow every other context's
// bank clears. A device that can't record the change still boots: trust under a new key starts
// at n = 0 either way.
async function assemble(
  adapter: ModelAdapter,
  policy: ClampedPolicySource,
  db: RuntimeParts['db'],
  adapterKind: RuntimeParts['adapterKind'],
): Promise<WorkspaceRuntime> {
  const browser = browserParts(navigator);
  const teacherModelId = policy.snapshot().cloudModelId;
  const { promptVersion, versionKeys } = bundledVersionKeys({ teacherModelId, ...browser });
  await recordVersionChange(db, versionKeys, Date.now()).catch((error: unknown) =>
    reportFailure('version change', error),
  );
  await loadTrustNotices(db).catch((error: unknown) => reportFailure('trust notices read', error));
  watchTrustNotices(db);
  return createWorkspaceRuntime({
    db,
    adapter,
    // The teacher the version keys were built from, for the page's life (code review WR-06).
    policy: withTeacher(policy, teacherModelId),
    clock: createRealClock(),
    rng: cryptoRng(),
    hash: sha256Hex,
    versionKeys,
    versionParts: { teacherModelId, ...browser, promptVersion },
    online: isOnline,
    adapterKind,
  });
}

// Uniform in [0, 1) from Web Crypto: shadow-check sampling in the live app is never seeded.
function cryptoRng(): Rng {
  const word = new Uint32Array(1);
  return {
    next() {
      crypto.getRandomValues(word);
      return (word[0] ?? 0) / 2 ** 32;
    },
  };
}
