// The notice stack's notices (UI-SPEC W2, §9.7, §14 E1 to E3 and E6 to E9; D-25, D-28, D-44), pure:
// critical first (App Check, then storage), then caution (the cloud busy or paused), then neutral
// (an update, then the side panel's withheld site access, then the Workspace's own notices), then
// the transient handoff notice. Each says what happened, what still works and what to do next, in
// fixed words keyed by state: nothing comes from an error's body or message (T-03-23), and the
// judge token arrives as a boolean (T-03-21). The re-proving notices (W18) follow the site-access
// notice, newest first, two at most. Fixture-safe: only types from app/.
import type { FieldGroup } from '@ratchet/router';
import type { ShellView, TeamShell } from '../app/shell-state.ts';
import type { TrustNotice } from '../app/trust-notices.ts';
import { COUNTS_DROPPED, KILL_SWITCH_NOTICE } from '../dashboard/dashboard-text.ts';
import {
  ACCOUNT_SWITCHED,
  membershipLost,
  type NoticeCopy,
  SANDBOX_FAILED,
  SIGNED_IN_ELSEWHERE,
  TEAM_DATA_WAITS,
  TEAM_DENIED,
  TEAM_UNREACHABLE,
} from '../team/team-text.ts';
import { modelDisplayName, plural } from './format.ts';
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
  // The side panel's withheld site access (05-UI-SPEC §14, D-32).
  | 'site-access'
  // A re-proving notice, by its meta key (W18).
  | `notice:${string}`
  // "{n} more notices", the re-proving notices past the first two.
  | 'reproving-more'
  | 'unknown-sample'
  | 'empty-handoff'
  | 'handoff'
  // Phase 4's team notices (04-UI-SPEC §14, §15): T12, T2's missed pickup, T13, E13, E15, E21.
  | 'membership-lost'
  | 'signed-in-elsewhere'
  | 'account-switched'
  | 'team-unreachable'
  | 'team-denied'
  | 'sandbox-failed'
  // The Dashboard's own (04-UI-SPEC D2): the kill switch (D-33) and E20's dropped counts.
  | 'kill-switch'
  | 'counts-dropped';

// reload: "Reload Ratchet" reloads the page; update: "Reload Ratchet" applies the waiting update;
// dismiss: "Dismiss notice"; expand: "{n} more notices" shows the rest; retry: "Try again" (E13,
// E21), "Trying…" while it runs. A notice holds one action at most (§9.7).
export type NoticeAction = 'reload' | 'update' | 'dismiss' | 'expand' | 'retry';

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
  // Said once in the polite live region when the notice appears (§15.4). A critical notice is an
  // alert, which a screen reader speaks as it is inserted, so it asks for nothing more: said again
  // in the assertive region it was heard twice (code review B WR-08).
  announce: 'polite' | null;
  // The term help that follows the first sentence (§9.13).
  help?: GlossaryTerm;
  // The action is under way ("Trying…").
  busy?: boolean;
};

// Which page the stack is on: the team's notices show only where §14 and §15 put them, and a page
// that names no route (Settings) shows none of them.
export type NoticeRoute = 'workspace' | 'team' | 'dashboard';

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
  route?: NoticeRoute;
  // The page's own read of the team's data: refused while the membership stands (E15), or out of
  // reach (E13, as the plane's own load says it).
  teamData?: 'denied' | 'unreachable' | null;
  // This device dropped counts too old to send that the Dashboard hasn't shown yet (E20).
  countsDropped?: boolean;
  // The side panel's site access: 'withheld' when the shell's facts say Chrome didn't give it
  // Ratchet's site, so this panel keeps its own tickets, example bank and trust (§14, D-32). A page
  // passes it only in the panel, on the Workspace and Settings; anywhere else it is left out.
  siteAccess?: 'withheld' | null;
  // The agent dismissed that notice, a choice kept in this panel's own storage.
  siteAccessDismissed?: boolean;
};

// The second sentence of every re-proving notice (W18).
export const REPROVING_REST = 'Until trust is back, the cloud answers and Nano practices.';

// W18: the notices past the first two collapse into "{n} more notices".
export const REPROVING_SHOWN = 2;

// What the agent's own bank actions say when trust restarts after them: W18's first sentence, and
// W10's short {cause} (05-UI-SPEC §12.3 for the import).
const BANK_ACTION = {
  'bank-cleared': {
    sentence: 'You cleared the example bank, so Ratchet is re-proving Nano on this device (n=0).',
    cause: 'the example bank was cleared',
  },
  'bank-imported': {
    sentence: 'You imported an example bank, so Ratchet is re-proving Nano on this device (n=0).',
    cause: 'the example bank was imported',
  },
} as const;
const UNKNOWN = 'unknown';

// "a", "a and b", "a, b and c".
function joined(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

const named = (value: string | undefined): value is string =>
  value !== undefined && value !== UNKNOWN;

function chromeUpdated(major: string | undefined): string {
  return named(major) ? `Chrome updated to ${major}` : 'Chrome updated';
}

function instructionsChanged(groups: readonly FieldGroup[]): string {
  return `Ratchet’s ${joined(groups)} instructions changed`;
}

// The cloud model's display name, or none for a model Ratchet has no name for (§17.4): never its ID.
function modelName(id: string | undefined): string | null {
  if (id === undefined) return null;
  const name = modelDisplayName(id);
  return name === modelDisplayName('') ? null : name;
}

// W18's short forms, one per changed part, in the parts' fixed order: what W10's {cause} and the
// joined sentence say. For a group, only the instructions that group's trust restarted for.
function causes(notice: TrustNotice, group?: FieldGroup): string[] {
  const said: string[] = [];
  for (const part of notice.changed) {
    if (part === 'chromeMajor') said.push(chromeUpdated(notice.values.chromeMajor));
    else if (part === 'browserBrand') {
      const brand = notice.values.browserBrand;
      said.push(named(brand) ? `the browser changed to ${brand}` : 'the browser changed');
    } else if (part === 'teacherModelId') said.push('the cloud model changed');
    else {
      const groups = (notice.values.instructions ?? []).filter(
        (changed) => group === undefined || changed === group,
      );
      if (groups.length > 0) said.push(instructionsChanged(groups));
    }
  }
  return said;
}

// W18's first sentence for one reset: each cause in its own words, or several joined.
export function reprovingSentence(notice: TrustNotice): string {
  if (notice.cause !== 'version') return BANK_ACTION[notice.cause].sentence;
  const [only, ...others] = notice.changed;
  if (only === undefined || others.length > 0) {
    return `${capitalized(joined(causes(notice)))}, so Ratchet is re-proving Nano on this device (n=0).`;
  }
  switch (only) {
    case 'chromeMajor':
      return `${chromeUpdated(notice.values.chromeMajor)}, so Ratchet is re-proving Nano on this device (n=0).`;
    case 'browserBrand': {
      const brand = notice.values.browserBrand;
      const which = named(brand) ? ` (${brand})` : '';
      return `This is a different browser${which}, so Ratchet is re-proving Nano here (n=0).`;
    }
    case 'teacherModelId': {
      const name = modelName(notice.values.teacherModelId);
      const to = name === null ? '' : ` to ${name}`;
      return `The cloud model changed${to}, so Ratchet is re-proving Nano against it (n=0).`;
    }
    case 'groupHash': {
      const groups = notice.values.instructions ?? notice.groups;
      const tasks = groups.length === 1 ? 'that task' : 'those tasks';
      return `${instructionsChanged(groups)}, so Ratchet is re-proving Nano for ${tasks} (n=0).`;
    }
  }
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
// cleared" or "imported"), from the newest notice that names the group; null with none.
export function resetCause(notices: readonly TrustNotice[], group: FieldGroup): string | null {
  const latest = newestFirst(notices).find((notice) => notice.groups.includes(group));
  if (latest === undefined) return null;
  if (latest.cause !== 'version') return BANK_ACTION[latest.cause].cause;
  const said = causes(latest, group);
  return said.length === 0 ? null : joined(said);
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
  return { id, tone: 'critical', first, rest, note, action: 'reload', announce: null };
}

// The pages that read the team's data: Team and the Dashboard.
const readsTeamData = (state: NoticeState) => state.route === 'team' || state.route === 'dashboard';

// The critical notices: App Check (E1, then D-44's offline boot), storage (E7 to E9), then a
// Workspace that failed to start (E12's words). On Team and the Dashboard, E1 says the team's data
// waits too (E14).
function criticalNotices(state: NoticeState, withNano: boolean): Notice[] {
  const notices: Notice[] = [];
  if (state.cloud.appCheckBlocked) {
    const waits = readsTeamData(state) ? `${TEAM_DATA_WAITS} ` : '';
    notices.push(
      critical(
        'app-check',
        'Cloud blocked by App Check.',
        withNano
          ? `${waits}On-device answers still work. Reload Ratchet to retry.`
          : `${waits}Tickets wait on this device. Reload Ratchet to retry.`,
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
// update never interrupts a ticket (D-25, APP-01). The replay lab, which keeps no tickets, shows the
// same notice once it is opened from its strip (05-UI-SPEC §11 L3).
export function updateNotice(
  state: Pick<NoticeState, 'updateReady' | 'updateOpened' | 'updateFailed'>,
  ticketReviewed: boolean | null,
): Notice | null {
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

// The state a page passes from the shell bridge's hostPermission fact. Only the shell's own report
// of false is the withheld state: null, before its facts arrive or outside the panel, says nothing,
// and true is the normal, shared case (D-32).
export function siteAccessOf(hostPermission: boolean | null): 'withheld' | null {
  return hostPermission === false ? 'withheld' : null;
}

// §14, D-32: the shell measured Chrome's site access when this panel loaded, and Ratchet's site was
// withheld, so the panel's tickets, example bank and trust are its own. Neutral, because it is a
// setting, not a fault; one action, "Dismiss notice", which the page keeps in the panel's own
// storage. The steps say to reopen the panel, because the shell measures only at load.
function siteAccessNotice(state: NoticeState): Notice | null {
  if (state.siteAccess !== 'withheld' || state.siteAccessDismissed === true) return null;
  return {
    id: 'site-access',
    tone: 'neutral',
    first: 'This panel keeps its own tickets, example bank and trust.',
    rest: 'Chrome’s site access for Ratchet is off, so the panel is kept apart from Ratchet in your tabs. To share them, open Chrome’s extensions page, choose Details under Ratchet and allow its site access, then close and reopen this panel.',
    note: null,
    action: 'dismiss',
    announce: null,
    help: 'Site access',
  };
}

function teamNotice(
  id: NoticeId,
  tone: NoticeTone,
  copy: NoticeCopy,
  action: NoticeAction,
  busy?: boolean,
): Notice {
  return {
    id,
    tone,
    first: copy.first,
    rest: copy.rest,
    note: null,
    action,
    announce: 'polite',
    ...(busy === undefined ? {} : { busy }),
  };
}

// E21, then E13: the sandbox that couldn't start, and the team's data out of reach. Team and the
// Dashboard only: the Workspace never needs a session (§15).
function teamCautionNotices(state: NoticeState, team: TeamShell): Notice[] {
  if (!readsTeamData(state)) return [];
  const notices: Notice[] = [];
  if (team.sandboxFailed) {
    notices.push(teamNotice('sandbox-failed', 'caution', SANDBOX_FAILED, 'retry', team.retrying));
  } else if (team.unreachable || state.teamData === 'unreachable') {
    notices.push(
      teamNotice('team-unreachable', 'caution', TEAM_UNREACHABLE, 'retry', team.retrying),
    );
  }
  return notices;
}

// The neutral team notices: E15 (Team and the Dashboard), T12 (and the Workspace), T13 (Team),
// then T2's missed pickup (Team, in the side panel, where its link was).
function teamNeutralNotices(state: NoticeState, team: TeamShell): Notice[] {
  const notices: Notice[] = [];
  if (state.route === undefined) return notices;
  // E15 is a refusal while App Check is fine (§15): a refused or stuck App Check makes Firestore
  // refuse too, and E14 or D-44 already says why, so a valid member never reads lost access.
  if (
    readsTeamData(state) &&
    state.teamData === 'denied' &&
    !state.cloud.appCheckBlocked &&
    !state.appCheckStuck &&
    team.lost === null &&
    !team.sandboxFailed
  ) {
    notices.push(teamNotice('team-denied', 'neutral', TEAM_DENIED, 'reload'));
  }
  if (team.lost !== null) {
    notices.push(
      teamNotice('membership-lost', 'neutral', membershipLost(team.lost.name), 'dismiss'),
    );
  }
  if (state.route === 'team' && team.switched) {
    notices.push(teamNotice('account-switched', 'neutral', ACCOUNT_SWITCHED, 'dismiss'));
  }
  if (state.route === 'team' && team.signedInElsewhere) {
    notices.push(teamNotice('signed-in-elsewhere', 'neutral', SIGNED_IN_ELSEWHERE, 'reload'));
  }
  return notices;
}

// The Dashboard's caution notice while the kill switch is on (D-33, D2). The shell says the change
// itself in the polite region, once each way, so the notice asks for no announcement of its own.
function killSwitchNotice(state: NoticeState): Notice | null {
  if (state.route !== 'dashboard' || state.killSwitch !== true) return null;
  return {
    id: 'kill-switch',
    tone: 'caution',
    ...KILL_SWITCH_NOTICE,
    note: null,
    action: null,
    announce: null,
  };
}

// E20 on the Dashboard: counts more than 29 days old were dropped (D-18), shown once and dismissable.
function countsDroppedNotice(state: NoticeState): Notice | null {
  if (state.route !== 'dashboard' || state.countsDropped !== true) return null;
  return {
    id: 'counts-dropped',
    tone: 'neutral',
    ...COUNTS_DROPPED,
    note: null,
    action: 'dismiss',
    announce: 'polite',
  };
}

// `ticketReviewed` is null when no ticket is current, else whether it has been reviewed. On the
// Dashboard the order is D2's: critical, then caution (E21 or E13, then the kill switch), then
// neutral (E15, T12, then E20). The neutral group goes on with the update, the panel's site access
// (§14), then the re-proving notices.
export function shellNotices(state: NoticeState, ticketReviewed: boolean | null): Notice[] {
  const withNano = state.onDevice.availability === 'available';
  const team = state.team;
  const notices = [...criticalNotices(state, withNano), ...cautionNotices(state, withNano)];
  if (team !== undefined) notices.push(...teamCautionNotices(state, team));
  const kill = killSwitchNotice(state);
  if (kill !== null) notices.push(kill);
  if (team !== undefined) notices.push(...teamNeutralNotices(state, team));
  const dropped = countsDroppedNotice(state);
  if (dropped !== null) notices.push(dropped);
  const update = updateNotice(state, ticketReviewed);
  if (update !== null) notices.push(update);
  const siteAccess = siteAccessNotice(state);
  if (siteAccess !== null) notices.push(siteAccess);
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
