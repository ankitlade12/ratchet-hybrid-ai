import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { MIN_DWELL_MS } from '../src/core/finalize.ts';
import type { TicketEvent } from '../src/events.ts';
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
} from '../src/lab/memory-stores.ts';
import { createVirtualClock } from '../src/lab/virtual-clock.ts';
import {
  type BankEntry,
  type CapturedError,
  type CloudPermit,
  DEVICE_MODEL_ID,
  type DraftOutcomeInput,
  type DraftReason,
  type EffectivePolicy,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type RouterConfig,
  type TriageInput,
} from '../src/ports.ts';
import { cleanTicket } from '../src/prompts/clean.ts';
import { buildDraftPrompt, DRAFT_PROMPT_VERSION, missingDetails } from '../src/prompts/draft.ts';
import { nonceOf } from '../src/prompts/prompt.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import {
  DRAFT_CLOUD_DEADLINE_MS,
  DRAFT_CLOUD_FIRST_TEXT_MS,
  DRAFT_WATCHDOG_MS,
} from '../src/runtime/draft-constants.ts';
import { createRouter, type Router } from '../src/runtime/router.ts';
import { createDurableMemoryQueue } from './durable-rig.ts';

// Plan 03-12 (D-08 to D-11, D-42): the draft reply as a routed router task. One rig drives router
// instances on shared memory stores and a durable queue, as the Workspace's tab and side panel share
// IndexedDB, with a fake adapter that answers triage with JSON and drafts with plain text, streamed
// in virtual time.

const TEXT = 'Kettle arrived cracked\nHi, my kettle arrived with a cracked lid. Can you help?';
const ANSWER: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'kettle',
  customer_name: '',
  amount: '',
};
const DRAFT = [
  'Hi [customer name],',
  '',
  'I’m sorry your kettle arrived with a cracked lid. Could you share the order number?',
  '',
  'Best regards,',
  '[your name]',
].join('\n');
const CLOUD_DRAFT =
  'Hello [customer name],\n\nThanks for writing in. Could you share the order number?\n\n[your name]';

type CallLog = { ticketId: string; task: ModelRequest['task']; tier: ModelRequest['tier'] };

type DraftCall = {
  text: string;
  chunks?: number;
  // Virtual milliseconds before the first piece, and between the rest.
  firstDelayMs?: number;
  delayMs?: number;
  error?: CapturedError;
  // The call settles only this long after it starts (or never, with Infinity), sending nothing.
  hangMs?: number;
  finishReason?: string;
  // The call goes on after the router aborted it, as an SDK that ignores the signal would.
  ignoreAbort?: boolean;
};

type RigOptions = {
  online?: boolean;
  // With the trust gate on and an empty trust store, every online ticket goes to the cloud.
  trustGate?: boolean;
  vote?: boolean;
  availability?: 'available' | 'unavailable';
  device?: TriageAnswer;
  cloud?: TriageAnswer;
  // How long each triage device call takes, in virtual milliseconds.
  deviceMs?: number;
  draftDevice?: DraftCall;
  // A list scripts each cloud draft call in turn, so the second is the router sending a draft once
  // more; a call past the end of the list is a bug in the test.
  draftCloud?: DraftCall | DraftCall[];
  // Code review IN-03: the availability probe waits for this first, so something can happen
  // between the router's zombie check and its lane request.
  probeGate?: () => Promise<void>;
};

const POLICY: EffectivePolicy = {
  tau: 0.9,
  window: 200,
  shadowRate: 0.2,
  bankMinSize: 20,
  cloudDeadlineMs: 8000,
  draftHeavyEditRatio: 0.3,
  cloudModelId: 'test-cloud',
  thinkingLevel: 'LOW',
  promptVersion: 'v1',
  killSwitch: false,
};
const VERSION_KEYS = { triage: 'v1-triage', urgency: 'v1-urgency', draft: 'v1-draft' };

function pieces(text: string, count: number): string[] {
  const size = Math.max(1, Math.ceil(text.length / Math.max(1, count)));
  const parts: string[] = [];
  for (let start = 0; start < text.length; start += size)
    parts.push(text.slice(start, start + size));
  return parts;
}

function draftRig(options: RigOptions = {}) {
  const clock = createVirtualClock();
  const tickets = createMemoryTicketStore();
  const examples = createMemoryExampleStore();
  const trust = createMemoryTrustStore({ window: 200 });
  const jobs = createDurableMemoryQueue();
  const events: TicketEvent[] = [];
  const requests: ModelRequest[] = [];
  const permits: CloudPermit[] = [];
  const calls: CallLog[] = [];
  const settings = { ...options, online: options.online ?? true };
  let onDeviceCall: ((call: CallLog) => void) | null = null;
  let cloudDraftCalls = 0;
  const hash = async (text: string) => createHash('sha256').update(text).digest('hex');

  // The scripted draft for the next cloud draft call: the one script every time, or the next in a list.
  function cloudDraftScript(): DraftCall | undefined {
    const script = settings.draftCloud;
    if (!Array.isArray(script)) return script;
    const call = script[cloudDraftCalls];
    cloudDraftCalls += 1;
    return call;
  }

  async function draftCall(
    call: DraftCall | undefined,
    request: ModelRequest,
    io: Parameters<ModelAdapter['generate']>[1],
  ) {
    if (call === undefined) throw new Error(`no ${request.tier} draft scripted`);
    const signal = call.ignoreAbort === true ? undefined : io.signal;
    if (call.hangMs !== undefined) {
      await (Number.isFinite(call.hangMs)
        ? clock.sleep(call.hangMs, signal)
        : new Promise<never>(() => {}));
    }
    if (call.error !== undefined) {
      await clock.sleep(call.firstDelayMs ?? 1, signal);
      throw new ModelCallError(call.error);
    }
    let elapsed = 0;
    let firstTextMs: number | null = null;
    for (const [index, piece] of pieces(call.text, call.chunks ?? 1).entries()) {
      const delay = index === 0 ? (call.firstDelayMs ?? 1) : (call.delayMs ?? 1);
      await clock.sleep(delay, signal);
      elapsed += delay;
      firstTextMs ??= elapsed;
      io.onText?.(piece, elapsed);
    }
    return {
      text: call.text,
      source: request.tier === 'device' ? ('on_device' as const) : ('in_cloud' as const),
      latencyMs: elapsed,
      firstTextMs,
      finishReason: call.finishReason ?? 'STOP',
      usage: null,
    };
  }

  const adapter: ModelAdapter = {
    kind: 'recorded',
    availability: async () => {
      await settings.probeGate?.();
      return settings.availability ?? 'available';
    },
    async generate(request, io) {
      requests.push(request);
      const log = { ticketId: request.ticketId, task: request.task, tier: request.tier };
      calls.push(log);
      if (io.permit !== undefined) permits.push(io.permit);
      if (request.tier === 'cloud') {
        // Every cloud call carries its own ticket's permit, after its write-ahead ledger entry.
        expect(io.permit?.ticketId).toBe(request.ticketId);
        expect((await tickets.sends(request.ticketId)).at(-1)?.promptHash).toBe(request.promptHash);
      } else {
        onDeviceCall?.(log);
      }
      if (request.task === 'draft') {
        if (request.tier === 'cloud') expect(io.permit?.kind).toBe('draft');
        return draftCall(
          request.tier === 'device' ? settings.draftDevice : cloudDraftScript(),
          request,
          io,
        );
      }
      if (request.tier === 'device') await clock.sleep(settings.deviceMs ?? 1);
      else await clock.sleep(1, io.signal);
      const answer = request.tier === 'device' ? settings.device : settings.cloud;
      return {
        text:
          request.task === 'urgency_check'
            ? JSON.stringify({ urgency: 'medium' })
            : JSON.stringify(answer ?? ANSWER),
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 1,
        firstTextMs: 1,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
  const config: RouterConfig = {
    name: 'draft-test',
    route: 'device-first',
    answerer: 'model',
    retrieval: settings.vote === true,
    shadow: false,
    gates: { trust: settings.trustGate ?? false, vote: settings.vote === true, validity: true },
  };
  const router = (): Router =>
    createRouter({
      adapter,
      examples,
      retriever: examples.retriever(),
      tickets,
      jobs,
      trust,
      policy: { snapshot: () => POLICY },
      config,
      clock,
      hash,
      rng: { next: () => 0.99 },
      versionKeys: VERSION_KEYS,
      connectivity: () => settings.online,
    });
  const sink = (event: TicketEvent) => {
    events.push(event);
  };
  const input = (extra: Partial<TriageInput> = {}): TriageInput => ({
    ticketId: 'T',
    text: TEXT,
    localOnly: false,
    online: settings.online,
    ...extra,
  });
  return {
    clock,
    tickets,
    examples,
    trust,
    events,
    requests,
    permits,
    calls,
    settings,
    hash,
    router,
    sink,
    input,
    triage: (on: Router, extra: Partial<TriageInput> = {}) =>
      clock.runUntil(on.triage(input(extra), sink)),
    draft: (on: Router, reason: DraftReason = 'auto', ticketId = 'T') =>
      clock.runUntil(on.draft(ticketId, { reason }, sink)),
    outcome: (on: Router, outcome: DraftOutcomeInput, ticketId = 'T') =>
      clock.runUntil(on.draftOutcome(ticketId, outcome, sink)),
    // Resolves when the next device call reaches the adapter.
    nextDeviceCall: () =>
      new Promise<CallLog>((resolve) => {
        onDeviceCall = (call) => {
          onDeviceCall = null;
          resolve(call);
        };
      }),
    types: (ticketId = 'T', from = 0) =>
      events
        .slice(from)
        .filter((event) => event.ticketId === ticketId)
        .map((event) => event.type),
    of<K extends TicketEvent['type']>(type: K, ticketId = 'T', from = 0) {
      return events
        .slice(from)
        .filter(
          (event): event is Extract<TicketEvent, { type: K }> =>
            event.type === type && event.ticketId === ticketId,
        );
    },
  };
}

type Rig = ReturnType<typeof draftRig>;

// The draft request's prompt as the router must build it: the cleaned ticket in its nonce
// delimiters, with the label shown and the details it lacks (D-10).
async function expectedPrompt(rig: Rig, label: TriageAnswer, text = TEXT): Promise<string> {
  const cleaned = cleanTicket(text);
  return buildDraftPrompt(
    { text: cleaned, nonce: await nonceOf(cleaned, rig.hash) },
    label,
    missingDetails(label),
  );
}

// Three bank examples like the ticket, all filed under another category, so the example vote
// disagrees with Nano's damaged_item; or, given a category and a marker, ones that agree.
async function seedDisagreeingVote(
  rig: Rig,
  category: TriageAnswer['category'] = 'wrong_item',
  marker = '',
): Promise<void> {
  for (const id of ['E1', 'E2', 'E3']) {
    const entry: BankEntry = {
      id,
      ticketId: id,
      task: 'triage',
      inputText: cleanTicket(`${TEXT}${marker}`),
      output: { ...ANSWER, category },
      source: 'agent',
      createdAt: 0,
      uses: 0,
      agreeCount: 0,
      disagreeCount: 0,
      excluded: false,
      version: 'v1-triage',
    };
    await rig.examples.upsert(entry);
  }
}

describe('a device-answered ticket drafts on the device (D-09)', () => {
  test('draft(auto) streams draft.started, deltas and draft.done with the whole text, and keeps it in the snapshot', async () => {
    const r = draftRig({ draftDevice: { text: DRAFT, chunks: 3 } });
    const a = r.router();
    const shown = await r.triage(a);
    expect(shown.source).toBe('on_device');
    const from = r.events.length;
    await r.draft(a);

    expect(r.types('T', from)).toEqual([
      'draft.started',
      'draft.delta',
      'draft.delta',
      'draft.delta',
      'draft.done',
    ]);
    const request = r.requests.at(-1);
    expect(request).toMatchObject({
      ticketId: 'T',
      task: 'draft',
      tier: 'device',
      modelId: DEVICE_MODEL_ID,
      schemaVersion: DRAFT_PROMPT_VERSION,
    });
    expect(request?.prompt).toBe(await expectedPrompt(r, ANSWER));
    const [started] = r.of('draft.started', 'T', from);
    expect(started).toMatchObject({
      tier: 'device',
      reason: 'auto',
      promptHash: request?.promptHash,
    });
    const deltas = r.of('draft.delta', 'T', from);
    expect(deltas.map((delta) => delta.text).join('')).toBe(DRAFT);
    const [done] = r.of('draft.done', 'T', from);
    expect(done).toMatchObject({ tier: 'device', text: DRAFT });
    expect(done?.latencyMs).toBeGreaterThan(0);

    // A device draft writes nothing to the ledger and needs no permit: its text stays here.
    expect((await r.tickets.sends('T')).map((entry) => entry.kind)).not.toContain('draft');
    expect(r.permits.filter((permit) => permit.kind === 'draft')).toEqual([]);
    expect((await r.tickets.loadState('T'))?.draft).toEqual({
      tier: 'device',
      reason: 'auto',
      promptHash: request?.promptHash,
      text: DRAFT,
      textHash: await r.hash(DRAFT),
      doneAt: done?.at,
      latencyMs: done?.latencyMs,
      regenerations: 0,
    });
  });

  test('the draft waits in the lane’s draft class: a triage queued meanwhile goes first', async () => {
    const r = draftRig({ deviceMs: 5_000, draftDevice: { text: DRAFT } });
    const a = r.router();
    await r.triage(a);
    // Another ticket's triage holds the device lane for 5 s.
    const holding = r.nextDeviceCall();
    const first = a.triage(r.input({ ticketId: 'U' }), r.sink);
    expect(await r.clock.runUntil(holding)).toMatchObject({ ticketId: 'U', task: 'triage' });
    const calls = r.calls.length;
    // The draft asks for the lane, then a new ticket's triage does.
    const drafting = a.draft('T', { reason: 'auto' }, r.sink);
    const next = a.triage(r.input({ ticketId: 'V' }), r.sink);
    await r.clock.runUntil(Promise.all([first, drafting, next]));

    expect(
      r.calls
        .slice(calls)
        .filter((call) => call.tier === 'device')
        .map((call) => `${call.ticketId}:${call.task}`),
    ).toEqual(['V:triage', 'T:draft']);
    expect(r.of('draft.done')).toHaveLength(1);
  });
});

describe('a cloud-answered ticket drafts in the cloud (D-09)', () => {
  test('a draft permit, then the write-ahead ledger entry, then draft.started, cloud.send, deltas and draft.done', async () => {
    const r = draftRig({ trustGate: true, draftCloud: { text: CLOUD_DRAFT, chunks: 2 } });
    const a = r.router();
    const shown = await r.triage(a);
    expect(shown.source).toBe('in_cloud');
    const from = r.events.length;
    await r.draft(a);

    expect(r.types('T', from)).toEqual([
      'draft.started',
      'cloud.send',
      'draft.delta',
      'draft.delta',
      'cloud.done',
      'draft.done',
    ]);
    const request = r.requests.at(-1);
    expect(request).toMatchObject({
      ticketId: 'T',
      task: 'draft',
      tier: 'cloud',
      modelId: POLICY.cloudModelId,
      schemaVersion: DRAFT_PROMPT_VERSION,
    });
    expect(request?.prompt).toBe(await expectedPrompt(r, ANSWER));
    // The rig checked the permit's kind and the ledger entry before the call went out.
    expect(r.permits.at(-1)).toMatchObject({ ticketId: 'T', kind: 'draft' });
    const ledger = await r.tickets.sends('T');
    expect(ledger.map((entry) => entry.kind)).toEqual(['triage', 'draft']);
    expect(ledger.at(-1)?.promptHash).toBe(request?.promptHash);
    const [started] = r.of('draft.started', 'T', from);
    expect(started).toMatchObject({ tier: 'cloud', reason: 'auto' });
    expect(r.of('cloud.send', 'T', from)).toMatchObject([
      { kind: 'draft', promptHash: request?.promptHash },
    ]);
    expect(r.of('cloud.done', 'T', from)).toMatchObject([{ kind: 'draft' }]);
    expect(r.of('draft.done', 'T', from)).toMatchObject([{ tier: 'cloud', text: CLOUD_DRAFT }]);
    expect((await r.tickets.loadState('T'))?.draft).toMatchObject({
      tier: 'cloud',
      reason: 'auto',
      text: CLOUD_DRAFT,
    });
  });
});

describe('draft trust records only device drafts the agent copied after the dwell (D-11)', () => {
  async function deviceDrafted(options: RigOptions = {}) {
    const r = draftRig({ draftDevice: { text: DRAFT, chunks: 2 }, ...options });
    const a = r.router();
    await r.triage(a);
    await r.draft(a);
    const [done] = r.of('draft.done');
    expect(done, 'the device draft finished').toBeDefined();
    return { r, a, doneAt: done?.at ?? 0 };
  }

  test('a Copy of the unchanged draft 6 s after it finished agrees', async () => {
    const { r, a, doneAt } = await deviceDrafted();
    const from = r.events.length;
    await r.outcome(a, { action: 'copied', finalText: DRAFT, at: doneAt + 6_000 });
    expect(r.of('trust.updated', 'T', from)).toMatchObject([
      { group: 'draft', agree: true, n: 1, versionKey: VERSION_KEYS.draft },
    ]);
    expect(await r.trust.snapshot('draft', VERSION_KEYS.draft)).toMatchObject({ n: 1, agree: 1 });
  });

  test('a Copy before the dwell records nothing', async () => {
    const { r, a, doneAt } = await deviceDrafted();
    const from = r.events.length;
    await r.outcome(a, {
      action: 'copied',
      finalText: DRAFT,
      at: doneAt + MIN_DWELL_MS - 2_000,
    });
    expect(r.types('T', from)).toEqual([]);
    expect(await r.trust.snapshot('draft', VERSION_KEYS.draft)).toMatchObject({ n: 0 });
  });

  test('a heavily edited Copy disagrees, and a later outcome replaces the earlier one', async () => {
    const { r, a, doneAt } = await deviceDrafted();
    await r.outcome(a, { action: 'copied', finalText: DRAFT, at: doneAt + 6_000 });
    const from = r.events.length;
    await r.outcome(a, {
      action: 'copied',
      finalText: 'Hello, we are refunding you today.',
      at: doneAt + 9_000,
    });
    expect(r.of('trust.updated', 'T', from)).toMatchObject([{ group: 'draft', agree: false }]);
    expect(await r.trust.snapshot('draft', VERSION_KEYS.draft)).toMatchObject({ n: 1, agree: 0 });
  });

  test('a cloud draft records nothing', async () => {
    const r = draftRig({ trustGate: true, draftCloud: { text: CLOUD_DRAFT } });
    const a = r.router();
    await r.triage(a);
    await r.draft(a);
    const [done] = r.of('draft.done');
    const from = r.events.length;
    await r.outcome(a, { action: 'copied', finalText: CLOUD_DRAFT, at: (done?.at ?? 0) + 6_000 });
    expect(r.types('T', from)).toEqual([]);
    expect(await r.trust.snapshot('draft', VERSION_KEYS.draft)).toMatchObject({ n: 0 });
  });

  test('a device draft on a ticket whose example vote disagreed records nothing (Pitfall 6)', async () => {
    const r = draftRig({ vote: true, draftDevice: { text: DRAFT } });
    await seedDisagreeingVote(r);
    const a = r.router();
    // Local only keeps the ticket on the device although the vote disagreed with Nano.
    const shown = await r.triage(a, { localOnly: true });
    expect(shown.source).toBe('on_device');
    expect(r.of('gate').find((gate) => gate.gate === 2)).toMatchObject({ pass: false });
    await r.draft(a);
    const [done] = r.of('draft.done');
    expect(done).toMatchObject({ tier: 'device' });
    const from = r.events.length;
    await r.outcome(a, { action: 'copied', finalText: DRAFT, at: (done?.at ?? 0) + 6_000 });
    expect(r.types('T', from)).toEqual([]);
  });
});

describe('another router instance records the outcome from the snapshot (D-11, D-13)', () => {
  test('router B rehydrates A’s device draft and records the same trust as A would', async () => {
    const outcomes: Record<string, unknown>[] = [];
    for (const recorder of ['A', 'B'] as const) {
      const r = draftRig({ draftDevice: { text: DRAFT, chunks: 2 } });
      const a = r.router();
      await r.triage(a);
      await r.draft(a);
      const [done] = r.of('draft.done');
      const by = recorder === 'A' ? a : r.router();
      const from = r.events.length;
      await r.outcome(by, { action: 'copied', finalText: DRAFT, at: (done?.at ?? 0) + 6_000 });
      const [updated] = r.of('trust.updated', 'T', from);
      expect(updated, recorder).toBeDefined();
      const { group, bound, n, agree, versionKey, demoted } = updated ?? {};
      outcomes.push({ group, bound, n, agree, versionKey, demoted });
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
    expect(outcomes[0]).toMatchObject({ group: 'draft', agree: true, n: 1 });
  });

  test('with no draft in the snapshot, router B records nothing and says nothing', async () => {
    const r = draftRig({ draftDevice: { text: DRAFT } });
    await r.triage(r.router());
    const from = r.events.length;
    await r.outcome(r.router(), { action: 'copied', finalText: DRAFT, at: 60_000 });
    expect(r.events.slice(from)).toEqual([]);
    expect(await r.trust.snapshot('draft', VERSION_KEYS.draft)).toMatchObject({ n: 0 });
  });
});

// A ticket whose zero-shot triage prompt still fits Nano's triage budget while its draft prompt is
// over the draft limit (9,216 tokens less the 1,024 reserve, by ceil(chars / 3)).
const LONG = `Kettle arrived cracked\n${'The kettle lid arrived cracked again. '.repeat(610)}`;

describe('a draft prompt too long for Nano’s draft limit (D-10)', () => {
  test('an online device-answered ticket drafts in the cloud instead', async () => {
    const r = draftRig({ draftCloud: { text: CLOUD_DRAFT } });
    const a = r.router();
    const shown = await r.triage(a, { text: LONG });
    expect(shown.source).toBe('on_device');
    const from = r.requests.length;
    await r.draft(a);
    expect(r.requests.slice(from).map((request) => `${request.task}:${request.tier}`)).toEqual([
      'draft:cloud',
    ]);
    expect(r.of('draft.started')).toMatchObject([{ tier: 'cloud', reason: 'auto' }]);
    expect(r.of('draft.done')).toMatchObject([{ tier: 'cloud', text: CLOUD_DRAFT }]);
  });

  test('Local only or offline, it is too long for the device and nothing leaves it', async () => {
    for (const extra of [{ localOnly: true }, { online: false }] as const) {
      const r = draftRig({ online: extra.online ?? true, draftDevice: { text: DRAFT } });
      const a = r.router();
      expect((await r.triage(a, { text: LONG, ...extra })).source).toBe('on_device');
      const from = r.events.length;
      const requests = r.requests.length;
      await r.draft(a);
      expect(r.types('T', from)).toEqual(['draft.unavailable']);
      expect(r.of('draft.unavailable', 'T', from)).toMatchObject([
        { reason: 'too_long_for_device', error: null },
      ]);
      expect(r.requests.length).toBe(requests);
      expect((await r.tickets.sends('T')).map((entry) => entry.kind)).not.toContain('draft');
    }
  });
});

describe('a device draft that fails (D-09)', () => {
  const FAILED: CapturedError = {
    tier: 'device',
    name: 'UnknownError',
    message: 'Model execution service is not available',
  };

  test('on an online ticket that may use the cloud, the cloud drafts it, labeled as the fallback', async () => {
    const r = draftRig({
      draftDevice: { text: DRAFT, error: FAILED },
      draftCloud: { text: CLOUD_DRAFT },
    });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);
    expect(r.types('T', from)).toEqual([
      'draft.started',
      'draft.started',
      'cloud.send',
      'draft.delta',
      'cloud.done',
      'draft.done',
    ]);
    expect(r.of('draft.started', 'T', from)).toMatchObject([
      { tier: 'device', reason: 'auto' },
      { tier: 'cloud', reason: 'fallback' },
    ]);
    expect(r.permits.at(-1)).toMatchObject({ kind: 'draft' });
    expect((await r.tickets.loadState('T'))?.draft).toMatchObject({
      tier: 'cloud',
      reason: 'fallback',
    });
  });

  test('offline or Local only, the draft is unavailable on this device, never the cloud', async () => {
    for (const extra of [{ online: false }, { localOnly: true }] as const) {
      const r = draftRig({
        online: extra.online ?? true,
        draftDevice: { text: DRAFT, error: FAILED },
        draftCloud: { text: CLOUD_DRAFT },
      });
      const a = r.router();
      await r.triage(a, extra);
      const from = r.events.length;
      await r.draft(a);
      expect(r.types('T', from)).toEqual(['draft.started', 'draft.unavailable']);
      expect(r.of('draft.unavailable', 'T', from)).toMatchObject([
        {
          reason: extra.localOnly === true ? 'local_only' : 'offline',
          error: { name: 'UnknownError' },
        },
      ]);
      expect(
        r.requests.filter((request) => request.tier === 'cloud' && request.task === 'draft'),
      ).toEqual([]);
      expect((await r.tickets.sends('T')).map((entry) => entry.kind)).not.toContain('draft');
    }
  });

  test('Nano gone since the triage: the probe says so before any call, and the cloud drafts it', async () => {
    const r = draftRig({ draftDevice: { text: DRAFT }, draftCloud: { text: CLOUD_DRAFT } });
    const a = r.router();
    await r.triage(a);
    r.settings.availability = 'unavailable';
    const from = r.requests.length;
    await r.draft(a);
    expect(r.requests.slice(from).map((request) => `${request.task}:${request.tier}`)).toEqual([
      'draft:cloud',
    ]);
    expect(r.of('draft.started')).toMatchObject([{ tier: 'cloud', reason: 'fallback' }]);
  });

  // Code review IN-03: a triage's call ahead turns zombie while the draft probes Nano. The draft
  // never queues behind that call's unbounded settle: the cloud drafts it at once.
  test('a zombie marked while the draft probes Nano sends the draft to the cloud, not behind it', async () => {
    const r = draftRig({ draftDevice: { text: DRAFT }, draftCloud: { text: CLOUD_DRAFT } });
    const a = r.router();
    await r.triage(a);
    // Ticket U's device call holds the lane and will outlive its 20 s watchdog.
    r.settings.deviceMs = 25_000;
    const u = a.triage(
      r.input({ ticketId: 'U', text: 'Where is my parcel? It is a week late.' }),
      r.sink,
    );
    await r.clock.runUntil(r.clock.sleep(19_998));
    // The draft's probe takes 5 ms, and U's watchdog fires during it.
    r.settings.probeGate = () => r.clock.sleep(5);
    const from = r.events.length;
    await r.clock.runUntil(Promise.all([u, a.draft('T', { reason: 'auto' }, r.sink)]));
    expect(r.of('draft.started', 'T', from)).toMatchObject([{ tier: 'cloud', reason: 'fallback' }]);
    expect(r.calls.filter((call) => call.ticketId === 'T' && call.task === 'draft')).toEqual([
      { ticketId: 'T', task: 'draft', tier: 'cloud' },
    ]);
  });

  test('a device draft that never settles is abandoned 45 s after it got the lane, held as a zombie, and the cloud drafts it', async () => {
    const r = draftRig({
      draftDevice: { text: DRAFT, hangMs: 60_000 },
      draftCloud: { text: CLOUD_DRAFT },
    });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);
    const [device, cloud] = r.of('draft.started', 'T', from);
    expect(device).toMatchObject({ tier: 'device' });
    expect(cloud).toMatchObject({ tier: 'cloud', reason: 'fallback' });
    expect((cloud?.at ?? 0) - (device?.at ?? 0)).toBe(DRAFT_WATCHDOG_MS);
    expect(
      r
        .of('draft.delta', 'T', from)
        .map((delta) => delta.text)
        .join(''),
    ).toBe(CLOUD_DRAFT);
    // The abandoned call keeps the lane until it settles, 60 s after it started.
    expect(a.health().deviceZombie).toBe(true);
  });
});

describe('cloud draft deadlines (D-42)', () => {
  // The one script serves every cloud draft call, so the second send stalls too: the whole sequence
  // of a stalled draft is pinned under "a stalled cloud draft is sent once more", below.
  test('no text 10 s after it was sent is a cloud timeout', async () => {
    const r = draftRig({
      trustGate: true,
      draftCloud: { text: CLOUD_DRAFT, firstDelayMs: 12_000 },
    });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);
    const [send] = r.of('cloud.send', 'T', from);
    const [timeout] = r.of('cloud.timeout', 'T', from);
    expect(timeout).toMatchObject({ kind: 'draft', deadlineMs: DRAFT_CLOUD_FIRST_TEXT_MS });
    expect((timeout?.at ?? 0) - (send?.at ?? 0)).toBe(DRAFT_CLOUD_FIRST_TEXT_MS);
    expect(r.of('draft.unavailable', 'T', from)).toMatchObject([
      { reason: 'cloud_timeout', error: null },
    ]);
    // Written ahead: a timed-out draft still reads as sent, each of its two sends.
    expect((await r.tickets.sends('T')).map((entry) => entry.kind)).toEqual([
      'triage',
      'draft',
      'draft',
    ]);
  });

  // Code review WR-05: a draft that came back cut off at the output cap, or empty, says nothing
  // about the cloud's health, so it opens no backoff: the next ticket still reaches the cloud. A
  // call that failed to get a draft at all still does.
  test.each([
    ['cut off at the output cap', { text: CLOUD_DRAFT, finishReason: 'MAX_TOKENS' }],
    ['that came back empty', { text: '  ' }],
    [
      'cut off as the live adapter throws it',
      {
        text: '',
        error: {
          tier: 'cloud',
          name: 'CloudOutputError',
          code: 'max-tokens',
          message: 'The draft reached its output limit',
        },
      },
    ],
  ] as const)(
    'a draft %s is unavailable, and opens no cloud backoff',
    async (_name, draftCloud) => {
      const r = draftRig({ trustGate: true, draftCloud });
      const a = r.router();
      await r.triage(a);
      const from = r.events.length;
      await r.draft(a);
      expect(r.of('draft.unavailable', 'T', from)).toMatchObject([{ reason: 'cloud_unavailable' }]);
      expect(a.health().blockedUntil).toBeLessThanOrEqual(r.clock.now());
      await r.triage(a, { ticketId: 'U', text: 'Where is my parcel? It is a week late.' });
      expect(r.calls.filter((call) => call.ticketId === 'U' && call.tier === 'cloud')).toHaveLength(
        1,
      );
      expect(r.of('cloud.unavailable', 'U')).toEqual([]);
    },
  );

  test('a draft call that failed to reach the cloud still opens the backoff', async () => {
    const r = draftRig({
      trustGate: true,
      draftCloud: {
        text: '',
        error: {
          tier: 'cloud',
          name: 'FirebaseError',
          code: 'fetch-error',
          status: 503,
          message: 'unavailable',
        },
      },
    });
    const a = r.router();
    await r.triage(a);
    await r.draft(a);
    expect(a.health().blockedUntil).toBeGreaterThan(r.clock.now());
  });

  test('text by 10 s but not done by 30 s is a cloud timeout too', async () => {
    const r = draftRig({
      trustGate: true,
      draftCloud: { text: CLOUD_DRAFT, chunks: 10, firstDelayMs: 1_000, delayMs: 5_000 },
    });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);
    const [send] = r.of('cloud.send', 'T', from);
    const [timeout] = r.of('cloud.timeout', 'T', from);
    expect(r.of('draft.delta', 'T', from).length).toBeGreaterThan(0);
    expect(timeout).toMatchObject({ kind: 'draft', deadlineMs: DRAFT_CLOUD_DEADLINE_MS });
    expect((timeout?.at ?? 0) - (send?.at ?? 0)).toBe(DRAFT_CLOUD_DEADLINE_MS);
    expect(r.types('T', from).at(-1)).toBe('draft.unavailable');
    expect(r.of('draft.done', 'T', from)).toEqual([]);
  });
});

// Phase 4 close: measured live, about 1 in 5 cloud calls stalls with no response for 8 s or more,
// and the same request sent again answers in about 2.5 s. A cloud draft that got no text by
// DRAFT_CLOUD_FIRST_TEXT_MS is sent once more, under the same permit, Local only and revision
// checks and the same write-ahead entry as the first send. Every other way a draft can end is as it
// was, and while it is sent again the draft says nothing, so the card never reads "unavailable".
describe('a stalled cloud draft is sent once more (D-42)', () => {
  const STALL: DraftCall = { text: CLOUD_DRAFT, firstDelayMs: DRAFT_CLOUD_FIRST_TEXT_MS + 2_000 };
  const cloudDrafts = (r: Rig) =>
    r.calls.filter((call) => call.task === 'draft' && call.tier === 'cloud').length;
  const draftSends = async (r: Rig) =>
    (await r.tickets.sends('T')).filter((entry) => entry.kind === 'draft').length;

  test('no text by 10 s and the second send answers: the draft completes, and says nothing of the stall but its timeout', async () => {
    const r = draftRig({ trustGate: true, draftCloud: [STALL, { text: CLOUD_DRAFT, chunks: 2 }] });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);

    expect(r.types('T', from)).toEqual([
      'draft.started',
      'cloud.send',
      'cloud.timeout',
      'cloud.send',
      'draft.delta',
      'draft.delta',
      'cloud.done',
      'draft.done',
    ]);
    const [first, second] = r.of('cloud.send', 'T', from);
    const [timeout] = r.of('cloud.timeout', 'T', from);
    expect(timeout).toMatchObject({ kind: 'draft', deadlineMs: DRAFT_CLOUD_FIRST_TEXT_MS });
    expect((timeout?.at ?? 0) - (first?.at ?? 0)).toBe(DRAFT_CLOUD_FIRST_TEXT_MS);
    expect(second).toMatchObject({ kind: 'draft', promptHash: first?.promptHash });
    expect(r.of('draft.started', 'T', from)).toMatchObject([{ tier: 'cloud', reason: 'auto' }]);
    expect(
      r
        .of('draft.delta', 'T', from)
        .map((delta) => delta.text)
        .join(''),
    ).toBe(CLOUD_DRAFT);
    expect(r.of('draft.done', 'T', from)).toMatchObject([{ tier: 'cloud', text: CLOUD_DRAFT }]);
    expect((await r.tickets.loadState('T'))?.draft).toMatchObject({
      tier: 'cloud',
      reason: 'auto',
      text: CLOUD_DRAFT,
    });
    // Each send was permitted and written ahead: the ledger reads two drafts sent.
    expect(cloudDrafts(r)).toBe(2);
    expect(r.permits.filter((permit) => permit.kind === 'draft')).toHaveLength(2);
    expect((await r.tickets.sends('T')).map((entry) => entry.kind)).toEqual([
      'triage',
      'draft',
      'draft',
    ]);
  });

  test('no text from the second send either: the draft ends as a lone stall always did, after one more send and never a third', async () => {
    const r = draftRig({ trustGate: true, draftCloud: [STALL, STALL, { text: CLOUD_DRAFT }] });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);

    expect(r.types('T', from)).toEqual([
      'draft.started',
      'cloud.send',
      'cloud.timeout',
      'cloud.send',
      'cloud.timeout',
      'draft.unavailable',
    ]);
    const sends = r.of('cloud.send', 'T', from);
    const timeouts = r.of('cloud.timeout', 'T', from);
    expect(timeouts).toMatchObject([
      { kind: 'draft', deadlineMs: DRAFT_CLOUD_FIRST_TEXT_MS },
      { kind: 'draft', deadlineMs: DRAFT_CLOUD_FIRST_TEXT_MS },
    ]);
    // The second send has its own first-text deadline, from its own start.
    expect((timeouts[1]?.at ?? 0) - (sends[1]?.at ?? 0)).toBe(DRAFT_CLOUD_FIRST_TEXT_MS);
    expect(r.of('draft.unavailable', 'T', from)).toMatchObject([
      { reason: 'cloud_timeout', error: null },
    ]);
    expect(cloudDrafts(r)).toBe(2);
    // Written ahead: each of the two sends reads as sent.
    expect((await r.tickets.sends('T')).map((entry) => entry.kind)).toEqual([
      'triage',
      'draft',
      'draft',
    ]);

    // The manual Retry draft is still there, and it is a send of its own.
    const retried = r.events.length;
    await r.draft(a, 'retry');
    expect(r.of('draft.done', 'T', retried)).toMatchObject([{ tier: 'cloud', text: CLOUD_DRAFT }]);
    expect(cloudDrafts(r)).toBe(3);
  });

  test('text by 10 s but not done by 30 s is not sent again: the draft had begun', async () => {
    const r = draftRig({
      trustGate: true,
      draftCloud: [
        { text: CLOUD_DRAFT, chunks: 10, firstDelayMs: 1_000, delayMs: 5_000 },
        { text: CLOUD_DRAFT },
      ],
    });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);

    const types = r.types('T', from);
    expect(types.slice(0, 2)).toEqual(['draft.started', 'cloud.send']);
    expect(types.slice(-2)).toEqual(['cloud.timeout', 'draft.unavailable']);
    expect(types.filter((type) => type === 'cloud.send')).toHaveLength(1);
    expect(r.of('cloud.timeout', 'T', from)).toMatchObject([
      { kind: 'draft', deadlineMs: DRAFT_CLOUD_DEADLINE_MS },
    ]);
    expect(r.of('draft.unavailable', 'T', from)).toMatchObject([{ reason: 'cloud_timeout' }]);
    expect(r.of('draft.done', 'T', from)).toEqual([]);
    expect(cloudDrafts(r)).toBe(1);
    expect(await draftSends(r)).toBe(1);
  });

  test.each([
    [
      'a call that failed',
      {
        text: '',
        error: {
          tier: 'cloud',
          name: 'FirebaseError',
          code: 'fetch-error',
          status: 503,
          message: 'unavailable',
        },
      },
    ],
    ['a draft cut off at the output cap', { text: CLOUD_DRAFT, finishReason: 'MAX_TOKENS' }],
    ['a draft that came back empty', { text: '  ' }],
  ] as const)('%s is not sent again', async (_name, failing) => {
    const r = draftRig({ trustGate: true, draftCloud: [failing, { text: CLOUD_DRAFT }] });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);

    expect(r.of('cloud.timeout', 'T', from)).toEqual([]);
    expect(r.of('draft.unavailable', 'T', from)).toMatchObject([{ reason: 'cloud_unavailable' }]);
    expect(r.of('draft.done', 'T', from)).toEqual([]);
    expect(r.of('cloud.send', 'T', from)).toHaveLength(1);
    expect(cloudDrafts(r)).toBe(1);
    expect(await draftSends(r)).toBe(1);
  });

  test('a first call that ignores the abort and sends text late never joins the second send’s draft', async () => {
    const STALE = 'Text from the send that was given up on. ';
    const r = draftRig({
      trustGate: true,
      draftCloud: [
        { text: STALE, firstDelayMs: DRAFT_CLOUD_FIRST_TEXT_MS + 2_000, ignoreAbort: true },
        { text: CLOUD_DRAFT, chunks: 4, firstDelayMs: 500, delayMs: 3_000 },
      ],
    });
    const a = r.router();
    await r.triage(a);
    const from = r.events.length;
    await r.draft(a);

    // The stale text arrives at 12 s, between the second send's first and second pieces.
    expect(
      r
        .of('draft.delta', 'T', from)
        .map((delta) => delta.text)
        .join(''),
    ).toBe(CLOUD_DRAFT);
    expect(r.of('draft.done', 'T', from)).toMatchObject([{ text: CLOUD_DRAFT }]);
    expect(r.of('draft.unavailable', 'T', from)).toEqual([]);
  });

  describe('it is not sent again when the second send could not be made', () => {
    // The first send stalls; 5 s into the stall `change` happens; the second send is never made, and
    // the draft ends exactly as a lone stall did: the timeout, then unavailable.
    async function stalledAnd(
      change: (r: Rig, a: Router) => Promise<unknown>,
      options: RigOptions = {},
    ) {
      const r = draftRig({
        trustGate: true,
        draftCloud: [STALL, { text: CLOUD_DRAFT }],
        ...options,
      });
      const a = r.router();
      await r.triage(a);
      const from = r.events.length;
      const drafting = a.draft('T', { reason: 'auto' }, r.sink);
      await r.clock.runUntil(r.clock.sleep(5_000));
      await change(r, a);
      await r.clock.runUntil(drafting);
      return { r, from };
    }

    async function endedAsAStall(r: Rig, from: number) {
      expect(r.types('T', from)).toEqual([
        'draft.started',
        'cloud.send',
        'cloud.timeout',
        'draft.unavailable',
      ]);
      expect(r.of('cloud.timeout', 'T', from)).toMatchObject([
        { kind: 'draft', deadlineMs: DRAFT_CLOUD_FIRST_TEXT_MS },
      ]);
      expect(r.of('draft.unavailable', 'T', from)).toMatchObject([
        { reason: 'cloud_timeout', error: null },
      ]);
      expect(cloudDrafts(r)).toBe(1);
    }

    test.each([
      ['this router', (r: Rig, a: Router) => r.clock.runUntil(a.makeLocalOnly('T', r.sink))],
      ['another router', (r: Rig) => r.clock.runUntil(r.router().makeLocalOnly('T', r.sink))],
    ])('Local only turned on during the stall, from %s', async (_name, change) => {
      const { r, from } = await stalledAnd(change);
      await endedAsAStall(r, from);
      // Nothing more was written or permitted for the ticket's text.
      expect(await draftSends(r)).toBe(1);
      expect(r.permits.filter((permit) => permit.kind === 'draft')).toHaveLength(1);
    });

    test('going offline during the stall', async () => {
      const { r, from } = await stalledAnd(async (rig) => {
        rig.settings.online = false;
      });
      await endedAsAStall(r, from);
      expect(await draftSends(r)).toBe(1);
    });

    test('a newer triage of the ticket during the stall: the superseded draft says nothing more', async () => {
      const { r, from } = await stalledAnd((rig, a) =>
        rig.triage(a, { text: 'Where is my parcel? It is a week late.' }),
      );
      expect(r.of('cloud.timeout', 'T', from)).toEqual([]);
      expect(r.of('draft.unavailable', 'T', from)).toEqual([]);
      expect(r.of('draft.done', 'T', from)).toEqual([]);
      expect(cloudDrafts(r)).toBe(1);
      expect(await draftSends(r)).toBe(1);
    });

    // The second send is written ahead like the first, and Local only can land while that entry is
    // written: the request is stopped there, and the entry stays, read as sent or cancelled at the
    // last moment.
    test('Local only that lands while the second send is written ahead stops it', async () => {
      const r = draftRig({ trustGate: true, draftCloud: [STALL, { text: CLOUD_DRAFT }] });
      const a = r.router();
      await r.triage(a);
      const b = r.router();
      const append = r.tickets.appendSend.bind(r.tickets);
      let drafts = 0;
      r.tickets.appendSend = async (entry) => {
        await append(entry);
        if (entry.kind !== 'draft') return;
        drafts += 1;
        if (drafts === 2) await b.makeLocalOnly('T', r.sink);
      };
      const from = r.events.length;
      await r.draft(a);

      await endedAsAStall(r, from);
      // The entry written ahead stays, but no request followed it, so no permit reached the adapter.
      expect(await draftSends(r)).toBe(2);
      expect(r.permits.filter((permit) => permit.kind === 'draft')).toHaveLength(1);
    });
  });
});

describe('Regenerate always uses the cloud (D-09)', () => {
  test('it records the device draft’s miss, says draft.regenerate, then drafts in the cloud', async () => {
    const r = draftRig({ draftDevice: { text: DRAFT }, draftCloud: { text: CLOUD_DRAFT } });
    const a = r.router();
    await r.triage(a);
    await r.draft(a);
    const from = r.events.length;
    await r.draft(a, 'regenerate');
    expect(r.types('T', from)).toEqual([
      'trust.updated',
      'draft.regenerate',
      'draft.started',
      'cloud.send',
      'draft.delta',
      'cloud.done',
      'draft.done',
    ]);
    expect(r.of('trust.updated', 'T', from)).toMatchObject([{ group: 'draft', agree: false }]);
    expect(r.of('draft.started', 'T', from)).toMatchObject([
      { tier: 'cloud', reason: 'regenerate' },
    ]);
    expect((await r.tickets.loadState('T'))?.draft).toMatchObject({
      tier: 'cloud',
      reason: 'regenerate',
      text: CLOUD_DRAFT,
      regenerations: 1,
    });
  });

  test('Local only or offline, it is refused with nothing written and nothing sent', async () => {
    for (const extra of [{ localOnly: true }, { online: false }] as const) {
      const r = draftRig({
        online: extra.online ?? true,
        draftDevice: { text: DRAFT },
        draftCloud: { text: CLOUD_DRAFT },
      });
      const a = r.router();
      await r.triage(a, extra);
      await r.draft(a);
      const from = r.events.length;
      await r.draft(a, 'regenerate');
      expect(r.types('T', from)).toEqual(['draft.unavailable']);
      expect(r.of('draft.unavailable', 'T', from)).toMatchObject([
        { reason: extra.localOnly === true ? 'local_only' : 'offline' },
      ]);
      expect((await r.tickets.sends('T')).map((entry) => entry.kind)).not.toContain('draft');
      expect(
        r.requests.filter((request) => request.tier === 'cloud' && request.task === 'draft'),
      ).toEqual([]);
      expect((await r.tickets.loadState('T'))?.draft).toMatchObject({
        tier: 'device',
        regenerations: 0,
      });
    }
  });

  test('router B regenerates A’s ticket from the snapshot, under a draft permit written ahead', async () => {
    const r = draftRig({ trustGate: true, draftCloud: { text: CLOUD_DRAFT } });
    await r.triage(r.router());
    const a = r.router();
    await r.draft(a);
    const b = r.router();
    const from = r.events.length;
    const sends = (await r.tickets.sends('T')).length;
    await r.draft(b, 'regenerate');
    expect(r.types('T', from).slice(0, 3)).toEqual([
      'draft.regenerate',
      'draft.started',
      'cloud.send',
    ]);
    expect(r.of('draft.started', 'T', from)).toMatchObject([
      { tier: 'cloud', reason: 'regenerate' },
    ]);
    expect(r.permits.at(-1)).toMatchObject({ ticketId: 'T', kind: 'draft' });
    const ledger = await r.tickets.sends('T');
    expect(ledger.slice(sends).map((entry) => entry.kind)).toEqual(['draft']);
    expect((await r.tickets.loadState('T'))?.draft).toMatchObject({
      reason: 'regenerate',
      regenerations: 1,
    });
  });

  test('after a correction it drafts from the label the agent corrected', async () => {
    const r = draftRig({ draftDevice: { text: DRAFT }, draftCloud: { text: CLOUD_DRAFT } });
    const a = r.router();
    const shown = await r.triage(a);
    await r.draft(a);
    const corrected: TriageAnswer = { ...ANSWER, category: 'wrong_item', order_id: 'NW-20417' };
    await r.clock.runUntil(
      a.finalize(
        'T',
        {
          label: corrected,
          reason: 'corrected',
          at: (shown.answerAt ?? 0) + 6_000,
          urgencyChanged: false,
        },
        r.sink,
      ),
    );
    await r.draft(r.router(), 'regenerate');
    expect(r.requests.at(-1)?.prompt).toBe(await expectedPrompt(r, corrected));
  });
});

describe('no cloud draft prompt carries example-bank text (privacy)', () => {
  test('neither the automatic cloud draft nor a Regenerate sends a similar past ticket', async () => {
    const MARKER = ' Zanzibar quokka parcel';
    for (const trustGate of [false, true]) {
      const r = draftRig({
        vote: true,
        trustGate,
        draftDevice: { text: DRAFT },
        draftCloud: { text: CLOUD_DRAFT },
      });
      await seedDisagreeingVote(r, 'damaged_item', MARKER);
      const a = r.router();
      await r.triage(a);
      // The examples were in play: the device triage prompt is few-shot.
      expect(
        r.requests.find((request) => request.task === 'triage' && request.tier === 'device')
          ?.prompt,
      ).toContain('Zanzibar');
      await r.draft(a);
      await r.draft(a, 'regenerate');
      const drafts = r.requests.filter((request) => request.task === 'draft');
      expect(drafts.map((request) => request.tier)).toContain('cloud');
      for (const request of drafts) expect(request.prompt).not.toContain('Zanzibar');
    }
  });
});
