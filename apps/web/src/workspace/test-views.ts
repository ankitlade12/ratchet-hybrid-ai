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
export function deadlineFallback(failure: 'timeout' | 'error'): WorkspaceView {
  const ended: Step =
    failure === 'timeout'
      ? { type: 'cloud.timeout', kind: 'triage', deadlineMs: 8000 }
      : {
          type: 'cloud.unavailable',
          kind: 'triage',
          error: {
            tier: 'cloud',
            name: 'FirebaseError',
            code: 'fetch-error',
            status: 500,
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
