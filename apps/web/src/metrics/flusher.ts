// The flusher (D-18, D-27; research Pattern 2): sends the outbox to Firestore exactly once. Each
// batch is one hour document (`hours` or `hourDetail`), dense (every key, increment(0) for unchanged
// ones) and chunked to the keys' caps, with this device's receipt teams/{t}/clients/{clientId} whose
// seq rises by exactly 1. A batch that already committed is denied as a whole when sent again, so a
// retry after an ambiguous failure lands once or not at all, and the hour stays as it was.
//
// The receipt is per team: the next seq per team is kept in meta metrics:client (seqByTeam) and
// used as is; the receipt is read only for a team this client has no seq for, to reconcile a batch
// a page sent before it died (`inflight`, written before each commit and cleared after it), and to
// diagnose a denial. A denial is read in Pattern 2's order: a receipt already at the sent seq means
// the batch committed; a receipt at any other value (or none) re-bases the team's seq and resends at
// once, never counting toward backoff; a missing membership hands the team's rows to the current
// team through the plane's fallBackToSandbox (D-14), but a refused member read counts as missing
// only while the user's own pointer still reads (App Check refusing the browser, or a session
// changed elsewhere, refuses both); a row too old is dropped; a chunk above a cap is re-chunked;
// only repeated denials of a well-formed batch, and refusals that say nothing of the membership,
// back off, from 30 s doubling to 30 minutes, for that team alone.
//
// Rows recorded before any team move to the first current team, and after a uid change the rows of
// the identity before move to the new user's current team once it is known (D-03, D-06), with a new
// client ID. Rows whose hour ended more than 29 days ago are dropped with a logged code (Pitfall 2).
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
import { memberPath, refusalIsLoss } from '../team/team-service.ts';
import {
  asOutboxRow,
  assignUnassigned,
  dropRow,
  type Inflight,
  moveRows,
  type OutboxRow,
  rowIsEmpty,
  rowTooOld,
  subtractSent,
  UNASSIGNED_TEAM,
} from './outbox.ts';

export const FLUSH_LOCK = 'ratchet:flush';
export const FLUSH_GAP_MS = 30_000;
// meta: this storage partition's client: its ID, the uid it flushes as and the next seq per team.
export const CLIENT_KEY = 'metrics:client';
// The wait after a denial the flusher can't explain: 30 s, doubling, at most 30 minutes (D-27).
export const BACKOFF_FIRST_MS = 30_000;
export const BACKOFF_MAX_MS = 30 * 60_000;
// The codes the flusher logs: never a count's meaning, never text.
export const ROW_TOO_OLD = 'metrics.row-too-old';
export const AFTER_SENT_DROPPED = 'metrics.after-sent-dropped';
export const UNCONFIRMED_DROPPED = 'metrics.unconfirmed-batch-dropped';
// A batch re-based this many times in one pass is denied for some other reason.
const MAX_REBASES = 2;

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
  // A code worth a console line (metrics.row-too-old, metrics.after-sent-dropped).
  log?(code: string): void;
  // The plane's current team, or null while it isn't known: unassigned rows, an identity's rows and
  // a lost membership's rows go to it.
  currentTeam?(): string | null;
  // This uid is no longer a member of the team (D-14): the plane's fallBackToSandbox.
  membershipLost?(teamId: string): Promise<void>;
  // Timers, so a test can run the schedule by hand.
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
  // After each pass, sent or not.
  afterPass?(): void;
};

export type FlushOutcome =
  | { kind: 'done'; batches: number; failed: number }
  | { kind: 'skipped'; reason: 'offline' | 'no-session' | 'busy' | 'no-team' };

export type Flusher = {
  flushPass(): Promise<FlushOutcome>;
  // Ask for a pass: within the 30 s limit, or at once when urgent (boot, online, hidden).
  request(urgent?: boolean): void;
  // The session's uid changed (D-03, D-06): a new client with no seq yet, and the rows still
  // waiting move to the new user's current team at the next pass that knows it.
  identityChanged(uid: string): Promise<void>;
  // The plane heard the membership in this team is gone (D-14): its rows move to the current team.
  moveTeam(teamId: string): Promise<void>;
  stop(): void;
};

// The receipt a batch carries: this device's client ID, its uid and the seq the batch moves it to.
export type Receipt = { clientId: string; uid: string; seq: number };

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

// The batch for one hour document of a row: every key of the part as an increment of the chunk's
// value, and the receipt. The first batch to a team creates the receipt with this uid and seq 1;
// later ones move only seq. Pure: numbers, the row's team and hour, and the receipt, nothing else.
export function buildBatch(
  row: Pick<OutboxRow, 'teamId' | 'hourKey'>,
  part: CounterPart,
  chunk: Readonly<Record<string, number>>,
  receipt: Receipt,
): WriteOp[] {
  const data: Record<string, PortValue> = { v: COUNTER_SCHEMA_VERSION };
  for (const key of PART_KEYS[part]) data[key] = { $increment: chunk[key] ?? 0 };
  return [
    { op: 'set', path: hourPath(row.teamId, part, row.hourKey), data, merge: true },
    {
      op: 'set',
      path: clientPath(row.teamId, receipt.clientId),
      data: receipt.seq === 1 ? { uid: receipt.uid, seq: 1 } : { seq: receipt.seq },
      merge: true,
    },
  ];
}

// 04-01's name for buildBatch, kept for its suites.
export function batchOps(input: {
  teamId: string;
  part: CounterPart;
  hourKey: string;
  sent: Readonly<Record<string, number>>;
  clientId: string;
  uid: string;
  seq: number;
}): WriteOp[] {
  return buildBatch(input, input.part, input.sent, {
    clientId: input.clientId,
    uid: input.uid,
    seq: input.seq,
  });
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

function withinCaps(part: CounterPart, sent: Readonly<Record<string, number>>): boolean {
  return PART_KEYS[part].every((key) => (sent[key] ?? 0) <= CAPS[key as CounterKey]);
}

// Why a batch was denied (Pattern 2), in the order the flusher checks.
type Denial =
  | { kind: 'committed' }
  | { kind: 'rebase'; next: number }
  | { kind: 'not-member' }
  | { kind: 'too-old' }
  | { kind: 'caps' }
  | { kind: 'unexplained' };

const DENIED = 'permission-denied';

export function createFlusher(deps: FlusherDeps): Flusher {
  const report = deps.report ?? (() => {});
  const log = deps.log ?? (() => {});
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer =
    deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const newClientId = deps.newClientId ?? (() => crypto.randomUUID());
  const backoff = new Map<string, { failures: number; until: number }>();
  let lastPassAt = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  let timerAt = Number.POSITIVE_INFINITY;
  let running: Promise<FlushOutcome> | null = null;
  // Asked again while a pass ran: run another after it, at once if any of the asks was urgent.
  let again = false;
  let againUrgent = false;
  let stopped = false;
  // The uid whose identity change still has rows to move, until its current team is known.
  let moving: string | null = null;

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

  const clearInflight = (row: OutboxRow): OutboxRow => ({ ...row, inflight: null });

  // The team's receipt seq for this client (0 when there is none), or 'denied' when the rules refuse
  // the read: only a member reads a team's receipts.
  async function receiptSeq(
    port: TeamDataPort,
    teamId: string,
    clientId: string,
  ): Promise<number | 'denied'> {
    try {
      const doc = await port.get(clientPath(teamId, clientId));
      return typeof doc?.seq === 'number' ? doc.seq : 0;
    } catch (error) {
      if (portCode(error) === DENIED) return 'denied';
      throw error;
    }
  }

  // This uid's membership in the team (D-14). A refused member read means it is gone only while the
  // user can still read their own pointer (refusalIsLoss, the plane's rule); otherwise App Check or
  // a session changed in another context refused it, and nothing is known.
  async function membership(
    port: TeamDataPort,
    teamId: string,
    uid: string,
  ): Promise<'member' | 'gone' | 'unknown'> {
    try {
      return (await port.get(memberPath(teamId, uid))) === null ? 'gone' : 'member';
    } catch (error) {
      if (portCode(error) !== DENIED) throw error;
    }
    return (await refusalIsLoss(port, uid)) ? 'gone' : 'unknown';
  }

  // Pattern 2's diagnosis of a denied batch (or a refused receipt read, with no batch yet).
  async function diagnose(
    port: TeamDataPort,
    client: MetricsClient,
    teamId: string,
    batch: { hourKey: string; part: CounterPart; sent: Record<string, number>; seq: number } | null,
  ): Promise<Denial> {
    const receipt = await receiptSeq(port, teamId, client.id);
    if (batch !== null && receipt !== 'denied') {
      if (receipt === batch.seq) return { kind: 'committed' };
      if (receipt + 1 !== batch.seq) return { kind: 'rebase', next: receipt + 1 };
    }
    const member = await membership(port, teamId, client.uid);
    if (member === 'gone') return { kind: 'not-member' };
    // Refused by App Check or a changed session: the team waits, and nothing of it moves.
    if (member === 'unknown' || batch === null) return { kind: 'unexplained' };
    if (rowTooOld(batch.hourKey, deps.clock.now())) return { kind: 'too-old' };
    if (!withinCaps(batch.part, batch.sent)) return { kind: 'caps' };
    return { kind: 'unexplained' };
  }

  function backOff(teamId: string): void {
    const failures = (backoff.get(teamId)?.failures ?? 0) + 1;
    const wait = Math.min(BACKOFF_FIRST_MS * 2 ** (failures - 1), BACKOFF_MAX_MS);
    backoff.set(teamId, { failures, until: deps.clock.now() + wait });
  }

  async function dropOld(key: [string, string]): Promise<void> {
    if (await dropRow(deps.db, key)) log(ROW_TOO_OLD);
  }

  async function move(from: (teamId: string) => boolean, to: string): Promise<void> {
    const result = await moveRows(deps.db, from, to);
    if (result.afterSentDropped > 0) log(AFTER_SENT_DROPPED);
    if (result.unconfirmed > 0) log(UNCONFIRMED_DROPPED);
  }

  // D-14: the membership is gone. The plane falls back to the sandbox, and the team's rows go to
  // the team current after it; when there is no other team to go to, the team backs off instead.
  async function handOff(teamId: string): Promise<void> {
    try {
      await deps.membershipLost?.(teamId);
    } catch (error) {
      report('membership fallback', error);
    }
    const target = deps.currentTeam?.() ?? null;
    if (target === null || target === teamId) {
      backOff(teamId);
      return;
    }
    await move((team) => team === teamId, target);
  }

  // Every batch a page sent before it died, reconciled from the team's receipt: committed if the
  // receipt reached its seq. Returns the team's next seq, or 'denied'.
  async function reconcile(
    port: TeamDataPort,
    client: MetricsClient,
    teamId: string,
    rows: readonly OutboxRow[],
  ): Promise<number | 'denied'> {
    const receipt = await receiptSeq(port, teamId, client.id);
    if (receipt === 'denied') return 'denied';
    for (const row of rows) {
      const pending = row.inflight ?? null;
      if (pending === null) continue;
      const committed = receipt >= pending.seq;
      await updateRow([teamId, row.hourKey], (r) =>
        clearInflight(committed ? subtractSent(r, pending.part, pending.sent) : r),
      );
    }
    await saveNextSeq(client, teamId, receipt + 1);
    return receipt + 1;
  }

  // One team's rows, oldest hour first. False when the team stopped early (a hand-off, a backoff or
  // a refused read); a network error throws and leaves any batch in flight for the next pass.
  async function flushTeam(
    port: TeamDataPort,
    client: MetricsClient,
    teamId: string,
    rows: readonly OutboxRow[],
  ): Promise<{ batches: number; ok: boolean }> {
    let batches = 0;
    let next: number | null = client.seqByTeam[teamId] ?? null;
    if (rows.some((row) => (row.inflight ?? null) !== null)) {
      const reconciled = await reconcile(port, client, teamId, rows);
      if (reconciled === 'denied') return { batches, ok: await denied(port, client, teamId) };
      next = reconciled;
    }
    for (const listed of rows) {
      const key: [string, string] = [teamId, listed.hourKey];
      let row = asOutboxRow(await deps.db.get('outbox', key));
      for (const part of COUNTER_PARTS) {
        let rebases = 0;
        while (row !== null && partHasCounts(row[part])) {
          if (next === null) {
            const receipt = await receiptSeq(port, teamId, client.id);
            if (receipt === 'denied') return { batches, ok: await denied(port, client, teamId) };
            next = receipt + 1;
            await saveNextSeq(client, teamId, next);
          }
          const seq = next;
          const sent = capped(part, row[part]);
          const inflight: Inflight = { teamId, part, seq, sent };
          row = await updateRow(key, (r) => ({ ...r, inflight }));
          if (row === null) break;
          let verdict: Denial = { kind: 'committed' };
          try {
            await port.commit(
              buildBatch(row, part, sent, { clientId: client.id, uid: client.uid, seq }),
            );
          } catch (error) {
            // A network failure leaves the batch in flight; the next pass reconciles it.
            if (portCode(error) !== DENIED) throw error;
            verdict = await diagnose(port, client, teamId, {
              hourKey: row.hourKey,
              part,
              sent,
              seq,
            });
          }
          if (verdict.kind === 'committed') {
            next = seq + 1;
            await saveNextSeq(client, teamId, next);
            row = await updateRow(key, (r) => clearInflight(subtractSent(r, part, sent)));
            batches += 1;
            continue;
          }
          // Denied: nothing of this batch landed.
          row = await updateRow(key, clearInflight);
          if (verdict.kind === 'rebase') {
            rebases += 1;
            if (rebases > MAX_REBASES) {
              backOff(teamId);
              return { batches, ok: false };
            }
            next = verdict.next;
            await saveNextSeq(client, teamId, next);
          } else if (verdict.kind === 'too-old') {
            await dropOld(key);
            row = null;
          } else if (verdict.kind === 'not-member') {
            await handOff(teamId);
            return { batches, ok: false };
          } else if (verdict.kind === 'unexplained') {
            backOff(teamId);
            return { batches, ok: false };
          }
          // 'caps': the next turn of the loop chunks it to the caps again.
        }
      }
    }
    backoff.delete(teamId);
    return { batches, ok: true };
  }

  // A refused receipt read, before any batch: the membership decides between a hand-off and a wait.
  async function denied(port: TeamDataPort, client: MetricsClient, teamId: string) {
    const verdict = await diagnose(port, client, teamId, null);
    if (verdict.kind === 'not-member') await handOff(teamId);
    else backOff(teamId);
    return false;
  }

  async function pass(uid: string): Promise<FlushOutcome> {
    const now = deps.clock.now();
    const team = deps.currentTeam?.() ?? null;
    // After a uid change, nothing is sent until the new user's current team is known; then the
    // rows of the identity before go to it.
    if (moving !== null) {
      if (moving !== uid || team === null) return { kind: 'skipped', reason: 'no-team' };
      await assignUnassigned(deps.db, team);
      await move((teamId) => teamId !== team, team);
      moving = null;
    } else if (team !== null) {
      await assignUnassigned(deps.db, team);
    }
    const all = (await deps.db.getAll('outbox'))
      .map(asOutboxRow)
      .filter((row): row is OutboxRow => row !== null);
    for (const row of all) {
      if (rowTooOld(row.hourKey, now)) await dropOld([row.teamId, row.hourKey]);
    }
    const rows = all
      .filter((row) => row.teamId !== UNASSIGNED_TEAM && !rowTooOld(row.hourKey, now))
      .sort((a, b) =>
        a.teamId === b.teamId ? (a.hourKey < b.hourKey ? -1 : 1) : a.teamId < b.teamId ? -1 : 1,
      );
    const byTeam = new Map<string, OutboxRow[]>();
    for (const row of rows) byTeam.set(row.teamId, [...(byTeam.get(row.teamId) ?? []), row]);
    if (byTeam.size === 0) return { kind: 'done', batches: 0, failed: 0 };
    const port = await deps.port();
    const client = await clientFor(uid);
    let batches = 0;
    let failed = 0;
    for (const [teamId, teamRows] of byTeam) {
      // A team waiting out a backoff keeps its rows; the others go on.
      if ((backoff.get(teamId)?.until ?? Number.NEGATIVE_INFINITY) > now) {
        failed += 1;
        continue;
      }
      try {
        const result = await flushTeam(port, client, teamId, teamRows);
        batches += result.batches;
        if (!result.ok) failed += 1;
      } catch (error) {
        failed += 1;
        report(`flush (${portCode(error)})`, error);
      }
    }
    return { kind: 'done', batches, failed };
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

  // A pass in `wait` ms, unless one is already due sooner.
  function schedule(wait: number): void {
    if (stopped) return;
    const at = deps.clock.now() + wait;
    if (timer !== null) {
      if (timerAt <= at) return;
      clearTimer(timer);
    }
    timerAt = at;
    timer = setTimer(() => {
      timer = null;
      timerAt = Number.POSITIVE_INFINITY;
      runPass();
    }, wait);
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
          const urgent = againUrgent;
          again = false;
          againUrgent = false;
          request(urgent);
        }
        // A team that backed off gets its pass when its wait ends, with no other ask needed.
        let wake = Number.POSITIVE_INFINITY;
        for (const { until } of backoff.values()) wake = Math.min(wake, until);
        if (Number.isFinite(wake)) schedule(Math.max(0, wake - deps.clock.now()));
      });
  }

  function request(urgent = false): void {
    if (urgent && running !== null) againUrgent = true;
    schedule(urgent ? 0 : Math.max(0, lastPassAt + FLUSH_GAP_MS - deps.clock.now()));
  }

  return {
    flushPass,
    request,
    async identityChanged(uid) {
      // Marked before the write, so a pass the uid change scheduled can't send the rows of the
      // identity before under the new one.
      moving = uid;
      const fresh: MetricsClient = { id: newClientId(), uid, seqByTeam: {} };
      await deps.db.put('meta', { key: CLIENT_KEY, value: fresh });
    },
    async moveTeam(teamId) {
      const target = deps.currentTeam?.() ?? null;
      if (target === null || target === teamId) return;
      await move((team) => team === teamId, target);
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      timerAt = Number.POSITIVE_INFINITY;
    },
  };
}
