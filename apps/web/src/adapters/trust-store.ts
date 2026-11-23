import {
  applyOutcome,
  emptyTrustState,
  type FieldGroup,
  type TrustStore,
  trustSnapshot,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

// The IndexedDB trust store, plus reset(), which drops one field group's trust under one version
// key so it reads n = 0 again (D-17). The router's port stays as it is.
export type IdbTrustStore = TrustStore & {
  reset(group: FieldGroup, versionKey: string): Promise<void>;
};

// The trust window is a number, or a getter read at each use so trust follows the policy as it is
// now: Remote Config's values may land after the store was built (code review WR-06).
export function createIdbTrustStore(
  db: IDBPDatabase<RatchetDB>,
  options: { window: number | (() => number) },
): IdbTrustStore {
  const { window } = options;
  const windowNow = typeof window === 'function' ? window : () => window;
  return {
    // The router awaits this read in triage before any route label (WR-03's limit), so it observes
    // its transaction as the writes do: a failed read rejects once, with no stray abort rejection.
    async snapshot(group, versionKey) {
      const tx = db.transaction('trust', 'readonly');
      void tx.done.catch(() => {});
      const record = await tx.store.get([group, versionKey]);
      return trustSnapshot(record?.state ?? emptyTrustState(), windowNow());
    },
    async apply(group, versionKey, outcome) {
      const tx = db.transaction('trust', 'readwrite');
      void tx.done.catch(() => {});
      try {
        const record = await tx.store.get([group, versionKey]);
        const state = applyOutcome(record?.state ?? emptyTrustState(), { ...outcome });
        await tx.store.put({ fieldGroup: group, versionKey, state });
        await tx.done;
        return trustSnapshot(state, windowNow());
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* Already aborted or complete. */
        }
        throw error;
      }
    },
    async reset(group, versionKey) {
      const tx = db.transaction('trust', 'readwrite');
      void tx.done.catch(() => {});
      await tx.store.delete([group, versionKey]);
      await tx.done;
    },
  };
}
