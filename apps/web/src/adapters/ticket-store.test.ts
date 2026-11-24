import { fc, test as property } from '@fast-check/vitest';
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
      // Plan 03-13's fields: the agent's draft edit, the Copies made and Local only turned on.
      draftEdit: null,
      draftEditAt: null,
      copies: [],
      localOnlySince: null,
      // Plan 04-01's team metrics marker: nothing counted yet.
      metricsSeq: -1,
      metricsSends: 0,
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

// Code review CR-01 (D-23, D-13): several contexts save one ticket's snapshot (the tab, the side
// panel, a page that ran a job for it), and a context's router may still hold the ticket from before
// another's save. A save from it never turns Local only off, and never moves the ticket back a
// revision; Local only turned on mid-ticket (localOnlySince) holds for the snapshot too.
describe('a snapshot saved by a context that held the ticket from before (CR-01)', () => {
  const localOnly = (base: TicketSnapshot): TicketSnapshot => ({
    ...base,
    input: { ...base.input, localOnly: true },
  });

  test('never turns Local only off, and the rest of it lands', async () => {
    const first = await database();
    const tab = createIdbTicketStore(first, clock);
    const panel = createIdbTicketStore(await database(first.name), clock);
    await tab.createTicket(ticket());
    await tab.saveState(snapshot());
    await tab.saveState(localOnly(snapshot()));
    // The panel's job ends and saves the state it held from before Local only.
    await panel.saveState({ ...snapshot(), urgencyState: 'raised_after_check' });
    expect(await tab.loadState('T1')).toEqual({
      ...localOnly(snapshot()),
      urgencyState: 'raised_after_check',
    });
  });

  test('never moves the ticket back a revision, though its Local only still holds', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    const newer = { ...snapshot(), revision: 2 };
    await store.saveState(newer);
    await store.saveState({ ...snapshot(), urgencyState: 'raised_after_check' });
    expect(await store.loadState('T1')).toEqual(newer);
    await store.saveState(localOnly(snapshot()));
    expect(await store.loadState('T1')).toEqual(localOnly(newer));
  });

  test('Local only turned on mid-ticket holds for the snapshot saved before it and every one after', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    await store.saveState(snapshot());
    await store.setLocalOnlySince('T1', 4_000);
    expect((await store.loadState('T1'))?.input.localOnly).toBe(true);
    await store.saveState(snapshot());
    expect((await store.loadState('T1'))?.input.localOnly).toBe(true);
    // A ticket turned Local only before its first snapshot saves that snapshot Local only.
    await store.createTicket(ticket('T2'));
    await store.setLocalOnlySince('T2', 4_000);
    await store.saveState(snapshot('T2'));
    expect((await store.loadState('T2'))?.input.localOnly).toBe(true);
  });

  test('the memory store keeps a ticket’s snapshot the same way', async () => {
    const store = createMemoryTicketStore();
    await store.saveState({ ...localOnly(snapshot()), revision: 2 });
    await store.saveState({ ...snapshot(), urgencyState: 'raised_after_check' });
    expect(await store.loadState('T1')).toEqual({ ...localOnly(snapshot()), revision: 2 });
  });
});

// Plan 03-13 (D-02, WORK-11; UI-SPEC W11): the agent's draft edits live on the ticket's row, so a
// reopened panel shows the edited draft, and a streaming draft's pieces are stored together.
describe('the draft on the row (D-02, D-13)', () => {
  function delta(ticketId: string, at: number, text: string): TicketEvent {
    return { v: 1, ticketId, seq: 99, at, type: 'draft.delta', text };
  }

  test('a draft edit persists with its time, reads back from another connection, and clears', async () => {
    const first = await database();
    const a = createIdbTicketStore(first, clock);
    await a.createTicket(ticket());
    await a.saveDraftEdit('T1', 'Hi Grace,\n\nYour refund is on its way.', 7_000);
    const b = createIdbTicketStore(await database(first.name), clock);
    expect(await b.ticket('T1')).toMatchObject({
      draftEdit: 'Hi Grace,\n\nYour refund is on its way.',
      draftEditAt: 7_000,
    });
    await b.saveDraftEdit('T1', null, 8_000);
    expect(await a.ticket('T1')).toMatchObject({ draftEdit: null, draftEditAt: null });
    await expect(a.saveDraftEdit('missing', 'x', 1)).rejects.toThrow('No ticket missing');
  });

  test('adjacent draft.delta appends within 250 ms coalesce into one stored delta of their text', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    await store.appendEvent('T1', event('T1', 0));
    await store.appendEvent('T1', delta('T1', 3_000, 'Hi '));
    const merged = await store.appendEvent('T1', delta('T1', 3_100, 'Grace,'));
    await store.appendEvent('T1', delta('T1', 3_249, ' thanks'));
    // The first piece's time anchors the window: 250 ms later a new stored delta starts.
    await store.appendEvent('T1', delta('T1', 3_250, ' for'));
    expect(merged).toMatchObject({ type: 'draft.delta', seq: 1, at: 3_000, text: 'Hi Grace,' });
    const events = await store.events('T1');
    expect(events.map((stored) => stored.type)).toEqual([
      'device.started',
      'draft.delta',
      'draft.delta',
    ]);
    expect(events[1]).toMatchObject({ seq: 1, at: 3_000, text: 'Hi Grace, thanks' });
    expect(events[2]).toMatchObject({ seq: 2, at: 3_250, text: ' for' });
    expect((await store.ticket('T1'))?.nextSeq).toBe(3);
  });

  test('a delta after another event, or after a new draft starts, is stored on its own', async () => {
    const store = createIdbTicketStore(await database(), clock);
    await store.createTicket(ticket());
    await store.appendEvent('T1', delta('T1', 3_000, 'One'));
    await store.appendEvent('T1', {
      v: 1,
      ticketId: 'T1',
      seq: 0,
      at: 3_010,
      type: 'cloud.send',
      kind: 'draft',
      promptHash: 'h',
    });
    await store.appendEvent('T1', delta('T1', 3_020, 'Two'));
    await store.appendEvent('T1', {
      v: 1,
      ticketId: 'T1',
      seq: 0,
      at: 3_030,
      type: 'draft.started',
      tier: 'cloud',
      reason: 'regenerate',
      promptHash: 'h',
    });
    await store.appendEvent('T1', delta('T1', 3_040, 'Three'));
    const texts = (await store.events('T1'))
      .filter((stored) => stored.type === 'draft.delta')
      .map((stored) => (stored.type === 'draft.delta' ? stored.text : ''));
    expect(texts).toEqual(['One', 'Two', 'Three']);
  });
});

// Plan 03-13 (D-19, D-24; UI-SPEC W12, W15): every Copy is kept on the ticket's row with its time
// and whether it counted, so Changed after review reads the copied flag from the row, whichever
// page or ticket is on screen when a check comes back.
describe('Copy history on the row (D-24, WORK-09)', () => {
  test('each Copy appends its time and whether it counted, read back from another connection', async () => {
    const first = await database();
    const a = createIdbTicketStore(first, clock);
    await a.createTicket(ticket());
    await a.recordCopy('T1', { at: 6_000, counted: false });
    await a.recordCopy('T1', { at: 12_000, counted: true });
    const b = createIdbTicketStore(await database(first.name), clock);
    expect((await b.ticket('T1'))?.copies).toEqual([
      { at: 6_000, counted: false },
      { at: 12_000, counted: true },
    ]);
    await expect(a.recordCopy('missing', { at: 1, counted: false })).rejects.toThrow(
      'No ticket missing',
    );
  });

  // Plan 04-01 (D-24): each Copy also keeps two numbers about the draft for the team counts, the
  // word edit ratio and the tier that drafted it, never the draft's text.
  test('a Copy keeps its edit ratio and tier, numbers only, through the purge too', async () => {
    const db = await database();
    const store = createIdbTicketStore(db, clock);
    await store.createTicket(ticket());
    await store.recordCopy('T1', { at: 6_000, counted: true, editRatio: 0.125, tier: 'cloud' });
    await store.recordCopy('T1', { at: 7_000, counted: false, tier: null });
    // Whatever else a caller passes is not kept: no text can reach the row through a Copy.
    await store.recordCopy('T1', {
      at: 8_000,
      counted: false,
      editRatio: Number.NaN,
      tier: 'device',
      draft: 'Hi there',
    } as Parameters<typeof store.recordCopy>[1]);
    const expected = [
      { at: 6_000, counted: true, editRatio: 0.125, tier: 'cloud' },
      { at: 7_000, counted: false, tier: null },
      { at: 8_000, counted: false, tier: 'device' },
    ];
    expect((await store.ticket('T1'))?.copies).toEqual(expected);
    await store.appendEvent('T1', {
      v: 1,
      ticketId: 'T1',
      seq: 0,
      at: 9_000,
      type: 'finalized',
      reason: 'copied',
      label: {
        category: 'wrong_item',
        urgency: 'low',
        sentiment: 'neutral',
        order_id: '',
        product: 'coat',
        customer_name: '',
        amount: '',
      },
    });
    expect(await store.purge('T1')).toBe(true);
    const purged = await store.ticket('T1');
    expect(purged?.copies).toEqual(expected);
    expect(purged?.metricsSeq).toBe(-1);
  });

  test('a row written before 03-13 takes its first Copy too', async () => {
    const db = await database();
    const store = createIdbTicketStore(db, clock);
    await store.createTicket(ticket());
    const row = await db.get('tickets', 'T1');
    if (row === undefined) throw new Error('expected the row');
    const { copies: _copies, draftEdit: _edit, ...older } = row as Record<string, unknown>;
    await db.put('tickets', older as typeof row);
    await store.recordCopy('T1', { at: 6_000, counted: true });
    expect((await store.ticket('T1'))?.copies).toEqual([{ at: 6_000, counted: true }]);
  });
});

// D-13's text retention (plan 03-10; research P2): a ticket's text leaves the device once it is
// finalized, no job needs it and no surface shows it, and never sooner. One transaction over
// tickets, jobs and meta checks all three before blanking. The store keeps at most 500 rows.
describe('text retention (D-13)', () => {
  // T-03-48: a ticket a page shows, by its shown-ticket lock, is never blanked or evicted, whatever
  // the surfaces' current records say.
  test('a ticket a page shows keeps its text and its row, whatever current:<surface> names', async () => {
    const db = await database();
    const store = createIdbTicketStore(db, clock);
    await store.createTicket(ticket('T1'));
    await store.appendEvent('T1', {
      v: 1,
      ticketId: 'T1',
      seq: 0,
      at: 2_000,
      type: 'finalized',
      reason: 'confirmed',
      label: {
        category: 'wrong_item',
        urgency: 'low',
        sentiment: 'neutral',
        order_id: '',
        product: 'coat',
        customer_name: '',
        amount: '',
      },
    });
    expect(await store.purge('T1', new Set(['T1']))).toBe(false);
    expect(await store.enforceCap(0, new Set(['T1']))).toEqual([]);
    expect((await store.ticket('T1'))?.text).not.toBe('');
    expect(await store.purge('T1', new Set(['T2']))).toBe(true);
    expect(await store.enforceCap(0, new Set())).toEqual(['T1']);
  });

  const REVIEW_KEY = 'review:T1:7';

  // A finalized ticket with a log, a ledger entry, a routing snapshot that kept its device prompt,
  // and a Changed after review item in meta.
  async function finalizedTicket(db: IDBPDatabase<RatchetDB>, id = 'T1') {
    const store = createIdbTicketStore(db, clock);
    await store.createTicket(ticket(id));
    await store.appendEvent(id, event(id, 0));
    await store.appendSend({ ticketId: id, kind: 'triage', at: 10, promptHash: 'a' });
    await store.saveState({
      ...snapshot(id, true),
      shown: {
        category: 'wrong_item',
        urgency: 'low',
        sentiment: 'neutral',
        order_id: 'NW-1',
        product: 'coat',
        customer_name: '',
        amount: '',
      },
      devicePrompt: `few-shot prompt with ${ticket(id).text}`,
      devicePromptHash: 'hash-of-prompt',
      devicePromptExamples: 2,
    });
    await db.put('meta', { key: REVIEW_KEY, value: { ticketId: id, identifier: 'NW-1' } });
    return store;
  }

  async function addJob(db: IDBPDatabase<RatchetDB>, ticketId: string) {
    await db.put('jobs', {
      id: `${ticketId}:cue`,
      ticketId,
      kind: 'cue',
      lane: 'cloud',
      revision: 1,
      state: 'queued',
      notBefore: 0,
      createdAt: 0,
      attempts: 0,
      owner: null,
      fence: 0,
      lastError: null,
    });
  }

  test('a finalized ticket no surface shows and no job needs loses its text, and only its text', async () => {
    const db = await database();
    const store = await finalizedTicket(db);
    const before = await store.ticket('T1');
    expect(await store.purge('T1')).toBe(true);
    const after = await store.ticket('T1');
    expect(after?.text).toBe('');
    expect(after?.purged).toBe(true);
    expect(after?.routing?.input.text).toBe('');
    expect(after?.routing?.cleaned).toBe('');
    expect(after?.routing?.devicePrompt).toBe('');
    // The log, the ledger, the labels and the review item stay (D-13, D-24).
    expect(after?.events).toEqual(before?.events);
    expect(after?.sends).toEqual(before?.sends);
    expect(after?.routing?.shown).toEqual(before?.routing?.shown);
    expect(after?.routing?.finalized).toBe(true);
    expect(after?.state).toBe('finalized');
    expect((await db.get('meta', REVIEW_KEY))?.value).toEqual({
      ticketId: 'T1',
      identifier: 'NW-1',
    });
    // Nothing is left to remove a second time.
    expect(await store.purge('T1')).toBe(false);
  });

  // A reviewed ticket that drafted: its draft events, the snapshot's draft and the agent's edit.
  async function draftedTicket(db: IDBPDatabase<RatchetDB>, id = 'T1') {
    const store = await finalizedTicket(db, id);
    const base = { v: 1 as const, ticketId: id, seq: 0 };
    await store.appendEvent(id, {
      ...base,
      at: 3_000,
      type: 'draft.started',
      tier: 'device',
      reason: 'auto',
      promptHash: 'h-draft',
    });
    await store.appendEvent(id, { ...base, at: 3_100, type: 'draft.delta', text: 'Hi Grace,' });
    await store.appendEvent(id, { ...base, at: 3_500, type: 'draft.delta', text: ' sorry.' });
    await store.appendEvent(id, {
      ...base,
      at: 3_600,
      type: 'draft.done',
      tier: 'device',
      text: 'Hi Grace, sorry.',
      latencyMs: 600,
    });
    const routing = await store.loadState(id);
    if (routing === undefined) throw new Error('expected the snapshot');
    await store.saveState({
      ...routing,
      draft: {
        tier: 'device',
        reason: 'auto',
        promptHash: 'h-draft',
        text: 'Hi Grace, sorry.',
        textHash: 'hash-of-draft',
        doneAt: 3_600,
        latencyMs: 600,
        regenerations: 0,
      },
    });
    await store.saveDraftEdit(id, 'Hi Grace, so sorry.', 3_900);
    return store;
  }

  test('the purge removes the draft’s text too: the edit, the log’s pieces and the snapshot’s draft', async () => {
    const db = await database();
    const store = await draftedTicket(db);
    const before = await store.ticket('T1');
    expect(await store.purge('T1')).toBe(true);
    const after = await store.ticket('T1');
    expect(after?.draftEdit).toBeNull();
    expect(after?.draftEditAt).toBeNull();
    const drafts = (after?.events ?? []).filter((event) => event.type.startsWith('draft.'));
    expect(drafts.map((event) => event.type)).toEqual([
      'draft.started',
      'draft.delta',
      'draft.delta',
      'draft.done',
    ]);
    for (const event of drafts) {
      if (event.type === 'draft.delta' || event.type === 'draft.done') expect(event.text).toBe('');
    }
    // Who drafted, why and when stay (D-13): the tier, the reason, the times and the hashes.
    const done = drafts.find((event) => event.type === 'draft.done');
    expect(done).toMatchObject({ tier: 'device', latencyMs: 600, at: 3_600 });
    expect(drafts[0]).toEqual(before?.events.find((event) => event.type === 'draft.started'));
    expect(after?.routing?.draft).toEqual({
      tier: 'device',
      reason: 'auto',
      promptHash: 'h-draft',
      text: '',
      textHash: 'hash-of-draft',
      doneAt: 3_600,
      latencyMs: 600,
      regenerations: 0,
    });
    expect(JSON.stringify(after)).not.toContain('sorry');
  });

  test('a ticket purged before 03-13 that still holds its draft text loses it at the next sweep', async () => {
    const db = await database();
    const store = await draftedTicket(db);
    // The ticket text went by 03-10's purge, which left the draft's text behind.
    const row = await store.ticket('T1');
    if (row === undefined || row.routing === null) throw new Error('expected the row');
    await db.put('tickets', {
      ...row,
      text: '',
      purged: true,
      routing: {
        ...row.routing,
        input: { ...row.routing.input, text: '' },
        cleaned: '',
        devicePrompt: '',
      },
    });
    expect(await store.retained()).toEqual(['T1']);
    expect(await store.purge('T1')).toBe(true);
    expect(JSON.stringify(await store.ticket('T1'))).not.toContain('sorry');
    expect(await store.retained()).toEqual([]);
  });

  test('an open ticket keeps its text', async () => {
    const db = await database();
    const store = createIdbTicketStore(db, clock);
    await store.createTicket(ticket());
    await store.saveState(snapshot('T1', false));
    expect(await store.purge('T1')).toBe(false);
    expect((await store.ticket('T1'))?.text).toBe(ticket().text);
    expect((await store.ticket('T1'))?.purged).toBe(false);
  });

  test('a ticket with a jobs row keeps its text', async () => {
    const db = await database();
    const store = await finalizedTicket(db);
    await addJob(db, 'T1');
    expect(await store.purge('T1')).toBe(false);
    expect(await store.ticket('T1')).toMatchObject({ text: ticket().text, purged: false });
    expect((await store.ticket('T1'))?.routing?.cleaned).toBe('Coat too small');
  });

  test.each(['tab', 'panel'] as const)(
    'a ticket current on the %s keeps its text',
    async (surface) => {
      const db = await database();
      const store = await finalizedTicket(db);
      await store.setCurrent(surface, 'T1');
      expect(await store.purge('T1')).toBe(false);
      expect(await store.ticket('T1')).toMatchObject({ text: ticket().text, purged: false });
      await store.setCurrent(surface, null);
      expect(await store.purge('T1')).toBe(true);
    },
  );

  test('a missing ticket purges nothing', async () => {
    const store = createIdbTicketStore(await database(), clock);
    expect(await store.purge('nope')).toBe(false);
  });

  // Code review CR-02: a draft still streaming, or Nano's practice sample still running, when the
  // purge ran writes on into the row: its pieces, its draft.done, its snapshot and the agent's edit.
  // A purged row takes their text blank, and keeps everything else they say.
  const LATE = 'Hi Grace, here is your refund';
  const late = {
    delta: (at: number): TicketEvent => ({
      v: 1,
      ticketId: 'T1',
      seq: 0,
      at,
      type: 'draft.delta',
      text: LATE,
    }),
    done: (at: number): TicketEvent => ({
      v: 1,
      ticketId: 'T1',
      seq: 0,
      at,
      type: 'draft.done',
      tier: 'cloud',
      text: LATE,
      latencyMs: 900,
    }),
    // The snapshot the late work saves: the ticket's text, its cleaned text, the device prompt and
    // the draft, as the router held them before the purge.
    snapshot: (): TicketSnapshot => ({
      ...snapshot('T1', true),
      devicePrompt: `few-shot prompt with ${ticket().text}`,
      devicePromptHash: 'hash-of-prompt',
      devicePromptExamples: 1,
      draft: {
        tier: 'cloud',
        reason: 'auto',
        promptHash: 'h-draft',
        text: LATE,
        textHash: 'hash-of-draft',
        doneAt: 3_900,
        latencyMs: 900,
        regenerations: 0,
      },
    }),
  };

  test('a purged row takes no text back from work still running when it was purged (CR-02)', async () => {
    const db = await database();
    const store = await draftedTicket(db);
    expect(await store.purge('T1')).toBe(true);
    await store.appendEvent('T1', late.delta(3_700));
    await store.appendEvent('T1', late.delta(3_800));
    await store.appendEvent('T1', late.done(3_900));
    await store.saveState(late.snapshot());
    await store.saveDraftEdit('T1', `${LATE}, edited`, 4_000);
    const row = await store.ticket('T1');
    expect(JSON.stringify(row)).not.toContain('Grace');
    expect(JSON.stringify(row)).not.toContain('too small');
    // What the late work says besides its text stays: the pieces, the draft's tier and times.
    expect(row?.events.slice(-2).map((event) => event.type)).toEqual(['draft.delta', 'draft.done']);
    expect(row?.routing?.draft).toMatchObject({ tier: 'cloud', doneAt: 3_900, text: '' });
    expect(row?.routing?.devicePromptHash).toBe('hash-of-prompt');
    expect(row?.draftEdit).toBeNull();
    expect(await store.retained()).toEqual([]);
  });

  property.prop(
    [
      fc.array(
        fc.constantFrom(
          'delta' as const,
          'done' as const,
          'snapshot' as const,
          'edit' as const,
          'copy' as const,
        ),
        { minLength: 1, maxLength: 8 },
      ),
    ],
    { seed: 4242, numRuns: 40 },
  )(
    'whatever late writes reach a purged row, in any order, it holds no text again (CR-02)',
    async (writes) => {
      const db = await database();
      const store = await draftedTicket(db);
      expect(await store.purge('T1')).toBe(true);
      let at = 3_700;
      for (const write of writes) {
        at += 100;
        if (write === 'delta') await store.appendEvent('T1', late.delta(at));
        else if (write === 'done') await store.appendEvent('T1', late.done(at));
        else if (write === 'snapshot') await store.saveState(late.snapshot());
        else if (write === 'edit') await store.saveDraftEdit('T1', LATE, at);
        else await store.recordCopy('T1', { at, counted: true });
      }
      const row = await store.ticket('T1');
      expect(JSON.stringify(row)).not.toContain('Grace');
      expect(JSON.stringify(row)).not.toContain('too small');
      expect(await store.retained()).toEqual([]);
    },
  );

  test('retained() lists the finalized tickets whose text is still on the device', async () => {
    const db = await database();
    const store = await finalizedTicket(db, 'T1');
    await finalizedTicket(db, 'T2');
    await store.createTicket(ticket('T3'));
    await store.purge('T2');
    expect((await store.retained()).sort()).toEqual(['T1']);
  });

  // Rows written straight into the store, oldest first: `finalized` decides each row's state.
  async function rows(db: IDBPDatabase<RatchetDB>, count: number) {
    const tx = db.transaction('tickets', 'readwrite');
    for (let i = 0; i < count; i += 1) {
      const id = `R${String(i).padStart(3, '0')}`;
      await tx.store.put({
        id,
        createdAt: 1_000 + i,
        updatedAt: 1_000 + i,
        state: 'finalized',
        text: `ticket ${i}`,
        source: { kind: 'paste' },
        routing: { ...snapshot(id, true) },
        nextSeq: 0,
        events: [],
        sends: [],
        purged: false,
      });
    }
    await tx.done;
  }

  test('enforceCap(500) with 503 finalized rows deletes the three oldest', async () => {
    const db = await database();
    await rows(db, 503);
    const store = createIdbTicketStore(db, clock);
    expect(await store.enforceCap(500)).toEqual(['R000', 'R001', 'R002']);
    expect(await db.count('tickets')).toBe(500);
    expect(await store.ticket('R003')).toBeDefined();
    expect(await store.enforceCap(500)).toEqual([]);
  });

  test('the cap never deletes a current row, one with a jobs row, or an open one, even the oldest', async () => {
    const db = await database();
    await rows(db, 503);
    const store = createIdbTicketStore(db, clock);
    await store.setCurrent('panel', 'R000');
    await addJob(db, 'R001');
    const open = await store.ticket('R002');
    if (open === undefined) throw new Error('missing row');
    await db.put('tickets', { ...open, state: 'open' });
    expect(await store.enforceCap(500)).toEqual(['R003', 'R004', 'R005']);
    for (const id of ['R000', 'R001', 'R002']) expect(await store.ticket(id)).toBeDefined();
  });
});
