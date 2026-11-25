// The Workspace view model (D-13, D-20, D-21): a pure reducer over a ticket's version-1 TicketEvent
// stream plus a few explicit UI inputs. It reads no clock and imports no Preact: every time comes
// from an event or an input, so the same log always gives the same view. Router values come only
// from the dependency-free modules, by relative path, so the landing can render these views from
// fixtures without loading the router (UI-SPEC §2 fixture mode).
import type {
  Category,
  DraftReason,
  FieldGroup,
  FieldKey,
  FinalizeReason,
  JobKind,
  ReasonCode,
  Route,
  SendKind,
  SendLogEntry,
  Source,
  StreamedKey,
  TicketEvent,
  Tier,
  TriageAnswer,
  TrustSnapshot,
  Urgency,
  UrgencyState,
} from '@ratchet/router';
import { CUE_LEXICON } from '../../../../packages/router/src/core/cue.ts';
import { lowerBound } from '../../../../packages/router/src/core/trust.ts';
import { cleanTicket } from '../../../../packages/router/src/prompts/clean.ts';
import { CATEGORY_KEYS } from '../../../../packages/router/src/prompts/taxonomy.ts';
import type { TicketSource } from '../app/runtime.ts';

export type ChipKey = StreamedKey;
export type ChipState = {
  value: string | null;
  status: 'skeleton' | 'provisional' | 'final' | 'retracted' | 'edited';
};
export type GateView = { pass: boolean; reasons: ReasonCode[] };
// A trust snapshot with its likely range: the low end (bound, the 10th percentile), the high end
// (the 90th) and the point estimate (a + 1) / (n + 2).
export type TrustNumbers = {
  bound: number;
  high: number;
  point: number;
  n: number;
  agree: number;
  demoted: Category[];
};
export type DeviceView = {
  started: boolean;
  done: boolean;
  // The category Nano's stream reported, shown or not (a cloud route keeps it as practice).
  category: Category | null;
  latencyMs: number | null;
  firstTextMs: number | null;
  categoryMs: number | null;
  unavailable: {
    reason: 'nano_missing' | 'nano_unavailable';
    detail: 'missing' | 'error' | 'watchdog' | 'zombie';
  } | null;
};
// An error reduced to what the UI may show or log: never its message (Phase 1 decisions 117, 126).
export type ErrorView = { name: string; code?: string; status?: number };
export type CloudView = {
  sent: boolean;
  done: boolean;
  latencyMs: number | null;
  timeoutMs: number | null;
  unavailable: ErrorView | null;
};
export type CheckView = {
  state: 'queued' | 'skipped' | 'done' | 'failed';
  reason: ReasonCode | null;
  result: 'same' | 'changed' | null;
  answer: TriageAnswer | null;
  urgency: Urgency | null;
};
export type AnswerView = {
  source: Source | 'vote' | 'none';
  verified: boolean;
  route: Route;
  urgencyState: UrgencyState;
  // The answer event's time: a Copy counts only MIN_DWELL_MS after it (D-19).
  at: number;
};
export type FinalizedView = {
  reason: FinalizeReason;
  label: TriageAnswer;
  at: number;
  revisions: number;
};
export type ViewStatus = 'streaming' | 'answered' | 'no-answer' | 'interrupted';
// The draft reply (D-09, UI-SPEC W11), from the draft.* events of the current revision.
export type DraftView = {
  // Who is drafting, or drafted, and why; null until a draft starts.
  tier: Tier | null;
  reason: DraftReason | null;
  // The text so far: the deltas while it streams, then draft.done's whole text.
  text: string;
  done: boolean;
  latencyMs: number | null;
  // Why the last draft couldn't run, or null.
  unavailable: ReasonCode | null;
  // The Regenerates asked for on this revision.
  regenerations: number;
  startedAt: number | null;
  doneAt: number | null;
  // A reopened ticket whose draft never finished, or never started: Ratchet closed first.
  interrupted: boolean;
  // For a fallback draft (W11's explainer): when the device draft it replaced started, or null
  // when Nano never started one.
  fallbackFrom: number | null;
};

export type WorkspaceView = {
  ticketId: string;
  createdAt: number;
  source: TicketSource;
  text: string;
  localOnly: boolean;
  online: boolean;
  // The injection pattern IDs a `flagged` event named.
  flagged: string[];
  route: Route | null;
  // The tier the latest `routed` event points to: device on a local route, cloud on a cloud route,
  // none while the ticket is deferred.
  routedTier: Tier | null;
  routeReasons: ReasonCode[];
  gates: { 1: GateView | null; 2: GateView | null; 3: GateView | null };
  retrieved: { exampleIds: string[]; vote: Category | null } | null;
  device: DeviceView;
  chips: Record<ChipKey, ChipState>;
  // The tier whose stream drove the provisional chips.
  chipsFrom: Tier | null;
  fields: Record<FieldKey, string> | null;
  answer: AnswerView | null;
  shown: TriageAnswer | null;
  urgencyState: UrgencyState;
  // The first urgency cue in the cleaned ticket, at most 40 characters (UI-SPEC W9).
  cuePhrase: string | null;
  cloud: Partial<Record<SendKind, CloudView>>;
  // The write-ahead send ledger (TicketStore.sends): the only source for where the text went.
  ledger: SendLogEntry[];
  checks: Partial<Record<JobKind, CheckView>>;
  finalized: FinalizedView | null;
  trust: Partial<Record<FieldGroup, TrustNumbers>>;
  // This ticket's own trust outcome per field group, from its trust.updated events: whether Nano's
  // answer matched the final one (the practice meter's per-ticket line, UI-SPEC W10).
  trustOutcomes: Partial<Record<FieldGroup, boolean>>;
  // The trust snapshot read just before routing, kept so the receipt shows the trust its route was
  // decided on.
  trustAtRouting: TrustNumbers | null;
  bank: { inBank: boolean; excluded: boolean };
  // Internal errors on this ticket, by where and name only (UI-SPEC E10).
  bugs: { where: string; name: string }[];
  // When Local only was turned on mid-ticket, or null.
  localOnlySince: number | null;
  copies: { at: number; counted: boolean }[];
  status: ViewStatus;
  draft: DraftView | null;
  // The agent's edit of the finished draft and when it was made (plan 03-13, D-02), restored from
  // the ticket's row; a new draft replaces it.
  draftEdit: { text: string; at: number } | null;
};

export type InitTicket = {
  id: string;
  text: string;
  source: TicketSource;
  localOnly: boolean;
  createdAt: number;
};

export type ViewInput =
  | TicketEvent
  | { kind: 'init'; ticket: InitTicket }
  | { kind: 'ledger'; entries: SendLogEntry[] }
  | { kind: 'trust-at-routing'; snapshot: TrustSnapshot }
  | { kind: 'restored'; live: boolean }
  | { kind: 'local-only-on'; at: number }
  | { kind: 'copy'; at: number; counted: boolean }
  // The agent's edit of the draft, as the ticket's row keeps it (plan 03-13), or null when cleared.
  | { kind: 'draft-edit'; text: string | null; at: number }
  // A runtime call on this ticket (triage, finalize or a draft) rejected, for example on a failed
  // IndexedDB read; no further events will come from it.
  | { kind: 'failed'; where: string; name: string };

const SKELETON: ChipState = { value: null, status: 'skeleton' };

function skeletonChips(): Record<ChipKey, ChipState> {
  return { category: SKELETON, urgency: SKELETON, sentiment: SKELETON };
}

function idleDevice(): DeviceView {
  return {
    started: false,
    done: false,
    category: null,
    latencyMs: null,
    firstTextMs: null,
    categoryMs: null,
    unavailable: null,
  };
}

const CUE_MAX = 40;

// UI-SPEC W9's {cue}: the first urgency cue in the cleaned ticket, as written, at most 40
// characters with an ellipsis. Captured with the ticket, so it outlives the text.
function cueOf(text: string): string | null {
  const match = CUE_LEXICON.exec(cleanTicket(text))?.[0];
  if (match === undefined) return null;
  return match.length > CUE_MAX ? `${match.slice(0, CUE_MAX - 1)}…` : match;
}

export function initView(ticket: InitTicket): WorkspaceView {
  return {
    ticketId: ticket.id,
    createdAt: ticket.createdAt,
    source: { ...ticket.source },
    text: ticket.text,
    localOnly: ticket.localOnly,
    online: true,
    flagged: [],
    route: null,
    routedTier: null,
    routeReasons: [],
    gates: { 1: null, 2: null, 3: null },
    retrieved: null,
    device: idleDevice(),
    chips: skeletonChips(),
    chipsFrom: null,
    fields: null,
    answer: null,
    shown: null,
    urgencyState: 'as_answered',
    cuePhrase: cueOf(ticket.text),
    cloud: {},
    ledger: [],
    checks: {},
    finalized: null,
    trust: {},
    trustOutcomes: {},
    trustAtRouting: null,
    bank: { inBank: false, excluded: false },
    bugs: [],
    localOnlySince: null,
    copies: [],
    status: 'streaming',
    draft: null,
    draftEdit: null,
  };
}

function noDraft(): DraftView {
  return {
    tier: null,
    reason: null,
    text: '',
    done: false,
    latencyMs: null,
    unavailable: null,
    regenerations: 0,
    startedAt: null,
    doneAt: null,
    interrupted: false,
    fallbackFrom: null,
  };
}

// The likely range for a agreements in n (core/trust.ts): low end, high end and point estimate.
export function trustNumbers(
  snapshot: Pick<TrustSnapshot, 'bound' | 'n' | 'agree' | 'demoted'>,
): TrustNumbers {
  const { bound, n, agree } = snapshot;
  return {
    bound,
    high: lowerBound(agree, n - agree, 0.9),
    point: (agree + 1) / (n + 2),
    n,
    agree,
    demoted: [...snapshot.demoted],
  };
}

// A trust.updated event carries the bound and n, not the agreement count. For a fixed n the bound
// rises strictly with a, and the event's bound came from this same lowerBound, so the count is the
// one a whose bound it is.
export function agreementsFor(bound: number, n: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (lowerBound(mid, n - mid) < bound) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function isCategory(value: string): value is Category {
  return (CATEGORY_KEYS as readonly string[]).includes(value);
}

function tierOf(route: Route): Tier | null {
  return route === 'local' ? 'device' : route === 'cloud' ? 'cloud' : null;
}

function errorView(error: { name: string; code?: string; status?: number } | null): ErrorView {
  if (error === null) return { name: 'unknown' };
  return {
    name: error.name,
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(error.status === undefined ? {} : { status: error.status }),
  };
}

function cloudOf(view: WorkspaceView, kind: SendKind): CloudView {
  return (
    view.cloud[kind] ?? {
      sent: false,
      done: false,
      latencyMs: null,
      timeoutMs: null,
      unavailable: null,
    }
  );
}

function withCloud(view: WorkspaceView, kind: SendKind, change: Partial<CloudView>): WorkspaceView {
  return { ...view, cloud: { ...view.cloud, [kind]: { ...cloudOf(view, kind), ...change } } };
}

// A cloud call that was sent and has no outcome yet.
const SENT: CloudView = {
  sent: true,
  done: false,
  latencyMs: null,
  timeoutMs: null,
  unavailable: null,
};

// The answer's chips and fields once it is final.
function finalChips(answer: TriageAnswer): Record<ChipKey, ChipState> {
  return {
    category: { value: answer.category, status: 'final' },
    urgency: { value: answer.urgency, status: 'final' },
    sentiment: { value: answer.sentiment, status: 'final' },
  };
}

// Strikes through the provisional chips one tier's stream drove (UI-SPEC W6 steps 4, 6 and 7);
// the UI removes them after --dur-base. Final chips and the other tier's chips stay.
function retract(view: WorkspaceView, tier: Tier | null): WorkspaceView {
  if (tier === null || view.chipsFrom !== tier) return view;
  const struck = (chip: ChipState): ChipState =>
    chip.status === 'provisional' ? { value: chip.value, status: 'retracted' } : chip;
  return {
    ...view,
    chips: {
      category: struck(view.chips.category),
      urgency: struck(view.chips.urgency),
      sentiment: struck(view.chips.sentiment),
    },
    chipsFrom: null,
  };
}

// A finalized label's chips: edited where the label differs from the shown answer.
function labelChips(label: TriageAnswer, shown: TriageAnswer | null): Record<ChipKey, ChipState> {
  const chip = (key: ChipKey): ChipState => ({
    value: label[key],
    status: shown !== null && shown[key] === label[key] ? 'final' : 'edited',
  });
  return { category: chip('category'), urgency: chip('urgency'), sentiment: chip('sentiment') };
}

function withCheck(view: WorkspaceView, kind: JobKind, check: Partial<CheckView>): WorkspaceView {
  const next: CheckView = {
    state: 'queued',
    reason: null,
    result: null,
    answer: null,
    urgency: null,
    ...check,
  };
  return { ...view, checks: { ...view.checks, [kind]: next } };
}

function fieldsOf(answer: TriageAnswer): Record<FieldKey, string> {
  return {
    order_id: answer.order_id,
    product: answer.product,
    customer_name: answer.customer_name,
    amount: answer.amount,
  };
}

function reduceEvent(view: WorkspaceView, event: TicketEvent): WorkspaceView {
  if (event.ticketId !== view.ticketId) return view;
  switch (event.type) {
    case 'received':
      // A new triage revision: everything the earlier revision decided starts over. The ledger,
      // trust, bank, finalization and internal errors belong to the ticket and stay.
      return {
        ...view,
        localOnly: view.localOnly || event.localOnly,
        online: event.online,
        flagged: [],
        route: null,
        routedTier: null,
        routeReasons: [],
        gates: { 1: null, 2: null, 3: null },
        retrieved: null,
        device: idleDevice(),
        chips: skeletonChips(),
        chipsFrom: null,
        fields: null,
        answer: null,
        shown: null,
        urgencyState: 'as_answered',
        cloud: {},
        checks: {},
        status: 'streaming',
        // The new revision drafts again once it is answered.
        draft: null,
        draftEdit: null,
      };
    case 'routed': {
      const tier = tierOf(event.route);
      // An escalation (cloud after local) or a deferral strikes through the device's chips.
      const routed = tier === view.routedTier ? view : retract(view, view.routedTier);
      return { ...routed, route: event.route, routedTier: tier, routeReasons: [...event.reasons] };
    }
    case 'flagged':
      return { ...view, flagged: [...event.patterns] };
    case 'retrieved':
      return { ...view, retrieved: { exampleIds: [...event.exampleIds], vote: event.vote } };
    case 'gate': {
      const gated: WorkspaceView = {
        ...view,
        gates: { ...view.gates, [event.gate]: { pass: event.pass, reasons: [...event.reasons] } },
      };
      // A failed final check on Nano's answer retracts the chips Nano drove (W6 step 7).
      return event.gate === 3 && !event.pass ? retract(gated, 'device') : gated;
    }
    case 'device.started':
      // A device run that starts again on the same revision (plan 03-10's retried trust sample)
      // replaces the failure before it: what it does next is the device's story now.
      return { ...view, device: { ...view.device, started: true, unavailable: null } };
    case 'device.done':
      return {
        ...view,
        device: {
          ...view.device,
          done: true,
          latencyMs: event.latencyMs,
          firstTextMs: event.firstTextMs,
          categoryMs: event.categoryMs,
        },
      };
    case 'device.unavailable':
      return {
        ...view,
        device: { ...view.device, unavailable: { reason: event.reason, detail: event.detail } },
      };
    case 'device.field':
    case 'cloud.field': {
      // Only the tier routed to answer drives a chip: Nano's practice stream on a cloud route never
      // shows (D-20, UI-SPEC W6 step 2).
      const tier: Tier = event.type === 'device.field' ? 'device' : 'cloud';
      const practiced =
        tier === 'device' && event.key === 'category' && isCategory(event.value)
          ? { ...view, device: { ...view.device, category: event.value } }
          : view;
      if (practiced.answer !== null || practiced.routedTier !== tier) return practiced;
      return {
        ...practiced,
        chips: { ...practiced.chips, [event.key]: { value: event.value, status: 'provisional' } },
        chipsFrom: tier,
      };
    }
    case 'answer': {
      const answer: AnswerView = {
        source: event.source,
        verified: event.verified,
        route: event.route,
        urgencyState: event.urgencyState,
        at: event.at,
      };
      const base = { ...view, answer, urgencyState: event.urgencyState, route: event.route };
      if (event.answer === null) {
        return { ...retract(base, base.chipsFrom), shown: null, status: 'no-answer' };
      }
      return {
        ...base,
        shown: { ...event.answer },
        chips: finalChips(event.answer),
        fields: fieldsOf(event.answer),
        status: 'answered',
      };
    }
    case 'cloud.send':
      // A draft's call starts over at each send (the router sends a stalled one once more, and a
      // Retry or a Regenerate sends again): the call before it is not this one's outcome. Triage is
      // sent again too, but its receipts read the timeout of the call that came first.
      return withCloud(view, event.kind, event.kind === 'draft' ? SENT : { sent: true });
    case 'cloud.done':
      return withCloud(view, event.kind, { done: true, latencyMs: event.latencyMs });
    case 'cloud.timeout':
      return withCloud(view, event.kind, { timeoutMs: event.deadlineMs });
    case 'cloud.unavailable':
      return withCloud(view, event.kind, { unavailable: errorView(event.error) });
    case 'finalized':
      return {
        ...view,
        chips: labelChips(event.label, view.shown),
        fields: fieldsOf(event.label),
        finalized: {
          reason: event.reason,
          label: { ...event.label },
          at: event.at,
          revisions: (view.finalized?.revisions ?? 0) + 1,
        },
      };
    case 'urgency.state':
      return { ...view, urgencyState: event.state };
    case 'check.queued':
      return withCheck(view, event.kind, { state: 'queued' });
    case 'check.skipped':
      return withCheck(view, event.kind, { state: 'skipped', reason: event.reason });
    case 'check.done':
      return withCheck(view, event.kind, {
        state: 'done',
        result: event.result,
        answer: event.answer === null ? null : { ...event.answer },
        urgency: event.urgency,
      });
    case 'check.failed':
      return withCheck(view, event.kind, { state: 'failed', reason: event.reason });
    case 'error.bug':
      return { ...view, bugs: [...view.bugs, { where: event.where, name: event.error.name }] };
    case 'trust.updated':
      return {
        ...view,
        trustOutcomes: { ...view.trustOutcomes, [event.group]: event.agree },
        trust: {
          ...view.trust,
          [event.group]: trustNumbers({
            bound: event.bound,
            n: event.n,
            agree: agreementsFor(event.bound, event.n),
            demoted: event.demoted,
          }),
        },
      };
    case 'bank.changed':
      // This ticket's own entry; an exclude of another example names that example instead. The
      // store keeps exclusion sticky, so each event's flag is the entry's current one.
      if (event.exampleTicketId !== view.ticketId) return view;
      return {
        ...view,
        bank: { inBank: view.bank.inBank || event.op === 'upsert', excluded: event.excluded },
      };
    case 'draft.regenerate': {
      const draft = view.draft ?? noDraft();
      return { ...view, draft: { ...draft, regenerations: draft.regenerations + 1 } };
    }
    case 'draft.started': {
      // A new draft: the text starts over, what failed before it no longer applies, and the
      // agent's edits of the draft it replaces go with it. A fallback keeps when the device draft
      // it replaces started, for its explainer.
      const before = view.draft;
      const fallbackFrom =
        event.reason === 'fallback' && before?.tier === 'device' && !before.done
          ? before.startedAt
          : null;
      return {
        ...view,
        draftEdit: null,
        draft: {
          ...noDraft(),
          tier: event.tier,
          reason: event.reason,
          regenerations: view.draft?.regenerations ?? 0,
          startedAt: event.at,
          fallbackFrom,
        },
      };
    }
    case 'draft.delta':
      if (view.draft === null || view.draft.done) return view;
      return { ...view, draft: { ...view.draft, text: view.draft.text + event.text } };
    case 'draft.done':
      return {
        ...view,
        draft: {
          ...(view.draft ?? noDraft()),
          tier: event.tier,
          text: event.text,
          done: true,
          latencyMs: event.latencyMs,
          unavailable: null,
          doneAt: event.at,
          interrupted: false,
        },
      };
    case 'draft.unavailable':
      // A request refused before it started (a Regenerate offline) leaves a finished draft as it is.
      if (view.draft?.done === true) return view;
      return {
        ...view,
        draft: { ...(view.draft ?? noDraft()), text: '', done: false, unavailable: event.reason },
      };
    default:
      return unhandled(event);
  }
}

// Compile-time exhaustiveness: a new event variant or input fails tsc here until it has a meaning.
// At run time (version skew: a newer page wrote it) the error names only the input's type or kind,
// never its contents, which can carry ticket or draft text (code review B IN-14).
function unhandled(input: never): never {
  const { type, kind } = input as { type?: unknown; kind?: unknown };
  throw new TypeError(`view model: unhandled input ${String(type ?? kind)}`);
}

export function reduce(view: WorkspaceView, input: ViewInput): WorkspaceView {
  if ('type' in input) return reduceEvent(view, input);
  switch (input.kind) {
    case 'init':
      return initView(input.ticket);
    case 'trust-at-routing':
      return { ...view, trustAtRouting: trustNumbers(input.snapshot) };
    case 'ledger':
      return { ...view, ledger: input.entries.map((entry) => ({ ...entry })) };
    case 'failed': {
      // A draft call that rejected stops its draft, which the card offers to restart; the answer
      // it follows stays as it is.
      if (input.where === 'draft') {
        const draft =
          view.draft?.done === true
            ? view.draft
            : { ...(view.draft ?? noDraft()), interrupted: true };
        return { ...view, bugs: [...view.bugs, { where: input.where, name: input.name }], draft };
      }
      return {
        ...view,
        bugs: [...view.bugs, { where: input.where, name: input.name }],
        status: view.status === 'streaming' ? 'no-answer' : view.status,
      };
    }
    case 'restored': {
      if (input.live) return view;
      // A ticket reopened with no answer and no live work stopped mid-triage.
      if (view.answer === null) return { ...view, status: 'interrupted' };
      // An answered one whose draft never finished, or never started, stopped when Ratchet closed.
      const draft = view.draft;
      if (view.answer.source === 'none' || draft?.done === true || draft?.unavailable != null) {
        return view;
      }
      return { ...view, draft: { ...(draft ?? noDraft()), interrupted: true } };
    }
    case 'local-only-on': {
      if (view.localOnly) return view;
      // Its queued work is cancelled (D-23, plan 03-13): it vanishes from the receipt.
      const checks: WorkspaceView['checks'] = {};
      for (const [kind, check] of Object.entries(view.checks) as [JobKind, CheckView][]) {
        if (check.state !== 'queued') checks[kind] = check;
      }
      return { ...view, localOnly: true, localOnlySince: input.at, checks };
    }
    case 'copy':
      return { ...view, copies: [...view.copies, { at: input.at, counted: input.counted }] };
    case 'draft-edit': {
      // An edit belongs to the finished draft it was made on: one made before the current draft
      // started (another page regenerated since) is stale and never shown over the new draft.
      const draft = view.draft;
      if (input.text === null) return { ...view, draftEdit: null };
      if (draft?.done !== true || (draft.startedAt !== null && input.at < draft.startedAt))
        return view;
      return { ...view, draftEdit: { text: input.text, at: input.at } };
    }
    default:
      return unhandled(input);
  }
}
