import { createRealClock, type Rng, sha256Hex } from '@ratchet/router';
import { GoogleAIBackend, getAI } from 'firebase/ai';
import { getRemoteConfig } from 'firebase/remote-config';
import { openRatchetDb } from '../adapters/idb-schema.ts';
import { createLiveModelAdapter } from '../adapters/live-model.ts';
import { isOnline } from '../platform/connectivity.ts';
import { getCore } from '../platform/firebase.ts';
import { bundledPolicy } from '../platform/policy-source.ts';
import { browserParts, bundledVersionKeys } from '../platform/version-keys.ts';
import { createWorkspaceRuntime, type WorkspaceRuntime } from './runtime.ts';

// The Workspace's one composition root (D-04, Pattern 2), memoized per page. Firebase starts in the
// order D-04 and D-28 fix: the app and App Check first, because AI captures App Check when getAI
// runs, then AI and Remote Config. Auth and Firestore are never initialized here (Phase 4).
let started: Promise<WorkspaceRuntime> | undefined;

export function startWorkspace(): Promise<WorkspaceRuntime> {
  started ??= boot();
  return started;
}

// What the live root throws when IndexedDB cannot open, so the Workspace can say so (UI-SPEC E9).
export class StorageUnavailable extends Error {
  constructor() {
    super('IndexedDB could not open');
    this.name = 'StorageUnavailable';
  }
}

async function boot(): Promise<WorkspaceRuntime> {
  const { app } = getCore();
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  // Registered after App Check, as D-04 orders it; the policy source reads it from Task 2 on.
  getRemoteConfig(app);
  // The clamped bundled defaults, which Remote Config falls back to.
  const policy = bundledPolicy();
  const adapter = createLiveModelAdapter({ ai });
  const db = await openRatchetDb().catch(() => {
    throw new StorageUnavailable();
  });
  const browser = browserParts(navigator);
  const teacherModelId = policy.snapshot().cloudModelId;
  const { promptVersion, versionKeys } = bundledVersionKeys({ teacherModelId, ...browser });
  return createWorkspaceRuntime({
    db,
    adapter,
    policy,
    clock: createRealClock(),
    rng: cryptoRng(),
    hash: sha256Hex,
    versionKeys,
    versionParts: { teacherModelId, ...browser, promptVersion },
    online: isOnline,
    adapterKind: 'live',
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
