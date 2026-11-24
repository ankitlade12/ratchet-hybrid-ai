// The recorder (D-23, D-24): after this page's FIFO writer has made a ticket's event durable, one
// readwrite IndexedDB transaction over tickets, outbox and meta reads the row, derives its deltas
// from the persisted log, ledger and Copy records with the pure deriveDeltas, merges them into
// outbox[teamId, hourKey] and moves the row's marker. The marker check and the merge share that
// transaction, so two contexts recording one ticket at once count it once, and a page that dies
// mid-way loses nothing. The body awaits only IndexedDB requests (Anti-Pattern 6). It uses no
// import.meta.env, so the rules suite runs it against the emulator.
//
// Whose row (D-24 as amended, D-27): the transaction that counts a review keeps the team it counted
// it under on the ticket row (metricsTeam), and the review's later counts (afterSent, the explicit
// urgency label) join outbox[metricsTeam, review hour], whatever team is current by then; every
// other delta joins the team current when it is recorded. A ticket reviewed before any team keeps
// the unassigned key until the outbox's re-key points it at the first current team.
import { deriveDeltas, type EffectivePolicy } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import type { TicketRow } from '../adapters/ticket-store.ts';
import { parseStoredTeam, TEAM_CURRENT_KEY } from '../team/team-service.ts';
import { addDeltas, asOutboxRow, emptyRow, UNASSIGNED_TEAM } from './outbox.ts';

export type RecorderDeps = {
  // The light-edit threshold and cloud model to use when a row's routing snapshot has none.
  policy(): Pick<EffectivePolicy, 'draftHeavyEditRatio' | 'cloudModelId'>;
};

// The ticket row as the recorder keeps it: plan 04-01's marker (the last event seq and ledger length
// counted) and, from plan 04-02, the number of Copy records counted and the team that counted the
// review. Rows written before Phase 4 lack all of them; rows from 04-01's recorder lack the last
// two (metricsCopies reads 0, and without metricsTeam no later count joins a review team).
export type RecordedRow = TicketRow & { metricsCopies?: number; metricsTeam?: string };

// What one call did: counted new deltas, found nothing new, set the marker of a row from before
// Phase 4 without counting it, or found no reviewed ticket to record.
export type RecordOutcome = 'counted' | 'unchanged' | 'baselined' | 'not-reviewed' | 'missing';

function lastSeq(row: TicketRow): number {
  return row.events.reduce((last, event) => Math.max(last, event.seq), -1);
}

export async function recordTicket(
  db: IDBPDatabase<RatchetDB>,
  ticketId: string,
  deps: RecorderDeps,
): Promise<RecordOutcome> {
  const tx = db.transaction(['tickets', 'outbox', 'meta'], 'readwrite');
  // Observe aborts at once, including one caused by a failed request.
  void tx.done.catch(() => {});
  try {
    const tickets = tx.objectStore('tickets');
    const row = (await tickets.get(ticketId)) as RecordedRow | undefined;
    let outcome: RecordOutcome;
    if (row === undefined) {
      outcome = 'missing';
    } else if (row.state !== 'finalized') {
      outcome = 'not-reviewed';
    } else if (typeof row.metricsSeq !== 'number') {
      // A ticket reviewed before Phase 4 counted nowhere: its marker starts at its log's end.
      await tickets.put({
        ...row,
        metricsSeq: lastSeq(row),
        metricsSends: row.sends.length,
        metricsCopies: (row.copies ?? []).length,
      });
      outcome = 'baselined';
    } else {
      const copies = row.copies ?? [];
      const marker = {
        events: row.metricsSeq,
        sends: row.metricsSends ?? 0,
        copies: row.metricsCopies ?? 0,
      };
      // The ticket's own policy snapshot, or the bundled defaults for a row that has none.
      const policy = row.routing?.policy ?? deps.policy();
      const result = deriveDeltas({
        events: row.events,
        sends: row.sends,
        copies,
        marker,
        policy: {
          draftHeavyEditRatio: policy.draftHeavyEditRatio,
          cloudModelId: policy.cloudModelId,
        },
        localOnlySince: row.localOnlySince ?? null,
      });
      const moved =
        result.marker.events !== marker.events ||
        result.marker.sends !== marker.sends ||
        result.marker.copies !== marker.copies;
      // This transaction counts the review: its team becomes the review's team.
      const counts = result.rows.some((delta) => delta.hours.reviewed > 0);
      let reviewTeam = row.metricsTeam;
      let merged = 0;
      if (result.rows.length > 0) {
        const stored = parseStoredTeam((await tx.objectStore('meta').get(TEAM_CURRENT_KEY))?.value);
        const current = stored?.teamId ?? UNASSIGNED_TEAM;
        if (counts) reviewTeam = current;
        const outbox = tx.objectStore('outbox');
        for (const delta of result.rows) {
          // A review counted before metrics teams existed has none: its later counts join no team.
          const teamId = delta.team === 'review' ? reviewTeam : current;
          if (teamId === undefined) continue;
          const before = asOutboxRow(await outbox.get([teamId, delta.hourKey]));
          await outbox.put(addDeltas(before ?? emptyRow(teamId, delta.hourKey), delta));
          merged += 1;
        }
      }
      if (moved || reviewTeam !== row.metricsTeam) {
        await tickets.put({
          ...row,
          metricsSeq: result.marker.events,
          metricsSends: result.marker.sends,
          metricsCopies: result.marker.copies,
          ...(reviewTeam === undefined ? {} : { metricsTeam: reviewTeam }),
        });
      }
      outcome = merged > 0 ? 'counted' : 'unchanged';
    }
    await tx.done;
    return outcome;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* Already aborted or complete. */
    }
    throw error;
  }
}

// Whether a finalized row has events, ledger entries or Copy records its marker hasn't counted, or
// no marker at all (written before Phase 4).
function lags(row: RecordedRow): boolean {
  if (typeof row.metricsSeq !== 'number') return true;
  return (
    row.metricsSeq < lastSeq(row) ||
    (row.metricsSends ?? 0) < row.sends.length ||
    (row.metricsCopies ?? 0) < (row.copies ?? []).length
  );
}

export type SweepResult = { counted: number; baselined: number };

// The boot sweep (D-24), run once when the page's metrics start: every finalized ticket whose
// marker lags its log, ledger or Copy records is recorded (a page that died between a commit and
// its recording is caught up), and a row from before Phase 4 with no marker is baselined at its
// log's end without counting. It reads the `state` index in one read transaction, then records each
// lagging row in its own, so it never holds the tickets store for long; the marker in each
// recording transaction keeps a racing context from counting a row twice.
export async function sweep(db: IDBPDatabase<RatchetDB>, deps: RecorderDeps): Promise<SweepResult> {
  const lagging: string[] = [];
  const tx = db.transaction('tickets', 'readonly');
  void tx.done.catch(() => {});
  let cursor = await tx.store.index('state').openCursor('finalized');
  while (cursor !== null) {
    const row = cursor.value as RecordedRow;
    if (lags(row)) lagging.push(row.id);
    cursor = await cursor.continue();
  }
  await tx.done;
  const result: SweepResult = { counted: 0, baselined: 0 };
  for (const id of lagging) {
    const outcome = await recordTicket(db, id, deps);
    if (outcome === 'counted') result.counted += 1;
    else if (outcome === 'baselined') result.baselined += 1;
  }
  return result;
}
