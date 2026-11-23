// This device's preferences, kept in IndexedDB meta as plain booleans (research P2, D-23).
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';

// The Workspace's Local only switch: the default copied into each new ticket when it is created.
export const PREF_LOCAL_ONLY = 'pref:localOnly';

export type PrefKey = typeof PREF_LOCAL_ONLY;

type MetaDb = Pick<IDBPDatabase<RatchetDB>, 'get' | 'put'>;

// On only for the stored boolean true: an absent key, or anything else a store could hold, is off
// (T-03-46).
export async function readPref(db: MetaDb, key: PrefKey): Promise<boolean> {
  return (await db.get('meta', key))?.value === true;
}

export async function writePref(db: MetaDb, key: PrefKey, value: boolean): Promise<void> {
  await db.put('meta', { key, value });
}
