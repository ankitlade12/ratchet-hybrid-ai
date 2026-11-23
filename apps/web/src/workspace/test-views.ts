// Test helper, imported only by tests: builds Workspace views the way the runtime does, by folding
// the router's events and the runtime's inputs through the reducer, so the receipt, explainer and
// practice meter tests read the same views the card renders. Each builder is one answer-label state
// of UI-SPEC W7 or a practice meter state of W10.
import type {
  Category,
  ReasonCode,
  Route,
  SendKind,
  SendLogEntry,
  Source,
  TicketEvent,
  TicketEventBody,
  TriageAnswer,
  TrustSnapshot,
  UrgencyState,
} from '@ratchet/router';
import { lowerBound } from '../../../../packages/router/src/core/trust.ts';
import { initView, reduce, type ViewInput, type WorkspaceView } from './view-model.ts';

export type Step = TicketEventBody | Exclude<ViewInput, TicketEvent>;

export const TICKET_ID = 't-1';
export const TEXT =
  'Kettle arrived cracked\nHi, my new kettle arrived cracked down the side. Order NW-20417. Can you send another?';
export const START = 1_000;

export const NANO: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
};

// A trust snapshot with `agree` agreements and `misses` disagreements, its bound from trust.ts.
export function snapshot(agree: number, misses: number, demoted: Category[] = []): TrustSnapshot {
  return { bound: lowerBound(agree, misses), n: agree + misses, agree, demoted };
}

// 177 of 180: "trusted 96% (n=180)". 13 of 13: "practicing: 84% of 90% (n=13)".
export const TRUSTED = snapshot(177, 3);
export const PRACTICING = snapshot(13, 0);
export const FRESH = snapshot(0, 0);

// A ticket's view from these steps, in order, each 100 ms after the last.
export function viewOf(
  steps: readonly Step[],
  ticket: { localOnly?: boolean; text?: string } = {},
): WorkspaceView {
  let seq = 0;
  let at = START;
  let view = initView({
    id: TICKET_ID,
    text: ticket.text ?? TEXT,
    source: { kind: 'paste' },
    localOnly: ticket.localOnly ?? false,
    createdAt: at,
  });
  for (const step of steps) {
    at += 100;
    view = reduce(
      view,
      'type' in step
        ? ({ ...step, v: 1, ticketId: TICKET_ID, seq: seq++, at } as TicketEvent)
        : step,
    );
  }
  return view;
}

export function trustAt(trust: TrustSnapshot): Step {
  return { kind: 'trust-at-routing', snapshot: trust };
}

export function received(options: { online?: boolean; localOnly?: boolean } = {}): Step {
  return {
    type: 'received',
    localOnly: options.localOnly ?? false,
    online: options.online ?? true,
    chars: TEXT.length,
  };
}

export function retrieved(
  ids: string[] = ['e-1', 'e-2', 'e-3'],
  vote: Category | null = 'damaged_item',
): Step {
  return { type: 'retrieved', exampleIds: ids, vote };
}

export function gate(number: 1 | 2 | 3, reasons: ReasonCode[] = []): Step {
  return { type: 'gate', gate: number, pass: reasons.length === 0, reasons };
}

export function routed(route: Route, reasons: ReasonCode[] = []): Step {
  return { type: 'routed', route, reasons };
}

// Nano's call from start to done, with gate 2 on its category (passing unless reasons are given).
export function deviceRun(answer: TriageAnswer = NANO, gate2: ReasonCode[] = []): Step[] {
  return [
    { type: 'device.started', promptHash: 'h-device', examples: 3 },
    { type: 'device.field', key: 'category', value: answer.category },
    gate(2, gate2),
    { type: 'device.field', key: 'urgency', value: answer.urgency },
    { type: 'device.field', key: 'sentiment', value: answer.sentiment },
    { type: 'device.done', latencyMs: 6000, firstTextMs: 900, categoryMs: 2100 },
  ];
}

export function answered(
  source: Source | 'vote' | 'none',
  verified: boolean,
  route: Route,
  answer: TriageAnswer | null = NANO,
  urgencyState: UrgencyState = 'as_answered',
): Step {
  return { type: 'answer', source, verified, route, answer, urgencyState };
}

// The write-ahead ledger entries, as the runtime dispatches them: the whole ledger each time.
export function sent(kind: SendKind, at: number): SendLogEntry {
  return { ticketId: TICKET_ID, kind, at, promptHash: `h-${kind}` };
}

export function ledger(...entries: SendLogEntry[]): Step {
  return { kind: 'ledger', entries };
}

// A cloud call of one kind that was written ahead, sent and answered.
export function cloudCall(kind: SendKind, answer: TriageAnswer = NANO): Step[] {
  const fields: Step[] =
    kind === 'triage'
      ? [
          { type: 'cloud.field', key: 'category', value: answer.category },
          { type: 'cloud.field', key: 'urgency', value: answer.urgency },
          { type: 'cloud.field', key: 'sentiment', value: answer.sentiment },
        ]
      : [];
  return [
    { type: 'cloud.send', kind, promptHash: `h-${kind}` },
    ...fields,
    { type: 'cloud.done', kind, latencyMs: 1700 },
  ];
}

// R1: every test passed and Nano answered on this device.
export function deviceVerified(trust: TrustSnapshot = TRUSTED, extra: Step[] = []): WorkspaceView {
  return viewOf([
    trustAt(trust),
    received(),
    retrieved(),
    gate(1),
    routed('local'),
    ...deviceRun(),
    gate(3),
    answered('on_device', true, 'local'),
    ...extra,
  ]);
}

// R3: the first test sent the ticket to the cloud while Nano practiced; the cloud answered.
export function cloudAnswered(
  options: {
    trust?: TrustSnapshot;
    gate1?: ReasonCode[];
    gate2?: ReasonCode[];
    nano?: TriageAnswer;
    extra?: Step[];
  } = {},
): WorkspaceView {
  const gate1 = options.gate1 ?? ['trust_low'];
  return viewOf([
    trustAt(options.trust ?? PRACTICING),
    received(),
    retrieved(),
    gate(1, gate1),
    routed('cloud', gate1),
    ledger(sent('triage', START + 600)),
    ...cloudCall('triage'),
    answered('in_cloud', true, 'cloud'),
    ...deviceRun(options.nano ?? NANO, options.gate2 ?? []),
    gate(3),
    ...(options.extra ?? []),
  ]);
}

// R4 and R5: a cloud route whose triage was sent and then timed out or failed, so Nano's answer is
// shown, unverified.
export function deadlineFallback(
  failure: 'timeout' | 'error',
  options: { deadlineMs?: number; status?: number; extra?: Step[] } = {},
): WorkspaceView {
  const ended: Step =
    failure === 'timeout'
      ? { type: 'cloud.timeout', kind: 'triage', deadlineMs: options.deadlineMs ?? 8000 }
      : {
          type: 'cloud.unavailable',
          kind: 'triage',
          error: {
            tier: 'cloud',
            name: 'FirebaseError',
            code: 'fetch-error',
            status: options.status ?? 500,
            message: '',
          },
        };
  return viewOf([
    trustAt(PRACTICING),
    received(),
    retrieved(),
    gate(1, ['trust_low']),
    routed('cloud', ['trust_low']),
    ledger(sent('triage', START + 600)),
    { type: 'cloud.send', kind: 'triage', promptHash: 'h-triage' },
    ...deviceRun(),
    gate(3),
    ended,
    answered('on_device', false, 'cloud'),
    ...(options.extra ?? []),
  ]);
}

// Offline (D-05's route override): Nano answers on this device, verified only if every test passed.
export function offlineAnswer(trust: TrustSnapshot, extra: Step[] = []): WorkspaceView {
  const failed = trust.bound < 0.9;
  return viewOf([
    trustAt(trust),
    received({ online: false }),
    retrieved(),
    gate(1, failed ? ['trust_low'] : []),
    routed('local', ['offline']),
    ...deviceRun(),
    gate(3),
    answered('on_device', !failed, 'local'),
    ...extra,
  ]);
}

// R2: a double-check was picked and sent; R2a and R2b once it came back the same or different.
export function doubleChecked(result?: 'same' | 'changed', online = true): WorkspaceView {
  const extra: Step[] = [{ type: 'check.queued', kind: 'shadow' }];
  if (online) {
    extra.push(ledger(sent('shadow', START + 1_500)), {
      type: 'cloud.send',
      kind: 'shadow',
      promptHash: 'h-shadow',
    });
  }
  if (result !== undefined) {
    extra.push(
      { type: 'cloud.done', kind: 'shadow', latencyMs: 1700 },
      {
        type: 'check.done',
        kind: 'shadow',
        result,
        answer: result === 'same' ? NANO : { ...NANO, category: 'wrong_item' },
        urgency: null,
      },
    );
  }
  return deviceVerified(TRUSTED, extra);
}

// R6: the cloud was known down before anything was sent, so Nano's answer shows, unverified.
export function cloudPaused(): WorkspaceView {
  return viewOf([
    trustAt(PRACTICING),
    received(),
    retrieved(),
    gate(1, ['trust_low']),
    routed('cloud', ['trust_low']),
    { type: 'cloud.unavailable', kind: 'triage', error: null },
    ...deviceRun(),
    gate(3),
    answered('on_device', false, 'cloud'),
  ]);
}

// R8: offline with no usable Nano: the ticket waits, queued for the cloud.
export function offlineWaiting(): WorkspaceView {
  return viewOf([
    trustAt(PRACTICING),
    received({ online: false }),
    retrieved(),
    gate(1, ['nano_missing', 'trust_low']),
    routed('local', ['offline']),
    { type: 'device.unavailable', reason: 'nano_missing', detail: 'missing', error: null },
    answered('none', false, 'deferred', null),
    { type: 'check.queued', kind: 'cloud_triage' },
  ]);
}

// R9 and R10: a Local only ticket Nano answered, verified only if every test passed.
export function localOnlyAnswer(trust: TrustSnapshot): WorkspaceView {
  const failed = trust.bound < 0.9;
  return viewOf(
    [
      trustAt(trust),
      received({ localOnly: true }),
      retrieved(),
      gate(1, failed ? ['trust_low'] : []),
      routed('local', ['local_only']),
      ...deviceRun(),
      gate(3),
      answered('on_device', !failed, 'local'),
    ],
    { localOnly: true },
  );
}

// R11: a Local only ticket with no usable Nano: nothing ran.
export function localOnlyNoNano(): WorkspaceView {
  return viewOf(
    [
      trustAt(PRACTICING),
      received({ localOnly: true }),
      retrieved(),
      gate(1, ['nano_missing', 'trust_low']),
      routed('local', ['local_only']),
      { type: 'device.unavailable', reason: 'nano_missing', detail: 'missing', error: null },
      answered('none', false, 'local', null),
    ],
    { localOnly: true },
  );
}

// R14: a browser without Nano: the cloud answers every ticket.
export function cloudOnly(): WorkspaceView {
  const reasons: ReasonCode[] = ['nano_missing', 'bank_too_small', 'trust_low'];
  return viewOf([
    trustAt(snapshot(0, 0)),
    received(),
    retrieved([], null),
    gate(1, reasons),
    routed('cloud', reasons),
    { type: 'device.unavailable', reason: 'nano_missing', detail: 'missing', error: null },
    ledger(sent('triage', START + 600)),
    ...cloudCall('triage'),
    answered('in_cloud', true, 'cloud'),
  ]);
}

// A cloud route whose cloud call failed with no answer from Nano to stand in: the ticket waits.
export function cloudFailed(status: number | undefined, queued = true): WorkspaceView {
  return viewOf([
    trustAt(PRACTICING),
    received(),
    retrieved(),
    gate(1, ['trust_low']),
    routed('cloud', ['trust_low']),
    ledger(sent('triage', START + 600)),
    { type: 'cloud.send', kind: 'triage', promptHash: 'h-triage' },
    {
      type: 'cloud.unavailable',
      kind: 'triage',
      error: {
        tier: 'cloud',
        name: 'FirebaseError',
        code: status === undefined ? 'error' : 'fetch-error',
        ...(status === undefined ? {} : { status }),
        message: '',
      },
    },
    { type: 'device.started', promptHash: 'h-device', examples: 3 },
    { type: 'device.done', latencyMs: 6000, firstTextMs: 900, categoryMs: null },
    gate(3, ['invalid_output']),
    routed('deferred', ['cloud_unavailable']),
    ...(queued ? [{ type: 'check.queued', kind: 'cloud_triage' } as Step] : []),
    answered('none', false, 'deferred', null),
  ]);
}

// Every answer-label state, with the connectivity it is read under: the receipt, explainer and
// meter tests, and the scan for internal identifiers, all read this one catalogue.
export type AnswerState = { view: WorkspaceView; online: boolean };

export function answerStates() {
  const cue: Step[] = [
    { type: 'check.queued', kind: 'cue' },
    ledger(sent('cue', START + 1_500)),
    { type: 'cloud.send', kind: 'cue', promptHash: 'h-cue' },
  ];
  const states = {
    R1: { view: deviceVerified(), online: true },
    R2: { view: doubleChecked(), online: true },
    R2a: { view: doubleChecked('same'), online: true },
    R2b: { view: doubleChecked('changed'), online: true },
    R3: { view: cloudAnswered(), online: true },
    R4: { view: deadlineFallback('timeout'), online: true },
    R5: { view: deadlineFallback('error'), online: true },
    R6: { view: cloudPaused(), online: true },
    R7: { view: offlineAnswer(PRACTICING, [{ type: 'check.queued', kind: 'cue' }]), online: false },
    R7a: { view: offlineAnswer(TRUSTED), online: false },
    R8: { view: offlineWaiting(), online: false },
    R9: { view: localOnlyAnswer(TRUSTED), online: true },
    R10: { view: localOnlyAnswer(PRACTICING), online: true },
    R11: { view: localOnlyNoNano(), online: true },
    R12: { view: deviceVerified(TRUSTED, cue), online: true },
    R13: { view: cloudAnswered({ gate1: ['kill_switch', 'trust_low'] }), online: true },
    R14: { view: cloudOnly(), online: true },
    R15: {
      view: cloudAnswered({ extra: [{ kind: 'local-only-on', at: START + 3_000 }] }),
      online: true,
    },
  } satisfies Record<string, AnswerState>;
  return states;
}
