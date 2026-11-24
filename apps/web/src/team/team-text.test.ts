import { describe, expect, test } from 'vitest';
import * as text from './team-text.ts';

// The Team page's words (04-UI-SPEC §12, §15, §18), each from its inputs: the copy review reads
// team-text.ts, and these pin what it says.
const NOW = new Date(2026, 10, 24, 9, 0).getTime();
const NOV_29_1042 = new Date(2026, 10, 29, 10, 42).getTime();
const NOV_22 = new Date(2026, 10, 22, 15, 5).getTime();
const JAN_4_2027 = new Date(2027, 0, 4, 8, 5).getTime();

describe('dates (§18.4)', () => {
  test('{date} is "Nov 22", with the year only when it isn’t this year', () => {
    expect(text.formatDate(NOV_22, NOW)).toBe('Nov 22');
    expect(text.formatDate(JAN_4_2027, NOW)).toBe('Jan 4, 2027');
  });

  test('{expiry} is "Nov 29, 10:42 AM"', () => {
    expect(text.formatExpiry(NOV_29_1042, NOW)).toBe('Nov 29, 10:42 AM');
    expect(text.formatExpiry(JAN_4_2027, NOW)).toBe('Jan 4, 2027, 8:05 AM');
  });
});

describe('T1 to T6, as Task 1 built them', () => {
  test('the team header says who you are in it, and since when', () => {
    expect(text.roleLine('lead', NOV_22, NOW)).toBe('You’re the lead · created Nov 22');
    expect(text.roleLine('agent', NOV_22, NOW)).toBe('You’re an agent · joined Nov 22');
  });

  test('the account names the Google user, or just says signed in', () => {
    expect(text.signedInLine('Dana Whitfield')).toBe('Signed in with Google as Dana Whitfield.');
    expect(text.signedInLine(null)).toBe('Signed in with Google.');
    expect(text.sandboxWhileInTeam('Northwind support')).toBe(
      'Your sandbox: while you’re in Northwind support, Ratchet counts your tickets there. Your sandbox keeps its earlier counts.',
    );
  });

  test('create and join say what happened in their own words', () => {
    expect(text.teamReady('Northwind support')).toBe(
      'Northwind support is ready. You’re its lead.',
    );
    expect(text.joinQuestion('Northwind support')).toBe('Join Northwind support?');
    expect(text.joinBody('Northwind support')).toBe(
      'Your reviewed tickets will count in Northwind support’s dashboard instead of your sandbox. The team sees the name you choose, not your tickets.',
    );
    expect(text.joined('Northwind support')).toBe(
      'You joined Northwind support. Your reviewed tickets count there from now on.',
    );
    expect(text.readsAs('7K3M9QX2WD4RJH8N')).toBe('Reads as 7K3M-9QX2-WD4R-JH8N');
    expect(text.readsAs('7K3M9')).toBe('Reads as 7K3M9');
  });

  test('a task’s Next line is re-signed for the sign-in, the name and the code, never the confirm', () => {
    // "Join {team}?" heads the confirm step and says what it is, so the step carries no kicker
    // (04-UI-SPEC Amendment 2).
    expect(text.NEXT).toEqual({
      signIn: 'Next: sign in with Google',
      name: 'Next: name your team',
      code: 'Next: enter the invite code',
    });
  });

  test('T5’s inline errors', () => {
    expect(text.inviteExpired(NOV_22, NOW)).toBe(
      'This invite expired on Nov 22. Ask your lead for a new one.',
    );
    expect(text.alreadyIn('Northwind support')).toBe('You’re already in Northwind support.');
    expect(text.inviteToAnotherTeam('agent', 'Northwind support')).toBe(
      'You opened an invite to another team. Leave Northwind support before joining another.',
    );
    expect(text.inviteToAnotherTeam('lead', 'Northwind support')).toBe(
      'You opened an invite to another team. You lead Northwind support, and a lead can’t leave or hand over a team yet, so you can’t join another.',
    );
  });

  test('the invite card’s expiry and the clipboard fallback', () => {
    expect(text.inviteExpiry(NOV_29_1042, NOW)).toBe(
      'Expires Nov 29, 10:42 AM. Works for any number of agents until then. Agents sign in with Google to join.',
    );
    expect(text.copyByHand(true)).toBe('Press ⌘C to copy it.');
    expect(text.copyByHand(false)).toBe('Press Ctrl+C to copy it.');
  });

  test('the field counter shows from 10 characters below the limit', () => {
    expect(text.counterLine(49, 60)).toBeNull();
    expect(text.counterLine(50, 60)).toBe('50 of 60');
    expect(text.counterLine(40, 40)).toBe('40 of 40');
  });
});

describe('E16, why a Google sign-in failed, from Auth’s code (§15)', () => {
  test.each([
    [
      'auth/popup-closed-by-user',
      'Sign-in didn’t finish because the Google window closed. Try again.',
    ],
    [
      'auth/cancelled-popup-request',
      'Sign-in didn’t finish because the Google window closed. Try again.',
    ],
    [
      'auth/popup-blocked',
      'Chrome blocked the Google sign-in window. Allow pop-ups for this site, then try again.',
    ],
    [
      'auth/network-request-failed',
      'Ratchet couldn’t reach Google. Check your connection, then try again.',
    ],
    [
      'auth/too-many-requests',
      'Google is limiting sign-in attempts from this network. Try again in a few minutes.',
    ],
    ['auth/internal-error', 'Sign-in didn’t work. Try again, or reload Ratchet.'],
  ])('%s', (code, message) => {
    expect(text.signInFailed(code, true)).toBe(message);
  });

  test('offline, whatever the code, sign-in needs a connection', () => {
    expect(text.signInFailed('auth/network-request-failed', false)).toBe(
      'Sign-in needs a connection.',
    );
    expect(text.signInFailed('auth/popup-blocked', false)).toBe('Sign-in needs a connection.');
  });
});

describe('E18, a team action that failed (§15)', () => {
  const online = { online: true, appCheckBlocked: false };
  test.each([
    [{ kind: 'create-team' } as const, 'create the team'],
    [{ kind: 'create-invite' } as const, 'create the invite'],
    [{ kind: 'revoke-invite' } as const, 'revoke the invite'],
    [{ kind: 'delete-invite' } as const, 'delete the invite'],
    [{ kind: 'remove', name: 'Maya' } as const, 'remove Maya'],
    [{ kind: 'join', team: 'Northwind support' } as const, 'join Northwind support'],
    [{ kind: 'leave', team: 'Northwind support' } as const, 'leave Northwind support'],
  ])('%j reads "Ratchet couldn’t %s: …. Nothing changed."', (action, words) => {
    expect(text.actionFailed(action, 'unavailable', online)).toBe(
      `Ratchet couldn’t ${words}: the request failed. Nothing changed.`,
    );
  });

  test('its four causes', () => {
    expect(text.actionCause('unavailable', { online: false, appCheckBlocked: false })).toBe(
      'you’re offline',
    );
    expect(text.actionCause('permission-denied', { online: true, appCheckBlocked: true })).toBe(
      'App Check blocked the request',
    );
    expect(text.actionCause('permission-denied', online)).toBe(
      'you don’t have permission for this anymore',
    );
    expect(text.actionCause('internal', online)).toBe('the request failed');
  });
});

describe('T7, invites (lead only)', () => {
  test('a row’s facts: created and expiring, or expired', () => {
    expect(text.inviteFacts({ createdAt: NOV_22, expiresAt: NOV_29_1042 }, NOW)).toBe(
      'created Nov 22 · expires Nov 29, 10:42 AM',
    );
    expect(
      text.inviteFacts({ createdAt: NOV_22 - 8 * 86_400_000, expiresAt: NOV_22 - 86_400_000 }, NOW),
    ).toBe('created Nov 14 · expired Nov 21');
  });

  test('the revoke confirm and the row actions’ names', () => {
    expect(text.revokeQuestion('7K3M-9QX2-WD4R-JH8N')).toBe(
      'Revoke 7K3M-9QX2-WD4R-JH8N? Agents who haven’t joined yet can’t use it. Agents who already joined stay.',
    );
    expect(text.revokeName('7K3M-9QX2-WD4R-JH8N')).toBe('Revoke invite 7K3M-9QX2-WD4R-JH8N');
    expect(text.deleteName('7K3M-9QX2-WD4R-JH8N')).toBe('Delete invite 7K3M-9QX2-WD4R-JH8N');
    expect(text.INVITES_TITLE).toBe('Invites');
    expect(text.NO_INVITES).toBe('No invites yet.');
    expect([text.REVOKE_INVITE, text.KEEP_INVITE, text.DELETE_INVITE]).toEqual([
      'Revoke invite',
      'Keep invite',
      'Delete invite',
    ]);
    expect([text.EXPIRED_TAG, text.REVOKED_TAG, text.REMOVED_TAG]).toEqual([
      'Expired',
      'Revoked',
      'Removed',
    ]);
  });
});

describe('T8, members (§18.5 plurals)', () => {
  test('the count line, singular and plural', () => {
    expect(text.membersLine(1)).toBe('1 member, including you.');
    expect(text.membersLine(8)).toBe('8 members, including you.');
    expect(text.membersLine(1204)).toBe('1,204 members, including you.');
  });

  test('a row names you, its role and when it joined', () => {
    expect(text.memberName('Dana', true)).toBe('Dana (you)');
    expect(text.memberName('Maya', false)).toBe('Maya');
    expect(text.roleTag('lead')).toBe('Lead');
    expect(text.roleTag('agent')).toBe('Agent');
    expect(text.joinedOn(NOV_22, NOW)).toBe('joined Nov 22');
  });

  test('the lead’s remove, with the revoke checked by default', () => {
    expect(text.removeLabel('Maya')).toBe('Remove Maya');
    expect(text.removeName('Maya', 'Northwind support')).toBe('Remove Maya from Northwind support');
    expect(text.removeQuestion('Maya', 'Northwind support')).toBe(
      'Remove Maya from Northwind support? Their counts so far stay with the team.',
    );
    expect(text.alsoRevoke('7K3M-9QX2-WD4R-JH8N')).toBe(
      'Also revoke their invite (7K3M-9QX2-WD4R-JH8N)',
    );
    expect(text.ALSO_REVOKE_HELPER).toBe(
      'Otherwise they could rejoin with it until it expires. Agents who haven’t joined yet can’t use it either.',
    );
    expect([text.REMOVE_MEMBER, text.KEEP_MEMBER]).toEqual(['Remove member', 'Keep member']);
    expect(text.ONLY_LEAD_MANAGES).toBe('Only the lead can add or remove members.');
    expect(text.MEMBERS_TITLE).toBe('Members');
  });
});

describe('T9, leaving (agents)', () => {
  test('the button, its confirm and the success line', () => {
    expect(text.leaveLabel('Northwind support')).toBe('Leave Northwind support');
    expect(text.leaveQuestion('Northwind support')).toBe(
      'Leave Northwind support? Your reviewed tickets will count in your own sandbox. Counts already sent stay with Northwind support.',
    );
    expect([text.LEAVE_TEAM, text.STAY_IN_TEAM]).toEqual(['Leave team', 'Stay in team']);
    expect(text.left('Northwind support')).toBe(
      'You left Northwind support. Ratchet counts your tickets in your own sandbox.',
    );
  });
});

describe('T11, the sign-out dialog', () => {
  test('its title, body (with a team or without), checkbox and buttons', () => {
    expect(text.SIGN_OUT_TITLE).toBe('Sign out of Ratchet?');
    expect(text.signOutBody('Northwind support')).toBe(
      'This browser goes back to an anonymous sandbox. Sign in again any time to get back to Northwind support. Your example bank and trust stay on this device unless you clear them.',
    );
    expect(text.signOutBody(null)).toBe(
      'This browser goes back to an anonymous sandbox. Sign in again any time to get back to your account. Your example bank and trust stay on this device unless you clear them.',
    );
    expect(text.ALSO_CLEAR_BANK).toBe('Also clear this device’s example bank');
    expect(text.clearBankHelper(1)).toBe(
      'For shared computers. Deletes 1 example and restarts trust at n=0.',
    );
    expect(text.clearBankHelper(42)).toBe(
      'For shared computers. Deletes 42 examples and restarts trust at n=0.',
    );
    expect(text.signOutButton(false)).toBe('Sign out');
    expect(text.signOutButton(true)).toBe('Sign out and clear the example bank');
    expect([text.SIGN_OUT, text.KEEP_SIGNED_IN, text.SIGNING_OUT]).toEqual([
      'Sign out',
      'Keep me signed in',
      'Signing out…',
    ]);
  });

  test('what it says afterwards', () => {
    expect(text.SIGNED_OUT).toBe('Signed out. This browser now uses a new sandbox.');
    expect(text.BANK_CLEARED).toBe('Example bank cleared. Trust restarts at n=0.');
    expect(text.BANK_CLEAR_FAILED).toBe(
      'Ratchet couldn’t clear the example bank. Nothing was deleted.',
    );
  });
});

describe('T12, T13 and the errors on Team and the Dashboard (§15)', () => {
  test('membership lost (D-14)', () => {
    expect(text.membershipLost('Northwind support')).toEqual({
      first: 'You’re no longer in Northwind support.',
      rest: 'Ratchet counts your tickets in your own sandbox.',
    });
  });

  test('the Google account already had Ratchet (D-03)', () => {
    expect(text.ACCOUNT_SWITCHED).toEqual({
      first: 'This Google account already used Ratchet, so you’re now signed in to that account.',
      rest: 'Counts from before you signed in stay with your earlier sandbox.',
    });
  });

  test('E13, E14’s extra sentence, E15 and E21', () => {
    expect(text.TEAM_UNREACHABLE).toEqual({
      first: 'Ratchet couldn’t reach your team’s data.',
      rest: 'The Workspace still works, and this device keeps its counts until they can be sent.',
    });
    expect(text.TEAM_DATA_WAITS).toBe('Your team’s data can’t load until then.');
    expect(text.TEAM_DENIED).toEqual({
      first: 'Ratchet couldn’t open your team’s data: you don’t have access to it anymore.',
      rest: 'Reload Ratchet.',
    });
    expect(text.SANDBOX_FAILED).toEqual({
      first: 'Ratchet couldn’t start your sandbox, so team counts can’t load right now.',
      rest: 'The Workspace still works, and this device keeps its counts. Try again in a few minutes.',
    });
    expect([text.TRY_AGAIN, text.TRYING]).toEqual(['Try again', 'Trying…']);
  });
});
