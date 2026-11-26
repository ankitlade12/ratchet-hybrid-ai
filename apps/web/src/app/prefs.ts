// This device's preferences, kept in IndexedDB meta as plain booleans (research P2, D-23).
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';

// The Workspace's Local only switch: the default copied into each new ticket when it is created.
export const PREF_LOCAL_ONLY = 'pref:localOnly';
// "Keep using the cloud": the Workspace stops offering the download on this device (UI-SPEC §12).
export const PREF_HIDE_CONSENT = 'pref:hideConsent';
// "Dismiss notice" on the side panel's site-access notice (UI-SPEC §14, D-32). It lives in this
// panel's own storage, which is partitioned from the tabs' while site access is withheld, so a
// dismissal here never reaches Ratchet in a tab.
export const PREF_HIDE_SITE_ACCESS = 'pref:hideSiteAccess';
// Not a choice but a fact kept the same way: a probe on this device once read the model available,
// so a later downloadable reads as removed (O9).
export const WAS_AVAILABLE = 'ondevice:wasAvailable';

export type PrefKey =
  | typeof PREF_LOCAL_ONLY
  | typeof PREF_HIDE_CONSENT
  | typeof PREF_HIDE_SITE_ACCESS
  | typeof WAS_AVAILABLE;

type MetaDb = Pick<IDBPDatabase<RatchetDB>, 'get' | 'put'>;

// On only for the stored boolean true: an absent key, or anything else a store could hold, is off
// (T-03-46).
export async function readPref(db: MetaDb, key: PrefKey): Promise<boolean> {
  return (await db.get('meta', key))?.value === true;
}

export async function writePref(db: MetaDb, key: PrefKey, value: boolean): Promise<void> {
  await db.put('meta', { key, value });
}
