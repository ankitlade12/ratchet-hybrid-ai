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

export function createIdbTrustStore(
  db: IDBPDatabase<RatchetDB>,
  options: { window: number },
): IdbTrustStore {
  return {
    // The router awaits this read in triage before any route label (WR-03's limit), so it observes
    // its transaction as the writes do: a failed read rejects once, with no stray abort rejection.
    async snapshot(group, versionKey) {
      const tx = db.transaction('trust', 'readonly');
      void tx.done.catch(() => {});
      const record = await tx.store.get([group, versionKey]);
      return trustSnapshot(record?.state ?? emptyTrustState(), options.window);
    },
    async apply(group, versionKey, outcome) {
      const tx = db.transaction('trust', 'readwrite');
      void tx.done.catch(() => {});
      try {
        const record = await tx.store.get([group, versionKey]);
        const state = applyOutcome(record?.state ?? emptyTrustState(), { ...outcome });
        await tx.store.put({ fieldGroup: group, versionKey, state });
        await tx.done;
        return trustSnapshot(state, options.window);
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
