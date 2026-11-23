// The re-proving notices (TRUST-03, D-17, UI-SPEC W18): every reset of trust is kept in meta under
// notice:<id> until the agent dismisses it, so the notice stack can say in plain words why trust
// restarted at n=0. Two things reset trust: clearing the example bank, and a change of version key
// (Chrome's major version, the browser, the cloud model or Ratchet's instructions), found at boot
// by comparing versionKeys:lastSeen with this build's keys. The notice records hold what changed
// and when, never ticket text; workspace/notices.ts turns them into sentences.
import { signal } from '@preact/signals';
import type { FieldGroup, ResetNotice, ResetPart } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';

export const NOTICE_PREFIX = 'notice:';
// meta: each field group's version-key parts the last time this device booted (research P2).
export const LAST_SEEN_KEY = 'versionKeys:lastSeen';

export type TrustNotice = {
  // Its meta key, notice:<id>.
  id: string;
  at: number;
  cause: 'bank-cleared' | 'version';
  groups: FieldGroup[];
  changed: ResetPart[];
  values: ResetNotice['values'];
};

// This page's notices, newest first; loaded at boot and after every change here or a hint.
export const trustNotices = signal<readonly TrustNotice[]>([]);

const GROUPS = ['triage', 'urgency', 'draft'] as const satisfies readonly FieldGroup[];

// The notice clearing the bank writes in its own transaction (D-18).
export function bankClearedNotice(
  at: number,
  id = `${NOTICE_PREFIX}${at}-${crypto.randomUUID()}`,
): { key: string; value: TrustNotice } {
  return {
    key: id,
    value: { id, at, cause: 'bank-cleared', groups: [...GROUPS], changed: [], values: {} },
  };
}

// Clears the example bank and records why trust restarted, in the one transaction the store runs,
// then shows the notice on this page. Resolves with how many examples there were.
export async function recordBankCleared(
  _db: IDBPDatabase<RatchetDB>,
  _versionKeys: Record<FieldGroup, string>,
  _at: number,
): Promise<number> {
  // Contract stub (03-11 Task 1 RED).
  return 0;
}

// Reads every notice into trustNotices.
export async function loadTrustNotices(_db: IDBPDatabase<RatchetDB>): Promise<void> {
  // Contract stub (03-11 Task 1 RED).
}

// "Dismiss notice": the record goes, so the notice never comes back (D-17).
export async function dismissTrustNotice(_db: IDBPDatabase<RatchetDB>, _id: string): Promise<void> {
  // Contract stub (03-11 Task 1 RED).
}
