// Plan 04-02 Task 3 against the committed rules in the Firestore emulator (D-18, D-27, D-14): the
// app's own recorder and flusher over the app's own port, with fake-indexeddb for the outbox. A
// review's later send lands in its hour two days back; a delta above its cap goes out in chunks;
// a batch that committed before its page heard back is reconciled from the receipt and never sent
// twice; a stale cached seq is re-based after one denial; and a removed agent's denied flush is
// handed to their sandbox.
import {
  callCostMicro,
  hourKey,
  hourStartMs,
  type TicketEvent,
  type TicketEventBody,
  type TriageAnswer,
} from '@ratchet/router';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { openRatchetDb } from '../../apps/web/src/adapters/idb-schema.ts';
import { createIdbTicketStore } from '../../apps/web/src/adapters/ticket-store.ts';
import {
  CLIENT_KEY,
  createFlusher,
  type FlusherDeps,
  parseClient,
} from '../../apps/web/src/metrics/flusher.ts';
import { emptyRow, type OutboxRow } from '../../apps/web/src/metrics/outbox.ts';
import { recordTicket } from '../../apps/web/src/metrics/recorder.ts';
import { PortError, type TeamDataPort } from '../../apps/web/src/platform/data-port.ts';
import {
  ensureSandbox,
  memberPath,
  TEAM_CURRENT_KEY,
} from '../../apps/web/src/team/team-service.ts';
import {
  AGENT,
  clearData,
  client,
  closeClients,
  LEAD,
  loadRules,
  portFor,
  read,
  seedSandbox,
  seedTeam,
  TEAM,
  uidFor,
} from './helpers.ts';

const MODEL = 'gemini-3.8-flash';
const deps = { policy: () => ({ draftHeavyEditRatio: 0.3, cloudModelId: MODEL }) };
const CLIENT = 'flush_client_000001';
const HOUR_MS = 3_600_000;
const LABEL: TriageAnswer = {
  category: 'billing_charge',
  urgency: 'high',
  sentiment: 'negative',
  order_id: 'NWO-30417',
  product: 'Alder Camp Stove',
  customer_name: '',
  amount: '$89.00',
};

// The app's own database type: the repo root's idb is firebase's older copy, so the suite never
// imports idb itself.
type Db = Awaited<ReturnType<typeof openRatchetDb>>;
const opened: { db: Db; name: string }[] = [];
async function database(): Promise<Db> {
  const name = `flush-${crypto.randomUUID()}`;
  const db = await openRatchetDb(name);
  opened.push({ db, name });
  return db;
}

async function setTeam(db: Db, uid: string, teamId: string) {
  await db.put('meta', {
    key: TEAM_CURRENT_KEY,
    value: { uid, teamId, name: 'Team', sandbox: teamId === uid, role: 'agent', since: 0 },
  });
}

function flusherFor(db: Db, port: TeamDataPort, uid: string, more: Partial<FlusherDeps> = {}) {
  return createFlusher({
    db,
    port: async () => port,
    uid: () => uid,
    online: () => true,
    locks: { request: (_name, _options, run) => run({}) },
    clock: { now: () => Date.now() },
    newClientId: () => CLIENT,
    ...more,
  });
}

async function putRow(db: Db, teamId: string, hour: string, edit: (row: OutboxRow) => void) {
  const row = emptyRow(teamId, hour);
  edit(row);
  await db.put('outbox', row);
}

// A verified local answer confirmed at `at`, written and recorded the way the runtime does.
async function reviewLocal(db: Db, id: string, at: number) {
  const tickets = createIdbTicketStore(db, { now: () => at });
  await tickets.createTicket({
    id,
    text: 'I was charged twice for my stove',
    source: { kind: 'paste' },
    createdAt: at - 9_000,
  });
  const bodies: [number, TicketEventBody][] = [
    [-9_000, { type: 'received', localOnly: false, online: true, chars: 1_121 }],
    [-8_990, { type: 'routed', route: 'local', reasons: [] }],
    [-4_000, { type: 'device.field', key: 'category', value: 'billing_charge' }],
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

beforeAll(async () => {
  await loadRules();
});
beforeEach(async () => {
  await clearData();
});
afterAll(async () => {
  for (const { db, name } of opened.splice(0)) {
    db.close();
    indexedDB.deleteDatabase(name);
  }
  await closeClients();
});

describe('late, chunked and crashed flushes, through the real rules', () => {
  test('a review two days back flushes into its own hour, and its text leaving now adds afterSent to that hour late', async () => {
    const uid = uidFor('anonLate');
    const port = portFor(client({ uid, provider: 'anonymous' }));
    await ensureSandbox(port, uid);
    const db = await database();
    await setTeam(db, uid, uid);
    const reviewAt = hourStartMs(hourKey(Date.now() - 2 * 24 * HOUR_MS)) + 20 * 60_000;
    const tickets = await reviewLocal(db, 'L1', reviewAt);
    const flusher = flusherFor(db, port, uid);
    // The review's two documents: its counts and its time to category.
    expect(await flusher.flushPass()).toEqual({ kind: 'done', batches: 2, failed: 0 });
    const review = `teams/${uid}/hours/${hourKey(reviewAt)}`;
    expect(await read(review)).toMatchObject({ reviewed: 1, neverSent: 1, afterSent: 0 });

    // A queued double-check sends the text now: its call in this hour, afterSent in the review's.
    const sentAt = Date.now() - 60_000;
    await tickets.appendSend({ ticketId: 'L1', kind: 'shadow', at: sentAt, promptHash: 'h' });
    await tickets.appendEvent('L1', {
      v: 1,
      ticketId: 'L1',
      seq: 0,
      at: sentAt,
      type: 'cloud.send',
      kind: 'shadow',
      promptHash: 'h',
    } as TicketEvent);
    expect(await recordTicket(db, 'L1', deps)).toBe('counted');
    expect(await flusher.flushPass()).toEqual({ kind: 'done', batches: 2, failed: 0 });
    expect(await read(review)).toMatchObject({ reviewed: 1, neverSent: 1, afterSent: 1 });
    expect(await read(`teams/${uid}/hours/${hourKey(sentAt)}`)).toMatchObject({
      reviewed: 0,
      afterSent: 0,
      callShadow: 1,
      costMicro: callCostMicro({ kind: 'shadow', chars: 1_121, modelId: MODEL, at: sentAt }),
    });
    expect(await read(`teams/${uid}/clients/${CLIENT}`)).toEqual({ uid, seq: 4 });
  });

  test('a callTriage delta of 2,000 goes out as 960, 960 and 80, each within the rules’ caps', async () => {
    const uid = uidFor('anonChunk');
    const port = portFor(client({ uid, provider: 'anonymous' }));
    await ensureSandbox(port, uid);
    const db = await database();
    const hour = hourKey(Date.now() - HOUR_MS);
    await putRow(db, uid, hour, (row) => {
      row.hours.callTriage = 2_000;
    });
    expect(await flusherFor(db, port, uid).flushPass()).toEqual({
      kind: 'done',
      batches: 3,
      failed: 0,
    });
    expect(await read(`teams/${uid}/hours/${hour}`)).toMatchObject({ callTriage: 2_000 });
    expect(await read(`teams/${uid}/clients/${CLIENT}`)).toEqual({ uid, seq: 3 });
    expect(await db.getAll('outbox')).toEqual([]);
  });

  test('a batch that committed before its page heard back is reconciled from the receipt on the next pass, never sent twice', async () => {
    const uid = uidFor('anonCrash');
    const port = portFor(client({ uid, provider: 'anonymous' }));
    await ensureSandbox(port, uid);
    const db = await database();
    const hour = hourKey(Date.now() - HOUR_MS);
    await putRow(db, uid, hour, (row) => {
      row.hours.reviewed = 1;
      row.hours.neverSent = 1;
    });
    // The commit lands, then the page dies before it hears back.
    let crashed = false;
    const dying: TeamDataPort = {
      ...port,
      async commit(ops) {
        await port.commit(ops);
        if (!crashed) {
          crashed = true;
          throw new PortError('deadline-exceeded');
        }
      },
    };
    expect(await flusherFor(db, dying, uid).flushPass()).toEqual({
      kind: 'done',
      batches: 0,
      failed: 1,
    });
    expect(await read(`teams/${uid}/hours/${hour}`)).toMatchObject({ reviewed: 1 });
    expect(await flusherFor(db, port, uid).flushPass()).toEqual({
      kind: 'done',
      batches: 0,
      failed: 0,
    });
    expect(await read(`teams/${uid}/hours/${hour}`)).toMatchObject({ reviewed: 1, neverSent: 1 });
    expect(await read(`teams/${uid}/clients/${CLIENT}`)).toEqual({ uid, seq: 1 });
    expect(await db.getAll('outbox')).toEqual([]);
  });

  test('a stale cached seq is denied once, re-based from the receipt and resent in the same pass', async () => {
    const uid = uidFor('anonStale');
    const port = portFor(client({ uid, provider: 'anonymous' }));
    await ensureSandbox(port, uid);
    const db = await database();
    const hour = hourKey(Date.now() - HOUR_MS);
    // Four batches already landed from this client; the cached next seq says 2.
    for (let seq = 1; seq <= 4; seq += 1) {
      await putRow(db, uid, hour, (row) => {
        row.hours.reviewed = 1;
      });
      await flusherFor(db, port, uid).flushPass();
    }
    expect(await read(`teams/${uid}/clients/${CLIENT}`)).toEqual({ uid, seq: 4 });
    await db.put('meta', { key: CLIENT_KEY, value: { id: CLIENT, uid, seqByTeam: { [uid]: 2 } } });
    await putRow(db, uid, hour, (row) => {
      row.hours.reviewed = 1;
    });
    // What each commit came to: the rules refuse the cached seq, then take the re-based one.
    const outcomes: string[] = [];
    const watched: TeamDataPort = {
      ...port,
      async commit(ops) {
        try {
          await port.commit(ops);
          outcomes.push('ok');
        } catch (error) {
          outcomes.push((error as PortError).code);
          throw error;
        }
      },
    };
    expect(await flusherFor(db, watched, uid).flushPass()).toEqual({
      kind: 'done',
      batches: 1,
      failed: 0,
    });
    expect(outcomes).toEqual(['permission-denied', 'ok']);
    expect(await read(`teams/${uid}/hours/${hour}`)).toMatchObject({ reviewed: 5 });
    expect(await read(`teams/${uid}/clients/${CLIENT}`)).toEqual({ uid, seq: 5 });
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)?.seqByTeam[uid]).toBe(6);
  });

  test('a removed agent’s denied flush is handed to their sandbox, and lands there on the next pass', async () => {
    await seedTeam();
    await seedSandbox(AGENT);
    const agent = portFor(client({ uid: AGENT, provider: 'google.com' }));
    const lead = portFor(client({ uid: LEAD, provider: 'google.com' }));
    const db = await database();
    await setTeam(db, AGENT, TEAM);
    const hour = hourKey(Date.now() - HOUR_MS);
    let team = TEAM;
    const lost: string[] = [];
    const flusher = flusherFor(db, agent, AGENT, {
      currentTeam: () => team,
      membershipLost: async (teamId) => {
        lost.push(teamId);
        team = AGENT;
        await setTeam(db, AGENT, AGENT);
      },
    });
    await putRow(db, TEAM, hour, (row) => {
      row.hours.reviewed = 1;
    });
    expect(await flusher.flushPass()).toMatchObject({ batches: 1, failed: 0 });
    // The lead removes the agent.
    await lead.commit([{ op: 'delete', path: memberPath(TEAM, AGENT) }]);
    await putRow(db, TEAM, hour, (row) => {
      row.hours.reviewed = 1;
      row.hours.neverSent = 1;
    });
    expect(await flusher.flushPass()).toEqual({ kind: 'done', batches: 0, failed: 1 });
    expect(lost).toEqual([TEAM]);
    expect((await db.getAll('outbox')).map((row) => row.teamId)).toEqual([AGENT]);
    expect(await flusher.flushPass()).toEqual({ kind: 'done', batches: 1, failed: 0 });
    expect(await read(`teams/${AGENT}/hours/${hour}`)).toMatchObject({ reviewed: 1, neverSent: 1 });
    expect(await read(`teams/${TEAM}/hours/${hour}`)).toMatchObject({ reviewed: 1, neverSent: 0 });
    expect(await db.getAll('outbox')).toEqual([]);
  });
});
