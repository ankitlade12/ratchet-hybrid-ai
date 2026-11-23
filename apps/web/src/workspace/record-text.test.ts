// The record card's words (UI-SPEC W6, W9, §9.5): the urgency chip in each of the six display
// states, the no-answer blocks, the meta row and the field names, all from the view the reducer
// builds, so the card shows every state the router can produce.
import type {
  CapturedError,
  TicketEvent,
  TicketEventBody,
  TriageAnswer,
  URGENCY_STATES,
  UrgencyState,
} from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { formatTime } from './format.ts';
import { bankNote, fieldName, metaText, noAnswerBlock, urgencyChip } from './record-text.ts';
import { initView, reduce, type ViewInput, type WorkspaceView } from './view-model.ts';

const NANO: TriageAnswer = {
  category: 'billing_charge',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-31877',
  product: '',
  customer_name: '',
  amount: '$42.00',
};
const TEXT =
  'Refund one of two payments\nHi, I was charged twice for order NW-31877 ($42.00). Please refund one.';

type Step = TicketEventBody | Exclude<ViewInput, TicketEvent>;

// A ticket's view from the router's events and the runtime's inputs, in order.
function view(steps: Step[], ticket: { localOnly?: boolean; text?: string } = {}): WorkspaceView {
  let seq = 0;
  let at = 1_000;
  let current = initView({
    id: 't-1',
    text: ticket.text ?? TEXT,
    source: { kind: 'paste' },
    localOnly: ticket.localOnly ?? false,
    createdAt: at,
  });
  for (const step of steps) {
    at += 100;
    current = reduce(
      current,
      'type' in step ? ({ ...step, v: 1, ticketId: 't-1', seq: seq++, at } as TicketEvent) : step,
    );
  }
  return current;
}

function received(online = true, localOnly = false): TicketEventBody {
  return { type: 'received', localOnly, online, chars: TEXT.length };
}

function answer(urgencyState: UrgencyState, answer: TriageAnswer | null = NANO): TicketEventBody {
  return {
    type: 'answer',
    source: answer === null ? 'none' : 'on_device',
    verified: true,
    route: answer === null ? 'deferred' : 'local',
    answer,
    urgencyState,
  };
}

const UNAVAILABLE_ERROR: CapturedError = { tier: 'cloud', name: 'FirebaseError', message: '' };

function answeredIn(state: (typeof URGENCY_STATES)[number], extra: Step[] = []): WorkspaceView {
  return view([
    received(),
    { type: 'routed', route: 'local', reasons: [] },
    answer(state),
    ...extra,
  ]);
}

describe('the urgency chip (W9)', () => {
  test('each of the six display states has its label, caption and look', () => {
    const cueFailed: Step = { type: 'check.failed', kind: 'cue', reason: 'cloud_unavailable' };
    const states = {
      as_answered: answeredIn('as_answered'),
      high_check_pending: answeredIn('high_check_pending', [{ type: 'check.queued', kind: 'cue' }]),
      high_unverified: answeredIn('high_unverified', [cueFailed]),
      raised_after_check: answeredIn('raised_after_check'),
      kept_after_check: answeredIn('kept_after_check'),
      agent_confirmed: answeredIn('agent_confirmed'),
    };
    expect(Object.fromEntries(Object.entries(states).map(([s, v]) => [s, urgencyChip(v)]))).toEqual(
      {
        as_answered: {
          label: 'Medium',
          spoken: 'Medium',
          caption: null,
          tone: 'plain',
          sortsHigh: false,
        },
        high_check_pending: {
          label: 'High? (check pending)',
          spoken: 'High, check pending',
          caption: 'urgency check in the cloud',
          tone: 'flagged',
          sortsHigh: true,
        },
        high_unverified: {
          label: 'High, unverified',
          spoken: 'High, unverified',
          caption: 'says “charged twice” · check couldn’t run',
          tone: 'flagged',
          sortsHigh: true,
        },
        raised_after_check: {
          label: 'High',
          spoken: 'High',
          caption: 'raised after urgency check',
          tone: 'high',
          sortsHigh: true,
        },
        kept_after_check: {
          label: 'Medium',
          spoken: 'Medium',
          caption: 'checked in the cloud: not high',
          tone: 'plain',
          sortsHigh: false,
        },
        agent_confirmed: {
          label: 'Medium',
          spoken: 'Medium',
          caption: 'set by you',
          tone: 'plain',
          sortsHigh: false,
        },
      },
    );
  });

  test('each level as answered has its own label, and High uses the critical look', () => {
    const level = (urgency: TriageAnswer['urgency']) =>
      urgencyChip(
        view([received(), answer('as_answered', { ...NANO, urgency })], { text: 'Hello' }),
      );
    expect(level('low')).toMatchObject({ label: 'Low', tone: 'plain', sortsHigh: false });
    expect(level('medium')).toMatchObject({ label: 'Medium', tone: 'plain', sortsHigh: false });
    expect(level('high')).toMatchObject({ label: 'High', tone: 'high', sortsHigh: true });
  });

  test('no displayed state below High hides a cue ticket: pending and unverified read as High', () => {
    const low: TriageAnswer = { ...NANO, urgency: 'low' };
    for (const state of ['high_check_pending', 'high_unverified'] as const) {
      const chip = urgencyChip(view([received(), answer(state, low)]));
      expect(chip?.label.startsWith('High')).toBe(true);
      expect(chip).toMatchObject({ tone: 'flagged', sortsHigh: true });
    }
  });

  test('High, unverified says why the check did not answer', () => {
    const why = (steps: Step[], ticket: { localOnly?: boolean } = {}) =>
      urgencyChip(view(steps, ticket))?.caption;
    expect(why([received(true, true), answer('high_unverified')], { localOnly: true })).toBe(
      'says “charged twice” · no cloud check (local only)',
    );
    expect(
      why([
        received(false),
        answer('high_unverified'),
        { type: 'check.skipped', kind: 'cue', reason: 'offline' },
      ]),
    ).toBe('says “charged twice” · check waits for connection');
    expect(
      why([
        received(),
        answer('high_unverified'),
        { type: 'check.skipped', kind: 'cue', reason: 'cloud_unavailable' },
      ]),
    ).toBe('says “charged twice” · check couldn’t run');
    // Online, queued behind a cloud backoff before anyone reviewed it (IN-03): it waits, it isn't
    // "not checked" (WINDOWS entry 18).
    expect(
      why([received(), answer('high_unverified'), { type: 'check.queued', kind: 'cue' }]),
    ).toBe('says “charged twice” · check waits for the cloud');
    expect(
      why([
        received(),
        answer('high_check_pending'),
        { type: 'check.queued', kind: 'cue' },
        { type: 'finalized', reason: 'copied', label: { ...NANO, urgency: 'high' } },
        { type: 'urgency.state', state: 'high_unverified' },
      ]),
    ).toBe('says “charged twice” · not checked');
  });

  test('the trigger phrase shows at most 40 characters, with an ellipsis', () => {
    const long = { ...answeredIn('high_unverified'), cuePhrase: 'smoking'.repeat(9) };
    const caption = urgencyChip(long)?.caption ?? '';
    const cue = /^says “(.*)” · /.exec(caption)?.[1] ?? '';
    expect(cue).toHaveLength(40);
    expect(cue.endsWith('…')).toBe(true);
  });

  test('there is no urgency to show before the answer', () => {
    expect(urgencyChip(view([received()]))).toBeNull();
  });
});

describe('the no-answer blocks (W6)', () => {
  const deferred: Step = { type: 'routed', route: 'deferred', reasons: ['cloud_unavailable'] };
  const missing: Step = {
    type: 'device.unavailable',
    reason: 'nano_missing',
    detail: 'missing',
    error: null,
  };
  const nanoFailed: Step[] = [
    { type: 'device.started', promptHash: 'h', examples: 3 },
    { type: 'device.unavailable', reason: 'nano_unavailable', detail: 'error', error: null },
  ];
  const queued: Step = { type: 'check.queued', kind: 'cloud_triage' };
  const cloudFailed = (status?: number, code?: string): Step => ({
    type: 'cloud.unavailable',
    kind: 'triage',
    error: {
      ...UNAVAILABLE_ERROR,
      ...(status === undefined ? {} : { status }),
      ...(code === undefined ? {} : { code }),
    },
  });

  test('offline, with no usable Nano and the cloud triage queued: waiting for connection', () => {
    const block = noAnswerBlock(
      view([received(false), missing, deferred, queued, answer('as_answered', null)]),
    );
    expect(block).toEqual({
      kind: 'waiting',
      title: 'Waiting for connection',
      body: 'On-device AI isn’t available here, so this ticket waits on this device until you’re back online. Ratchet triages it then.',
      action: null,
      tone: 'caution',
    });
  });

  test('online, the cloud failed and no usable Nano: no answer yet, with the cause and a retry', () => {
    const block = noAnswerBlock(
      view([
        received(),
        missing,
        { type: 'cloud.send', kind: 'triage', promptHash: 'h' },
        cloudFailed(503),
        deferred,
        queued,
        answer('as_answered', null),
      ]),
    );
    expect(block).toEqual({
      kind: 'no-answer',
      title: 'No answer yet',
      body: 'The cloud didn’t answer (the request failed) and on-device AI isn’t available here. Ratchet retries this ticket automatically.',
      action: { label: 'Retry triage now', does: 'retriage', style: 'text' },
      tone: 'caution',
    });
  });

  test.each([
    [429, undefined, 'it’s over its request limit for now'],
    [402, undefined, 'cloud calls are paused for this project'],
    [undefined, undefined, 'it couldn’t be reached'],
  ])('a cloud failure with status %s and code %s reads as “%s”', (status, code, cause) => {
    const block = noAnswerBlock(
      view([
        received(),
        missing,
        cloudFailed(status, code),
        deferred,
        queued,
        answer('as_answered', null),
      ]),
    );
    expect(block?.body).toContain(`(${cause})`);
  });

  test('a timeout names the deadline', () => {
    const block = noAnswerBlock(
      view([
        received(),
        missing,
        { type: 'cloud.timeout', kind: 'triage', deadlineMs: 8000 },
        deferred,
        queued,
        answer('as_answered', null),
      ]),
    );
    expect(block?.body).toContain('(it didn’t reply in 8 s)');
  });

  test('App Check blocking the cloud offers Reload Ratchet instead of a retry', () => {
    for (const error of [
      cloudFailed(401),
      cloudFailed(403),
      cloudFailed(undefined, 'appCheck/throttled'),
    ]) {
      const block = noAnswerBlock(
        view([received(), missing, error, deferred, queued, answer('as_answered', null)]),
      );
      expect(block).toMatchObject({
        kind: 'no-answer',
        title: 'No answer yet',
        body: 'The cloud didn’t answer (App Check blocked the request) and on-device AI isn’t available here. Reload Ratchet to retry.',
        action: { label: 'Reload Ratchet', does: 'reload', style: 'button' },
        tone: 'critical',
      });
    }
  });

  test('Local only with no usable Nano says so; nothing ran', () => {
    const block = noAnswerBlock(
      view(
        [
          received(true, true),
          missing,
          { type: 'routed', route: 'deferred', reasons: ['local_only'] },
          answer('as_answered', null),
        ],
        { localOnly: true },
      ),
    );
    expect(block).toEqual({
      kind: 'local-only',
      title: 'Local only needs on-device AI',
      body: 'This ticket is Local only, and on-device AI isn’t available right now, so nothing ran. To use the cloud, start over with Local only off.',
      // Plan 03-13: the start-over action (WINDOWS entry 12).
      action: { label: 'Turn off Local only and start over', does: 'start-over', style: 'button' },
      tone: 'neutral',
    });
  });

  test('Nano failed with a cloud triage queued for reconnect: no action to take', () => {
    const block = noAnswerBlock(
      view([received(false), ...nanoFailed, deferred, queued, answer('as_answered', null)]),
    );
    expect(block).toEqual({
      kind: 'nano-failed',
      title: 'Nano couldn’t answer this ticket',
      body: 'Ratchet triages it in the cloud when you reconnect.',
      action: null,
      tone: 'caution',
    });
  });

  test('Nano failed and no cloud answer is possible: Triage again', () => {
    const block = noAnswerBlock(
      view(
        [
          received(true, true),
          ...nanoFailed,
          { type: 'routed', route: 'deferred', reasons: ['local_only'] },
          answer('as_answered', null),
        ],
        { localOnly: true },
      ),
    );
    expect(block).toEqual({
      kind: 'nano-failed',
      title: 'Nano couldn’t answer this ticket',
      body: 'Try again, or start a new ticket.',
      action: { label: 'Triage again', does: 'retriage', style: 'button' },
      tone: 'caution',
    });
  });

  test('triage interrupted when Ratchet closed: Triage again', () => {
    expect(noAnswerBlock(view([received(), { kind: 'restored', live: false }]))).toEqual({
      kind: 'interrupted',
      title: 'Triage stopped when Ratchet closed',
      body: 'The panel or tab closed before Nano or the cloud answered.',
      action: { label: 'Triage again', does: 'retriage', style: 'button' },
      tone: 'neutral',
    });
  });

  test('an internal error shows no block: the ticket note says what to do instead', () => {
    const failed = view([
      received(),
      { kind: 'failed', where: 'triage', name: 'InvalidStateError' },
    ]);
    expect(failed.status).toBe('no-answer');
    expect(noAnswerBlock(failed)).toBeNull();
  });

  test('streaming and answered tickets show their chips, not a block', () => {
    expect(noAnswerBlock(view([received()]))).toBeNull();
    expect(noAnswerBlock(answeredIn('as_answered'))).toBeNull();
  });
});

describe('the meta row (W6, W12)', () => {
  const now = 1_000_000;
  test('an unreviewed ticket reads Not reviewed', () => {
    expect(metaText(answeredIn('as_answered'), now)).toEqual({
      review: 'Not reviewed',
      copied: null,
    });
  });

  test('a review reads its reason and time; a later Copy keeps it and adds Copied', () => {
    const confirmed = answeredIn('as_answered', [
      { type: 'finalized', reason: 'confirmed', label: NANO },
    ]);
    const at = confirmed.finalized?.at ?? 0;
    expect(metaText(confirmed, now)).toEqual({
      review: `Confirmed ${formatTime(at, now)}`,
      copied: null,
    });
    const copiedAfter = reduce(confirmed, { kind: 'copy', at: at + 9_000, counted: true });
    expect(metaText(copiedAfter, now)).toEqual({
      review: `Confirmed ${formatTime(at, now)}`,
      copied: `Copied ${formatTime(at + 9_000, now)}`,
    });
  });

  test('an early Copy reads Copied while the state stays Not reviewed', () => {
    const early = reduce(answeredIn('as_answered'), { kind: 'copy', at: 2_000, counted: false });
    expect(metaText(early, now)).toEqual({
      review: 'Not reviewed',
      copied: `Copied ${formatTime(2_000, now)}`,
    });
  });

  test('a counted Copy as the strongest reason reads Copied once', () => {
    const copied = answeredIn('as_answered', [
      { type: 'finalized', reason: 'copied', label: NANO },
    ]);
    const at = copied.finalized?.at ?? 0;
    const withCopy = reduce(copied, { kind: 'copy', at, counted: true });
    expect(metaText(withCopy, now)).toEqual({
      review: `Copied ${formatTime(at, now)}`,
      copied: null,
    });
  });

  test('the example bank note: excluded, or kept out for instruction-like text', () => {
    expect(bankNote(answeredIn('as_answered'))).toBeNull();
    const excluded = answeredIn('as_answered', [
      { type: 'bank.changed', op: 'upsert', exampleTicketId: 't-1', excluded: true },
    ]);
    expect(bankNote(excluded)).toBe('Kept out of the example bank');
    const flagged = answeredIn('as_answered', [
      { type: 'flagged', patterns: ['ignore_instructions'] },
    ]);
    expect(bankNote(flagged)).toBe('Kept out of the example bank: instruction-like text');
  });
});

test('a field row’s name gives its value, or Not in ticket, and how to edit it', () => {
  expect(fieldName('order_id', 'NW-31877')).toBe('Order ID: NW-31877. Edit order ID');
  expect(fieldName('customer_name', '')).toBe('Customer: Not in ticket. Edit customer');
  expect(fieldName('amount', '$64.50')).toBe('Amount: $64.50. Edit amount');
});
