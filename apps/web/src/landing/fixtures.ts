// The front door's fixtures (D-36; UI-SPEC §24): sample 4, "Marlow Canvas Duffel arrived torn
// (order NWO-58210)", in the states the page shows it, and the status strip around them:
// - panel: the docked panel's final on-device answer, receipt R1, trusted, and Nano's finished
//   draft, whose top the panel's edge cuts (§24.1 item 5);
// - cloud: the cloud's answer while Nano practices, receipt R3;
// - offline: Nano's answer with Wi-Fi off, receipt R7, its double-check waiting for connection.
// Each view is written out by hand as the view model folds that state's events, so the page pulls
// no reducer into its first paint; fixtures.test.ts folds the same events through the real reducer
// and compares, so every view is one Ratchet really shows. Trust is kept as counts ({ agree, n }),
// and every bound comes from the router's own trust.ts at run time: 13 of 13 reads 84%, and 177 of
// 180 reads 96%, wherever the page prints them. Nothing here is fetched, and no model runs.
// Fixture-safe: types from the router, the app and the view model; values only from trust.ts and
// the bundled samples.
import type { Category, TriageAnswer, TrustSnapshot } from '@ratchet/router';
import { lowerBound } from '../../../../packages/router/src/core/trust.ts';
import type { ShellView } from '../app/shell-state.ts';
import { type Sample, sampleById } from '../workspace/samples.ts';
import type { AnswerView, GateView, TrustNumbers, WorkspaceView } from '../workspace/view-model.ts';

// Agreements with the agent's final answers, out of n reviewed tickets.
export type TrustCount = { agree: number; n: number };

// The example ticket: the sample the "Shows every field filled in" chip opens.
function exampleSample(): Sample {
  const sample = sampleById('every-field');
  if (sample === undefined) throw new Error('the front door’s example ticket is sample 4');
  return sample;
}

const SAMPLE = exampleSample();

// Nano still practicing (the first test sends the ticket to the cloud), and trusted enough.
const PRACTICING: TrustCount = { agree: 13, n: 13 };
const TRUSTED: TrustCount = { agree: 177, n: 180 };
// Nano's drafts, a separate record (D-11): only its copied drafts count, so it is still learning.
const DRAFTS: TrustCount = { agree: 4, n: 4 };

// A count as the trust store's snapshot: the bound is the router's 10th-percentile low end.
export function trustSnapshot({ agree, n }: TrustCount): TrustSnapshot {
  return { bound: lowerBound(agree, n - agree), n, agree, demoted: [] };
}

// The snapshot as the view model keeps it with its likely range (view-model.ts trustNumbers).
function trustView(count: TrustCount): TrustNumbers {
  const { bound, n, agree } = trustSnapshot(count);
  return {
    bound,
    high: lowerBound(agree, n - agree, 0.9),
    point: (agree + 1) / (n + 2),
    n,
    agree,
    demoted: [],
  };
}

// The answer every state shows: all four fields fill (UI-SPEC W3, §24.1).
export const EXAMPLE_ANSWER: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NWO-58210',
  product: 'Marlow Canvas Duffel',
  customer_name: 'Marisol Vega',
  amount: '$64.50',
};

export const EXAMPLE_ID = 'example';
// 10:42 AM wherever the page is opened: TicketView prints the time against itself.
export const EXAMPLE_AT = new Date(2026, 10, 23, 10, 42).getTime();
// The answer's time, and when the cloud triage was written ahead (R3).
export const ANSWER_AT = EXAMPLE_AT + 1_400;
export const TRIAGE_SENT_AT = EXAMPLE_AT + 200;
export const EXAMPLE_IDS = ['example-1', 'example-2', 'example-3'];
export const VOTE: Category = 'damaged_item';
// Nano's call and the cloud's, as the router reports them; the page never prints them.
export const DEVICE_DONE = { latencyMs: 6_200, firstTextMs: 900, categoryMs: 2_600 } as const;
export const CLOUD_LATENCY_MS = 1_700;
// Nano's draft starts right after the answer (D-09) and finishes on this device.
export const DRAFT_STARTED_AT = ANSWER_AT + 100;
export const DRAFT_LATENCY_MS = 8_400;
export const DRAFT_DONE_AT = DRAFT_STARTED_AT + DRAFT_LATENCY_MS;

// Nano's draft of sample 4, written to the draft prompt's house rules (D-10): a greeting, only the
// ticket's facts, a question for what the team needs before anything is promised, no replacement
// promised, and the agent's name left as a placeholder.
export const EXAMPLE_DRAFT = [
  'Hi Marisol,',
  '',
  'I’m sorry your Marlow Canvas Duffel arrived with a torn shoulder strap and a split seam. Could you send a few photos of the damage? Once we’ve seen them, we’ll get back to you about a replacement for order NWO-58210.',
  '',
  'Best regards,',
  '[your name]',
].join('\n');

const PASSED: GateView = { pass: true, reasons: [] };
const PRACTICE: GateView = { pass: false, reasons: ['trust_low'] };

// Who answered, verified or not, on which route.
function answerView(source: AnswerView['source'], verified: boolean): AnswerView {
  return {
    source,
    verified,
    route: source === 'in_cloud' ? 'cloud' : 'local',
    urgencyState: 'as_answered',
    at: ANSWER_AT,
  };
}

// R1: every test passed, and Nano answered on this device.
const panel: WorkspaceView = {
  ticketId: EXAMPLE_ID,
  createdAt: EXAMPLE_AT,
  source: { kind: 'sample', id: SAMPLE.id },
  text: SAMPLE.text,
  localOnly: false,
  online: true,
  flagged: [],
  route: 'local',
  routedTier: 'device',
  routeReasons: [],
  gates: { 1: PASSED, 2: PASSED, 3: PASSED },
  retrieved: { exampleIds: EXAMPLE_IDS, vote: VOTE },
  device: {
    started: true,
    done: true,
    category: EXAMPLE_ANSWER.category,
    ...DEVICE_DONE,
    unavailable: null,
  },
  chips: {
    category: { value: EXAMPLE_ANSWER.category, status: 'final' },
    urgency: { value: EXAMPLE_ANSWER.urgency, status: 'final' },
    sentiment: { value: EXAMPLE_ANSWER.sentiment, status: 'final' },
  },
  chipsFrom: 'device',
  fields: {
    order_id: EXAMPLE_ANSWER.order_id,
    product: EXAMPLE_ANSWER.product,
    customer_name: EXAMPLE_ANSWER.customer_name,
    amount: EXAMPLE_ANSWER.amount,
  },
  answer: answerView('on_device', true),
  shown: EXAMPLE_ANSWER,
  urgencyState: 'as_answered',
  cuePhrase: null,
  cloud: {},
  ledger: [],
  checks: {},
  finalized: null,
  trust: {},
  trustOutcomes: {},
  trustAtRouting: trustView(TRUSTED),
  bank: { inBank: false, excluded: false },
  bugs: [],
  localOnlySince: null,
  copies: [],
  status: 'answered',
  draft: {
    tier: 'device',
    reason: 'auto',
    text: EXAMPLE_DRAFT,
    done: true,
    latencyMs: DRAFT_LATENCY_MS,
    unavailable: null,
    regenerations: 0,
    startedAt: DRAFT_STARTED_AT,
    doneAt: DRAFT_DONE_AT,
    interrupted: false,
    fallbackFrom: null,
  },
  draftEdit: null,
};

// R3: Nano is still practicing, so the first test sent the ticket to the cloud, which answered.
const cloud: WorkspaceView = {
  ...panel,
  route: 'cloud',
  routedTier: 'cloud',
  routeReasons: ['trust_low'],
  gates: { 1: PRACTICE, 2: PASSED, 3: PASSED },
  chipsFrom: 'cloud',
  answer: answerView('in_cloud', true),
  cloud: {
    triage: {
      sent: true,
      done: true,
      latencyMs: CLOUD_LATENCY_MS,
      timeoutMs: null,
      unavailable: null,
    },
  },
  ledger: [{ ticketId: EXAMPLE_ID, kind: 'triage', at: TRIAGE_SENT_AT, promptHash: 'example' }],
  trustAtRouting: trustView(PRACTICING),
  // Entry 1 shows the receipt alone, so its view stops at the answer.
  draft: null,
};

// R7: offline, Nano answered on this device, unverified, and its double-check waits for the
// connection (the router queues one for every unverified offline answer, D-43).
const offline: WorkspaceView = {
  ...panel,
  online: false,
  routeReasons: ['offline'],
  gates: { 1: PRACTICE, 2: PASSED, 3: PASSED },
  answer: answerView('on_device', false),
  checks: {
    shadow: { state: 'queued', reason: null, result: null, answer: null, urgency: null },
  },
  trustAtRouting: trustView(PRACTICING),
  // Entry 3 shows the strip and the receipt, so its view stops at the queued double-check.
  draft: null,
};

// The docked panel's strip: Nano ready, online, nothing waiting.
const panelShell: ShellView = {
  online: true,
  pending: { queued: 0, retryWaiting: 0 },
  backOnline: null,
  onDevice: { availability: 'available', paused: false },
  cloud: { appCheckBlocked: false, busy: false, paused: false },
  storage: 'ok',
  updateReady: false,
  appCheckStuck: false,
};

// Wi-Fi off: Nano still ready, and two checks wait for connection (this ticket's and another's).
const offlineShell: ShellView = {
  ...panelShell,
  online: false,
  pending: { queued: 2, retryWaiting: 0 },
};

export const LANDING_FIXTURES = {
  sample: SAMPLE,
  trust: { practicing: PRACTICING, trusted: TRUSTED, drafts: DRAFTS },
  views: { panel, cloud, offline },
  shells: { panel: panelShell, offline: offlineShell },
} as const;
