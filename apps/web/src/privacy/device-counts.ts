// This browser's own facts for the privacy page (04-UI-SPEC §13 P2, §21 item 8; D-38): how many
// examples, tickets with their text, cloud checks and counts waiting to send this device holds, and
// the kind of session it last held, read from the app's own IndexedDB and never from Firebase (the
// page's chunk imports none, and starts no team plane). Read-only. It opens the database the way the
// app does, through openRatchetDb, so a first visit makes the same empty stores the Workspace would,
// reads, and closes the connection at once, so a later upgrade is never blocked by this page. Each
// count is read on its own: one that can't be read is null and leaves only its own cell "not
// available right now" (§19 E15).
import type { IDBPDatabase } from 'idb';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbJobQueue } from '../adapters/job-queue.ts';
import { readPending } from '../metrics/outbox.ts';
import { reportFailure } from '../platform/errors.ts';
import { AUTH_KIND_KEY, type AuthKind, parseAuthKind } from '../team/auth-session.ts';

// Counts waiting to send to the team: the reviewed tickets they cover (the dashboard's pending
// line says the same), and whether only later updates to counts already sent are waiting.
export type WaitingCounts = { reviewed: number; onlyLaterUpdates: boolean };

export type DeviceCounts = {
  // Every example in the bank, the excluded ones too (Settings' S3 counts the same).
  examples: number | null;
  // Tickets whose text is still on this device: not yet purged.
  tickets: number | null;
  // Checks waiting for the cloud: the cloud lane's queued jobs, as the strip counts them.
  checks: number | null;
  waiting: WaitingCounts | null;
};

async function attempt<T>(where: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    reportFailure(where, error);
    return null;
  }
}

// One row at a time: a ticket row carries its text and event log, and up to 500 are kept.
async function ticketsWithText(db: IDBPDatabase<RatchetDB>): Promise<number> {
  let count = 0;
  let cursor = await db.transaction('tickets', 'readonly').store.openCursor();
  while (cursor !== null) {
    if (cursor.value.purged !== true) count += 1;
    cursor = await cursor.continue();
  }
  return count;
}

async function checksWaiting(db: IDBPDatabase<RatchetDB>, now: number): Promise<number> {
  // counts() reads no clock but `now` and uses no randomness, so the queue's other seams are idle.
  const queue = createIdbJobQueue(db, { clock: { now: () => now }, rng: { next: () => 0 } });
  return (await queue.counts(now, 'cloud')).waiting;
}

export async function readDeviceCounts(
  db: IDBPDatabase<RatchetDB>,
  now = Date.now(),
): Promise<DeviceCounts> {
  const [examples, tickets, checks, waiting] = await Promise.all([
    attempt('example count', () => db.count('examples')),
    attempt('ticket count', () => ticketsWithText(db)),
    attempt('check count', () => checksWaiting(db, now)),
    attempt('waiting counts read', async () => {
      const { reviewed, onlyLaterUpdates } = await readPending(db);
      return { reviewed, onlyLaterUpdates };
    }),
  ]);
  return { examples, tickets, checks, waiting };
}

// The kind of session this browser last held (the team plane writes it to meta on each session
// change, plan 04-07), or null before any was recorded or when meta can't be read.
export async function readAuthKind(db: IDBPDatabase<RatchetDB>): Promise<AuthKind | null> {
  return await attempt('auth kind read', async () =>
    parseAuthKind((await db.get('meta', AUTH_KIND_KEY))?.value),
  );
}

export type DeviceFacts = { counts: DeviceCounts; authKind: AuthKind | null };

type Open = () => Promise<IDBPDatabase<RatchetDB>>;
const openApp: Open = () => openRatchetDb();

// Opens the app's database, reads what the page needs and closes it. Rejects when storage can't be
// opened.
async function withDatabase<T>(open: Open, read: (db: IDBPDatabase<RatchetDB>) => Promise<T>) {
  const db = await open();
  try {
    return await read(db);
  } finally {
    db.close();
  }
}

export function loadDeviceCounts(open: Open = openApp): Promise<DeviceCounts> {
  return withDatabase(open, (db) => readDeviceCounts(db));
}

export function loadDeviceFacts(open: Open = openApp): Promise<DeviceFacts> {
  return withDatabase(open, async (db) => {
    const [counts, authKind] = await Promise.all([readDeviceCounts(db), readAuthKind(db)]);
    return { counts, authKind };
  });
}
