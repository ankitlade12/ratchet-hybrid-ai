import {
  applyOutcome,
  type BankEntry,
  bankEntryFor,
  emptyTrustState,
  type TrustState,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import {
  applyImport,
  type BankFileRuntime,
  exportBankFile,
  importPreview,
  readImportFile,
} from '../app/bank-file-actions.ts';
import { bundledPolicy } from '../platform/policy-source.ts';
import { bundledVersionKeys } from '../platform/version-keys.ts';
import { createBankIndex } from './bank-index.ts';
import {
  BANK_EXCLUDED_PREFIX,
  BANK_REVISION_KEY,
  BANK_USE_PREFIX,
  type BankReplace,
  createIdbExampleStore,
  SEED_META_KEY,
  type SeedRecord,
} from './examples-store.ts';
import { openRatchetDb, type RatchetDB } from './idb-schema.ts';
import { createIdbTrustStore } from './trust-store.ts';

// The bank file's store half (BANK-04, D-22, D-23): replacing the whole bank is one transaction like
// Clear's, a failure leaves everything as it was, every other context rebuilds its index when the
// revision moves, and an export and an import write no ticket row and nothing for the team.
const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database(name = `bank-file-${crypto.randomUUID()}`) {
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

const KEYS = bundledVersionKeys({
  teacherModelId: 'gemini-3.8-flash',
  chromeMajor: '157',
  browserBrand: 'Google Chrome',
}).versionKeys;
const OTHER_KEYS = bundledVersionKeys({
  teacherModelId: 'gemini-3.8-flash',
  chromeMajor: '158',
  browserBrand: 'Google Chrome',
}).versionKeys;
const NOTICE = {
  key: 'notice:1-imported',
  value: { id: 'notice:1-imported', at: 1, cause: 'bank-imported' },
};

function entry(
  ticketId: string,
  text = `Kettle ${ticketId} arrived cracked and leaks.`,
): BankEntry {
  return bankEntryFor({
    ticketId,
    cleaned: text,
    label: {
      category: 'damaged_item',
      urgency: 'medium',
      sentiment: 'negative',
      order_id: '',
      product: 'kettle',
      customer_name: '',
      amount: '',
    },
    source: 'agent',
    version: KEYS.triage,
    flagged: false,
    at: 10,
  });
}

function trustAfter(count: number, agree = true): TrustState {
  let state = emptyTrustState();
  for (let i = 0; i < count; i += 1) {
    state = applyOutcome(state, {
      ticketId: `T${i}`,
      category: 'damaged_item',
      agree,
      at: 100 + i,
    });
  }
  return state;
}

async function dump(db: IDBPDatabase<RatchetDB>) {
  return {
    examples: await db.getAll('examples'),
    meta: await db.getAll('meta'),
    trust: await db.getAll('trust'),
  };
}

// A device with a bank of three, a usage record, an agent exclusion, trust under the current key and
// under another one, and a sample inbox record: everything a replace has to clear or keep.
async function filledDevice() {
  const db = await database();
  const examples = createIdbExampleStore(db);
  for (const id of ['A', 'B', 'C']) await examples.upsert(entry(id));
  await examples.recordUse(['A', 'B'], true, 'consumer-1');
  await examples.exclude('C');
  await db.put('trust', {
    fieldGroup: 'triage',
    versionKey: KEYS.triage,
    state: trustAfter(5),
  });
  await db.put('trust', {
    fieldGroup: 'triage',
    versionKey: OTHER_KEYS.triage,
    state: trustAfter(7),
  });
  const seed: SeedRecord = {
    loadedAt: 5,
    versionKeys: { triage: KEYS.triage, urgency: KEYS.urgency },
    exampleIds: ['A'],
    outcomeTicketIds: ['T1'],
    provenance: {
      device: 'Apple M4 Mac',
      chrome: 'Google Chrome 157.0.8103.79',
      nano: '2025.8.8.1141',
      nanoBase: 'v3Nano 2025.06.30.1229',
      recorded: { start: '2026-11-21T22:30:00.000Z', end: '2026-11-22T02:08:12.796Z' },
      recordedVersionKeys: { triage: KEYS.triage, urgency: KEYS.urgency },
    },
  };
  await db.put('meta', { key: SEED_META_KEY, value: seed });
  return { db, examples, seed };
}

function replacement(overrides: Partial<BankReplace> = {}): BankReplace {
  return {
    examples: [entry('X'), entry('Y')],
    trust: [{ group: 'triage', versionKey: KEYS.triage, state: trustAfter(9) }],
    seed: null,
    versionKeys: KEYS,
    notice: null,
    ...overrides,
  };
}

describe('replacing the whole bank in one transaction (D-22)', () => {
  test('swaps the examples, clears their usage records and the current keys’ trust, and keeps other keys’ trust', async () => {
    const { db, examples } = await filledDevice();
    expect(await examples.replaceAll(replacement())).toBe(3);
    expect((await db.getAll('examples')).map((e) => e.ticketId).sort()).toEqual(['X', 'Y']);
    const meta = await db.getAll('meta');
    expect(meta.filter((row) => row.key.startsWith(BANK_USE_PREFIX))).toEqual([]);
    expect(meta.filter((row) => row.key.startsWith(BANK_EXCLUDED_PREFIX))).toEqual([]);
    const trust = await db.getAll('trust');
    expect(trust.find((row) => row.versionKey === KEYS.triage)?.state.ring).toHaveLength(9);
    expect(trust.find((row) => row.versionKey === OTHER_KEYS.triage)?.state.ring).toHaveLength(7);
  });

  test('leaves the current keys’ trust empty when the file has none that applies', async () => {
    const { db, examples } = await filledDevice();
    await examples.replaceAll(replacement({ trust: [], notice: NOTICE }));
    const trust = await db.getAll('trust');
    expect(trust.map((row) => row.versionKey)).toEqual([OTHER_KEYS.triage]);
    expect((await db.get('meta', NOTICE.key))?.value).toEqual(NOTICE.value);
  });

  test('bumps bankRevision once, and writes the sample inbox record it is given', async () => {
    const { db, examples, seed } = await filledDevice();
    const before = (await db.get('meta', BANK_REVISION_KEY))?.value as number;
    await examples.replaceAll(replacement({ seed: { ...seed, loadedAt: 99 } }));
    expect((await db.get('meta', BANK_REVISION_KEY))?.value).toBe(before + 1);
    const record = (await db.get('meta', SEED_META_KEY))?.value as SeedRecord | undefined;
    expect(record?.loadedAt).toBe(99);
  });

  test('deletes the sample inbox record when the file is not the sample inbox', async () => {
    const { db, examples } = await filledDevice();
    await examples.replaceAll(replacement({ seed: null }));
    expect(await db.get('meta', SEED_META_KEY)).toBeUndefined();
  });

  test('writes a "by you" record for each example named, and for no other', async () => {
    const { db, examples } = await filledDevice();
    await examples.replaceAll(replacement({ excludedByYou: new Set(['Y']) }));
    const marked = (await db.getAll('meta')).filter((row) =>
      row.key.startsWith(BANK_EXCLUDED_PREFIX),
    );
    expect(marked.map((row) => row.key)).toEqual([`${BANK_EXCLUDED_PREFIX}Y`]);
  });

  test('clearing the bank deletes the sample inbox record too', async () => {
    const { db, examples } = await filledDevice();
    await examples.clear({ versionKeys: KEYS, notice: NOTICE });
    expect(await db.get('meta', SEED_META_KEY)).toBeUndefined();
  });

  test('a failure part way through leaves the previous examples, usage, trust, sample inbox record and revision', async () => {
    const { db, examples } = await filledDevice();
    const before = await dump(db);
    // Two entries for one ticket: the second put breaks the ticket index after the first was written.
    const clash = [entry('X'), { ...entry('Z'), ticketId: 'X' }];
    await expect(
      examples.replaceAll(replacement({ examples: clash, notice: NOTICE })),
    ).rejects.toBeTruthy();
    expect(await dump(db)).toEqual(before);
  });
});

describe('every other open context rebuilds its index when the revision moves (D-22)', () => {
  test('a second context’s index catches up with the replaced bank, and only once', async () => {
    const { db, examples } = await filledDevice();
    const here = createBankIndex(examples);
    const there = createBankIndex(createIdbExampleStore(db));
    await here.load();
    await there.load();
    expect(there.size()).toBe(2);
    await examples.replaceAll(
      replacement({
        examples: [
          entry('P', 'Lamp P arrived cracked'),
          entry('Q', 'Lamp Q arrived cracked'),
          entry('R', 'Lamp R arrived cracked'),
        ],
      }),
    );
    expect(there.size()).toBe(2);
    expect(await there.syncRevision()).toBe(true);
    expect(there.size()).toBe(3);
    expect(there.retriever.topK('my lamp arrived cracked', 'none').length).toBeGreaterThan(0);
    expect(await there.syncRevision()).toBe(false);
  });
});

describe('export and import write nothing but the bank (D-23, D-28, A4)', () => {
  const NOW = Date.UTC(2026, 10, 25, 18, 0, 0);

  function runtimeFor(db: IDBPDatabase<RatchetDB>, posted: unknown[]): BankFileRuntime {
    const examples = createIdbExampleStore(db);
    return {
      db,
      versionKeys: KEYS,
      bankIndex: createBankIndex(examples),
      channel: { post: (message) => void posted.push(message) },
      clock: { now: () => NOW, sleep: async () => {} },
      policy: bundledPolicy(),
      stores: { examples, trust: createIdbTrustStore(db, { window: () => 200 }) },
    };
  }

  test('leave outbox, tickets and jobs empty, and say so with one hint', async () => {
    const { db } = await filledDevice();
    const posted: unknown[] = [];
    const runtime = runtimeFor(db, posted);
    const exported = await exportBankFile(runtime, { includeTrust: true });
    const valid = await readImportFile(exported.blob);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const outcome = await applyImport(runtime, await importPreview(runtime, valid));
    expect(outcome).toMatchObject({ kind: 'imported', count: 3, trust: 'applied', triageN: 5 });
    for (const store of ['outbox', 'tickets', 'jobs'] as const) {
      expect(await db.count(store), store).toBe(0);
    }
    expect(posted).toEqual([{ type: 'bank-cleared' }]);
  });

  test('an exported file imported on the same device reproduces its examples and trust exactly', async () => {
    const { db } = await filledDevice();
    const before = await dump(db);
    const runtime = runtimeFor(db, []);
    const exported = await exportBankFile(runtime, { includeTrust: true });
    const valid = await readImportFile(exported.blob);
    if (!valid.ok) throw new Error('the export did not read back');
    await applyImport(runtime, await importPreview(runtime, valid));
    const after = await dump(db);
    expect(after.examples).toEqual(before.examples);
    expect(after.trust).toEqual(before.trust);
  });

  test('trust measured under another version key is not applied, and the examples still load', async () => {
    const { db } = await filledDevice();
    const runtime = runtimeFor(db, []);
    const exported = await exportBankFile(runtime, { includeTrust: true });
    // The same file as another Chrome major wrote it.
    const text = (await exported.blob.text()).replaceAll(KEYS.triage, OTHER_KEYS.triage);
    const valid = await readImportFile(new Blob([text]));
    if (!valid.ok) throw new Error('the file did not read');
    const outcome = await applyImport(runtime, await importPreview(runtime, valid));
    expect(outcome).toMatchObject({ kind: 'imported', trust: 'restarted' });
    const trust = await db.getAll('trust');
    expect(trust.filter((row) => row.versionKey === KEYS.triage)).toEqual([]);
    expect(trust.find((row) => row.versionKey === OTHER_KEYS.triage)?.state.ring).toHaveLength(7);
    expect(await db.count('examples')).toBe(3);
    const notices = (await db.getAll('meta')).filter((row) => row.key.startsWith('notice:'));
    expect(notices.map((row) => (row.value as { cause: string }).cause)).toEqual(['bank-imported']);
  });
});
