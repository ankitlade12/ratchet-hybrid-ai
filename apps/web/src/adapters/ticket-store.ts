import {
  mergeSnapshot,
  type SendLogEntry,
  type TicketEvent,
  type TicketSnapshot,
  type TicketStore,
  type Tier,
} from '@ratchet/router';
import type { IDBPDatabase, IDBPTransaction } from 'idb';
import type { Surface } from '../platform/embed.ts';
import type { RatchetDB } from './idb-schema.ts';

// How a ticket arrived: pasted, picked from the samples, or handed over by the side panel.
export type TicketSource = { kind: 'paste' | 'sample' | 'handoff'; id?: string };

// One ticket on this device (D-13): its text, how it arrived, the router's routing snapshot, its
// TicketEvent log and its write-ahead send ledger. The record becomes on-device data that later
// plans read, so fields are only ever added (03-12 draftEdit, 03-13 localOnlySince and copies),
// never renamed, and never under a new schema version. `state` is the indexed string; the router's
// snapshot lives under `routing`.
export type TicketRow = {
  id: string;
  createdAt: number;
  updatedAt: number;
  state: 'open' | 'finalized';
  text: string;
  source: TicketSource;
  routing: TicketSnapshot | null;
  // The seq the next appended event gets: the log's own numbering, whatever the emitter said.
  nextSeq: number;
  events: TicketEvent[];
  sends: SendLogEntry[];
  purged: boolean;
  // Plan 03-13 (D-02, D-19, D-23): the agent's edit of the finished draft and when it was made (null
  // while the draft is as drafted), every Copy with its time and whether it counted, and when Local
  // only was turned on mid-ticket. Rows written before 03-13 lack them, so readers default them.
  draftEdit?: string | null;
  draftEditAt?: number | null;
  copies?: TicketCopy[];
  localOnlySince?: number | null;
  // Plan 04-01 (D-24): the team metrics' high-water mark, the last event seq and the number of
  // ledger entries already counted, moved only in the recorder's transaction. A new row starts at
  // -1 and 0; rows written before Phase 4 lack both, and are baselined, never counted.
  metricsSeq?: number;
  metricsSends?: number;
};

// One Copy of the ticket's draft (D-19, W12): when, and whether it finalized the ticket. From plan
// 04-01 (D-24) also numbers about the draft, never its text: the word edit ratio between the draft
// shown and what was copied, and the tier that drafted it.
export type TicketCopy = { at: number; counted: boolean; editRatio?: number; tier?: Tier | null };

export type NewTicket = { id: string; text: string; source: TicketSource; createdAt: number };

export type IdbTicketStore = TicketStore & {
  createTicket(ticket: NewTicket): Promise<TicketRow>;
  // Appends one event to the ticket's log and returns it as stored, numbered by the row.
  appendEvent(ticketId: string, event: TicketEvent): Promise<TicketEvent>;
  events(ticketId: string): Promise<TicketEvent[]>;
  ticket(ticketId: string): Promise<TicketRow | undefined>;
  // The surface's current ticket (D-02), kept in meta under current:<surface>.
  setCurrent(surface: Surface, id: string | null): Promise<void>;
  current(surface: Surface): Promise<string | null>;
  // The newest rows first, by createdAt, at most `limit`, without the given IDs.
  recent(limit: number, exceptIds: readonly string[]): Promise<TicketRow[]>;
  // Text retention (plan 03-10, D-13): blanks the ticket's text, the snapshot's routing and cleaned
  // text and its device prompt, and (plan 03-13) the draft's text: the agent's edit, the text of
  // every draft.delta and draft.done in the log and the snapshot's draft. It sets purged, only when
  // the row is finalized, has no jobs row and is current on no surface, all checked in the one
  // transaction that blanks it, and (T-03-48) no page shows it: `shown` holds the tickets the pages'
  // shown-ticket locks name, read just before. True when this call removed text; false, with
  // nothing changed, otherwise. The log's events, who drafted and when, the ledger, the labels and
  // Changed after review's items stay (D-24).
  purge(ticketId: string, shown?: ReadonlySet<string>): Promise<boolean>;
  // The finalized tickets whose text is still on this device, for the sweep at boot.
  retained(): Promise<string[]>;
  // Deletes the oldest finalized rows that no surface shows and no job needs until at most `max`
  // rows remain, and returns their IDs. An open row, a current one, one a page shows (`shown`) or
  // one with a jobs row stays.
  enforceCap(max: number, shown?: ReadonlySet<string>): Promise<string[]>;
  // Plan 03-13 (D-02): keeps the agent's edit of the draft and when it was made; null clears it.
  saveDraftEdit(ticketId: string, text: string | null, at: number): Promise<void>;
  // Plan 03-13 (D-19, D-24): appends one Copy to the row's history.
  recordCopy(ticketId: string, copy: TicketCopy): Promise<void>;
  // Plan 03-13 (D-23): when Local only was turned on mid-ticket; the first time stays, and the
  // snapshot is Local only from then on.
  setLocalOnlySince(ticketId: string, at: number): Promise<void>;
};

// The one transaction retention runs in: the row, its jobs and the surfaces' current tickets.
type RetentionTx = IDBPTransaction<RatchetDB, ('tickets' | 'jobs' | 'meta')[], 'readwrite'>;

// What a write to a ticket the store doesn't hold throws. The send ledger is written ahead of each
// cloud request (Pattern 3), so a refused entry means the request never goes out.
export class TicketNotFound extends Error {
  constructor(ticketId: string) {
    super(`No ticket ${ticketId}`);
    this.name = 'TicketNotFound';
  }
}

export const CURRENT_PREFIX = 'current:';

// Adjacent draft.delta appends this close to the stored piece's start are stored as one (03-13).
export const DELTA_WINDOW_MS = 250;

export function createIdbTicketStore(
  db: IDBPDatabase<RatchetDB>,
  clock: { now(): number },
): IdbTicketStore {
  // One readwrite transaction per change, awaiting only IndexedDB requests inside it (Anti-Pattern
  // 6): several contexts write to one row, and IndexedDB runs overlapping transactions one at a
  // time, so a read-modify-write here never loses another context's change.
  async function change<T>(ticketId: string, edit: (row: TicketRow) => T): Promise<T> {
    const tx = db.transaction('tickets', 'readwrite');
    // Observe aborts at once, including one caused by a failed request.
    void tx.done.catch(() => {});
    try {
      const row = asRow(await tx.store.get(ticketId));
      if (row === undefined) throw new TicketNotFound(ticketId);
      const result = edit(row);
      row.updatedAt = clock.now();
      await tx.store.put(row);
      await tx.done;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* Already aborted or complete. */
      }
      throw error;
    }
  }

  async function read(ticketId: string): Promise<TicketRow | undefined> {
    const tx = db.transaction('tickets', 'readonly');
    void tx.done.catch(() => {});
    return asRow(await tx.store.get(ticketId));
  }

  return {
    async createTicket(ticket) {
      const row: TicketRow = {
        id: ticket.id,
        createdAt: ticket.createdAt,
        updatedAt: ticket.createdAt,
        state: 'open',
        text: ticket.text,
        source: { ...ticket.source },
        routing: null,
        nextSeq: 0,
        events: [],
        sends: [],
        purged: false,
        draftEdit: null,
        draftEditAt: null,
        copies: [],
        localOnlySince: null,
        metricsSeq: -1,
        metricsSends: 0,
      };
      const tx = db.transaction('tickets', 'readwrite');
      void tx.done.catch(() => {});
      // add, not put: a ticket ID is created once.
      await tx.store.add(row);
      await tx.done;
      return row;
    },
    async appendEvent(ticketId, event) {
      if (event.ticketId !== ticketId)
        throw new TypeError('appendEvent: the event names another ticket');
      return change(ticketId, (row) => {
        // A purged row takes no text back (code review CR-02): a draft still streaming when the
        // purge ran lands with its text blank.
        const incoming = row.purged ? withoutDraftText(event) : event;
        // A draft streams in many small pieces (plan 03-13): a piece that follows another within
        // DELTA_WINDOW_MS of that one's start joins it, so the log keeps about four a second.
        const last = row.events.at(-1);
        if (
          incoming.type === 'draft.delta' &&
          last?.type === 'draft.delta' &&
          incoming.at >= last.at &&
          incoming.at - last.at < DELTA_WINDOW_MS
        ) {
          const joined: TicketEvent = { ...last, text: last.text + incoming.text };
          row.events[row.events.length - 1] = joined;
          return joined;
        }
        const stored: TicketEvent = { ...incoming, seq: row.nextSeq };
        row.nextSeq += 1;
        row.events.push(stored);
        if (stored.type === 'finalized') row.state = 'finalized';
        return stored;
      });
    },
    async events(ticketId) {
      return (await read(ticketId))?.events ?? [];
    },
    ticket: read,
    async appendSend(entry) {
      await change(entry.ticketId, (row) => {
        row.sends.push({ ...entry });
      });
    },
    async sends(ticketId) {
      return (await read(ticketId))?.sends ?? [];
    },
    // A context whose router held the ticket from before never moves it back a revision or turns
    // Local only off, its row's Local only time included (code review CR-01). A purged row takes no
    // text back (CR-02): a draft or Nano sample still running when the purge ran saves blank.
    async saveState(snapshot) {
      await change(snapshot.ticketId, (row) => {
        const routing = mergeSnapshot(row.routing, snapshot, (row.localOnlySince ?? null) !== null);
        row.routing = row.purged ? withoutText(routing) : routing;
        if (snapshot.finalized) row.state = 'finalized';
      });
    },
    async loadState(ticketId) {
      return (await read(ticketId))?.routing ?? undefined;
    },
    async setCurrent(surface, id) {
      const key = CURRENT_PREFIX + surface;
      if (id === null) await db.delete('meta', key);
      else await db.put('meta', { key, value: id });
    },
    async current(surface) {
      const value = (await db.get('meta', CURRENT_PREFIX + surface))?.value;
      return typeof value === 'string' ? value : null;
    },
    // Walks the createdAt index from the newest row, in one read transaction.
    async recent(limit, exceptIds) {
      if (limit <= 0) return [];
      const skip = new Set(exceptIds);
      const tx = db.transaction('tickets', 'readonly');
      void tx.done.catch(() => {});
      const rows: TicketRow[] = [];
      let cursor = await tx.store.index('createdAt').openCursor(null, 'prev');
      while (cursor !== null && rows.length < limit) {
        const row = asRow(cursor.value);
        if (row !== undefined && !skip.has(row.id)) rows.push(row);
        cursor = await cursor.continue();
      }
      return rows;
    },
    async purge(ticketId, shown) {
      const tx: RetentionTx = db.transaction(['tickets', 'jobs', 'meta'], 'readwrite');
      void tx.done.catch(() => {});
      const tickets = tx.objectStore('tickets');
      const row = asRow(await tickets.get(ticketId));
      const removable =
        row !== undefined &&
        row.state === 'finalized' &&
        keepsText(row) &&
        shown?.has(ticketId) !== true &&
        (await tx.objectStore('jobs').index('ticketId').count(ticketId)) === 0 &&
        !(await currentIds(tx)).has(ticketId);
      if (removable) await tickets.put({ ...blanked(row), updatedAt: clock.now() });
      await tx.done;
      return removable;
    },
    async retained() {
      const tx = db.transaction('tickets', 'readonly');
      void tx.done.catch(() => {});
      const ids: string[] = [];
      let cursor = await tx.store.index('state').openCursor('finalized');
      while (cursor !== null) {
        const row = asRow(cursor.value);
        if (row !== undefined && keepsText(row)) ids.push(row.id);
        cursor = await cursor.continue();
      }
      return ids;
    },
    // Walks the createdAt index from the oldest row, in one transaction with the checks.
    async enforceCap(max, shown) {
      const tx: RetentionTx = db.transaction(['tickets', 'jobs', 'meta'], 'readwrite');
      void tx.done.catch(() => {});
      const tickets = tx.objectStore('tickets');
      let excess = (await tickets.count()) - Math.max(0, max);
      const removed: string[] = [];
      if (excess > 0) {
        const current = await currentIds(tx);
        const jobs = tx.objectStore('jobs').index('ticketId');
        let cursor = await tickets.index('createdAt').openCursor();
        while (cursor !== null && excess > 0) {
          const row = asRow(cursor.value);
          if (
            row !== undefined &&
            row.state === 'finalized' &&
            !current.has(row.id) &&
            shown?.has(row.id) !== true &&
            (await jobs.count(row.id)) === 0
          ) {
            await cursor.delete();
            removed.push(row.id);
            excess -= 1;
          }
          cursor = await cursor.continue();
        }
      }
      await tx.done;
      return removed;
    },
    async setLocalOnlySince(ticketId, at) {
      await change(ticketId, (row) => {
        row.localOnlySince ??= at;
        // The snapshot reads Local only from now on, whichever context saved it last (CR-01), so
        // every reader of it (the router, the claim) sees one flag.
        if (row.routing !== null) row.routing = mergeSnapshot(row.routing, row.routing, true);
      });
    },
    async recordCopy(ticketId, copy) {
      await change(ticketId, (row) => {
        row.copies = [...(row.copies ?? []), copyRecord(copy)];
      });
    },
    async saveDraftEdit(ticketId, text, at) {
      await change(ticketId, (row) => {
        // A purged row keeps no edit of the draft whose text it lost (CR-02).
        const kept = row.purged ? null : text;
        row.draftEdit = kept;
        row.draftEditAt = kept === null ? null : at;
      });
    },
  };
}

// A Copy as the row keeps it: its time, whether it counted, and the draft's numbers when given (a
// finite ratio of at least 0 and the tier), never any text.
function copyRecord(copy: TicketCopy): TicketCopy {
  const record: TicketCopy = { at: copy.at, counted: copy.counted };
  if (
    typeof copy.editRatio === 'number' &&
    Number.isFinite(copy.editRatio) &&
    copy.editRatio >= 0
  ) {
    record.editRatio = copy.editRatio;
  }
  if (copy.tier === 'device' || copy.tier === 'cloud' || copy.tier === null)
    record.tier = copy.tier;
  return record;
}

// The tickets the surfaces show now (meta current:<surface>, D-02): never purged or evicted.
async function currentIds(tx: RetentionTx): Promise<Set<string>> {
  const ids = new Set<string>();
  const range = IDBKeyRange.bound(CURRENT_PREFIX, `${CURRENT_PREFIX}\uffff`);
  let cursor = await tx.objectStore('meta').openCursor(range);
  while (cursor !== null) {
    const value = cursor.value.value;
    if (typeof value === 'string') ids.add(value);
    cursor = await cursor.continue();
  }
  return ids;
}

// Whether the row still holds ticket text, or text made from it (D-13): the draft and the agent's
// edit of it included (plan 03-13), so a row an earlier purge left with its draft text is swept too.
function keepsText(row: TicketRow): boolean {
  const routing = row.routing;
  return (
    row.text !== '' ||
    (typeof row.draftEdit === 'string' && row.draftEdit !== '') ||
    row.events.some((event) => draftText(event) !== null && draftText(event) !== '') ||
    (routing !== null &&
      (routing.input.text !== '' ||
        routing.cleaned !== '' ||
        (routing.devicePrompt !== undefined && routing.devicePrompt !== '') ||
        (routing.draft !== undefined && routing.draft.text !== '')))
  );
}

// The draft text an event carries, or null for an event that carries none.
function draftText(event: TicketEvent): string | null {
  return event.type === 'draft.delta' || event.type === 'draft.done' ? event.text : null;
}

// The event with any draft text it carries blanked; who drafted, why and when stay.
function withoutDraftText(event: TicketEvent): TicketEvent {
  return event.type === 'draft.delta' || event.type === 'draft.done'
    ? { ...event, text: '' }
    : event;
}

// The snapshot without the ticket's text and the text made from it: the input's text, the cleaned
// text, the device prompt and the draft's text. Its labels and the draft's tier and times stay.
function withoutText(routing: TicketSnapshot): TicketSnapshot {
  return {
    ...routing,
    input: { ...routing.input, text: '' },
    cleaned: '',
    ...(routing.devicePrompt === undefined ? {} : { devicePrompt: '' }),
    ...(routing.draft === undefined ? {} : { draft: { ...routing.draft, text: '' } }),
  };
}

// The row without the ticket's text and the text made from it, the draft's included; its labels,
// log, ledger and who drafted it, why and when stay.
function blanked(row: TicketRow): TicketRow {
  return {
    ...row,
    text: '',
    events: row.events.map(withoutDraftText),
    routing: row.routing === null ? null : withoutText(row.routing),
    draftEdit: null,
    draftEditAt: null,
    purged: true,
  };
}

// The schema types a tickets value loosely (idb-schema.ts); every row in it was written above.
function asRow(value: RatchetDB['tickets']['value'] | undefined): TicketRow | undefined {
  return value as TicketRow | undefined;
}
