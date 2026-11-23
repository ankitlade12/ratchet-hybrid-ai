// The router's spine (plan 02-07): the ports, the TicketEvent v1 stream, CloudPermit and the flow of
// one ticket through createRouter, driven by an in-test fake adapter, minimal in-memory stores and a
// settable clock. The lab's memory stores and virtual clock arrive in plan 02-08.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type Availability,
  type BankEntry,
  buildCloudTriagePrompt,
  buildTriagePrompt,
  type Clock,
  type CloudPermit,
  cleanTicket,
  cloudTriageRequest,
  createEmitter,
  createRouter,
  DEVICE_MODEL_ID,
  deviceTriageRequest,
  type EffectivePolicy,
  type ExampleStore,
  type FieldGroup,
  type JobKind,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  nonceOf,
  POLICY,
  permitCloud,
  REASON_CODES,
  type Retriever,
  type RouterConfig,
  type SendLogEntry,
  SYSTEM_PROMPT_TRIAGE,
  sha256Hex,
  type TicketEvent,
  type TicketSnapshot,
  type TicketStore,
  type Tier,
  type TriageAnswer,
  type TriageInput,
  URGENCY_STATES,
} from '../src/index.ts';
import { createSyncJobQueue } from '../src/lab/sync-queue.ts';

const POLICY_DEFAULTS: EffectivePolicy = {
  tau: POLICY.trust_tau.default,
  window: POLICY.trust_window.default,
  shadowRate: POLICY.shadow_rate.default,
  bankMinSize: POLICY.bank_min_size.default,
  cloudDeadlineMs: POLICY.cloud_deadline_ms.default,
  draftHeavyEditRatio: POLICY.draft_heavy_edit_ratio.default,
  cloudModelId: POLICY.cloud_model_id.default,
  thinkingLevel: POLICY.cloud_thinking_level.default,
  promptVersion: POLICY.prompt_version.default,
  killSwitch: POLICY.local_routing_kill_switch.default,
};

const CONFIG: RouterConfig = {
  name: 'spine-test',
  retrieval: true,
  gates: { trust: true, vote: true, validity: true },
  shadow: false,
  answerer: 'model',
  route: 'device-first',
};

const VERSION_KEYS: Record<FieldGroup, string> = {
  triage: 'vk-triage',
  urgency: 'vk-urgency',
  draft: 'vk-draft',
};

// The raw ticket carries quoted history, so every request shows that the router cleaned it first.
const TEXT =
  'Where is my order?\nHi, my order ORD-48213 (trail jacket) has not moved in tracking for a week.\n\nThanks,\nDana\n\nOn Mon, Nov 9, 2026 at 9:14 AM Northwind Support wrote:\n> Thanks for your order!';
const CLEANED = cleanTicket(TEXT);

const CLOUD_ANSWER: TriageAnswer = {
  category: 'shipping_delay',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'ORD-48213',
  product: 'trail jacket',
  customer_name: 'Dana',
  amount: '',
};
// Differs from the cloud answer, so a test can tell which tier's output is shown.
const DEVICE_ANSWER: TriageAnswer = { ...CLOUD_ANSWER, urgency: 'low', sentiment: 'neutral' };

function bankEntry(ticketId: string, inputText: string, output: TriageAnswer): BankEntry {
  return {
    id: ticketId,
    ticketId,
    task: 'triage',
    inputText,
    output,
    source: 'cloud',
    createdAt: 0,
    uses: 0,
    agreeCount: 0,
    disagreeCount: 0,
    excluded: false,
    version: VERSION_KEYS.triage,
  };
}

// Three entries meet the default bank minimum, so Gate 1 passes unless a test breaks it.
const BANK: BankEntry[] = [
  bankEntry('B1', 'Order not shipped\nMy order ORD-11111 still shows label created.', {
    ...CLOUD_ANSWER,
    order_id: 'ORD-11111',
    product: '',
    customer_name: '',
  }),
  bankEntry('B2', 'Stuck in transit\nTracking for ORD-22222 has not changed in six days. Sam', {
    ...CLOUD_ANSWER,
    order_id: 'ORD-22222',
    product: '',
    customer_name: 'Sam',
  }),
  bankEntry('B3', 'Refund please\nI sent the boots back on ORD-33333 and want my $89.00 back.', {
    category: 'refund_request',
    urgency: 'low',
    sentiment: 'neutral',
    order_id: 'ORD-33333',
    product: 'boots',
    customer_name: '',
    amount: '$89.00',
  }),
];

type Reply = { turns?: number; at?: number } & ({ text: string } | { error: unknown });
type Call = {
  request: ModelRequest;
  permit: CloudPermit | undefined;
  sendsAtCall: SendLogEntry[];
  eventsAtCall: string[];
};

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Replies settle after `turns` macrotasks and then set the clock to `at`, so tests choose which
// tier completes first and when.
function rig(
  options: {
    bank?: BankEntry[];
    availability?: Availability;
    killSwitch?: boolean;
    device?: Reply;
    cloud?: Reply;
  } = {},
) {
  const events: TicketEvent[] = [];
  const sink = (event: TicketEvent) => {
    events.push(event);
  };
  let now = 1000;
  // These spine tests set event time directly and never advance to a deadline.
  const clock: Clock = {
    now: () => now,
    sleep: (_ms, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  };
  const sendLog: SendLogEntry[] = [];
  const snapshots = new Map<string, TicketSnapshot>();
  const tickets: TicketStore = {
    async appendSend(entry) {
      sendLog.push({ ...entry });
    },
    async sends(ticketId) {
      return sendLog.filter((entry) => entry.ticketId === ticketId);
    },
    async saveState(snapshot) {
      snapshots.set(snapshot.ticketId, structuredClone(snapshot));
    },
    async loadState(ticketId) {
      return snapshots.get(ticketId);
    },
  };
  const bank = new Map((options.bank ?? []).map((entry) => [entry.ticketId, entry]));
  const examples: ExampleStore = {
    async all() {
      return [...bank.values()];
    },
    async size() {
      return bank.size;
    },
    async byTicketId(ticketId) {
      return bank.get(ticketId);
    },
    async upsert(entry) {
      const previous = bank.get(entry.ticketId);
      bank.set(entry.ticketId, entry);
      return previous;
    },
    async recordUse() {
      return [];
    },
  };
  const retriever: Retriever = {
    topK(_cleaned, excludeTicketId) {
      return [...bank.values()]
        .filter((entry) => !entry.excluded && entry.ticketId !== excludeTicketId)
        .slice(0, 3)
        .map((entry) => ({
          ticketId: entry.ticketId,
          inputText: entry.inputText,
          output: entry.output,
          score: 1,
        }));
    },
  };
  const replies: Record<Tier, Reply> = {
    device: options.device ?? { text: JSON.stringify(DEVICE_ANSWER), turns: 1, at: 1400 },
    cloud: options.cloud ?? { text: JSON.stringify(CLOUD_ANSWER), turns: 2, at: 1600 },
  };
  const calls: Call[] = [];
  const adapter: ModelAdapter = {
    kind: 'recorded',
    async availability() {
      return options.availability ?? 'available';
    },
    async generate(request, io) {
      calls.push({
        request,
        permit: io.permit,
        sendsAtCall: sendLog.filter((entry) => entry.ticketId === request.ticketId),
        eventsAtCall: events
          .filter((event) => event.ticketId === request.ticketId)
          .map((event) => event.type),
      });
      const reply = replies[request.tier];
      for (let turn = 0; turn < (reply.turns ?? 1); turn += 1) await macrotask();
      if (reply.at !== undefined) now = reply.at;
      if ('error' in reply) throw reply.error;
      return {
        text: reply.text,
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 120,
        firstTextMs: 40,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
  const policy: EffectivePolicy = {
    ...POLICY_DEFAULTS,
    killSwitch: options.killSwitch ?? POLICY_DEFAULTS.killSwitch,
  };
  const router = createRouter({
    adapter,
    retriever,
    examples,
    tickets,
    jobs: createSyncJobQueue(),
    trust: {
      async snapshot() {
        return { bound: 0.99, n: 100, agree: 100, demoted: [] };
      },
      async apply() {
        throw new Error('spine does not finalize trust');
      },
    },
    policy: { snapshot: () => policy },
    config: CONFIG,
    clock,
    rng: { next: () => 0.5 },
    hash: sha256Hex,
    versionKeys: VERSION_KEYS,
  });
  return { router, events, sink, calls, sendLog, bank, policy };
}

function input(overrides: Partial<TriageInput> = {}): TriageInput {
  return { ticketId: 'T1', text: TEXT, localOnly: false, online: true, ...overrides };
}

function types(events: readonly TicketEvent[]): string[] {
  return events.map((event) => event.type);
}

function single<K extends TicketEvent['type']>(
  events: readonly TicketEvent[],
  type: K,
): Extract<TicketEvent, { type: K }> {
  const found = events.filter(
    (event): event is Extract<TicketEvent, { type: K }> =>
      event.type === type && (event.type !== 'gate' || event.gate === 1),
  );
  const [event] = found;
  if (found.length !== 1 || event === undefined) {
    throw new Error(`expected exactly one ${type} event, saw ${found.length}`);
  }
  return event;
}

function callOf(calls: readonly Call[], tier: Tier): Call {
  const found = calls.filter((call) => call.request.tier === tier);
  const [call] = found;
  if (found.length !== 1 || call === undefined) {
    throw new Error(`expected exactly one ${tier} call, saw ${found.length}`);
  }
  return call;
}

function recordingMiss(tier: Tier): Error {
  return Object.assign(new Error(`no ${tier} recording for key 3f2a9c (T1)`), {
    name: 'RecordingMiss',
  });
}

describe('the reason codes, urgency states and job kinds', () => {
  it('REASON_CODES is exactly the 15 codes of D-03', () => {
    expect(REASON_CODES).toEqual([
      'trust_low',
      'bank_too_small',
      'category_demoted',
      'vote_disagreed',
      'vote_no_majority',
      'invalid_output',
      'ungrounded_value',
      'kill_switch',
      'local_only',
      'offline',
      'nano_missing',
      'nano_unavailable',
      'too_long_for_device',
      'cloud_unavailable',
      'cloud_timeout',
    ]);
  });

  it('URGENCY_STATES is exactly the 6 states of D-14', () => {
    expect(URGENCY_STATES).toEqual([
      'as_answered',
      'high_check_pending',
      'high_unverified',
      'raised_after_check',
      'kept_after_check',
      'agent_confirmed',
    ]);
  });

  it('JobKind carries device_sample and BankEntry the device source (checked by tsc)', () => {
    expectTypeOf<JobKind>().toEqualTypeOf<'shadow' | 'cue' | 'cloud_triage' | 'device_sample'>();
    expectTypeOf<BankEntry['source']>().toEqualTypeOf<'cloud' | 'agent' | 'device'>();
  });
});

describe('createEmitter', () => {
  it('stamps v 1, the ticket ID, a seq from 0 rising by 1, and at from the injected clock', () => {
    let now = 7;
    const seen: TicketEvent[] = [];
    const emit = createEmitter('T1', { now: () => now, sleep: async () => {} }, (event) => {
      seen.push(event);
    });
    const first = emit({ type: 'received', localOnly: false, online: true, chars: 12 });
    now = 9;
    emit({ type: 'flagged', patterns: ['ticket_tag'] });
    expect(seen).toEqual([
      {
        v: 1,
        ticketId: 'T1',
        seq: 0,
        at: 7,
        type: 'received',
        localOnly: false,
        online: true,
        chars: 12,
      },
      { v: 1, ticketId: 'T1', seq: 1, at: 9, type: 'flagged', patterns: ['ticket_tag'] },
    ]);
    expect(first).toEqual(seen[0]);
  });
});

describe('permitCloud and ModelCallError', () => {
  it('mints no permit for a local-only ticket', () => {
    expect(permitCloud({ ticketId: 'T1', localOnly: true }, 'shadow')).toBeNull();
  });

  it('mints a permit naming the ticket and the send kind for any other ticket', () => {
    expect(permitCloud({ ticketId: 'T1', localOnly: false }, 'cue')).toEqual({
      ticketId: 'T1',
      kind: 'cue',
    });
  });

  it('ModelCallError carries the captured failure and its message', () => {
    const captured = {
      tier: 'cloud',
      name: 'FirebaseError',
      code: 'fetch-error',
      status: 401,
      message: 'Firebase App Check token is invalid.',
    } as const;
    const error = new ModelCallError(captured);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ModelCallError');
    expect(error.message).toBe(captured.message);
    expect(error.captured).toEqual(captured);
  });
});

describe('the spine: routing one ticket', () => {
  it('routes an empty-bank ticket to the cloud, with the device sample alongside', async () => {
    const r = rig();
    const result = await r.router.triage(input(), r.sink);
    expect(types(r.events)).toEqual([
      'received',
      'retrieved',
      'gate',
      'routed',
      'device.started',
      'cloud.send',
      'device.done',
      'gate',
      'gate',
      'cloud.done',
      'answer',
    ]);
    expect(single(r.events, 'received')).toMatchObject({
      localOnly: false,
      online: true,
      chars: TEXT.length,
    });
    expect(single(r.events, 'retrieved')).toMatchObject({ exampleIds: [], vote: null });
    expect(single(r.events, 'gate')).toMatchObject({
      gate: 1,
      pass: false,
      reasons: ['bank_too_small'],
    });
    expect(single(r.events, 'routed')).toMatchObject({
      route: 'cloud',
      reasons: ['bank_too_small'],
    });
    expect(single(r.events, 'answer')).toMatchObject({
      source: 'in_cloud',
      verified: true,
      route: 'cloud',
      answer: CLOUD_ANSWER,
      urgencyState: 'as_answered',
    });
    expect(result).toEqual({
      ticketId: 'T1',
      route: 'cloud',
      source: 'in_cloud',
      verified: true,
      answer: CLOUD_ANSWER,
      urgencyState: 'as_answered',
      answerAt: 1600,
    });
  });

  it('shows the cloud answer when the cloud call completes, and settles after the device sample', async () => {
    const r = rig({
      device: { text: JSON.stringify(DEVICE_ANSWER), turns: 3, at: 1900 },
      cloud: { text: JSON.stringify(CLOUD_ANSWER), turns: 1, at: 1300 },
    });
    const result = await r.router.triage(input(), r.sink);
    expect(types(r.events).slice(4)).toEqual([
      'device.started',
      'cloud.send',
      'cloud.done',
      'answer',
      'device.done',
      'gate',
      'gate',
    ]);
    expect(result).toMatchObject({ source: 'in_cloud', answer: CLOUD_ANSWER, answerAt: 1300 });
  });

  it('writes the send-log entry and emits cloud.send before the permit-carrying cloud request', async () => {
    const r = rig();
    await r.router.triage(input(), r.sink);
    const device = callOf(r.calls, 'device');
    const cloud = callOf(r.calls, 'cloud');
    expect(r.calls).toHaveLength(2);
    expect(cloud.sendsAtCall).toEqual([
      { ticketId: 'T1', kind: 'triage', at: 1000, promptHash: cloud.request.promptHash },
    ]);
    expect(cloud.eventsAtCall.at(-1)).toBe('cloud.send');
    expect(single(r.events, 'cloud.send')).toMatchObject({
      kind: 'triage',
      promptHash: cloud.request.promptHash,
    });
    expect(cloud.permit).toEqual({ ticketId: 'T1', kind: 'triage' });
    expect(device.permit).toBeUndefined();
  });

  it('keeps a local-only ticket on the device: no cloud request, no send entry, verified when all gates pass', async () => {
    const r = rig({ bank: BANK });
    const result = await r.router.triage(input({ localOnly: true }), r.sink);
    expect(single(r.events, 'gate')).toMatchObject({ pass: true, reasons: [] });
    expect(single(r.events, 'routed')).toMatchObject({ route: 'local', reasons: ['local_only'] });
    expect(r.calls.map((call) => call.request.tier)).toEqual(['device']);
    expect(r.sendLog).toEqual([]);
    expect(types(r.events)).not.toContain('cloud.send');
    expect(single(r.events, 'answer')).toMatchObject({
      source: 'on_device',
      verified: true,
      route: 'local',
      answer: DEVICE_ANSWER,
    });
    expect(result).toMatchObject({ route: 'local', source: 'on_device', verified: true });
  });

  it('keeps a local-only ticket that fails Gate 1 local too: the override wins over the gate', async () => {
    const r = rig({ killSwitch: true });
    await r.router.triage(input({ localOnly: true }), r.sink);
    expect(single(r.events, 'gate')).toMatchObject({
      pass: false,
      reasons: ['kill_switch', 'bank_too_small'],
    });
    expect(single(r.events, 'routed')).toMatchObject({ route: 'local', reasons: ['local_only'] });
    expect(r.calls.map((call) => call.request.tier)).toEqual(['device']);
    expect(r.sendLog).toEqual([]);
  });

  it('answers on the device, verified, when Gate 1 passes and no override applies', async () => {
    const r = rig({ bank: BANK });
    const result = await r.router.triage(input(), r.sink);
    expect(types(r.events)).toEqual([
      'received',
      'retrieved',
      'gate',
      'routed',
      'device.started',
      'device.done',
      'gate',
      'gate',
      'answer',
    ]);
    expect(single(r.events, 'retrieved')).toMatchObject({ exampleIds: ['B1', 'B2', 'B3'] });
    expect(single(r.events, 'routed')).toMatchObject({ route: 'local', reasons: [] });
    expect(single(r.events, 'device.started')).toMatchObject({ examples: 3 });
    expect(result).toEqual({
      ticketId: 'T1',
      route: 'local',
      source: 'on_device',
      verified: true,
      answer: DEVICE_ANSWER,
      urgencyState: 'as_answered',
      answerAt: 1400,
    });
  });

  it('fails Gate 1 with kill_switch when the kill switch is on, and routes to the cloud', async () => {
    const r = rig({ bank: BANK, killSwitch: true });
    await r.router.triage(input(), r.sink);
    expect(single(r.events, 'gate')).toMatchObject({ pass: false, reasons: ['kill_switch'] });
    expect(single(r.events, 'routed')).toMatchObject({ route: 'cloud', reasons: ['kill_switch'] });
    expect(callOf(r.calls, 'cloud').permit).toEqual({ ticketId: 'T1', kind: 'triage' });
  });

  it('routes an offline ticket local with reason offline and makes no cloud request', async () => {
    const r = rig();
    const result = await r.router.triage(input({ online: false }), r.sink);
    expect(single(r.events, 'gate')).toMatchObject({ pass: false, reasons: ['bank_too_small'] });
    expect(single(r.events, 'routed')).toMatchObject({ route: 'local', reasons: ['offline'] });
    expect(r.calls.map((call) => call.request.tier)).toEqual(['device']);
    expect(r.sendLog).toEqual([]);
    expect(result).toMatchObject({ route: 'local', source: 'on_device', verified: false });
  });

  it.each(['downloadable', 'downloading', 'unavailable'] as const)(
    'treats availability %s as Nano missing: device.unavailable and no device request',
    async (availability) => {
      const r = rig({ availability });
      const result = await r.router.triage(input(), r.sink);
      expect(types(r.events)).toEqual([
        'received',
        'retrieved',
        'gate',
        'routed',
        'device.unavailable',
        'cloud.send',
        'cloud.done',
        'answer',
      ]);
      expect(single(r.events, 'gate')).toMatchObject({
        reasons: ['nano_missing', 'bank_too_small'],
      });
      expect(single(r.events, 'device.unavailable')).toMatchObject({
        reason: 'nano_missing',
        detail: 'missing',
        error: null,
      });
      expect(r.calls.map((call) => call.request.tier)).toEqual(['cloud']);
      expect(result).toMatchObject({ source: 'in_cloud', verified: true });
    },
  );

  it('lists every failing Gate 1 reason in D-03 order', async () => {
    const r = rig({ availability: 'unavailable', killSwitch: true });
    await r.router.triage(input(), r.sink);
    expect(single(r.events, 'gate').reasons).toEqual([
      'kill_switch',
      'nano_missing',
      'bank_too_small',
    ]);
  });

  it('shows no answer when Nano is missing and an override keeps the ticket local', async () => {
    const r = rig({ availability: 'downloadable' });
    const result = await r.router.triage(input({ localOnly: true }), r.sink);
    expect(r.calls).toEqual([]);
    expect(single(r.events, 'answer')).toMatchObject({
      source: 'none',
      verified: false,
      route: 'local',
      answer: null,
    });
    expect(result).toMatchObject({ source: 'none', answer: null });
  });

  it.each([
    ['text that is not JSON', 'Sure! The category is shipping_delay.'],
    ['a category outside the taxonomy', JSON.stringify({ ...DEVICE_ANSWER, category: 'teleport' })],
    ['an urgency outside the taxonomy', JSON.stringify({ ...DEVICE_ANSWER, urgency: 'urgent' })],
    ['a sentiment outside the taxonomy', JSON.stringify({ ...DEVICE_ANSWER, sentiment: 'angry' })],
    ['no order_id', JSON.stringify({ ...DEVICE_ANSWER, order_id: undefined })],
    ['a product that is not a string', JSON.stringify({ ...DEVICE_ANSWER, product: ['jacket'] })],
    ['a customer_name that is null', JSON.stringify({ ...DEVICE_ANSWER, customer_name: null })],
    ['an amount that is a number', JSON.stringify({ ...DEVICE_ANSWER, amount: 89 })],
    ['a JSON array', JSON.stringify([DEVICE_ANSWER])],
  ])('never shows a device answer with %s', async (_case, text) => {
    const r = rig({ bank: BANK, device: { text } });
    const result = await r.router.triage(input(), r.sink);
    expect(single(r.events, 'answer')).toMatchObject({ source: 'in_cloud', answer: CLOUD_ANSWER });
    expect(result).toMatchObject({ source: 'in_cloud', verified: true, answer: CLOUD_ANSWER });
  });
});

describe('the spine: the event stream', () => {
  it('stamps v 1, the ticket ID, seq 0, 1, 2 with no gaps and at from the clock; equal at keeps emission order', async () => {
    const r = rig();
    await r.router.triage(input(), r.sink);
    expect(r.events.map((event) => [event.v, event.ticketId, event.seq])).toEqual(
      r.events.map((_, index) => [1, 'T1', index]),
    );
    expect(r.events.map((event) => event.at)).toEqual([
      1000, 1000, 1000, 1000, 1000, 1000, 1400, 1400, 1400, 1600, 1600,
    ]);
  });

  it('keeps separate seq counters for two tickets triaged at once', async () => {
    const r = rig();
    await Promise.all([
      r.router.triage(input({ ticketId: 'TA' }), r.sink),
      r.router.triage(
        input({ ticketId: 'TB', text: 'Login\nI cannot sign in to my account.' }),
        r.sink,
      ),
    ]);
    const ids = r.events.map((event) => event.ticketId);
    expect(ids.indexOf('TB')).toBeLessThan(ids.lastIndexOf('TA'));
    for (const ticketId of ['TA', 'TB']) {
      const own = r.events.filter((event) => event.ticketId === ticketId);
      expect(own).toHaveLength(11);
      expect(own.map((event) => event.seq)).toEqual(own.map((_, index) => index));
    }
  });

  it('continues the ticket seq through finalize, with a new sink', async () => {
    const r = rig();
    await r.router.triage(input(), r.sink);
    const later: TicketEvent[] = [];
    await r.router.finalize(
      'T1',
      { label: CLOUD_ANSWER, reason: 'confirmed', at: 9000, urgencyChanged: false },
      (event) => {
        later.push(event);
      },
    );
    expect(later.map((event) => [event.type, event.seq])).toEqual([
      ['finalized', 11],
      ['urgency.state', 12],
      ['bank.changed', 13],
    ]);
  });
});

describe('the spine: adapter failures', () => {
  it('turns a device RecordingMiss into error.bug and no device answer', async () => {
    const r = rig({ bank: BANK, device: { error: recordingMiss('device') } });
    const result = await r.router.triage(input(), r.sink);
    expect(types(r.events).slice(4)).toEqual([
      'device.started',
      'error.bug',
      'routed',
      'cloud.send',
      'cloud.done',
      'answer',
    ]);
    expect(single(r.events, 'error.bug')).toMatchObject({
      error: {
        tier: 'device',
        name: 'RecordingMiss',
        message: 'no device recording for key 3f2a9c (T1)',
      },
      where: 'device.generate',
    });
    expect(result).toMatchObject({
      route: 'cloud',
      source: 'in_cloud',
      verified: true,
      answer: CLOUD_ANSWER,
    });
  });

  it('turns a cloud RecordingMiss into error.bug and never answers from the cloud', async () => {
    const r = rig({
      device: { text: JSON.stringify(DEVICE_ANSWER), turns: 2 },
      cloud: { error: recordingMiss('cloud'), turns: 1 },
    });
    const result = await r.router.triage(input(), r.sink);
    expect(types(r.events).slice(4)).toEqual([
      'device.started',
      'cloud.send',
      'error.bug',
      'device.done',
      'gate',
      'gate',
      'answer',
    ]);
    expect(single(r.events, 'error.bug')).toMatchObject({
      error: { tier: 'cloud', name: 'RecordingMiss' },
      where: 'cloud.generate',
    });
    expect(result).toMatchObject({
      route: 'cloud',
      source: 'on_device',
      verified: false,
      answer: DEVICE_ANSWER,
    });
  });

  it('marks Nano unavailable on a device ModelCallError, never as a bug', async () => {
    const captured = { tier: 'device', name: 'UnknownError', message: 'kErrorUnknown' } as const;
    const r = rig({ bank: BANK, device: { error: new ModelCallError(captured) } });
    const result = await r.router.triage(input(), r.sink);
    expect(types(r.events).slice(4)).toEqual([
      'device.started',
      'device.unavailable',
      'routed',
      'cloud.send',
      'cloud.done',
      'answer',
    ]);
    expect(single(r.events, 'device.unavailable')).toMatchObject({
      reason: 'nano_unavailable',
      detail: 'error',
      error: captured,
    });
    expect(result).toMatchObject({ source: 'in_cloud', answer: CLOUD_ANSWER });
  });

  it('marks the cloud unavailable on a cloud ModelCallError and shows the device answer unverified', async () => {
    const captured = {
      tier: 'cloud',
      name: 'FirebaseError',
      code: 'fetch-error',
      status: 401,
      message: 'Firebase App Check token is invalid.',
    } as const;
    const r = rig({ cloud: { error: new ModelCallError(captured), turns: 1 } });
    const result = await r.router.triage(input(), r.sink);
    expect(single(r.events, 'cloud.unavailable')).toMatchObject({
      kind: 'triage',
      error: captured,
    });
    expect(types(r.events)).not.toContain('error.bug');
    expect(result).toMatchObject({
      route: 'cloud',
      source: 'on_device',
      verified: false,
      answer: DEVICE_ANSWER,
    });
  });
});

describe('the spine: one builder per request', () => {
  it('cloudTriageRequest and deviceTriageRequest rebuild exactly the requests the adapter received', async () => {
    const r = rig({ bank: BANK, killSwitch: true });
    await r.router.triage(input(), r.sink);
    const device = callOf(r.calls, 'device').request;
    const cloud = callOf(r.calls, 'cloud').request;
    expect(await cloudTriageRequest('T1', CLEANED, r.policy, sha256Hex)).toEqual(cloud);
    expect(await deviceTriageRequest('T1', device.prompt, sha256Hex)).toEqual(device);
  });

  it('builds the device request from the cleaned ticket and the retrieved labels (D-16)', async () => {
    const r = rig({ bank: BANK });
    await r.router.triage(input(), r.sink);
    const shots = await Promise.all(
      BANK.map(async (entry) => ({
        ticket: { text: entry.inputText, nonce: await nonceOf(entry.inputText) },
        label: entry.output,
      })),
    );
    const prompt = buildTriagePrompt({ text: CLEANED, nonce: await nonceOf(CLEANED) }, shots);
    const device = callOf(r.calls, 'device').request;
    expect(device).toEqual({
      ticketId: 'T1',
      task: 'triage',
      tier: 'device',
      modelId: DEVICE_MODEL_ID,
      schemaVersion: 'triage-1',
      options: {
        mode: 'only_on_device',
        languages: 'en',
        system: (await sha256Hex(SYSTEM_PROMPT_TRIAGE)).slice(0, 16),
        constraint: 'triage-1',
      },
      prompt,
      promptHash: await sha256Hex(prompt),
    });
    expect(DEVICE_MODEL_ID).toBe('chrome-prompt-api');
    expect(single(r.events, 'device.started')).toMatchObject({ promptHash: device.promptHash });
  });

  it('builds the cloud request from the cleaned ticket alone, never with bank examples (D-19)', async () => {
    const r = rig({ bank: BANK, killSwitch: true });
    await r.router.triage(input(), r.sink);
    const prompt = buildCloudTriagePrompt({ text: CLEANED, nonce: await nonceOf(CLEANED) });
    const cloud = callOf(r.calls, 'cloud').request;
    expect(cloud).toEqual({
      ticketId: 'T1',
      task: 'triage',
      tier: 'cloud',
      modelId: 'gemini-3.8-flash',
      schemaVersion: 'triage-1',
      options: {
        mode: 'only_in_cloud',
        thinking: 'LOW',
        schemaBranch: 'responseJsonSchema',
        maxOutputTokens: 4096,
        system: (await sha256Hex(SYSTEM_PROMPT_TRIAGE)).slice(0, 16),
      },
      prompt,
      promptHash: await sha256Hex(prompt),
    });
    expect(cloud.prompt).not.toContain('<example>');
  });
});

describe('the spine: finalize', () => {
  const CORRECTED: TriageAnswer = { ...CLOUD_ANSWER, urgency: 'high' };

  it('emits finalized then bank.changed and upserts the bank entry by ticketId', async () => {
    const r = rig();
    await r.router.triage(input(), r.sink);
    const before = r.events.length;
    await r.router.finalize(
      'T1',
      { label: CLOUD_ANSWER, reason: 'confirmed', at: 9000, urgencyChanged: false },
      r.sink,
    );
    expect(r.events.slice(before)).toMatchObject([
      { type: 'finalized', reason: 'confirmed', label: CLOUD_ANSWER },
      { type: 'urgency.state', state: 'agent_confirmed' },
      {
        type: 'bank.changed',
        op: 'upsert',
        exampleTicketId: 'T1',
        ticketId: 'T1',
        excluded: false,
      },
    ]);
    expect(r.bank.get('T1')).toEqual({
      id: 'T1',
      ticketId: 'T1',
      task: 'triage',
      inputText: CLEANED,
      output: CLOUD_ANSWER,
      source: 'cloud',
      createdAt: 9000,
      uses: 0,
      agreeCount: 0,
      disagreeCount: 0,
      excluded: false,
      version: 'vk-triage',
    });
  });

  it('replaces the entry when the same ticket finalizes again', async () => {
    const r = rig();
    await r.router.triage(input(), r.sink);
    const decision = { reason: 'confirmed', at: 9000, urgencyChanged: false } as const;
    await r.router.finalize('T1', { ...decision, label: CLOUD_ANSWER }, r.sink);
    await r.router.finalize(
      'T1',
      { label: CORRECTED, reason: 'corrected', at: 9500, urgencyChanged: true },
      r.sink,
    );
    expect(r.bank.size).toBe(1);
    expect(r.bank.get('T1')?.output).toEqual(CORRECTED);
    expect(types(r.events).filter((type) => type === 'bank.changed')).toHaveLength(2);
  });

  it('ignores finalize for a ticket it never triaged', async () => {
    const r = rig();
    await r.router.finalize(
      'T404',
      { label: CLOUD_ANSWER, reason: 'confirmed', at: 9000, urgencyChanged: false },
      r.sink,
    );
    expect(r.events).toEqual([]);
    expect(r.bank.size).toBe(0);
  });
});

// D-01: the router is a pure engine. Its sources import only relative modules and the package's
// declared runtime dependencies, and read no wall clock, randomness or DOM global, so time, chance
// and storage reach it only through the injected ports.
describe('router purity', () => {
  const SRC = new URL('../src/', import.meta.url);
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as {
    dependencies?: Record<string, string>;
  };
  const allowed = new Set(Object.keys(manifest.dependencies ?? {}));
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts'))
    .map((path) => ({ path, text: readFileSync(new URL(path, SRC), 'utf8') }));

  it('finds the router sources', () => {
    expect(files.map((file) => file.path)).toEqual(
      expect.arrayContaining(['ports.ts', 'events.ts', 'core/privacy.ts', 'runtime/router.ts']),
    );
  });

  it('imports only relative modules and its declared runtime dependencies', () => {
    const bare = files.flatMap(({ path, text }) =>
      [...text.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)]
        .map((match) => match[1] ?? '')
        .filter((specifier) => !specifier.startsWith('.') && !allowed.has(specifier))
        .map((specifier) => `${path}: ${specifier}`),
    );
    expect(bare).toEqual([]);
  });

  it('reads no wall clock, randomness or DOM global', () => {
    const forbidden =
      /\bDate\.now\s*\(|\bnew Date\s*\(|\bMath\.random\s*\(|\bperformance\.now\s*\(|\b(?:window|document|navigator)\.|\b(?:localStorage|sessionStorage|indexedDB)\b/;
    expect(
      files
        .filter(({ path, text }) =>
          forbidden.test(
            // This explicit Clock port implementation owns wall time; all other globals stay banned.
            path === 'runtime/real-clock.ts'
              ? text.replaceAll('performance.now()', 'injectedTime()')
              : text,
          ),
        )
        .map(({ path }) => path),
    ).toEqual([]);
  });
});
