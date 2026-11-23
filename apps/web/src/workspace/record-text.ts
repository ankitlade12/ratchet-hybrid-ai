// The record card's words (UI-SPEC W6, W9, W12, §9.5), built from the view the reducer gives: the
// urgency chip in each of the six display states, the no-answer block that replaces the chips, the
// meta row's state and the field rows' names. Pure and fixture-safe: types from the router, values
// only from the dependency-free cue module, so the card renders every state the router can produce
// and the landing can render it from fixtures.
import type { FieldKey } from '@ratchet/router';
import { sortsAsHigh } from '../../../../packages/router/src/core/cue.ts';
import { shownUrgency } from './finalize-actions.ts';
import { formatSeconds, formatTime } from './format.ts';
import { FIELD_LABELS, labelFor, URGENCY_LABELS } from './labels.ts';
import type { ErrorView, WorkspaceView } from './view-model.ts';

// plain: the final ink mark; high: the critical field; flagged: the critical field with the caution
// bar, for an urgency shown as High until a check or the agent says otherwise.
export type UrgencyTone = 'plain' | 'high' | 'flagged';
export type UrgencyChipText = {
  // The chip's visible label and the value in its accessible name.
  label: string;
  spoken: string;
  // The caption under the chip, or null.
  caption: string | null;
  tone: UrgencyTone;
  sortsHigh: boolean;
};

export type NoAnswerAction = {
  label: string;
  // start-over (plan 03-13, W6): Local only off, and the same text back in the paste well.
  does: 'retriage' | 'reload' | 'start-over';
  style: 'text' | 'button';
};
export type NoAnswerBlock = {
  kind: 'waiting' | 'no-answer' | 'local-only' | 'nano-failed' | 'interrupted';
  title: string;
  body: string;
  action: NoAnswerAction | null;
  tone: 'neutral' | 'caution' | 'critical';
};
export type MetaText = { review: string; copied: string | null };

const CUE_MAX = 40;

// W9's {cue}: at most 40 characters, with an ellipsis (the view model cuts it the same way when
// the ticket arrives; a fixture may not).
function clipCue(cue: string): string {
  return cue.length > CUE_MAX ? `${cue.slice(0, CUE_MAX - 1)}…` : cue;
}

// W9's {why} for "High, unverified": why the urgency check has not answered. A check queued on a
// ticket not yet reviewed, online, waits behind a cloud backoff and runs once the cloud answers
// again (IN-03); "not checked" is kept for a ticket reviewed before its check.
function unverifiedWhy(view: WorkspaceView): string {
  if (view.localOnly) return 'no cloud check (local only)';
  const cue = view.checks.cue;
  if (!view.online || cue?.reason === 'offline') return 'check waits for connection';
  if (cue?.state === 'failed' || cue?.state === 'skipped') return 'check couldn’t run';
  if (cue?.state === 'queued' && view.finalized === null) return 'check waits for the cloud';
  return 'not checked';
}

// The urgency chip once the answer is final (W9), or null before it.
export function urgencyChip(view: WorkspaceView): UrgencyChipText | null {
  const urgency = shownUrgency(view);
  const status = view.chips.urgency.status;
  if (urgency === null || (status !== 'final' && status !== 'edited')) return null;
  const sortsHigh = sortsAsHigh(view.urgencyState, urgency);
  const plain = (caption: string | null): UrgencyChipText => {
    const label = labelFor(URGENCY_LABELS, urgency) ?? URGENCY_LABELS.high;
    return {
      label,
      spoken: label,
      caption,
      tone: urgency === 'high' ? 'high' : 'plain',
      sortsHigh,
    };
  };
  switch (view.urgencyState) {
    case 'as_answered':
      return plain(null);
    case 'high_check_pending':
      return {
        label: 'High? (check pending)',
        spoken: 'High, check pending',
        caption: 'urgency check in the cloud',
        tone: 'flagged',
        sortsHigh,
      };
    case 'high_unverified': {
      const why = unverifiedWhy(view);
      return {
        label: 'High, unverified',
        spoken: 'High, unverified',
        caption: view.cuePhrase === null ? why : `says “${clipCue(view.cuePhrase)}” · ${why}`,
        tone: 'flagged',
        sortsHigh,
      };
    }
    case 'raised_after_check':
      return plain('raised after urgency check');
    case 'kept_after_check':
      return plain('checked in the cloud: not high');
    case 'agent_confirmed':
      return plain('set by you');
  }
}

// W8's cloud_unavailable causes, and the deadline for a timeout.
export function cloudCause(view: WorkspaceView): string {
  const triage = view.cloud.triage;
  if (triage?.timeoutMs !== null && triage?.timeoutMs !== undefined) {
    return `it didn’t reply in ${formatSeconds(triage.timeoutMs)}`;
  }
  const error = triage?.unavailable ?? null;
  if (error === null || error.status === undefined) {
    return isAppCheck(error) ? 'App Check blocked the request' : 'it couldn’t be reached';
  }
  if (isAppCheck(error)) return 'App Check blocked the request';
  if (error.status === 429) return 'it’s over its request limit for now';
  if (error.status === 402) return 'cloud calls are paused for this project';
  return 'the request failed';
}

// App Check refused the request: status 401 or 403, or an appCheck/ code (E1, Pitfall 4).
export function isAppCheck(error: ErrorView | null): boolean {
  if (error === null) return false;
  return error.status === 401 || error.status === 403 || (error.code ?? '').startsWith('appCheck/');
}

const RETRIAGE: NoAnswerAction = { label: 'Triage again', does: 'retriage', style: 'button' };

function nanoFailed(queued: boolean): NoAnswerBlock {
  return {
    kind: 'nano-failed',
    title: 'Nano couldn’t answer this ticket',
    body: queued
      ? 'Ratchet triages it in the cloud when you reconnect.'
      : 'Try again, or start a new ticket.',
    action: queued ? null : RETRIAGE,
    tone: 'caution',
  };
}

function noAnswerYet(view: WorkspaceView, queued: boolean): NoAnswerBlock {
  const appCheck = isAppCheck(view.cloud.triage?.unavailable ?? null);
  const said = `The cloud didn’t answer (${cloudCause(view)}) and on-device AI isn’t available here.`;
  if (appCheck) {
    return {
      kind: 'no-answer',
      title: 'No answer yet',
      body: `${said} Reload Ratchet to retry.`,
      action: { label: 'Reload Ratchet', does: 'reload', style: 'button' },
      tone: 'critical',
    };
  }
  return {
    kind: 'no-answer',
    title: 'No answer yet',
    body: queued ? `${said} Ratchet retries this ticket automatically.` : said,
    action: { label: 'Retry triage now', does: 'retriage', style: 'text' },
    tone: 'caution',
  };
}

// The block that replaces the chips when there is no answer (W6), or null: while the chips show,
// and after an internal error, whose ticket note (E10) says what to do. Nano "ran" once its call
// started; before that it was missing for this ticket.
export function noAnswerBlock(view: WorkspaceView): NoAnswerBlock | null {
  if (view.bugs.length > 0) return null;
  if (view.status === 'interrupted') {
    return {
      kind: 'interrupted',
      title: 'Triage stopped when Ratchet closed',
      body: 'The panel or tab closed before Nano or the cloud answered.',
      action: RETRIAGE,
      tone: 'neutral',
    };
  }
  if (view.status !== 'no-answer') return null;
  const nanoRan = view.device.started;
  const queued = view.checks.cloud_triage?.state === 'queued';
  if (view.localOnly) {
    if (nanoRan) return nanoFailed(false);
    return {
      kind: 'local-only',
      title: 'Local only needs on-device AI',
      body: 'This ticket is Local only, and on-device AI isn’t available right now, so nothing ran. To use the cloud, start over with Local only off.',
      // The new ticket waits for "Triage ticket": its text goes to the cloud only on that second,
      // explicit click (D-23, W6 [UIR]).
      action: { label: 'Turn off Local only and start over', does: 'start-over', style: 'button' },
      tone: 'neutral',
    };
  }
  if (!view.online) {
    if (nanoRan) return nanoFailed(queued);
    if (!queued) return noAnswerYet(view, false);
    return {
      kind: 'waiting',
      title: 'Waiting for connection',
      body: 'On-device AI isn’t available here, so this ticket waits on this device until you’re back online. Ratchet triages it then.',
      action: null,
      tone: 'caution',
    };
  }
  if (!nanoRan || queued || isAppCheck(view.cloud.triage?.unavailable ?? null)) {
    return noAnswerYet(view, queued);
  }
  return nanoFailed(false);
}

const REVIEWED = { confirmed: 'Confirmed', corrected: 'Corrected', copied: 'Copied' } as const;

// The meta row's state (W6, W12): "Not reviewed", or the review's reason and time; a Copy adds
// "Copied {time}" beside an earlier Confirmed or Corrected state, or beside Not reviewed when it came
// before the dwell.
export function metaText(view: WorkspaceView, now: number): MetaText {
  const finalized = view.finalized;
  const review =
    finalized === null
      ? 'Not reviewed'
      : `${REVIEWED[finalized.reason]} ${formatTime(finalized.at, now)}`;
  const last = view.copies.at(-1);
  const copied =
    last === undefined || finalized?.reason === 'copied'
      ? null
      : `Copied ${formatTime(last.at, now)}`;
  return { review, copied };
}

// Why this ticket is kept out of the example bank, or null (W6 meta row, right side).
// Exclude from the example bank (W6 meta row, S3 rows; D-18): the inline confirm's words, and
// E11's when the store can't be written.
export const EXCLUDE_COPY = {
  question: 'Exclude this example? Nano won’t use it again. This can’t be undone.',
  confirm: 'Exclude example',
  keep: 'Keep example',
  failed: 'Ratchet couldn’t remove this example. It’s still in the example bank.',
} as const;

export function bankNote(view: WorkspaceView): string | null {
  if (view.flagged.length > 0) return 'Kept out of the example bank: instruction-like text';
  return view.bank.excluded ? 'Kept out of the example bank' : null;
}

// A field row's accessible name (§15.3): "Order ID: NW-31877. Edit order ID".
export function fieldName(key: FieldKey, value: string): string {
  const label = FIELD_LABELS[key];
  const lower = `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  return `${label}: ${value === '' ? 'Not in ticket' : value}. Edit ${lower}`;
}
