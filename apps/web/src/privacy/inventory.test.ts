import { describe, expect, test } from 'vitest';
import { TICKET_CAP } from '../app/runtime.ts';
import { INVITE_TTL_MS } from '../team/team-service.ts';
import type { DeviceCounts } from './device-counts.ts';
import {
  INVENTORY,
  type InventoryGroup,
  type InventoryRow,
  inventoryFor,
  LATER_UPDATES,
  liveText,
  NONE_YET,
  NOT_AVAILABLE,
  whatOf,
} from './inventory.ts';

// The inventory as data (04-UI-SPEC §13 P2; D-38, PRIV-01). The spec's strings are written below as
// the spec has them, with straight apostrophes; the shipped strings use typographic ones
// (team/team-text.ts), so each side is compared after the same normalization.
const plain = (text: string): string => text.replaceAll('’', "'");

type Expected = { what: string; live?: string; where: string; who: string; how: string };

const ON_THIS_DEVICE: Expected[] = [
  {
    what: "Example bank: reviewed tickets' text and final answers",
    live: 'examples',
    where: 'This browser',
    who: 'Anyone using this browser profile',
    how: 'Until you clear the example bank in Settings, or choose to clear it when you sign out. Excluding an example stops Nano using it, but keeps it until the bank is cleared.',
  },
  {
    what: 'Recent tickets: text, answers and drafts',
    live: 'tickets',
    where: 'This browser',
    who: 'Anyone using this browser profile',
    how: "Ticket and draft text is removed once a ticket is reviewed and no longer open. A ticket nobody reviews keeps its text until you clear this site's data in Chrome. Answers stay, including names and order numbers read from the ticket; Ratchet keeps up to 500 tickets and removes the oldest reviewed ones beyond that.",
  },
  {
    what: 'Trust record: how often Nano matched your final answers',
    where: 'This browser',
    who: 'Anyone using this browser profile',
    how: "Until you clear the example bank, which deletes the current record. When the model, Ratchet's instructions or Chrome change, Ratchet starts a new record; older records stay in this browser, even after a clear.",
  },
  {
    what: 'Queued checks: ticket text waiting for a cloud check',
    live: 'checks',
    where: 'This browser',
    who: 'Anyone using this browser profile',
    how: "Until the check runs, usually as soon as you're online.",
  },
  {
    what: 'Counts waiting to send to your team',
    live: 'waiting',
    where: 'This browser',
    who: 'Anyone using this browser profile',
    how: "Until they're sent, usually within a minute when you're online.",
  },
  {
    what: 'Your sign-in session: an account ID and, with Google sign-in, your name, email and photo link',
    where: 'This browser',
    who: 'Anyone using this browser profile',
    how: "Until you sign out. An anonymous session stays until you clear this site's data in Chrome.",
  },
  {
    what: 'Settings, including a judge token if you added one',
    where: 'This browser',
    who: 'Anyone using this browser profile',
    how: "Until you change them or clear this site's data in Chrome.",
  },
];

const IN_FIRESTORE: Expected[] = [
  {
    what: 'Team name',
    where: 'Firestore',
    who: "Your team's members, and anyone signed in with Google who has an invite code",
    how: "As long as the team exists. Ratchet can't delete a team yet.",
  },
  {
    // Amendment A9 (plan 06-01): the code an agent joined with is in a document only that agent
    // and the lead can read, so the member records no longer hold it.
    what: "Member records: each member's chosen name, role and joined date",
    where: 'Firestore',
    // UI-SPEC §13 P2 reads "Your team's members"; the plan's truth says every member, agents
    // included, reads each record (§12 T8), so the row says so (listed for the copy review).
    who: "Your team's members, agents included",
    how: 'Until the member leaves or the lead removes them.',
  },
  {
    what: 'Invite codes, with the team name',
    where: 'Firestore',
    who: 'The lead; each agent, for the code they joined with; and anyone signed in with Google who has the code',
    how: "Until the lead deletes it. A code stops working 7 days after it's created.",
  },
  {
    what: 'Team policy: trust needed, cloud double-checks and the basis',
    where: 'Firestore',
    who: "Your team's members",
    how: "Until the lead changes it or goes back to Ratchet's defaults.",
  },
  {
    what: 'Hourly counts: numbers only, like tickets reviewed, answered on device and time to category',
    where: 'Firestore',
    who: "Your team's members; in a sandbox, only you",
    how: "Kept with the team. Ratchet can't delete them yet.",
  },
  {
    what: 'Random IDs for your account and for each browser that sends counts, not your email',
    where: 'Firestore',
    who: "You and your team's members, and anyone signed in with Google who has an invite code you created, because the code records who created it",
    how: "Kept with the team. Ratchet can't delete them yet.",
  },
];

const IN_GEMINI: Expected[] = [
  {
    what: "Ticket text and Ratchet's instructions, when an answer, a double-check, an urgency check or a draft runs in the cloud. The answer's receipt says each time.",
    where: "Google's Gemini API",
    who: 'Google',
    how: "Up to 55 days, to detect abuse and for legal requirements. On the paid tier, it isn't used to improve Google's products.",
  },
];

const IN_ACCOUNT: Expected[] = [
  {
    what: 'An anonymous account ID, made when you first open the Workspace',
    where: 'Firebase Authentication',
    who: 'Google, for Ratchet',
    how: "Kept by Firebase Authentication. Ratchet can't delete accounts yet.",
  },
  {
    what: "With Google sign-in: your Google account's name, email, photo link and account ID",
    where: 'Firebase Authentication, not Firestore',
    who: 'Google, for Ratchet. Ratchet reads your name only to suggest the name your team sees.',
    how: "As long as your Ratchet account exists. Ratchet can't delete accounts yet.",
  },
];

function shown(row: InventoryRow) {
  return {
    what: plain(whatOf(row)),
    where: plain(row.where),
    who: plain(row.who),
    how: plain(row.how),
  };
}

describe('the inventory: four places, from this device outward (P2, D-38)', () => {
  test('runs this device, your team’s Firestore, Google’s Gemini API, your account', () => {
    expect(INVENTORY.map((group) => group.id)).toEqual([
      'on-this-device',
      'firestore',
      'gemini',
      'account',
    ]);
    expect(INVENTORY.map((group) => plain(group.title))).toEqual([
      'On this device',
      "In your team's Firestore",
      "Sent to Google's Gemini API",
      'Your account',
    ]);
  });

  test('the receipt’s dots head the places the text itself goes: this device and the Gemini API', () => {
    expect(INVENTORY.map((group) => group.dot)).toEqual(['device', null, 'cloud', null]);
  });

  test('each place’s note is the spec’s', () => {
    expect(INVENTORY.map((group) => plain(group.note))).toEqual([
      "This browser's storage for ratchet-hybrid-ai.web.app. Side panels and tabs on this computer share it.",
      "Cloud Firestore in Google Cloud's US multi-region, through Firebase. Every visitor has a team here: until you create or join one, it's your own sandbox, and your reviewed tickets' counts go there. Ticket text and answers are never stored here.",
      'Through Firebase AI Logic, on the paid tier.',
      'Firebase Authentication, run by Google.',
    ]);
  });

  test('the on-device AI note follows the first place’s rows, and no other place has one', () => {
    expect(INVENTORY.map((group) => group.aside !== undefined)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(plain(INVENTORY[0]?.aside ?? '')).toBe(
      'On-device AI: Gemini Nano runs inside Chrome on this computer, and answers on the device are made there. The same ticket can still go to the cloud for a double-check, an urgency check or a draft, and its receipt says so each time.',
    );
  });

  test.each([
    ['On this device', 0, ON_THIS_DEVICE],
    ['In your team’s Firestore', 1, IN_FIRESTORE],
    ['Sent to Google’s Gemini API', 2, IN_GEMINI],
    ['Your account', 3, IN_ACCOUNT],
  ] as const)('%s: every row’s four facts are the spec’s', (_name, index, expected) => {
    const rows = INVENTORY[index]?.rows ?? [];
    expect(rows.map(shown)).toEqual(
      expected.map(({ what, where, who, how }) => ({ what, where, who, how })),
    );
  });

  test('every row has all four facts, each a sentence’s worth of words', () => {
    for (const group of INVENTORY) {
      for (const row of group.rows) {
        for (const fact of [whatOf(row), row.where, row.who, row.how]) {
          expect(fact.trim(), `${group.id}/${row.id}`).not.toBe('');
          expect(fact, `${group.id}/${row.id}`).toBe(fact.trim());
        }
      }
    }
  });

  test('row IDs are unique, so every row can be told apart', () => {
    const ids = INVENTORY.flatMap((group) => group.rows.map((row) => row.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('the live counts are on the four rows the spec gives them to', () => {
    const live = INVENTORY.flatMap((group) => group.rows)
      .filter((row) => row.live !== undefined)
      .map((row) => [row.id, row.live]);
    expect(live).toEqual([
      ['example-bank', 'examples'],
      ['recent-tickets', 'tickets'],
      ['queued-checks', 'checks'],
      ['counts-waiting', 'waiting'],
    ]);
  });
});

describe('the inventory says only what the code does', () => {
  const allWords = (): string[] =>
    INVENTORY.flatMap((group) => [
      group.note,
      group.aside ?? '',
      ...group.rows.flatMap((row) => [whatOf(row), row.where, row.who, row.how]),
    ]);

  test('the 500-ticket cap is the runtime’s', () => {
    const tickets = INVENTORY.flatMap((group) => group.rows).find(
      (row) => row.id === 'recent-tickets',
    );
    expect(tickets?.how).toContain(`up to ${TICKET_CAP} tickets`);
  });

  test('an invite stops working after the 7 days team-service gives it', () => {
    const invites = INVENTORY.flatMap((group) => group.rows).find(
      (row) => row.id === 'invite-codes',
    );
    expect(INVITE_TTL_MS).toBe(7 * 86_400_000);
    expect(invites?.how).toContain('7 days');
  });

  test('the 55 days are the usage policies’ figure, said once, with their reasons', () => {
    const gemini = INVENTORY.flatMap((group) => group.rows).find((row) => row.id === 'ticket-text');
    expect(gemini?.how).toContain('Up to 55 days, to detect abuse and for legal requirements.');
    expect(allWords().filter((text) => text.includes('55 days'))).toHaveLength(1);
  });

  test('"never" appears only where it is enforced: Firestore holds no ticket text or answers', () => {
    const withNever = allWords().filter((text) => /\bnever\b/i.test(text));
    expect(withNever.map(plain)).toEqual([
      "Cloud Firestore in Google Cloud's US multi-region, through Firebase. Every visitor has a team here: until you create or join one, it's your own sandbox, and your reviewed tickets' counts go there. Ticket text and answers are never stored here.",
    ]);
  });

  test('no word promises protection, and "nobody" appears only as a ticket no one has reviewed', () => {
    for (const text of allWords()) {
      expect(text).not.toMatch(
        /\b(?:guarantee[sd]?|compliant|compliance|GDPR|HIPAA|SOC ?2|secure|private|anonymi[sz]ed|encrypted|safe)\b/i,
      );
    }
    const nobody = allWords().filter((text) => /\bnobody\b/i.test(text));
    expect(nobody).toHaveLength(1);
    expect(nobody[0]).toContain('A ticket nobody reviews keeps its text');
  });

  test('every "can’t delete … yet" is one of the five rows that have no deletion path', () => {
    const rows = INVENTORY.flatMap((group) => group.rows)
      .filter((row) => /can’t delete/.test(row.how))
      .map((row) => row.id);
    expect(rows).toEqual([
      'team-name',
      'hourly-counts',
      'random-ids',
      'anonymous-id',
      'google-profile',
    ]);
  });
});

describe('live counts (P2, UIC E15, §18.5)', () => {
  const counts = (over: Partial<DeviceCounts> = {}): DeviceCounts => ({
    examples: 42,
    tickets: 7,
    checks: 3,
    waiting: { reviewed: 12, onlyLaterUpdates: false },
    ...over,
  });

  test('a count reads its number with its unit and "now"', () => {
    expect(liveText('examples', counts())).toBe('42 examples now');
    expect(liveText('tickets', counts())).toBe('7 tickets now');
    expect(liveText('checks', counts())).toBe('3 waiting now');
    expect(liveText('waiting', counts())).toBe('12 waiting now');
  });

  test('one reads in the singular, and thousands take a separator', () => {
    expect(liveText('examples', counts({ examples: 1 }))).toBe('1 example now');
    expect(liveText('tickets', counts({ tickets: 1 }))).toBe('1 ticket now');
    expect(liveText('examples', counts({ examples: 1204 }))).toBe('1,204 examples now');
  });

  test('a count of 0 reads "none yet"', () => {
    const none = counts({
      examples: 0,
      tickets: 0,
      checks: 0,
      waiting: { reviewed: 0, onlyLaterUpdates: false },
    });
    for (const live of ['examples', 'tickets', 'checks', 'waiting'] as const) {
      expect(liveText(live, none)).toBe(NONE_YET);
    }
    expect(NONE_YET).toBe('none yet');
  });

  test('a count that couldn’t be read reads "not available right now", the others unaffected', () => {
    const partial = counts({ examples: null, waiting: null });
    expect(liveText('examples', partial)).toBe(NOT_AVAILABLE);
    expect(liveText('waiting', partial)).toBe(NOT_AVAILABLE);
    expect(liveText('tickets', partial)).toBe('7 tickets now');
    expect(NOT_AVAILABLE).toBe('not available right now');
  });

  test('later updates to counts already sent are not "none yet", and not a ticket count', () => {
    const later = counts({ waiting: { reviewed: 0, onlyLaterUpdates: true } });
    expect(liveText('waiting', later)).toBe(LATER_UPDATES);
    expect(LATER_UPDATES).toBe('later updates waiting now');
  });
});

// The rows that depend on sign-in (04-UI-SPEC §19 E15 "partial"; plan 04-07): the table is static
// and always has every row, and the visitor's own case comes first. The plane records the session's
// kind in meta, and the page, which starts no plane, reads it.
describe('the sign-in-dependent rows show the visitor’s own case (E15 partial)', () => {
  const rowOf = (groups: readonly InventoryGroup[], id: string): InventoryRow => {
    const found = groups.flatMap((group) => group.rows).find((row) => row.id === id);
    if (found === undefined) throw new Error(`no row ${id}`);
    return found;
  };
  const accountRows = (groups: readonly InventoryGroup[]): string[] =>
    (groups.find((group) => group.id === 'account')?.rows ?? []).map((row) => row.id);

  test('with no session known, the spec’s rows stand as written, in the spec’s order', () => {
    expect(inventoryFor(null)).toEqual(INVENTORY);
    expect(accountRows(inventoryFor(null))).toEqual(['anonymous-id', 'google-profile']);
  });

  test('an anonymous visitor sees the anonymous account ID first', () => {
    expect(accountRows(inventoryFor('anonymous'))).toEqual(['anonymous-id', 'google-profile']);
  });

  test('a Google visitor sees the Google account row first', () => {
    expect(accountRows(inventoryFor('google'))).toEqual(['google-profile', 'anonymous-id']);
  });

  test('both account rows are always there, whoever the visitor is, with all their words', () => {
    for (const kind of ['anonymous', 'google'] as const) {
      const rows = inventoryFor(kind).find((group) => group.id === 'account')?.rows ?? [];
      expect(rows.map(shown).sort((a, b) => a.what.localeCompare(b.what))).toEqual(
        IN_ACCOUNT.map(({ what, where, who, how }) => ({ what, where, who, how })).sort((a, b) =>
          a.what.localeCompare(b.what),
        ),
      );
    }
  });

  test('the sign-in session row says an anonymous visitor’s case: an account ID, kept until the data is cleared', () => {
    const row = rowOf(inventoryFor('anonymous'), 'sign-in-session');
    expect(plain(whatOf(row))).toBe('Your sign-in session: an account ID');
    expect(plain(row.how)).toBe(
      "An anonymous session stays until you clear this site's data in Chrome.",
    );
  });

  test('the sign-in session row says a Google visitor’s case: the profile too, kept until sign-out', () => {
    const row = rowOf(inventoryFor('google'), 'sign-in-session');
    expect(plain(whatOf(row))).toBe(
      'Your sign-in session: an account ID, your name, email and photo link',
    );
    expect(plain(row.how)).toBe('Until you sign out.');
  });

  test('every other row is the spec’s, whoever the visitor is', () => {
    const others = (groups: readonly InventoryGroup[]) =>
      groups.flatMap((group) => group.rows).filter((row) => row.id !== 'sign-in-session');
    for (const kind of ['anonymous', 'google'] as const) {
      const got = others(inventoryFor(kind)).map((row) => row.id);
      expect(got.sort()).toEqual(
        others(INVENTORY)
          .map((row) => row.id)
          .sort(),
      );
      for (const row of others(inventoryFor(kind))) {
        expect(row).toEqual(rowOf(INVENTORY, row.id));
      }
    }
  });

  test('the “, not Firestore” stays with the Google profile row, wherever it sits', () => {
    for (const kind of ['anonymous', 'google'] as const) {
      expect(rowOf(inventoryFor(kind), 'google-profile').where).toBe(
        'Firebase Authentication, not Firestore',
      );
      expect(rowOf(inventoryFor(kind), 'anonymous-id').where).toBe('Firebase Authentication');
    }
  });
});

describe('the Gemini row points to Google’s terms (P2, P3)', () => {
  test('its how-long cell ends with the link “Google’s terms, below” to #google-terms', () => {
    const row = INVENTORY.flatMap((group) => group.rows).find((r) => r.id === 'ticket-text');
    expect(row?.link?.href).toBe('#google-terms');
    expect(plain(row?.link?.text ?? '')).toBe("Google's terms, below");
  });

  test('no other row has a link', () => {
    const linked = INVENTORY.flatMap((group) => group.rows)
      .filter((row) => row.link !== undefined)
      .map((row) => row.id);
    expect(linked).toEqual(['ticket-text']);
  });
});
