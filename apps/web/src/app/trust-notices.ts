// The re-proving notices (TRUST-03, D-17, UI-SPEC W18): every reset of trust is kept in meta under
// notice:<id> until the agent dismisses it, so the notice stack can say in plain words why trust
// restarted at n=0. Three things reset trust: clearing the example bank, importing an example bank
// whose trust doesn't apply here (05-UI-SPEC §12.3), and a change of version key (Chrome's major
// version, the browser, the cloud model or Ratchet's instructions), found at boot by comparing
// versionKeys:lastSeen with this build's keys. The notice records hold what changed and when,
// never ticket text; workspace/notices.ts turns them into sentences.
import { signal } from '@preact/signals';
import {
  type FieldGroup,
  type ResetNotice,
  type ResetPart,
  resetNotices,
  type VersionKeyParts,
  versionKeyParts,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import { createIdbExampleStore } from '../adapters/examples-store.ts';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import { reportFailure } from '../platform/errors.ts';
import { parseHint } from './runtime.ts';

export const NOTICE_PREFIX = 'notice:';
// meta: each field group's version-key parts the last time this device booted (research P2).
export const LAST_SEEN_KEY = 'versionKeys:lastSeen';

export type TrustNotice = {
  // Its meta key, notice:<id>.
  id: string;
  at: number;
  cause: 'bank-cleared' | 'bank-imported' | 'version';
  groups: FieldGroup[];
  changed: ResetPart[];
  values: ResetNotice['values'];
};

// This page's notices, newest first; loaded at boot and after every change here or a hint.
export const trustNotices = signal<readonly TrustNotice[]>([]);

const GROUPS = ['triage', 'urgency', 'draft'] as const satisfies readonly FieldGroup[];

// What the agent's own bank action records: all three groups restart, and nothing changed in the
// version key, so there are no parts to name.
function bankNotice(
  cause: 'bank-cleared' | 'bank-imported',
  at: number,
  id: string,
): { key: string; value: TrustNotice } {
  return { key: id, value: { id, at, cause, groups: [...GROUPS], changed: [], values: {} } };
}

// The notice clearing the bank writes in its own transaction (D-18).
export function bankClearedNotice(
  at: number,
  id = `${NOTICE_PREFIX}${at}-${crypto.randomUUID()}`,
): { key: string; value: TrustNotice } {
  return bankNotice('bank-cleared', at, id);
}

// The notice an import writes in its own transaction when its trust restarts at n=0: the file held
// none, or held trust measured under another version key (05-UI-SPEC §12.3, D-22).
export function bankImportedNotice(
  at: number,
  id = `${NOTICE_PREFIX}${at}-${crypto.randomUUID()}`,
): { key: string; value: TrustNotice } {
  return bankNotice('bank-imported', at, id);
}

// Clears the example bank and records why trust restarted, in the one transaction the store runs
// (examples, bank-use: records, the current keys' trust, bankRevision and this notice), then shows
// the notice on this page. Resolves with how many examples there were; rejects with nothing
// changed.
export async function recordBankCleared(
  db: IDBPDatabase<RatchetDB>,
  versionKeys: Record<FieldGroup, string>,
  at: number,
): Promise<number> {
  const notice = bankClearedNotice(at);
  const count = await createIdbExampleStore(db).clear({ versionKeys, notice });
  show([notice.value, ...trustNotices.peek()]);
  return count;
}

// The boot diff (D-17, TRUST-03): this build's version keys against the parts kept at the last
// boot, in one meta transaction, so two pages booting at once record one notice. A change records
// a notice naming what changed and stores the new parts; the first run only stores them. Trust
// under a new key needs no deletion: a key that has never been seen starts at n = 0. Resolves
// with the notice it recorded, or null.
export async function recordVersionChange(
  db: IDBPDatabase<RatchetDB>,
  versionKeys: Record<FieldGroup, string>,
  at: number,
): Promise<TrustNotice | null> {
  const current = keyParts(versionKeys);
  const tx = db.transaction('meta', 'readwrite');
  void tx.done.catch(() => {});
  try {
    const previous = lastSeenParts((await tx.store.get(LAST_SEEN_KEY))?.value);
    const [change] = resetNotices(previous, current);
    let notice: TrustNotice | null = null;
    if (change !== undefined) {
      const id = `${NOTICE_PREFIX}${at}-${crypto.randomUUID()}`;
      notice = { id, at, cause: 'version', ...change };
      await tx.store.put({ key: id, value: notice });
    }
    if (previous === null || notice !== null) {
      await tx.store.put({ key: LAST_SEEN_KEY, value: current });
    }
    await tx.done;
    if (notice !== null) show([notice, ...trustNotices.peek()]);
    return notice;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* Already aborted or complete. */
    }
    throw error;
  }
}

// Each group's parts, read back from this build's keys.
function keyParts(versionKeys: Record<FieldGroup, string>): Record<FieldGroup, VersionKeyParts> {
  const parts: Partial<Record<FieldGroup, VersionKeyParts>> = {};
  for (const group of GROUPS) {
    const read = versionKeyParts(versionKeys[group]);
    if (read === null || read.group !== group) {
      throw new TypeError(`recordVersionChange: the ${group} key is not a version key`);
    }
    parts[group] = read.parts;
  }
  return parts as Record<FieldGroup, VersionKeyParts>;
}

// The parts kept at the last boot, or null when there are none, or none this build can read (then
// it is the first run again: nothing to compare, so no notice).
function lastSeenParts(value: unknown): Record<FieldGroup, VersionKeyParts> | null {
  if (typeof value !== 'object' || value === null) return null;
  const parts: Partial<Record<FieldGroup, VersionKeyParts>> = {};
  for (const group of GROUPS) {
    const kept = (value as Record<string, unknown>)[group];
    if (typeof kept !== 'object' || kept === null) return null;
    const fields = kept as Record<string, unknown>;
    const { teacherModelId, groupHash, chromeMajor, browserBrand } = fields;
    if (
      typeof teacherModelId !== 'string' ||
      typeof groupHash !== 'string' ||
      typeof chromeMajor !== 'string' ||
      typeof browserBrand !== 'string'
    ) {
      return null;
    }
    parts[group] = { teacherModelId, groupHash, chromeMajor, browserBrand };
  }
  return parts as Record<FieldGroup, VersionKeyParts>;
}

// Reads every notice into trustNotices.
export async function loadTrustNotices(db: IDBPDatabase<RatchetDB>): Promise<void> {
  const rows = await db.getAll('meta', NOTICE_RANGE());
  show(
    rows.flatMap((row) => {
      const notice = parseNotice(row.value);
      return notice !== null && notice.id === row.key ? [notice] : [];
    }),
  );
}

// "Dismiss notice": the record goes, so the notice never comes back (D-17). Rejects, with the
// notice kept, when it can't be deleted.
export async function dismissTrustNotice(db: IDBPDatabase<RatchetDB>, id: string): Promise<void> {
  if (!id.startsWith(NOTICE_PREFIX)) return;
  await db.delete('meta', id);
  show(trustNotices.peek().filter((notice) => notice.id !== id));
}

// Another context cleared the bank, or this page comes back into view: read the notices again, so
// every open tab and panel shows the same ones. Returns the function that stops listening.
export function watchTrustNotices(
  db: IDBPDatabase<RatchetDB>,
  deps: {
    hints?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
    visibility?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
  } = {},
): () => void {
  const reload = () =>
    void loadTrustNotices(db).catch((error: unknown) => reportFailure('trust notices read', error));
  const own =
    deps.hints === undefined && typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel('ratchet')
      : null;
  const hints = deps.hints === undefined ? own : deps.hints;
  const onHint = (event: Event) => {
    if (event instanceof MessageEvent && parseHint(event.data)?.type === 'bank-cleared') reload();
  };
  const visibility = deps.visibility ?? (typeof document === 'undefined' ? undefined : document);
  const onVisible = () => {
    if (visibility?.visibilityState === 'visible') reload();
  };
  hints?.addEventListener('message', onHint);
  visibility?.addEventListener('visibilitychange', onVisible);
  return () => {
    hints?.removeEventListener('message', onHint);
    visibility?.removeEventListener('visibilitychange', onVisible);
    own?.close();
  };
}

const NOTICE_RANGE = (): IDBKeyRange => IDBKeyRange.bound(NOTICE_PREFIX, `${NOTICE_PREFIX}\uffff`);
const PARTS = [
  'chromeMajor',
  'browserBrand',
  'teacherModelId',
  'groupHash',
] as const satisfies readonly ResetPart[];
// A named value (a Chrome major, a browser brand, a model ID) is short; anything longer is no
// value a notice may show.
const MAX_VALUE = 64;

const isGroup = (value: unknown): value is FieldGroup => GROUPS.includes(value as FieldGroup);
const isPart = (value: unknown): value is ResetPart => PARTS.includes(value as ResetPart);
const isValue = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_VALUE;

// The newest first, the same order on every page.
function show(notices: readonly TrustNotice[]): void {
  const unique = new Map(notices.map((notice) => [notice.id, notice]));
  trustNotices.value = [...unique.values()].sort(
    (a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

// A stored notice as read back: only its known fields, each checked, as a fresh copy (T-03-15's
// rule for anything another context wrote).
export function parseNotice(value: unknown): TrustNotice | null {
  if (typeof value !== 'object' || value === null) return null;
  const fields = value as Record<string, unknown>;
  const { id, at, cause, groups, changed } = fields;
  if (typeof id !== 'string' || !id.startsWith(NOTICE_PREFIX)) return null;
  if (typeof at !== 'number' || !Number.isFinite(at)) return null;
  if (cause !== 'bank-cleared' && cause !== 'bank-imported' && cause !== 'version') return null;
  if (!Array.isArray(groups) || groups.length === 0 || !groups.every(isGroup)) return null;
  if (!Array.isArray(changed) || !changed.every(isPart)) return null;
  const values = parseValues(fields.values);
  if (values === null) return null;
  return { id, at, cause, groups: [...groups], changed: [...changed], values };
}

function parseValues(value: unknown): TrustNotice['values'] | null {
  if (typeof value !== 'object' || value === null) return null;
  const fields = value as Record<string, unknown>;
  const values: TrustNotice['values'] = {};
  for (const key of ['chromeMajor', 'browserBrand', 'teacherModelId'] as const) {
    const named = fields[key];
    if (named === undefined) continue;
    if (!isValue(named)) return null;
    values[key] = named;
  }
  const instructions = fields.instructions;
  if (instructions !== undefined) {
    if (!Array.isArray(instructions) || !instructions.every(isGroup)) return null;
    values.instructions = [...instructions];
  }
  return values;
}
