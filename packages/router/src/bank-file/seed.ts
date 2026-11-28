// Ratchet's sample inbox and its label (D-24, D-26; LAB-06). seededInWindow and seededCount say
// whether, and how much of, a trust group's scored window is the sample inbox's: the outcomes whose
// ticket IDs the seed record keeps (dataset IDs, R001 to R300, which a real ticket's UUID never
// matches). They read the live window, so the label fades once {window} newer outcomes push the
// seeded ones out, and a Clear or a version-key change (a fresh ring) ends it at once.
//
// buildSeedFile turns a replay's final state into the sample inbox's bank file: every usage count
// starts at zero, so Settings only ever shows this device's own uses (UI-SPEC §22 item 14), every
// exclusion is kept, examples run newest first and triage comes before urgency, so the same state
// always gives the same bytes. Drafts are never seeded. Pure: no clock and no store.
import type { TrustState } from '../core/trust.ts';
import type { BankEntry, FieldGroup, Outcome } from '../ports.ts';
import {
  BANK_FILE_FORMAT,
  BANK_FILE_VERSION,
  BANK_FILE_WARNING,
  type BankFile,
  type BankFileGroup,
  type BankFileTrust,
  newestFirst,
  type SeedProvenance,
} from './format.ts';

// A replay's final state as the lab hands it over (05-01's LabState): the example bank and each field
// group's trust under its version key.
export type SeedState = {
  examples: readonly BankEntry[];
  trust: readonly { group: FieldGroup; versionKey: string; state: TrustState }[];
};

// The outcomes trust is scored on: the ring's last `window`, none for a window of 0 or less.
function scored(state: TrustState, window: number): Outcome[] {
  if (window <= 0) return [];
  return state.ring.slice(Math.max(0, state.ring.length - window));
}

// {s}: how many of the scored outcomes are the sample inbox's.
export function seededCount(
  state: TrustState,
  window: number,
  seeded: ReadonlySet<string>,
): number {
  return scored(state, window).filter((outcome) => seeded.has(outcome.ticketId)).length;
}

// Whether the group reads seeded: any of the sample inbox's outcomes is still scored.
export function seededInWindow(
  state: TrustState,
  window: number,
  seeded: ReadonlySet<string>,
): boolean {
  return scored(state, window).some((outcome) => seeded.has(outcome.ticketId));
}

const SEED_GROUPS: readonly BankFileGroup[] = ['triage', 'urgency'];

// The sample inbox's file for a replay's final state, stamped with the recording's own time (the
// stamps' end), never the clock.
export function buildSeedFile(
  state: SeedState,
  provenance: SeedProvenance,
  exportedAt: string,
): BankFile {
  const examples = newestFirst(state.examples).map((example) => ({
    ...example,
    uses: 0,
    agreeCount: 0,
    disagreeCount: 0,
  }));
  const trust: BankFileTrust[] = SEED_GROUPS.flatMap((group) => {
    const record = state.trust.find((item) => item.group === group);
    return record === undefined
      ? []
      : [{ group, versionKey: record.versionKey, state: record.state }];
  });
  return {
    format: BANK_FILE_FORMAT,
    version: BANK_FILE_VERSION,
    exportedAt,
    containsCustomerData: true,
    warning: BANK_FILE_WARNING,
    source: 'seed',
    provenance,
    examples,
    ...(trust.length === 0 ? {} : { trust }),
  };
}
