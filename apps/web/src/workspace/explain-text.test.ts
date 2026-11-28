// Tap-to-explain (UI-SPEC W8; DF-03, AF-03): the router's own record in plain words. Every
// sentence is a fixed template filled from the reason codes, the event log, the send ledger, the
// example bank and the trust store; no model writes any of it, and no internal identifier reaches
// the screen (D-37).
import {
  type BankEntry,
  bankEntryFor,
  type Category,
  MIN_DWELL_MS,
  REASON_CODES,
  type TicketEvent,
  TRIAGE_WATCHDOG_MS,
} from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { LANDING_FIXTURES } from '../landing/fixtures.ts';
import {
  type ExplainBlock,
  type ExplainInput,
  explainBlocks,
  lineText,
  REASON_COPY,
  reasonContext,
} from './explain-text.ts';
import { formatTime } from './format.ts';
import { GLOSSARY, type GlossaryTerm, glossaryEntry } from './glossary.ts';
import { DWELL_SECONDS, meterLines, WATCHDOG_SECONDS } from './meter-text.ts';
import { receiptLines, receiptSentence } from './receipt-text.ts';
import {
  type AnswerState,
  answered,
  answerStates,
  cloudAnswered,
  cloudCall,
  cloudFailed,
  deadlineFallback,
  deviceRun,
  deviceVerified,
  doubleChecked,
  gate,
  ledger,
  NANO,
  offlineAnswer,
  PRACTICING,
  received,
  retrieved,
  routed,
  START,
  type Step,
  sent,
  snapshot,
  TEXT,
  TRUSTED,
  trustAt,
  viewOf,
} from './test-views.ts';
import type { WorkspaceView } from './view-model.ts';

const POLICY = { tau: 0.9, window: 200, cloudDeadlineMs: 8000, shadowRate: 0.2, bankMinSize: 3 };
const NOW = START + 60_000;
const WRONG = { ...NANO, category: 'wrong_item' as const };

function entry(ticketId: string, category: Category, text: string, excluded = false): BankEntry {
  return bankEntryFor({
    ticketId,
    cleaned: text,
    label: { ...NANO, category },
    source: 'agent',
    version: 'v1',
    flagged: excluded,
    at: 10,
  });
}

const EXAMPLES: ReadonlyMap<string, BankEntry> = new Map([
  [
    'e-1',
    entry(
      'e-1',
      'damaged_item',
      'Kettle arrived cracked\nHi, the kettle I got arrived cracked along the base. Order NW-20411.',
    ),
  ],
  ['e-2', entry('e-2', 'damaged_item', 'Cracked kettle on arrival\nThe kettle arrived cracked.')],
  [
    'e-3',
    entry(
      'e-3',
      'wrong_item',
      'Wrong kettle sent\nI ordered the steel kettle and a glass one came instead.',
    ),
  ],
]);

function explain(view: WorkspaceView, input: Partial<ExplainInput> = {}): ExplainBlock[] {
  return explainBlocks({
    view,
    policy: POLICY,
    online: true,
    examples: EXAMPLES,
    now: NOW,
    ...input,
  });
}

function block(blocks: ExplainBlock[], id: ExplainBlock['id']): ExplainBlock {
  const found = blocks.find((candidate) => candidate.id === id);
  expect(found, `the ${id} block`).toBeDefined();
  return found as ExplainBlock;
}

function linesOf(blocks: ExplainBlock[], id: ExplainBlock['id']): string[] {
  return block(blocks, id).lines.map(lineText);
}

describe('a cloud answer whose similar past tickets disagreed (SS15)', () => {
  const view = cloudAnswered({ nano: WRONG, gate2: ['vote_disagreed'] });
  const blocks = explain(view);

  test('the blocks come in W8 order, with the footer last', () => {
    expect(blocks.map((each) => each.id)).toEqual([
      'why',
      'tests',
      'similar',
      'verified',
      'ledger',
      'trust',
      'footer',
    ]);
  });

  test('why the cloud answered, and Nano’s practice in the background', () => {
    expect(block(blocks, 'why').heading).toBe('Why the cloud answered');
    expect(linesOf(blocks, 'why')).toEqual([
      'Nano’s trust on this device is 84%, and it needs 90% to answer on its own (n=13). The cloud answers while Nano practices.',
      'Nano also answered in the background for practice. That practice answer wasn’t shown.',
    ]);
  });

  test('the three tests by their plain names', () => {
    expect(block(blocks, 'tests').heading).toBe('The three tests');
    expect(linesOf(blocks, 'tests')).toEqual([
      'Before Nano answers on its own, its answer must pass three tests.',
      'Trusted and ready · not passed: Nano is still practicing',
      'Agrees with similar past tickets · not passed: similar past tickets disagreed with Nano',
      'Complete, and every value is in the ticket · passed',
      'The first test sent this ticket to the cloud; the other two ran on Nano’s practice answer.',
    ]);
  });

  test('the 3 similar past tickets with their categories and snippets', () => {
    expect(block(blocks, 'similar').heading).toBe('Similar past tickets');
    expect(linesOf(blocks, 'similar')).toEqual([
      'The 3 most similar past tickets on this device:',
      'Damaged item · “Kettle arrived cracked Hi, the kettle I got arrived cracked…”',
      'Damaged item · “Cracked kettle on arrival The kettle arrived cracked.”',
      'Wrong item · “Wrong kettle sent I ordered the steel kettle and a glass one…”',
      'Most are Damaged item. Nano said Wrong item.',
    ]);
  });

  test('verified: the cloud is the reference', () => {
    expect(linesOf(blocks, 'verified')).toEqual([
      'Verified: Gemini in the cloud answered. Ratchet uses cloud answers as the reference it checks Nano against.',
    ]);
  });

  test('where the text went, each send with its outcome, and the ledger note', () => {
    expect(block(blocks, 'ledger').heading).toBe('Where the text went');
    expect(linesOf(blocks, 'ledger')).toEqual([
      `${formatTime(START + 600, NOW)} · triage · answered`,
    ]);
    expect(block(blocks, 'ledger').footnote).toBe(
      'Ratchet records each cloud send just before it starts, so this list can include a send that was cancelled at the last moment. It never leaves a send out.',
    );
  });

  test('trust, its likely range, and the rate line', () => {
    expect(linesOf(blocks, 'trust')).toEqual([
      'Trust 84% is the low end of the likely range (84–99%) for how often Nano matches your final answers on this device (n=13). Nano answers on its own when the low end reaches 90%. Only tickets whose similar past tickets agree on a category count toward trust.',
      'At Nano’s current match rate (13 of 13), it could answer on its own after about 21 practice tickets in all.',
    ]);
  });

  test('the footer says no model writes it', () => {
    expect(linesOf(blocks, 'footer')).toEqual([
      'Ratchet builds this explanation from its own record. No model writes it.',
    ]);
  });
});

describe('a device answer that passed all three tests (SS16)', () => {
  const blocks = explain(deviceVerified());

  test('why Nano answered', () => {
    expect(block(blocks, 'why').heading).toBe('Why Nano answered');
    expect(linesOf(blocks, 'why')).toEqual([
      'All three tests passed, so Nano answered on this device.',
    ]);
  });

  test('every test passed', () => {
    expect(linesOf(blocks, 'tests')).toEqual([
      'Before Nano answers on its own, its answer must pass three tests.',
      'Trusted and ready · passed',
      'Agrees with similar past tickets · passed',
      'Complete, and every value is in the ticket · passed',
    ]);
  });

  test('the similar tickets agree with Nano', () => {
    expect(linesOf(blocks, 'similar').at(-1)).toBe(
      'Most are Damaged item. Nano said Damaged item.',
    );
  });

  test('verified, nothing sent, and trusted', () => {
    expect(linesOf(blocks, 'verified')).toEqual(['Verified: all three tests passed.']);
    expect(linesOf(blocks, 'ledger')).toEqual([
      'Nothing was sent to the cloud. The text stayed on this device.',
    ]);
    expect(block(blocks, 'ledger').footnote).toBeUndefined();
    expect(linesOf(blocks, 'trust')).toEqual([
      'Trust 96% is the low end of the likely range (96–99%) for how often Nano matches your final answers on this device (n=180). Nano answers on its own when the low end reaches 90%. Only tickets whose similar past tickets agree on a category count toward trust.',
    ]);
  });

  test('a double-check adds why this ticket was picked', () => {
    expect(linesOf(explain(doubleChecked()), 'why')).toEqual([
      'All three tests passed, so Nano answered on this device.',
      'Ratchet picked this ticket for a cloud double-check: about 1 in 5 trusted on-device answers get one.',
    ]);
  });
});

describe('where the text went', () => {
  test('sends list in append order, ties at the same time kept in log order', () => {
    const view = deviceVerified(TRUSTED, [
      ledger(sent('cue', 5_000), sent('shadow', 5_000), sent('cue', 4_000)),
    ]);
    expect(linesOf(explain(view), 'ledger')).toEqual([
      `${formatTime(5_000, NOW)} · urgency check · sent`,
      `${formatTime(5_000, NOW)} · double-check · sent`,
      `${formatTime(4_000, NOW)} · urgency check · sent`,
    ]);
  });

  test('each send pairs with its outcome', () => {
    const at = formatTime(START + 600, NOW);
    expect(linesOf(explain(deadlineFallback('timeout')), 'ledger')).toEqual([
      `${at} · triage · no reply in 8 s`,
    ]);
    expect(linesOf(explain(deadlineFallback('error')), 'ledger')).toEqual([
      `${at} · triage · request failed`,
    ]);
    expect(linesOf(explain(deadlineFallback('error', { status: 401 })), 'ledger')).toEqual([
      `${at} · triage · blocked by App Check`,
    ]);
    const shadowAt = formatTime(START + 1_500, NOW);
    expect(linesOf(explain(doubleChecked()), 'ledger')).toEqual([
      `${shadowAt} · double-check · in progress`,
    ]);
    expect(linesOf(explain(doubleChecked('same')), 'ledger')).toEqual([
      `${shadowAt} · double-check · result: same`,
    ]);
    expect(linesOf(explain(doubleChecked('changed')), 'ledger')).toEqual([
      `${shadowAt} · double-check · result: different`,
    ]);
  });

  // The router sends a stalled cloud draft once more (D-42): two ledger entries of one kind, where an
  // earlier entry reads as sent and the latest reads the outcome of the latest call. The first
  // call's timeout is not the second's outcome, and a second that stalls too still is a timeout.
  test('a draft sent again after a stall reads sent, then its own outcome', () => {
    const draftStarted: Step = {
      type: 'draft.started',
      tier: 'cloud',
      reason: 'auto',
      promptHash: 'h-draft',
    };
    const send: Step = { type: 'cloud.send', kind: 'draft', promptHash: 'h-draft' };
    const stall: Step = { type: 'cloud.timeout', kind: 'draft', deadlineMs: 10_000 };
    const written = ledger(
      sent('triage', START + 600),
      sent('draft', START + 2_000),
      sent('draft', START + 12_000),
    );
    const triage = `${formatTime(START + 600, NOW)} · triage · answered`;
    const first = `${formatTime(START + 2_000, NOW)} · draft · sent`;
    const second = (outcome: string) => `${formatTime(START + 12_000, NOW)} · draft · ${outcome}`;

    const answeredAgain = cloudAnswered({
      extra: [
        draftStarted,
        send,
        stall,
        send,
        { type: 'cloud.done', kind: 'draft', latencyMs: 2_500 },
        { type: 'draft.done', tier: 'cloud', text: 'Hi', latencyMs: 2_500 },
        written,
      ],
    });
    expect(linesOf(explain(answeredAgain), 'ledger')).toEqual([triage, first, second('answered')]);

    const inFlight = cloudAnswered({ extra: [draftStarted, send, stall, send, written] });
    expect(linesOf(explain(inFlight), 'ledger')).toEqual([triage, first, second('in progress')]);

    const stalledTwice = cloudAnswered({
      extra: [draftStarted, send, stall, send, stall, written],
    });
    expect(linesOf(explain(stalledTwice), 'ledger')).toEqual([
      triage,
      first,
      second('no reply in 10 s'),
    ]);
  });

  test('a send whose ledger read has not landed yet is still listed', () => {
    const view = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1, ['trust_low']),
      routed('cloud', ['trust_low']),
      ...cloudCall('triage'),
      answered('in_cloud', true, 'cloud'),
    ]);
    expect(linesOf(explain(view), 'ledger')).toEqual(['triage · answered']);
  });

  test('work waiting offline says it runs when you reconnect', () => {
    const view = offlineAnswer(PRACTICING, [{ type: 'check.queued', kind: 'shadow' }]);
    expect(linesOf(explain(view, { online: false }), 'ledger')).toEqual([
      'Nothing was sent to the cloud. The text stayed on this device.',
      'Waiting: the double-check runs when you reconnect',
    ]);
  });
});

describe('similar past tickets', () => {
  test('fewer than 3 say so', () => {
    const one = deviceVerified(TRUSTED, []);
    const oneView = { ...one, retrieved: { exampleIds: ['e-2'], vote: null } };
    expect(linesOf(explain(oneView), 'similar')).toEqual([
      'The most similar past ticket on this device:',
      'Damaged item · “Cracked kettle on arrival The kettle arrived cracked.”',
      'Only 1 similar past ticket was found.',
    ]);
    const noneView = { ...one, retrieved: { exampleIds: [], vote: null } };
    expect(linesOf(explain(noneView), 'similar')).toEqual(['No similar past tickets yet.']);
    const twoView = {
      ...one,
      retrieved: { exampleIds: ['e-1', 'e-2'], vote: 'damaged_item' as const },
    };
    expect(linesOf(explain(twoView), 'similar').at(-1)).toBe(
      'Only 2 similar past tickets were found. Most are Damaged item. Nano said Damaged item.',
    );
  });

  test('three with no majority don’t share a category', () => {
    const view = cloudAnswered({ gate2: ['vote_no_majority'] });
    const split = { ...view, retrieved: { exampleIds: ['e-1', 'e-2', 'e-3'], vote: null } };
    expect(linesOf(explain(split), 'similar').at(-1)).toBe('They don’t share a category.');
  });

  test('an example excluded or cleared since says it is no longer in the example bank', () => {
    const examples = new Map([
      ['e-1', entry('e-1', 'damaged_item', 'Kettle cracked', true)],
      ['e-2', EXAMPLES.get('e-2') as BankEntry],
    ]);
    const lines = linesOf(explain(deviceVerified(), { examples }), 'similar');
    expect(lines.slice(1, 4)).toEqual([
      'Damaged item · “Kettle cracked” (no longer in the example bank)',
      'Damaged item · “Cracked kettle on arrival The kettle arrived cracked.”',
      'A past ticket (no longer in the example bank)',
    ]);
  });

  test('snippets keep the text as written: no markup is read', () => {
    const examples = new Map([['e-1', entry('e-1', 'damaged_item', '<b>Refund</b> &amp; more')]]);
    const view = { ...deviceVerified(), retrieved: { exampleIds: ['e-1'], vote: null } };
    expect(linesOf(explain(view, { examples }), 'similar')[1]).toBe(
      'Damaged item · “<b>Refund</b> &amp; more”',
    );
  });

  test('while the example bank is read the block waits, and a failed read says so', () => {
    expect(block(explain(deviceVerified(), { examples: 'loading' }), 'similar').loading).toBe(true);
    expect(linesOf(explain(deviceVerified(), { examples: 'failed' }), 'similar')).toContain(
      'Ratchet couldn’t read the example bank on this device.',
    );
  });
});

describe('verified or unverified, and why', () => {
  test('the cloud’s failures and the overrides name their cause', () => {
    const states = answerStates();
    expect(linesOf(explain(states.R4.view), 'verified')).toEqual([
      'Unverified: the cloud didn’t reply in 8 s',
    ]);
    expect(linesOf(explain(states.R5.view), 'verified')).toEqual([
      'Unverified: the cloud request failed',
    ]);
    expect(linesOf(explain(states.R6.view), 'verified')).toEqual([
      'Unverified: cloud calls were paused, so no cloud check could run',
    ]);
    expect(linesOf(explain(states.R7.view, { online: false }), 'verified')).toEqual([
      'Unverified: you were offline, so no cloud check could run',
    ]);
    expect(linesOf(explain(states.R10.view), 'verified')).toEqual([
      'Unverified: this ticket is Local only',
    ]);
  });

  test('no answer has no verified block', () => {
    expect(explain(answerStates().R8.view, { online: false }).map((each) => each.id)).not.toContain(
      'verified',
    );
  });
});

describe('why there is no answer yet: cloud failures by cause', () => {
  test('App Check, the request limit, a paused project, unreachable, failed', () => {
    const why = (status: number | undefined) => linesOf(explain(cloudFailed(status)), 'why');
    expect(block(explain(cloudFailed(401)), 'why').heading).toBe('Why there’s no answer yet');
    expect(why(401)).toContain(
      'The cloud couldn’t answer: App Check blocked the request. Reload Ratchet to retry.',
    );
    expect(why(429)).toContain(
      'The cloud couldn’t answer: it’s over its request limit for now. Ratchet retries automatically.',
    );
    expect(why(402)).toContain(
      'The cloud couldn’t answer: cloud calls are paused for this project. Ratchet retries automatically.',
    );
    expect(why(undefined)).toContain(
      'The cloud couldn’t answer: it couldn’t be reached. Ratchet retries automatically.',
    );
    expect(why(500)).toContain(
      'The cloud couldn’t answer: the request failed. Ratchet retries automatically.',
    );
  });

  test('a failure with Nano’s answer shown says so', () => {
    expect(linesOf(explain(deadlineFallback('error')), 'why')).toEqual([
      'Nano’s trust on this device is 84%, and it needs 90% to answer on its own (n=13). The cloud answers while Nano practices.',
      'The cloud couldn’t answer: the request failed. Nano’s answer is shown, unverified.',
    ]);
    expect(linesOf(explain(deadlineFallback('timeout')), 'why')).toContain(
      'The cloud didn’t reply within 8 s, so Nano’s on-device answer is shown, unverified. The text was still sent.',
    );
  });
});

describe('Nano couldn’t run: the three variants', () => {
  function escalated(detail: 'watchdog' | 'error' | 'zombie'): WorkspaceView {
    return viewOf([
      trustAt(TRUSTED),
      received(),
      retrieved(),
      gate(1),
      routed('local'),
      { type: 'device.started', promptHash: 'h-device', examples: 3 },
      { type: 'device.unavailable', reason: 'nano_unavailable', detail, error: null },
      routed('cloud', ['nano_unavailable']),
      ledger(sent('triage', START + 900)),
      ...cloudCall('triage'),
      answered('in_cloud', true, 'cloud'),
    ]);
  }

  test('each names what happened and that it never counts against trust', () => {
    expect(linesOf(explain(escalated('watchdog')), 'why')).toEqual([
      'Nano couldn’t run this time: it didn’t answer within 20 s. This never counts against its trust.',
    ]);
    expect(linesOf(explain(escalated('error')), 'why')).toEqual([
      'Nano couldn’t run this time: Chrome reported an on-device error. This never counts against its trust.',
    ]);
    expect(linesOf(explain(escalated('zombie')), 'why')).toEqual([
      'Nano couldn’t run this time: it was still finishing an earlier ticket. This never counts against its trust.',
    ]);
    expect(linesOf(explain(escalated('watchdog')), 'tests')[2]).toBe(
      'Agrees with similar past tickets · not run: Nano couldn’t run just now',
    );
  });

  test('the seconds come from the router’s own constants', () => {
    expect(WATCHDOG_SECONDS * 1000).toBe(TRIAGE_WATCHDOG_MS);
    expect(DWELL_SECONDS * 1000).toBe(MIN_DWELL_MS);
  });
});

describe('overrides first, then each test that didn’t pass', () => {
  // An override routed the ticket, so the cloud never answered it: the trust sentence stops at the
  // trust (code review B CR-01).
  test('offline', () => {
    expect(linesOf(explain(offlineAnswer(PRACTICING), { online: false }), 'why')).toEqual([
      'You were offline, so Nano answered on this device without a cloud check.',
      '“Trusted and ready” didn’t pass: Nano’s trust on this device is 84%, and it needs 90% to answer on its own (n=13).',
    ]);
  });

  test('Local only', () => {
    expect(linesOf(explain(answerStates().R9.view), 'why')).toEqual([
      'This ticket is Local only, so its text stays on this device: no cloud answer, check or draft.',
    ]);
    expect(linesOf(explain(answerStates().R10.view), 'why')).toEqual([
      'This ticket is Local only, so its text stays on this device: no cloud answer, check or draft.',
      '“Trusted and ready” didn’t pass: Nano’s trust on this device is 84%, and it needs 90% to answer on its own (n=13).',
    ]);
  });
});

// D-43: offline, an answer that failed a test always queues a cloud double-check for reconnect; only
// a verified one is sampled at the shadow rate (code review B CR-01).
describe('why an offline answer gets its double-check (D-43)', () => {
  const FORCED =
    'Nano’s answer didn’t pass every test while you were offline, so Ratchet queued a cloud double-check for when you reconnect.';
  const PICKED =
    'Ratchet picked this ticket for a cloud double-check: about 1 in 5 trusted on-device answers get one.';

  test('the front door’s offline entry: the check was queued because a test didn’t pass, and the cloud never answered', () => {
    expect(linesOf(explain(LANDING_FIXTURES.views.offline, { online: false }), 'why')).toEqual([
      'You were offline, so Nano answered on this device without a cloud check.',
      '“Trusted and ready” didn’t pass: Nano’s trust on this device is 84%, and it needs 90% to answer on its own (n=13).',
      FORCED,
    ]);
  });

  test('the same check after reconnecting, and one that couldn’t run, keep the reason it was queued', () => {
    const queued: Step = { type: 'check.queued', kind: 'shadow' };
    const back = offlineAnswer(PRACTICING, [queued]);
    expect(linesOf(explain(back), 'why').at(-1)).toBe(FORCED);
    const skipped = offlineAnswer(PRACTICING, [
      queued,
      { type: 'check.skipped', kind: 'shadow', reason: 'local_only' },
    ]);
    expect(linesOf(explain(skipped), 'why').slice(-2)).toEqual([
      FORCED,
      'The cloud double-check couldn’t run: Local only. The answer stays as shown.',
    ]);
  });

  test('a verified offline answer’s check is still the sampled one', () => {
    const sampled = offlineAnswer(TRUSTED, [{ type: 'check.queued', kind: 'shadow' }]);
    expect(linesOf(explain(sampled, { online: false }), 'why').at(-1)).toBe(PICKED);
  });
});

describe('urgency (W9)', () => {
  function withUrgency(
    extra: Step[],
    state: 'high_check_pending' | 'high_unverified' = 'high_check_pending',
  ): WorkspaceView {
    return viewOf(
      [
        trustAt(TRUSTED),
        received(),
        retrieved(),
        gate(1),
        routed('local'),
        ...deviceRun(),
        gate(3),
        answered('on_device', true, 'local', NANO, state),
        ...extra,
      ],
      { text: `${TEXT} I was charged twice for it.` },
    );
  }

  test('shown only when the urgency is not as answered', () => {
    expect(explain(deviceVerified()).map((each) => each.id)).not.toContain('urgency');
  });

  test('each display state has its sentence', () => {
    expect(linesOf(explain(withUrgency([])), 'urgency')).toEqual([
      'The ticket says “charged twice”, so Ratchet shows it as high while the cloud checks the urgency. Nano said medium.',
    ]);
    const failed: Step[] = [
      { type: 'check.failed', kind: 'cue', reason: 'cloud_unavailable' },
      { type: 'urgency.state', state: 'high_unverified' },
    ];
    expect(linesOf(explain(withUrgency(failed)), 'urgency')).toEqual([
      'The ticket says “charged twice”. The urgency check couldn’t run: the cloud is unavailable, so it stays high until you confirm the urgency.',
    ]);
    // Queued behind a cloud backoff, not yet reviewed (IN-03): the check waits for the cloud.
    expect(
      linesOf(
        explain(withUrgency([{ type: 'check.queued', kind: 'cue' }], 'high_unverified')),
        'urgency',
      ),
    ).toEqual([
      'The ticket says “charged twice”. The urgency check waits for the cloud, so it stays high until you confirm the urgency.',
    ]);
    const raised: Step[] = [{ type: 'urgency.state', state: 'raised_after_check' }];
    expect(linesOf(explain(withUrgency(raised)), 'urgency')).toEqual([
      'The cloud urgency check said high, so Ratchet raised it from medium.',
    ]);
    const kept: Step[] = [{ type: 'urgency.state', state: 'kept_after_check' }];
    expect(linesOf(explain(withUrgency(kept)), 'urgency')).toEqual([
      'The cloud urgency check said it isn’t high, so medium stands.',
    ]);
    const confirmed: Step[] = [{ type: 'urgency.state', state: 'agent_confirmed' }];
    expect(linesOf(explain(withUrgency(confirmed)), 'urgency')).toEqual(['You set the urgency.']);
  });
});

describe('trust at n = 0', () => {
  test('says Nano hasn’t practiced yet, never 10%', () => {
    const lines = linesOf(explain(offlineAnswer(snapshot(0, 0)), { online: false }), 'trust');
    expect(lines[0]).toBe(
      'Nano hasn’t practiced on this device yet (n=0). Nano answers on its own when the low end reaches 90%. Only tickets whose similar past tickets agree on a category count toward trust.',
    );
    expect(lines).toContain('21 matches in a row let Nano answer on its own.');
  });

  test('a rate that can’t reach the trust needed within the window says so', () => {
    const lines = linesOf(explain(cloudAnswered({ trust: snapshot(12, 1) })), 'trust');
    expect(lines.at(-1)).toBe(
      'At this match rate, trust can’t reach 90% within your last 200 reviewed tickets; 24 matches in a row would get it there.',
    );
  });
});

describe('REASON_COPY', () => {
  test('every reason code has a long and a short form', () => {
    const context = reasonContext(cloudAnswered(), POLICY);
    expect(Object.keys(REASON_COPY).sort()).toEqual([...REASON_CODES].sort());
    for (const code of REASON_CODES) {
      expect(REASON_COPY[code].long(context).length).toBeGreaterThan(20);
      expect(REASON_COPY[code].short(context).length).toBeGreaterThan(4);
    }
  });
});

// D-37: internal identifiers never reach the screen.
const EVENT_TYPES = [
  'received',
  'flagged',
  'retrieved',
  'gate',
  'routed',
  'device.started',
  'device.field',
  'device.done',
  'device.unavailable',
  'cloud.send',
  'cloud.field',
  'cloud.done',
  'cloud.unavailable',
  'cloud.timeout',
  'answer',
  'urgency.state',
  'check.queued',
  'check.skipped',
  'check.done',
  'check.failed',
  'finalized',
  'trust.updated',
  'bank.changed',
  'error.bug',
  // Plan 03-12's draft events (D-08).
  'draft.started',
  'draft.delta',
  'draft.done',
  'draft.unavailable',
  'draft.regenerate',
] as const satisfies readonly TicketEvent['type'][];
// A new event type fails this check until the scan covers it.
type Unscanned = Exclude<TicketEvent['type'], (typeof EVENT_TYPES)[number]>;
const everyEventScanned: [Unscanned] extends [never] ? true : false = true;

// Product words that happen to be identifiers too: "answer" is the product's own word, the offline
// reason's short form is the plain word "offline", and the replay lab's "Wrong on the device"
// explainer says in plain words that nothing flagged a wrong answer on screen (05-UI-SPEC §19.3).
const ENGLISH_IDENTIFIERS = new Set<string>(['answer', 'offline', 'flagged']);

function forbiddenIn(text: string): string[] {
  const found: string[] = [];
  const word = (term: string) =>
    new RegExp(`(^|[^A-Za-z_.])${term.replace('.', '\\.')}($|[^A-Za-z_])`, 'i');
  if (text.includes('τ')) found.push('τ');
  for (const term of ['tau', 'gate', 'shadow', 'cue']) if (word(term).test(text)) found.push(term);
  for (const code of REASON_CODES) {
    if (!ENGLISH_IDENTIFIERS.has(code) && text.includes(code)) found.push(code);
  }
  for (const type of EVENT_TYPES) {
    if (!ENGLISH_IDENTIFIERS.has(type) && word(type).test(text)) found.push(type);
  }
  for (const model of ['gemini-3.8-flash', 'gemini-3.5-flash-lite']) {
    if (text.includes(model)) found.push(model);
  }
  // "bank" only as "example bank".
  if (/(?<!example )\bbank\b/i.test(text)) found.push('bank without example');
  return found;
}

function allStrings(): string[] {
  const out: string[] = [];
  const views: AnswerState[] = [
    ...Object.values(answerStates()),
    { view: cloudAnswered({ nano: WRONG, gate2: ['vote_disagreed'] }), online: true },
    { view: cloudAnswered({ gate2: ['vote_no_majority'] }), online: true },
    { view: cloudAnswered({ gate1: ['bank_too_small', 'trust_low'] }), online: true },
    { view: cloudFailed(401), online: true },
    { view: cloudFailed(429, false), online: true },
    { view: cloudFailed(undefined), online: false },
    { view: offlineAnswer(snapshot(0, 0)), online: false },
  ];
  for (const { view, online } of views) {
    const lines = receiptLines({
      view,
      policy: POLICY,
      online,
      adapterKind: 'scripted',
      availability: 'available',
    });
    out.push(lines.line1.text, lines.line2.text, lines.line3.text, ...lines.line3.tags);
    out.push(receiptSentence(lines));
    for (const examples of [EXAMPLES, new Map(), 'loading', 'failed'] as const) {
      for (const each of explainBlocks({ view, policy: POLICY, online, examples, now: NOW })) {
        out.push(each.heading ?? '', each.footnote ?? '', ...each.lines.map(lineText));
      }
    }
    for (const availability of [
      'available',
      'downloadable',
      'downloading',
      'unavailable',
      null,
    ] as const) {
      for (const trust of [snapshot(0, 0), PRACTICING, TRUSTED, snapshot(0, 60), null]) {
        const meter = meterLines({
          view,
          snapshot: trust,
          policy: POLICY,
          availability,
          download: 0.42,
          resetCause: trust?.n === 0 ? 'Chrome updated to 158' : null,
        });
        out.push(meter.title, ...meter.lines, meter.outcome ?? '', meter.action?.label ?? '');
      }
    }
    const context = reasonContext(view, POLICY);
    for (const code of REASON_CODES) {
      out.push(REASON_COPY[code].long(context), REASON_COPY[code].short(context));
    }
  }
  for (const term of Object.keys(GLOSSARY) as GlossaryTerm[]) {
    const entry = glossaryEntry(term);
    out.push(entry.label, entry.question, entry.title, entry.body);
  }
  return out.filter((text) => text !== '');
}

describe('no internal identifier reaches the screen (D-37)', () => {
  test('the scan covers every event type', () => {
    expect(everyEventScanned).toBe(true);
  });

  test('the scan catches what it looks for', () => {
    expect(forbiddenIn('the shadow check (τ)')).toEqual(['τ', 'shadow']);
    expect(forbiddenIn('reason trust_low from cloud.timeout')).toEqual([
      'trust_low',
      'cloud.timeout',
    ]);
    expect(forbiddenIn('a cue fired')).toEqual(['cue']);
    expect(forbiddenIn('the bank grew')).toEqual(['bank without example']);
    expect(forbiddenIn('the example bank grew; rescue the aggregate')).toEqual([]);
  });

  test('every string the receipt, explainer, meter and glossary can produce is clean', () => {
    const strings = allStrings();
    expect(strings.length).toBeGreaterThan(500);
    const offending = strings
      .map((text) => ({ text, found: forbiddenIn(text) }))
      .filter((each) => each.found.length > 0);
    expect(offending).toEqual([]);
  });
});

describe('the glossary (UI-SPEC §9.13)', () => {
  test('each term opens with its title and names its question', () => {
    expect(glossaryEntry('Trust')).toEqual({
      label: 'Trust',
      question: 'What does trust mean?',
      title: 'Trust needed: 90%.',
      body: 'Ratchet uses the low end of what Nano’s recent agreement with your final answers could be. Nano answers on its own when that low end reaches 90%. The number after n is how many reviewed tickets it’s based on.',
    });
    expect(glossaryEntry('Cloud double-check', { x: '4' }).body).toBe(
      'Ratchet re-checks some on-device answers in the cloud to keep measuring Nano. The answer shows when it does. About 1 in 4 trusted on-device answers get one.',
    );
    expect(glossaryEntry('Trust basis', { window: '150' }).title).toBe(
      'Based on your last 150 reviewed tickets.',
    );
    expect(glossaryEntry('On-device AI').question).toBe('What is on-device AI?');
  });

  test('every term of UI-SPEC §9.13 and of 05-UI-SPEC §19.3 is there, with no placeholder left', () => {
    expect(Object.keys(GLOSSARY).sort()).toEqual(
      [
        'Cloud double-check',
        'Example bank',
        'Local only',
        'On-device AI',
        'Re-proving trust',
        'Seeded trust',
        'Site access',
        'Trust',
        'Trust basis',
        'Unverified',
        'Urgency check',
        // The replay lab's (plan 05-05).
        'Recorded replay',
        'Learning curve',
        'From ticket 201',
        'Who answered',
        'Local share',
        'Matched the final answer',
        'Wrong on the device',
        'Shown below high, unchecked',
        'Cloud calls',
        'Time to first answer',
        'Time to category',
        'Categories Nano kept missing',
        'Held-out tickets',
        'Prefer on device',
        'Matches the published evaluation',
      ].sort(),
    );
    // The lab's values, where its terms take them (a term without them leaves out the sentence).
    const values = {
      span: 'Nov 21–22, 2026',
      base: '306',
      r: '6',
      s: '8',
      priceDate: 'Nov 21, 2026',
    };
    for (const term of Object.keys(GLOSSARY) as GlossaryTerm[]) {
      const entry = glossaryEntry(term, values);
      expect(`${entry.title} ${entry.body}`).not.toMatch(/[{}]/);
      expect(entry.question).toMatch(/\?$/);
    }
  });
});

// Ratchet's sample inbox (D-26, UI-SPEC §13.5): the Trust block says how much of its trust is
// seeded, where those outcomes were earned, and when they leave the window.
describe('seeded trust in the explainer (§13.5)', () => {
  test('the Trust block names the seeded outcomes and the computer they came from', () => {
    const blocks = explain(deviceVerified(snapshot(160, 7)), {
      seeded: { seeded: 167, n: 167, device: 'Apple M4 Mac' },
    });
    const trust = linesOf(blocks, 'trust');
    expect(trust).toHaveLength(2);
    expect(trust[0]).toMatch(/^Trust 93% is the low end of the likely range .+ \(n=167\)\./);
    expect(trust[1]).toBe(
      '167 of these 167 outcomes are seeded from Ratchet’s sample inbox: Nano earned them in Ratchet’s recorded replay (Apple M4 Mac), not on this device. Trust counts only its last 200 outcomes, so after 200 reviewed tickets that count toward trust, none of these remain.',
    );
  });

  test('says nothing of the sample inbox once none of the outcomes are seeded', () => {
    const blocks = explain(deviceVerified(snapshot(160, 7)), {
      seeded: { seeded: 0, n: 200, device: 'Apple M4 Mac' },
    });
    expect(linesOf(blocks, 'trust').join(' ')).not.toContain('seeded');
    expect(linesOf(explain(deviceVerified(snapshot(160, 7))), 'trust')).toHaveLength(1);
  });
});
