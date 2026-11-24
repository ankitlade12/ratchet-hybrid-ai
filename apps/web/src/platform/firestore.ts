// Firestore behind the team data port (D-35, Pitfall 6). This is the only module in apps/web/src
// that names firebase/firestore, and it loads the SDK only through import() after the Workspace's
// first paint: the full SDK (170 KB gzip) never reaches the entry chunk or the first paint. The
// cache is memoryLocalCache(): the outbox owns durability, so nothing here needs IndexedDB.
//
// createFirestorePort takes either SDK build: the app passes the full one (listeners need
// onSnapshot), the rules suite the lite one. It uses no import.meta.env, so the rules suite runs it
// in Node against the emulator.
import type { Firestore } from 'firebase/firestore';
import {
  type DocData,
  type DocEntry,
  isIncrement,
  isServerTime,
  type PortScalar,
  type PortValue,
  type TeamDataPort,
  toPortError,
  type Where,
} from './data-port.ts';

type Opaque = object;
type SnapshotOptions = { serverTimestamps?: 'estimate' | 'previous' | 'none' };
type DocSnapshotLike = {
  readonly id: string;
  exists(): boolean;
  data(options?: SnapshotOptions): Record<string, unknown> | undefined;
};
type QuerySnapshotLike = { readonly docs: readonly DocSnapshotLike[] };
type BatchLike = {
  set(ref: Opaque, data: Record<string, unknown>, options: { merge: boolean }): unknown;
  delete(ref: Opaque): unknown;
  commit(): Promise<void>;
};

// The SDK calls the port makes, as firebase/firestore and firebase/firestore/lite both declare
// them; `onSnapshot` exists only in the full build.
export interface FirestoreSdk<Db> {
  doc(db: Db, path: string): Opaque;
  collection(db: Db, path: string): Opaque;
  getDoc(ref: Opaque): Promise<DocSnapshotLike>;
  getDocs(query: Opaque): Promise<QuerySnapshotLike>;
  query(ref: Opaque, ...constraints: Opaque[]): Opaque;
  where(field: string | Opaque, op: Where[1], value: unknown): Opaque;
  documentId(): Opaque;
  writeBatch(db: Db): BatchLike;
  increment(n: number): Opaque;
  serverTimestamp(): Opaque;
  // The snapshot arrives as unknown: each overload types it differently, so the port checks it.
  onSnapshot?(
    ref: Opaque,
    next: (snapshot: unknown) => void,
    error: (error: unknown) => void,
  ): () => void;
}

function isDocSnapshot(value: unknown): value is DocSnapshotLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'exists' in value &&
    typeof value.exists === 'function' &&
    'data' in value &&
    typeof value.data === 'function'
  );
}

function isQuerySnapshot(value: unknown): value is QuerySnapshotLike {
  return (
    typeof value === 'object' && value !== null && 'docs' in value && Array.isArray(value.docs)
  );
}

// A Firestore value as the port reads it: timestamps as epoch ms, and anything that isn't a flat
// scalar (no Ratchet document holds one) as null.
function fromSdkValue(value: unknown): PortScalar {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') {
    const ms: unknown = value.toMillis();
    return typeof ms === 'number' ? ms : null;
  }
  return null;
}

function fromSdk(data: Record<string, unknown> | undefined): DocData {
  return Object.fromEntries(
    Object.entries(data ?? {}).map(([key, value]) => [key, fromSdkValue(value)]),
  );
}

// Db comes from `db` only: the SDK's overloads would otherwise infer it from doc(reference, path).
export function createFirestorePort<Db>(sdk: FirestoreSdk<NoInfer<Db>>, db: Db): TeamDataPort {
  const toSdk = (value: PortValue): unknown => {
    if (isIncrement(value)) return sdk.increment(value.$increment);
    if (isServerTime(value)) return sdk.serverTimestamp();
    return value;
  };
  const queryOf = (collectionPath: string, where: readonly Where[]) =>
    sdk.query(
      sdk.collection(db, collectionPath),
      ...where.map(([field, op, value]) =>
        sdk.where(field === '__name__' ? sdk.documentId() : field, op, value),
      ),
    );
  const entries = (snapshot: QuerySnapshotLike): DocEntry[] =>
    snapshot.docs.map((doc) => ({
      id: doc.id,
      data: fromSdk(doc.data({ serverTimestamps: 'estimate' })),
    }));
  const listener = () => {
    if (sdk.onSnapshot === undefined) throw new TypeError('this Firestore build cannot listen');
    return sdk.onSnapshot.bind(sdk);
  };

  return {
    async get(path) {
      try {
        const snapshot = await sdk.getDoc(sdk.doc(db, path));
        return snapshot.exists() ? fromSdk(snapshot.data()) : null;
      } catch (error) {
        throw toPortError(error);
      }
    },
    async query(collectionPath, where) {
      try {
        return entries(await sdk.getDocs(queryOf(collectionPath, where)));
      } catch (error) {
        throw toPortError(error);
      }
    },
    async commit(ops) {
      try {
        const batch = sdk.writeBatch(db);
        for (const op of ops) {
          const ref = sdk.doc(db, op.path);
          if (op.op === 'delete') {
            batch.delete(ref);
          } else {
            const data = Object.fromEntries(
              Object.entries(op.data).map(([key, value]) => [key, toSdk(value)]),
            );
            batch.set(ref, data, { merge: op.merge === true });
          }
        }
        await batch.commit();
      } catch (error) {
        throw toPortError(error);
      }
    },
    listen(path, next, error) {
      return listener()(
        sdk.doc(db, path),
        (snapshot) => {
          if (!isDocSnapshot(snapshot)) return;
          next(snapshot.exists() ? fromSdk(snapshot.data({ serverTimestamps: 'estimate' })) : null);
        },
        (failure) => error(toPortError(failure)),
      );
    },
    listenQuery(collectionPath, where, next, error) {
      return listener()(
        queryOf(collectionPath, where),
        (snapshot) => {
          if (isQuerySnapshot(snapshot)) next(entries(snapshot));
        },
        (failure) => error(toPortError(failure)),
      );
    },
    newId: () => autoId(),
  };
}

const AUTO_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

// A Firestore-style auto ID: 20 characters from [A-Za-z0-9], unbiased, from Web Crypto. Real team
// IDs have this shape, which the rules require (Pitfall 7).
export function autoId(): string {
  let id = '';
  const bytes = new Uint8Array(40);
  while (id.length < 20) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      // 248 = 62 × 4: bytes at or above it would favour the first letters.
      if (byte < 248 && id.length < 20) id += AUTO_ID_ALPHABET[byte % 62];
    }
  }
  return id;
}

// The app's port, loaded on first use after first paint and kept for the page: the full SDK on the
// page's App Check-protected app (the SDK attaches App Check tokens itself, D-21). A failed load
// (a chunk that didn't arrive) is tried again on the next call.
let loading: Promise<TeamDataPort> | undefined;

export function getFirestorePort(): Promise<TeamDataPort> {
  if (loading === undefined) {
    const started = (async () => {
      const [sdk, { getCore }] = await Promise.all([
        import('firebase/firestore'),
        import('./firebase.ts'),
      ]);
      const db: Firestore = sdk.initializeFirestore(getCore().app, {
        localCache: sdk.memoryLocalCache(),
      });
      return createFirestorePort(sdk, db);
    })();
    loading = started;
    started.catch(() => {
      if (loading === started) loading = undefined;
    });
  }
  return loading;
}
