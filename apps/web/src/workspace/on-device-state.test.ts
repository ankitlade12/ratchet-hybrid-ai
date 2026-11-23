import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { OnDeviceCard } from './on-device-card.tsx';
import {
  DONE_SHOWS_MS,
  downloadAnnouncement,
  downloadPercent,
  type OnDeviceInput,
  OWNER_FRESH_MS,
  onDeviceState,
  parseOwner,
  quarterReached,
} from './on-device-state.ts';

// On-device AI's honest state (UI-SPEC §12; ONB-01, D-26, D-27): which of O1 to O11 this browser is
// in, and whether the Workspace shows its card.
const NOW = 1_000_000;
const BASE: OnDeviceInput = {
  availability: 'downloadable',
  progress: null,
  owner: null,
  startedHere: false,
  wasAvailable: false,
  hiddenInWorkspace: false,
  error: false,
  doneAt: null,
  now: NOW,
};

function state(over: Partial<OnDeviceInput>) {
  return onDeviceState({ ...BASE, ...over });
}

describe('the on-device states (UI-SPEC §12, ONB-01)', () => {
  test('downloadable gives O4, the consent card, in the Workspace', () => {
    expect(state({})).toEqual({ id: 'O4', inWorkspace: true });
  });

  test('a download this page started, at 42%, is O5', () => {
    expect(state({ startedHere: true, progress: 0.42 })).toEqual({ id: 'O5', inWorkspace: true });
    expect(state({ availability: 'downloading', startedHere: true, progress: 0.42 })).toEqual({
      id: 'O5',
      inWorkspace: true,
    });
  });

  test('started here, before the monitor reports anything, is O5 too', () => {
    expect(state({ startedHere: true, progress: null })).toMatchObject({ id: 'O5' });
  });

  test('progress at exactly 1 while availability still reads downloadable is O6, never ready (edge ONB-01 adjacency)', () => {
    expect(state({ startedHere: true, progress: 1 })).toEqual({ id: 'O6', inWorkspace: true });
    expect(state({ availability: 'downloading', startedHere: true, progress: 1 })).toMatchObject({
      id: 'O6',
    });
  });

  test('available after a download this page started is O11 for 6 s, then O2', () => {
    expect(state({ availability: 'available', doneAt: NOW })).toEqual({
      id: 'O11',
      inWorkspace: true,
    });
    expect(state({ availability: 'available', doneAt: NOW - DONE_SHOWS_MS + 1 })).toMatchObject({
      id: 'O11',
    });
    expect(state({ availability: 'available', doneAt: NOW - DONE_SHOWS_MS })).toEqual({
      id: 'O2',
      inWorkspace: false,
    });
  });

  test('available with no download here is O2, which the Workspace leaves to the strip', () => {
    expect(state({ availability: 'available' })).toEqual({ id: 'O2', inWorkspace: false });
  });

  test('downloading with no owner here is O7, downloading elsewhere', () => {
    expect(state({ availability: 'downloading' })).toEqual({ id: 'O7', inWorkspace: true });
  });

  test('unavailable is O8, which the Workspace shows only as its empty-state line', () => {
    expect(state({ availability: 'unavailable' })).toEqual({ id: 'O8', inWorkspace: false });
  });

  test('downloadable after it was available on this device is O9, removed', () => {
    expect(state({ wasAvailable: true })).toEqual({ id: 'O9', inWorkspace: true });
  });

  test('a rejected download is O10, stopped', () => {
    expect(state({ error: true })).toEqual({ id: 'O10', inWorkspace: true });
  });

  test('while the first probe runs it is O1, which only the strip shows', () => {
    expect(state({ availability: 'checking' })).toEqual({ id: 'O1', inWorkspace: false });
  });
});

describe('download progress as a whole percent (§12, §17.4)', () => {
  test('floors the monitor’s 0 to 1 value, so it never reads 100% before the download is done', () => {
    expect(downloadPercent(0.42)).toBe(42);
    expect(downloadPercent(0.29)).toBe(29);
    expect(downloadPercent(0.999)).toBe(99);
    expect(downloadPercent(0)).toBe(0);
  });

  test('no value yet reads 0%', () => {
    expect(downloadPercent(null)).toBe(0);
  });
});

describe('"Keep using the cloud" (§12 O4)', () => {
  test('hides the consent card in the Workspace on this device; Settings still shows O4', () => {
    expect(state({ hiddenInWorkspace: true })).toEqual({ id: 'O4', inWorkspace: false });
  });

  test('hides only the offer: a removed model, a stopped or running download still show', () => {
    expect(state({ hiddenInWorkspace: true, wasAvailable: true })).toEqual({
      id: 'O9',
      inWorkspace: true,
    });
    expect(state({ hiddenInWorkspace: true, error: true })).toMatchObject({ inWorkspace: true });
    expect(state({ hiddenInWorkspace: true, availability: 'downloading' })).toMatchObject({
      id: 'O7',
      inWorkspace: true,
    });
  });
});

describe('a download another Ratchet tab or panel started (D-27, O7)', () => {
  const owner = { surface: 'panel', at: NOW - 30_000 };

  test('its fresh record shows the download under way, not the offer, before Chrome says downloading', () => {
    expect(state({ owner })).toEqual({ id: 'O7', inWorkspace: true });
    expect(state({ owner, wasAvailable: true })).toMatchObject({ id: 'O7' });
  });

  test('a record older than its freshness is stale: the offer is back', () => {
    expect(state({ owner: { surface: 'panel', at: NOW - OWNER_FRESH_MS } })).toMatchObject({
      id: 'O4',
    });
  });

  test('this page’s own download shows its progress whatever the record says', () => {
    expect(state({ owner, startedHere: true, progress: 0.3 })).toMatchObject({ id: 'O5' });
  });

  test('a stored record is read only in its exact shape', () => {
    expect(parseOwner({ surface: 'panel', at: 1_000 })).toEqual({ surface: 'panel', at: 1_000 });
    expect(parseOwner({ surface: 'tab', at: 5, extra: 'kept out' })).toEqual({
      surface: 'tab',
      at: 5,
    });
    for (const value of [
      undefined,
      null,
      'panel',
      { surface: 'panel' },
      { surface: 7, at: 1 },
      { surface: 'panel', at: Number.NaN },
      { surface: 'x'.repeat(65), at: 1 },
    ]) {
      expect(parseOwner(value)).toBeNull();
    }
  });
});

describe('the download’s milestones (§12, §15.4)', () => {
  test('the quarter reached, so each is said once and nothing in between', () => {
    expect([0, 0.24, 0.25, 0.49, 0.5, 0.74, 0.75, 0.99, 1].map(quarterReached)).toEqual([
      0, 0, 25, 25, 50, 50, 75, 75, 100,
    ]);
  });

  test('what the polite region says at each moment', () => {
    expect(downloadAnnouncement('start')).toBe('Downloading on-device AI.');
    expect(downloadAnnouncement(25)).toBe('Downloading on-device AI: 25%');
    expect(downloadAnnouncement(100)).toBe('Downloading on-device AI: 100%');
    expect(downloadAnnouncement('unpacking')).toBe('Almost done. Chrome is unpacking the model.');
    expect(downloadAnnouncement('ready')).toBe(
      'On-device AI ready. Nano starts practicing on your next ticket.',
    );
  });
});

describe('the card’s words (§12)', () => {
  function card(id: Parameters<typeof OnDeviceCard>[0]['id'], where: 'workspace' | 'settings') {
    return renderToString(
      h(OnDeviceCard, { id, progress: null, where, onEnable: () => {}, onKeepCloud: () => {} }),
    );
  }

  test('unavailable lists the requirements in their fixed order, then where to see why (edge ONB-01 ordering)', () => {
    const html = card('O8', 'settings');
    const order = [
      'desktop Chrome 148 or later',
      '22 GB of free disk space',
      '16 GB of RAM with 4 or more CPU cores or a GPU with more than 4 GB of memory',
      'chrome://on-device-internals',
      'The cloud answers every ticket meanwhile.',
      'Copy address',
    ].map((part) => html.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('the offer is a secondary button, never the brand fill, and only the Workspace can set it aside', () => {
    const workspace = card('O4', 'workspace');
    expect(workspace).toContain('class="button button-secondary">Enable on-device AI</button>');
    expect(workspace).not.toContain('button-primary');
    expect(workspace).toContain('Keep using the cloud');
    expect(card('O4', 'settings')).not.toContain('Keep using the cloud');
  });

  test('the Workspace shows no card while checking; Settings shows its loading rows', () => {
    expect(card('O1', 'workspace')).toBe('');
    expect(card('O1', 'settings')).toContain('skeleton-line');
  });
});

describe('warming up (O3; D-16, plan 03-10)', () => {
  test('an available model that is warming up is O3, which the strip shows, not the Workspace', () => {
    expect(state({ availability: 'available', warming: true })).toEqual({
      id: 'O3',
      inWorkspace: false,
    });
  });

  test('once the warm-up settles it is O2 again', () => {
    expect(state({ availability: 'available', warming: false })).toEqual({
      id: 'O2',
      inWorkspace: false,
    });
    expect(state({ availability: 'available' })).toMatchObject({ id: 'O2' });
  });

  test('warming never hides another state: a fresh download’s ready, or a model that is not available', () => {
    expect(state({ availability: 'available', warming: true, doneAt: NOW - 1 })).toMatchObject({
      id: 'O11',
    });
    expect(state({ availability: 'downloadable', warming: true })).toMatchObject({ id: 'O4' });
    expect(state({ availability: 'unavailable', warming: true })).toMatchObject({ id: 'O8' });
  });
});
