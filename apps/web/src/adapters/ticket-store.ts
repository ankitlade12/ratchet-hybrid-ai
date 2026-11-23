import type { SendLogEntry, TicketEvent, TicketSnapshot, TicketStore } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { Surface } from '../platform/embed.ts';
import type { RatchetDB } from './idb-schema.ts';

// How a ticket arrived: pasted, picked from the samples, or handed over by the side panel.
export type TicketSource = { kind: 'paste' | 'sample' | 'handoff'; id?: string };

export type TicketRow = {
  id: string;
  createdAt: number;
  updatedAt: number;
  state: 'open' | 'finalized';
  text: string;
  source: TicketSource;
  routing: TicketSnapshot | null;
  nextSeq: number;
  events: TicketEvent[];
  sends: SendLogEntry[];
  purged: boolean;
};

export type NewTicket = { id: string; text: string; source: TicketSource; createdAt: number };

export type IdbTicketStore = TicketStore & {
  createTicket(ticket: NewTicket): Promise<TicketRow>;
  appendEvent(ticketId: string, event: TicketEvent): Promise<TicketEvent>;
  events(ticketId: string): Promise<TicketEvent[]>;
  ticket(ticketId: string): Promise<TicketRow | undefined>;
  setCurrent(surface: Surface, id: string | null): Promise<void>;
  current(surface: Surface): Promise<string | null>;
};

// RED stub (plan 03-05 Task 1): stores nothing.
export function createIdbTicketStore(
  _db: IDBPDatabase<RatchetDB>,
  _clock: { now(): number },
): IdbTicketStore {
  return {
    async appendSend() {},
    async sends() {
      return [];
    },
    async saveState() {},
    async loadState() {
      return undefined;
    },
    async createTicket(ticket) {
      return {
        ...ticket,
        updatedAt: ticket.createdAt,
        state: 'open',
        routing: null,
        nextSeq: 0,
        events: [],
        sends: [],
        purged: false,
      };
    },
    async appendEvent(_ticketId, event) {
      return event;
    },
    async events() {
      return [];
    },
    async ticket() {
      return undefined;
    },
    async setCurrent() {},
    async current() {
      return null;
    },
  };
}
