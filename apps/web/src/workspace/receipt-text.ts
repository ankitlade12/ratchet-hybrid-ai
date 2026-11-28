// The route receipt's words (UI-SPEC W7; WORK-06, D-21): three facts on every answer. Line 1 says
// who answered, from the answer event's source. Line 2 says where the text went, from the ticket's
// write-ahead send ledger and its cloud.* events, never from the route or the SDK's reported
// source; the ledger is conservative, so every entry reads as sent. Line 3 gives trust with its n
// (the snapshot the route was decided on) and the verification tags, or why the cloud answered.
// The sentence form (W7d) reads the three lines aloud. Pure and fixture-safe: types from the
// router, values only from dependency-free modules.
import type { Availability } from '@ratchet/router';
import {
  deviceAnswered,
  joinPhrases,
  type LedgerKind,
  type RecordPolicy,
  sentKinds,
  shortReason,
  unverifiedCause,
} from './explain-text.ts';
import { formatCount, formatNeeded, formatSeconds, formatTime } from './format.ts';
import { isAppCheck } from './record-text.ts';
import { type TrustNumbers, trustNumbers } from './trust-numbers.ts';
import type { WorkspaceView } from './view-model.ts';

export type { LedgerKind } from './explain-text.ts';
export type ReceiptPolicy = RecordPolicy;

export type ReceiptInput = {
  view: WorkspaceView;
  policy: RecordPolicy;
  // The browser's connectivity now: queued cloud work waits for it.
  online: boolean;
  // The scripted test adapter labels every answer (AF-17); null in fixture mode.
  adapterKind: 'live' | 'scripted' | null;
  // Nano's availability in this browser; null in fixture mode, where the ticket's record says it.
  availability: Availability | 'checking' | null;
  // How many of the triage trust's scored outcomes are Ratchet's sample inbox's (D-26): 0 or absent
  // when none are, and in fixture mode.
  seeded?: number;
};

export type Line3 = {
  // The small whisker beside a device answer's trust, or null.
  whisker: TrustNumbers | null;
  text: string;
  tags: string[];
  // The one "?" this line carries (UI-SPEC §9.13: its caution tag, else seeded trust, else trust),
  // or null.
  help: 'trust' | 'unverified' | 'seeded' | null;
};

export type ReceiptLines = {
  line1: { dot: 'device' | 'cloud' | null; text: string };
  line2: { text: string; help: 'double-check' | null };
  line3: Line3;
};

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

// The calm unit trust carries while any of its scored outcomes came from Ratchet's sample inbox (D-26,
// UI-SPEC §13.5): after the trust unit, before the verification tags.
export const SEEDED_TAG = 'seeded';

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

const CLOUD_WORK = ['shadow', 'cue', 'cloud_triage'] as const;

function queuedCloudWork(view: WorkspaceView): boolean {
  return CLOUD_WORK.some((kind) => view.checks[kind]?.state === 'queued');
}

// Why the triage a device answer stands in for got no cloud answer once it was sent, or null.
function triageFailure(view: WorkspaceView, kinds: readonly LedgerKind[]): string | null {
  if (!deviceAnswered(view) || !kinds.includes('triage')) return null;
  const triage = view.cloud.triage;
  if (triage === undefined) return null;
  if (triage.timeoutMs !== null) return `no reply in ${formatSeconds(triage.timeoutMs)}`;
  return triage.unavailable === null ? null : 'request failed';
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

// W14's record card note for Local only turned on mid-ticket (D-23, the honest "already sent"):
// when, then what was sent before and when, or that nothing was. Null for a ticket that was Local
// only from the start or isn't Local only. It names the sends line 2 names (sentKinds: the ledger
// and any cloud.send its read hasn't caught up with), with no time filter: nothing is sent once the
// router's flag is set, and a write-ahead that lands after the click is one it then cancelled,
// which the conservative ledger still counts (code review B WR-01).
export function localOnlyNote(view: WorkspaceView, now: number): string | null {
  const since = view.localOnlySince;
  if (since === null) return null;
  const from = `Local only from ${formatTime(since, now)}.`;
  const kinds = sentKinds(view);
  if (kinds.length === 0) return `${from} Nothing was sent to the cloud.`;
  const times = [...new Set(view.ledger.map((entry) => formatTime(entry.at, now)))];
  const when = times.length === 0 ? '' : `, ${joinPhrases(times)}`;
  return `${from} Already sent before that: ${kindsPhrase(kinds)}${when}.`;
}

// W7c's trust text: the low end floored, always with n; at n = 0 never the prior's 10%.
export function trustText(numbers: TrustNumbers, tau: number): string {
  if (numbers.n === 0) return 'no practice yet (n=0)';
  const n = formatCount(numbers.n);
  return numbers.trusted
    ? `trusted ${numbers.low}% (n=${n})`
    : `practicing: ${numbers.low}% of ${formatNeeded(tau)} (n=${n})`;
}

// W7c's verification tag for an unverified device answer; line 2 already says it after the cloud
// timed out or failed once the text was sent.
function unverifiedTag(view: WorkspaceView): string | null {
  switch (unverifiedCause(view)?.kind) {
    case 'local-only':
      return 'local only, unverified';
    case 'offline':
      return 'local, unverified';
    case 'timeout':
    case 'failed':
      return null;
    default:
      return 'unverified';
  }
}

// W7c's tags for a device answer, in order: how it is verified, the double-check, the cloud.
function deviceTags({ view, online }: ReceiptInput): string[] {
  const tags: string[] = [];
  const shadow = view.checks.shadow;
  const verification =
    shadow?.state === 'done' && shadow.result === 'changed'
      ? 'changed after review'
      : view.answer?.verified === true
        ? 'verified'
        : unverifiedTag(view);
  if (verification !== null) tags.push(verification);
  if (shadow?.state === 'queued') {
    tags.push(online ? 'double-checking' : 'double-check waits for connection');
  } else if (shadow?.state === 'done' && shadow.result === 'same') {
    tags.push('double-check matched');
  }
  if (unverifiedCause(view)?.kind === 'paused') tags.push('cloud paused');
  return tags;
}

// At most one "?" per line: the caution tag's when there is one, else seeded trust's, else trust's
// (UI-SPEC §9.13, §13.5).
function line3Help(text: string, tags: readonly string[]): Line3['help'] {
  if (tags.some((tag) => UNVERIFIED_TAGS.has(tag))) return 'unverified';
  if (tags.some((tag) => CAUTION_TAGS.has(tag))) return null;
  if (text === '') return null;
  return tags.includes(SEEDED_TAG) ? 'seeded' : 'trust';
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
    return { ...NO_LINE3, text: `Why the cloud: ${shortReason(reason, view, policy)}` };
  }
  if (deviceAnswered(view) || (streaming && view.routedTier === 'device')) {
    const trust = view.trustAtRouting;
    const whisker = trust === null ? null : trustNumbers(trust, policy.tau, policy.window);
    const text = whisker === null ? '' : trustText(whisker, policy.tau);
    const seeded = text !== '' && (input.seeded ?? 0) > 0 ? [SEEDED_TAG] : [];
    const tags = [...seeded, ...(deviceAnswered(view) ? deviceTags(input) : [])];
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

// W7d's spoken form of one line: " · " reads as a comma, "(n=180)" as "from 180 tickets" and "%"
// as " percent"; the whisker has no words.
function spoken(line: string): string {
  const text = line
    .replaceAll(' · ', ', ')
    .replace(
      / ?\(n=([\d,]+)\)/g,
      (_, n: string) => ` from ${n} ${n === '1' ? 'ticket' : 'tickets'}`,
    )
    .replace(/(\d)%/g, '$1 percent');
  const sentence = `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  return /[.…!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

// The sentence form (W7d): the three lines read as sentences, for screen readers (TS-27).
export function receiptSentence(lines: ReceiptLines): string {
  return [lines.line1.text, lines.line2.text, line3Text(lines.line3)]
    .filter((line) => line !== '')
    .map(spoken)
    .join(' ');
}
