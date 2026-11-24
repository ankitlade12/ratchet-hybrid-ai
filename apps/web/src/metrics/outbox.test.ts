import {
  hourKey,
  hourStartMs,
  type TicketEvent,
  type TicketEventBody,
  type TriageAnswer,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTicketStore } from '../adapters/ticket-store.ts';
import { TEAM_CURRENT_KEY } from '../team/team-service.ts';
import {
  asOutboxRow,
  assignUnassigned,
  DROPPED_KEY,
  dropRow,
  emptyRow,
  moveRows,
  type OutboxRow,
  readPending,
  rowTooOld,
  UNASSIGNED_TEAM,
} from './outbox.ts';
import { type RecordedRow, recordTicket } from './recorder.ts';

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database() {
  const name = `outbox-${crypto.randomUUID()}`;
  names.add(name);
  const db = await openRatchetDb(name);
  connections.push(db);
  return db;
}
afterEach(async () => {
  for (const db of connections.splice(0)) db.close();
  for (const name of names) await deleteDB(name);
  names.clear();
});

const UID = 'q7Lr2VxN9pTb4KcW8mJd3HsZ6fYg';
const TEAM = 'TeamAutoId0000000001';
const SANDBOX = UID;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 23, 12, 20);
const deps = { policy: () => ({ draftHeavyEditRatio: 0.3, cloudModelId: 'gemini-3.8-flash' }) };
const LABEL: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
};

async function putRow(
  db: IDBPDatabase<RatchetDB>,
  teamId: string,
  hour: string,
  edit: (row: OutboxRow) => void,
) {
  const row = emptyRow(teamId, hour);
  edit(row);
  await db.put('outbox', row);
}

async function rows(db: IDBPDatabase<RatchetDB>) {
  return (await db.getAll('outbox')).map(asOutboxRow);
}

async function setTeam(db: IDBPDatabase<RatchetDB>, teamId: string) {
  await db.put('meta', {
    key: TEAM_CURRENT_KEY,
    value: {
      uid: UID,
      teamId,
      name: 'Northwind',
      sandbox: teamId === UID,
      role: 'agent',
      since: 0,
    },
  });
}

// A verified local answer the agent confirmed at `at`, recorded after every commit.
async function reviewLocal(db: IDBPDatabase<RatchetDB>, id: string, at: number) {
  const tickets = createIdbTicketStore(db, { now: () => at });
  await tickets.createTicket({
    id,
    text: 'Kettle cracked',
    source: { kind: 'paste' },
    createdAt: at,
  });
  const bodies: [number, TicketEventBody][] = [
    [-9_000, { type: 'received', localOnly: false, online: false, chars: 600 }],
    [-8_000, { type: 'routed', route: 'local', reasons: [] }],
    [-4_000, { type: 'device.field', key: 'category', value: 'damaged_item' }],
    [
      -3_999,
      {
        type: 'answer',
        source: 'on_device',
        verified: true,
        route: 'local',
        answer: LABEL,
        urgencyState: 'high_check_pending',
      },
    ],
    [0, { type: 'finalized', reason: 'confirmed', label: { ...LABEL, urgency: 'high' } }],
    [1, { type: 'urgency.state', state: 'agent_confirmed' }],
  ];
  for (const [offset, body] of bodies) {
    await tickets.appendEvent(id, {
      v: 1,
      ticketId: id,
      seq: 0,
      at: at + offset,
      ...body,
    } as TicketEvent);
    await recordTicket(db, id, deps);
  }
  return tickets;
}

describe('the unassigned re-key (D-27, the offline-first path)', () => {
  test('rows recorded before any team move to the first current team, and their tickets’ review team with them, in one transaction', async () => {
    const db = await database();
    const at = NOW - 3_600_000;
    await reviewLocal(db, 'OFF', at);
    await reviewLocal(db, 'OFF2', at + 60_000);
    // The team already has a row in that hour: the moved counts add to it.
    await putRow(db, TEAM, hourKey(at), (row) => {
      row.hours.reviewed = 1;
      row.hours.neverSent = 1;
    });
    expect(((await db.get('tickets', 'OFF')) as RecordedRow).metricsTeam).toBe(UNASSIGNED_TEAM);
    expect(await assignUnassigned(db, TEAM)).toBe(1);
    const all = await rows(db);
    expect(all).toHaveLength(1);
    expect(all[0]?.teamId).toBe(TEAM);
    expect(all[0]?.hours).toMatchObject({ reviewed: 3, neverSent: 3, byNanoV: 2 });
    for (const id of ['OFF', 'OFF2'])
      expect(((await db.get('tickets', id)) as RecordedRow).metricsTeam).toBe(TEAM);
    // Nothing left to move.
    expect(await assignUnassigned(db, TEAM)).toBe(0);
  });

  test('a ticket reviewed offline before any team whose text leaves after the re-key adds afterSent to the first team’s review hour', async () => {
    const db = await database();
    const at = NOW - 3_600_000;
    const tickets = await reviewLocal(db, 'OFF', at);
    await assignUnassigned(db, TEAM);
    await setTeam(db, TEAM);
    // The queued urgency check runs on reconnect.
    const sentAt = NOW;
    await tickets.appendSend({ ticketId: 'OFF', kind: 'cue', at: sentAt, promptHash: 'h' });
    await tickets.appendEvent('OFF', {
      v: 1,
      ticketId: 'OFF',
      seq: 0,
      at: sentAt,
      type: 'cloud.send',
      kind: 'cue',
      promptHash: 'h',
    } as TicketEvent);
    await recordTicket(db, 'OFF', deps);
    const review = (await rows(db)).find((row) => row?.hourKey === hourKey(at));
    expect(review?.teamId).toBe(TEAM);
    expect(review?.hours).toMatchObject({ reviewed: 1, neverSent: 1, afterSent: 1 });
    expect((await rows(db)).every((row) => row?.teamId === TEAM)).toBe(true);
  });
});

describe('moving rows to another team (D-03, D-14)', () => {
  test('a moved row carries at most its own neverSent of afterSent, and the move reports the excess', async () => {
    const db = await database();
    const hour = hourKey(NOW);
    // Reviews already flushed to TEAM; only their later sends wait here.
    await putRow(db, TEAM, hour, (row) => {
      row.hours.afterSent = 2;
      row.hours.callShadow = 2;
    });
    await putRow(db, TEAM, hourKey(NOW - 3_600_000), (row) => {
      row.hours.reviewed = 1;
      row.hours.neverSent = 1;
      row.hours.afterSent = 1;
    });
    const result = await moveRows(db, (teamId) => teamId === TEAM, SANDBOX);
    expect(result).toEqual({ moved: 2, afterSentDropped: 2, unconfirmed: 0 });
    const moved = await rows(db);
    expect(moved.every((row) => row?.teamId === SANDBOX)).toBe(true);
    expect(moved.find((row) => row?.hourKey === hour)?.hours).toMatchObject({
      afterSent: 0,
      callShadow: 2,
    });
    expect(moved.find((row) => row?.hourKey !== hour)?.hours).toMatchObject({
      reviewed: 1,
      neverSent: 1,
      afterSent: 1,
    });
  });

  test('a batch on its way when the row moves counts as sent, so it can never land twice', async () => {
    const db = await database();
    const hour = hourKey(NOW);
    await putRow(db, TEAM, hour, (row) => {
      row.hours.reviewed = 3;
      row.hours.neverSent = 3;
      row.inflight = {
        teamId: TEAM,
        part: 'hours',
        seq: 4,
        sent: { reviewed: 2, neverSent: 2 },
      };
    });
    await putRow(db, SANDBOX, hour, (row) => {
      row.hours.reviewed = 1;
    });
    expect(await moveRows(db, (teamId) => teamId !== SANDBOX, SANDBOX)).toEqual({
      moved: 1,
      afterSentDropped: 0,
      unconfirmed: 1,
    });
    const [only, ...none] = await rows(db);
    expect(none).toEqual([]);
    expect(only?.teamId).toBe(SANDBOX);
    expect(only?.hours).toMatchObject({ reviewed: 2, neverSent: 1 });
    expect(only?.inflight).toBeNull();
  });

  test('rows of the target and unassigned rows stay where they are', async () => {
    const db = await database();
    await putRow(db, SANDBOX, hourKey(NOW), (row) => {
      row.hours.reviewed = 1;
    });
    await putRow(db, UNASSIGNED_TEAM, hourKey(NOW), (row) => {
      row.hours.reviewed = 1;
    });
    expect(await moveRows(db, (teamId) => teamId !== TEAM, TEAM)).toMatchObject({ moved: 1 });
    expect((await rows(db)).map((row) => row?.teamId).sort()).toEqual([TEAM, UNASSIGNED_TEAM]);
  });
});

describe('age (D-18, Pitfall 2)', () => {
  test('an hour that ended more than 29 days ago is too old; one 29 days back is not', () => {
    expect(rowTooOld(hourKey(NOW - 29 * DAY), NOW)).toBe(false);
    expect(rowTooOld(hourKey(NOW - 30 * DAY), NOW)).toBe(true);
    expect(rowTooOld(hourKey(NOW), NOW)).toBe(false);
    // The last hour that may still flush ends just after the line; the hour before it doesn't.
    const line = NOW - 29 * DAY;
    expect(rowTooOld(hourKey(line), NOW)).toBe(false);
    expect(rowTooOld(hourKey(line - 3_600_000), NOW)).toBe(true);
    // A key that is no real hour can never flush.
    expect(rowTooOld('2026023012', NOW)).toBe(true);
  });

  test('dropping a row deletes it and adds to the dropped count', async () => {
    const db = await database();
    const old = hourKey(NOW - 30 * DAY);
    await putRow(db, TEAM, old, (row) => {
      row.hours.reviewed = 1;
    });
    expect(await dropRow(db, [TEAM, old])).toBe(true);
    expect(await dropRow(db, [TEAM, old])).toBe(false);
    expect(await rows(db)).toEqual([]);
    expect((await db.get('meta', DROPPED_KEY))?.value).toBe(1);
  });
});

describe('readPending (UI-SPEC §21 item 7)', () => {
  test('two unsent reviewed tickets and one later update read as 2 reviewed, the oldest hour’s start, and the dropped count', async () => {
    const db = await database();
    const early = hourKey(NOW - 5 * 3_600_000);
    await putRow(db, TEAM, early, (row) => {
      row.hours.reviewed = 1;
    });
    await putRow(db, TEAM, hourKey(NOW), (row) => {
      row.hours.reviewed = 1;
    });
    await putRow(db, TEAM, hourKey(NOW - 3_600_000), (row) => {
      row.hours.afterSent = 1;
    });
    await db.put('meta', { key: DROPPED_KEY, value: 2 });
    expect(await readPending(db)).toEqual({
      reviewed: 2,
      onlyLaterUpdates: false,
      oldestAt: hourStartMs(early),
      dropped: 2,
    });
  });

  test('only later updates waiting read as such; nothing waiting reads as nothing', async () => {
    const db = await database();
    expect(await readPending(db)).toEqual({
      reviewed: 0,
      onlyLaterUpdates: false,
      oldestAt: null,
      dropped: 0,
    });
    await putRow(db, TEAM, hourKey(NOW), (row) => {
      row.hourDetail.drCopiedCloud = 1;
    });
    expect(await readPending(db)).toMatchObject({ reviewed: 0, onlyLaterUpdates: true });
  });
});
