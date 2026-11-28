// Tap-to-explain's words (UI-SPEC W8; DF-03, AF-03), and the facts of a ticket's record that the
// receipt and the practice meter read too: where the text went, why an on-device answer is
// unverified, and the 15 reason codes' long and short forms. Every sentence is a fixed template
// filled from the reason codes, the event log, the send ledger, the example bank and the trust
// store; no model writes any of it, and no internal identifier reaches the screen (D-37). Example
// snippets are plain strings that the explainer renders as text nodes, never markup (T-03-12).
// Pure and fixture-safe: types from the router, values only from dependency-free modules.
import type {
  BankEntry,
  EffectivePolicy,
  JobKind,
  ReasonCode,
  SendKind,
  UrgencyState,
} from '@ratchet/router';
import { RECOVERY_STREAK } from '../../../../packages/router/src/core/trust.ts';
import { DEMOTION, POLICY } from '../../../../packages/router/src/policy.ts';
import { formatCount, formatNeeded, formatSeconds, formatTime, plural } from './format.ts';
import { CATEGORY_LABELS, URGENCY_LABELS } from './labels.ts';
import { cloudCause, isAppCheck } from './record-text.ts';
import { STRAIGHT_CAP, trustNumbers } from './trust-numbers.ts';
import type { CloudView, DeviceView, WorkspaceView } from './view-model.ts';

// The policy values a ticket's record is read with.
export type RecordPolicy = {
  tau: number;
  window: number;
  cloudDeadlineMs: number;
  shadowRate: number;
  bankMinSize: number;
};
export type ExplainPolicy = RecordPolicy;

// The runtime's clamped snapshot, or with no runtime (fixture mode) the bundled defaults.
export function recordPolicy(policy: Partial<EffectivePolicy> | null): RecordPolicy {
  return {
    tau: policy?.tau ?? POLICY.trust_tau.default,
    window: policy?.window ?? POLICY.trust_window.default,
    cloudDeadlineMs: policy?.cloudDeadlineMs ?? POLICY.cloud_deadline_ms.default,
    shadowRate: policy?.shadowRate ?? POLICY.shadow_rate.default,
    bankMinSize: policy?.bankMinSize ?? POLICY.bank_min_size.default,
  };
}

// A ledger entry's kind; drafts join the ledger with plan 03-12.
export type LedgerKind = SendKind | 'draft';

// The router's triage watchdog in seconds (runtime/lane.ts TRIAGE_WATCHDOG_MS, which is not
// fixture-safe; a test pins them equal).
export const WATCHDOG_SECONDS = 20;

// The three tests by their plain names (UI-SPEC §17.3: never "gate").
export const TEST_NAMES = {
  1: 'Trusted and ready',
  2: 'Agrees with similar past tickets',
  3: 'Complete, and every value is in the ticket',
} as const;

// "a", "a and b", "a, b and c".
export function joinPhrases(phrases: readonly string[]): string {
  if (phrases.length <= 1) return phrases.join('');
  return `${phrases.slice(0, -1).join(', ')} and ${phrases.at(-1)}`;
}

// Every kind the text went to the cloud for: each write-ahead ledger entry (an entry reads as sent:
// the ledger is conservative, 02-13), plus any kind whose cloud.send event arrived before the
// ledger read did, so nothing ever understates a send (T-03-11).
export function sentKinds(view: WorkspaceView): LedgerKind[] {
  const kinds: LedgerKind[] = view.ledger.map((entry) => entry.kind);
  for (const [kind, cloud] of cloudViews(view)) {
    if (cloud.sent && !kinds.includes(kind)) kinds.push(kind);
  }
  return kinds;
}

function cloudViews(view: WorkspaceView): [SendKind, CloudView][] {
  return Object.entries(view.cloud) as [SendKind, CloudView][];
}

export function deviceAnswered(view: WorkspaceView): boolean {
  return view.answer?.source === 'on_device' || view.answer?.source === 'vote';
}

// Why an on-device answer is shown unverified: the route override, the cloud's failure once the
// triage was sent, a cloud known down before sending, or the first test that didn't pass.
export type UnverifiedCause =
  | { kind: 'local-only' }
  | { kind: 'offline' }
  | { kind: 'timeout'; ms: number }
  | { kind: 'failed' }
  | { kind: 'paused' }
  | { kind: 'test'; gate: 1 | 2 | 3 };

export function unverifiedCause(view: WorkspaceView): UnverifiedCause | null {
  if (!deviceAnswered(view) || view.answer?.verified === true) return null;
  if (view.routeReasons.includes('local_only')) return { kind: 'local-only' };
  if (view.routeReasons.includes('offline')) return { kind: 'offline' };
  const triage = view.cloud.triage;
  const sent = sentKinds(view).includes('triage');
  if (triage !== undefined && sent) {
    if (triage.timeoutMs !== null) return { kind: 'timeout', ms: triage.timeoutMs };
    if (triage.unavailable !== null) return { kind: 'failed' };
  }
  if ((triage?.unavailable ?? null) !== null) return { kind: 'paused' };
  for (const gate of [1, 2, 3] as const) {
    if (view.gates[gate]?.pass === false) return { kind: 'test', gate };
  }
  return null;
}

// W8's {detail} for a device call that couldn't run.
export function nanoDetail(detail: NonNullable<DeviceView['unavailable']>['detail']): string {
  switch (detail) {
    case 'watchdog':
      return `it didn’t answer within ${WATCHDOG_SECONDS} s`;
    case 'error':
      return 'Chrome reported an on-device error';
    case 'zombie':
      return 'it was still finishing an earlier ticket';
    case 'missing':
      return 'on-device AI isn’t available in this browser';
  }
}

// What the reason-code templates are filled with, all read from the ticket's record.
export type ReasonContext = {
  // The routing-time trust: its floored low end (null at n = 0) and n (null when unknown).
  low: number | null;
  n: number | null;
  needed: string;
  min: number;
  // Nano's category and the example vote's, as labels.
  nano: string | null;
  vote: string | null;
  // The cloud's deadline, "8 s".
  seconds: string;
  // Why the cloud couldn't answer, and what follows: Nano's answer shown, a reload, a retry.
  cause: string;
  shown: boolean;
  appCheck: boolean;
  queued: boolean;
  // Why Nano couldn't run, or null.
  detail: string | null;
  // The offline reason on a check rather than the route.
  forCheck: boolean;
  // An override (Local only, offline) routed the ticket, so the cloud never answered it.
  overridden: boolean;
};

// The route overrides: each decides the route before any test does.
const OVERRIDES: readonly ReasonCode[] = ['local_only', 'offline'];

function overriddenBy(view: WorkspaceView): boolean {
  return view.routeReasons.some((reason) => OVERRIDES.includes(reason));
}

export function reasonContext(
  view: WorkspaceView,
  policy: Partial<RecordPolicy>,
  forCheck = false,
): ReasonContext {
  const full = recordPolicy(policy);
  const trust = view.trustAtRouting;
  const numbers = trust === null ? null : trustNumbers(trust, full.tau, full.window);
  const triage = view.cloud.triage;
  const error = triage?.unavailable ?? null;
  const unsent = error !== null && !sentKinds(view).includes('triage');
  const vote = view.retrieved?.vote ?? null;
  return {
    low: numbers === null || numbers.n === 0 ? null : numbers.low,
    n: numbers?.n ?? null,
    needed: formatNeeded(full.tau),
    min: full.bankMinSize,
    nano: view.device.category === null ? null : CATEGORY_LABELS[view.device.category],
    vote: vote === null ? null : CATEGORY_LABELS[vote],
    seconds: formatSeconds(triage?.timeoutMs ?? full.cloudDeadlineMs),
    cause: unsent ? 'cloud calls are paused after an earlier failure' : cloudCause(view),
    shown: deviceAnswered(view),
    appCheck: isAppCheck(error),
    queued: view.checks.cloud_triage?.state === 'queued',
    detail: view.device.unavailable === null ? null : nanoDetail(view.device.unavailable.detail),
    forCheck,
    overridden: overriddenBy(view),
  };
}

type Copy = { long(context: ReasonContext): string; short(context: ReasonContext): string };

// Under an override the cloud never answered, so the sentence stops at the trust (code review B
// CR-01).
function trustLowLong({ low, n, needed, overridden }: ReasonContext): string {
  const practices = overridden ? '' : ' The cloud answers while Nano practices.';
  if (n === null) {
    return `Nano isn’t trusted on this device yet; it needs ${needed} to answer on its own.${practices}`;
  }
  if (low === null) {
    return `Nano hasn’t practiced on this device yet (n=0), and it needs ${needed} to answer on its own.${practices}`;
  }
  return `Nano’s trust on this device is ${low}%, and it needs ${needed} to answer on its own (n=${formatCount(n)}).${practices}`;
}

function cloudFallback({ shown, appCheck, queued }: ReasonContext): string {
  if (shown) return ' Nano’s answer is shown, unverified.';
  if (appCheck) return ' Reload Ratchet to retry.';
  return queued ? ' Ratchet retries automatically.' : '';
}

// W8's copy for the 15 reason codes: long forms in the explainer, short forms after "Why the
// cloud:", in the test rows and in the meter.
export const REASON_COPY: Readonly<Record<ReasonCode, Copy>> = {
  trust_low: { long: trustLowLong, short: () => 'Nano is still practicing' },
  bank_too_small: {
    long: ({ min }) =>
      `The example bank had fewer than ${min} tickets when this one arrived. Nano needs ${min} before it can answer on its own; reviewed tickets join the example bank.`,
    short: () => 'the example bank is still filling',
  },
  category_demoted: {
    long: ({ nano }) => {
      const missed = `Nano missed your final answer on ${DEMOTION.disagreements} of its last ${DEMOTION.lastN}`;
      return nano === null
        ? `${missed} tickets in this category, so they go to the cloud until Nano matches ${RECOVERY_STREAK} in a row.`
        : `${missed} ${nano} tickets, so ${nano} tickets go to the cloud until Nano matches ${RECOVERY_STREAK} in a row.`;
    },
    short: ({ nano }) =>
      nano === null
        ? 'this category is in the cloud for now'
        : `${nano} tickets are in the cloud for now`,
  },
  vote_disagreed: {
    long: ({ nano, vote }) =>
      nano === null || vote === null
        ? 'Nano’s category didn’t match most of the similar past tickets. When they disagree, the cloud answers.'
        : `Nano said ${nano}, but most of the 3 most similar past tickets are ${vote}. When they disagree, the cloud answers.`,
    short: () => 'similar past tickets disagreed with Nano',
  },
  vote_no_majority: {
    long: () =>
      'The similar past tickets didn’t share a category, so Nano’s answer had nothing to agree with.',
    short: () => 'similar past tickets had no majority',
  },
  invalid_output: {
    long: () => 'Nano’s answer wasn’t a complete triage answer, so Ratchet didn’t use it.',
    short: () => 'Nano’s answer was incomplete',
  },
  // The view does not hold Nano's answer, so the field it invented is not named.
  ungrounded_value: {
    long: () =>
      'One of Nano’s values isn’t in the ticket text, so Ratchet didn’t use its answer. Every value Nano reads from a ticket must appear in it word for word.',
    short: () => 'Nano gave a value that isn’t in the ticket',
  },
  kill_switch: {
    long: () =>
      'On-device answers are paused by Ratchet’s policy, so the cloud answers every ticket. Nano keeps practicing.',
    short: () => 'on-device answers are paused by policy',
  },
  local_only: {
    long: () =>
      'This ticket is Local only, so its text stays on this device: no cloud answer, check or draft.',
    short: () => 'Local only',
  },
  offline: {
    long: ({ forCheck }) =>
      forCheck
        ? 'You’re offline. The check runs when you reconnect.'
        : 'You were offline, so Nano answered on this device without a cloud check.',
    short: () => 'offline',
  },
  nano_missing: {
    long: () =>
      'On-device AI isn’t available in this browser, so the cloud answers. Settings lists what it needs.',
    short: () => 'Nano isn’t available in this browser',
  },
  nano_unavailable: {
    long: ({ detail }) =>
      `Nano couldn’t run this time${detail === null ? '' : `: ${detail}`}. This never counts against its trust.`,
    short: () => 'Nano couldn’t run just now',
  },
  too_long_for_device: {
    long: () => 'The ticket is too long for on-device AI on this computer, so the cloud answers.',
    short: () => 'the ticket is too long for Nano',
  },
  cloud_unavailable: {
    long: (context) => `The cloud couldn’t answer: ${context.cause}.${cloudFallback(context)}`,
    short: () => 'the cloud is unavailable',
  },
  cloud_timeout: {
    long: ({ seconds, shown, queued }) =>
      shown
        ? `The cloud didn’t reply within ${seconds}, so Nano’s on-device answer is shown, unverified. The text was still sent.`
        : `The cloud didn’t reply within ${seconds}. The text was still sent.${queued ? ' Ratchet retries automatically.' : ''}`,
    short: ({ seconds }) => `the cloud didn’t reply in ${seconds}`,
  },
};

export function shortReason(
  reason: ReasonCode,
  view: WorkspaceView,
  policy: Partial<RecordPolicy> = {},
): string {
  return REASON_COPY[reason].short(reasonContext(view, policy));
}

export type ExplainLine = {
  // A leading word in the strong weight ("Verified:").
  lead?: string;
  text: string;
  // An example's snippet, in secondary ink after " · ".
  quote?: string;
  // A note in secondary ink after the line.
  note?: string;
};

export type ExplainBlock = {
  id: 'why' | 'tests' | 'similar' | 'verified' | 'ledger' | 'urgency' | 'trust' | 'footer';
  heading: string | null;
  lines: ExplainLine[];
  // The similar past tickets are still being read from the example bank.
  loading?: boolean;
  footnote?: string;
};

export type ExplainInput = {
  view: WorkspaceView;
  policy: RecordPolicy;
  online: boolean;
  // The retrieved examples as the bank holds them now, by ticket ID (undefined: cleared since).
  examples: ReadonlyMap<string, BankEntry | undefined> | 'loading' | 'failed';
  now: number;
  // How many of the triage trust's scored outcomes ({s} of {n}) are Ratchet's sample inbox's, and the
  // computer they were earned on (D-26); absent or null when no sample inbox was loaded.
  seeded?: { seeded: number; n: number; device: string } | null;
};

// A line as one string.
export function lineText(line: ExplainLine): string {
  const lead = line.lead === undefined ? '' : `${line.lead} `;
  const quote = line.quote === undefined ? '' : ` · ${line.quote}`;
  const note = line.note === undefined ? '' : ` ${line.note}`;
  return `${lead}${line.text}${quote}${note}`;
}

function lines(...texts: string[]): ExplainLine[] {
  return texts.map((text) => ({ text }));
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

// The reasons on the routing decisions that shaped this answer: the first test's, an escalation's,
// a deferral's, and the cloud's own failure when Nano's answer stands in for it.
function decidingReasons(view: WorkspaceView): ReasonCode[] {
  const reasons: ReasonCode[] = [];
  const first = view.gates[1];
  if (first !== null && !first.pass) {
    reasons.push(...first.reasons);
  } else if (view.route !== null && view.route !== 'local') {
    for (const gate of [view.gates[2], view.gates[3]]) {
      if (gate !== null && !gate.pass) reasons.push(...gate.reasons);
    }
    if (view.device.unavailable?.reason === 'nano_unavailable') reasons.push('nano_unavailable');
  }
  reasons.push(...view.routeReasons);
  if (deviceAnswered(view)) {
    const triage = view.cloud.triage;
    if ((triage?.timeoutMs ?? null) !== null) reasons.push('cloud_timeout');
    else if ((triage?.unavailable ?? null) !== null) reasons.push('cloud_unavailable');
  }
  return unique(reasons);
}

// Why this ticket has a cloud double-check: D-43 queues one for every offline answer that didn't
// pass every test, for when the agent reconnects; any other is sampled at the shadow rate.
function doubleCheckLines({ view, policy }: ExplainInput, context: ReasonContext): string[] {
  const shadow = view.checks.shadow;
  if (shadow === undefined) return [];
  const forced = view.routeReasons.includes('offline') && view.answer?.verified !== true;
  const why = forced
    ? 'Nano’s answer didn’t pass every test while you were offline, so Ratchet queued a cloud double-check for when you reconnect.'
    : `Ratchet picked this ticket for a cloud double-check: about 1 in ${Math.round(1 / policy.shadowRate)} trusted on-device answers get one.`;
  if ((shadow.state !== 'failed' && shadow.state !== 'skipped') || shadow.reason === null) {
    return [why];
  }
  const reason = REASON_COPY[shadow.reason].short(context);
  return [why, `The cloud double-check couldn’t run: ${reason}. The answer stays as shown.`];
}

// Block 1.
function whyBlock(input: ExplainInput): ExplainBlock {
  const { view, policy } = input;
  const context = reasonContext(view, policy);
  const heading = deviceAnswered(view)
    ? 'Why Nano answered'
    : view.answer?.source === 'in_cloud'
      ? 'Why the cloud answered'
      : 'Why there’s no answer yet';
  const said: string[] = [];
  const overrides = view.routeReasons.filter((reason) => OVERRIDES.includes(reason));
  if (overrides.length > 0) {
    for (const reason of overrides) {
      said.push(
        reason === 'offline' && !deviceAnswered(view)
          ? 'You were offline, so the cloud couldn’t answer.'
          : REASON_COPY[reason].long(context),
      );
    }
    for (const gate of [1, 2, 3] as const) {
      const result = view.gates[gate];
      if (result === null || result.pass) continue;
      for (const reason of result.reasons) {
        said.push(`“${TEST_NAMES[gate]}” didn’t pass: ${REASON_COPY[reason].long(context)}`);
      }
    }
  } else {
    const deciding = decidingReasons(view);
    if (deciding.length === 0 && deviceAnswered(view) && view.answer?.verified === true) {
      said.push('All three tests passed, so Nano answered on this device.');
    }
    for (const reason of deciding) said.push(REASON_COPY[reason].long(context));
    // DF-05: on a cloud route Nano practiced on the same ticket.
    if (view.answer?.source === 'in_cloud' && view.gates[1]?.pass === false && view.device.done) {
      said.push(
        'Nano also answered in the background for practice. That practice answer wasn’t shown.',
      );
    }
  }
  said.push(...doubleCheckLines(input, context));
  return { id: 'why', heading, lines: lines(...said) };
}

// A test row when the test never ran on this ticket.
function notRun(view: WorkspaceView, gate: 2 | 3, context: ReasonContext): string {
  if (view.status === 'streaming') return 'not run yet';
  const unavailable = view.device.unavailable;
  if (unavailable !== null) return `not run: ${REASON_COPY[unavailable.reason].short(context)}`;
  if (!view.device.started && view.gates[1]?.reasons.includes('too_long_for_device')) {
    return `not run: ${REASON_COPY.too_long_for_device.short(context)}`;
  }
  if (gate === 2 && view.device.done) return 'not run: Nano didn’t give a category';
  return 'not run: Nano didn’t finish';
}

// Block 2.
function testsBlock({ view, policy }: ExplainInput): ExplainBlock {
  const context = reasonContext(view, policy);
  const rows = ([1, 2, 3] as const).map((gate) => {
    const result = view.gates[gate];
    const status =
      result === null
        ? gate === 1
          ? 'not run yet'
          : notRun(view, gate, context)
        : result.pass
          ? 'passed'
          : `not passed: ${joinPhrases(result.reasons.map((reason) => REASON_COPY[reason].short(context)))}`;
    return `${TEST_NAMES[gate]} · ${status}`;
  });
  const overridden = overriddenBy(view);
  const practiced = view.gates[2] !== null || view.gates[3] !== null;
  const note =
    view.gates[1]?.pass === false && practiced && !overridden
      ? [
          'The first test sent this ticket to the cloud; the other two ran on Nano’s practice answer.',
        ]
      : [];
  return {
    id: 'tests',
    heading: 'The three tests',
    lines: lines(
      'Before Nano answers on its own, its answer must pass three tests.',
      ...rows,
      ...note,
    ),
  };
}

const SNIPPET_CHARS = 60;

// An example's first 60 characters, its whitespace collapsed, cut with an ellipsis.
function snippet(text: string): string {
  const characters = Array.from(text.replace(/\s+/g, ' ').trim());
  if (characters.length <= SNIPPET_CHARS) return characters.join('');
  return `${characters.slice(0, SNIPPET_CHARS).join('').trimEnd()}…`;
}

const GONE = '(no longer in the example bank)';

function exampleLine(entry: BankEntry | undefined): ExplainLine {
  if (entry === undefined) return { text: 'A past ticket', note: GONE };
  const line: ExplainLine = {
    text: CATEGORY_LABELS[entry.output.category],
    quote: `“${snippet(entry.inputText)}”`,
  };
  return entry.excluded ? { ...line, note: GONE } : line;
}

// Block 3: the example vote's evidence.
function similarBlock({ view, examples }: ExplainInput): ExplainBlock {
  const heading = 'Similar past tickets';
  const ids = view.retrieved?.exampleIds ?? [];
  if (ids.length === 0)
    return { id: 'similar', heading, lines: lines('No similar past tickets yet.') };
  const intro =
    ids.length === 1
      ? 'The most similar past ticket on this device:'
      : `The ${formatCount(ids.length)} most similar past tickets on this device:`;
  const found: ExplainLine[] =
    examples === 'loading'
      ? []
      : examples === 'failed'
        ? lines('Ratchet couldn’t read the example bank on this device.')
        : ids.map((id) => exampleLine(examples.get(id)));
  const vote = view.retrieved?.vote ?? null;
  const nano = view.device.category;
  const few =
    ids.length < 3
      ? `Only ${plural(ids.length, 'similar past ticket was', 'similar past tickets were')} found.`
      : '';
  let summary = few;
  if (ids.length > 1) {
    const agreed =
      vote === null
        ? 'They don’t share a category.'
        : `Most are ${CATEGORY_LABELS[vote]}.${nano === null ? '' : ` Nano said ${CATEGORY_LABELS[nano]}.`}`;
    summary = few === '' ? agreed : `${few} ${agreed}`;
  }
  return {
    id: 'similar',
    heading,
    lines: [{ text: intro }, ...found, { text: summary }],
    ...(examples === 'loading' ? { loading: true } : {}),
  };
}

function unverifiedWhy(cause: UnverifiedCause | null, view: WorkspaceView): string {
  switch (cause?.kind) {
    case 'local-only':
      return 'this ticket is Local only';
    case 'offline':
      return 'you were offline, so no cloud check could run';
    case 'timeout':
      return `the cloud didn’t reply in ${formatSeconds(cause.ms)}`;
    case 'failed':
      return 'the cloud request failed';
    case 'paused':
      return 'cloud calls were paused, so no cloud check could run';
    case 'test':
      return `“${TEST_NAMES[cause.gate]}” didn’t pass`;
    case undefined: {
      const failed = ([1, 2, 3] as const).find((gate) => view.gates[gate]?.pass === false);
      return failed === undefined ? 'not every test ran' : `“${TEST_NAMES[failed]}” didn’t pass`;
    }
  }
}

// Block 4.
function verifiedBlock({ view }: ExplainInput): ExplainBlock | null {
  const answer = view.answer;
  if (answer === null || answer.source === 'none') return null;
  const line: ExplainLine =
    answer.source === 'in_cloud'
      ? {
          lead: 'Verified:',
          text: 'Gemini in the cloud answered. Ratchet uses cloud answers as the reference it checks Nano against.',
        }
      : answer.verified
        ? { lead: 'Verified:', text: 'all three tests passed.' }
        : { lead: 'Unverified:', text: unverifiedWhy(unverifiedCause(view), view) };
  return { id: 'verified', heading: null, lines: [line] };
}

const KIND_NOUNS: Readonly<Record<LedgerKind, string>> = {
  triage: 'triage',
  shadow: 'double-check',
  cue: 'urgency check',
  draft: 'draft',
};
const WAITING: readonly [JobKind, string][] = [
  ['cloud_triage', 'triage'],
  ['shadow', 'double-check'],
  ['cue', 'urgency check'],
];

function failure(cloud: CloudView): string | null {
  if (cloud.timeoutMs !== null) return `no reply in ${formatSeconds(cloud.timeoutMs)}`;
  if (cloud.unavailable === null) return null;
  return isAppCheck(cloud.unavailable) ? 'blocked by App Check' : 'request failed';
}

// A send's outcome as the current record shows it.
function outcome(view: WorkspaceView, kind: LedgerKind): string {
  const cloud = view.cloud[kind as SendKind];
  const check = kind === 'shadow' || kind === 'cue' ? view.checks[kind] : undefined;
  if (check?.state === 'done') return `result: ${check.result === 'same' ? 'same' : 'different'}`;
  if (cloud === undefined) return check === undefined ? 'sent' : 'in progress';
  const failed = failure(cloud);
  if (failed !== null) return failed;
  if (check?.state === 'failed') return 'request failed';
  return cloud.done ? 'answered' : 'in progress';
}

const LEDGER_NOTE =
  'Ratchet records each cloud send just before it starts, so this list can include a send that was cancelled at the last moment. It never leaves a send out.';

// Block 5: every ledger entry in append order, each with its outcome; a send's earlier entries of
// the same kind (a retry or an earlier revision) read as sent.
function ledgerBlock({ view, now, online }: ExplainInput): ExplainBlock {
  const entries = view.ledger;
  const latest = new Map<LedgerKind, number>();
  entries.forEach((entry, index) => {
    latest.set(entry.kind, index);
  });
  const said = entries.map(
    (entry, index) =>
      `${formatTime(entry.at, now)} · ${KIND_NOUNS[entry.kind]} · ${latest.get(entry.kind) === index ? outcome(view, entry.kind) : 'sent'}`,
  );
  for (const [kind, cloud] of cloudViews(view)) {
    if (cloud.sent && !latest.has(kind)) said.push(`${KIND_NOUNS[kind]} · ${outcome(view, kind)}`);
  }
  if (said.length === 0)
    said.push('Nothing was sent to the cloud. The text stayed on this device.');
  if (!online) {
    for (const [kind, noun] of WAITING) {
      if (view.checks[kind]?.state === 'queued')
        said.push(`Waiting: the ${noun} runs when you reconnect`);
    }
  }
  return {
    id: 'ledger',
    heading: 'Where the text went',
    lines: lines(...said),
    ...(entries.length > 0 || sentKinds(view).length > 0 ? { footnote: LEDGER_NOTE } : {}),
  };
}

// W9's {waits for connection, couldn't run: …, or wasn't run} for an urgency shown high.
function urgencyCheckStatus(view: WorkspaceView, context: ReasonContext): string {
  const cue = view.checks.cue;
  if (view.localOnly) return `couldn’t run: ${REASON_COPY.local_only.short(context)}`;
  if (!view.online || cue?.reason === 'offline') return 'waits for connection';
  if ((cue?.state === 'failed' || cue?.state === 'skipped') && cue.reason !== null) {
    return `couldn’t run: ${REASON_COPY[cue.reason].short(context)}`;
  }
  // Queued behind a cloud backoff on a ticket not yet reviewed (IN-03).
  if (cue?.state === 'queued' && view.finalized === null) return 'waits for the cloud';
  return 'wasn’t run';
}

function urgencySentence(state: UrgencyState, view: WorkspaceView, context: ReasonContext): string {
  const urgency =
    view.shown === null ? 'its own value' : URGENCY_LABELS[view.shown.urgency].toLowerCase();
  const says = view.cuePhrase === null ? null : `The ticket says “${view.cuePhrase}”`;
  switch (state) {
    case 'as_answered':
      return '';
    case 'high_check_pending':
      return `${says === null ? 'Ratchet' : `${says}, so Ratchet`} shows it as high while the cloud checks the urgency. Nano said ${urgency}.`;
    case 'high_unverified':
      return `${says === null ? '' : `${says}. `}The urgency check ${urgencyCheckStatus(view, context)}, so it stays high until you confirm the urgency.`;
    case 'raised_after_check':
      return `The cloud urgency check said high, so Ratchet raised it from ${urgency}.`;
    case 'kept_after_check':
      return `The cloud urgency check said it isn’t high, so ${urgency} stands.`;
    case 'agent_confirmed':
      return 'You set the urgency.';
  }
}

// Block 6.
function urgencyBlock({ view, policy }: ExplainInput): ExplainBlock | null {
  if (view.urgencyState === 'as_answered') return null;
  const sentence = urgencySentence(view.urgencyState, view, reasonContext(view, policy, true));
  return { id: 'urgency', heading: 'Urgency', lines: lines(sentence) };
}

// The Trust block's seeded sentence (UI-SPEC §13.5): how many outcomes the sample inbox gave, where
// they were earned, and when the last of them leaves the window.
function seededSentence(seeded: { seeded: number; n: number; device: string }, window: number) {
  const last = formatCount(window);
  return `${formatCount(seeded.seeded)} of these ${formatCount(seeded.n)} outcomes are seeded from Ratchet’s sample inbox: Nano earned them in Ratchet’s recorded replay (${seeded.device}), not on this device. Trust counts only its last ${last} outcomes, so after ${last} reviewed tickets that count toward trust, none of these remain.`;
}

// Block 7: the trust the route was decided on, the seeded outcomes among it, and the rate line
// (D-22's samplesNeeded).
function trustBlock({ view, policy, seeded }: ExplainInput): ExplainBlock | null {
  const trust = view.trustAtRouting;
  if (trust === null) return null;
  const numbers = trustNumbers(trust, policy.tau, policy.window);
  const needed = formatNeeded(policy.tau);
  const first =
    numbers.n === 0
      ? 'Nano hasn’t practiced on this device yet (n=0).'
      : `Trust ${numbers.low}% is the low end of the likely range (${numbers.low}–${numbers.high}%) for how often Nano matches your final answers on this device (n=${formatCount(numbers.n)}).`;
  const said = [
    `${first} Nano answers on its own when the low end reaches ${needed}. Only tickets whose similar past tickets agree on a category count toward trust.`,
  ];
  if (seeded != null && seeded.seeded > 0) said.push(seededSentence(seeded, policy.window));
  if (numbers.n === 0) {
    said.push(`${plural(numbers.k0, 'match', 'matches')} in a row let Nano answer on its own.`);
  } else if (!numbers.trusted) {
    const k =
      numbers.k > STRAIGHT_CAP ? `${STRAIGHT_CAP}+ matches` : plural(numbers.k, 'match', 'matches');
    said.push(
      numbers.rate !== null && numbers.rate <= policy.window
        ? `At Nano’s current match rate (${formatCount(numbers.a)} of ${formatCount(numbers.n)}), it could answer on its own after about ${formatCount(numbers.rate)} practice tickets in all.`
        : `At this match rate, trust can’t reach ${needed} within your last ${formatCount(policy.window)} reviewed tickets; ${k} in a row would get it there.`,
    );
  }
  return { id: 'trust', heading: 'Trust', lines: lines(...said) };
}

export const EXPLAINER_FOOTER =
  'Ratchet builds this explanation from its own record. No model writes it.';

// The eight blocks in W8 order; the verified, urgency and trust blocks appear when they apply.
export function explainBlocks(input: ExplainInput): ExplainBlock[] {
  return [
    whyBlock(input),
    testsBlock(input),
    similarBlock(input),
    verifiedBlock(input),
    ledgerBlock(input),
    urgencyBlock(input),
    trustBlock(input),
    { id: 'footer', heading: null, lines: lines(EXPLAINER_FOOTER) },
  ].filter((block): block is ExplainBlock => block !== null);
}
