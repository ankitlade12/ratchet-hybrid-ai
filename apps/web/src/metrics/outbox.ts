// The metrics outbox (D-24, D-27): IndexedDB's `outbox` store, keyed [teamId, hourKey], holds the
// counts this device has recorded but not yet sent, one row per team and UTC hour, both documents'
// deltas side by side. The recorder adds to rows; the flusher sends them one hour document per
// batch and subtracts what each committed batch carried. Integers only: no row holds text.
import {
  type CounterPart,
  type DeltaRow,
  type HourDetailKey,
  type HoursKey,
  PART_KEYS,
  type PartDeltas,
  partHasCounts,
  zeroPart,
} from '@ratchet/router';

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

// The row with one hour's deltas added.
export function addDeltas(row: OutboxRow, delta: DeltaRow): OutboxRow {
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
