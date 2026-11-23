import { describe, expect, test } from 'vitest';
import type { ShellView } from '../app/shell-state.ts';
import { backOnlineMessage, offlineMessage, type StripItem, stripItems } from './strip-items.ts';

// The status strip's items (UI-SPEC W1, W13; D-25, ONB-01): the on-device state first, then only
// what is present, in W1's order, with W1's words, tones and actions.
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

function shell(over: Partial<ShellView>): ShellView {
  return { ...SHELL, ...over };
}

function texts(view: ShellView): string[] {
  return stripItems(view, 'tab').map((item) => item.text);
}

function item(view: ShellView, id: StripItem['id']): StripItem | undefined {
  return stripItems(view, 'tab').find((candidate) => candidate.id === id);
}

describe('pending checks (W1, W13, D-25)', () => {
  test('offline with 2 queued checks: the on-device state, Offline, then the count, in W1 order', () => {
    expect(texts(shell({ online: false, pending: { queued: 2, retryWaiting: 0 } }))).toEqual([
      'On-device AI ready',
      'Offline',
      '2 checks waiting for connection',
    ]);
  });

  test('one queued check reads in the singular', () => {
    expect(texts(shell({ online: false, pending: { queued: 1, retryWaiting: 0 } }))).toEqual([
      'On-device AI ready',
      'Offline',
      '1 check waiting for connection',
    ]);
  });

  test('online, the queued checks due later wait to retry', () => {
    expect(texts(shell({ pending: { queued: 3, retryWaiting: 3 } }))).toEqual([
      'On-device AI ready',
      '3 checks waiting to retry',
    ]);
    expect(texts(shell({ pending: { queued: 3, retryWaiting: 1 } }))).toContain(
      '1 check waiting to retry',
    );
  });

  test('online, checks that are due now are running, so nothing waits', () => {
    expect(texts(shell({ pending: { queued: 2, retryWaiting: 0 } }))).toEqual([
      'On-device AI ready',
    ]);
  });

  test('nothing pending hides the item, online or offline', () => {
    expect(texts(shell({}))).toEqual(['On-device AI ready']);
    expect(texts(shell({ online: false }))).toEqual(['On-device AI ready', 'Offline']);
  });

  test('Offline and the checks waiting for it are caution; waiting to retry is secondary', () => {
    const offline = shell({ online: false, pending: { queued: 2, retryWaiting: 0 } });
    expect(item(offline, 'connectivity')).toMatchObject({ tone: 'caution', marked: true });
    expect(item(offline, 'pending')).toMatchObject({
      tone: 'caution',
      marked: false,
      action: null,
    });
    expect(item(shell({ pending: { queued: 1, retryWaiting: 1 } }), 'pending')).toMatchObject({
      tone: 'secondary',
      marked: false,
    });
  });
});

describe('the on-device state (W1, ONB-01)', () => {
  test.each([
    ['checking', 'Checking on-device AI…', 'secondary'],
    ['available', 'On-device AI ready', 'ink'],
    ['downloadable', 'On-device AI not downloaded', 'secondary'],
    ['downloading', 'Downloading on-device AI', 'ink'],
    ['unavailable', 'On-device AI not available here', 'secondary'],
  ] as const)('%s reads "%s"', (availability, text, tone) => {
    const view = shell({ onDevice: { availability, paused: false } });
    expect(stripItems(view, 'tab')[0]).toMatchObject({
      id: 'on-device',
      text,
      tone,
      marked: false,
    });
  });

  test('only ready carries the device dot', () => {
    expect(item(shell({}), 'on-device')?.dot).toBe(true);
    for (const availability of ['checking', 'downloadable', 'unavailable'] as const) {
      expect(item(shell({ onDevice: { availability, paused: false } }), 'on-device')?.dot).toBe(
        false,
      );
    }
  });

  test('a paused lane reads "On-device AI paused" in caution, outlined, over ready', () => {
    expect(
      item(shell({ onDevice: { availability: 'available', paused: true } }), 'on-device'),
    ).toMatchObject({ text: 'On-device AI paused', tone: 'caution', marked: true, dot: false });
  });

  test('links to the on-device settings, named for the state and the link, keeping the panel hint', () => {
    expect(stripItems(SHELL, 'tab')[0]?.action).toEqual({
      kind: 'link',
      href: '/app/settings#on-device-ai',
      label: 'On-device AI ready. Open on-device AI settings',
    });
    expect(stripItems(SHELL, 'panel')[0]?.action).toMatchObject({
      href: '/app/settings?surface=panel#on-device-ai',
    });
  });
});

describe('the download in the strip (W1, UI-SPEC §18 loading)', () => {
  test('a download this page started, at 42%, reads "Downloading on-device AI: 42%"', () => {
    const view = shell({
      onDevice: {
        availability: 'downloadable',
        paused: false,
        download: { phase: 'downloading', percent: 42 },
      },
    });
    expect(item(view, 'on-device')).toMatchObject({
      text: 'Downloading on-device AI: 42%',
      tone: 'ink',
      dot: false,
      action: { label: 'Downloading on-device AI: 42%. Open on-device AI settings' },
    });
  });

  test('a download started elsewhere and not attached reads with no percent', () => {
    const view = shell({
      onDevice: {
        availability: 'downloadable',
        paused: false,
        download: { phase: 'downloading', percent: null },
      },
    });
    expect(item(view, 'on-device')).toMatchObject({
      text: 'Downloading on-device AI',
      tone: 'ink',
    });
  });

  test('once the bytes are in, it reads "Unpacking on-device AI…"', () => {
    const view = shell({
      onDevice: { availability: 'downloading', paused: false, download: { phase: 'unpacking' } },
    });
    expect(item(view, 'on-device')).toMatchObject({ text: 'Unpacking on-device AI…', tone: 'ink' });
  });

  test('downloadable with no download reads "On-device AI not downloaded"', () => {
    expect(
      item(shell({ onDevice: { availability: 'downloadable', paused: false } }), 'on-device'),
    ).toMatchObject({ text: 'On-device AI not downloaded', tone: 'secondary' });
  });
});

describe('the cloud and updates (W1, §14)', () => {
  const blocked = { cloud: { appCheckBlocked: true, busy: false, paused: false } };

  test('App Check blocked reads "Cloud blocked" in critical, outlined, and moves focus to E1', () => {
    expect(item(shell(blocked), 'cloud-blocked')).toEqual({
      id: 'cloud-blocked',
      text: 'Cloud blocked',
      tone: 'critical',
      marked: true,
      dot: false,
      action: { kind: 'focus-notice', notice: 'app-check' },
    });
  });

  test('an App Check that never loaded after an offline boot is blocked too, pointing at its notice', () => {
    expect(item(shell({ appCheckStuck: true }), 'cloud-blocked')?.action).toEqual({
      kind: 'focus-notice',
      notice: 'app-check-stuck',
    });
    expect(item(shell({ ...blocked, appCheckStuck: true }), 'cloud-blocked')?.action).toMatchObject(
      { notice: 'app-check' },
    );
  });

  test('busy and paused read in caution with no outline and no action', () => {
    expect(
      item(shell({ cloud: { appCheckBlocked: false, busy: true, paused: false } }), 'cloud-busy'),
    ).toMatchObject({ text: 'Cloud busy', tone: 'caution', marked: false, action: null });
    expect(
      item(shell({ cloud: { appCheckBlocked: false, busy: false, paused: true } }), 'cloud-paused'),
    ).toMatchObject({ text: 'Cloud paused', tone: 'caution', marked: false, action: null });
  });

  test('a waiting update reads "Update ready", which opens its notice', () => {
    expect(item(shell({ updateReady: true }), 'update')).toMatchObject({
      text: 'Update ready',
      tone: 'ink',
      action: { kind: 'open-update' },
    });
  });

  test('everything at once keeps W1’s order', () => {
    expect(
      texts(
        shell({
          online: false,
          pending: { queued: 2, retryWaiting: 0 },
          cloud: { appCheckBlocked: true, busy: true, paused: true },
          updateReady: true,
        }),
      ),
    ).toEqual([
      'On-device AI ready',
      'Offline',
      '2 checks waiting for connection',
      'Cloud blocked',
      'Cloud busy',
      'Cloud paused',
      'Update ready',
    ]);
  });
});

describe('back online (W13)', () => {
  test('for its 4 s it says how many checks it is running, after the pending item', () => {
    expect(
      texts(
        shell({
          backOnline: { count: 2 },
          pending: { queued: 2, retryWaiting: 1 },
          updateReady: true,
        }),
      ),
    ).toEqual([
      'On-device AI ready',
      '1 check waiting to retry',
      'Back online · running 2 waiting checks',
      'Update ready',
    ]);
    expect(item(shell({ backOnline: { count: 2 } }), 'back-online')).toMatchObject({
      tone: 'ink',
      marked: false,
      action: null,
    });
  });

  test('one check reads in the singular', () => {
    expect(item(shell({ backOnline: { count: 1 } }), 'back-online')?.text).toBe(
      'Back online · running 1 waiting check',
    );
  });

  test('never while offline, and never for nothing', () => {
    expect(item(shell({ online: false, backOnline: { count: 2 } }), 'back-online')).toBeUndefined();
    expect(item(shell({ backOnline: { count: 0 } }), 'back-online')).toBeUndefined();
  });
});

describe('the W13 announcements', () => {
  test('offline, with and without usable Nano', () => {
    expect(offlineMessage(true)).toBe(
      'Offline. Nano answers on this device; checks wait for connection.',
    );
    expect(offlineMessage(false)).toBe(
      'Offline. New tickets wait on this device until you reconnect.',
    );
  });

  test('back online, with what waited', () => {
    expect(backOnlineMessage(2)).toBe('Back online · running 2 waiting checks');
    expect(backOnlineMessage(1)).toBe('Back online · running 1 waiting check');
    expect(backOnlineMessage(0)).toBe('Back online.');
  });
});

describe('warming up (W1, D-16)', () => {
  test('while Nano warms up the strip reads "Warming up on-device AI…" in place of ready', () => {
    const view = shell({ onDevice: { availability: 'available', paused: false, warming: true } });
    expect(stripItems(view, 'tab')[0]).toMatchObject({
      id: 'on-device',
      text: 'Warming up on-device AI…',
      tone: 'secondary',
      marked: false,
      dot: false,
      action: {
        kind: 'link',
        href: '/app/settings#on-device-ai',
        label: 'Warming up on-device AI…. Open on-device AI settings',
      },
    });
    expect(texts(view)).not.toContain('On-device AI ready');
  });

  test('once it settles, ready again with its dot', () => {
    const view = shell({ onDevice: { availability: 'available', paused: false, warming: false } });
    expect(item(view, 'on-device')).toMatchObject({ text: 'On-device AI ready', dot: true });
  });

  test('a paused lane still reads paused while a warm-up is under way', () => {
    const view = shell({ onDevice: { availability: 'available', paused: true, warming: true } });
    expect(item(view, 'on-device')).toMatchObject({ text: 'On-device AI paused', tone: 'caution' });
  });
});
