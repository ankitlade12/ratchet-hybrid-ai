import { type FieldGroup, type VersionKeyParts, versionKey } from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import {
  bankClearedNotice,
  bankImportedNotice,
  dismissTrustNotice,
  LAST_SEEN_KEY,
  loadTrustNotices,
  NOTICE_PREFIX,
  parseNotice,
  recordVersionChange,
  trustNotices,
} from './trust-notices.ts';

// The boot diff (TRUST-03, D-17): each field group's version-key parts kept at the last boot,
// compared with this build's keys. A change records one notice naming what changed; the first run
// only keeps the parts. Notices stay until dismissed, and a dismissal is for good.
const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
  trustNotices.value = [];
});

async function database(name = `notices-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}

const GROUPS: readonly FieldGroup[] = ['triage', 'urgency', 'draft'];
const PARTS: VersionKeyParts = {
  teacherModelId: 'gemini-3.8-flash',
  groupHash: 'hash',
  chromeMajor: '157',
  browserBrand: 'Google Chrome',
};

function keys(change: Partial<VersionKeyParts> = {}): Record<FieldGroup, string> {
  const result: Partial<Record<FieldGroup, string>> = {};
  for (const group of GROUPS) {
    result[group] = versionKey(group, { ...PARTS, groupHash: `${group}-1`, ...change });
  }
  return result as Record<FieldGroup, string>;
}

async function notices(db: IDBPDatabase<RatchetDB>) {
  return (await db.getAll('meta')).filter((row) => row.key.startsWith(NOTICE_PREFIX));
}

describe('the boot diff (D-17)', () => {
  test('the first run keeps the parts and records no notice', async () => {
    const db = await database();
    expect(await recordVersionChange(db, keys(), 1)).toBeNull();
    expect(await notices(db)).toEqual([]);
    expect((await db.get('meta', LAST_SEEN_KEY))?.value).toEqual({
      triage: { ...PARTS, groupHash: 'triage-1' },
      urgency: { ...PARTS, groupHash: 'urgency-1' },
      draft: { ...PARTS, groupHash: 'draft-1' },
    });
  });

  test('the same keys again record nothing', async () => {
    const db = await database();
    await recordVersionChange(db, keys(), 1);
    expect(await recordVersionChange(db, keys(), 2)).toBeNull();
    expect(await notices(db)).toEqual([]);
  });

  test('a new Chrome major records one notice naming it, keeps the new parts, and shows it here', async () => {
    const db = await database();
    await recordVersionChange(db, keys(), 1);
    const notice = await recordVersionChange(db, keys({ chromeMajor: '158' }), 2);
    expect(notice).toMatchObject({
      at: 2,
      cause: 'version',
      groups: ['triage', 'urgency', 'draft'],
      changed: ['chromeMajor'],
      values: { chromeMajor: '158' },
    });
    expect(notice?.id.startsWith(NOTICE_PREFIX)).toBe(true);
    expect((await notices(db)).map((row) => row.value)).toEqual([notice]);
    expect(trustNotices.value).toEqual([notice]);
    // The next boot with the same keys has nothing more to say.
    expect(await recordVersionChange(db, keys({ chromeMajor: '158' }), 3)).toBeNull();
    expect(await notices(db)).toHaveLength(1);
  });

  test('two pages booting at once record one notice', async () => {
    const first = await database();
    const second = await database(first.name);
    await recordVersionChange(first, keys(), 1);
    const both = await Promise.all([
      recordVersionChange(first, keys({ chromeMajor: '158' }), 2),
      recordVersionChange(second, keys({ chromeMajor: '158' }), 2),
    ]);
    expect(both.filter((notice) => notice !== null)).toHaveLength(1);
    expect(await notices(first)).toHaveLength(1);
  });

  test('parts kept in a shape this build can’t read count as the first run', async () => {
    const db = await database();
    await db.put('meta', { key: LAST_SEEN_KEY, value: { triage: 'garbled' } });
    expect(await recordVersionChange(db, keys(), 1)).toBeNull();
    expect((await db.get('meta', LAST_SEEN_KEY))?.value).toMatchObject({
      triage: { chromeMajor: '157' },
    });
  });
});

describe('a notice until dismissed (W18)', () => {
  test('notices load newest first, and a dismissed one is gone for good', async () => {
    const db = await database();
    await recordVersionChange(db, keys(), 1);
    const older = await recordVersionChange(db, keys({ chromeMajor: '158' }), 2);
    const newer = await recordVersionChange(
      db,
      keys({ teacherModelId: 'gemini-3.5-flash-lite' }),
      3,
    );
    trustNotices.value = [];
    await loadTrustNotices(db);
    expect(trustNotices.value).toEqual([newer, older]);
    if (newer === null) throw new Error('no notice');
    await dismissTrustNotice(db, newer.id);
    expect(trustNotices.value).toEqual([older]);
    await loadTrustNotices(db);
    expect(trustNotices.value).toEqual([older]);
  });

  test('a stored notice in a shape this build can’t read is left out', async () => {
    const db = await database();
    await db.put('meta', { key: 'notice:bad', value: { id: 'notice:bad', cause: 'unknown' } });
    await db.put('meta', {
      key: 'notice:moved',
      value: {
        id: 'notice:other',
        at: 1,
        cause: 'bank-cleared',
        groups: ['triage'],
        changed: [],
        values: {},
      },
    });
    await loadTrustNotices(db);
    expect(trustNotices.value).toEqual([]);
  });
});

// 05-UI-SPEC §12.3: an import whose trust restarts leaves a notice of its own, with the groups a clear
// restarts, so the stack and the practice meter can say "You imported an example bank".
describe('the notice an import records (§12.3, D-22)', () => {
  test('names all three groups, no changed part and no value, under its own cause', () => {
    expect(bankImportedNotice(7, 'notice:7-x')).toEqual({
      key: 'notice:7-x',
      value: {
        id: 'notice:7-x',
        at: 7,
        cause: 'bank-imported',
        groups: ['triage', 'urgency', 'draft'],
        changed: [],
        values: {},
      },
    });
  });

  test('is a clear’s notice but for its cause', () => {
    const cleared = bankClearedNotice(7, 'notice:7-x');
    const imported = bankImportedNotice(7, 'notice:7-x');
    expect(imported.value).toEqual({ ...cleared.value, cause: 'bank-imported' });
    expect(cleared.value.cause).toBe('bank-cleared');
  });

  test('takes a meta key of its own each time', () => {
    const [first, second] = [bankImportedNotice(7), bankImportedNotice(7)];
    expect(first.key.startsWith(NOTICE_PREFIX)).toBe(true);
    expect(first.key).toBe(first.value.id);
    expect(first.key).not.toBe(second.key);
  });

  test('is read back from meta like any other notice, and is dismissed for good', async () => {
    const db = await database();
    const { key, value } = bankImportedNotice(7);
    await db.put('meta', { key, value });
    await loadTrustNotices(db);
    expect(trustNotices.value).toEqual([value]);
    await dismissTrustNotice(db, key);
    expect(trustNotices.value).toEqual([]);
    await loadTrustNotices(db);
    expect(trustNotices.value).toEqual([]);
  });

  test('parseNotice keeps its cause and still refuses one this build does not know', () => {
    const { value } = bankImportedNotice(7, 'notice:7-x');
    expect(parseNotice(value)).toEqual(value);
    expect(parseNotice({ ...value, cause: 'bank-merged' })).toBeNull();
  });
});
