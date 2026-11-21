import { applyOutcome, emptyTrustState, type TrustStore, trustSnapshot } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

export function createIdbTrustStore(
  db: IDBPDatabase<RatchetDB>,
  options: { window: number },
): TrustStore {
  return {
    async snapshot(group, versionKey) {
      const record = await db.get('trust', [group, versionKey]);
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
  };
}
