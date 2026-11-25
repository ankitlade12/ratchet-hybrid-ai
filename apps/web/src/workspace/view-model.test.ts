import {
  lowerBound,
  type TicketEvent,
  type TicketEventBody,
  type TriageAnswer,
} from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { initView, reduce, type ViewInput, type WorkspaceView } from './view-model.ts';

const TICKET = {
  id: 'T1',
  text: 'Kettle arrived broken\nMy kettle arrived cracked. Order NW-20417.',
  source: { kind: 'paste' as const },
  localOnly: false,
  createdAt: 100,
};
const ANSWER: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
};

// Stamps bodies as one ticket's stream: v 1, the ticket's ID, seq from 0, and at = 1000 + 10 × seq.
function stream(...bodies: TicketEventBody[]): TicketEvent[] {
  return bodies.map((body, seq) => ({
    ...body,
    v: 1,
    ticketId: TICKET.id,
    seq,
    at: 1000 + seq * 10,
  }));
}

function fold(inputs: readonly ViewInput[], ticket = TICKET): WorkspaceView {
  return inputs.reduce(reduce, initView(ticket));
}

const received: TicketEventBody = { type: 'received', localOnly: false, online: true, chars: 60 };
const routedLocal: TicketEventBody = { type: 'routed', route: 'local', reasons: [] };
const routedCloud: TicketEventBody = { type: 'routed', route: 'cloud', reasons: ['trust_low'] };
const answered = (answer: TriageAnswer | null, source: 'on_device' | 'in_cloud' | 'none') =>
  ({
    type: 'answer',
    source,
    verified: source === 'in_cloud',
    route: source === 'on_device' ? 'local' : 'cloud',
    answer,
    urgencyState: 'as_answered',
  }) satisfies TicketEventBody;

describe('streaming chips (D-20, UI-SPEC W6)', () => {
  test('a cloud route never lets a device.field event change a chip', () => {
    const view = fold(
      stream(
        received,
        routedCloud,
        { type: 'device.field', key: 'category', value: 'wrong_item' },
        { type: 'device.field', key: 'urgency', value: 'low' },
      ),
    );
    expect(view.chips.category).toEqual({ value: null, status: 'skeleton' });
    expect(view.chips.urgency).toEqual({ value: null, status: 'skeleton' });
    // Nano's practice category is still recorded, for the explainer.
    expect(view.device.category).toBe('wrong_item');
  });

  test('the routed tier drives provisional chips until the answer makes them final', () => {
    const streaming = fold(
      stream(received, routedCloud, {
        type: 'cloud.field',
        key: 'category',
        value: 'damaged_item',
      }),
    );
    expect(streaming.chips.category).toEqual({ value: 'damaged_item', status: 'provisional' });
    expect(streaming.chipsFrom).toBe('cloud');
    const done = fold(
      stream(
        received,
        routedCloud,
        { type: 'cloud.field', key: 'category', value: 'damaged_item' },
        answered(ANSWER, 'in_cloud'),
      ),
    );
    expect(done.chips.category).toEqual({ value: 'damaged_item', status: 'final' });
    expect(done.fields).toEqual({
      order_id: 'NW-20417',
      product: 'kettle',
      customer_name: '',
      amount: '',
    });
    expect(done.status).toBe('answered');
  });

  test('escalation retraction: a cloud route after a local one retracts the device chips, and the next cloud.field drives the chip', () => {
    const escalated = fold(
      stream(
        received,
        routedLocal,
        { type: 'device.field', key: 'category', value: 'wrong_item' },
        { type: 'device.field', key: 'urgency', value: 'low' },
        { type: 'gate', gate: 2, pass: false, reasons: ['vote_disagreed'] },
        { type: 'routed', route: 'cloud', reasons: ['vote_disagreed'] },
      ),
    );
    expect(escalated.chips.category).toEqual({ value: 'wrong_item', status: 'retracted' });
    expect(escalated.chips.urgency).toEqual({ value: 'low', status: 'retracted' });
    expect(escalated.routedTier).toBe('cloud');
    const next = fold(
      stream(
        received,
        routedLocal,
        { type: 'device.field', key: 'category', value: 'wrong_item' },
        { type: 'device.field', key: 'urgency', value: 'low' },
        { type: 'gate', gate: 2, pass: false, reasons: ['vote_disagreed'] },
        { type: 'routed', route: 'cloud', reasons: ['vote_disagreed'] },
        { type: 'cloud.field', key: 'category', value: 'damaged_item' },
      ),
    );
    expect(next.chips.category).toEqual({ value: 'damaged_item', status: 'provisional' });
    expect(next.chips.urgency).toEqual({ value: 'low', status: 'retracted' });
    expect(next.chipsFrom).toBe('cloud');
  });

  test('an answer with no answer sets no-answer and retracts the provisional chips', () => {
    const view = fold(
      stream(
        { ...received, online: false },
        { type: 'routed', route: 'local', reasons: ['offline'] },
        { type: 'device.field', key: 'category', value: 'damaged_item' },
        answered(null, 'none'),
      ),
    );
    expect(view.status).toBe('no-answer');
    expect(view.chips.category).toEqual({ value: 'damaged_item', status: 'retracted' });
    expect(view.shown).toBeNull();
  });

  test('gate 3 failing after provisional chips retracts them', () => {
    const view = fold(
      stream(
        { ...received, online: false },
        { type: 'routed', route: 'local', reasons: ['offline'] },
        { type: 'device.field', key: 'category', value: 'damaged_item' },
        { type: 'device.field', key: 'sentiment', value: 'negative' },
        { type: 'gate', gate: 3, pass: false, reasons: ['invalid_output'] },
      ),
    );
    expect(view.chips.category).toEqual({ value: 'damaged_item', status: 'retracted' });
    expect(view.chips.sentiment).toEqual({ value: 'negative', status: 'retracted' });
    expect(view.gates[3]).toEqual({ pass: false, reasons: ['invalid_output'] });
  });

  test('gate 3 on the practice answer of a cloud route leaves the cloud chips alone', () => {
    const view = fold(
      stream(
        received,
        routedCloud,
        { type: 'cloud.field', key: 'category', value: 'damaged_item' },
        { type: 'gate', gate: 3, pass: false, reasons: ['ungrounded_value'] },
      ),
    );
    expect(view.chips.category).toEqual({ value: 'damaged_item', status: 'provisional' });
  });
});

describe('finalization (D-19)', () => {
  test('finalized twice keeps the latest label, counts 2 revisions, and marks edited chips where the label differs from the shown answer', () => {
    const correction: TriageAnswer = { ...ANSWER, category: 'wrong_item' };
    const revision: TriageAnswer = { ...ANSWER, category: 'wrong_item', urgency: 'high' };
    const view = fold(
      stream(
        received,
        routedCloud,
        answered(ANSWER, 'in_cloud'),
        { type: 'finalized', reason: 'corrected', label: correction },
        { type: 'finalized', reason: 'corrected', label: revision },
      ),
    );
    expect(view.finalized).toEqual({
      reason: 'corrected',
      label: revision,
      at: 1040,
      revisions: 2,
    });
    expect(view.chips.category).toEqual({ value: 'wrong_item', status: 'edited' });
    expect(view.chips.urgency).toEqual({ value: 'high', status: 'edited' });
    expect(view.chips.sentiment).toEqual({ value: 'negative', status: 'final' });
    expect(view.shown).toEqual(ANSWER);
  });

  test('a confirmed label equal to the shown answer keeps every chip final', () => {
    const view = fold(
      stream(received, routedCloud, answered(ANSWER, 'in_cloud'), {
        type: 'finalized',
        reason: 'confirmed',
        label: ANSWER,
      }),
    );
    expect(view.finalized?.revisions).toBe(1);
    expect(Object.values(view.chips).map((chip) => chip.status)).toEqual([
      'final',
      'final',
      'final',
    ]);
  });
});

describe('checks, urgency, bugs and the interrupted status', () => {
  test('check.queued, check.skipped, check.done and check.failed land under checks by kind', () => {
    const view = fold(
      stream(
        received,
        routedLocal,
        answered(ANSWER, 'on_device'),
        { type: 'check.queued', kind: 'shadow' },
        { type: 'check.skipped', kind: 'cue', reason: 'offline' },
        { type: 'check.done', kind: 'shadow', result: 'changed', answer: ANSWER, urgency: null },
        { type: 'check.failed', kind: 'cloud_triage', reason: 'cloud_unavailable' },
      ),
    );
    expect(view.checks.shadow).toEqual({
      state: 'done',
      reason: null,
      result: 'changed',
      answer: ANSWER,
      urgency: null,
    });
    expect(view.checks.cue).toEqual({
      state: 'skipped',
      reason: 'offline',
      result: null,
      answer: null,
      urgency: null,
    });
    expect(view.checks.cloud_triage?.state).toBe('failed');
    expect(view.checks.cloud_triage?.reason).toBe('cloud_unavailable');
  });

  test('a queued check reads as queued until its result arrives', () => {
    const view = fold(stream(received, routedLocal, { type: 'check.queued', kind: 'cue' }));
    expect(view.checks.cue?.state).toBe('queued');
  });

  test('urgency.state updates the urgency state', () => {
    const view = fold(
      stream(
        received,
        routedLocal,
        { ...answered(ANSWER, 'on_device'), urgencyState: 'high_check_pending' },
        { type: 'urgency.state', state: 'raised_after_check' },
      ),
    );
    expect(view.urgencyState).toBe('raised_after_check');
  });

  test('error.bug appends to bugs by where and name, never the message', () => {
    const view = fold(
      stream(received, {
        type: 'error.bug',
        where: 'device.generate',
        error: { tier: 'device', name: 'Bug', message: 'kettle text' },
      }),
    );
    expect(view.bugs).toEqual([{ where: 'device.generate', name: 'Bug' }]);
    expect(JSON.stringify(view.bugs)).not.toContain('kettle');
  });

  test('interrupted: restored with live false and no answer sets the interrupted status', () => {
    const view = fold([...stream(received, routedCloud), { kind: 'restored', live: false }]);
    expect(view.status).toBe('interrupted');
  });

  test('restored keeps an answered ticket answered, and a live one streaming', () => {
    const answeredView = fold([
      ...stream(received, routedCloud, answered(ANSWER, 'in_cloud')),
      { kind: 'restored', live: false },
    ]);
    expect(answeredView.status).toBe('answered');
    const live = fold([...stream(received, routedCloud), { kind: 'restored', live: true }]);
    expect(live.status).toBe('streaming');
  });
});

describe('ticket facts', () => {
  test('cuePhrase is the first urgency cue in the cleaned ticket', () => {
    const view = initView({
      ...TICKET,
      text: 'Refund\nI was charged twice and need it by Friday.',
    });
    expect(view.cuePhrase).toBe('charged twice');
    expect(initView(TICKET).cuePhrase).toBeNull();
  });

  test('cuePhrase is cut to 40 characters with an ellipsis', () => {
    const word = `hazard${'o'.repeat(50)}`;
    const view = initView({ ...TICKET, text: `Lamp\nThe lamp is ${word}.` });
    expect(view.cuePhrase).toBe(`${word.slice(0, 39)}…`);
    expect(view.cuePhrase?.length).toBe(40);
  });

  test('local-only-on marks the ticket local only from that time, once', () => {
    const view = fold([
      ...stream(received),
      { kind: 'local-only-on', at: 2000 },
      { kind: 'local-only-on', at: 3000 },
    ]);
    expect(view.localOnly).toBe(true);
    expect(view.localOnlySince).toBe(2000);
    const fromStart = fold([{ kind: 'local-only-on', at: 2000 }], { ...TICKET, localOnly: true });
    expect(fromStart.localOnlySince).toBeNull();
  });

  test('local-only-on cancels the queued checks, so they vanish from the receipt; a finished one stays (D-23)', () => {
    const view = fold([
      ...stream(
        received,
        { type: 'check.queued', kind: 'cue' },
        { type: 'check.queued', kind: 'shadow' },
        { type: 'check.done', kind: 'shadow', result: 'same', answer: ANSWER, urgency: null },
        { type: 'check.queued', kind: 'device_sample' },
      ),
      { kind: 'local-only-on', at: 5000 },
    ]);
    expect(view.checks).toEqual({
      shadow: { state: 'done', reason: null, result: 'same', answer: ANSWER, urgency: null },
    });
  });

  test('copy records each Copy with its time and whether it counted', () => {
    const view = fold([
      { kind: 'copy', at: 2000, counted: false },
      { kind: 'copy', at: 8000, counted: true },
    ]);
    expect(view.copies).toEqual([
      { at: 2000, counted: false },
      { at: 8000, counted: true },
    ]);
  });

  test('flagged, retrieved, the gates and the device events land in the view', () => {
    const view = fold(
      stream(
        received,
        { type: 'flagged', patterns: ['ignore_instructions'] },
        { type: 'retrieved', exampleIds: ['A', 'B', 'C'], vote: 'damaged_item' },
        { type: 'gate', gate: 1, pass: false, reasons: ['trust_low'] },
        routedCloud,
        { type: 'device.started', promptHash: 'h', examples: 3 },
        { type: 'device.done', latencyMs: 5200, firstTextMs: 900, categoryMs: 1400 },
      ),
    );
    expect(view.flagged).toEqual(['ignore_instructions']);
    expect(view.retrieved).toEqual({ exampleIds: ['A', 'B', 'C'], vote: 'damaged_item' });
    expect(view.gates[1]).toEqual({ pass: false, reasons: ['trust_low'] });
    expect(view.device).toMatchObject({
      started: true,
      done: true,
      latencyMs: 5200,
      firstTextMs: 900,
      categoryMs: 1400,
    });
    const unavailable = fold(
      stream(received, {
        type: 'device.unavailable',
        reason: 'nano_unavailable',
        detail: 'watchdog',
        error: null,
      }),
    );
    expect(unavailable.device.unavailable).toEqual({
      reason: 'nano_unavailable',
      detail: 'watchdog',
    });
  });

  // Plan 03-10: a trust sample retried from the queue after a transient error runs the device again
  // on the same revision; what it did replaces the failure, so the meter never says Nano couldn't
  // practice on a ticket it did practice on.
  test('a retried sample’s device run replaces the earlier failure', () => {
    const failed = stream(
      received,
      routedCloud,
      { type: 'device.started', promptHash: 'h', examples: 0 },
      { type: 'device.unavailable', reason: 'nano_unavailable', detail: 'error', error: null },
      answered(ANSWER, 'in_cloud'),
    );
    expect(fold(failed).device.unavailable).toEqual({
      reason: 'nano_unavailable',
      detail: 'error',
    });
    const retried = fold([
      ...failed,
      ...stream(
        { type: 'device.started', promptHash: 'h', examples: 0 },
        { type: 'device.done', latencyMs: 4100, firstTextMs: 700, categoryMs: 900 },
      ).map((event, index) => ({ ...event, seq: failed.length + index })),
    ]);
    expect(retried.device).toMatchObject({ started: true, done: true, unavailable: null });
    expect(retried.shown).toEqual(ANSWER);
  });

  test('a new revision starts the triage over and keeps the ledger, trust, bank and review', () => {
    const ledger = [{ ticketId: 'T1', kind: 'triage' as const, at: 1010, promptHash: 'h' }];
    const first = fold([
      ...stream(
        received,
        routedCloud,
        answered(ANSWER, 'in_cloud'),
        { type: 'check.queued', kind: 'shadow' },
        { type: 'bank.changed', op: 'upsert', exampleTicketId: 'T1', excluded: false },
      ),
      { kind: 'ledger', entries: ledger },
    ]);
    const again = reduce(first, { ...received, v: 1, ticketId: 'T1', seq: 5, at: 2000 });
    expect(again.status).toBe('streaming');
    expect(again.chips.category.status).toBe('skeleton');
    expect(again.route).toBeNull();
    expect(again.checks).toEqual({});
    expect(again.ledger).toEqual(ledger);
    expect(again.bank).toEqual({ inBank: true, excluded: false });
  });

  test('trust.updated recovers the agreement count from the bound', () => {
    const view = fold(
      stream({
        type: 'trust.updated',
        group: 'triage',
        bound: lowerBound(12, 1),
        n: 13,
        agree: true,
        versionKey: 'k',
        demoted: [],
      }),
    );
    expect(view.trust.triage).toEqual({
      bound: lowerBound(12, 1),
      high: lowerBound(12, 1, 0.9),
      point: 13 / 15,
      n: 13,
      agree: 12,
      demoted: [],
    });
  });

  test('events of another ticket never change the view', () => {
    const view = fold(stream(received, routedCloud));
    const other = reduce(view, {
      ...answered(ANSWER, 'in_cloud'),
      v: 1,
      ticketId: 'T2',
      seq: 2,
      at: 1,
    });
    expect(other).toBe(view);
  });
});

describe('the draft (plan 03-12; D-09, UI-SPEC W11)', () => {
  const answeredLocal = answered(ANSWER, 'on_device');
  const deviceStarted: TicketEventBody = {
    type: 'draft.started',
    tier: 'device',
    reason: 'auto',
    promptHash: 'h-device',
  };

  test('nothing before the answer; started, streaming and done follow the draft events, with their times', () => {
    expect(fold(stream(received, routedLocal)).draft).toBeNull();
    const events = stream(
      received,
      routedLocal,
      answeredLocal,
      deviceStarted,
      { type: 'draft.delta', text: 'Hi [customer name],' },
      { type: 'draft.delta', text: ' thanks.' },
      { type: 'draft.done', tier: 'device', text: 'Hi [customer name], thanks.', latencyMs: 9_000 },
    );
    const streaming = fold(events.slice(0, 5));
    expect(streaming.draft).toMatchObject({
      tier: 'device',
      reason: 'auto',
      text: 'Hi [customer name],',
      done: false,
      startedAt: events[3]?.at,
      doneAt: null,
    });
    expect(fold(events).draft).toMatchObject({
      text: 'Hi [customer name], thanks.',
      done: true,
      latencyMs: 9_000,
      doneAt: events[6]?.at,
      unavailable: null,
    });
  });

  test('a fallback starts over in the cloud, and its reason stays on the draft', () => {
    const view = fold(
      stream(
        received,
        routedLocal,
        answeredLocal,
        deviceStarted,
        { type: 'draft.delta', text: 'partial' },
        { type: 'draft.started', tier: 'cloud', reason: 'fallback', promptHash: 'h-cloud' },
        { type: 'draft.done', tier: 'cloud', text: 'From the cloud.', latencyMs: 2_000 },
      ),
    );
    expect(view.draft).toMatchObject({
      tier: 'cloud',
      reason: 'fallback',
      text: 'From the cloud.',
      done: true,
    });
  });

  test('each Regenerate is counted, and its cloud draft replaces the one before', () => {
    const view = fold(
      stream(
        received,
        routedLocal,
        answeredLocal,
        deviceStarted,
        { type: 'draft.done', tier: 'device', text: 'One.', latencyMs: 1 },
        { type: 'draft.regenerate' },
        { type: 'draft.started', tier: 'cloud', reason: 'regenerate', promptHash: 'h2' },
        { type: 'draft.done', tier: 'cloud', text: 'Two.', latencyMs: 1 },
        { type: 'draft.regenerate' },
      ),
    );
    expect(view.draft).toMatchObject({
      tier: 'cloud',
      reason: 'regenerate',
      text: 'Two.',
      regenerations: 2,
    });
  });

  test('unavailable keeps its reason; a request refused after a finished draft leaves that draft', () => {
    const failed = fold(
      stream(received, routedLocal, answeredLocal, deviceStarted, {
        type: 'draft.unavailable',
        reason: 'offline',
        error: null,
      }),
    );
    expect(failed.draft).toMatchObject({ unavailable: 'offline', done: false, text: '' });
    const kept = fold(
      stream(
        received,
        routedLocal,
        answeredLocal,
        deviceStarted,
        { type: 'draft.done', tier: 'device', text: 'Kept.', latencyMs: 1 },
        { type: 'draft.unavailable', reason: 'local_only', error: null },
      ),
    );
    expect(kept.draft).toMatchObject({ text: 'Kept.', done: true, unavailable: null });
  });

  // The router sends a cloud draft that stalled once more (D-42): cloud.timeout, then a second
  // cloud.send, and never a draft.unavailable between. No event of the stall says the draft can't run.
  test('a stalled cloud draft that is sent again is still drafting, and its second call starts over', () => {
    const send: TicketEventBody = { type: 'cloud.send', kind: 'draft', promptHash: 'h-draft' };
    const stall: TicketEventBody = { type: 'cloud.timeout', kind: 'draft', deadlineMs: 10_000 };
    const cloudStarted: TicketEventBody = {
      type: 'draft.started',
      tier: 'cloud',
      reason: 'auto',
      promptHash: 'h-draft',
    };
    const head = [received, routedCloud, answered(ANSWER, 'in_cloud'), cloudStarted, send];

    const stalled = fold(stream(...head, stall));
    expect(stalled.draft).toMatchObject({ tier: 'cloud', done: false, unavailable: null });
    expect(stalled.cloud.draft).toEqual({
      sent: true,
      done: false,
      latencyMs: null,
      timeoutMs: 10_000,
      unavailable: null,
    });

    const again = fold(stream(...head, stall, send));
    expect(again.draft).toMatchObject({ tier: 'cloud', done: false, unavailable: null, text: '' });
    // The first call's timeout is not the second call's outcome.
    expect(again.cloud.draft).toEqual({
      sent: true,
      done: false,
      latencyMs: null,
      timeoutMs: null,
      unavailable: null,
    });

    // A second call that stalls too is a timeout again; one that answers is done.
    expect(fold(stream(...head, stall, send, stall)).cloud.draft?.timeoutMs).toBe(10_000);
    const answeredAgain = fold(
      stream(...head, stall, send, { type: 'cloud.done', kind: 'draft', latencyMs: 2_500 }),
    );
    expect(answeredAgain.cloud.draft).toMatchObject({
      done: true,
      latencyMs: 2_500,
      timeoutMs: null,
    });
  });

  // Triage is sent again after a timeout too (its check re-sends it), and its receipts read the
  // timeout of the call that came first: only a draft's call starts over.
  test('a triage sent again keeps the timeout its receipts read', () => {
    const view = fold(
      stream(
        received,
        routedCloud,
        { type: 'cloud.send', kind: 'triage', promptHash: 'h-triage' },
        { type: 'cloud.timeout', kind: 'triage', deadlineMs: 8_000 },
        { type: 'cloud.send', kind: 'triage', promptHash: 'h-triage' },
      ),
    );
    expect(view.cloud.triage).toMatchObject({ sent: true, timeoutMs: 8_000 });
  });

  test('a fallback keeps when the device draft it replaced started, or null when Nano never started (W11)', () => {
    const fallback: TicketEventBody = {
      type: 'draft.started',
      tier: 'cloud',
      reason: 'fallback',
      promptHash: 'h-cloud',
    };
    const tried = stream(received, routedLocal, answeredLocal, deviceStarted, fallback);
    expect(fold(tried).draft).toMatchObject({ reason: 'fallback', fallbackFrom: tried[3]?.at });
    expect(fold(stream(received, routedLocal, answeredLocal, fallback)).draft).toMatchObject({
      reason: 'fallback',
      fallbackFrom: null,
    });
    // A draft that isn't a fallback never carries one.
    expect(
      fold(stream(received, routedLocal, answeredLocal, deviceStarted)).draft?.fallbackFrom,
    ).toBe(null);
  });

  test('a draft edit holds only for the finished draft it was made on (D-02)', () => {
    const finished = stream(received, routedLocal, answeredLocal, deviceStarted, {
      type: 'draft.done',
      tier: 'device',
      text: 'One.',
      latencyMs: 1,
    });
    const doneAt = finished.at(-1)?.at ?? 0;
    const edited = reduce(fold(finished), { kind: 'draft-edit', text: 'One!', at: doneAt + 5 });
    expect(edited.draftEdit).toEqual({ text: 'One!', at: doneAt + 5 });
    // Made before this draft started (another page regenerated since): never shown over it.
    expect(reduce(fold(finished), { kind: 'draft-edit', text: 'Old', at: 1 }).draftEdit).toBeNull();
    // A new draft replaces the edit.
    const again = reduce(edited, {
      type: 'draft.started',
      tier: 'cloud',
      reason: 'regenerate',
      promptHash: 'h2',
      v: 1,
      ticketId: TICKET.id,
      seq: 9,
      at: doneAt + 50,
    });
    expect(again.draftEdit).toBeNull();
    expect(reduce(edited, { kind: 'draft-edit', text: null, at: doneAt + 9 }).draftEdit).toBeNull();
  });

  test('a reopened ticket whose draft stopped, or never started, reads as interrupted; a new revision drafts again', () => {
    const partial = stream(received, routedLocal, answeredLocal, deviceStarted, {
      type: 'draft.delta',
      text: 'Hi',
    });
    expect(reduce(fold(partial), { kind: 'restored', live: false }).draft).toMatchObject({
      text: 'Hi',
      interrupted: true,
    });
    expect(reduce(fold(partial), { kind: 'restored', live: true }).draft?.interrupted).toBe(false);
    const never = reduce(fold(stream(received, routedLocal, answeredLocal)), {
      kind: 'restored',
      live: false,
    });
    expect(never.draft).toMatchObject({ interrupted: true, startedAt: null, text: '' });
    const again = fold([...partial, ...stream(received).map((event) => ({ ...event, seq: 9 }))]);
    expect(again.draft).toBeNull();
  });
});

// An input this build doesn't know (version skew: a newer page wrote it) fails loudly, naming only
// its type or kind, never its contents, which can carry ticket or draft text into the console
// (code review B IN-14; errors are reported by name, never their message).
describe('an input the view model doesn’t know', () => {
  test('throws a TypeError naming its type or kind, with none of its text', () => {
    const view = initView({
      id: 't-1',
      text: 'Kettle arrived cracked',
      source: { kind: 'paste' },
      localOnly: false,
      createdAt: 1,
    });
    const event = {
      v: 1,
      ticketId: 't-1',
      seq: 0,
      at: 1,
      type: 'draft.rewritten',
      text: 'Hi Grace, your kettle order NW-20417',
    } as unknown as ViewInput;
    expect(() => reduce(view, event)).toThrow(
      new TypeError('view model: unhandled input draft.rewritten'),
    );
    expect(() =>
      reduce(view, { kind: 'unknown', note: 'NW-20417' } as unknown as ViewInput),
    ).toThrow(new TypeError('view model: unhandled input unknown'));
  });
});
