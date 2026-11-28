// The seeded state (D-26; UI-SPEC §13.5, §22 item 11): what every place that shows trust reads to
// say "seeded". It holds the sample inbox's record (when it was loaded, on which computer its trust
// was earned, which examples are its own) and, per trust group, how many of the scored outcomes are
// the sample inbox's ({s}) out of how many are scored ({n}), read in one readonly transaction over
// meta and trust. Null when no sample inbox was loaded, or it was cleared or replaced since.
//
// A group counts no seeded outcome under a version key other than the one the sample inbox was
// loaded under: a version change is a reset (D-26), and its outcomes stay with the old key. Nothing
// here writes.
import { seededCount } from '@ratchet/router/bank-file';
import type { IDBPDatabase } from 'idb';
import { SEED_META_KEY, type SeedRecord } from '../adapters/examples-store.ts';
import type { RatchetDB } from '../adapters/idb-schema.ts';

export type SeededGroup = { seeded: number; n: number };

export type SeededTrust = {
  loadedAt: number;
  // The computer the sample inbox's trust was earned on ("Apple M4 Mac"), for the explainer.
  device: string;
  // The ticket IDs of the sample inbox's examples, for the example bank's "Sample inbox" tags.
  exampleIds: ReadonlySet<string>;
  triage: SeededGroup;
  urgency: SeededGroup;
};

type SeededGroupName = 'triage' | 'urgency';

export async function readSeededTrust(
  db: IDBPDatabase<RatchetDB>,
  versionKeys: Readonly<Record<SeededGroupName, string>>,
  window: number,
): Promise<SeededTrust | null> {
  const tx = db.transaction(['meta', 'trust'], 'readonly');
  void tx.done.catch(() => {});
  const row = await tx.objectStore('meta').get(SEED_META_KEY);
  if (row === undefined) return null;
  const seed = row.value as SeedRecord;
  const outcomes = new Set(seed.outcomeTicketIds);
  const count = async (group: SeededGroupName): Promise<SeededGroup> => {
    const record = await tx.objectStore('trust').get([group, versionKeys[group]]);
    if (record === undefined) return { seeded: 0, n: 0 };
    const { state } = record;
    const loadedHere = seed.versionKeys[group] === versionKeys[group];
    return {
      seeded: loadedHere ? seededCount(state, window, outcomes) : 0,
      n: Math.min(state.ring.length, Math.max(0, window)),
    };
  };
  const triage = await count('triage');
  const urgency = await count('urgency');
  return {
    loadedAt: seed.loadedAt,
    device: seed.provenance.device,
    exampleIds: new Set(seed.exampleIds),
    triage,
    urgency,
  };
}
