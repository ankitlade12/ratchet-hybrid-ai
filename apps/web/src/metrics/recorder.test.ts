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
import { type RecordedRow, recordTicket, sweep } from './recorder.ts';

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

const TEAM_A = 'TeamAutoId000000000A';
const TEAM_B = 'TeamAutoId000000000B';
// Reviewed at 14:58:30, so a check three minutes later runs in the next hour.
const REVIEW_AT = Date.UTC(2026, 10, 22, 14, 58, 30);

// A verified local answer the agent confirmed at REVIEW_AT: its text never left the device.
const LOCAL: [number, TicketEventBody][] = [
  [-9_000, { type: 'received', localOnly: false, online: true, chars: 1_121 }],
  [-8_990, { type: 'routed', route: 'local', reasons: [] }],
  [-4_000, { type: 'device.field', key: 'category', value: 'damaged_item' }],
  [
    -3_999,
    {
      type: 'answer',
      source: 'on_device',
      verified: true,
      route: 'local',
      answer: LABEL,
      urgencyState: 'as_answered',
    },
  ],
  [0, { type: 'finalized', reason: 'confirmed', label: LABEL }],
  [1, { type: 'urgency.state', state: 'agent_confirmed' }],
];

async function writeLocal(db: IDBPDatabase<RatchetDB>, id: string, record = true) {
  const tickets = createIdbTicketStore(db, { now: () => REVIEW_AT });
  await tickets.createTicket({
    id,
    text: 'The kettle arrived cracked',
    source: { kind: 'paste' },
    createdAt: REVIEW_AT - 9_000,
  });
  for (const [offset, body] of LOCAL) {
    const event = { v: 1, ticketId: id, seq: 0, at: REVIEW_AT + offset, ...body } as TicketEvent;
    await tickets.appendEvent(id, event);
    if (record) await recordTicket(db, id, deps);
  }
  return tickets;
}

// A background check that sends the ticket's text, as the job runner writes it: the ledger entry
// ahead of the call, then its cloud.send event.
async function sendLater(
  tickets: ReturnType<typeof createIdbTicketStore>,
  id: string,
  kind: 'shadow' | 'cue',
  at: number,
) {
  await tickets.appendSend({ ticketId: id, kind, at, promptHash: 'h' });
  await tickets.appendEvent(id, {
    v: 1,
    ticketId: id,
    seq: 0,
    at,
    type: 'cloud.send',
    kind,
    promptHash: 'h',
  } as TicketEvent);
}

function rowFor(rows: ReturnType<typeof asOutboxRow>[], teamId: string, at: number) {
  return rows.find((row) => row?.teamId === teamId && row.hourKey === hourKey(at));
}

describe('after the review: the review’s team keeps the review’s counts (D-24, D-27)', () => {
  test('a shadow check sent 3 minutes later adds afterSent to the review’s hour under the team that counted the review, after the current team changed', async () => {
    const db = await database();
    await setTeam(db, TEAM_A);
    const tickets = await writeLocal(db, 'T1');
    expect(((await db.get('tickets', 'T1')) as RecordedRow).metricsTeam).toBe(TEAM_A);
    // The agent joined another team before the check ran.
    await setTeam(db, TEAM_B);
    const sentAt = REVIEW_AT + 3 * 60_000;
    await sendLater(tickets, 'T1', 'shadow', sentAt);
    expect(await recordTicket(db, 'T1', deps)).toBe('counted');
    const rows = await outbox(db);
    expect(rowFor(rows, TEAM_A, REVIEW_AT)?.hours).toMatchObject({
      reviewed: 1,
      neverSent: 1,
      afterSent: 1,
    });
    const sendRow = rowFor(rows, TEAM_B, sentAt);
    expect(sendRow?.hours).toMatchObject({ callShadow: 1, afterSent: 0, reviewed: 0 });
    expect(rows).toHaveLength(2);
  });

  test('a second later send adds its call and no second afterSent', async () => {
    const db = await database();
    await setTeam(db, TEAM_A);
    const tickets = await writeLocal(db, 'T1');
    await sendLater(tickets, 'T1', 'shadow', REVIEW_AT + 3 * 60_000);
    await recordTicket(db, 'T1', deps);
    await sendLater(tickets, 'T1', 'cue', REVIEW_AT + 4 * 60_000);
    await recordTicket(db, 'T1', deps);
    const rows = await outbox(db);
    expect(rowFor(rows, TEAM_A, REVIEW_AT)?.hours.afterSent).toBe(1);
    expect(rowFor(rows, TEAM_A, REVIEW_AT + 3 * 60_000)?.hours).toMatchObject({
      callShadow: 1,
      callCue: 1,
      afterSent: 0,
    });
  });

  test('two contexts recording the later send at once count it once', async () => {
    const db = await database();
    await setTeam(db, TEAM_A);
    const tickets = await writeLocal(db, 'T1');
    await sendLater(tickets, 'T1', 'shadow', REVIEW_AT + 3 * 60_000);
    const other = await openRatchetDb([...names].at(-1));
    connections.push(other);
    const outcomes = await Promise.all([
      recordTicket(db, 'T1', deps),
      recordTicket(other, 'T1', deps),
    ]);
    expect(outcomes.sort()).toEqual(['counted', 'unchanged']);
    const rows = await outbox(db);
    expect(rowFor(rows, TEAM_A, REVIEW_AT)?.hours.afterSent).toBe(1);
    expect(rowFor(rows, TEAM_A, REVIEW_AT + 3 * 60_000)?.hours.callShadow).toBe(1);
  });

  test('a ticket reviewed offline before any team keeps the unassigned key as its review’s team', async () => {
    const db = await database();
    const tickets = await writeLocal(db, 'T1');
    expect(((await db.get('tickets', 'T1')) as RecordedRow).metricsTeam).toBe(UNASSIGNED_TEAM);
    await setTeam(db, TEAM_A);
    await sendLater(tickets, 'T1', 'cue', REVIEW_AT + 3 * 60_000);
    await recordTicket(db, 'T1', deps);
    const rows = await outbox(db);
    expect(rowFor(rows, UNASSIGNED_TEAM, REVIEW_AT)?.hours).toMatchObject({
      reviewed: 1,
      neverSent: 1,
      afterSent: 1,
    });
    expect(rowFor(rows, TEAM_A, REVIEW_AT + 3 * 60_000)?.hours.callCue).toBe(1);
  });

  test('a ticket reviewed before Phase 4 counted no review: a later send adds its call, never an afterSent', async () => {
    const db = await database();
    await setTeam(db, TEAM_A);
    const tickets = await writeLocal(db, 'T1', false);
    const row = (await db.get('tickets', 'T1')) as TicketRow;
    const { metricsSeq: _seq, metricsSends: _sends, ...old } = row;
    await db.put('tickets', old);
    expect(await recordTicket(db, 'T1', deps)).toBe('baselined');
    await sendLater(tickets, 'T1', 'shadow', REVIEW_AT + 3 * 60_000);
    expect(await recordTicket(db, 'T1', deps)).toBe('counted');
    const rows = await outbox(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.hours).toMatchObject({ callShadow: 1, afterSent: 0, reviewed: 0 });
  });

  test('a Copy recorded after the review counts once, at the next commit', async () => {
    const db = await database();
    await setTeam(db, TEAM_A);
    const tickets = await writeTicket(db, 'T1');
    await recordTicket(db, 'T1', deps);
    await tickets.recordCopy('T1', {
      at: START + 30_000,
      counted: true,
      editRatio: 0.5,
      tier: 'cloud',
    });
    // The Copy's own finalization is the next commit; recording twice adds nothing more.
    expect(await recordTicket(db, 'T1', deps)).toBe('unchanged');
    const detail = (await outbox(db))[0]?.hourDetail;
    // The ticket's first counted Copy (from writeTicket, ratio 0) already counted its cloud draft.
    expect(detail).toMatchObject({ drShownCloud: 1, drCopiedCloud: 1, drLightCloud: 1 });
    expect(((await db.get('tickets', 'T1')) as RecordedRow).metricsCopies).toBe(2);
  });
});

describe('sweep (D-24): the boot pass over finalized rows', () => {
  test('counts a finalized row whose marker lags its log and baselines a row with no marker field', async () => {
    const db = await database();
    await setTeam(db, TEAM_A);
    // Lagging: reviewed while the page died before it recorded.
    await writeLocal(db, 'LAG', false);
    // From before Phase 4: no marker at all.
    await writeLocal(db, 'OLD', false);
    const old = (await db.get('tickets', 'OLD')) as TicketRow;
    const { metricsSeq: _seq, metricsSends: _sends, ...rest } = old;
    await db.put('tickets', rest);
    // Recorded already, and an open ticket nobody reviewed.
    await writeLocal(db, 'DONE');
    await writeTicket(db, 'OPEN', false);
    expect(await sweep(db, deps)).toEqual({ counted: 1, baselined: 1 });
    const rows = await outbox(db);
    expect(rows.reduce((n, row) => n + (row?.hours.reviewed ?? 0), 0)).toBe(2);
    expect(((await db.get('tickets', 'OLD')) as RecordedRow).metricsSeq).toBe(LOCAL.length - 1);
    expect(((await db.get('tickets', 'OPEN')) as RecordedRow).metricsSeq).toBe(-1);
    // A second sweep finds nothing to do.
    expect(await sweep(db, deps)).toEqual({ counted: 0, baselined: 0 });
  });

  test('counts a row whose ledger grew without an event to record it', async () => {
    const db = await database();
    await setTeam(db, TEAM_A);
    const tickets = await writeLocal(db, 'T1');
    // A send whose cloud.send event never landed (the page died between the two writes).
    await tickets.appendSend({
      ticketId: 'T1',
      kind: 'cue',
      at: REVIEW_AT + 60_000,
      promptHash: 'h',
    });
    expect(await sweep(db, deps)).toEqual({ counted: 1, baselined: 0 });
    expect(rowFor(await outbox(db), TEAM_A, REVIEW_AT)?.hours.afterSent).toBe(1);
  });
});
