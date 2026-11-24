// The privacy page's inventory as data (04-UI-SPEC §13 P2; D-38, PRIV-01), pure: what Ratchet keeps,
// where, who can read it and how long it stays, grouped from this device outward. Every sentence the
// table prints is here, so the copy review reads this file and Node tests pin each string. Shipped
// strings use typographic quotes. Each rests on what the code and the providers do: the rows on this
// device on the stores in adapters/ and the retention in app/runtime.ts (the 500-ticket cap), the
// Firestore rows on firestore.rules and team/team-service.ts (the 7-day invite), the Gemini row on
// the Gemini API usage policies page, and the account rows on Firebase Authentication.
import type { AuthKind } from '../team/auth-session.ts';
import { formatCount, plural } from '../workspace/format.ts';
import type { DeviceCounts } from './device-counts.ts';

// {copyDate} (04-UI-SPEC §18.4): the day the copy was last reviewed, set in plan 04-06's sweep. Change
// it when the page's words change.
export const COPY_DATE = { iso: '2026-11-24', text: 'Nov 24, 2026' } as const;

export type PlaceId = 'on-this-device' | 'firestore' | 'gemini' | 'account';

// The "now" line a row may carry: which of this browser's own counts it shows.
export type LiveCount = 'examples' | 'tickets' | 'checks' | 'waiting';

export type InventoryRow = {
  id: string;
  // The row's title: its name (printed in 600), then the rest as written.
  what: readonly [lead: string, rest: string];
  live?: LiveCount;
  where: string;
  who: string;
  how: string;
  // A link after the how-long words, to another part of this page.
  link?: { text: string; href: string };
};

export type InventoryGroup = {
  id: PlaceId;
  title: string;
  // The receipt's dots head the places the text itself goes: this device, and Google's cloud.
  dot: 'device' | 'cloud' | null;
  note: string;
  rows: readonly InventoryRow[];
  // A note row after the rows (the on-device AI, which stores nothing of its own).
  aside?: string;
};

// A row's words as one string, as the spec writes it.
export function whatOf(row: InventoryRow): string {
  return `${row.what[0]}${row.what[1]}`;
}

const THIS_BROWSER = 'This browser';
const ANYONE_ON_THIS_PROFILE = 'Anyone using this browser profile';
const FIRESTORE = 'Firestore';
const AUTH = 'Firebase Authentication';

export const INVENTORY: readonly InventoryGroup[] = [
  {
    id: 'on-this-device',
    title: 'On this device',
    dot: 'device',
    note: 'This browser’s storage for ratchet-hybrid-ai.web.app. Side panels and tabs on this computer share it.',
    rows: [
      {
        id: 'example-bank',
        what: ['Example bank', ': reviewed tickets’ text and final answers'],
        live: 'examples',
        where: THIS_BROWSER,
        who: ANYONE_ON_THIS_PROFILE,
        how: 'Until you clear the example bank in Settings, or choose to clear it when you sign out. Excluding an example stops Nano using it, but keeps it until the bank is cleared.',
      },
      {
        id: 'recent-tickets',
        what: ['Recent tickets', ': text, answers and drafts'],
        live: 'tickets',
        where: THIS_BROWSER,
        who: ANYONE_ON_THIS_PROFILE,
        how: 'Ticket and draft text is removed once a ticket is reviewed and no longer open. A ticket nobody reviews keeps its text until you clear this site’s data in Chrome. Answers stay, including names and order numbers read from the ticket; Ratchet keeps up to 500 tickets and removes the oldest reviewed ones beyond that.',
      },
      {
        id: 'trust-record',
        what: ['Trust record', ': how often Nano matched your final answers'],
        where: THIS_BROWSER,
        who: ANYONE_ON_THIS_PROFILE,
        how: 'Until you clear the example bank, which deletes the current record. When the model, Ratchet’s instructions or Chrome change, Ratchet starts a new record; older records stay in this browser, even after a clear.',
      },
      {
        id: 'queued-checks',
        what: ['Queued checks', ': ticket text waiting for a cloud check'],
        live: 'checks',
        where: THIS_BROWSER,
        who: ANYONE_ON_THIS_PROFILE,
        how: 'Until the check runs, usually as soon as you’re online.',
      },
      {
        id: 'counts-waiting',
        what: ['Counts waiting to send to your team', ''],
        live: 'waiting',
        where: THIS_BROWSER,
        who: ANYONE_ON_THIS_PROFILE,
        how: 'Until they’re sent, usually within a minute when you’re online.',
      },
      {
        id: 'sign-in-session',
        what: [
          'Your sign-in session',
          ': an account ID and, with Google sign-in, your name, email and photo link',
        ],
        where: THIS_BROWSER,
        who: ANYONE_ON_THIS_PROFILE,
        how: 'Until you sign out. An anonymous session stays until you clear this site’s data in Chrome.',
      },
      {
        id: 'settings',
        what: ['Settings', ', including a judge token if you added one'],
        where: THIS_BROWSER,
        who: ANYONE_ON_THIS_PROFILE,
        how: 'Until you change them or clear this site’s data in Chrome.',
      },
    ],
    aside:
      'On-device AI: Gemini Nano runs inside Chrome on this computer, and answers on the device are made there. The same ticket can still go to the cloud for a double-check, an urgency check or a draft, and its receipt says so each time.',
  },
  {
    id: 'firestore',
    title: 'In your team’s Firestore',
    dot: null,
    note: 'Cloud Firestore in Google Cloud’s US multi-region, through Firebase. Every visitor has a team here: until you create or join one, it’s your own sandbox, and your reviewed tickets’ counts go there. Ticket text and answers are never stored here.',
    rows: [
      {
        id: 'team-name',
        what: ['Team name', ''],
        where: FIRESTORE,
        who: 'Your team’s members, and anyone signed in with Google who has an invite code',
        how: 'As long as the team exists. Ratchet can’t delete a team yet.',
      },
      {
        id: 'member-records',
        what: [
          'Member records',
          ': each member’s chosen name, role and joined date, and the invite code each agent joined with',
        ],
        where: FIRESTORE,
        who: 'Your team’s members, agents included',
        how: 'Until the member leaves or the lead removes them.',
      },
      {
        id: 'invite-codes',
        what: ['Invite codes', ', with the team name'],
        where: FIRESTORE,
        who: 'The lead; your team’s members, because each agent’s record shows the code they joined with; and anyone signed in with Google who has the code',
        how: 'Until the lead deletes it. A code stops working 7 days after it’s created.',
      },
      {
        id: 'team-policy',
        what: ['Team policy', ': trust needed, cloud double-checks and the basis'],
        where: FIRESTORE,
        who: 'Your team’s members',
        how: 'Until the lead changes it or goes back to Ratchet’s defaults.',
      },
      {
        id: 'hourly-counts',
        what: [
          'Hourly counts',
          ': numbers only, like tickets reviewed, answered on device and time to category',
        ],
        where: FIRESTORE,
        who: 'Your team’s members; in a sandbox, only you',
        how: 'Kept with the team. Ratchet can’t delete them yet.',
      },
      {
        id: 'random-ids',
        what: [
          'Random IDs',
          ' for your account and for each browser that sends counts, not your email',
        ],
        where: FIRESTORE,
        who: 'You and your team’s members, and anyone signed in with Google who has an invite code you created, because the code records who created it',
        how: 'Kept with the team. Ratchet can’t delete them yet.',
      },
    ],
  },
  {
    id: 'gemini',
    title: 'Sent to Google’s Gemini API',
    dot: 'cloud',
    note: 'Through Firebase AI Logic, on the paid tier.',
    rows: [
      {
        id: 'ticket-text',
        what: [
          'Ticket text and Ratchet’s instructions',
          ', when an answer, a double-check, an urgency check or a draft runs in the cloud. The answer’s receipt says each time.',
        ],
        where: 'Google’s Gemini API',
        who: 'Google',
        how: 'Up to 55 days, to detect abuse and for legal requirements. On the paid tier, it isn’t used to improve Google’s products.',
        link: { text: 'Google’s terms, below', href: '#google-terms' },
      },
    ],
  },
  {
    id: 'account',
    title: 'Your account',
    dot: null,
    note: 'Firebase Authentication, run by Google.',
    rows: [
      {
        id: 'anonymous-id',
        what: ['An anonymous account ID', ', made when you first open the Workspace'],
        where: AUTH,
        who: 'Google, for Ratchet',
        how: 'Kept by Firebase Authentication. Ratchet can’t delete accounts yet.',
      },
      {
        id: 'google-profile',
        what: [
          'With Google sign-in',
          ': your Google account’s name, email, photo link and account ID',
        ],
        where: `${AUTH}, not ${FIRESTORE}`,
        who: 'Google, for Ratchet. Ratchet reads your name only to suggest the name your team sees.',
        how: 'As long as your Ratchet account exists. Ratchet can’t delete accounts yet.',
      },
    ],
  },
];

// What the sign-in session row says for a visitor whose session is known (§19 E15 "partial"): each
// form is a half of the spec's one cell, "an account ID and, with Google sign-in, your name, email
// and photo link" kept "until you sign out. An anonymous session stays until you clear this site's
// data in Chrome", so a visitor reads their own case and nothing new is claimed.
const SIGN_IN_SESSION: Readonly<Record<AuthKind, Pick<InventoryRow, 'what' | 'how'>>> = {
  anonymous: {
    what: ['Your sign-in session', ': an account ID'],
    how: 'An anonymous session stays until you clear this site’s data in Chrome.',
  },
  google: {
    what: ['Your sign-in session', ': an account ID, your name, email and photo link'],
    how: 'Until you sign out.',
  },
};

// The inventory for the visitor's own case (§19 E15 "partial"): the table is static and always has
// every row, so nothing is left out. A Google visitor's account group opens with the Google account,
// an anonymous one's with the anonymous ID, and the sign-in session row speaks to that case. With
// no session known (a browser that never ran the Workspace, or storage that can't be read) the
// spec's rows stand as written.
export function inventoryFor(kind: AuthKind | null): readonly InventoryGroup[] {
  if (kind === null) return INVENTORY;
  return INVENTORY.map((group) => {
    if (group.id === 'on-this-device') {
      return {
        ...group,
        rows: group.rows.map((row) =>
          row.id === 'sign-in-session' ? { ...row, ...SIGN_IN_SESSION[kind] } : row,
        ),
      };
    }
    if (group.id === 'account' && kind === 'google') {
      return {
        ...group,
        rows: [...group.rows].sort(
          (a, b) => Number(b.id === 'google-profile') - Number(a.id === 'google-profile'),
        ),
      };
    }
    return group;
  });
}

// The words of a live count (§13 P2, §18.5): a count of 0 reads "none yet", and a count that
// couldn't be read reads "not available right now" while the rest of the row stands.
export const NONE_YET = 'none yet';
export const NOT_AVAILABLE = 'not available right now';
export const LATER_UPDATES = 'later updates waiting now';

export function liveText(live: LiveCount, counts: DeviceCounts): string {
  switch (live) {
    case 'examples':
      return counted(counts.examples, (n) => `${plural(n, 'example', 'examples')} now`);
    case 'tickets':
      return counted(counts.tickets, (n) => `${plural(n, 'ticket', 'tickets')} now`);
    case 'checks':
      return counted(counts.checks, (n) => `${formatCount(n)} waiting now`);
    case 'waiting': {
      const { waiting } = counts;
      if (waiting === null) return NOT_AVAILABLE;
      if (waiting.reviewed > 0) return `${formatCount(waiting.reviewed)} waiting now`;
      // Only later updates to counts already sent are waiting: not "none yet", and not a ticket count.
      return waiting.onlyLaterUpdates ? LATER_UPDATES : NONE_YET;
    }
  }
}

function counted(n: number | null, say: (n: number) => string): string {
  if (n === null) return NOT_AVAILABLE;
  return n === 0 ? NONE_YET : say(n);
}
