import { signal } from '@preact/signals';
import { EXTENSION_ID, EXTENSION_ORIGIN } from '@ratchet/bridge';
import { describe, expect, test } from 'vitest';
import { startShellBridge, type WorkspaceWindow } from '../app/shell-bridge.ts';
import type { ShellView } from '../app/shell-state.ts';
import type { TrustNotice } from '../app/trust-notices.ts';
import type { ListeningWindow, MessageEventLike } from '../platform/embed.ts';
import { GLOSSARY } from './glossary.ts';
import {
  type Notice,
  type NoticeState,
  REPROVING_REST,
  resetCause,
  shellNotices,
  siteAccessOf,
} from './notices.ts';

// The notice stack (UI-SPEC W2, §9.7, §14 E1 to E3 and E6 to E9; D-25, D-28, D-44): critical first,
// then caution, then neutral, each saying what happened, what still works and what to do, in fixed
// words keyed by state; never anything from an error, and never a judge token's value.
const SHELL: ShellView = {
  online: true,
  pending: { queued: 0, retryWaiting: 0 },
  backOnline: null,
  onDevice: { availability: 'available', paused: false },
  cloud: { appCheckBlocked: false, busy: false, paused: false },
  storage: 'ok',
  updateReady: false,
  appCheckStuck: false,
};

const QUIET: NoticeState = {
  ...SHELL,
  judgeToken: false,
  updateOpened: false,
  updateFailed: false,
  workspaceFailed: false,
  start: [],
};

function state(over: Partial<NoticeState>): NoticeState {
  return { ...QUIET, ...over };
}

const WITHOUT_NANO = { onDevice: { availability: 'unavailable', paused: false } } as const;
const ids = (notices: Notice[]) => notices.map((notice) => notice.id);

function only(notices: Notice[]): Notice {
  expect(notices).toHaveLength(1);
  return notices[0] as Notice;
}

describe('nothing to say', () => {
  test('a working shell shows no notice', () => {
    expect(shellNotices(QUIET, null)).toEqual([]);
    expect(shellNotices(QUIET, false)).toEqual([]);
  });
});

describe('order (W2)', () => {
  test('critical (App Check, then storage), then caution (busy, paused), then neutral (update), then the start notices', () => {
    const everything = state({
      cloud: { appCheckBlocked: true, busy: true, paused: true },
      appCheckStuck: true,
      storage: 'blocked',
      updateReady: true,
      start: ['handoff', 'unknown-sample', 'empty-handoff'],
    });
    expect(ids(shellNotices(everything, null))).toEqual([
      'app-check',
      'app-check-stuck',
      'storage-blocked',
      'cloud-busy',
      'cloud-paused',
      'update',
      'unknown-sample',
      'empty-handoff',
      'handoff',
    ]);
    expect(shellNotices(everything, null).map((notice) => notice.tone)).toEqual([
      'critical',
      'critical',
      'critical',
      'caution',
      'caution',
      'neutral',
      'neutral',
      'neutral',
      'neutral',
    ]);
  });

  test('a Workspace that failed to start for another reason is critical, after storage', () => {
    expect(
      ids(shellNotices(state({ storage: 'unavailable', workspaceFailed: true }), null)),
    ).toEqual(['storage-unavailable', 'workspace-failed']);
  });
});

describe('E1: App Check blocked', () => {
  test('with Nano, and no judge token stored', () => {
    const e1 = only(
      shellNotices(state({ cloud: { appCheckBlocked: true, busy: false, paused: false } }), null),
    );
    expect(e1).toEqual({
      id: 'app-check',
      tone: 'critical',
      first: 'Cloud blocked by App Check.',
      rest: 'On-device answers still work. Reload Ratchet to retry.',
      note: 'Judges: add your judge token in Settings, then reload.',
      action: 'reload',
      announce: null,
    });
  });

  test('with a judge token stored, its second line says the token in use was refused', () => {
    const e1 = only(
      shellNotices(
        state({ judgeToken: true, cloud: { appCheckBlocked: true, busy: false, paused: false } }),
        null,
      ),
    );
    expect(e1.note).toBe(
      'The judge token in use was refused. Check it in Settings, or remove it, then reload.',
    );
  });

  test('without Nano, tickets wait on this device', () => {
    const e1 = only(
      shellNotices(
        state({ ...WITHOUT_NANO, cloud: { appCheckBlocked: true, busy: false, paused: false } }),
        null,
      ),
    );
    expect(e1.first).toBe('Cloud blocked by App Check.');
    expect(e1.rest).toBe('Tickets wait on this device. Reload Ratchet to retry.');
  });
});

describe('D-44: App Check after an offline boot', () => {
  test('back online with no App Check, the agent reloads to reconnect the cloud', () => {
    expect(only(shellNotices(state({ appCheckStuck: true }), null))).toEqual({
      id: 'app-check-stuck',
      tone: 'critical',
      first: 'Back online. Reload Ratchet to reconnect the cloud.',
      rest: 'On-device answers still work.',
      note: null,
      action: 'reload',
      announce: null,
    });
  });

  test('without Nano it never claims on-device answers work', () => {
    expect(only(shellNotices(state({ ...WITHOUT_NANO, appCheckStuck: true }), null)).rest).toBe(
      'Tickets wait on this device.',
    );
  });
});

describe('E2 and E3: the cloud busy or paused', () => {
  test('E2, with and without Nano, announced once and with no action', () => {
    const busy = { cloud: { appCheckBlocked: false, busy: true, paused: false } };
    expect(only(shellNotices(state(busy), null))).toEqual({
      id: 'cloud-busy',
      tone: 'caution',
      first: 'The cloud is over its request limit for now.',
      rest: 'On-device answers still work, and Ratchet retries checks automatically.',
      note: null,
      action: null,
      announce: 'polite',
    });
    expect(only(shellNotices(state({ ...busy, ...WITHOUT_NANO }), null)).rest).toBe(
      'Tickets wait on this device, and Ratchet retries them automatically.',
    );
  });

  test('E3, with and without Nano, with Reload Ratchet', () => {
    const paused = { cloud: { appCheckBlocked: false, busy: false, paused: true } };
    expect(only(shellNotices(state(paused), null))).toEqual({
      id: 'cloud-paused',
      tone: 'caution',
      first: 'Cloud calls are paused for this project.',
      rest: 'On-device answers still work, marked unverified. Reload Ratchet later to check again.',
      note: null,
      action: 'reload',
      announce: 'polite',
    });
    const without = only(shellNotices(state({ ...paused, ...WITHOUT_NANO }), null));
    expect(without.first).toBe(
      'Cloud calls are paused for this project, so tickets can’t be answered here right now.',
    );
    expect(without.rest).toBe('Reload Ratchet later to check again.');
  });
});

describe('E6: an update waits for a click', () => {
  test('with no ticket open it shows on its own', () => {
    expect(only(shellNotices(state({ updateReady: true }), null))).toEqual({
      id: 'update',
      tone: 'neutral',
      first: 'A new version of Ratchet is ready.',
      rest: null,
      note: null,
      action: 'update',
      announce: null,
    });
  });

  test('with a ticket open it waits until the strip opens it', () => {
    expect(shellNotices(state({ updateReady: true }), false)).toEqual([]);
    expect(shellNotices(state({ updateReady: true }), true)).toEqual([]);
  });

  test('opened over a ticket not yet reviewed, it asks to reload when the ticket is done', () => {
    const e6 = only(shellNotices(state({ updateReady: true, updateOpened: true }), false));
    expect(e6.first).toBe('A new version of Ratchet is ready.');
    expect(e6.rest).toBe('Reload Ratchet when you finish this ticket.');
  });

  test('opened over a reviewed ticket, it only says the update is ready', () => {
    const e6 = only(shellNotices(state({ updateReady: true, updateOpened: true }), true));
    expect(e6.first).toBe('A new version of Ratchet is ready.');
    expect(e6.rest).toBeNull();
  });

  test('a failed update says so and offers to try again', () => {
    const e6 = only(
      shellNotices(state({ updateReady: true, updateOpened: true, updateFailed: true }), false),
    );
    expect(e6).toMatchObject({
      first: 'The update didn’t load.',
      rest: 'Reload Ratchet to try again.',
      action: 'update',
    });
  });

  test('no update, no notice, however it was asked for', () => {
    expect(shellNotices(state({ updateOpened: true }), null)).toEqual([]);
  });
});

describe('E7 to E9: storage', () => {
  test('E7, blocked by an older version elsewhere', () => {
    expect(only(shellNotices(state({ storage: 'blocked' }), null))).toEqual({
      id: 'storage-blocked',
      tone: 'critical',
      first: 'Another Ratchet tab or panel is using an older version.',
      rest: 'Close the other Ratchet tabs and panels, then reload this one.',
      note: null,
      action: 'reload',
      announce: null,
    });
  });

  test('E8, a newer version opened elsewhere', () => {
    expect(only(shellNotices(state({ storage: 'blocking' }), null))).toMatchObject({
      id: 'storage-blocking',
      tone: 'critical',
      first: 'A newer version of Ratchet opened in another tab or panel.',
      rest: 'Reload this one to keep your tickets in sync.',
      action: 'reload',
      announce: null,
    });
  });

  test('E9, no storage at all', () => {
    expect(only(shellNotices(state({ storage: 'unavailable' }), null))).toMatchObject({
      id: 'storage-unavailable',
      tone: 'critical',
      first: 'Ratchet can’t use this browser’s storage, so it can’t keep tickets or learn.',
      rest: 'Allow site data for this site, then reload.',
      action: 'reload',
      announce: null,
    });
  });
});

describe('the Workspace’s own notices', () => {
  test('an unknown sample and an empty handoff can be dismissed; the handoff notice cannot', () => {
    const notices = shellNotices(
      state({ start: ['handoff', 'empty-handoff', 'unknown-sample'] }),
      false,
    );
    expect(notices.map(({ id, first, rest, action }) => ({ id, first, rest, action }))).toEqual([
      {
        id: 'unknown-sample',
        first: 'That sample ticket isn’t available.',
        rest: 'Pick one below.',
        action: 'dismiss',
      },
      {
        id: 'empty-handoff',
        first: 'The page sent no text.',
        rest: 'Select the ticket text, then try again.',
        action: 'dismiss',
      },
      {
        id: 'handoff',
        first: 'New ticket from the page.',
        rest: 'The previous one is in Recent.',
        action: null,
      },
    ]);
  });
});

// W18 (TRUST-03, D-17): a neutral notice for each reset of trust, kept until "Dismiss notice", with
// the "Re-proving trust" help after its first sentence and always the same second sentence.
function cleared(at: number): TrustNotice {
  return {
    id: `notice:${at}`,
    at,
    cause: 'bank-cleared',
    groups: ['triage', 'urgency', 'draft'],
    changed: [],
    values: {},
  };
}

describe('re-proving trust (W18, D-17)', () => {
  test('after the example bank is cleared: its sentence, the term help, the second sentence and Dismiss notice', () => {
    expect(only(shellNotices(state({ reproving: [cleared(5)] }), null))).toEqual({
      id: 'notice:5',
      tone: 'neutral',
      first: 'You cleared the example bank, so Ratchet is re-proving Nano on this device (n=0).',
      rest: 'Until trust is back, the cloud answers and Nano practices.',
      note: null,
      action: 'dismiss',
      // The clear says "Example bank cleared. Trust restarts at n=0." itself (§15.4).
      announce: null,
      help: 'Re-proving trust',
    });
    expect(REPROVING_REST).toBe('Until trust is back, the cloud answers and Nano practices.');
  });

  test('they follow the critical and caution notices and the update, and come before the Workspace’s own', () => {
    const everything = state({
      cloud: { appCheckBlocked: true, busy: true, paused: false },
      updateReady: true,
      start: ['unknown-sample', 'handoff'],
      reproving: [cleared(9), cleared(4)],
    });
    expect(ids(shellNotices(everything, null))).toEqual([
      'app-check',
      'cloud-busy',
      'update',
      'notice:9',
      'notice:4',
      'unknown-sample',
      'handoff',
    ]);
  });

  test('two at most, newest first, then "{n} more notices", which shows the rest when asked', () => {
    const three = [cleared(3), cleared(2), cleared(1)];
    const collapsed = shellNotices(state({ reproving: three }), null);
    expect(ids(collapsed)).toEqual(['notice:3', 'notice:2', 'reproving-more']);
    expect(collapsed[2]).toEqual({
      id: 'reproving-more',
      tone: 'neutral',
      first: '1 more notice',
      rest: null,
      note: null,
      action: 'expand',
      announce: null,
    });
    const four = shellNotices(state({ reproving: [cleared(4), ...three] }), null);
    expect(four.at(-1)?.first).toBe('2 more notices');
    expect(ids(shellNotices(state({ reproving: three, allReproving: true }), null))).toEqual([
      'notice:3',
      'notice:2',
      'notice:1',
    ]);
  });

  test('with none kept, there is none to show', () => {
    expect(shellNotices(state({ reproving: [] }), null)).toEqual([]);
  });
});

// 05-UI-SPEC §12.3: an import whose trust doesn't apply restarts trust, and the stack says so in its
// own words; like a clear, the import says its own status, so the notice asks for no announcement.
function imported(at: number): TrustNotice {
  return { ...cleared(at), cause: 'bank-imported' };
}

describe('re-proving after an import (05-UI-SPEC §12.3)', () => {
  test('its sentence, the term help, the second sentence and Dismiss notice', () => {
    expect(only(shellNotices(state({ reproving: [imported(5)] }), null))).toEqual({
      id: 'notice:5',
      tone: 'neutral',
      first: 'You imported an example bank, so Ratchet is re-proving Nano on this device (n=0).',
      rest: 'Until trust is back, the cloud answers and Nano practices.',
      note: null,
      action: 'dismiss',
      // The import says "Imported {n} examples. Trust restarts at n=0." itself (§12.3).
      announce: null,
      help: 'Re-proving trust',
    });
  });

  test('stands among the others newest first, a clear and an import alike', () => {
    expect(ids(shellNotices(state({ reproving: [cleared(4), imported(9)] }), null))).toEqual([
      'notice:9',
      'notice:4',
    ]);
  });

  test('the practice meter’s cause is the short form, from the newest notice that names the group', () => {
    expect(resetCause([imported(2)], 'triage')).toBe('the example bank was imported');
    expect(resetCause([imported(2)], 'draft')).toBe('the example bank was imported');
    expect(resetCause([cleared(1), imported(2)], 'triage')).toBe('the example bank was imported');
    expect(resetCause([imported(1), cleared(2)], 'triage')).toBe('the example bank was cleared');
  });
});

describe('the practice meter’s reset cause (W10, W18)', () => {
  test('the newest notice that names the group, in its short form', () => {
    expect(resetCause([cleared(2)], 'triage')).toBe('the example bank was cleared');
    expect(resetCause([cleared(2)], 'draft')).toBe('the example bank was cleared');
  });

  test('none kept, none to give', () => {
    expect(resetCause([], 'triage')).toBeNull();
  });
});

// W18's sentence for each version change, and one joined sentence for several (D-17).
function changed(
  values: TrustNotice['values'],
  parts: TrustNotice['changed'],
  groups: TrustNotice['groups'] = ['triage', 'urgency', 'draft'],
): TrustNotice {
  return { id: 'notice:7', at: 7, cause: 'version', groups, changed: parts, values };
}

function first(notice: TrustNotice): string {
  return only(shellNotices(state({ reproving: [notice] }), null)).first;
}

describe('re-proving after a version change (W18)', () => {
  test('Chrome updated', () => {
    expect(first(changed({ chromeMajor: '158' }, ['chromeMajor']))).toBe(
      'Chrome updated to 158, so Ratchet is re-proving Nano on this device (n=0).',
    );
  });

  test('a different browser, with and without a brand to name', () => {
    expect(first(changed({ browserBrand: 'Chromium' }, ['browserBrand']))).toBe(
      'This is a different browser (Chromium), so Ratchet is re-proving Nano here (n=0).',
    );
    expect(first(changed({ browserBrand: 'unknown' }, ['browserBrand']))).toBe(
      'This is a different browser, so Ratchet is re-proving Nano here (n=0).',
    );
  });

  test('the cloud model changed, named by its display name, never its ID', () => {
    expect(first(changed({ teacherModelId: 'gemini-3.5-flash-lite' }, ['teacherModelId']))).toBe(
      'The cloud model changed to Gemini 3.5 Flash-Lite, so Ratchet is re-proving Nano against it (n=0).',
    );
    expect(first(changed({ teacherModelId: 'some-new-model' }, ['teacherModelId']))).toBe(
      'The cloud model changed, so Ratchet is re-proving Nano against it (n=0).',
    );
  });

  test('Ratchet’s instructions for one task, then for two', () => {
    expect(first(changed({ instructions: ['urgency'] }, ['groupHash'], ['urgency']))).toBe(
      'Ratchet’s urgency instructions changed, so Ratchet is re-proving Nano for that task (n=0).',
    );
    expect(
      first(changed({ instructions: ['triage', 'draft'] }, ['groupHash'], ['triage', 'draft'])),
    ).toBe(
      'Ratchet’s triage and draft instructions changed, so Ratchet is re-proving Nano for those tasks (n=0).',
    );
  });

  test('several parts at once join into one sentence', () => {
    expect(
      first(
        changed({ chromeMajor: '158', teacherModelId: 'gemini-3.5-flash-lite' }, [
          'chromeMajor',
          'teacherModelId',
        ]),
      ),
    ).toBe(
      'Chrome updated to 158 and the cloud model changed, so Ratchet is re-proving Nano on this device (n=0).',
    );
    expect(
      first(
        changed({ chromeMajor: '158', browserBrand: 'Chromium', instructions: ['draft'] }, [
          'chromeMajor',
          'browserBrand',
          'groupHash',
        ]),
      ),
    ).toBe(
      'Chrome updated to 158, the browser changed to Chromium and Ratchet’s draft instructions changed, so Ratchet is re-proving Nano on this device (n=0).',
    );
  });

  test('a version change is said once, politely, when it appears (§15.4)', () => {
    const notice = only(
      shellNotices(state({ reproving: [changed({ chromeMajor: '158' }, ['chromeMajor'])] }), null),
    );
    expect(notice).toMatchObject({
      rest: REPROVING_REST,
      action: 'dismiss',
      announce: 'polite',
      help: 'Re-proving trust',
    });
  });

  test('the meter’s cause is the short form, for the groups the change restarted', () => {
    const chrome = changed({ chromeMajor: '158' }, ['chromeMajor']);
    expect(resetCause([chrome], 'triage')).toBe('Chrome updated to 158');
    const both = changed({ chromeMajor: '158', teacherModelId: 'gemini-3.5-flash-lite' }, [
      'chromeMajor',
      'teacherModelId',
    ]);
    expect(resetCause([both], 'triage')).toBe('Chrome updated to 158 and the cloud model changed');
    // A change to the draft instructions alone restarts drafts, not triage.
    const draft = changed({ instructions: ['draft'] }, ['groupHash'], ['draft']);
    expect(resetCause([draft], 'triage')).toBeNull();
    expect(resetCause([draft, cleared(1)], 'triage')).toBe('the example bank was cleared');
    expect(resetCause([draft], 'draft')).toBe('Ratchet’s draft instructions changed');
  });
});

// Phase 4 (04-UI-SPEC §14, §15; D-03, D-14, D-01): the team plane's notices, by route. The shared
// function takes the route, so the Workspace, the Team page and the Dashboard mount the same ones.
describe('the team’s notices, by route (T12, T13, E13 to E15, E21)', () => {
  const TEAM_QUIET = {
    lost: null,
    switched: false,
    signedInElsewhere: false,
    sandboxFailed: false,
    retrying: false,
    unreachable: false,
  };
  const lost = {
    ...TEAM_QUIET,
    lost: { teamId: 'TeamAutoId0000000001', name: 'Northwind support' },
  };

  test('T12 shows in the Workspace, on Team and on the Dashboard, dismissable and said once', () => {
    for (const route of ['workspace', 'team', 'dashboard'] as const) {
      const notice = only(shellNotices(state({ team: lost, route }), null));
      expect(notice).toMatchObject({
        id: 'membership-lost',
        tone: 'neutral',
        first: 'You’re no longer in Northwind support.',
        rest: 'Ratchet counts your tickets in your own sandbox.',
        action: 'dismiss',
        announce: 'polite',
      });
    }
  });

  test('a page that names no route (Settings) shows none of the team’s notices', () => {
    expect(shellNotices(state({ team: lost }), null)).toEqual([]);
  });

  test('T13 shows on Team only', () => {
    const switched = { ...TEAM_QUIET, switched: true };
    expect(only(shellNotices(state({ team: switched, route: 'team' }), null))).toMatchObject({
      id: 'account-switched',
      tone: 'neutral',
      first: 'This Google account already used Ratchet, so you’re now signed in to that account.',
      rest: 'Counts from before you signed in stay with your earlier sandbox.',
      action: 'dismiss',
    });
    expect(shellNotices(state({ team: switched, route: 'workspace' }), null)).toEqual([]);
    expect(shellNotices(state({ team: switched, route: 'dashboard' }), null)).toEqual([]);
  });

  test('E1 on Team and the Dashboard adds “Your team’s data can’t load until then.” (E14)', () => {
    const blocked = { cloud: { appCheckBlocked: true, busy: false, paused: false } };
    for (const route of ['team', 'dashboard'] as const) {
      expect(only(shellNotices(state({ ...blocked, route }), null))).toMatchObject({
        id: 'app-check',
        tone: 'critical',
        first: 'Cloud blocked by App Check.',
        rest: 'Your team’s data can’t load until then. On-device answers still work. Reload Ratchet to retry.',
      });
    }
    expect(only(shellNotices(state({ ...blocked, route: 'workspace' }), null)).rest).toBe(
      'On-device answers still work. Reload Ratchet to retry.',
    );
  });

  test('E21 on Team and the Dashboard, never in the Workspace; its “Try again” reads “Trying…” while it runs', () => {
    const failed = { ...TEAM_QUIET, sandboxFailed: true };
    for (const route of ['team', 'dashboard'] as const) {
      expect(only(shellNotices(state({ team: failed, route }), null))).toMatchObject({
        id: 'sandbox-failed',
        tone: 'caution',
        first: 'Ratchet couldn’t start your sandbox, so team counts can’t load right now.',
        rest: 'The Workspace still works, and this device keeps its counts. Try again in a few minutes.',
        action: 'retry',
        busy: false,
      });
    }
    expect(
      only(shellNotices(state({ team: { ...failed, retrying: true }, route: 'team' }), null)).busy,
    ).toBe(true);
    expect(shellNotices(state({ team: failed, route: 'workspace' }), null)).toEqual([]);
  });

  test('E13 when the team’s data can’t be reached, and E15 when access is gone, on Team and the Dashboard', () => {
    expect(
      only(
        shellNotices(state({ team: { ...TEAM_QUIET, unreachable: true }, route: 'team' }), null),
      ),
    ).toMatchObject({
      id: 'team-unreachable',
      tone: 'caution',
      first: 'Ratchet couldn’t reach your team’s data.',
      rest: 'The Workspace still works, and this device keeps its counts until they can be sent.',
      action: 'retry',
    });
    expect(
      only(shellNotices(state({ team: TEAM_QUIET, route: 'dashboard', teamData: 'denied' }), null)),
    ).toMatchObject({
      id: 'team-denied',
      first: 'Ratchet couldn’t open your team’s data: you don’t have access to it anymore.',
      rest: 'Reload Ratchet.',
      action: 'reload',
    });
    expect(
      ids(
        shellNotices(
          state({ team: { ...TEAM_QUIET, unreachable: true }, route: 'workspace' }),
          null,
        ),
      ),
    ).toEqual([]);
  });

  test('order: critical, then caution (the cloud’s, then E13), then the neutral team notices', () => {
    const everything = state({
      route: 'team',
      cloud: { appCheckBlocked: true, busy: true, paused: false },
      team: { ...TEAM_QUIET, switched: true, unreachable: true },
      teamData: 'denied',
    });
    // E15 waits while App Check is blocked (§15), so the refusal reads as E14, not lost access.
    expect(ids(shellNotices(everything, null))).toEqual([
      'app-check',
      'cloud-busy',
      'team-unreachable',
      'account-switched',
    ]);
  });

  // 04-UI-SPEC §15: E15 is a refusal "while App Check is fine". A refused or stuck App Check makes
  // Firestore refuse too, and a valid member must never read that they've lost access (Phase 4
  // review B-WR-01).
  test('E15 only while App Check is fine: blocked or stuck, the refusal is E14 or D-44, never E15', () => {
    const denied = { team: TEAM_QUIET, route: 'dashboard' as const, teamData: 'denied' as const };
    expect(ids(shellNotices(state({ ...denied }), null))).toEqual(['team-denied']);
    expect(
      ids(
        shellNotices(
          state({ ...denied, cloud: { appCheckBlocked: true, busy: false, paused: false } }),
          null,
        ),
      ),
    ).toEqual(['app-check']);
    expect(ids(shellNotices(state({ ...denied, appCheckStuck: true }), null))).not.toContain(
      'team-denied',
    );
  });

  test('E13 and E15 never stand in for E21, and a lost membership reads as T12, not E15 (§15)', () => {
    const noSession = state({
      route: 'dashboard',
      team: { ...TEAM_QUIET, sandboxFailed: true, unreachable: true },
      teamData: 'denied',
    });
    expect(ids(shellNotices(noSession, null))).toEqual(['sandbox-failed']);
    const gone = state({ route: 'team', team: lost, teamData: 'denied' });
    expect(ids(shellNotices(gone, null))).toEqual(['membership-lost']);
  });
});

// T2's missed pickup (D-04): the side panel opened a sign-in tab and didn't pick up a session by
// the time it came back into view.
describe('“Signed in in another tab?” (T2, D-04)', () => {
  const elsewhere = {
    lost: null,
    switched: false,
    signedInElsewhere: true,
    sandboxFailed: false,
    retrying: false,
    unreachable: false,
  };

  test('shows on Team as a neutral notice whose action reloads Ratchet', () => {
    expect(only(shellNotices(state({ team: elsewhere, route: 'team' }), null))).toMatchObject({
      id: 'signed-in-elsewhere',
      tone: 'neutral',
      first: 'Signed in in another tab?',
      rest: 'Reload Ratchet to pick up your sign-in.',
      action: 'reload',
    });
  });

  test('only on Team, where its link was', () => {
    expect(shellNotices(state({ team: elsewhere, route: 'workspace' }), null)).toEqual([]);
    expect(shellNotices(state({ team: elsewhere, route: 'dashboard' }), null)).toEqual([]);
  });
});

// The Dashboard's notices in D2's order (04-UI-SPEC D2, §14, §15): critical (E14), then caution (E21
// or E13, then the kill switch), then neutral (T12, then E20).
describe('the Dashboard’s notices, in D2’s order (D-33, E13, E14, E20)', () => {
  const QUIET_TEAM = {
    lost: null,
    switched: false,
    signedInElsewhere: false,
    sandboxFailed: false,
    retrying: false,
    unreachable: false,
  };

  test('critical E14, then caution E13 and the kill switch, then neutral T12 and E20', () => {
    const notices = shellNotices(
      state({
        route: 'dashboard',
        cloud: { appCheckBlocked: true, busy: false, paused: false },
        killSwitch: true,
        countsDropped: true,
        team: {
          ...QUIET_TEAM,
          unreachable: true,
          lost: { teamId: 'TeamAutoId0000000001', name: 'Northwind support' },
        },
      }),
      null,
    );
    expect(ids(notices)).toEqual([
      'app-check',
      'team-unreachable',
      'kill-switch',
      'membership-lost',
      'counts-dropped',
    ]);
  });

  test('the kill switch on the Dashboard: a caution notice, said by the shell, not again by the stack', () => {
    expect(only(shellNotices(state({ route: 'dashboard', killSwitch: true }), null))).toEqual({
      id: 'kill-switch',
      tone: 'caution',
      first: 'On-device answers are paused by Ratchet for everyone.',
      rest: 'The cloud answers every ticket and Nano keeps practicing, so local share stays at 0 until they’re back.',
      note: null,
      action: null,
      announce: null,
    });
    for (const route of ['workspace', 'team', undefined] as const) {
      expect(shellNotices(state({ route, killSwitch: true }), null)).toEqual([]);
    }
  });

  test('E20: dropped counts, dismissable, on the Dashboard only', () => {
    expect(only(shellNotices(state({ route: 'dashboard', countsDropped: true }), null))).toEqual({
      id: 'counts-dropped',
      tone: 'neutral',
      first: 'Some counts from more than 29 days ago couldn’t be sent and were dropped.',
      rest: 'Newer counts are unaffected.',
      note: null,
      action: 'dismiss',
      announce: 'polite',
    });
    expect(shellNotices(state({ route: 'team', countsDropped: true }), null)).toEqual([]);
  });

  test('the page’s own read out of reach is E13 as well, with “Try again”; E21 still stands alone', () => {
    const unreachable = shellNotices(
      state({ route: 'dashboard', team: QUIET_TEAM, teamData: 'unreachable' }),
      null,
    );
    expect(only(unreachable)).toMatchObject({ id: 'team-unreachable', action: 'retry' });
    const failed = shellNotices(
      state({
        route: 'dashboard',
        team: { ...QUIET_TEAM, sandboxFailed: true },
        teamData: 'unreachable',
      }),
      null,
    );
    expect(ids(failed)).toEqual(['sandbox-failed']);
  });
});

// The side panel's site access (05-UI-SPEC §14, D-32): a neutral notice when the shell's facts say
// Chrome withheld Ratchet's site, so the panel keeps its own tickets, example bank and trust.
describe('the panel’s site access (§14, D-32)', () => {
  const WITHHELD: Partial<NoticeState> = { siteAccess: 'withheld', siteAccessDismissed: false };

  test('shows, neutral, in the words of §14: the fact, its help, what to do and Dismiss notice', () => {
    expect(only(shellNotices(state(WITHHELD), null))).toEqual({
      id: 'site-access',
      tone: 'neutral',
      first: 'This panel keeps its own tickets, example bank and trust.',
      rest: 'Chrome’s site access for Ratchet is off, so the panel is kept apart from Ratchet in your tabs. To share them, open Chrome’s extensions page, choose Details under Ratchet and allow its site access, then close and reopen this panel.',
      note: null,
      action: 'dismiss',
      announce: null,
      help: 'Site access',
    });
  });

  test('its steps end by saying to close and reopen the panel, which is when the shell measures', () => {
    expect(
      only(shellNotices(state(WITHHELD), null)).rest?.endsWith('then close and reopen this panel.'),
    ).toBe(true);
  });

  test('never shows without the withheld state, or once dismissed', () => {
    expect(shellNotices(state({}), null)).toEqual([]);
    expect(shellNotices(state({ siteAccess: null }), null)).toEqual([]);
    expect(shellNotices(state({ siteAccess: null, siteAccessDismissed: true }), null)).toEqual([]);
    expect(
      shellNotices(state({ siteAccess: 'withheld', siteAccessDismissed: true }), null),
    ).toEqual([]);
    // Dismissal is the page's own record: left out, it is not dismissed.
    expect(ids(shellNotices(state({ siteAccess: 'withheld' }), null))).toEqual(['site-access']);
  });

  test('sits in the neutral group after the update and before the re-proving notices', () => {
    const everything = state({
      ...WITHHELD,
      cloud: { appCheckBlocked: true, busy: true, paused: false },
      updateReady: true,
      start: ['unknown-sample'],
      reproving: [cleared(9), imported(4)],
    });
    expect(ids(shellNotices(everything, null))).toEqual([
      'app-check',
      'cloud-busy',
      'update',
      'site-access',
      'notice:9',
      'notice:4',
      'unknown-sample',
    ]);
  });

  test('its term help is a glossary entry that answers “What is site access?”', () => {
    const notice = only(shellNotices(state(WITHHELD), null));
    expect(notice.help).toBe('Site access');
    expect(GLOSSARY['Site access'].question).toBe('What is site access?');
  });

  test('only the shell’s own report of false is the withheld state', () => {
    expect(siteAccessOf(false)).toBe('withheld');
    expect(siteAccessOf(true)).toBeNull();
    expect(siteAccessOf(null)).toBeNull();
  });
});

// A page in the side panel, framed by the extension, and the shell's side of the bridge: a real
// facts message from EXTENSION_ORIGIN goes through listenToShell's parse into the bridge's signal.
function sidePanelPage() {
  const listeners = new Set<(event: MessageEventLike) => void>();
  const parent = { postMessage: () => undefined };
  const self = {};
  const win: ListeningWindow & WorkspaceWindow = {
    self,
    top: {},
    parent,
    location: { ancestorOrigins: [EXTENSION_ORIGIN], pathname: '/app', search: '?surface=panel' },
    history: { pushState: () => undefined },
    dispatchEvent: () => true,
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  const deliver = (data: unknown, origin: string = EXTENSION_ORIGIN, source: unknown = parent) => {
    for (const listener of listeners) listener({ origin, source, data });
  };
  return { win, deliver };
}

function shellFacts(hostPermission: boolean) {
  return {
    v: 1,
    type: 'ratchet/shell-facts',
    facts: {
      extensionId: EXTENSION_ID,
      hostPermission,
      panelLoadedAt: 1_000,
      shortcut: 'Ctrl+Shift+Y',
      opens: [],
      onOpenedCount: 0,
      panelLoads: 1,
    },
  };
}

describe('from the shell’s facts to the notice (D-32)', () => {
  const runtime = { view: signal(null), startTicket: async () => 'ticket' };

  function stack(page: ReturnType<typeof sidePanelPage>) {
    const bridge = startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false });
    return () =>
      shellNotices(
        state({
          siteAccess: siteAccessOf(bridge.hostPermission.value),
          siteAccessDismissed: false,
        }),
        null,
      );
  }

  test('a facts message with hostPermission false puts the site-access notice in the stack', () => {
    const page = sidePanelPage();
    const notices = stack(page);
    expect(notices()).toEqual([]);
    page.deliver(shellFacts(false));
    const notice = only(notices());
    expect(notice.id).toBe('site-access');
    expect(notice.first).toBe('This panel keeps its own tickets, example bank and trust.');
    expect(notice.rest).toContain('then close and reopen this panel.');
    expect(notice.help).toBe('Site access');
  });

  test('with hostPermission true, or from another origin or window, the stack stays quiet', () => {
    const shared = sidePanelPage();
    const sharedNotices = stack(shared);
    shared.deliver(shellFacts(true));
    expect(sharedNotices()).toEqual([]);

    const other = sidePanelPage();
    const otherNotices = stack(other);
    other.deliver(shellFacts(false), 'https://ratchet-hybrid-ai.web.app');
    other.deliver(shellFacts(false), `${EXTENSION_ORIGIN}.evil.example`);
    other.deliver(shellFacts(false), EXTENSION_ORIGIN, {});
    expect(otherNotices()).toEqual([]);
  });
});
