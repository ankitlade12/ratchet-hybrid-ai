import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import {
  PREF_HIDE_CONSENT,
  PREF_HIDE_SITE_ACCESS,
  PREF_LOCAL_ONLY,
  readPref,
  writePref,
} from './prefs.ts';

// This device's preferences in IndexedDB meta (D-23, T-03-46): on only for the stored boolean
// true, so nothing else a store could hold ever turns Local only on.
const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();

afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

async function database() {
  const name = `prefs-${crypto.randomUUID()}`;
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}

describe('pref:localOnly (WORK-07, D-23)', () => {
  test('only the stored boolean true reads as on', async () => {
    const db = await database();
    await db.put('meta', { key: PREF_LOCAL_ONLY, value: true });
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(true);
  });

  test('an absent key reads as off', async () => {
    const db = await database();
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(false);
  });

  test.each([
    ['the string "true"', 'true'],
    ['the number 1', 1],
    ['null', null],
    ['an object', { on: true }],
    ['false', false],
  ])('a stored value of %s reads as off (edge WORK-07 encoding)', async (_name, value) => {
    const db = await database();
    await db.put('meta', { key: PREF_LOCAL_ONLY, value });
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(false);
  });

  test('writePref then readPref round-trips on and off', async () => {
    const db = await database();
    await writePref(db, PREF_LOCAL_ONLY, true);
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(true);
    await writePref(db, PREF_LOCAL_ONLY, false);
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(false);
  });

  test('writePref stores the plain boolean under its key', async () => {
    const db = await database();
    await writePref(db, PREF_LOCAL_ONLY, true);
    expect(await db.get('meta', PREF_LOCAL_ONLY)).toEqual({ key: PREF_LOCAL_ONLY, value: true });
  });

  test('another connection to the same device reads what this one wrote', async () => {
    const db = await database();
    await writePref(db, PREF_LOCAL_ONLY, true);
    const other = await openRatchetDb(db.name);
    connections.push(other);
    expect(await readPref(other, PREF_LOCAL_ONLY)).toBe(true);
  });
});

describe('pref:hideConsent (UI-SPEC §12 O4)', () => {
  test('"Keep using the cloud" is kept like any preference: on only for the stored true', async () => {
    const db = await database();
    expect(await readPref(db, PREF_HIDE_CONSENT)).toBe(false);
    await writePref(db, PREF_HIDE_CONSENT, true);
    expect(await readPref(db, PREF_HIDE_CONSENT)).toBe(true);
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(false);
    await db.put('meta', { key: PREF_HIDE_CONSENT, value: 'true' });
    expect(await readPref(db, PREF_HIDE_CONSENT)).toBe(false);
  });
});

// The side panel's site-access notice (05-UI-SPEC §14, D-32): "Dismiss notice" is a preference like
// the others, kept in the panel's own database, and on only for the stored boolean true.
describe('pref:hideSiteAccess (§14)', () => {
  test('its key is the one the panel notice names', () => {
    expect(PREF_HIDE_SITE_ACCESS).toBe('pref:hideSiteAccess');
  });

  test('an absent key reads as not dismissed, and only the stored true reads as dismissed', async () => {
    const db = await database();
    expect(await readPref(db, PREF_HIDE_SITE_ACCESS)).toBe(false);
    await writePref(db, PREF_HIDE_SITE_ACCESS, true);
    expect(await db.get('meta', PREF_HIDE_SITE_ACCESS)).toEqual({
      key: PREF_HIDE_SITE_ACCESS,
      value: true,
    });
    expect(await readPref(db, PREF_HIDE_SITE_ACCESS)).toBe(true);
    for (const value of ['true', 1, null, { hidden: true }, false]) {
      await db.put('meta', { key: PREF_HIDE_SITE_ACCESS, value });
      expect(await readPref(db, PREF_HIDE_SITE_ACCESS)).toBe(false);
    }
  });

  test('stands alone: it changes no other preference, and none changes it', async () => {
    const db = await database();
    await writePref(db, PREF_HIDE_SITE_ACCESS, true);
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(false);
    expect(await readPref(db, PREF_HIDE_CONSENT)).toBe(false);
    await writePref(db, PREF_LOCAL_ONLY, true);
    await writePref(db, PREF_HIDE_SITE_ACCESS, false);
    expect(await readPref(db, PREF_LOCAL_ONLY)).toBe(true);
    expect(await readPref(db, PREF_HIDE_SITE_ACCESS)).toBe(false);
  });
});
