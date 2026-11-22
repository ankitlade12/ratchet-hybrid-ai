// The D-19 finalization rules (WORK-05, TRUST-05), pinned against what Phase 2 records. Every
// decision the record card (and later the draft card) can send is fed to finalizeOutcomes here, and
// the router-backed cases drive Phase 2's router with them: only a correction, a Confirm or a Copy
// after the dwell reaches the bank, and moving on or an early Copy leaves it untouched.
import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
  createRealClock,
  createRouter,
  createSyncJobQueue,
  type FinalizeDecision,
  finalizeOutcomes,
  MIN_DWELL_MS,
  type ModelAdapter,
  POLICIES,
  sha256Hex,
  type TicketEvent,
  type TicketEventBody,
  type TriageAnswer,
  URGENCY_STATES,
  type UrgencyState,
} from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { bundledPolicy } from '../platform/policy-source.ts';
import {
  confirmDecision,
  copyDecision,
  correctionDecision,
  needsUrgencyChoice,
  shownUrgency,
} from './finalize-actions.ts';
import { initView, reduce, type WorkspaceView } from './view-model.ts';

const NANO: TriageAnswer = {
  category: 'shipping_delay',
  urgency: 'medium',
  sentiment: 'neutral',
  order_id: 'NW-20417',
  product: 'Trail boots',
  customer_name: 'Ada Park',
  amount: '$64.50',
};
const ANSWER_AT = 10_000;
const TEXT = 'Boots late\nHi, my Trail boots (order NW-20417, $64.50) have not arrived. Ada Park';

// A ticket's view built the way the Workspace builds it: the reducer over the router's events.
function ticket(options: { answer?: TriageAnswer; urgencyState?: UrgencyState } = {}) {
  let seq = 0;
  let view = initView({
    id: 't-1',
    text: TEXT,
    source: { kind: 'paste' },
    localOnly: false,
    createdAt: 0,
  });
  const push = (body: TicketEventBody, at: number): WorkspaceView => {
    view = reduce(view, { ...body, v: 1, ticketId: 't-1', seq: seq++, at } as TicketEvent);
    return view;
  };
  push({ type: 'received', localOnly: false, online: true, chars: TEXT.length }, 0);
  push({ type: 'routed', route: 'local', reasons: [] }, 1);
  push(
    {
      type: 'answer',
      source: 'on_device',
      verified: true,
      route: 'local',
      answer: options.answer ?? NANO,
      urgencyState: options.urgencyState ?? 'as_answered',
    },
    ANSWER_AT,
  );
  return { view: () => view, push };
}

// The decision a case expects, failing on an assertion when there is none.
function some(decision: FinalizeDecision | null): FinalizeDecision {
  expect(decision).not.toBeNull();
  return decision as FinalizeDecision;
}

// What Phase 2 records for a decision on a completed, vote-agreed and valid Nano sample.
function recorded(decision: FinalizeDecision | null, device: TriageAnswer = NANO) {
  return finalizeOutcomes({
    ...some(decision),
    answerAt: ANSWER_AT,
    voteAgreed: true,
    sampleStatus: 'completed',
    deviceCategory: device.category,
    gate3Passed: true,
    deviceAnswer: device,
  });
}

describe('Confirm', () => {
  test('finalizes as confirmed with the shown label, and Phase 2 records triage and urgency', () => {
    const at = ANSWER_AT + 1200;
    const decision = confirmDecision(ticket().view(), null, at);
    expect(decision).toEqual({ label: NANO, reason: 'confirmed', at, urgencyChanged: false });
    expect(recorded(decision)).toEqual({ record: true, triage: true, urgency: true });
  });

  test('needs an urgency choice only while urgency shows check pending or unverified', () => {
    const needs = URGENCY_STATES.filter((state) =>
      needsUrgencyChoice(ticket({ urgencyState: state }).view()),
    );
    expect(needs).toEqual(['high_check_pending', 'high_unverified']);
  });

  test('while the check is pending, the chosen High becomes the final urgency, confirmed', () => {
    const at = ANSWER_AT + 1500;
    const decision = confirmDecision(
      ticket({ urgencyState: 'high_check_pending' }).view(),
      'high',
      at,
    );
    expect(decision).toEqual({
      label: { ...NANO, urgency: 'high' },
      reason: 'confirmed',
      at,
      urgencyChanged: false,
    });
    // Nano said medium and the agent's final answer is high: an urgency disagreement.
    expect(recorded(decision)).toEqual({ record: true, triage: true, urgency: false });
  });

  test('another chosen urgency becomes the final label’s urgency', () => {
    const decision = confirmDecision(
      ticket({ urgencyState: 'high_unverified' }).view(),
      'medium',
      ANSWER_AT + 1500,
    );
    expect(decision).toMatchObject({ label: NANO, reason: 'confirmed', urgencyChanged: true });
  });

  test('Esc in the urgency picker (no choice) yields no decision', () => {
    for (const urgencyState of ['high_check_pending', 'high_unverified'] as const) {
      expect(confirmDecision(ticket({ urgencyState }).view(), null, ANSWER_AT + 1500)).toBeNull();
    }
  });

  test('after any review, Confirm gives way and builds nothing', () => {
    const t = ticket();
    t.push({ type: 'finalized', reason: 'corrected', label: NANO }, ANSWER_AT + 500);
    expect(confirmDecision(t.view(), null, ANSWER_AT + 900)).toBeNull();
  });
});

describe('before the answer', () => {
  test('there is nothing to confirm, correct or copy', () => {
    const streaming = initView({
      id: 't-1',
      text: TEXT,
      source: { kind: 'paste' },
      localOnly: false,
      createdAt: 0,
    });
    const at = ANSWER_AT + MIN_DWELL_MS;
    expect(confirmDecision(streaming, null, at)).toBeNull();
    expect(
      correctionDecision(streaming, { key: 'category', value: 'damaged_item' }, at),
    ).toBeNull();
    expect(copyDecision(streaming, at, MIN_DWELL_MS)).toBeNull();
  });

  test('a reviewed ticket triaged again has nothing to correct until its new answer', () => {
    const t = ticket();
    t.push({ type: 'finalized', reason: 'confirmed', label: NANO }, ANSWER_AT + 500);
    t.push(
      { type: 'received', localOnly: false, online: true, chars: TEXT.length },
      ANSWER_AT + 900,
    );
    const at = ANSWER_AT + MIN_DWELL_MS + 1000;
    expect(correctionDecision(t.view(), { key: 'category', value: 'damaged_item' }, at)).toBeNull();
    expect(copyDecision(t.view(), at, MIN_DWELL_MS)).toBeNull();
  });
});

describe('a field edit', () => {
  test('finalizes as corrected with exactly the typed string, trimmed at both ends', () => {
    const decision = correctionDecision(
      ticket().view(),
      { key: 'order_id', value: '  NW-20419 \t' },
      ANSWER_AT + 900,
    );
    expect(decision).toMatchObject({
      label: { ...NANO, order_id: 'NW-20419' },
      reason: 'corrected',
      urgencyChanged: false,
    });
  });

  test('a value equal to the shown one after trimming records nothing', () => {
    expect(
      correctionDecision(ticket().view(), { key: 'order_id', value: ' NW-20417  ' }, ANSWER_AT),
    ).toBeNull();
  });

  test('an amount stays verbatim, and clearing a field records the empty value', () => {
    const view = ticket().view();
    expect(
      correctionDecision(view, { key: 'amount', value: '$64.5' }, ANSWER_AT)?.label.amount,
    ).toBe('$64.5');
    expect(
      correctionDecision(view, { key: 'customer_name', value: '   ' }, ANSWER_AT)?.label
        .customer_name,
    ).toBe('');
  });

  test('a category correction while the check is pending keeps the fail-safe High', () => {
    const decision = correctionDecision(
      ticket({ urgencyState: 'high_check_pending' }).view(),
      { key: 'category', value: 'damaged_item' },
      ANSWER_AT + 900,
    );
    expect(decision).toMatchObject({
      label: { ...NANO, category: 'damaged_item', urgency: 'high' },
      urgencyChanged: false,
    });
    expect(recorded(decision).urgency).toBeNull();
  });

  test('an explicit urgency choice while the check is pending counts, even back to Nano’s value', () => {
    const decision = correctionDecision(
      ticket({ urgencyState: 'high_check_pending' }).view(),
      { key: 'urgency', value: 'medium' },
      ANSWER_AT + 900,
    );
    expect(decision).toMatchObject({ label: NANO, reason: 'corrected', urgencyChanged: true });
    expect(recorded(decision).urgency).toBe(true);
  });
});

describe('a correction', () => {
  test('a new category finalizes as corrected with the new label, and urgency stays out of trust', () => {
    const at = ANSWER_AT + 900;
    const decision = correctionDecision(
      ticket().view(),
      { key: 'category', value: 'damaged_item' },
      at,
    );
    expect(decision).toEqual({
      label: { ...NANO, category: 'damaged_item' },
      reason: 'corrected',
      at,
      urgencyChanged: false,
    });
    expect(recorded(decision)).toEqual({ record: true, triage: false, urgency: null });
  });

  test('a new urgency sets urgencyChanged, so Phase 2 counts the explicit choice for urgency', () => {
    const high: TriageAnswer = { ...NANO, urgency: 'high' };
    const decision = correctionDecision(
      ticket({ answer: high }).view(),
      { key: 'urgency', value: 'low' },
      ANSWER_AT + 900,
    );
    expect(decision).toMatchObject({
      label: { ...high, urgency: 'low' },
      reason: 'corrected',
      urgencyChanged: true,
    });
    expect(recorded(decision, high)).toEqual({ record: true, triage: true, urgency: false });
  });

  test('the current value changes nothing', () => {
    const view = ticket().view();
    expect(
      correctionDecision(view, { key: 'category', value: 'shipping_delay' }, ANSWER_AT + 900),
    ).toBeNull();
    expect(
      correctionDecision(view, { key: 'urgency', value: 'medium' }, ANSWER_AT + 900),
    ).toBeNull();
  });

  test('a further change is a revision of the final label, never of the first answer', () => {
    const t = ticket();
    const first = some(
      correctionDecision(t.view(), { key: 'category', value: 'damaged_item' }, ANSWER_AT + 900),
    );
    t.push({ type: 'finalized', reason: 'corrected', label: first.label }, ANSWER_AT + 901);
    const second = correctionDecision(
      t.view(),
      { key: 'order_id', value: 'NW-20418' },
      ANSWER_AT + 2000,
    );
    expect(second).toMatchObject({
      label: { ...NANO, category: 'damaged_item', order_id: 'NW-20418' },
      reason: 'corrected',
      urgencyChanged: false,
    });
  });
});

describe('a Copy', () => {
  test('at the dwell finalizes as copied, and Phase 2 records it but never for urgency', () => {
    const at = ANSWER_AT + MIN_DWELL_MS;
    const decision = copyDecision(ticket().view(), at, MIN_DWELL_MS);
    expect(decision).toEqual({ label: NANO, reason: 'copied', at, urgencyChanged: false });
    expect(recorded(decision)).toEqual({ record: true, triage: true, urgency: null });
  });

  test('before the dwell records nothing, as Phase 2 would not', () => {
    const at = ANSWER_AT + MIN_DWELL_MS - 1;
    expect(copyDecision(ticket().view(), at, MIN_DWELL_MS)).toBeNull();
    const early = { label: NANO, reason: 'copied', at, urgencyChanged: false } as const;
    expect(recorded(early)).toEqual({ record: false, triage: null, urgency: null });
  });

  test('keeps the strongest reason so far: corrected, then confirmed, then copied', () => {
    const at = ANSWER_AT + MIN_DWELL_MS + 3000;
    for (const reason of ['corrected', 'confirmed', 'copied'] as const) {
      const t = ticket();
      const label: TriageAnswer =
        reason === 'corrected' ? { ...NANO, category: 'damaged_item' } : NANO;
      t.push({ type: 'finalized', reason, label }, ANSWER_AT + MIN_DWELL_MS);
      expect(copyDecision(t.view(), at, MIN_DWELL_MS)).toEqual({
        label,
        reason,
        at,
        urgencyChanged: false,
      });
    }
  });

  test('carries High while the urgency check is pending or unverified, and never counts it', () => {
    for (const urgencyState of ['high_check_pending', 'high_unverified'] as const) {
      const decision = copyDecision(
        ticket({ urgencyState }).view(),
        ANSWER_AT + MIN_DWELL_MS,
        MIN_DWELL_MS,
      );
      expect(decision).toMatchObject({
        label: { ...NANO, urgency: 'high' },
        reason: 'copied',
        urgencyChanged: false,
      });
      expect(recorded(decision).urgency).toBeNull();
    }
  });
});

test('the urgency as shown: High while pending, unverified or raised, else the label’s', () => {
  const shown = Object.fromEntries(
    URGENCY_STATES.map((state) => [state, shownUrgency(ticket({ urgencyState: state }).view())]),
  );
  expect(shown).toEqual({
    as_answered: 'medium',
    high_check_pending: 'high',
    high_unverified: 'high',
    raised_after_check: 'high',
    kept_after_check: 'medium',
    agent_confirmed: 'medium',
  });
});

// Phase 2's router on memory stores, with a model that answers every cloud call with NANO; this
// browser has no Nano, so every ticket goes to the cloud and only the bank can change.
function routerRig() {
  const examples = createMemoryExampleStore();
  const trust = createMemoryTrustStore({ window: 200 });
  const adapter: ModelAdapter = {
    kind: 'recorded',
    availability: async () => 'unavailable',
    async generate(request) {
      return {
        text: JSON.stringify(NANO),
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 1,
        firstTextMs: 1,
        finishReason: 'STOP',
        usage: null,
      };
    },
  };
  const router = createRouter({
    adapter,
    examples,
    retriever: examples.retriever(),
    tickets: createMemoryTicketStore(),
    jobs: createSyncJobQueue(),
    trust,
    policy: bundledPolicy(),
    config: POLICIES.ratchet.config,
    clock: createRealClock(),
    rng: { next: () => 0.99 },
    hash: sha256Hex,
    versionKeys: { triage: 'v-triage', urgency: 'v-urgency', draft: 'v-draft' },
  });
  const views = new Map<string, WorkspaceView>();
  const sink = (event: TicketEvent) => {
    const view = views.get(event.ticketId);
    if (view !== undefined) views.set(event.ticketId, reduce(view, event));
  };
  return {
    examples,
    trust,
    async triage(id: string): Promise<() => WorkspaceView> {
      views.set(
        id,
        initView({ id, text: TEXT, source: { kind: 'paste' }, localOnly: false, createdAt: 0 }),
      );
      await router.triage({ ticketId: id, text: TEXT, localOnly: false, online: true }, sink);
      return () => {
        const view = views.get(id);
        if (view === undefined) throw new Error(`no view for ${id}`);
        return view;
      };
    },
    finalize: (id: string, decision: FinalizeDecision) => router.finalize(id, decision, sink),
  };
}

describe('through Phase 2’s router', () => {
  test('moving on records nothing: a ticket left for the next keeps the bank and trust empty', async () => {
    const rig = routerRig();
    const first = await rig.triage('t-1');
    expect(first().status).toBe('answered');
    await rig.triage('t-2');
    expect(first().finalized).toBeNull();
    expect(await rig.examples.size()).toBe(0);
    expect((await rig.trust.snapshot('triage', 'v-triage')).n).toBe(0);
  });

  test('an early Copy sends nothing; one at the dwell joins the bank as the cloud’s answer', async () => {
    const rig = routerRig();
    const view = await rig.triage('t-1');
    const answerAt = view().answer?.at ?? Number.NaN;
    expect(copyDecision(view(), answerAt + MIN_DWELL_MS - 1, MIN_DWELL_MS)).toBeNull();
    await rig.finalize('t-1', some(copyDecision(view(), answerAt + MIN_DWELL_MS, MIN_DWELL_MS)));
    expect(view().finalized?.reason).toBe('copied');
    expect(await rig.examples.byTicketId('t-1')).toMatchObject({ source: 'cloud', output: NANO });
  });

  test('a correction joins the bank as the agent’s label', async () => {
    const rig = routerRig();
    const view = await rig.triage('t-1');
    const decision = correctionDecision(
      view(),
      { key: 'category', value: 'damaged_item' },
      Date.now(),
    );
    await rig.finalize('t-1', some(decision));
    expect(view().finalized?.reason).toBe('corrected');
    expect(await rig.examples.byTicketId('t-1')).toMatchObject({
      source: 'agent',
      output: { ...NANO, category: 'damaged_item' },
    });
  });
});
