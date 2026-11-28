// The route receipt's three facts (UI-SPEC W7, WORK-06, D-21): who answered, where the text went
// and trust with its n, or why the cloud answered. Every answer-label state is built from the
// reducer's view of the router's events, and line 2 reads only the send ledger and cloud events.
import { describe, expect, test } from 'vitest';
import {
  kindsPhrase,
  line3Text,
  localOnlyNote,
  type ReceiptInput,
  receiptLines,
  receiptSentence,
} from './receipt-text.ts';
import {
  answered,
  answerStates,
  cloudAnswered,
  cloudCall,
  deadlineFallback,
  deviceVerified,
  doubleChecked,
  FRESH,
  gate,
  ledger,
  offlineAnswer,
  PRACTICING,
  received,
  retrieved,
  routed,
  START,
  sent,
  snapshot,
  TRUSTED,
  trustAt,
  viewOf,
} from './test-views.ts';

const POLICY = { tau: 0.9, window: 200, cloudDeadlineMs: 8000, shadowRate: 0.2, bankMinSize: 3 };
const STATES = answerStates();

function lines(view: ReceiptInput['view'], input: Partial<ReceiptInput> = {}) {
  return receiptLines({
    view,
    policy: POLICY,
    online: true,
    adapterKind: 'live',
    availability: 'available',
    ...input,
  });
}

function texts(view: ReceiptInput['view'], input: Partial<ReceiptInput> = {}): string[] {
  const receipt = lines(view, input);
  return [receipt.line1.text, receipt.line2.text, line3Text(receipt.line3)];
}

function state(name: keyof ReturnType<typeof answerStates>): string[] {
  const { view, online } = STATES[name];
  return texts(view, { online });
}

describe('the answer-label states (W7)', () => {
  test('R1: every test passed, no double-check', () => {
    const receipt = lines(deviceVerified());
    expect(texts(deviceVerified())).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device',
      'trusted 96% (n=180) · verified',
    ]);
    expect(receipt.line1.dot).toBe('device');
    expect(receipt.line2.help).toBeNull();
    expect(receipt.line3.whisker).toMatchObject({ n: 180, low: 96, trusted: true });
    expect(receipt.line3.tags).toEqual(['verified']);
    expect(receipt.line3.help).toBe('trust');
  });

  test('R2: every test passed and a double-check was sent', () => {
    expect(state('R2')).toEqual([
      'Answered by Nano on this device',
      'Text sent to the cloud for a double-check',
      'trusted 96% (n=180) · verified · double-checking',
    ]);
    expect(lines(STATES.R2.view).line2.help).toBe('double-check');
  });

  test('R2a: the double-check came back the same', () => {
    expect(state('R2a')).toEqual([
      'Answered by Nano on this device',
      'Text sent to the cloud for a double-check',
      'trusted 96% (n=180) · verified · double-check matched',
    ]);
  });

  test('R2b: the double-check came back different', () => {
    expect(state('R2b')).toEqual([
      'Answered by Nano on this device',
      'Text sent to the cloud for a double-check',
      'trusted 96% (n=180) · changed after review',
    ]);
    // A caution tag with no help of its own: the line carries no "?".
    expect(lines(STATES.R2b.view).line3.help).toBeNull();
  });

  test('R3: a test failed, so the cloud answered while Nano practiced', () => {
    const receipt = lines(cloudAnswered());
    expect(state('R3')).toEqual([
      'Answered by Gemini in the cloud',
      'Text sent to the cloud for triage',
      'Why the cloud: Nano is still practicing',
    ]);
    expect(receipt.line1.dot).toBe('cloud');
    expect(receipt.line3.whisker).toBeNull();
    expect(receipt.line3.tags).toEqual([]);
    expect(receipt.line3.help).toBeNull();
  });

  test('R4: the cloud missed its deadline, so Nano’s answer shows, unverified', () => {
    const receipt = lines(deadlineFallback('timeout'));
    expect(state('R4')).toEqual([
      'Answered by Nano on this device',
      'Sent to the cloud, no reply in 8 s; showing the on-device answer, unverified',
      'practicing: 84% of 90% (n=13)',
    ]);
    expect(receipt.line3.whisker).toMatchObject({ n: 13, low: 84, trusted: false });
    expect(receipt.line3.help).toBe('trust');
  });

  test('R5: the cloud request failed after sending', () => {
    expect(state('R5')).toEqual([
      'Answered by Nano on this device',
      'Sent to the cloud, request failed; showing the on-device answer, unverified',
      'practicing: 84% of 90% (n=13)',
    ]);
  });

  test('R6: the cloud was known down before sending', () => {
    expect(state('R6')).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device',
      'practicing: 84% of 90% (n=13) · unverified · cloud paused',
    ]);
    expect(lines(STATES.R6.view).line3.help).toBe('unverified');
  });

  test('R7: offline, Nano ready, a test failed, a check queued', () => {
    expect(state('R7')).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device; it will be checked in the cloud when you reconnect',
      'practicing: 84% of 90% (n=13) · local, unverified',
    ]);
    expect(lines(STATES.R7.view, { online: false }).line3.help).toBe('unverified');
  });

  test('R7 with a double-check queued says it waits for the connection', () => {
    const view = offlineAnswer(PRACTICING, [{ type: 'check.queued', kind: 'shadow' }]);
    expect(texts(view, { online: false })[2]).toBe(
      'practicing: 84% of 90% (n=13) · local, unverified · double-check waits for connection',
    );
  });

  test('R7a: offline, every test passed', () => {
    expect(state('R7a')).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device',
      'trusted 96% (n=180) · verified',
    ]);
    const queued = offlineAnswer(TRUSTED, [{ type: 'check.queued', kind: 'shadow' }]);
    expect(texts(queued, { online: false })).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device; it will be checked in the cloud when you reconnect',
      'trusted 96% (n=180) · verified · double-check waits for connection',
    ]);
  });

  test('R8: offline, no usable Nano: the ticket waits', () => {
    expect(state('R8')).toEqual([
      'Not answered yet',
      'Kept on this device until you reconnect',
      'Queued: triage runs when you reconnect',
    ]);
    expect(lines(STATES.R8.view, { online: false }).line1.dot).toBeNull();
  });

  test('R9: Local only, every test passed', () => {
    expect(state('R9')).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device (local only)',
      'trusted 96% (n=180) · verified',
    ]);
  });

  test('R10: Local only, a test failed', () => {
    expect(state('R10')).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device (local only)',
      'practicing: 84% of 90% (n=13) · local only, unverified',
    ]);
  });

  test('R11: Local only, no usable Nano', () => {
    expect(state('R11')).toEqual([
      'Not answered',
      'Text stayed on this device (local only)',
      'Needs on-device AI',
    ]);
  });

  test('R12: an urgency cue on an answer below high adds the urgency check once sent', () => {
    expect(state('R12')).toEqual([
      'Answered by Nano on this device',
      'Text sent to the cloud for an urgency check',
      'trusted 96% (n=180) · verified',
    ]);
    const offline = offlineAnswer(TRUSTED, [{ type: 'check.queued', kind: 'cue' }]);
    expect(texts(offline, { online: false })[1]).toBe(
      'Text stayed on this device; it will be checked in the cloud when you reconnect',
    );
  });

  test('R13: on-device answers paused by policy', () => {
    expect(state('R13')).toEqual([
      'Answered by Gemini in the cloud',
      'Text sent to the cloud for triage',
      'Why the cloud: on-device answers are paused by policy',
    ]);
  });

  test('R14: a browser without Nano', () => {
    expect(state('R14')).toEqual([
      'Answered by Gemini in the cloud',
      'Text sent to the cloud for triage',
      'Why the cloud: Nano isn’t available in this browser',
    ]);
  });

  test('R15: Local only turned on after a send', () => {
    expect(state('R15')).toEqual([
      'Answered by Gemini in the cloud',
      'Text sent to the cloud for triage before you turned on Local only. Nothing more will be sent.',
      'Why the cloud: Nano is still practicing',
    ]);
  });
});

describe('line 2 reads the ledger and the cloud events', () => {
  test('a send whose ledger read has not landed yet still reads as sent', () => {
    const view = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1, ['trust_low']),
      routed('cloud', ['trust_low']),
      ...cloudCall('triage'),
      answered('in_cloud', true, 'cloud'),
    ]);
    expect(texts(view)[1]).toBe('Text sent to the cloud for triage');
  });

  test('other kinds after a timeout follow as their own sentence', () => {
    const view = deadlineFallback('timeout', {
      extra: [
        { type: 'check.queued', kind: 'cue' },
        { type: 'cloud.send', kind: 'cue', promptHash: 'h-cue' },
      ],
    });
    expect(texts(view)[1]).toBe(
      'Sent to the cloud, no reply in 8 s; showing the on-device answer, unverified. Also sent for an urgency check.',
    );
  });

  test('queued work after a send waits for the connection', () => {
    const view = doubleChecked(undefined, true);
    expect(texts(view, { online: false })[1]).toBe(
      'Text sent to the cloud for a double-check; more will be checked when you reconnect',
    );
  });

  test('a 7,500 ms deadline reads 8 s', () => {
    expect(texts(deadlineFallback('timeout', { deadlineMs: 7500 }))[1]).toBe(
      'Sent to the cloud, no reply in 8 s; showing the on-device answer, unverified',
    );
  });
});

describe('kindsPhrase (W7b)', () => {
  test('one kind', () => {
    expect(kindsPhrase(['triage'])).toBe('triage');
    expect(kindsPhrase(['draft'])).toBe('the draft');
  });

  test('repeated entries of one kind read once, in the fixed order', () => {
    expect(kindsPhrase(['cue', 'triage', 'triage'])).toBe('triage and an urgency check');
    expect(kindsPhrase(['draft', 'cue', 'shadow', 'triage'])).toBe(
      'triage, a double-check, an urgency check and the draft',
    );
  });

  test('drafts alone count after a Regenerate', () => {
    expect(kindsPhrase(['draft', 'draft'])).toBe('2 drafts');
    expect(kindsPhrase(['triage', 'draft', 'draft', 'draft'])).toBe('triage and 3 drafts');
  });
});

describe('trust on line 3', () => {
  test('at n = 0 it reads no practice yet with the reset whisker, never 10%', () => {
    const receipt = lines(offlineAnswer(FRESH), { online: false });
    expect(line3Text(receipt.line3)).toBe('no practice yet (n=0) · local, unverified');
    expect(receipt.line3.whisker).toMatchObject({ n: 0, low: 10, high: 90 });
  });

  test('the low end floors: 0.8999 is practicing at 89%, exactly 0.90 is trusted at 90%', () => {
    const below = { bound: 0.8999, n: 50, agree: 48, demoted: [] };
    const at = { bound: 0.9, n: 50, agree: 48, demoted: [] };
    expect(texts(offlineAnswer(below), { online: false })[2]).toBe(
      'practicing: 89% of 90% (n=50) · local, unverified',
    );
    expect(texts(offlineAnswer(at), { online: false })[2]).toBe('trusted 90% (n=50) · verified');
  });

  test('n reads with en-US separators', () => {
    expect(texts(deviceVerified(snapshot(1174, 30)))[2]).toBe('trusted 96% (n=1,204) · verified');
  });

  test('a trust needed of 0.925 reads 92.5%', () => {
    expect(
      texts(offlineAnswer(PRACTICING), {
        online: false,
        policy: { ...POLICY, tau: 0.925 },
      })[2],
    ).toBe('practicing: 84% of 92.5% (n=13) · local, unverified');
  });
});

describe('line 1 while streaming and in test builds', () => {
  test('a routed tier still answering is never a stalled card', () => {
    const toCloud = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1, ['trust_low']),
      routed('cloud', ['trust_low']),
    ]);
    const toDevice = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1),
      routed('local'),
    ]);
    expect(lines(toCloud).line1).toEqual({
      dot: 'cloud',
      text: 'Gemini is answering in the cloud…',
    });
    expect(lines(toDevice).line1).toEqual({
      dot: 'device',
      text: 'Nano is answering on this device…',
    });
  });

  test('a scripted answer never passes as live', () => {
    expect(lines(cloudAnswered(), { adapterKind: 'scripted' }).line1.text).toBe(
      'Scripted: answered by Gemini in the cloud',
    );
  });
});

describe('the sentence form (W7d)', () => {
  test('R1 reads as one sentence per line, with percent and tickets spelled out', () => {
    expect(receiptSentence(lines(deviceVerified()))).toBe(
      'Answered by Nano on this device. Text stayed on this device. Trusted 96 percent from 180 tickets, verified.',
    );
  });

  test('R3 and R4', () => {
    expect(receiptSentence(lines(cloudAnswered()))).toBe(
      'Answered by Gemini in the cloud. Text sent to the cloud for triage. Why the cloud: Nano is still practicing.',
    );
    expect(receiptSentence(lines(deadlineFallback('timeout')))).toBe(
      'Answered by Nano on this device. Sent to the cloud, no reply in 8 s; showing the on-device answer, unverified. Practicing: 84 percent of 90 percent from 13 tickets.',
    );
  });

  test('thousands and one ticket', () => {
    expect(receiptSentence(lines(deviceVerified(snapshot(1174, 30))))).toBe(
      'Answered by Nano on this device. Text stayed on this device. Trusted 96 percent from 1,204 tickets, verified.',
    );
    expect(receiptSentence(lines(offlineAnswer(snapshot(1, 0)), { online: false }))).toBe(
      'Answered by Nano on this device. Text stayed on this device. Practicing: 31 percent of 90 percent from 1 ticket, local, unverified.',
    );
  });

  test('a line that ends its own sentence gets no second period', () => {
    expect(receiptSentence(lines(STATES.R15.view))).toBe(
      'Answered by Gemini in the cloud. Text sent to the cloud for triage before you turned on Local only. Nothing more will be sent. Why the cloud: Nano is still practicing.',
    );
    const streaming = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1),
      routed('local'),
    ]);
    expect(receiptSentence(lines(streaming))).toBe(
      'Nano is answering on this device… Text stayed on this device. Practicing: 84 percent of 90 percent from 13 tickets.',
    );
  });

  test('a scripted answer keeps its label in the sentence', () => {
    expect(receiptSentence(lines(cloudAnswered(), { adapterKind: 'scripted' }))).toMatch(
      /^Scripted: answered by Gemini in the cloud\. /,
    );
  });

  test('every answer-label state reads as whole sentences', () => {
    for (const { view, online } of Object.values(STATES)) {
      const sentence = receiptSentence(lines(view, { online }));
      expect(sentence).toMatch(/[.…]$/);
      expect(sentence).not.toMatch(/\(n=|%| · /);
    }
  });
});

// W14 (plan 03-13; D-23): Local only turned on mid-ticket, with the honest "already sent".
describe('Local only turned on mid-ticket (W14, R15)', () => {
  const at = (minutes: number) => new Date(2026, 10, 23, 10, minutes).getTime();
  const now = at(50);

  test('the note names when, what was sent before and when; the receipt reads R15', () => {
    const view = cloudAnswered({
      extra: [
        ledger(sent('triage', at(41)), sent('draft', at(42))),
        { kind: 'local-only-on', at: at(45) },
      ],
    });
    expect(localOnlyNote(view, now)).toBe(
      'Local only from 10:45 AM. Already sent before that: triage and the draft, 10:41 AM and 10:42 AM.',
    );
    expect(lines(view).line2.text).toBe(
      'Text sent to the cloud for triage and the draft before you turned on Local only. Nothing more will be sent.',
    );
  });

  test('sends in the same minute name the time once', () => {
    const view = cloudAnswered({
      extra: [
        ledger(sent('triage', at(41)), sent('draft', at(41) + 20_000)),
        { kind: 'local-only-on', at: at(45) },
      ],
    });
    expect(localOnlyNote(view, now)).toBe(
      'Local only from 10:45 AM. Already sent before that: triage and the draft, 10:41 AM.',
    );
  });

  test('with nothing sent, it says so, and the receipt says the text stayed here (local only)', () => {
    const view = deviceVerified(TRUSTED, [{ kind: 'local-only-on', at: at(45) }]);
    expect(localOnlyNote(view, now)).toBe(
      'Local only from 10:45 AM. Nothing was sent to the cloud.',
    );
    expect(lines(view).line2.text).toBe('Text stayed on this device (local only)');
  });

  // The note and the receipt read the same sends: never "Nothing was sent" over a receipt that says
  // text was sent (code review B WR-01; T-03-11, nothing ever understates a send).
  test('a send the ledger read hasn’t caught up with is named, as line 2 names it', () => {
    const view = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1, ['trust_low']),
      routed('cloud', ['trust_low']),
      ...cloudCall('triage'),
      answered('in_cloud', true, 'cloud'),
      { kind: 'local-only-on', at: at(45) },
    ]);
    expect(lines(view).line2.text).toBe(
      'Text sent to the cloud for triage before you turned on Local only. Nothing more will be sent.',
    );
    expect(localOnlyNote(view, now)).toBe(
      'Local only from 10:45 AM. Already sent before that: triage.',
    );
  });

  test('a write-ahead that landed just after the click is named too, with its time', () => {
    const view = cloudAnswered({
      extra: [
        { kind: 'local-only-on', at: at(45) },
        ledger(sent('triage', at(41)), sent('cue', at(46))),
      ],
    });
    expect(lines(view).line2.text).toBe(
      'Text sent to the cloud for triage and an urgency check before you turned on Local only. Nothing more will be sent.',
    );
    expect(localOnlyNote(view, now)).toBe(
      'Local only from 10:45 AM. Already sent before that: triage and an urgency check, 10:41 AM and 10:46 AM.',
    );
  });

  test('a ticket Local only from the start has no note', () => {
    expect(
      localOnlyNote(viewOf([received({ localOnly: true })], { localOnly: true }), START),
    ).toBeNull();
    expect(localOnlyNote(deviceVerified(), now)).toBeNull();
  });
});

// Ratchet's sample inbox (D-26, UI-SPEC §13.5): trust that includes its outcomes says so on line 3,
// as the calm unit "seeded" after the trust unit and before the verification tags.
describe('seeded trust on line 3 (§13.5)', () => {
  const SEEDED_TRUST = snapshot(160, 7);

  test('reads “trusted 93% (n=167) · seeded · verified”, and so does its spoken form', () => {
    const receipt = lines(deviceVerified(SEEDED_TRUST), { seeded: 167 });
    expect(line3Text(receipt.line3)).toBe('trusted 93% (n=167) · seeded · verified');
    expect(receipt.line3.tags).toEqual(['seeded', 'verified']);
    expect(receiptSentence(receipt)).toContain(
      'Trusted 93 percent from 167 tickets, seeded, verified.',
    );
  });

  test('its “?” explains Seeded trust, unless a caution tag claims it', () => {
    expect(lines(deviceVerified(SEEDED_TRUST), { seeded: 167 }).line3.help).toBe('seeded');
    expect(lines(STATES.R6.view, { seeded: 5 }).line3.help).toBe('unverified');
    const changed = lines(doubleChecked('changed'), { seeded: 5 });
    expect(changed.line3.tags).toEqual(['seeded', 'changed after review']);
    expect(changed.line3.help).toBeNull();
  });

  test('with no seeded outcome in the window, or in a fixture, line 3 is as built', () => {
    expect(line3Text(lines(deviceVerified(SEEDED_TRUST), { seeded: 0 }).line3)).toBe(
      'trusted 93% (n=167) · verified',
    );
    expect(line3Text(lines(deviceVerified(SEEDED_TRUST)).line3)).toBe(
      'trusted 93% (n=167) · verified',
    );
    expect(lines(deviceVerified(SEEDED_TRUST)).line3.help).toBe('trust');
  });

  test('a cloud answer’s line 3 says why the cloud answered, with no trust to label', () => {
    expect(lines(cloudAnswered(), { seeded: 167 }).line3.tags).toEqual([]);
  });
});
