import type { BankEntry, FieldGroup, TrustState } from '@ratchet/router';
import { type DBSchema, openDB } from 'idb';

export const DB_NAME = 'ratchet';
export const DB_VERSION = 1;

export interface RatchetDB extends DBSchema {
  meta: { key: string; value: { key: string; value: unknown } };
  examples: {
    key: string;
    value: BankEntry;
    indexes: { ticketId: string; task_category: [string, string] };
  };
  trust: {
    key: [FieldGroup, string];
    value: { fieldGroup: FieldGroup; versionKey: string; state: TrustState };
  };
  tickets: {
    key: string;
    value: { id: string; createdAt: number; state: string; [key: string]: unknown };
    indexes: { createdAt: number; state: string };
  };
  jobs: {
    key: string;
    value: {
      id: string;
      ticketId: string;
      state: string;
      notBefore: number;
      [key: string]: unknown;
    };
    indexes: { state_notBefore: [string, number]; ticketId: string };
  };
  outbox: {
    key: [string, string];
    value: { teamId: string; hourKey: string; [key: string]: unknown };
  };
}

export function openRatchetDb(
  name = DB_NAME,
  handlers: { blocked?: () => void; blocking?: () => void } = {},
) {
  return openDB<RatchetDB>(name, DB_VERSION, {
    ...handlers,
    upgrade(db) {
      db.createObjectStore('meta', { keyPath: 'key' });
      const examples = db.createObjectStore('examples', { keyPath: 'id' });
      examples.createIndex('ticketId', 'ticketId', { unique: true });
      examples.createIndex('task_category', ['task', 'output.category']);
      // Booleans are not IDB keys: excluded entries are filtered by the retrieval index.
      db.createObjectStore('trust', { keyPath: ['fieldGroup', 'versionKey'] });
      const tickets = db.createObjectStore('tickets', { keyPath: 'id' });
      tickets.createIndex('createdAt', 'createdAt');
      tickets.createIndex('state', 'state');
      const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
      jobs.createIndex('state_notBefore', ['state', 'notBefore']);
      jobs.createIndex('ticketId', 'ticketId');
      db.createObjectStore('outbox', { keyPath: ['teamId', 'hourKey'] });
    },
  });
}
