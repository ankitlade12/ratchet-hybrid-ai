import { createMemoryTrustStore, type TrustStore } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

export function createIdbTrustStore(
  _db: IDBPDatabase<RatchetDB>,
  options: { window: number },
): TrustStore {
  return createMemoryTrustStore(options);
}
