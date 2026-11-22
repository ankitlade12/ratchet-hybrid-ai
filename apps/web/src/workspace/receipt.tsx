// The route receipt (WORK-06, D-21; UI-SPEC W7): three facts on every answer. Line 1 says who
// answered, from the answer event's source. Line 2 says where the text went, from the ticket's
// write-ahead send ledger, never from the route or the SDK's reported source. Line 3 gives trust
// with its n, or why the cloud answered. Text renders through Preact text nodes only. Fixture-safe:
// types from the router, values only from dependency-free modules by relative path.
import type { ReasonCode, SendKind } from '@ratchet/router';
import { POLICY } from '../../../../packages/router/src/policy.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { formatCount, formatNeeded, formatSeconds, percentFloor } from './format.ts';
import { CATEGORY_LABELS } from './labels.ts';
import type { WorkspaceView } from './view-model.ts';

export type ReceiptProps = {
  view: WorkspaceView;
  runtime: Pick<WorkspaceRuntime, 'adapterKind' | 'policy'> | null;
  explainerOpen: boolean;
  onToggleExplainer: () => void;
  interactive: boolean;
};

type Line1 = { text: string; tier: 'device' | 'cloud' | null };

// W7a.
function whoAnswered(view: WorkspaceView): Line1 {
  if (view.answer === null) {
    if (view.status === 'streaming') {
      if (view.routedTier === 'device')
        return { text: 'Nano is answering on this device…', tier: 'device' };
      if (view.routedTier === 'cloud')
        return { text: 'Gemini is answering in the cloud…', tier: 'cloud' };
    }
    return { text: 'Not answered yet', tier: null };
  }
  switch (view.answer.source) {
    case 'on_device':
      return { text: 'Answered by Nano on this device', tier: 'device' };
    case 'in_cloud':
      return { text: 'Answered by Gemini in the cloud', tier: 'cloud' };
    case 'vote':
      return { text: 'Answered on this device from similar past tickets', tier: 'device' };
    case 'none':
      return {
        text: view.route === 'deferred' ? 'Not answered yet' : 'Not answered',
        tier: null,
      };
  }
}

// W7a: a scripted answer never passes as live (AF-17).
function scripted(text: string): string {
  return /^(Nano|Gemini)\b/.test(text)
    ? `Scripted: ${text}`
    : `Scripted: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

const KIND_ORDER: readonly SendKind[] = ['triage', 'shadow', 'cue'];
const KIND_PHRASES: Record<SendKind, string> = {
  triage: 'triage',
  shadow: 'a double-check',
  cue: 'an urgency check',
};

function joinPhrases(phrases: readonly string[]): string {
  if (phrases.length <= 1) return phrases.join('');
  return `${phrases.slice(0, -1).join(', ')} and ${phrases.at(-1)}`;
}

// W7b: an entry reads as sent, even without a matching cloud.send event, because the ledger is a
// conservative attempt record (02-13).
function whereTextWent(view: WorkspaceView): string {
  if (view.ledger.length === 0) {
    return view.localOnly
      ? 'Text stayed on this device (local only)'
      : 'Text stayed on this device';
  }
  const kinds = KIND_ORDER.filter((kind) => view.ledger.some((entry) => entry.kind === kind));
  return `Text sent to the cloud for ${joinPhrases(kinds.map((kind) => KIND_PHRASES[kind]))}`;
}

// W8's short forms, for "Why the cloud: …".
function shortReason(reason: ReasonCode, view: WorkspaceView): string {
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

// W7c: the trust the route was decided on, floored, always with n.
function trustLine(view: WorkspaceView, tau: number): string | null {
  const trust = view.trustAtRouting;
  if (trust === null) return null;
  if (trust.n === 0) return 'no practice yet (n=0)';
  const low = percentFloor(trust.bound);
  const n = formatCount(trust.n);
  if (trust.bound >= tau) return `trusted ${low} (n=${n})`;
  return `practicing: ${low} of ${formatNeeded(tau)} (n=${n})`;
}

function line3(view: WorkspaceView, tau: number): string | null {
  const cloudAnswered = view.answer?.source === 'in_cloud';
  const cloudStreaming = view.answer === null && view.routedTier === 'cloud';
  if (cloudAnswered || cloudStreaming) {
    const reason = view.routeReasons[0];
    return reason === undefined ? null : `Why the cloud: ${shortReason(reason, view)}`;
  }
  return trustLine(view, tau);
}

export function Receipt({ view, runtime }: ReceiptProps) {
  const who = whoAnswered(view);
  const tau = runtime?.policy.snapshot().tau ?? POLICY.trust_tau.default;
  const third = line3(view, tau);
  return (
    <div class="receipt">
      <p class={`receipt-line receipt-who${who.tier === null ? '' : ` is-${who.tier}`}`}>
        <span class="receipt-dot" aria-hidden="true" />
        {runtime?.adapterKind === 'scripted' ? scripted(who.text) : who.text}
      </p>
      <p class="receipt-line receipt-where">{whereTextWent(view)}</p>
      {third !== null && <p class="receipt-line receipt-trust">{third}</p>}
    </div>
  );
}
