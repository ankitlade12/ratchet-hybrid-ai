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
    value: { id: string; ticketId: string; state: string; notBefore: number; [key: string]: unknown };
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
  return openDB<RatchetDB>(name, DB_VERSION, handlers);
}
