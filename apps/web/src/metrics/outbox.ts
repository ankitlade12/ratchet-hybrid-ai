// The metrics outbox (D-24, D-27): IndexedDB's `outbox` store, keyed [teamId, hourKey], holds the
// counts this device has recorded but not yet sent, one row per team and UTC hour, both documents'
// deltas side by side. The recorder adds to rows; the flusher sends them one hour document per
// batch and subtracts what each committed batch carried. Integers only: no row holds text.
//
// Rows change teams three ways, each one readwrite transaction with no network await inside it:
// rows recorded before any team move whole to the first current team, with their tickets' review
// team (assignUnassigned); rows of a lost membership or of the identity before a uid change move
// with afterSent capped at each row's own neverSent (moveRows, D-03, D-14); and a row whose hour
// ended more than 29 days ago is dropped and counted, since the rules refuse it (dropRow, D-18).
import {
  type CounterPart,
  HOUR_LENGTH_MS,
  type HourDetailKey,
  type HoursKey,
  hourStartMs,
  movedHours,
  PART_KEYS,
  type PartDeltas,
  partHasCounts,
  zeroPart,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';

// The team key of counts recorded before this device knew any team (the first offline boot); they
// go to the first current team (D-27). Neither a uid nor a real team ID can take this shape.
export const UNASSIGNED_TEAM = '~unassigned';

// The batch on its way: written before its commit, cleared after it. A row that still holds one at
// the next pass is reconciled against the team's receipt: a receipt at or past `seq` means the
// batch committed (D-27).
export type Inflight = {
  teamId: string;
  part: CounterPart;
  seq: number;
  sent: Record<string, number>;
};

export type OutboxRow = {
  teamId: string;
  hourKey: string;
  hours: Record<HoursKey, number>;
  hourDetail: Record<HourDetailKey, number>;
  inflight?: Inflight | null;
};

function part<P extends CounterPart>(name: P, value: unknown): PartDeltas[P] {
  const out = zeroPart(name) as Record<string, number>;
  if (typeof value === 'object' && value !== null) {
    for (const key of PART_KEYS[name]) {
      const n = (value as Record<string, unknown>)[key];
      if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) out[key] = n;
    }
  }
  return out as PartDeltas[P];
}

function inflightOf(value: unknown): Inflight | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.teamId !== 'string' ||
    (v.part !== 'hours' && v.part !== 'hourDetail') ||
    typeof v.seq !== 'number' ||
    typeof v.sent !== 'object' ||
    v.sent === null
  ) {
    return null;
  }
  return { teamId: v.teamId, part: v.part, seq: v.seq, sent: part(v.part, v.sent) };
}

// A stored row, read defensively: keys it lacks read 0, anything but a non-negative integer reads 0.
export function asOutboxRow(value: unknown): OutboxRow | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.teamId !== 'string' || typeof v.hourKey !== 'string') return null;
  return {
    teamId: v.teamId,
    hourKey: v.hourKey,
    hours: part('hours', v.hours),
    hourDetail: part('hourDetail', v.hourDetail),
    inflight: inflightOf(v.inflight),
  };
}

export function emptyRow(teamId: string, hourKey: string): OutboxRow {
  return {
    teamId,
    hourKey,
    hours: zeroPart('hours'),
    hourDetail: zeroPart('hourDetail'),
    inflight: null,
  };
}

// The counts of both documents, as a delta or another row carries them.
export type Counts = Pick<PartDeltas, 'hours' | 'hourDetail'>;

// The row with one hour's deltas added.
export function addDeltas(row: OutboxRow, delta: Counts): OutboxRow {
  const hours = { ...row.hours };
  for (const key of PART_KEYS.hours) hours[key] += delta.hours[key];
  const hourDetail = { ...row.hourDetail };
  for (const key of PART_KEYS.hourDetail) hourDetail[key] += delta.hourDetail[key];
  return { ...row, hours, hourDetail };
}

// The row with what a committed batch carried taken off one part; never below 0.
export function subtractSent(
  row: OutboxRow,
  which: CounterPart,
  sent: Record<string, number>,
): OutboxRow {
  const values = { ...(row[which] as Record<string, number>) };
  for (const key of PART_KEYS[which])
    values[key] = Math.max(0, (values[key] ?? 0) - (sent[key] ?? 0));
  return { ...row, [which]: values };
}

export function rowIsEmpty(row: OutboxRow): boolean {
  return !partHasCounts(row.hours) && !partHasCounts(row.hourDetail);
}

function present(row: OutboxRow | null): row is OutboxRow {
  return row !== null;
}

// A row's hour ended more than 29 days ago (D-18, Pitfall 2): the rules take hours up to 30 days
// back, so it is dropped before it can be refused forever. A key that is no real hour never flushes.
export const ROW_MAX_AGE_MS = 29 * 86_400_000;

export function rowTooOld(hourKey: string, now: number): boolean {
  const start = hourStartMs(hourKey);
  return Number.isNaN(start) || start + HOUR_LENGTH_MS <= now - ROW_MAX_AGE_MS;
}

// meta: how many rows this device dropped as too old (E20's notice reads it).
export const DROPPED_KEY = 'metrics:dropped';

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

// Deletes the row and adds one to the dropped count, in one transaction; false when it was gone.
export async function dropRow(
  db: IDBPDatabase<RatchetDB>,
  key: [string, string],
): Promise<boolean> {
  const tx = db.transaction(['outbox', 'meta'], 'readwrite');
  void tx.done.catch(() => {});
  const outbox = tx.objectStore('outbox');
  const found = (await outbox.get(key)) !== undefined;
  if (found) {
    await outbox.delete(key);
    const meta = tx.objectStore('meta');
    const before = count((await meta.get(DROPPED_KEY))?.value);
    await meta.put({ key: DROPPED_KEY, value: before + 1 });
  }
  await tx.done;
  return found;
}

// The unassigned re-key (D-27, the offline-first path): counts recorded before this device knew any
// team move whole to the first current team, and every ticket whose review team is the unassigned
// key is pointed at it in the same transaction, so a later send of such a ticket adds its afterSent
// where the review landed. Unassigned rows never flushed, so nothing is capped. Returns the rows
// moved.
export async function assignUnassigned(
  db: IDBPDatabase<RatchetDB>,
  teamId: string,
): Promise<number> {
  if (teamId === UNASSIGNED_TEAM) return 0;
  const tx = db.transaction(['outbox', 'tickets'], 'readwrite');
  void tx.done.catch(() => {});
  const outbox = tx.objectStore('outbox');
  const range = IDBKeyRange.bound([UNASSIGNED_TEAM, ''], [UNASSIGNED_TEAM, '\uffff']);
  const waiting = (await outbox.getAll(range)).map(asOutboxRow).filter(present);
  for (const row of waiting) {
    const target = asOutboxRow(await outbox.get([teamId, row.hourKey]));
    await outbox.put(addDeltas(target ?? emptyRow(teamId, row.hourKey), row));
    await outbox.delete([UNASSIGNED_TEAM, row.hourKey]);
  }
  if (waiting.length > 0) {
    // At most the 500 rows the ticket store keeps, through its `state` index.
    const tickets = tx.objectStore('tickets');
    let cursor = await tickets.index('state').openCursor('finalized');
    while (cursor !== null) {
      if (cursor.value.metricsTeam === UNASSIGNED_TEAM)
        await cursor.update({ ...cursor.value, metricsTeam: teamId });
      cursor = await cursor.continue();
    }
  }
  await tx.done;
  return waiting.length;
}

export type MoveResult = { moved: number; afterSentDropped: number; unconfirmed: number };

// Rows of a lost membership (D-14) or of the identity before a uid change (D-03, D-06) go to `to`:
// each moved row carries at most its own neverSent of afterSent (movedHours; the caller logs any
// excess as metrics.after-sent-dropped), and a batch still in flight counts as sent, because it may
// have landed and must never land twice. The target's rows and unassigned rows stay.
export async function moveRows(
  db: IDBPDatabase<RatchetDB>,
  from: (teamId: string) => boolean,
  to: string,
): Promise<MoveResult> {
  const result: MoveResult = { moved: 0, afterSentDropped: 0, unconfirmed: 0 };
  const tx = db.transaction('outbox', 'readwrite');
  void tx.done.catch(() => {});
  const rows = (await tx.store.getAll())
    .map(asOutboxRow)
    .filter(present)
    .filter((row) => row.teamId !== to && row.teamId !== UNASSIGNED_TEAM && from(row.teamId));
  for (const row of rows) {
    const pending = row.inflight ?? null;
    const moving = pending === null ? row : subtractSent(row, pending.part, pending.sent);
    if (pending !== null) result.unconfirmed += 1;
    const capped = movedHours(moving.hours);
    result.afterSentDropped += capped.afterSentDropped;
    const target = asOutboxRow(await tx.store.get([to, row.hourKey]));
    const merged = addDeltas(target ?? emptyRow(to, row.hourKey), {
      hours: capped.hours,
      hourDetail: moving.hourDetail,
    });
    await tx.store.delete([row.teamId, row.hourKey]);
    if (!rowIsEmpty(merged) || (merged.inflight ?? null) !== null) await tx.store.put(merged);
    result.moved += 1;
  }
  await tx.done;
  return result;
}

// What this device has recorded and not yet sent (UI-SPEC §21 item 7, D1's pending line): reviewed
// tickets waiting, whether only later updates wait, the start of the oldest hour waiting (E19 reads
// it), and the rows dropped as too old (E20).
export type MetricsPending = {
  reviewed: number;
  onlyLaterUpdates: boolean;
  oldestAt: number | null;
  dropped: number;
};

export async function readPending(db: IDBPDatabase<RatchetDB>): Promise<MetricsPending> {
  const rows = (await db.getAll('outbox'))
    .map(asOutboxRow)
    .filter(present)
    .filter((row) => !rowIsEmpty(row));
  const reviewed = rows.reduce((sum, row) => sum + row.hours.reviewed, 0);
  const starts = rows.map((row) => hourStartMs(row.hourKey)).filter((ms) => !Number.isNaN(ms));
  return {
    reviewed,
    onlyLaterUpdates: rows.length > 0 && reviewed === 0,
    oldestAt: starts.length === 0 ? null : Math.min(...starts),
    dropped: count((await db.get('meta', DROPPED_KEY))?.value),
  };
}
