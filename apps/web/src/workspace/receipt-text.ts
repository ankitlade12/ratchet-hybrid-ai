// The route receipt's words (UI-SPEC W7; WORK-06, D-21): three facts on every answer. Line 1 says
// who answered, from the answer event's source. Line 2 says where the text went, from the ticket's
// write-ahead send ledger and its cloud.* events, never from the route or the SDK's reported
// source; the ledger is conservative, so every entry reads as sent. Line 3 gives trust with its n
// (the snapshot the route was decided on) and the verification tags, or why the cloud answered.
// Pure and fixture-safe: types from the router, values only from dependency-free modules.
import type { Availability, EffectivePolicy, ReasonCode, SendKind } from '@ratchet/router';
import { POLICY } from '../../../../packages/router/src/policy.ts';
import { formatCount, formatNeeded, formatSeconds } from './format.ts';
import { CATEGORY_LABELS } from './labels.ts';
import { isAppCheck } from './record-text.ts';
import { type TrustNumbers, trustNumbers } from './trust-numbers.ts';
import type { CloudView, WorkspaceView } from './view-model.ts';

export type ReceiptPolicy = {
  tau: number;
  window: number;
  cloudDeadlineMs: number;
  shadowRate: number;
};

// The policy values the receipt reads: the runtime's clamped snapshot, or with no runtime (fixture
// mode) the bundled defaults.
export function receiptPolicy(policy: EffectivePolicy | null): ReceiptPolicy {
  return {
    tau: policy?.tau ?? POLICY.trust_tau.default,
    window: policy?.window ?? POLICY.trust_window.default,
    cloudDeadlineMs: policy?.cloudDeadlineMs ?? POLICY.cloud_deadline_ms.default,
    shadowRate: policy?.shadowRate ?? POLICY.shadow_rate.default,
  };
}

export type ReceiptInput = {
  view: WorkspaceView;
  policy: ReceiptPolicy;
  // The browser's connectivity now: queued cloud work waits for it.
  online: boolean;
  // The scripted test adapter labels every answer (AF-17); null in fixture mode.
  adapterKind: 'live' | 'scripted' | null;
  // Nano's availability in this browser; null in fixture mode, where the ticket's record says it.
  availability: Availability | 'checking' | null;
};

export type Line3 = {
  // The small whisker beside a device answer's trust, or null.
  whisker: TrustNumbers | null;
  text: string;
  tags: string[];
  // The one "?" this line carries (UI-SPEC §9.13: its caution tag, else trust), or null.
  help: 'trust' | 'unverified' | null;
};

export type ReceiptLines = {
  line1: { dot: 'device' | 'cloud' | null; text: string };
  line2: { text: string; help: 'double-check' | null };
  line3: Line3;
};

// A ledger entry's kind; drafts join the ledger with plan 03-12.
export type LedgerKind = SendKind | 'draft';

const KIND_ORDER: readonly LedgerKind[] = ['triage', 'shadow', 'cue', 'draft'];
const KIND_PHRASES: Readonly<Record<LedgerKind, string>> = {
  triage: 'triage',
  shadow: 'a double-check',
  cue: 'an urgency check',
  draft: 'the draft',
};

// Caution tags (caution ink): the first three carry the "Unverified" help, the last none.
const UNVERIFIED_TAGS: ReadonlySet<string> = new Set([
  'unverified',
  'local, unverified',
  'local only, unverified',
]);
export const CAUTION_TAGS: ReadonlySet<string> = new Set([
  ...UNVERIFIED_TAGS,
  'changed after review',
]);

const NO_LINE3: Line3 = { whisker: null, text: '', tags: [], help: null };

// "a", "a and b", "a, b and c".
export function joinPhrases(phrases: readonly string[]): string {
  if (phrases.length <= 1) return phrases.join('');
  return `${phrases.slice(0, -1).join(', ')} and ${phrases.at(-1)}`;
}

// The kinds in W7b's fixed order, each once, except that drafts are counted after a Regenerate:
// "triage, a double-check and an urgency check", "triage and 2 drafts".
export function kindsPhrase(kinds: readonly LedgerKind[]): string {
  const drafts = kinds.filter((kind) => kind === 'draft').length;
  return joinPhrases(
    KIND_ORDER.filter((kind) => kinds.includes(kind)).map((kind) =>
      kind === 'draft' && drafts > 1 ? `${formatCount(drafts)} drafts` : KIND_PHRASES[kind],
    ),
  );
}

// Every kind the text went to the cloud for: each ledger entry, plus any kind whose cloud.send
// event arrived before the ledger read did, so line 2 never understates a send (T-03-11).
export function sentKinds(view: WorkspaceView): LedgerKind[] {
  const kinds: LedgerKind[] = view.ledger.map((entry) => entry.kind);
  for (const [kind, cloud] of Object.entries(view.cloud) as [SendKind, CloudView][]) {
    if (cloud.sent && !kinds.includes(kind)) kinds.push(kind);
  }
  return kinds;
}

const CLOUD_WORK = ['shadow', 'cue', 'cloud_triage'] as const;

function queuedCloudWork(view: WorkspaceView): boolean {
  return CLOUD_WORK.some((kind) => view.checks[kind]?.state === 'queued');
}

function deviceAnswered(view: WorkspaceView): boolean {
  return view.answer?.source === 'on_device' || view.answer?.source === 'vote';
}

// Why the triage a device answer stands in for got no cloud answer once it was sent, or null.
function triageFailure(view: WorkspaceView, kinds: readonly LedgerKind[]): string | null {
  if (!deviceAnswered(view) || !kinds.includes('triage')) return null;
  const triage = view.cloud.triage;
  if (triage === undefined) return null;
  if (triage.timeoutMs !== null) return `no reply in ${formatSeconds(triage.timeoutMs)}`;
  return triage.unavailable === null ? null : 'request failed';
}

// The cloud was known down before anything was sent (backoff, a spend cap, App Check).
function cloudPaused(view: WorkspaceView): boolean {
  return (view.cloud.triage?.unavailable ?? null) !== null && !sentKinds(view).includes('triage');
}

// W7a.
function whoAnswered(view: WorkspaceView): ReceiptLines['line1'] {
  const answer = view.answer;
  if (answer === null) {
    if (view.status !== 'streaming') return { dot: null, text: 'Not answered' };
    if (view.routedTier === 'device')
      return { dot: 'device', text: 'Nano is answering on this device…' };
    if (view.routedTier === 'cloud')
      return { dot: 'cloud', text: 'Gemini is answering in the cloud…' };
    return { dot: null, text: 'Not answered yet' };
  }
  switch (answer.source) {
    case 'on_device':
      return { dot: 'device', text: 'Answered by Nano on this device' };
    case 'in_cloud':
      return { dot: 'cloud', text: 'Answered by Gemini in the cloud' };
    case 'vote':
      return { dot: 'device', text: 'Answered on this device from similar past tickets' };
    case 'none': {
      const waiting = view.route === 'deferred' || view.checks.cloud_triage?.state === 'queued';
      return { dot: null, text: waiting ? 'Not answered yet' : 'Not answered' };
    }
  }
}

// W7a: a scripted answer never passes as live (AF-17).
function scripted(text: string): string {
  return /^(Nano|Gemini)\b/.test(text)
    ? `Scripted: ${text}`
    : `Scripted: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

// W7b.
function whereTextWent({ view, online }: ReceiptInput): ReceiptLines['line2'] {
  const kinds = sentKinds(view);
  const waitingOffline = !online && queuedCloudWork(view);
  if (kinds.length === 0) {
    if (view.localOnly) return { text: 'Text stayed on this device (local only)', help: null };
    if (!online && view.checks.cloud_triage?.state === 'queued') {
      return { text: 'Kept on this device until you reconnect', help: null };
    }
    if (waitingOffline) {
      return {
        text: 'Text stayed on this device; it will be checked in the cloud when you reconnect',
        help: null,
      };
    }
    return { text: 'Text stayed on this device', help: null };
  }
  const help = kinds.includes('shadow') ? 'double-check' : null;
  if (view.localOnlySince !== null) {
    return {
      text: `Text sent to the cloud for ${kindsPhrase(kinds)} before you turned on Local only. Nothing more will be sent.`,
      help,
    };
  }
  const failure = triageFailure(view, kinds);
  if (failure !== null) {
    const others = kinds.filter((kind) => kind !== 'triage');
    const also = others.length === 0 ? '' : `. Also sent for ${kindsPhrase(others)}.`;
    return {
      text: `Sent to the cloud, ${failure}; showing the on-device answer, unverified${also}`,
      help,
    };
  }
  const later = waitingOffline ? '; more will be checked when you reconnect' : '';
  return { text: `Text sent to the cloud for ${kindsPhrase(kinds)}${later}`, help };
}

// W8's short forms, for "Why the cloud: …".
export function shortReason(reason: ReasonCode, view: WorkspaceView): string {
  switch (reason) {
    case 'trust_low':
      return 'Nano is still practicing';
    case 'bank_too_small':
      return 'the example bank is still filling';
    case 'category_demoted': {
      const category = view.device.category;
      return category === null
        ? 'this category is in the cloud for now'
        : `${CATEGORY_LABELS[category]} tickets are in the cloud for now`;
    }
    case 'vote_disagreed':
      return 'similar past tickets disagreed with Nano';
    case 'vote_no_majority':
      return 'similar past tickets had no majority';
    case 'invalid_output':
      return 'Nano’s answer was incomplete';
    case 'ungrounded_value':
      return 'Nano gave a value that isn’t in the ticket';
    case 'kill_switch':
      return 'on-device answers are paused by policy';
    case 'local_only':
      return 'Local only';
    case 'offline':
      return 'offline';
    case 'nano_missing':
      return 'Nano isn’t available in this browser';
    case 'nano_unavailable':
      return 'Nano couldn’t run just now';
    case 'too_long_for_device':
      return 'the ticket is too long for Nano';
    case 'cloud_unavailable':
      return 'the cloud is unavailable';
    case 'cloud_timeout': {
      const ms = view.cloud.triage?.timeoutMs ?? null;
      return ms === null
        ? 'the cloud didn’t reply in time'
        : `the cloud didn’t reply in ${formatSeconds(ms)}`;
    }
  }
}

// W7c's trust text: the low end floored, always with n; at n = 0 never the prior's 10%.
export function trustText(numbers: TrustNumbers, tau: number): string {
  if (numbers.n === 0) return 'no practice yet (n=0)';
  const n = formatCount(numbers.n);
  return numbers.trusted
    ? `trusted ${numbers.low}% (n=${n})`
    : `practicing: ${numbers.low}% of ${formatNeeded(tau)} (n=${n})`;
}

// W7c's tags for a device answer, in order: how it is verified, the double-check, the cloud.
function deviceTags({ view, online }: ReceiptInput): string[] {
  const tags: string[] = [];
  const shadow = view.checks.shadow;
  if (shadow?.state === 'done' && shadow.result === 'changed') tags.push('changed after review');
  else if (view.answer?.verified === true) tags.push('verified');
  else if (view.routeReasons.includes('local_only')) tags.push('local only, unverified');
  else if (view.routeReasons.includes('offline')) tags.push('local, unverified');
  // Line 2 already says "unverified" after a timeout or a failed request.
  else if (triageFailure(view, sentKinds(view)) === null) tags.push('unverified');
  if (shadow?.state === 'queued') {
    tags.push(online ? 'double-checking' : 'double-check waits for connection');
  } else if (shadow?.state === 'done' && shadow.result === 'same') {
    tags.push('double-check matched');
  }
  if (cloudPaused(view)) tags.push('cloud paused');
  return tags;
}

// At most one "?" per line: the caution tag's when there is one, else trust's (UI-SPEC §9.13).
function line3Help(text: string, tags: readonly string[]): Line3['help'] {
  if (tags.some((tag) => UNVERIFIED_TAGS.has(tag))) return 'unverified';
  if (tags.some((tag) => CAUTION_TAGS.has(tag))) return null;
  return text === '' ? null : 'trust';
}

// W7c for a ticket with no answer.
function notAnswered({ view, online }: ReceiptInput): string {
  if (view.localOnly) return view.device.started ? '' : 'Needs on-device AI';
  const triage = view.cloud.triage;
  const queued = view.checks.cloud_triage?.state === 'queued';
  if (queued && !online) return 'Queued: triage runs when you reconnect';
  if (isAppCheck(triage?.unavailable ?? null)) return 'Reload Ratchet to retry';
  const failed =
    (triage?.unavailable ?? null) !== null ||
    (triage?.timeoutMs ?? null) !== null ||
    view.routeReasons.some(
      (reason) => reason === 'cloud_unavailable' || reason === 'cloud_timeout',
    );
  return failed && queued ? 'Ratchet retries automatically' : '';
}

// W7c.
function trustOrReason(input: ReceiptInput): Line3 {
  const { view, policy } = input;
  const answer = view.answer;
  const streaming = answer === null && view.status === 'streaming';
  if (answer?.source === 'in_cloud' || (streaming && view.routedTier === 'cloud')) {
    const reason = view.routeReasons[0];
    if (reason === undefined) return NO_LINE3;
    return { ...NO_LINE3, text: `Why the cloud: ${shortReason(reason, view)}` };
  }
  if (deviceAnswered(view) || (streaming && view.routedTier === 'device')) {
    const trust = view.trustAtRouting;
    const whisker = trust === null ? null : trustNumbers(trust, policy.tau, policy.window);
    const text = whisker === null ? '' : trustText(whisker, policy.tau);
    const tags = deviceAnswered(view) ? deviceTags(input) : [];
    return { whisker, text, tags, help: line3Help(text, tags) };
  }
  if (streaming) return NO_LINE3;
  return { ...NO_LINE3, text: notAnswered(input) };
}

export function receiptLines(input: ReceiptInput): ReceiptLines {
  const who = whoAnswered(input.view);
  return {
    line1: input.adapterKind === 'scripted' ? { ...who, text: scripted(who.text) } : who,
    line2: whereTextWent(input),
    line3: trustOrReason(input),
  };
}

// Line 3 as one string: its text and tags joined with " · ".
export function line3Text(line3: Line3): string {
  return [line3.text, ...line3.tags].filter((part) => part !== '').join(' · ');
}

// RED stub: the sentence form (W7d) arrives with plan 03-04 Task 2.
export function receiptSentence(_lines: ReceiptLines): string {
  return '';
}
