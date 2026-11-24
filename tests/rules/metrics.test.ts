// Plan 04-02's tracer against the committed rules in the Firestore emulator (TEAM-05, D-22): one
// cloud-answered ticket the agent corrects with an explicit urgency change, whose cloud draft the
// agent copies after the review, written event by event as the runtime writes it (fake-indexeddb),
// recorded by the app's own recorder after every commit, and flushed by its own flusher over the
// app's own port. The owner then reads both hour documents back: every key equals the expected
// table, and sumCounters over them gives the same totals.
import {
  callCostMicro,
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
import { createFlusher } from '../../apps/web/src/metrics/flusher.ts';
import { recordTicket } from '../../apps/web/src/metrics/recorder.ts';
import { ensureSandbox, TEAM_CURRENT_KEY } from '../../apps/web/src/team/team-service.ts';
import {
  admin,
  clearData,
  client,
  closeClients,
  loadRules,
  portFor,
  read,
  uidFor,
} from './helpers.ts';

const UID = uidFor('anonMetrics');
const CLIENT = 'metrics_client_0001';
const MODEL = 'gemini-3.8-flash';
const deps = { policy: () => ({ draftHeavyEditRatio: 0.3, cloudModelId: MODEL }) };
const ANSWER: TriageAnswer = {
  category: 'shipping_delay',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-30417',
  product: 'Bramble 2-Person Tent',
  customer_name: 'Theo Lindgren',
  amount: '',
};
// The agent raised the urgency: medium shown, high set.
const LABEL: TriageAnswer = { ...ANSWER, urgency: 'high' };
// The dataset's mean ticket, so the cost reads as RESEARCH's Cost Table: 893 + 1,590 micro-USD.
const CHARS = 1_121;

// What the runtime writes, in its order: events, the ledger entry ahead of each cloud call, and the
// Copy record ahead of the finalization it causes.
type Write =
  | { kind: 'event'; at: number; body: TicketEventBody }
  | { kind: 'send'; at: number; send: 'triage' | 'draft' }
  | { kind: 'copy'; at: number; editRatio: number };

function correctedTicket(t0: number): Write[] {
  const event = (offset: number, body: TicketEventBody): Write => ({
    kind: 'event',
    at: t0 + offset,
    body,
  });
  return [
    event(0, { type: 'received', localOnly: false, online: true, chars: CHARS }),
    event(5, { type: 'routed', route: 'cloud', reasons: ['bank_too_small'] }),
    { kind: 'send', at: t0 + 6, send: 'triage' },
    event(6, { type: 'cloud.send', kind: 'triage', promptHash: 'p1' }),
    event(1_700, { type: 'cloud.field', key: 'category', value: 'shipping_delay' }),
    event(2_000, { type: 'cloud.done', kind: 'triage', latencyMs: 2_000 }),
    event(2_001, {
      type: 'answer',
      source: 'in_cloud',
      verified: true,
      route: 'cloud',
      answer: ANSWER,
      urgencyState: 'as_answered',
    }),
    { kind: 'send', at: t0 + 2_400, send: 'draft' },
    event(2_400, { type: 'cloud.send', kind: 'draft', promptHash: 'd1' }),
    event(2_401, { type: 'draft.started', tier: 'cloud', reason: 'auto', promptHash: 'd1' }),
    event(2_900, {
      type: 'draft.done',
      tier: 'cloud',
      text: 'Hi Theo, sorry your tent is late. Could you send your order number?',
      latencyMs: 499,
    }),
    event(20_000, { type: 'finalized', reason: 'corrected', label: LABEL }),
    event(20_001, { type: 'urgency.state', state: 'agent_confirmed' }),
    // The cloud draft copied after the review, lightly edited: the Copy re-finalizes with the
    // strongest reason so far.
    { kind: 'copy', at: t0 + 40_000, editRatio: 0.1 },
    event(40_001, { type: 'finalized', reason: 'corrected', label: LABEL }),
  ];
}

// The expected record: every key of both documents.
function expected(t0: number): {
  hours: Record<string, number>;
  hourDetail: Record<string, number>;
} {
  const triage = callCostMicro({ kind: 'triage', chars: CHARS, modelId: MODEL, at: t0 + 6 });
  const draft = callCostMicro({ kind: 'draft', chars: CHARS, modelId: MODEL, at: t0 + 2_400 });
  const baseTriage = callCostMicro({
    kind: 'triage',
    chars: CHARS,
    modelId: MODEL,
    at: t0 + 20_000,
  });
  const baseDraft = callCostMicro({ kind: 'draft', chars: 0, modelId: MODEL, at: t0 + 20_000 });
  const hours = Object.fromEntries(HOURS_KEYS.map((key) => [key, 0]));
  Object.assign(hours, {
    reviewed: 1,
    byCloud: 1,
    triAgCloud: 1,
    urgDisCloud: 1,
    finCorrected: 1,
    callTriage: 1,
    callDraft: 1,
    baseTriage: 1,
    baseDraft: 1,
    costMicro: triage + draft,
    baseCostMicro: baseTriage + baseDraft,
    afterRevised: 1,
  });
  const hourDetail = Object.fromEntries(HOUR_DETAIL_KEYS.map((key) => [key, 0]));
  Object.assign(hourDetail, { drShownCloud: 1, drCopiedCloud: 1, drLightCloud: 1, latCloud1: 1 });
  return { hours, hourDetail };
}

// The app's own database type: the repo root's idb is firebase's older copy, so the suite never
// imports idb itself.
let db: Awaited<ReturnType<typeof openRatchetDb>>;
const DB_NAME = `metrics-${crypto.randomUUID()}`;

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

describe('the whole record of one corrected cloud ticket, through the real rules', () => {
  test('every key of both hour documents equals its expected table', async () => {
    const visitor = client({ uid: UID, provider: 'anonymous' });
    const port = portFor(visitor);
    await ensureSandbox(port, UID);
    await db.put('meta', {
      key: TEAM_CURRENT_KEY,
      value: { uid: UID, teamId: UID, name: 'Sandbox', sandbox: true, role: 'lead', since: 0 },
    });
    // Ten minutes into the hour two hours ago, so the whole ticket lands in one hour.
    const t0 = hourStartMs(hourKey(Date.now() - 2 * 3_600_000)) + 10 * 60_000;
    const id = 'M1';
    const tickets = createIdbTicketStore(db, { now: () => t0 });
    await tickets.createTicket({
      id,
      text: 'My tent order NWO-30417 still hasn’t arrived',
      source: { kind: 'sample' },
      createdAt: t0,
    });
    const outcomes: string[] = [];
    for (const write of correctedTicket(t0)) {
      if (write.kind === 'send') {
        await tickets.appendSend({ ticketId: id, kind: write.send, at: write.at, promptHash: 'h' });
      } else if (write.kind === 'copy') {
        await tickets.recordCopy(id, {
          at: write.at,
          counted: true,
          editRatio: write.editRatio,
          tier: 'cloud',
        });
      } else {
        await tickets.appendEvent(id, {
          v: 1,
          ticketId: id,
          seq: 0,
          at: write.at,
          ...write.body,
        } as TicketEvent);
        // The runtime records after every committed event.
        outcomes.push(await recordTicket(db, id, deps));
      }
    }
    // Nothing counts before the review; the review, its urgency label and the Copy's
    // finalization each add their part once.
    expect(outcomes).toEqual([
      ...Array.from({ length: 9 }, () => 'not-reviewed'),
      'counted',
      'counted',
      'counted',
    ]);

    const flusher = createFlusher({
      db,
      port: async () => port,
      uid: () => UID,
      online: () => true,
      locks: { request: (_name, _options, run) => run({}) },
      clock: { now: () => Date.now() },
      newClientId: () => CLIENT,
    });
    expect(await flusher.flushPass()).toEqual({ kind: 'done', batches: 2, failed: 0 });

    const hour = hourKey(t0);
    const hours = await read(`teams/${UID}/hours/${hour}`);
    const detail = await read(`teams/${UID}/hourDetail/${hour}`);
    const table = expected(t0);
    expect(hours).toEqual({ v: 1, ...table.hours });
    expect(detail).toEqual({ v: 1, ...table.hourDetail });
    // At 2026's list price, the mean ticket's triage and draft cost 893 and 1,590 micro-USD.
    if (t0 < Date.parse('2027-01-01T00:00:00Z')) expect(table.hours.costMicro).toBe(893 + 1_590);
    expect(sumCounters([hours ?? {}, detail ?? {}])).toEqual({
      ...table.hours,
      ...table.hourDetail,
    });
    expect(await portFor(admin()).get(`teams/${UID}/clients/${CLIENT}`)).toEqual({
      uid: UID,
      seq: 2,
    });
    expect(await db.getAll('outbox')).toEqual([]);
  });
});
