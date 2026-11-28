import {
  applyOutcome,
  type BankEntry,
  bankEntryFor,
  emptyTrustState,
  type TrustState,
} from '@ratchet/router';
import { buildSeedFile, serializeBankFile, validateBankFile } from '@ratchet/router/bank-file';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { createBankIndex } from '../adapters/bank-index.ts';
import { createIdbExampleStore } from '../adapters/examples-store.ts';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTrustStore } from '../adapters/trust-store.ts';
import { bundledPolicy } from '../platform/policy-source.ts';
import { bundledVersionKeys } from '../platform/version-keys.ts';
import { applyImport, type BankFileRuntime, importPreview } from './bank-file-actions.ts';
import { readSeededTrust } from './seed-label.ts';
import { bankClearedNotice, trustNotices } from './trust-notices.ts';

// The seeded state (D-26, UI-SPEC §13.5, §22 item 11): what every place that shows trust reads to
// say "seeded", after the sample inbox is imported through the bank file's own path.
const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
  trustNotices.value = [];
});

const browser = (chromeMajor: string) =>
  bundledVersionKeys({
    teacherModelId: 'gemini-3.8-flash',
    chromeMajor,
    browserBrand: 'Google Chrome',
  }).versionKeys;
const KEYS = browser('158');
const RECORDED = browser('157');
const NOW = new Date(2026, 10, 28, 9, 0, 0).getTime();
const WINDOW = 200;

function example(ticketId: string): BankEntry {
  return bankEntryFor({
    ticketId,
    cleaned: `Kettle ${ticketId} arrived cracked and leaks all over.`,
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
    version: RECORDED.triage,
    flagged: false,
    at: 10,
  });
}

// `count` outcomes on dataset tickets R001, R002, …, the first `misses` of them disagreeing.
function outcomes(count: number, misses = 0): TrustState {
  let state = emptyTrustState();
  for (let i = 0; i < count; i += 1) {
    state = applyOutcome(state, {
      ticketId: `R${String(i + 1).padStart(3, '0')}`,
      category: 'damaged_item',
      agree: i >= misses,
      at: i,
    });
  }
  return state;
}

async function device() {
  const name = `seed-label-${crypto.randomUUID()}`;
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  const examples = createIdbExampleStore(db);
  const trust = createIdbTrustStore(db, { window: () => WINDOW });
  const runtime: BankFileRuntime = {
    db,
    versionKeys: KEYS,
    bankIndex: createBankIndex(examples),
    channel: { post: () => {} },
    clock: { now: () => NOW, sleep: async () => {} },
    policy: bundledPolicy(),
    stores: { examples, trust },
  };
  await runtime.bankIndex.load();
  return { db, runtime, examples, trust };
}

// Ratchet's sample inbox, recorded on Chrome 157, imported here on Chrome 158 (re-keyed).
async function loadSample(runtime: BankFileRuntime): Promise<void> {
  const seed = buildSeedFile(
    {
      examples: ['R001', 'R002', 'R003'].map(example),
      trust: [
        { group: 'triage', versionKey: RECORDED.triage, state: outcomes(167, 7) },
        { group: 'urgency', versionKey: RECORDED.urgency, state: outcomes(131) },
      ],
    },
    {
      device: 'Apple M4 Mac',
      chrome: 'Google Chrome 157.0.8103.79',
      nano: '2025.8.8.1141',
      nanoBase: 'v3Nano 2025.06.30.1229',
      recorded: { start: '2026-11-21T22:30:00.000Z', end: '2026-11-22T02:08:12.796Z' },
      recordedVersionKeys: { triage: RECORDED.triage, urgency: RECORDED.urgency },
    },
    '2026-11-22T02:08:12.796Z',
  );
  const valid = validateBankFile(serializeBankFile(seed));
  if (!valid.ok) throw new Error('the sample inbox did not validate');
  const outcome = await applyImport(runtime, await importPreview(runtime, valid));
  if (outcome.kind !== 'imported') throw new Error('the sample inbox did not import');
}

describe('reading the seeded state (D-26)', () => {
  test('is null when no sample inbox was loaded', async () => {
    const { db } = await device();
    expect(await readSeededTrust(db, KEYS, WINDOW)).toBeNull();
  });

  test('after the sample inbox is imported, every scored outcome is seeded', async () => {
    const { db, runtime } = await device();
    await loadSample(runtime);
    const seeded = await readSeededTrust(db, KEYS, WINDOW);
    expect(seeded).toMatchObject({
      loadedAt: NOW,
      device: 'Apple M4 Mac',
      triage: { seeded: 167, n: 167 },
      urgency: { seeded: 131, n: 131 },
    });
    expect([...(seeded?.exampleIds ?? [])].sort()).toEqual(['R001', 'R002', 'R003']);
  });

  test('the count falls as this device’s reviewed tickets push seeded outcomes out of the window', async () => {
    const { db, runtime, trust } = await device();
    await loadSample(runtime);
    const review = async (from: number, count: number) => {
      for (let i = from; i < from + count; i += 1) {
        await trust.apply('triage', KEYS.triage, {
          ticketId: `ticket-${i}`,
          category: 'damaged_item',
          agree: true,
          at: 1000 + i,
        });
      }
    };
    await review(0, 50);
    // The last 200 outcomes: 150 of the sample inbox's and this device's 50.
    expect((await readSeededTrust(db, KEYS, WINDOW))?.triage).toEqual({ seeded: 150, n: 200 });
    // A window of 100 scores only the 100 newest: 50 seeded.
    expect((await readSeededTrust(db, KEYS, 100))?.triage).toEqual({ seeded: 50, n: 100 });
    await review(50, 150);
    // 200 newer outcomes: none of the sample inbox's remain, so the label clears.
    expect((await readSeededTrust(db, KEYS, WINDOW))?.triage).toEqual({ seeded: 0, n: 200 });
    expect((await readSeededTrust(db, KEYS, WINDOW))?.urgency).toEqual({ seeded: 131, n: 131 });
  });

  test('is null after "Clear the example bank"', async () => {
    const { db, runtime, examples } = await device();
    await loadSample(runtime);
    await examples.clear({ versionKeys: KEYS, notice: bankClearedNotice(NOW) });
    expect(await readSeededTrust(db, KEYS, WINDOW)).toBeNull();
  });

  test('reads 0 seeded under a new version key, as after a Chrome update', async () => {
    const { db, runtime, trust } = await device();
    await loadSample(runtime);
    const updated = browser('159');
    await trust.apply('triage', updated.triage, {
      ticketId: 'R001',
      category: 'damaged_item',
      agree: true,
      at: 5000,
    });
    const seeded = await readSeededTrust(db, updated, WINDOW);
    expect(seeded?.triage).toEqual({ seeded: 0, n: 1 });
    expect(seeded?.urgency).toEqual({ seeded: 0, n: 0 });
  });
});
