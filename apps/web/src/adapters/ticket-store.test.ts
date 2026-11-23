import {
  createMemoryTicketStore,
  LAB_POLICY,
  type SendLogEntry,
  type TicketEvent,
  type TicketSnapshot,
  type TicketStore,
} from '@ratchet/router';
import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, test } from 'vitest';
import { openRatchetDb, type RatchetDB } from './idb-schema.ts';
import { createIdbTicketStore, type NewTicket } from './ticket-store.ts';

const connections: IDBPDatabase<RatchetDB>[] = [];
const names = new Set<string>();
async function database(name = `tickets-${crypto.randomUUID()}`) {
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

const clock = { now: () => 5_000 };

function ticket(id = 'T1'): NewTicket {
  return {
    id,
    text: 'Coat too small\nHi, the coat I ordered is too small.\nCan I swap it?',
    source: { kind: 'paste' },
    createdAt: 1_000,
  };
}

// A router event as the emitter stamps it: its own seq is advisory (research P2).
function event(ticketId: string, seq: number, at = 2_000 + seq): TicketEvent {
  return { v: 1, ticketId, seq, at, type: 'device.started', promptHash: `h${seq}`, examples: 0 };
}

function snapshot(ticketId = 'T1', finalized = false): TicketSnapshot {
  return {
    stateVersion: 1,
    ticketId,
    revision: 1,
    input: { ticketId, text: ticket(ticketId).text, localOnly: false, online: true },
    cleaned: 'Coat too small',
    flagged: false,
    exampleIds: ['seed-1'],
    vote: 'wrong_item',
    gate1: { pass: false, reasons: ['trust_low'] },
    gate2: { pass: true, reasons: [], voteAgreed: true },
    gate3: { pass: true, reasons: [], answer: null },
    deviceAnswer: null,
    sampleStatus: 'completed',
    deviceCategory: 'wrong_item',
    answerAt: 3_000,
    source: 'in_cloud',
    policy: { ...LAB_POLICY },
    shown: null,
    urgencyState: 'as_answered',
    finalized,
    trustAtRouting: { bound: 0.1, n: 0, agree: 0, demoted: [] },
  };
}

describe('the IndexedDB ticket store (D-13)', () => {
  test('a new ticket is an open row with an empty log, read back as written', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    expect(await store.ticket('T1')).toEqual({
      ...ticket(),
      updatedAt: 1_000,
      state: 'open',
      routing: null,
      nextSeq: 0,
      events: [],
      sends: [],
      purged: false,
    });
    expect(await store.events('T1')).toEqual([]);
    expect(await store.ticket('missing')).toBeUndefined();
  });

  test('appends from two connections to one ticket get one contiguous seq, in the transaction', async () => {
    const first = await database();
    const second = await database(first.name);
    const a = createIdbTicketStore(first, clock);
    const b = createIdbTicketStore(second, clock);
    await a.createTicket(ticket());
    // Each context's emitter starts at seq 0, so both send seq 0..9.
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => [
        a.appendEvent('T1', event('T1', i)),
        b.appendEvent('T1', event('T1', i)),
      ]).flat(),
    );
    const stored = await a.events('T1');
    expect(stored.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect((await b.ticket('T1'))?.nextSeq).toBe(20);
  });

  test('an append returns the stored event, numbered by the row and otherwise as sent', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    await store.appendEvent('T1', event('T1', 7));
    const stored = await store.appendEvent('T1', event('T1', 3, 2_500));
    expect(stored).toEqual({ ...event('T1', 3, 2_500), seq: 1 });
    expect(await store.events('T1')).toEqual([{ ...event('T1', 7), seq: 0 }, stored]);
  });

  test('a saved snapshot loads back as saved, and finalization marks the row', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    expect(await store.loadState('T1')).toBeUndefined();
    await store.saveState(snapshot());
    expect(await store.loadState('T1')).toEqual(snapshot());
    expect((await store.ticket('T1'))?.state).toBe('open');
    await store.saveState(snapshot('T1', true));
    expect(await store.loadState('T1')).toEqual(snapshot('T1', true));
    expect((await store.ticket('T1'))?.state).toBe('finalized');
  });

  test('a finalized event marks the row finalized too', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    await store.appendEvent('T1', {
      v: 1,
      ticketId: 'T1',
      seq: 0,
      at: 4_000,
      type: 'finalized',
      reason: 'confirmed',
      label: {
        category: 'wrong_item',
        urgency: 'low',
        sentiment: 'neutral',
        order_id: '',
        product: '',
        customer_name: '',
        amount: '',
      },
    });
    expect((await store.ticket('T1'))?.state).toBe('finalized');
  });

  test('the send ledger reads back in append order, as the memory store does', async () => {
    const entries: SendLogEntry[] = [
      { ticketId: 'T1', kind: 'triage', at: 10, promptHash: 'a' },
      { ticketId: 'T2', kind: 'triage', at: 20, promptHash: 'b' },
      { ticketId: 'T1', kind: 'shadow', at: 30, promptHash: 'c' },
      { ticketId: 'T1', kind: 'cue', at: 25, promptHash: 'd' },
    ];
    async function run(store: TicketStore) {
      for (const entry of entries) await store.appendSend(entry);
      return { t1: await store.sends('T1'), t2: await store.sends('T2') };
    }
    const idb = createIdbTicketStore(await database(), clock);
    await idb.createTicket(ticket('T1'));
    await idb.createTicket(ticket('T2'));
    const actual = await run(idb);
    expect(actual).toEqual(await run(createMemoryTicketStore()));
    expect(actual.t1.map((entry) => entry.promptHash)).toEqual(['a', 'c', 'd']);
    expect(await idb.sends('missing')).toEqual([]);
  });

  test('a store with no row for the ticket refuses to record a send, an event or a snapshot', async () => {
    const store = createIdbTicketStore(await database(), clock);
    // A send is written ahead of the request, so a refused entry means no request goes out.
    await expect(
      store.appendSend({ ticketId: 'T1', kind: 'triage', at: 1, promptHash: 'a' }),
    ).rejects.toThrow('No ticket T1');
    await expect(store.appendEvent('T1', event('T1', 0))).rejects.toThrow('No ticket T1');
    await expect(store.saveState(snapshot())).rejects.toThrow('No ticket T1');
  });

  test('recent lists rows newest first, at most the limit, without the given ids', async () => {
    const store = createIdbTicketStore(await database(), clock);
    // Created out of order: the list follows createdAt, not the order of the writes.
    for (const i of [3, 1, 6, 2, 5, 4]) {
      await store.createTicket({ ...ticket(`T${i}`), createdAt: 1_000 * i });
    }
    expect((await store.recent(3, ['T6'])).map((row) => row.id)).toEqual(['T5', 'T4', 'T3']);
    expect((await store.recent(10, [])).map((row) => row.id)).toEqual([
      'T6',
      'T5',
      'T4',
      'T3',
      'T2',
      'T1',
    ]);
    expect((await store.recent(10, ['T1', 'T2', 'T6'])).map((row) => row.id)).toEqual([
      'T5',
      'T4',
      'T3',
    ]);
    expect(await store.recent(0, [])).toEqual([]);
  });

  test('each surface keeps its own current ticket in meta', async () => {
    const db = await database();
    const store = createIdbTicketStore(db, clock);
    expect(await store.current('tab')).toBeNull();
    await store.setCurrent('tab', 'T1');
    await store.setCurrent('panel', 'T2');
    expect(await store.current('tab')).toBe('T1');
    expect(await store.current('panel')).toBe('T2');
    expect((await db.get('meta', 'current:panel'))?.value).toBe('T2');
    await store.setCurrent('tab', null);
    expect(await store.current('tab')).toBeNull();
    expect(await db.get('meta', 'current:tab')).toBeUndefined();
  });
});
