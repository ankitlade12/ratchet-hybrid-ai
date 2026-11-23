// The front door's fixtures are honest (UI-SPEC §24, D-36): every number comes from the router's
// trust.ts (13 of 13 reads 84%, 177 of 180 reads 96%), every view is sample 4 in a state the real
// reducer reaches from a real event stream, and the words the page prints are the Workspace's own
// builders run on those views.
import type { TicketEvent, TicketEventBody } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { lowerBound } from '../../../../packages/router/src/core/trust.ts';
import { draftFlags } from '../workspace/draft-check.ts';
import { draftReceiptLines } from '../workspace/draft-text.ts';
import { recordPolicy } from '../workspace/explain-text.ts';
import { meterLines } from '../workspace/meter-text.ts';
import { line3Text, receiptLines, trustText } from '../workspace/receipt-text.ts';
import { sampleById } from '../workspace/samples.ts';
import { stripItems } from '../workspace/strip-items.ts';
import { trustNumbers } from '../workspace/trust-numbers.ts';
import { initView, reduce, type ViewInput, type WorkspaceView } from '../workspace/view-model.ts';
import {
  ANSWER_AT,
  CLOUD_LATENCY_MS,
  DEVICE_DONE,
  DRAFT_DONE_AT,
  DRAFT_LATENCY_MS,
  DRAFT_STARTED_AT,
  EXAMPLE_ANSWER,
  EXAMPLE_AT,
  EXAMPLE_DRAFT,
  EXAMPLE_ID,
  EXAMPLE_IDS,
  LANDING_FIXTURES,
  TRIAGE_SENT_AT,
  trustSnapshot,
  VOTE,
} from './fixtures.ts';

const POLICY = recordPolicy(null);
const { sample, trust, views, shells } = LANDING_FIXTURES;

// The words a fixture receipt prints: the receipt reads the view's own connectivity.
function receipt(view: WorkspaceView) {
  const lines = receiptLines({
    view,
    policy: POLICY,
    online: view.online,
    adapterKind: null,
    availability: null,
  });
  return [lines.line1.text, lines.line2.text, line3Text(lines.line3)];
}

type Step = TicketEventBody | Exclude<ViewInput, TicketEvent>;

// The events whose time the page's views carry: the answer and Nano's draft.
const TIMED: Partial<Record<TicketEventBody['type'], number>> = {
  answer: ANSWER_AT,
  'draft.started': DRAFT_STARTED_AT,
  'draft.done': DRAFT_DONE_AT,
};

// Sample 4's view from these steps, folded through the Workspace's reducer as the runtime does.
function fold(steps: readonly Step[]): WorkspaceView {
  let view = initView({
    id: EXAMPLE_ID,
    text: sample.text,
    source: { kind: 'sample', id: sample.id },
    localOnly: false,
    createdAt: EXAMPLE_AT,
  });
  let seq = 0;
  for (const step of steps) {
    const at = ('type' in step ? TIMED[step.type] : undefined) ?? EXAMPLE_AT + 100 * (seq + 1);
    view = reduce(
      view,
      'type' in step
        ? ({ ...step, v: 1, ticketId: EXAMPLE_ID, seq: seq++, at } as TicketEvent)
        : step,
    );
  }
  return view;
}

const DEVICE_RUN: Step[] = [
  { type: 'device.started', promptHash: 'h-device', examples: 3 },
  { type: 'device.field', key: 'category', value: EXAMPLE_ANSWER.category },
  { type: 'gate', gate: 2, pass: true, reasons: [] },
  { type: 'device.field', key: 'urgency', value: EXAMPLE_ANSWER.urgency },
  { type: 'device.field', key: 'sentiment', value: EXAMPLE_ANSWER.sentiment },
  { type: 'device.done', ...DEVICE_DONE },
  { type: 'gate', gate: 3, pass: true, reasons: [] },
];

function start(online: boolean): Step[] {
  return [
    { type: 'received', localOnly: false, online, chars: sample.text.length },
    { type: 'retrieved', exampleIds: EXAMPLE_IDS, vote: VOTE },
  ];
}

describe('the numbers come from trust.ts (UI-SPEC §0, §24)', () => {
  test('13 of 13 reads 84%, and 177 of 180 reads 96%', () => {
    expect(trust.practicing).toEqual({ agree: 13, n: 13 });
    expect(trust.trusted).toEqual({ agree: 177, n: 180 });
    expect(Math.floor(lowerBound(13, 0) * 100)).toBe(84);
    expect(Math.floor(lowerBound(177, 3) * 100)).toBe(96);
    const practicing = trustNumbers(trustSnapshot(trust.practicing), POLICY.tau, POLICY.window);
    const trusted = trustNumbers(trustSnapshot(trust.trusted), POLICY.tau, POLICY.window);
    expect([practicing.low, practicing.n, practicing.trusted]).toEqual([84, 13, false]);
    expect([trusted.low, trusted.n, trusted.trusted]).toEqual([96, 180, true]);
  });

  test('the snapshots carry the router’s own bound', () => {
    expect(trustSnapshot(trust.trusted).bound).toBe(lowerBound(177, 3));
    expect(trustSnapshot(trust.practicing).bound).toBe(lowerBound(13, 0));
  });
});

describe('every illustration is sample 4 (UI-SPEC §24, the silkscreen raise)', () => {
  test('the one example ticket is the "Shows every field filled in" sample', () => {
    expect(sample).toBe(sampleById('every-field'));
    expect(sample.subject).toBe('Marlow Canvas Duffel arrived torn (order NWO-58210)');
  });

  test('each view is labeled with its subject, as a sample ticket', () => {
    for (const [name, view] of Object.entries(views)) {
      expect(view.text.split('\n')[0], name).toBe(sample.subject);
      expect(view.source, name).toEqual({ kind: 'sample', id: 'every-field' });
      expect(view.shown, name).toEqual(EXAMPLE_ANSWER);
    }
  });

  test('the answer fills all four fields with what the ticket says', () => {
    for (const value of [
      EXAMPLE_ANSWER.order_id,
      EXAMPLE_ANSWER.product,
      EXAMPLE_ANSWER.customer_name,
      EXAMPLE_ANSWER.amount,
    ]) {
      expect(sample.text).toContain(value);
    }
  });
});

describe('the words the page prints, from the Workspace’s builders', () => {
  test('the docked panel: receipt R1, trusted and verified', () => {
    expect(receipt(views.panel)).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device',
      'trusted 96% (n=180) · verified',
    ]);
  });

  test('entry 1: receipt R3, the cloud answered while Nano practices', () => {
    expect(receipt(views.cloud)).toEqual([
      'Answered by Gemini in the cloud',
      'Text sent to the cloud for triage',
      'Why the cloud: Nano is still practicing',
    ]);
  });

  test('entry 2: practicing, then trusted', () => {
    const meter = meterLines({
      view: views.cloud,
      snapshot: trustSnapshot(trust.practicing),
      policy: POLICY,
      availability: null,
    });
    expect(meter.lines).toEqual([
      'matched 13 of 13 · trust 84% of the 90% needed · about 8 more matches to go',
    ]);
    const trusted = trustNumbers(trustSnapshot(trust.trusted), POLICY.tau, POLICY.window);
    expect(trustText(trusted, POLICY.tau)).toBe('trusted 96% (n=180)');
  });

  test('entry 3: receipt R7 offline, its double-check waiting for connection', () => {
    expect(receipt(views.offline)).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device; it will be checked in the cloud when you reconnect',
      'practicing: 84% of 90% (n=13) · local, unverified · double-check waits for connection',
    ]);
  });

  test('the docked panel’s draft: drafted by Nano here, its text stayed here, drafts learning', () => {
    const lines = draftReceiptLines({
      view: views.panel,
      scripted: false,
      trust: trustSnapshot(trust.drafts),
      policy: POLICY,
      nano: true,
    });
    expect([lines.line1?.text, lines.line2, lines.line3?.text]).toEqual([
      'Drafted by Nano on this device',
      'Text stayed on this device',
      'Nano’s drafts: learning (n=4)',
    ]);
    expect(trustNumbers(trustSnapshot(trust.drafts), POLICY.tau, POLICY.window).trusted).toBe(
      false,
    );
  });

  test('the strips: Nano ready, then offline with two checks waiting', () => {
    expect(stripItems(shells.panel, 'panel').map((item) => item.text)).toEqual([
      'On-device AI ready',
    ]);
    expect(stripItems(shells.offline, 'panel').map((item) => item.text)).toEqual([
      'On-device AI ready',
      'Offline',
      '2 checks waiting for connection',
    ]);
  });
});

describe('Nano’s draft keeps the draft prompt’s house rules (D-10)', () => {
  const paragraphs = EXAMPLE_DRAFT.split('\n\n');

  test('a greeting by the customer’s name, and the agent’s name left as a placeholder', () => {
    expect(paragraphs[0]).toBe(`Hi ${EXAMPLE_ANSWER.customer_name.split(' ')[0]},`);
    expect(EXAMPLE_DRAFT.endsWith('\n[your name]')).toBe(true);
  });

  test('it asks before anything happens, and promises no replacement, refund or date', () => {
    expect(EXAMPLE_DRAFT).toMatch(/\?/);
    for (const promise of [
      /we(’|')ll (send|ship|replace|refund)/i,
      /\bwill (send|ship|replace|refund)/i,
      /\brefund\b/i,
      /\bby (monday|tuesday|wednesday|thursday|friday|tomorrow)\b/i,
    ]) {
      expect(EXAMPLE_DRAFT, String(promise)).not.toMatch(promise);
    }
  });

  test('only the ticket’s facts: the one thing to fill in is the agent’s name', () => {
    expect(draftFlags(EXAMPLE_DRAFT, sample.text).map((flag) => flag.text)).toEqual([
      '[your name]',
    ]);
    for (const fact of [EXAMPLE_ANSWER.order_id, EXAMPLE_ANSWER.product]) {
      expect(EXAMPLE_DRAFT).toContain(fact);
      expect(sample.text).toContain(fact);
    }
  });
});

describe('each view is one the reducer reaches (honest fixtures)', () => {
  test('R1: every test passed and Nano answered on this device, then drafted the reply there', () => {
    expect(
      fold([
        { kind: 'trust-at-routing', snapshot: trustSnapshot(trust.trusted) },
        ...start(true),
        { type: 'gate', gate: 1, pass: true, reasons: [] },
        { type: 'routed', route: 'local', reasons: [] },
        ...DEVICE_RUN,
        {
          type: 'answer',
          source: 'on_device',
          verified: true,
          route: 'local',
          answer: EXAMPLE_ANSWER,
          urgencyState: 'as_answered',
        },
        // The draft follows the device answer on the device (D-09).
        { type: 'draft.started', tier: 'device', reason: 'auto', promptHash: 'h-draft' },
        { type: 'draft.delta', text: EXAMPLE_DRAFT.slice(0, 40) },
        { type: 'draft.delta', text: EXAMPLE_DRAFT.slice(40) },
        { type: 'draft.done', tier: 'device', text: EXAMPLE_DRAFT, latencyMs: DRAFT_LATENCY_MS },
      ]),
    ).toEqual(views.panel);
  });

  test('R3: the first test sent it to the cloud, which answered while Nano practiced', () => {
    expect(
      fold([
        { kind: 'trust-at-routing', snapshot: trustSnapshot(trust.practicing) },
        ...start(true),
        { type: 'gate', gate: 1, pass: false, reasons: ['trust_low'] },
        { type: 'routed', route: 'cloud', reasons: ['trust_low'] },
        {
          kind: 'ledger',
          entries: [
            { ticketId: EXAMPLE_ID, kind: 'triage', at: TRIAGE_SENT_AT, promptHash: 'example' },
          ],
        },
        { type: 'cloud.send', kind: 'triage', promptHash: 'example' },
        { type: 'cloud.field', key: 'category', value: EXAMPLE_ANSWER.category },
        { type: 'cloud.field', key: 'urgency', value: EXAMPLE_ANSWER.urgency },
        { type: 'cloud.field', key: 'sentiment', value: EXAMPLE_ANSWER.sentiment },
        { type: 'cloud.done', kind: 'triage', latencyMs: CLOUD_LATENCY_MS },
        {
          type: 'answer',
          source: 'in_cloud',
          verified: true,
          route: 'cloud',
          answer: EXAMPLE_ANSWER,
          urgencyState: 'as_answered',
        },
        ...DEVICE_RUN,
      ]),
    ).toEqual(views.cloud);
  });

  test('R7: offline, Nano answered unverified and queued its double-check', () => {
    expect(
      fold([
        { kind: 'trust-at-routing', snapshot: trustSnapshot(trust.practicing) },
        ...start(false),
        { type: 'gate', gate: 1, pass: false, reasons: ['trust_low'] },
        { type: 'routed', route: 'local', reasons: ['offline'] },
        ...DEVICE_RUN,
        {
          type: 'answer',
          source: 'on_device',
          verified: false,
          route: 'local',
          answer: EXAMPLE_ANSWER,
          urgencyState: 'as_answered',
        },
        { type: 'check.queued', kind: 'shadow' },
      ]),
    ).toEqual(views.offline);
  });
});
