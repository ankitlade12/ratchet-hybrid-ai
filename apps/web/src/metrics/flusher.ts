// The flusher (D-18, D-27; research Pattern 2): sends the outbox to Firestore exactly once. Each
// batch is one hour document (`hours` or `hourDetail`), dense (every key, increment(0) for unchanged
// ones), with this device's receipt teams/{t}/clients/{clientId} whose seq rises by exactly 1. A
// batch that already committed is denied as a whole when sent again, so a retry after an ambiguous
// failure lands once or not at all, and the hour stays as it was.
//
// The receipt is per team: before a pass's first batch to a team the flusher reads that team's
// receipt (absent reads 0) and continues from it, so a device that moves between its sandbox and a
// real team has every batch accepted. The next seq per team is kept in meta metrics:client.
// `inflight` (team, part, seq and what it carries) is written before each commit and the sent counts
// are taken off the row after it; a row found with one is reconciled against the receipt.
//
// One flusher per storage partition (the `ratchet:flush` Web Lock, ifAvailable), online only, at
// most one pass every 30 s per page, plus a pass when asked urgently (boot, `online`, the page
// going hidden). It never blocks the Workspace. It uses no import.meta.env, so the rules suite runs
// it against the emulator.
import {
  CAPS,
  COUNTER_PARTS,
  COUNTER_SCHEMA_VERSION,
  type CounterKey,
  type CounterPart,
  PART_KEYS,
  partHasCounts,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import {
  type PortValue,
  portCode,
  type TeamDataPort,
  type WriteOp,
} from '../platform/data-port.ts';
import {
  asOutboxRow,
  type Inflight,
  type OutboxRow,
  rowIsEmpty,
  subtractSent,
  UNASSIGNED_TEAM,
} from './outbox.ts';

export const FLUSH_LOCK = 'ratchet:flush';
export const FLUSH_GAP_MS = 30_000;
// meta: this storage partition's client: its ID, the uid it flushes as and the next seq per team.
export const CLIENT_KEY = 'metrics:client';

export type MetricsClient = { id: string; uid: string; seqByTeam: Record<string, number> };

export type FlushLocks = {
  request<T>(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
};

export type FlusherDeps = {
  db: IDBPDatabase<RatchetDB>;
  port(): Promise<TeamDataPort>;
  // The ready session's uid, or null while there is none.
  uid(): string | null;
  online(): boolean;
  locks: FlushLocks;
  clock: { now(): number };
  newClientId?(): string;
  report?(where: string, error: unknown): void;
  // Timers, so a test can run the schedule by hand.
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
  // After each pass, sent or not.
  afterPass?(): void;
};

export type FlushOutcome =
  | { kind: 'done'; batches: number; failed: number }
  | { kind: 'skipped'; reason: 'offline' | 'no-session' | 'busy' };

export type Flusher = {
  flushPass(): Promise<FlushOutcome>;
  // Ask for a pass: within the 30 s limit, or at once when urgent (boot, online, hidden).
  request(urgent?: boolean): void;
  stop(): void;
};

export const clientPath = (teamId: string, clientId: string) =>
  `teams/${teamId}/clients/${clientId}`;
export const hourPath = (teamId: string, part: CounterPart, hourKey: string) =>
  `teams/${teamId}/${part}/${hourKey}`;

export function parseClient(value: unknown): MetricsClient | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || typeof v.uid !== 'string') return null;
  const seqByTeam: Record<string, number> = {};
  if (typeof v.seqByTeam === 'object' && v.seqByTeam !== null) {
    for (const [team, seq] of Object.entries(v.seqByTeam)) {
      if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 1) seqByTeam[team] = seq;
    }
  }
  return { id: v.id, uid: v.uid, seqByTeam };
}

// The batch for one hour document: every key of the part as an increment, and the receipt. The
// first batch to a team creates the receipt with this uid and seq 1; later ones move only seq.
export function batchOps(input: {
  teamId: string;
  part: CounterPart;
  hourKey: string;
  sent: Readonly<Record<string, number>>;
  clientId: string;
  uid: string;
  seq: number;
}): WriteOp[] {
  const data: Record<string, PortValue> = { v: COUNTER_SCHEMA_VERSION };
  for (const key of PART_KEYS[input.part]) data[key] = { $increment: input.sent[key] ?? 0 };
  return [
    { op: 'set', path: hourPath(input.teamId, input.part, input.hourKey), data, merge: true },
    {
      op: 'set',
      path: clientPath(input.teamId, input.clientId),
      data: input.seq === 1 ? { uid: input.uid, seq: 1 } : { seq: input.seq },
      merge: true,
    },
  ];
}

// What one write may carry: each key up to its cap; the rest waits for the next batch (Pitfall 2).
function capped(
  part: CounterPart,
  values: Readonly<Record<string, number>>,
): Record<string, number> {
  const sent: Record<string, number> = {};
  for (const key of PART_KEYS[part])
    sent[key] = Math.min(values[key] ?? 0, CAPS[key as CounterKey]);
  return sent;
}

export function createFlusher(deps: FlusherDeps): Flusher {
  const report = deps.report ?? (() => {});
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer =
    deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const newClientId = deps.newClientId ?? (() => crypto.randomUUID());
  let lastPassAt = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  let running: Promise<FlushOutcome> | null = null;
  let again = false;
  let stopped = false;

  // This partition's client for the uid: a new one, with an empty seqByTeam, when the uid changed
  // (rules tie a receipt to one uid, D-27).
  async function clientFor(uid: string): Promise<MetricsClient> {
    const stored = parseClient((await deps.db.get('meta', CLIENT_KEY))?.value);
    if (stored !== null && stored.uid === uid) return stored;
    const fresh: MetricsClient = { id: newClientId(), uid, seqByTeam: {} };
    await deps.db.put('meta', { key: CLIENT_KEY, value: fresh });
    return fresh;
  }

  async function saveNextSeq(client: MetricsClient, teamId: string, next: number): Promise<void> {
    client.seqByTeam[teamId] = next;
    const tx = deps.db.transaction('meta', 'readwrite');
    void tx.done.catch(() => {});
    const stored = parseClient((await tx.store.get(CLIENT_KEY))?.value);
    if (stored !== null && stored.id === client.id) {
      await tx.store.put({
        key: CLIENT_KEY,
        value: { ...stored, seqByTeam: { ...stored.seqByTeam, [teamId]: next } },
      });
    }
    await tx.done;
  }

  // One read-modify-write of a row, on its latest stored state (the recorder may have added to it
  // since), in its own transaction.
  async function updateRow(
    key: [string, string],
    edit: (row: OutboxRow) => OutboxRow,
  ): Promise<OutboxRow | null> {
    const tx = deps.db.transaction('outbox', 'readwrite');
    void tx.done.catch(() => {});
    const row = asOutboxRow(await tx.store.get(key));
    if (row === null) {
      await tx.done;
      return null;
    }
    const next = edit(row);
    if (rowIsEmpty(next) && (next.inflight ?? null) === null) await tx.store.delete(key);
    else await tx.store.put(next);
    await tx.done;
    return next;
  }

  async function sendRow(
    port: TeamDataPort,
    client: MetricsClient,
    start: OutboxRow,
    nextSeq: Map<string, number>,
  ): Promise<number> {
    const { teamId, hourKey } = start;
    const key: [string, string] = [teamId, hourKey];
    let row: OutboxRow | null = start;
    // A batch a page sent before it died: committed if the receipt reached its seq.
    const pending = row.inflight ?? null;
    if (pending !== null) {
      const committed = (nextSeq.get(teamId) ?? 1) - 1 >= pending.seq;
      row = await updateRow(key, (r) => ({
        ...(committed ? subtractSent(r, pending.part, pending.sent) : r),
        inflight: null,
      }));
    }
    let batches = 0;
    for (const part of COUNTER_PARTS) {
      while (row !== null && partHasCounts(row[part])) {
        const seq = nextSeq.get(teamId) ?? 1;
        const sent = capped(part, row[part]);
        const inflight: Inflight = { teamId, part, seq, sent };
        row = await updateRow(key, (r) => ({ ...r, inflight }));
        if (row === null) break;
        await port.commit(
          batchOps({ teamId, part, hourKey, sent, clientId: client.id, uid: client.uid, seq }),
        );
        nextSeq.set(teamId, seq + 1);
        await saveNextSeq(client, teamId, seq + 1);
        row = await updateRow(key, (r) => ({ ...subtractSent(r, part, sent), inflight: null }));
        batches += 1;
      }
    }
    return batches;
  }

  async function pass(uid: string): Promise<FlushOutcome> {
    const port = await deps.port();
    const client = await clientFor(uid);
    const rows = (await deps.db.getAll('outbox'))
      .map(asOutboxRow)
      .filter((row): row is OutboxRow => row !== null && row.teamId !== UNASSIGNED_TEAM)
      .sort((a, b) =>
        a.teamId === b.teamId ? (a.hourKey < b.hourKey ? -1 : 1) : a.teamId < b.teamId ? -1 : 1,
      );
    const nextSeq = new Map<string, number>();
    const failedTeams = new Set<string>();
    let batches = 0;
    for (const row of rows) {
      if (failedTeams.has(row.teamId)) continue;
      try {
        if (!nextSeq.has(row.teamId)) {
          const receipt = await port.get(clientPath(row.teamId, client.id));
          const seq = typeof receipt?.seq === 'number' ? receipt.seq : 0;
          nextSeq.set(row.teamId, seq + 1);
          await saveNextSeq(client, row.teamId, seq + 1);
        }
        batches += await sendRow(port, client, row, nextSeq);
      } catch (error) {
        // This team's rows wait for the next pass; plan 04-02 diagnoses a denial (Pattern 2).
        failedTeams.add(row.teamId);
        report(`flush (${portCode(error)})`, error);
      }
    }
    return { kind: 'done', batches, failed: failedTeams.size };
  }

  async function flushPass(): Promise<FlushOutcome> {
    if (!deps.online()) return { kind: 'skipped', reason: 'offline' };
    const uid = deps.uid();
    if (uid === null) return { kind: 'skipped', reason: 'no-session' };
    return deps.locks.request(FLUSH_LOCK, { ifAvailable: true }, async (lock) => {
      if (lock === null) return { kind: 'skipped', reason: 'busy' } as const;
      return pass(uid);
    });
  }

  function runPass(): void {
    if (stopped) return;
    if (running !== null) {
      again = true;
      return;
    }
    lastPassAt = deps.clock.now();
    running = flushPass()
      .catch((error: unknown): FlushOutcome => {
        report('flush pass', error);
        return { kind: 'done', batches: 0, failed: 1 };
      })
      .finally(() => {
        running = null;
        deps.afterPass?.();
        if (again) {
          again = false;
          request();
        }
      });
  }

  function request(urgent = false): void {
    if (stopped) return;
    const wait = urgent ? 0 : Math.max(0, lastPassAt + FLUSH_GAP_MS - deps.clock.now());
    if (timer !== null) {
      if (!urgent) return;
      clearTimer(timer);
    }
    timer = setTimer(() => {
      timer = null;
      runPass();
    }, wait);
  }

  return {
    flushPass,
    request,
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
