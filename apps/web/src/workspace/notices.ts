// The notice stack's notices (UI-SPEC W2, §9.7, §14 E1 to E3 and E6 to E9; D-25, D-28, D-44), pure:
// critical first (App Check, then storage), then caution (the cloud busy or paused), then neutral
// (an update, then the Workspace's own notices), then the transient handoff notice. Each says what
// happened, what still works and what to do next, in fixed words keyed by state: nothing comes
// from an error's body or message (T-03-23), and the judge token arrives as a boolean (T-03-21).
// The re-proving notices (W18) follow the update, newest first, two at most. Fixture-safe: only
// types from app/.
import type { FieldGroup } from '@ratchet/router';
import type { ShellView } from '../app/shell-state.ts';
import type { TrustNotice } from '../app/trust-notices.ts';
import { plural } from './format.ts';
import type { GlossaryTerm } from './glossary.ts';

export type NoticeTone = 'critical' | 'caution' | 'neutral';

export type NoticeId =
  | 'app-check'
  | 'app-check-stuck'
  | 'storage-blocked'
  | 'storage-blocking'
  | 'storage-unavailable'
  | 'workspace-failed'
  | 'cloud-busy'
  | 'cloud-paused'
  | 'update'
  // A re-proving notice, by its meta key (W18).
  | `notice:${string}`
  // "{n} more notices", the re-proving notices past the first two.
  | 'reproving-more'
  | 'unknown-sample'
  | 'empty-handoff'
  | 'handoff';

// reload: "Reload Ratchet" reloads the page; update: "Reload Ratchet" applies the waiting update;
// dismiss: "Dismiss notice"; expand: "{n} more notices" shows the rest. A notice holds one action at
// most (§9.7).
export type NoticeAction = 'reload' | 'update' | 'dismiss' | 'expand';

export type Notice = {
  id: NoticeId;
  tone: NoticeTone;
  // The fact, set in 600.
  first: string;
  // What still works and the next step.
  rest: string | null;
  // A second line in the label size (E1's judge line).
  note: string | null;
  action: NoticeAction | null;
  // Said once in a live region when the notice appears (§15.4).
  announce: 'assertive' | 'polite' | null;
  // The term help that follows the first sentence (§9.13).
  help?: GlossaryTerm;
};

// The Workspace's own notices about how a ticket arrived (W2, W3, W17).
export type StartNotice = 'unknown-sample' | 'empty-handoff' | 'handoff';

export type NoticeState = ShellView & {
  // Whether a judge token is stored (platform/judge-token.ts): presence only, never its value.
  judgeToken: boolean;
  // The agent opened the update notice from the strip's "Update ready".
  updateOpened: boolean;
  // The last "Reload Ratchet" on the update didn't bring the new version in.
  updateFailed: boolean;
  // The Workspace failed to start for a reason other than storage.
  workspaceFailed: boolean;
  start: readonly StartNotice[];
  // The re-proving notices kept on this device, newest first (W18), and whether the agent asked to
  // see them all.
  reproving?: readonly TrustNotice[];
  allReproving?: boolean;
};

// The second sentence of every re-proving notice (W18).
export const REPROVING_REST = 'Until trust is back, the cloud answers and Nano practices.';

// W18: the notices past the first two collapse into "{n} more notices".
export const REPROVING_SHOWN = 2;

const CLEARED = 'You cleared the example bank, so Ratchet is re-proving Nano on this device (n=0).';

// W18's first sentence for one reset.
export function reprovingSentence(notice: TrustNotice): string {
  if (notice.cause === 'bank-cleared') return CLEARED;
  return 'Ratchet is re-proving Nano on this device (n=0).';
}

function newestFirst(notices: readonly TrustNotice[]): TrustNotice[] {
  return [...notices].sort((a, b) => b.at - a.at);
}

function reprovingNotice(notice: TrustNotice): Notice {
  return {
    id: notice.id as `notice:${string}`,
    tone: 'neutral',
    first: reprovingSentence(notice),
    rest: REPROVING_REST,
    note: null,
    action: 'dismiss',
    // A version change is news when the page opens; a clear says its own status (§15.4).
    announce: notice.cause === 'version' ? 'polite' : null,
    help: 'Re-proving trust',
  };
}

// W18 in the stack: newest first, two at most, then "{n} more notices" until the agent asks for all.
function reprovingNotices(state: NoticeState): Notice[] {
  const kept = newestFirst(state.reproving ?? []);
  const shown = state.allReproving === true ? kept : kept.slice(0, REPROVING_SHOWN);
  const notices = shown.map(reprovingNotice);
  const more = kept.length - shown.length;
  if (more > 0) {
    notices.push({
      id: 'reproving-more',
      tone: 'neutral',
      first: plural(more, 'more notice', 'more notices'),
      rest: null,
      note: null,
      action: 'expand',
      announce: null,
    });
  }
  return notices;
}

// W10's {cause}: why the group's trust last restarted, in W18's short form ("the example bank was
// cleared"), from the newest notice that names the group; null with none.
export function resetCause(notices: readonly TrustNotice[], group: FieldGroup): string | null {
  const latest = newestFirst(notices).find((notice) => notice.groups.includes(group));
  if (latest === undefined) return null;
  return latest.cause === 'bank-cleared' ? 'the example bank was cleared' : null;
}

const START_COPY: Readonly<Record<StartNotice, { first: string; rest: string; dismiss: boolean }>> =
  {
    'unknown-sample': {
      first: 'That sample ticket isn’t available.',
      rest: 'Pick one below.',
      dismiss: true,
    },
    'empty-handoff': {
      first: 'The page sent no text.',
      rest: 'Select the ticket text, then try again.',
      dismiss: true,
    },
    handoff: {
      first: 'New ticket from the page.',
      rest: 'The previous one is in Recent.',
      dismiss: false,
    },
  };

const STORAGE_COPY = {
  blocked: {
    id: 'storage-blocked',
    first: 'Another Ratchet tab or panel is using an older version.',
    rest: 'Close the other Ratchet tabs and panels, then reload this one.',
  },
  blocking: {
    id: 'storage-blocking',
    first: 'A newer version of Ratchet opened in another tab or panel.',
    rest: 'Reload this one to keep your tickets in sync.',
  },
  unavailable: {
    id: 'storage-unavailable',
    first: 'Ratchet can’t use this browser’s storage, so it can’t keep tickets or learn.',
    rest: 'Allow site data for this site, then reload.',
  },
} as const;

function critical(id: NoticeId, first: string, rest: string, note: string | null = null): Notice {
  return { id, tone: 'critical', first, rest, note, action: 'reload', announce: 'assertive' };
}

// The critical notices: App Check (E1, then D-44's offline boot), storage (E7 to E9), then a
// Workspace that failed to start (E12's words).
function criticalNotices(state: NoticeState, withNano: boolean): Notice[] {
  const notices: Notice[] = [];
  if (state.cloud.appCheckBlocked) {
    notices.push(
      critical(
        'app-check',
        'Cloud blocked by App Check.',
        withNano
          ? 'On-device answers still work. Reload Ratchet to retry.'
          : 'Tickets wait on this device. Reload Ratchet to retry.',
        state.judgeToken
          ? 'The judge token in use was refused. Check it in Settings, or remove it, then reload.'
          : 'Judges: add your judge token in Settings, then reload.',
      ),
    );
  }
  if (state.appCheckStuck) {
    notices.push(
      critical(
        'app-check-stuck',
        'Back online. Reload Ratchet to reconnect the cloud.',
        withNano ? 'On-device answers still work.' : 'Tickets wait on this device.',
      ),
    );
  }
  if (state.storage !== 'ok') {
    const copy = STORAGE_COPY[state.storage];
    notices.push(critical(copy.id, copy.first, copy.rest));
  }
  if (state.workspaceFailed) {
    notices.push({
      ...critical(
        'workspace-failed',
        'Ratchet couldn’t load this page.',
        'Your tickets are safe on this device. Reload Ratchet to try again.',
      ),
      announce: null,
    });
  }
  return notices;
}

// The caution notices: the cloud over its request limit (E2), then paused for the project (E3).
function cautionNotices(state: NoticeState, withNano: boolean): Notice[] {
  const notices: Notice[] = [];
  if (state.cloud.busy) {
    notices.push({
      id: 'cloud-busy',
      tone: 'caution',
      first: 'The cloud is over its request limit for now.',
      rest: withNano
        ? 'On-device answers still work, and Ratchet retries checks automatically.'
        : 'Tickets wait on this device, and Ratchet retries them automatically.',
      note: null,
      action: null,
      announce: 'polite',
    });
  }
  if (state.cloud.paused) {
    notices.push({
      id: 'cloud-paused',
      tone: 'caution',
      first: withNano
        ? 'Cloud calls are paused for this project.'
        : 'Cloud calls are paused for this project, so tickets can’t be answered here right now.',
      rest: withNano
        ? 'On-device answers still work, marked unverified. Reload Ratchet later to check again.'
        : 'Reload Ratchet later to check again.',
      note: null,
      action: 'reload',
      announce: 'polite',
    });
  }
  return notices;
}

// E6: shown when the agent opens it from the strip, or on its own when no ticket is open, so an
// update never interrupts a ticket (D-25, APP-01).
function updateNotice(state: NoticeState, ticketReviewed: boolean | null): Notice | null {
  if (!state.updateReady || !(state.updateOpened || ticketReviewed === null)) return null;
  return {
    id: 'update',
    tone: 'neutral',
    first: state.updateFailed ? 'The update didn’t load.' : 'A new version of Ratchet is ready.',
    rest: state.updateFailed
      ? 'Reload Ratchet to try again.'
      : ticketReviewed === false
        ? 'Reload Ratchet when you finish this ticket.'
        : null,
    note: null,
    action: 'update',
    announce: null,
  };
}

// `ticketReviewed` is null when no ticket is current, else whether it has been reviewed.
export function shellNotices(state: NoticeState, ticketReviewed: boolean | null): Notice[] {
  const withNano = state.onDevice.availability === 'available';
  const notices = [...criticalNotices(state, withNano), ...cautionNotices(state, withNano)];
  const update = updateNotice(state, ticketReviewed);
  if (update !== null) notices.push(update);
  notices.push(...reprovingNotices(state));
  for (const id of ['unknown-sample', 'empty-handoff', 'handoff'] as const) {
    if (!state.start.includes(id)) continue;
    const copy = START_COPY[id];
    notices.push({
      id,
      tone: 'neutral',
      first: copy.first,
      rest: copy.rest,
      note: null,
      action: copy.dismiss ? 'dismiss' : null,
      announce: null,
    });
  }
  return notices;
}
