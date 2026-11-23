import type { SendLogEntry, TicketEvent, TicketSnapshot, TicketStore } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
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
};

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
  // Plan 03-10 (D-13): text retention.
  purge(ticketId: string): Promise<boolean>;
  retained(): Promise<string[]>;
  enforceCap(max: number): Promise<string[]>;
};

// What a write to a ticket the store doesn't hold throws. The send ledger is written ahead of each
// cloud request (Pattern 3), so a refused entry means the request never goes out.
export class TicketNotFound extends Error {
  constructor(ticketId: string) {
    super(`No ticket ${ticketId}`);
    this.name = 'TicketNotFound';
  }
}

export const CURRENT_PREFIX = 'current:';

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
        const stored: TicketEvent = { ...event, seq: row.nextSeq };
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
    async saveState(snapshot) {
      await change(snapshot.ticketId, (row) => {
        row.routing = snapshot;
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
    purge: async () => false,
    retained: async () => [],
    enforceCap: async () => [],
  };
}

// The schema types a tickets value loosely (idb-schema.ts); every row in it was written above.
function asRow(value: RatchetDB['tickets']['value'] | undefined): TicketRow | undefined {
  return value as TicketRow | undefined;
}
