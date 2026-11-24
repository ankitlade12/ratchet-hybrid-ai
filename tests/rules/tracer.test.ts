// Plan 04-01's tracer against the committed rules in the Firestore emulator (D-44): an anonymous
// visitor's sandbox, one ticket copied after the dwell, counted by the app's own recorder into the
// outbox (fake-indexeddb) and sent by its own flusher over the app's own port, one hour document per
// batch with the per-team receipt. Then the same device and uid flushes to a real team it belongs to,
// and back to its sandbox: every batch is accepted, and each ticket counts once, in its own team.
import {
  HOUR_DETAIL_KEYS,
  HOURS_KEYS,
  hourKey,
  hourStartMs,
  sumCounters,
  type TicketEvent,
  type TicketEventBody,
  type TriageAnswer,
} from '@ratchet/router';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { openRatchetDb } from '../../apps/web/src/adapters/idb-schema.ts';
import { createIdbTicketStore } from '../../apps/web/src/adapters/ticket-store.ts';
import {
  batchOps,
  CLIENT_KEY,
  createFlusher,
  parseClient,
} from '../../apps/web/src/metrics/flusher.ts';
import { recordTicket } from '../../apps/web/src/metrics/recorder.ts';
import type { TeamDataPort } from '../../apps/web/src/platform/data-port.ts';
import { ensureSandbox, TEAM_CURRENT_KEY } from '../../apps/web/src/team/team-service.ts';
import {
  admin,
  clearData,
  client,
  closeClients,
  denied,
  loadRules,
  portFor,
  uidFor,
} from './helpers.ts';

const UID = uidFor('anonTracer');
const TEAM = 'TracerTeamAutoId0001';
const CLIENT = 'tracer_client_0001';
const deps = { policy: () => ({ draftHeavyEditRatio: 0.3, cloudModelId: 'gemini-3.8-flash' }) };
const LABEL: TriageAnswer = {
  category: 'shipping_delay',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'Bramble 2-Person Tent',
  customer_name: 'Theo Lindgren',
  amount: '',
};

// A cloud-answered ticket whose draft the agent copied after the dwell, finalized at `at`.
function copiedTicket(at: number): [number, TicketEventBody][] {
  const start = at - 9_000;
  return [
    [start, { type: 'received', localOnly: false, online: true, chars: 402 }],
    [start + 5, { type: 'routed', route: 'cloud', reasons: ['nano_missing'] }],
    [start + 6, { type: 'cloud.send', kind: 'triage', promptHash: 'p1' }],
    [start + 1_700, { type: 'cloud.field', key: 'category', value: 'shipping_delay' }],
    [start + 2_000, { type: 'cloud.done', kind: 'triage', latencyMs: 2_000 }],
    [
      start + 2_001,
      {
        type: 'answer',
        source: 'in_cloud',
        verified: true,
        route: 'cloud',
        answer: LABEL,
        urgencyState: 'as_answered',
      },
    ],
    [start + 2_400, { type: 'cloud.send', kind: 'draft', promptHash: 'd1' }],
    [start + 2_401, { type: 'draft.started', tier: 'cloud', reason: 'auto', promptHash: 'd1' }],
    [
      start + 2_900,
      {
        type: 'draft.done',
        tier: 'cloud',
        text: 'Hi Theo, could you send your order number?',
        latencyMs: 499,
      },
    ],
    [at, { type: 'finalized', reason: 'copied', label: LABEL }],
  ];
}

// The app's own database type: the repo root's idb is firebase's older copy, so the suite never
// imports idb itself.
let db: Awaited<ReturnType<typeof openRatchetDb>>;
const DB_NAME = `tracer-${crypto.randomUUID()}`;

async function review(ticketId: string, at: number, teamId: string): Promise<void> {
  await db.put('meta', {
    key: TEAM_CURRENT_KEY,
    value: { uid: UID, teamId, name: 'Sandbox', sandbox: teamId === UID, role: 'lead', since: 0 },
  });
  const tickets = createIdbTicketStore(db, { now: () => at });
  await tickets.createTicket({
    id: ticketId,
    text: 'Still waiting on my tent',
    source: { kind: 'sample' },
    createdAt: at - 9_000,
  });
  for (const [when, body] of copiedTicket(at)) {
    await tickets.appendEvent(ticketId, {
      v: 1,
      ticketId,
      seq: 0,
      at: when,
      ...body,
    } as TicketEvent);
  }
  await tickets.recordCopy(ticketId, { at, counted: true, editRatio: 0, tier: 'cloud' });
  expect(await recordTicket(db, ticketId, deps)).toBe('counted');
}

function flusherFor(port: TeamDataPort) {
  return createFlusher({
    db,
    port: async () => port,
    uid: () => UID,
    online: () => true,
    locks: { request: (_name, _options, run) => run({}) },
    clock: { now: () => Date.now() },
    newClientId: () => CLIENT,
  });
}

beforeAll(async () => {
  await loadRules();
  db = await openRatchetDb(DB_NAME);
});
beforeEach(async () => {
  await clearData();
});
afterAll(async () => {
  db.close();
  indexedDB.deleteDatabase(DB_NAME);
  await closeClients();
});

describe('the tracer: one copied ticket, one count, through the real rules', () => {
  test('a sandbox, a copied sample, its hour documents, the receipt, and a replay denied', async () => {
    const visitor = client({ uid: UID, provider: 'anonymous' });
    const port = portFor(visitor);
    const other = portFor(client({ uid: UID, provider: 'anonymous' }));
    // Two contexts of one visitor make the sandbox at once: one batch wins, the other reads it back.
    const made = await Promise.all([ensureSandbox(port, UID), ensureSandbox(other, UID)]);
    expect(made.map((m) => m.created).sort()).toEqual([false, true]);
    const owner = portFor(admin());
    expect(await owner.query('teams', [])).toEqual([
      {
        id: UID,
        data: expect.objectContaining({ name: 'Sandbox', sandbox: true, createdBy: UID }),
      },
    ]);
    expect((await owner.query(`teams/${UID}/members`, [])).map((m) => m.id)).toEqual([UID]);
    expect(await owner.get(`users/${UID}`)).toMatchObject({ teamId: UID });

    // Half past the hour, so the draft shown 6 s before the review counts in the review's hour too.
    const at = hourStartMs(hourKey(Date.now() - 2 * 3_600_000)) + 30 * 60_000;
    await review('T1', at, UID);
    expect(await flusherFor(port).flushPass()).toEqual({ kind: 'done', batches: 2, failed: 0 });

    const hour = hourKey(at);
    const hours = await owner.get(`teams/${UID}/hours/${hour}`);
    const detail = await owner.get(`teams/${UID}/hourDetail/${hour}`);
    expect(Object.keys(hours ?? {}).sort()).toEqual(['v', ...HOURS_KEYS].sort());
    expect(Object.keys(detail ?? {}).sort()).toEqual(['v', ...HOUR_DETAIL_KEYS].sort());
    expect(hours).toMatchObject({ v: 1, reviewed: 1, localOnly: 0 });
    // Paste to category took 1.7 s in the cloud: bucket 1 (1 to 2 s).
    expect(detail).toMatchObject({ v: 1, latCloud1: 1, latCloud0: 0 });
    expect(await owner.get(`teams/${UID}/clients/${CLIENT}`)).toEqual({ uid: UID, seq: 2 });
    expect(sumCounters([hours ?? {}, detail ?? {}]).reviewed).toBe(1);
    expect(await db.getAll('outbox')).toEqual([]);

    // The last batch sent again, as after a lost reply: denied as a whole, the hour unchanged.
    const sent = Object.fromEntries(
      HOUR_DETAIL_KEYS.map((key) => [key, key === 'latCloud1' ? 1 : 0]),
    );
    await denied(
      port.commit(
        batchOps({
          teamId: UID,
          part: 'hourDetail',
          hourKey: hour,
          sent,
          clientId: CLIENT,
          uid: UID,
          seq: 2,
        }),
      ),
    );
    expect(await owner.get(`teams/${UID}/hourDetail/${hour}`)).toEqual(detail);
    expect(await owner.get(`teams/${UID}/clients/${CLIENT}`)).toEqual({ uid: UID, seq: 2 });
  });

  test('one device flushes to its sandbox, a real team it belongs to, then its sandbox: every batch lands once', async () => {
    const visitor = client({ uid: UID, provider: 'anonymous' });
    const port = portFor(visitor);
    const owner = portFor(admin());
    await ensureSandbox(port, UID);
    // The admin seeds a real team this uid belongs to, as its team plane will after a join (04-03).
    await owner.commit([
      {
        op: 'set',
        path: `teams/${TEAM}`,
        data: { name: 'Northwind support', createdBy: UID, createdAt: 1, sandbox: false },
      },
      {
        op: 'set',
        path: `teams/${TEAM}/members/${UID}`,
        data: { role: 'agent', joinedAt: 1, name: 'Sam' },
      },
    ]);
    const flusher = flusherFor(port);
    // Half past the hour before this one: each review and the draft shown before it share an hour.
    const now = hourStartMs(hourKey(Date.now())) - 30 * 60_000;

    await review('S1', now - 2 * 3_600_000, UID);
    expect(await flusher.flushPass()).toMatchObject({ batches: 2, failed: 0 });
    await review('R1', now - 3_600_000, TEAM);
    expect(await flusher.flushPass()).toMatchObject({ batches: 2, failed: 0 });
    // The real team's receipt started at 1 (create requires it) and moved to 2.
    expect(await owner.get(`teams/${TEAM}/clients/${CLIENT}`)).toEqual({ uid: UID, seq: 2 });
    await review('S2', now, UID);
    expect(await flusher.flushPass()).toMatchObject({ batches: 2, failed: 0 });

    expect(await owner.get(`teams/${UID}/hours/${hourKey(now - 2 * 3_600_000)}`)).toMatchObject({
      reviewed: 1,
    });
    expect(await owner.get(`teams/${UID}/hours/${hourKey(now)}`)).toMatchObject({ reviewed: 1 });
    expect(await owner.get(`teams/${TEAM}/hours/${hourKey(now - 3_600_000)}`)).toMatchObject({
      reviewed: 1,
    });
    expect((await owner.query(`teams/${TEAM}/hours`, [])).map((d) => d.data.reviewed)).toEqual([1]);
    expect((await owner.query(`teams/${UID}/hours`, [])).map((d) => d.data.reviewed)).toEqual([
      1, 1,
    ]);
    expect(await owner.get(`teams/${UID}/clients/${CLIENT}`)).toEqual({ uid: UID, seq: 4 });
    expect(parseClient((await db.get('meta', CLIENT_KEY))?.value)?.seqByTeam).toEqual({
      [UID]: 5,
      [TEAM]: 3,
    });
    expect(await db.getAll('outbox')).toEqual([]);
  });
});
