// The team page's words (04-UI-SPEC §12, §15, §18), pure: every sentence the Team page prints comes
// from here, from its inputs, so the copy review reads one file and Node tests pin each string.
// Names arrive as data and are inserted by the components as text nodes, never as markup. Shipped
// strings use typographic quotes.
import { plural } from '../workspace/format.ts';
import { formatInviteCode } from './invite-code.ts';

// {date}: "Nov 22", with the year when it isn't this year (§18.4).
const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const DATE_YEAR = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
// {expiry}: "Nov 29, 10:42 AM", with the year when it isn't this year.
const EXPIRY = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const EXPIRY_YEAR = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
// Newer ICU data puts a narrow no-break space before AM and PM; one plain space everywhere.
const SPACES = /[  ]/g;

const sameYear = (at: number, now: number) =>
  new Date(at).getFullYear() === new Date(now).getFullYear();

export function formatDate(at: number, now: number): string {
  return (sameYear(at, now) ? DATE : DATE_YEAR).format(new Date(at)).replace(SPACES, ' ');
}

export function formatExpiry(at: number, now: number): string {
  return (sameYear(at, now) ? EXPIRY : EXPIRY_YEAR).format(new Date(at)).replace(SPACES, ' ');
}

// T1 -------------------------------------------------------------------------------------------

export const TEAM_TITLE = 'Team';
export const STARTING_SANDBOX = 'Starting your sandbox…';
// Offline before any session: the sign-in waits for the connection (D-01).
export const SANDBOX_WAITS_ONLINE = 'Ratchet starts your sandbox once you’re online.';
export const OPEN_DASHBOARD = 'Open the dashboard';
export const LEAD_CANT_LEAVE = 'A lead can’t leave or hand over a team yet.';

// The team header's line under the name.
export function roleLine(role: 'lead' | 'agent', since: number, now: number): string {
  return role === 'lead'
    ? `You’re the lead · created ${formatDate(since, now)}`
    : `You’re an agent · joined ${formatDate(since, now)}`;
}

// T2 -------------------------------------------------------------------------------------------

export const ACCOUNT_TITLE = 'Your account';
export const NO_SESSION_SIGN_IN = 'Sign-in with Google is available once your sandbox starts.';
export const ANONYMOUS_BODY =
  'You’re using Ratchet without an account. This device keeps its examples and trust either way.';
export const ANONYMOUS_HELPER_TAB =
  'Signing in keeps this sandbox and lets you create or join a team. Google shares your name, email, photo link and account ID with Firebase Authentication; your team sees only the name you choose.';
export const SIGN_IN_WITH_GOOGLE = 'Sign in with Google';
export const SIGNING_IN = 'Signing in…';

// T2 in the side panel, which can't show Google's popup (D-04): a link to a tab instead.
export const ANONYMOUS_HELPER_PANEL =
  'Chrome’s side panel can’t show Google’s sign-in window, so sign-in opens in a tab. This panel picks it up by itself.';
export const SIGN_IN_IN_NEW_TAB = 'Sign in with Google in a new tab';
export const OPENS_IN_NEW_TAB = ' (opens in a new tab)';
export const WAITING_OTHER_TAB = 'Waiting for sign-in in the other tab…';
// The tab the panel opened (?signin=1).
export const SIGN_IN_HERE =
  'Sign in here, then go back to the side panel. It picks up your sign-in by itself.';
export const SIGNED_IN_CLOSE_TAB =
  'Signed in. You can close this tab and go back to the side panel.';
export const DONE_CLOSE_TAB =
  'Done. You can close this tab and go back to the side panel. It updates by itself.';

export function signedInLine(displayName: string | null): string {
  return displayName === null || displayName.trim() === ''
    ? 'Signed in with Google.'
    : `Signed in with Google as ${displayName}.`;
}

export function sandboxWhileInTeam(team: string): string {
  return `Your sandbox: while you’re in ${team}, Ratchet counts your tickets there. Your sandbox keeps its earlier counts.`;
}

// T3 -------------------------------------------------------------------------------------------

export const CHOOSER_LEGEND = 'Create or join a team';
export const CREATE_CARD = {
  title: 'Create a team',
  description:
    'For team leads. Invite agents with a code, see your team’s counts on the dashboard and set its policy.',
} as const;
export const JOIN_CARD = {
  title: 'Join a team',
  description: 'For agents. Use the invite code or link your lead sent you.',
} as const;

// A task's "Next: …" line, re-signed after each step. The confirm step has none: its question, "Join
// {team}?", already heads the panel and says what the step is (04-UI-SPEC Amendment 2).
export const NEXT = {
  signIn: 'Next: sign in with Google',
  name: 'Next: name your team',
  code: 'Next: enter the invite code',
} as const;

export const SIGN_IN_TO_CREATE = 'Sign in with Google to create a team.';
export const SIGN_IN_TO_JOIN =
  'Sign in with Google to see the team and join. Ratchet checks the code after you sign in.';

// T4 -------------------------------------------------------------------------------------------

export const TEAM_NAME_LABEL = 'Team name';
export const TEAM_NAME_HELPER = 'Your team and anyone with an invite code see this name.';
export const MEMBER_NAME_LABEL = 'Name your team sees';
export const MEMBER_NAME_HELPER =
  'Kept only in your own member record. Team data doesn’t include your email.';
export const CREATE_TEAM = 'Create team';
export const CREATING = 'Creating…';
export const ENTER_TEAM_NAME = 'Enter a team name.';
export const ENTER_MEMBER_NAME = 'Enter the name your team sees.';

export function teamReady(team: string): string {
  return `${team} is ready. You’re its lead.`;
}

// TextField's counter (§9): from 10 characters below the limit.
export function counterLine(length: number, max: number): string | null {
  return length >= max - 10 ? `${length} of ${max}` : null;
}

// T5 -------------------------------------------------------------------------------------------

export const INVITE_CODE_LABEL = 'Invite code';
export const FIND_TEAM = 'Find team';
export const FINDING = 'Finding…';
export const CODE_SHAPE = 'Invite codes have 16 letters and numbers, like 7K3M-9QX2-WD4R-JH8N.';
export const JOIN_TEAM = 'Join team';
export const JOINING = 'Joining…';
export const KEEP_SANDBOX = 'Keep my sandbox';
export const CODE_NOT_FOUND =
  'No team uses this code. Check it with your lead; it may have been revoked.';
export const INVITE_STOPPED = 'This invite stopped working. Ask your lead for a new one.';

// "Reads as 7K3M-9QX2-WD4R-JH8N": the code as Ratchet will look it up.
export function readsAs(normalized: string): string {
  return `Reads as ${normalized.length === 16 ? formatInviteCode(normalized) : normalized}`;
}

export function joinQuestion(teamName: string): string {
  return `Join ${teamName}?`;
}

export function joinBody(teamName: string): string {
  return `Your reviewed tickets will count in ${teamName}’s dashboard instead of your sandbox. The team sees the name you choose, not your tickets.`;
}

export function joined(team: string): string {
  return `You joined ${team}. Your reviewed tickets count there from now on.`;
}

export function inviteExpired(expiredAt: number, now: number): string {
  return `This invite expired on ${formatDate(expiredAt, now)}. Ask your lead for a new one.`;
}

export function alreadyIn(team: string): string {
  return `You’re already in ${team}.`;
}

export function inviteToAnotherTeam(role: 'lead' | 'agent', team: string): string {
  return role === 'agent'
    ? `You opened an invite to another team. Leave ${team} before joining another.`
    : `You opened an invite to another team. You lead ${team}, and a lead can’t leave or hand over a team yet, so you can’t join another.`;
}

// T6 -------------------------------------------------------------------------------------------

export const INVITE_TITLE = 'Invite agents';
export const NO_INVITE = 'Agents join with a code you share. Each code works for 7 days.';
export const CREATE_INVITE = 'Create invite';
export const CREATE_NEW_INVITE = 'Create a new invite';
export const NEW_INVITE_HELPER =
  'The current code keeps working until it expires or you revoke it.';
export const COPY_CODE = 'Copy code';
export const COPY_LINK = 'Copy link';
// Their accessible names (§16).
export const COPY_CODE_NAME = 'Copy invite code';
export const COPY_LINK_NAME = 'Copy invite link';
export const COPIED = 'Copied';

export function inviteExpiry(expiresAt: number, now: number): string {
  return `Expires ${formatExpiry(expiresAt, now)}. Works for any number of agents until then. Agents sign in with Google to join.`;
}

// A failed clipboard write selects the code instead (03's clipboard fallback).
export function copyByHand(mac: boolean): string {
  return `Press ${mac ? '⌘C' : 'Ctrl+C'} to copy it.`;
}

// T10 ------------------------------------------------------------------------------------------

// The page's last line, with the link to the privacy page (04-06's sweep; 04-UI-SPEC §7.2 says the
// Team page links to it and places no link). It says what this page's data holds, in the privacy
// page's own words, and where to read the rest.
export const PRIVACY_NOTE =
  'Your team’s data holds names, roles, invite codes, the team policy and counts, never ticket text.';
export const PRIVACY_LINK = 'What Ratchet stores where';

export const SANDBOX_TITLE = 'Your sandbox';
export const SANDBOX_BODY =
  'Until you create or join a team, Ratchet counts your reviewed tickets in your own sandbox. Only you can see them, and you can try the dashboard and team policy there.';

// E18 ------------------------------------------------------------------------------------------

export type TeamAction =
  | { kind: 'create-team' }
  | { kind: 'create-invite' }
  | { kind: 'revoke-invite' }
  | { kind: 'delete-invite' }
  | { kind: 'remove'; name: string }
  | { kind: 'join'; team: string }
  | { kind: 'leave'; team: string }
  | { kind: 'sign-out' };

function actionWords(action: TeamAction): string {
  switch (action.kind) {
    case 'create-team':
      return 'create the team';
    case 'create-invite':
      return 'create the invite';
    case 'revoke-invite':
      return 'revoke the invite';
    case 'delete-invite':
      return 'delete the invite';
    case 'remove':
      return `remove ${action.name}`;
    case 'join':
      return `join ${action.team}`;
    case 'leave':
      return `leave ${action.team}`;
    case 'sign-out':
      return 'sign you out';
  }
}

// What the page knows when an action fails: the browser's connectivity, and whether the shell has
// seen App Check refuse this page (Firestore reports that refusal as permission-denied too).
export type FailureContext = { online: boolean; appCheckBlocked: boolean };

// E18's {cause}, from the failure's code and the page's context alone, never a message.
export function actionCause(code: string, context: FailureContext): string {
  if (!context.online) return 'you’re offline';
  if (context.appCheckBlocked || code.startsWith('appCheck/')) {
    return 'App Check blocked the request';
  }
  if (code === 'permission-denied') return 'you don’t have permission for this anymore';
  return 'the request failed';
}

export function actionFailed(action: TeamAction, code: string, context: FailureContext): string {
  return `Ratchet couldn’t ${actionWords(action)}: ${actionCause(code, context)}. Nothing changed.`;
}

export const TRY_AGAIN = 'Try again';
export const TRYING = 'Trying…';

// E16, under the Google button: why the sign-in didn't finish, from Auth's code alone.
const SIGN_IN_FAILED: Readonly<Record<string, string>> = {
  'auth/popup-closed-by-user': 'Sign-in didn’t finish because the Google window closed. Try again.',
  'auth/cancelled-popup-request':
    'Sign-in didn’t finish because the Google window closed. Try again.',
  'auth/popup-blocked':
    'Chrome blocked the Google sign-in window. Allow pop-ups for this site, then try again.',
  'auth/network-request-failed':
    'Ratchet couldn’t reach Google. Check your connection, then try again.',
  'auth/too-many-requests':
    'Google is limiting sign-in attempts from this network. Try again in a few minutes.',
};

export function signInFailed(code: string, online: boolean): string {
  if (!online) return 'Sign-in needs a connection.';
  return SIGN_IN_FAILED[code] ?? 'Sign-in didn’t work. Try again, or reload Ratchet.';
}

// T7 -------------------------------------------------------------------------------------------

export const INVITES_TITLE = 'Invites';
export const NO_INVITES = 'No invites yet.';
export const REVOKE_INVITE = 'Revoke invite';
export const KEEP_INVITE = 'Keep invite';
export const DELETE_INVITE = 'Delete invite';
export const EXPIRED_TAG = 'Expired';
export const REVOKED_TAG = 'Revoked';
export const REMOVED_TAG = 'Removed';

// A row's facts: "created Nov 22 · expires Nov 29, 10:42 AM", or "created … · expired Nov 21".
export function inviteFacts(invite: { createdAt: number; expiresAt: number }, now: number): string {
  const created = `created ${formatDate(invite.createdAt, now)}`;
  return now >= invite.expiresAt
    ? `${created} · expired ${formatDate(invite.expiresAt, now)}`
    : `${created} · expires ${formatExpiry(invite.expiresAt, now)}`;
}

export function revokeQuestion(code: string): string {
  return `Revoke ${code}? Agents who haven’t joined yet can’t use it. Agents who already joined stay.`;
}

export function revokeName(code: string): string {
  return `Revoke invite ${code}`;
}

export function deleteName(code: string): string {
  return `Delete invite ${code}`;
}

// The status sentences said politely after a confirmed revocation or removal (§16).
export function revokedStatus(code: string): string {
  return `Invite ${code} revoked.`;
}

export function removedStatus(name: string): string {
  return `${name} removed.`;
}

// T8 -------------------------------------------------------------------------------------------

export const MEMBERS_TITLE = 'Members';
export const ONLY_LEAD_MANAGES = 'Only the lead can add or remove members.';
export const REMOVE_MEMBER = 'Remove member';
export const KEEP_MEMBER = 'Keep member';
export const ALSO_REVOKE_HELPER =
  'Otherwise they could rejoin with it until it expires. Agents who haven’t joined yet can’t use it either.';

export function membersLine(count: number): string {
  return `${plural(count, 'member', 'members')}, including you.`;
}

export function memberName(name: string, you: boolean): string {
  return you ? `${name} (you)` : name;
}

export function roleTag(role: 'lead' | 'agent'): string {
  return role === 'lead' ? 'Lead' : 'Agent';
}

export function joinedOn(at: number, now: number): string {
  return `joined ${formatDate(at, now)}`;
}

export function removeLabel(name: string): string {
  return `Remove ${name}`;
}

export function removeName(name: string, team: string): string {
  return `Remove ${name} from ${team}`;
}

export function removeQuestion(name: string, team: string): string {
  return `Remove ${name} from ${team}? Their counts so far stay with the team.`;
}

export function alsoRevoke(code: string): string {
  return `Also revoke their invite (${code})`;
}

// T9 -------------------------------------------------------------------------------------------

export const LEAVE_TEAM = 'Leave team';
export const STAY_IN_TEAM = 'Stay in team';

export function leaveLabel(team: string): string {
  return `Leave ${team}`;
}

export function leaveQuestion(team: string): string {
  return `Leave ${team}? Your reviewed tickets will count in your own sandbox. Counts already sent stay with ${team}.`;
}

export function left(team: string): string {
  return `You left ${team}. Ratchet counts your tickets in your own sandbox.`;
}

// T11 ------------------------------------------------------------------------------------------

export const SIGN_OUT = 'Sign out';
export const SIGN_OUT_TITLE = 'Sign out of Ratchet?';
export const KEEP_SIGNED_IN = 'Keep me signed in';
export const SIGNING_OUT = 'Signing out…';
export const ALSO_CLEAR_BANK = 'Also clear this device’s example bank';
export const SIGNED_OUT = 'Signed out. This browser now uses a new sandbox.';
export const BANK_CLEARED = 'Example bank cleared. Trust restarts at n=0.';
// 03 E11, said where the clear was asked for.
export const BANK_CLEAR_FAILED = 'Ratchet couldn’t clear the example bank. Nothing was deleted.';

// {team} for a real team, else "your account".
export function signOutBody(team: string | null): string {
  return `This browser goes back to an anonymous sandbox. Sign in again any time to get back to ${team ?? 'your account'}. Your example bank and trust stay on this device unless you clear them.`;
}

export function clearBankHelper(examples: number): string {
  return `For shared computers. Deletes ${plural(examples, 'example', 'examples')} and restarts trust at n=0.`;
}

export function signOutButton(clearBank: boolean): string {
  return clearBank ? 'Sign out and clear the example bank' : SIGN_OUT;
}

// T12, T13, and the errors on Team and the Dashboard (§15) --------------------------------------

export type NoticeCopy = { first: string; rest: string };

export function membershipLost(team: string): NoticeCopy {
  return {
    first: `You’re no longer in ${team}.`,
    rest: 'Ratchet counts your tickets in your own sandbox.',
  };
}

// T2: the side panel's sign-in tab didn't bring a session back by the time the panel returned.
export const SIGNED_IN_ELSEWHERE: NoticeCopy = {
  first: 'Signed in in another tab?',
  rest: 'Reload Ratchet to pick up your sign-in.',
};

export const ACCOUNT_SWITCHED: NoticeCopy = {
  first: 'This Google account already used Ratchet, so you’re now signed in to that account.',
  rest: 'Counts from before you signed in stay with your earlier sandbox.',
};

// E13.
export const TEAM_UNREACHABLE: NoticeCopy = {
  first: 'Ratchet couldn’t reach your team’s data.',
  rest: 'The Workspace still works, and this device keeps its counts until they can be sent.',
};

// E14: E1 gains this after its first sentence on Team and the Dashboard.
export const TEAM_DATA_WAITS = 'Your team’s data can’t load until then.';

// E15.
export const TEAM_DENIED: NoticeCopy = {
  first: 'Ratchet couldn’t open your team’s data: you don’t have access to it anymore.',
  rest: 'Reload Ratchet.',
};

// E21.
export const SANDBOX_FAILED: NoticeCopy = {
  first: 'Ratchet couldn’t start your sandbox, so team counts can’t load right now.',
  rest: 'The Workspace still works, and this device keeps its counts. Try again in a few minutes.',
};
