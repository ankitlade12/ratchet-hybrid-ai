import { createMemoryExampleStore, type ExampleStore } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from './idb-schema.ts';

export function createIdbExampleStore(_db: IDBPDatabase<RatchetDB>): ExampleStore {
  return createMemoryExampleStore();
}
