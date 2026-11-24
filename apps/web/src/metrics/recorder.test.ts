import {
  hourKey,
  type SendLogEntry,
  type TicketEvent,
  type TicketEventBody,
  type TriageAnswer,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { openRatchetDb, type RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbTicketStore, type TicketRow } from '../adapters/ticket-store.ts';
import { TEAM_CURRENT_KEY } from '../team/team-service.ts';
import { asOutboxRow, UNASSIGNED_TEAM } from './outbox.ts';
import { recordTicket } from './recorder.ts';

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database() {
  const name = `recorder-${crypto.randomUUID()}`;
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

const UID = 'anonUser00000000000000000001';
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
const START = Date.UTC(2026, 10, 22, 14, 10);

// A cloud-answered ticket, its draft copied after the dwell, written as the runtime writes it.
const BODIES: [number, TicketEventBody][] = [
  [0, { type: 'received', localOnly: false, online: true, chars: 412 }],
  [5, { type: 'routed', route: 'cloud', reasons: ['bank_too_small'] }],
  [6, { type: 'cloud.send', kind: 'triage', promptHash: 'p1' }],
  [1_700, { type: 'cloud.field', key: 'category', value: 'damaged_item' }],
  [2_000, { type: 'cloud.done', kind: 'triage', latencyMs: 2_000 }],
  [
    2_001,
    {
      type: 'answer',
      source: 'in_cloud',
      verified: true,
      route: 'cloud',
      answer: LABEL,
      urgencyState: 'as_answered',
    },
  ],
  [2_400, { type: 'draft.started', tier: 'cloud', reason: 'auto', promptHash: 'd1' }],
  [
    2_900,
    {
      type: 'draft.done',
      tier: 'cloud',
      text: 'Hi there, sorry about the kettle.',
      latencyMs: 500,
    },
  ],
];
const FINALIZED: [number, TicketEventBody] = [
  9_000,
  { type: 'finalized', reason: 'copied', label: LABEL },
];

async function writeTicket(db: IDBPDatabase<RatchetDB>, id: string, finalized = true) {
  const tickets = createIdbTicketStore(db, { now: () => START });
  await tickets.createTicket({
    id,
    text: 'Kettle arrived broken',
    source: { kind: 'sample' },
    createdAt: START,
  });
  for (const [offset, body] of finalized ? [...BODIES, FINALIZED] : BODIES) {
    const event = { v: 1, ticketId: id, seq: 0, at: START + offset, ...body } as TicketEvent;
    await tickets.appendEvent(id, event);
  }
  const send: SendLogEntry = { ticketId: id, kind: 'triage', at: START + 6, promptHash: 'p1' };
  await tickets.appendSend(send);
  await tickets.recordCopy(id, { at: START + 9_000, counted: true, editRatio: 0, tier: 'cloud' });
  return tickets;
}

async function setTeam(db: IDBPDatabase<RatchetDB>, teamId: string) {
  await db.put('meta', {
    key: TEAM_CURRENT_KEY,
    value: { uid: UID, teamId, name: 'Sandbox', sandbox: true, role: 'lead', since: 0 },
  });
}

async function outbox(db: IDBPDatabase<RatchetDB>) {
  return (await db.getAll('outbox')).map(asOutboxRow);
}

const HOUR = hourKey(START + 9_000);

describe('recordTicket', () => {
  test('a ticket finalized by a Copy adds one reviewed ticket to its team’s hour and moves its marker', async () => {
    const db = await database();
    const tickets = await writeTicket(db, 'T1');
    await setTeam(db, UID);
    expect(await recordTicket(db, 'T1', deps)).toBe('counted');
    const [row, ...more] = await outbox(db);
    expect(more).toEqual([]);
    expect(row?.teamId).toBe(UID);
    expect(row?.hourKey).toBe(HOUR);
    expect(row?.hours.reviewed).toBe(1);
    expect(row?.hourDetail.latCloud1).toBe(1);
    const stored = (await tickets.ticket('T1')) as TicketRow;
    expect(stored.metricsSeq).toBe(BODIES.length);
    expect(stored.metricsSends).toBe(1);
  });

  test('recording the same ticket again, after any number of commits, adds nothing', async () => {
    const db = await database();
    await writeTicket(db, 'T1');
    await setTeam(db, UID);
    await recordTicket(db, 'T1', deps);
    expect(await recordTicket(db, 'T1', deps)).toBe('unchanged');
    expect(await recordTicket(db, 'T1', deps)).toBe('unchanged');
    expect((await outbox(db))[0]?.hours.reviewed).toBe(1);
  });

  test('two contexts recording one ticket at once count it once', async () => {
    const db = await database();
    await writeTicket(db, 'T1');
    await setTeam(db, UID);
    const other = await openRatchetDb([...names].at(-1));
    connections.push(other);
    const outcomes = await Promise.all([
      recordTicket(db, 'T1', deps),
      recordTicket(other, 'T1', deps),
    ]);
    expect(outcomes.sort()).toEqual(['counted', 'unchanged']);
    expect((await outbox(db))[0]?.hours.reviewed).toBe(1);
  });

  test('a ticket nobody reviewed records nothing and keeps its marker at -1', async () => {
    const db = await database();
    const tickets = await writeTicket(db, 'T1', false);
    await setTeam(db, UID);
    expect(await recordTicket(db, 'T1', deps)).toBe('not-reviewed');
    expect(await outbox(db)).toEqual([]);
    expect(((await tickets.ticket('T1')) as TicketRow).metricsSeq).toBe(-1);
  });

  test('before this device knows a team, the counts wait under the unassigned key', async () => {
    const db = await database();
    await writeTicket(db, 'T1');
    await recordTicket(db, 'T1', deps);
    expect((await outbox(db))[0]?.teamId).toBe(UNASSIGNED_TEAM);
  });

  test('a ticket reviewed before Phase 4 is baselined at its log’s end, never counted', async () => {
    const db = await database();
    await writeTicket(db, 'T1');
    await setTeam(db, UID);
    const row = (await db.get('tickets', 'T1')) as TicketRow;
    const { metricsSeq: _seq, metricsSends: _sends, ...old } = row;
    await db.put('tickets', old);
    expect(await recordTicket(db, 'T1', deps)).toBe('baselined');
    expect(await recordTicket(db, 'T1', deps)).toBe('unchanged');
    expect(await outbox(db)).toEqual([]);
    expect(((await db.get('tickets', 'T1')) as TicketRow).metricsSeq).toBe(BODIES.length);
  });

  test('the marker and the outbox move in one transaction: a failed row write leaves both as they were', async () => {
    const db = await database();
    await writeTicket(db, 'T1');
    await setTeam(db, UID);
    // The ticket row's write fails after the outbox write was made in the same transaction.
    const failing = new Proxy(db, {
      get(target, key) {
        if (key !== 'transaction') return Reflect.get(target, key, target);
        return (...args: Parameters<typeof target.transaction>) => {
          const tx = target.transaction(...args);
          return new Proxy(tx, {
            get(t, k) {
              if (k !== 'objectStore') {
                const value = Reflect.get(t, k, t);
                return typeof value === 'function' ? value.bind(t) : value;
              }
              return (name: 'tickets' | 'outbox' | 'meta') => {
                const store = t.objectStore(name);
                if (name !== 'tickets') return store;
                return new Proxy(store, {
                  get(s, p) {
                    if (p === 'put')
                      return () =>
                        Promise.reject(new DOMException('refused', 'QuotaExceededError'));
                    const value = Reflect.get(s, p, s);
                    return typeof value === 'function' ? value.bind(s) : value;
                  },
                });
              };
            },
          });
        };
      },
    });
    await expect(recordTicket(failing, 'T1', deps)).rejects.toThrow();
    expect(await outbox(db)).toEqual([]);
    expect(((await db.get('tickets', 'T1')) as TicketRow).metricsSeq).toBe(-1);
    // Once the write goes through, the ticket counts, once.
    expect(await recordTicket(db, 'T1', deps)).toBe('counted');
    expect((await outbox(db))[0]?.hours.reviewed).toBe(1);
  });
});
