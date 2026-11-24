// The recorder (D-23, D-24): after this page's FIFO writer has made a ticket's event durable, one
// readwrite IndexedDB transaction over tickets, outbox and meta reads the row, derives its deltas
// from the persisted log, ledger and Copy records with the pure deriveDeltas, merges them into
// outbox[teamId, hourKey] and moves the row's marker. The marker check and the merge share that
// transaction, so two contexts recording one ticket at once count it once, and a page that dies
// mid-way loses nothing. The body awaits only IndexedDB requests (Anti-Pattern 6). It uses no
// import.meta.env, so the rules suite runs it against the emulator.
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
// counted) and, from plan 04-02, the number of Copy records counted. Rows written before Phase 4
// lack the marker; rows from 04-01's recorder lack metricsCopies, which reads 0.
export type RecordedRow = TicketRow & { metricsCopies?: number };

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
      if (result.rows.length > 0) {
        const stored = parseStoredTeam((await tx.objectStore('meta').get(TEAM_CURRENT_KEY))?.value);
        const teamId = stored?.teamId ?? UNASSIGNED_TEAM;
        const outbox = tx.objectStore('outbox');
        for (const delta of result.rows) {
          const before = asOutboxRow(await outbox.get([teamId, delta.hourKey]));
          await outbox.put(addDeltas(before ?? emptyRow(teamId, delta.hourKey), delta));
        }
      }
      if (moved) {
        await tickets.put({
          ...row,
          metricsSeq: result.marker.events,
          metricsSends: result.marker.sends,
          metricsCopies: result.marker.copies,
        });
      }
      outcome = result.rows.length > 0 ? 'counted' : 'unchanged';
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
